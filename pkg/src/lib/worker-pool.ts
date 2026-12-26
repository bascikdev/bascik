import type { Worker } from "node:worker_threads";
import { avoidWasmWrapperRace } from "./wasm-code-gc.ts";
import { startWorker } from "./worker-exec-argv.ts";
import {
  EVENT_RELAY_KEY,
  acceptRelayedEvent,
  eventsRecorded,
} from "./event-stream.ts";
import { WARN_ONCE_RELAY_KEY, warnOnce } from "./warn-once.ts";

/**
 * A task the worker itself reported as failed (`{ ok: false, error }`). A
 * worker may add `detail`, plain data describing the failure that the caller
 * knows how to read; the pool passes it through untouched. A worker crash or
 * exit, or a result that could not be deserialized (`messageerror`), rejects
 * with a plain Error instead.
 */
export class WorkerTaskError extends Error {
  readonly detail: unknown;

  constructor(message: string, detail?: unknown) {
    super(message);
    this.name = "WorkerTaskError";
    this.detail = detail;
  }
}

interface QueuedTask<Task, Result> {
  task: Task;
  resolve: (value: Result) => void;
  reject: (error: unknown) => void;
}

/**
 * A live worker slot. Each worker owns at most one task at a time (its
 * `pending` job) and is tracked in `#slots` until it is retired exactly once.
 * `completedAny` records whether the worker ever finished a job, which proves
 * the worker module is viable; a worker that dies before its first completion
 * is treated as a possible startup failure (bounded respawn).
 */
interface Slot<Task, Result> {
  worker: Worker;
  pending: QueuedTask<Task, Result> | null;
  completedAny: boolean;
  /** Settles once the worker has loaded (`readySignal`) or has exited. */
  loaded: Promise<void>;
  markLoaded: () => void;
  /** Settles with the exit code once the worker thread has exited. */
  exited: Promise<number>;
  hasExited: boolean;
}

/** The message a `readySignal` worker posts once its script has loaded. */
const READY_MESSAGE_KEY = "ready";

/**
 * How long stopping a `readySignal` worker waits for it to load before it
 * starts checking whether the worker is stuck. A worker still loading past
 * it is never terminated while its thread is running JavaScript: Node aborts
 * the whole process when a worker is terminated (or the process exits) in
 * the middle of evaluating a module that waited for a top-level await, and
 * a page worker's module graph has them (`userConfig.ts` awaits the user's
 * config). A `bascik.config.ts` that does a lot of work at load time keeps
 * every page worker busy that long, and is slow, not stuck.
 */
export const READY_GRACE_MS = 10_000;

/** Past `READY_GRACE_MS`, how often stopping a still-loading worker samples
 * its event loop to tell a busy worker from one that is waiting. */
export const LOAD_CHECK_MS = 1_000;

/**
 * The event loop utilization below which a still-loading worker counts as
 * waiting (on a promise, a timer, I/O) rather than evaluating. A waiting
 * worker is stuck on something that may never come, and terminating it is
 * safe: no module is executing (only a wait that ends in the very instant
 * of the terminate could still race it). A busy one is evaluating, however
 * long it takes, and the pool waits for it: there is deliberately no time
 * bound on that, since a deadline there is exactly the abort.
 */
const WAITING_UTILIZATION = 0.05;

/** The message a `stopSignal` worker ends itself on. */
const STOP_MESSAGE = { stop: true } as const;

/**
 * How long stopping a `stopSignal` worker waits for it to exit on its own
 * before terminating it anyway. Longer than the page worker's own fallback
 * (`page-worker.ts` exits itself 1 s after the stop message when something
 * still holds its event loop open), so the external terminate stays the
 * exception.
 */
export const STOP_GRACE_MS = 3_000;

/** Maximum consecutive workers that die before a first completion. Bounds
 * respawn: a persistently broken worker module never spins forever. */
const MAX_STARTUP_ATTEMPTS = 4;

const NO_VIABLE_REQUEST =
  "WorkerPool has no viable workers: worker startup failed repeatedly; check the worker module";

/** The no-viable-workers error, naming why the last worker could not even
 * be constructed when that is known (a bad path, a rejected Node flag). */
const noViableWorkers = (lastStartupError: string | undefined): Error =>
  new Error(
    lastStartupError
      ? `${NO_VIABLE_REQUEST} (last error: ${lastStartupError})`
      : NO_VIABLE_REQUEST,
  );

const TIMED_OUT = Symbol("timed out");

/**
 * Wait for `loaded` for at most `ms`: true when it settled first. The timer
 * never outlives the wait, and the wait takes no more turns than a plain
 * race, so a worker that is already loaded is asked to stop as soon as
 * before.
 */
const loadsWithin = async (
  loaded: Promise<void>,
  ms: number,
): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  const first = await Promise.race([
    loaded,
    new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), ms);
    }),
  ]);
  clearTimeout(timer);
  return first !== TIMED_OUT;
};

type LoopUsage = { idle: number; active: number };

/** The worker's event loop time so far, or undefined when it cannot be read. */
const loopUsage = (worker: Worker): LoopUsage | undefined => {
  try {
    const { idle, active } = worker.performance.eventLoopUtilization();
    return Number.isFinite(idle) && Number.isFinite(active)
      ? { idle, active }
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Did the worker spend the interval between two samples waiting rather
 * than running JavaScript? Any doubt (a sample that could not be read, an
 * interval with no measured time) counts as busy, since terminating a
 * worker that is evaluating aborts the process.
 */
const isWaiting = (
  previous: LoopUsage | undefined,
  current: LoopUsage | undefined,
): boolean => {
  if (!previous || !current) return false;
  const active = current.active - previous.active;
  const total = active + (current.idle - previous.idle);
  return total > 0 && active / total < WAITING_UTILIZATION;
};

/** Zero workers would strand every queued task forever. */
const assertPoolSize = (size: number): void => {
  if (!Number.isInteger(size) || size < 1) {
    throw new Error(`WorkerPool size must be at least 1, got ${size}`);
  }
};

/**
 * Pool of worker threads, resized only by `shrink` and `grow`. Each worker is initialized once with
 * `initData` (via `workerData`) and then reused for many `run()` calls,
 * avoiding the cost of re-spawning a worker (and re-running its module
 * top-level code) per task.
 *
 * Lifecycle: every task settles exactly once, on success, failure, unexpected
 * exit, or termination. Any unexpected exit of a tracked worker invalidates
 * its capacity regardless of exit code: the failing active task is rejected
 * (never auto-replayed, since its side effects may already have run) and
 * untouched queued tasks are dispatched to a replacement worker while live.
 */
export class WorkerPool<Task, Result> {
  #workerScript: string;
  #initData: unknown;
  #slots: Slot<Task, Result>[] = [];
  #idleSlots: Slot<Task, Result>[] = [];
  #queue: QueuedTask<Task, Result>[] = [];
  #terminated = false;
  /** Terminated with `abandon`: tasks are dropped, never settled. */
  #abandoned = false;
  #capacityExhausted = false;
  #consecutiveStartupFailures: number;
  /** Why the last `new Worker` threw, for the no-viable-workers error. */
  #lastStartupError: string | undefined;
  /** Most workers the pool keeps, set by `shrink` and `grow`. A replacement
   * for a crashed worker restores capacity only up to it. */
  #capacity: number;
  /** Every `configure` message so far, replayed in order to every worker
   * spawned later. */
  #settings: unknown[] = [];
  /** Terminations started by `shrink`, awaited by `terminate`. */
  #trimming = new Set<Promise<unknown>>();

  #env: NodeJS.ProcessEnv | undefined;
  #argv: string[] | undefined;
  #readySignal: boolean;
  #stopSignal: boolean;
  /** Called once, cleared after. */
  #onSlowLoad: (() => void) | undefined;

  /**
   * `argv`: arguments the worker script sees in `process.argv`. A worker
   * thread does not inherit this thread's, so a flag the worker reads for
   * itself (`--config`) has to be passed on here.
   *
   * `readySignal`: the worker script posts `{ ready: true }` once its module
   * graph has finished evaluating, and the pool never terminates a worker
   * that is still evaluating it. Node aborts the whole process ("Check
   * failed: (location_) != nullptr" on Node 24, "Check failed: !is_null()"
   * on Node 26, in `SourceTextModule::ExecuteAsyncModule`) when a worker is
   * terminated, or the process exits, while V8 is running a module that
   * waited for a dependency's top-level await, and a pool that is started
   * early and trimmed, or torn down after a failure, can otherwise stop
   * workers that are still loading. Stopping waits for the signal; past
   * `READY_GRACE_MS` it samples the worker's event loop every
   * `LOAD_CHECK_MS` and terminates the worker only once it is waiting
   * rather than evaluating (stuck on a promise that may never settle), so a
   * slow worker is waited for however long it takes and a stuck one cannot
   * hang shutdown. `onSlowLoad` is called once, the first time a stop waits
   * past the grace, for the caller to say why it is waiting (never for a
   * pool terminated with `abandon`).
   *
   * `stopSignal`: the worker script ends itself (lets its event loop drain)
   * when it receives `{ stop: true }`, and the pool stops a worker by posting
   * that and waiting for its `exit`, terminating it only when it has not
   * exited after `STOP_GRACE_MS`. With `readySignal` too, the stop message
   * goes once the worker has loaded, and a stuck worker that never loaded
   * is terminated without it. A worker that ends itself
   * between tasks is never interrupted in the middle of module evaluation or
   * a build script.
   *
   * Neither option prevents the abort CI kept seeing on Node 24 ("Check
   * failed: jit_page.has_value()", SIGTRAP): that is V8 13.6 freeing a
   * shared wasm import wrapper twice when one thread tiers it up while the
   * last thread that used it is torn down, however that thread stops
   * (`wasm-code-gc.ts`). The pool turns off wasm code GC before its first
   * worker starts, which closes it.
   */
  constructor(
    workerScript: string,
    size: number,
    initData: unknown,
    options: {
      env?: NodeJS.ProcessEnv;
      argv?: string[];
      readySignal?: boolean;
      stopSignal?: boolean;
      onSlowLoad?: () => void;
    } = {},
  ) {
    this.#onSlowLoad = options.onSlowLoad;
    this.#env = options.env;
    this.#argv = options.argv;
    this.#readySignal = options.readySignal ?? false;
    this.#stopSignal = options.stopSignal ?? false;
    this.#workerScript = workerScript;
    this.#initData = initData;
    this.#consecutiveStartupFailures = 0;
    this.#lastStartupError = undefined;
    this.#capacity = size;
    // Before any worker exists: every thread of the process uses the flag.
    avoidWasmWrapperRace();
    for (let i = 0; i < size; i++) {
      this.#spawn();
    }
  }

  #spawn(): void {
    if (this.#terminated || this.#capacityExhausted) return;
    let worker: Worker;
    try {
      // This thread's Node options, `--max-old-space-size` and loaders
      // included, minus `--input-type` (see worker-exec-argv.ts).
      worker = startWorker(this.#workerScript, {
        // An object gains `recordEvents`: a worker relays events
        // (event-stream.ts) only when this thread records them.
        workerData:
          typeof this.#initData === "object" && this.#initData !== null
            ? { ...this.#initData, recordEvents: eventsRecorded() }
            : this.#initData,
        // Only passed when asked for. Omitting it keeps the default: a copy of this thread's environment.
        ...(this.#env ? { env: this.#env } : {}),
        // Appended to the worker's own process.argv, which starts without this thread's arguments.
        ...(this.#argv?.length ? { argv: this.#argv } : {}),
      });
    } catch (error) {
      // Constructor failure (missing/unloadable module). Treat as a startup
      // failure so a broken worker never triggers an endless respawn loop.
      this.#lastStartupError =
        error instanceof Error ? error.message : String(error);
      this.#noteStartupFailure();
      return;
    }
    let markLoaded!: () => void;
    const loaded = this.#readySignal
      ? new Promise<void>((resolve) => (markLoaded = resolve))
      : Promise.resolve();
    let markExited!: (code: number) => void;
    const slot: Slot<Task, Result> = {
      worker,
      pending: null,
      completedAny: false,
      loaded,
      markLoaded: () => markLoaded?.(),
      exited: new Promise<number>((resolve) => (markExited = resolve)),
      hasExited: false,
    };
    this.#slots.push(slot);
    worker.on("message", (message: any) => {
      // Before the liveness checks: a trimmed or terminating worker's ready
      // signal is exactly what its pending stop is waiting for.
      if (this.#readySignal && message?.[READY_MESSAGE_KEY] === true) {
        slot.markLoaded();
        return;
      }
      // An event a page worker relayed (event-stream.ts), never a task result.
      if (message?.[EVENT_RELAY_KEY] !== undefined) {
        acceptRelayedEvent(message[EVENT_RELAY_KEY]);
        return;
      }
      // A warning every worker may find, printed once by this thread.
      if (message?.[WARN_ONCE_RELAY_KEY] !== undefined) {
        const { key, message: text } = message[WARN_ONCE_RELAY_KEY];
        warnOnce(key, text);
        return;
      }
      this.#onMessage(slot, message);
    });
    worker.on("messageerror", (error: Error) =>
      this.#onMessageError(slot, error),
    );
    worker.on("error", (error: Error) => this.#onError(slot, error));
    worker.on("exit", (code: number) => {
      // A worker that exited will never signal; nothing should wait for it.
      slot.hasExited = true;
      markExited(code);
      slot.markLoaded();
      this.#onExit(slot, code);
    });
    // The port is FIFO, so settings posted before the first task are applied
    // before it: a replacement never runs a task under the stale settings it
    // was spawned with.
    for (const message of this.#settings) {
      if (!this.#post(slot, message)) return;
    }
    this.#addIdle(slot);
    this.#dispatchFrom(slot);
  }

  /** Post a non-task message; on failure retire the worker (as a dispatch
   * failure would) and report false. */
  #post(slot: Slot<Task, Result>, message: unknown): boolean {
    try {
      slot.worker.postMessage(message);
      return true;
    } catch {
      this.#retire(slot);
      return false;
    }
  }

  #onMessage(slot: Slot<Task, Result>, message: any): void {
    if (this.#terminated || !this.#isLive(slot)) return;
    const job = slot.pending;
    slot.pending = null;
    if (job) {
      // A completed job proves the module is viable; a later crash is a normal
      // retirement replaced unconditionally.
      slot.completedAny = true;
      this.#consecutiveStartupFailures = 0;
      this.#lastStartupError = undefined;
      if (message.ok) job.resolve(message.result);
      else job.reject(new WorkerTaskError(message.error, message.detail));
    }
    // A worker left over after `shrink` lowered the capacity while it was busy.
    if (this.#slots.length > this.#capacity) {
      this.#trim(slot);
      return;
    }
    this.#addIdle(slot);
    this.#dispatchFrom(slot);
  }

  /**
   * A message from the worker that could not be deserialized here: its
   * task's result, lost at the thread boundary. The port is FIFO, so it was
   * the pending task's reply; the task fails (the caller names the page),
   * and the worker, which finished the task and is still running, takes the
   * next one. Without this the task would never settle.
   */
  #onMessageError(slot: Slot<Task, Result>, error: Error): void {
    if (this.#terminated || !this.#isLive(slot) || !slot.pending) return;
    const job = slot.pending;
    slot.pending = null;
    slot.completedAny = true;
    this.#consecutiveStartupFailures = 0;
    this.#lastStartupError = undefined;
    job.reject(
      new Error(
        `Worker result could not be received (it did not survive the thread boundary): ${error?.message ?? String(error)}`,
      ),
    );
    if (this.#slots.length > this.#capacity) {
      this.#trim(slot);
      return;
    }
    this.#addIdle(slot);
    this.#dispatchFrom(slot);
  }

  #onError(slot: Slot<Task, Result>, error: Error): void {
    if (this.#terminated || !this.#isLive(slot)) return;
    const job = slot.pending;
    slot.pending = null;
    job?.reject(error);
    this.#retire(slot);
  }

  #onExit(slot: Slot<Task, Result>, code: number): void {
    if (this.#terminated || !this.#isLive(slot)) return;
    const job = slot.pending;
    slot.pending = null;
    // Unexpected exit invalidates capacity regardless of exit code (a clean
    // exit(0) still kills the worker's ability to finish its current task).
    job?.reject(new Error(`Worker exited with code ${code}`));
    this.#retire(slot);
  }

  /** Is the slot still tracked (not already retired)? */
  #isLive(slot: Slot<Task, Result>): boolean {
    return this.#slots.includes(slot);
  }

  /**
   * Retire a worker exactly once: drop it from every tracking structure,
   * best-effort terminate its thread, then replace capacity while live. A
   * worker that completed at least one task is proven viable and is always
   * replaced; one that died before its first completion is counted toward the
   * bounded-startup-failure budget.
   */
  #retire(slot: Slot<Task, Result>): void {
    if (this.#terminated) return;
    slot.pending = null;
    this.#slots = this.#slots.filter((s) => s !== slot);
    this.#idleSlots = this.#idleSlots.filter((s) => s !== slot);
    void this.#stop(slot);
    // Never refill above the capacity `shrink` set (the slot is already gone
    // from `#slots`, so this is the count without it).
    if (this.#slots.length >= this.#capacity) return;
    if (slot.completedAny) {
      this.#consecutiveStartupFailures = 0;
      this.#lastStartupError = undefined;
      this.#spawn();
    } else {
      this.#noteStartupFailure();
    }
  }

  /** Count a dead-before-first-completion worker. Bound the budget; once spent,
   * stop respawning and settle queued callers instead of stranding them. */
  #noteStartupFailure(): void {
    if (this.#terminated || this.#capacityExhausted) return;
    this.#consecutiveStartupFailures += 1;
    if (this.#consecutiveStartupFailures >= MAX_STARTUP_ATTEMPTS) {
      this.#capacityExhausted = true;
      this.#settleAllQueued(noViableWorkers(this.#lastStartupError));
    } else {
      this.#spawn();
    }
  }

  /** Reject every queued caller with `error` so none waits forever. */
  #settleAllQueued(error: Error): void {
    for (const job of this.#queue.splice(0)) {
      job.reject(error);
    }
  }

  #addIdle(slot: Slot<Task, Result>): void {
    if (!this.#idleSlots.includes(slot)) this.#idleSlots.push(slot);
  }

  /** Live workers, busy or idle. */
  get size(): number {
    return this.#slots.length;
  }

  /**
   * Lower the pool to at most `size` workers. Idle surplus workers are
   * terminated now; a busy one finishes its task first. Nothing trimmed is
   * replaced, and a later crash is replaced only up to `size`. Lets a caller
   * start workers before it knows how much work there is (so their startup
   * overlaps whatever finds the work) and then give back the ones it does not
   * need, instead of keeping idle threads and their memory alive.
   *
   * The trimmed workers stop from the pool's point of view at once; the
   * returned promise (which never rejects) settles when their threads have
   * exited. Callers should not wait for it before running tasks: a thread
   * busy loading modules can take a couple of hundred milliseconds to stop,
   * and `terminate()` waits for it anyway.
   */
  shrink(size: number): Promise<void> {
    assertPoolSize(size);
    if (size < this.#capacity) {
      this.#capacity = size;
      for (const slot of [...this.#idleSlots]) {
        if (this.#slots.length <= this.#capacity) break;
        this.#trim(slot);
      }
    }
    return Promise.all(this.#trimming).then(() => {});
  }

  /**
   * Raise the pool to at least `size` workers, spawning the missing ones now.
   * The counterpart of `shrink` for a caller that started fewer workers than
   * it turns out to need: starting at a lower bound and growing never spends
   * a thread (and its module load) on work that does not exist, which
   * starting at an upper bound and trimming would. New workers get every
   * `configure` message before their first task, like a replacement does.
   * Does nothing once the pool is terminated or its workers have failed to
   * start repeatedly.
   */
  grow(size: number): void {
    assertPoolSize(size);
    if (this.#terminated || this.#capacityExhausted) return;
    if (size <= this.#capacity) return;
    this.#capacity = size;
    while (
      this.#slots.length < this.#capacity &&
      !this.#terminated &&
      !this.#capacityExhausted
    ) {
      const before = this.#slots.length;
      this.#spawn();
      // A spawn that throws is counted as a startup failure and may already
      // have been retried; stop if this round added nothing, so a broken
      // module cannot spin here.
      if (this.#slots.length === before) break;
    }
  }

  /** Drop a worker without replacing it or counting it as a failure. Its
   * later exit event finds it untracked and is ignored. */
  #trim(slot: Slot<Task, Result>): void {
    this.#slots = this.#slots.filter((s) => s !== slot);
    this.#idleSlots = this.#idleSlots.filter((s) => s !== slot);
    const stopped = this.#stop(slot);
    this.#trimming.add(stopped);
    void stopped.then(() => this.#trimming.delete(stopped));
  }

  /**
   * Stop a worker once it is safe to (see `readySignal`): at once without
   * the option or once it has loaded, after the grace period at the latest;
   * with `stopSignal`, by asking it to end itself first. Never rejects.
   */
  async #stop(slot: Slot<Task, Result>): Promise<void> {
    await this.#stopForTerminate(slot).catch(() => {});
  }

  /** As `#stop`, but a rejecting `worker.terminate()` reaches the caller
   * (the `terminate()` contract). */
  async #stopForTerminate(slot: Slot<Task, Result>): Promise<number> {
    const loaded =
      !this.#readySignal ||
      (await loadsWithin(slot.loaded, READY_GRACE_MS)) ||
      (await this.#whileStillLoading(slot));
    // A stuck worker never got as far as its stop message listener; asking
    // it would only add STOP_GRACE_MS before the terminate() that ends it.
    if (this.#stopSignal && loaded) {
      const code = await this.#askToStop(slot);
      if (code !== undefined) return code;
    }
    return slot.worker.terminate();
  }

  /**
   * A worker still loading past `READY_GRACE_MS`: true once it has loaded
   * (or exited), false once it has stopped evaluating without loading,
   * which only a terminate() ends. Never resolves while the worker is busy
   * evaluating its modules (see `readySignal`).
   */
  async #whileStillLoading(slot: Slot<Task, Result>): Promise<boolean> {
    // Not on the way out of the process: the reason for the exit stays the
    // only thing reported (`abandon`).
    const onSlowLoad = this.#abandoned ? undefined : this.#onSlowLoad;
    this.#onSlowLoad = undefined;
    try {
      onSlowLoad?.();
    } catch {
      // A reporting hook never changes how the worker is stopped.
    }
    let previous = loopUsage(slot.worker);
    for (;;) {
      if (await loadsWithin(slot.loaded, LOAD_CHECK_MS)) return true;
      const current = loopUsage(slot.worker);
      if (isWaiting(previous, current)) return false;
      previous = current;
    }
  }

  /**
   * Post the stop message and wait for the worker to exit, up to
   * `STOP_GRACE_MS`. Its exit code, or undefined when it is still running
   * (it ignored the message, or could not receive it), for the caller to
   * terminate it.
   */
  async #askToStop(slot: Slot<Task, Result>): Promise<number | undefined> {
    if (slot.hasExited) return slot.exited;
    try {
      slot.worker.postMessage(STOP_MESSAGE);
    } catch {
      return undefined;
    }
    let timer: NodeJS.Timeout | undefined;
    const code = await Promise.race([
      slot.exited,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), STOP_GRACE_MS);
      }),
    ]);
    clearTimeout(timer);
    return code;
  }

  /**
   * Post `message` to every live worker now, and to every worker spawned
   * later before its first task, after the messages configured before it.
   * Lets a caller start workers before it has everything they need (they
   * load their modules meanwhile) and hand it over once it does. The worker
   * script must treat it as settings and not reply: a reply would be taken
   * for a task's result.
   */
  configure(message: unknown): void {
    if (this.#terminated) return;
    this.#settings.push(message);
    for (const slot of [...this.#slots]) this.#post(slot, message);
  }

  run(task: Task): Promise<Result> {
    return new Promise<Result>((resolve, reject) => {
      if (this.#abandoned) return;
      if (this.#terminated) {
        reject(new Error("WorkerPool has been terminated"));
        return;
      }
      if (this.#capacityExhausted) {
        reject(noViableWorkers(this.#lastStartupError));
        return;
      }
      this.#queue.push({ task, resolve, reject });
      const slot = this.#idleSlots.pop();
      if (slot) this.#dispatchFrom(slot);
    });
  }

  #dispatchFrom(slot: Slot<Task, Result>): void {
    if (this.#terminated || this.#capacityExhausted) return;
    const job = this.#queue.shift();
    if (!job) {
      this.#addIdle(slot);
      return;
    }
    // A slot with a pending task is busy, so it must not stay in the idle list: a later
    // `run()` would pop it and overwrite this job, which would then never settle.
    this.#idleSlots = this.#idleSlots.filter((s) => s !== slot);
    slot.pending = job;
    try {
      slot.worker.postMessage(job.task);
    } catch (error) {
      // postMessage failed before delivery, so the task's side effects cannot
      // have run. Put it back on the queue for a replacement worker instead of
      // stranding it, then retire the unusable worker.
      slot.pending = null;
      this.#queue.unshift(job);
      this.#retire(slot);
    }
  }

  /**
   * Stop every worker (each only once it has loaded, with `readySignal`;
   * by asking it to end itself, with `stopSignal`).
   * Queued and in-flight tasks are rejected, so no caller is left hanging.
   *
   * `abandon`: for a process that is about to exit. The tasks are dropped
   * without settling, and so is every later `run`, so the caller does not
   * report its own work as failed while the exit waits for the workers: the
   * reason for the exit (a crash, a Ctrl-C) stays the only thing reported.
   */
  async terminate(options: { abandon?: boolean } = {}): Promise<void> {
    this.#terminated = true;
    if (options.abandon) this.#abandoned = true;
    const queued = this.#queue.splice(0);
    const inFlight: QueuedTask<Task, Result>[] = [];
    for (const slot of this.#slots) {
      if (slot.pending) inFlight.push(slot.pending);
      slot.pending = null;
    }
    if (!this.#abandoned) {
      for (const job of queued) {
        job.reject(new Error("WorkerPool terminated before task ran"));
      }
      // Each in-flight task exactly once.
      for (const job of inFlight) {
        job.reject(new Error("WorkerPool terminated while task was in flight"));
      }
    }
    await Promise.all([
      ...this.#slots.map((s) => this.#stopForTerminate(s)),
      ...this.#trimming,
    ]);
    this.#slots = [];
    this.#idleSlots = [];
  }
}
