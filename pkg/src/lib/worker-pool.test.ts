import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __resetWarnOnceForTests, WARN_ONCE_RELAY_KEY } from "./warn-once.ts";
import {
  _resetEventStreamForTesting,
  startEventBacklog,
} from "./event-stream.ts";
import { WorkerPool, WorkerTaskError } from "./worker-pool.ts";
import { resetWorkerExecArgvForTests } from "./worker-exec-argv.ts";

interface FakeWorker {
  emit: (event: string, ...args: unknown[]) => boolean;
  postMessage: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  /** Event loop time so far, as `worker.performance` reports it. */
  loop: { idle: number; active: number };
  performance: { eventLoopUtilization: ReturnType<typeof vi.fn> };
}

const { workers, WorkerMock, spawnFake } = vi.hoisted(() => {
  // Minimal EventEmitter stand-in (the real node:events import is not
  // available inside vi.hoisted factories).
  class FakeWorkerImpl {
    #listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    postMessage = vi.fn();
    terminate = vi.fn().mockResolvedValue(0);
    // A loading worker is busy by default: all of its time is active.
    loop = { idle: 0, active: 0 };
    performance = {
      eventLoopUtilization: vi.fn(() => ({ ...this.loop, utilization: 0 })),
    };

    on(event: string, listener: (...args: unknown[]) => void): this {
      const list = this.#listeners.get(event) ?? [];
      list.push(listener);
      this.#listeners.set(event, list);
      return this;
    }

    emit(event: string, ...args: unknown[]): boolean {
      const list = this.#listeners.get(event) ?? [];
      for (const listener of list) listener(...args);
      return list.length > 0;
    }
  }
  const workers: FakeWorkerImpl[] = [];
  const spawnFake = () => {
    const w = new FakeWorkerImpl();
    workers.push(w);
    return w;
  };
  const WorkerMock = vi.fn(function (
    this: FakeWorkerImpl,
    ..._args: unknown[]
  ) {
    return spawnFake();
  });
  return { workers, WorkerMock, spawnFake };
});

vi.mock("node:worker_threads", () => ({
  Worker: WorkerMock,
}));

const { avoidWasmWrapperRace } = vi.hoisted(() => ({
  avoidWasmWrapperRace: vi.fn(() => true),
}));

vi.mock("./wasm-code-gc.ts", () => ({ avoidWasmWrapperRace }));

const makePool = (size = 2) =>
  new WorkerPool<string, string>("/fake/worker.js", size, { init: true });

/** Simulate the worker successfully completing its current task. */
const completeWith = (worker: FakeWorker, result: string) => {
  worker.emit("message", { ok: true, result });
};

/** Simulate the worker reporting a task failure. */
const failWith = (worker: FakeWorker, error: string) => {
  worker.emit("message", { ok: false, error });
};

beforeEach(() => {
  workers.length = 0;
  WorkerMock.mockClear();
  resetWorkerExecArgvForTests();
});

describe("WorkerPool", () => {
  it("spawns `size` workers with the script and init data", () => {
    makePool(3);
    expect(WorkerMock).toHaveBeenCalledTimes(3);
    expect(WorkerMock).toHaveBeenCalledWith("/fake/worker.js", {
      // Nothing records events in this test, so workers are told not to relay.
      workerData: { init: true, recordEvents: false },
      execArgv: expect.any(Array),
    });
  });

  it("tells workers to relay events when this thread records them", () => {
    startEventBacklog({
      kind: "hello",
      version: 1,
      bascik: "0.0.0",
      mode: "dev",
    });
    try {
      makePool(1);
      expect(WorkerMock).toHaveBeenCalledWith("/fake/worker.js", {
        workerData: { init: true, recordEvents: true },
        execArgv: expect.any(Array),
      });
    } finally {
      _resetEventStreamForTesting();
    }
  });

  it("prints a warning that several workers found once, and takes none for a result", async () => {
    __resetWarnOnceForTests();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pool = makePool(2);
    const results = Promise.all([pool.run("a"), pool.run("b")]);
    for (const worker of workers)
      worker.emit("message", {
        [WARN_ONCE_RELAY_KEY]: { key: "brand", message: "declare BRAND" },
      });
    workers.forEach((worker, index) => completeWith(worker, `r${index}`));
    expect((await results).sort()).toEqual(["r0", "r1"]);
    expect(warn.mock.calls).toEqual([["declare BRAND"]]);
    warn.mockRestore();
  });

  it("gives workers the environment it was handed, and leaves the default alone when it was not", () => {
    new WorkerPool<string, string>(
      "/fake/worker.js",
      1,
      {},
      { env: { FORCE_COLOR: "1" } },
    );
    expect(WorkerMock).toHaveBeenLastCalledWith(
      "/fake/worker.js",
      expect.objectContaining({ env: { FORCE_COLOR: "1" } }),
    );
    WorkerMock.mockClear();
    makePool(1);
    expect((WorkerMock.mock.calls[0] as unknown[])[1]).not.toHaveProperty(
      "env",
    );
  });

  it("gives workers the arguments it was handed, and none when it was handed none", () => {
    new WorkerPool<string, string>(
      "/fake/worker.js",
      1,
      {},
      { argv: ["--config=/project/config/site.mjs"] },
    );
    expect(WorkerMock).toHaveBeenLastCalledWith(
      "/fake/worker.js",
      expect.objectContaining({ argv: ["--config=/project/config/site.mjs"] }),
    );
    for (const argv of [undefined, []]) {
      WorkerMock.mockClear();
      new WorkerPool<string, string>("/fake/worker.js", 1, {}, { argv });
      expect((WorkerMock.mock.calls[0] as unknown[])[1]).not.toHaveProperty(
        "argv",
      );
    }
  });

  it("dispatches tasks to idle workers and resolves with the result", async () => {
    const pool = makePool(1);
    const promise = pool.run("task-a");
    expect(workers[0].postMessage).toHaveBeenCalledWith("task-a");
    completeWith(workers[0], "done-a");
    await expect(promise).resolves.toBe("done-a");
    await pool.terminate();
  });

  it("rejects the task when the worker reports an error result", async () => {
    const pool = makePool(1);
    const promise = pool.run("task-a");
    failWith(workers[0], "boom");
    await expect(promise).rejects.toThrow("boom");
    await pool.terminate();
  });

  it("passes the worker's failure detail through untouched (F054)", async () => {
    const pool = makePool(1);
    const promise = pool.run("task-a");
    const detail = { message: "boom", location: { sourceFile: "a.html" } };
    workers[0].emit("message", { ok: false, error: "boom", detail });
    const error = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkerTaskError);
    expect((error as WorkerTaskError).message).toBe("boom");
    expect((error as WorkerTaskError).detail).toEqual(detail);
    await pool.terminate();
  });

  it("rejects in-flight task and respawns worker when worker exits unexpectedly", async () => {
    const pool = makePool(1);
    const promise = pool.run("task-a");
    workers[0].emit("exit", 1);
    await expect(promise).rejects.toThrow("Worker exited with code 1");
    expect(WorkerMock).toHaveBeenCalledTimes(2);
    await pool.terminate();
  });

  it("queues tasks when all workers are busy, dispatching in order", async () => {
    const pool = makePool(1);
    const first = pool.run("task-1");
    const second = pool.run("task-2");
    // Only one worker — second task stays queued until the first completes.
    expect(workers[0].postMessage).toHaveBeenCalledTimes(1);
    completeWith(workers[0], "r1");
    await expect(first).resolves.toBe("r1");
    expect(workers[0].postMessage).toHaveBeenCalledTimes(2);
    expect(workers[0].postMessage).toHaveBeenLastCalledWith("task-2");
    completeWith(workers[0], "r2");
    await expect(second).resolves.toBe("r2");
    await pool.terminate();
  });

  it("does not hand a new task to a worker that already picked up a queued one", async () => {
    // A worker that finishes a task and immediately takes the next queued one is busy,
    // so a task submitted afterwards has to wait for it instead of replacing that job.
    const pool = makePool(1);
    const first = pool.run("task-1");
    const second = pool.run("task-2");
    completeWith(workers[0], "r1");
    await expect(first).resolves.toBe("r1");
    expect(workers[0].postMessage).toHaveBeenLastCalledWith("task-2");

    const third = pool.run("task-3");
    expect(workers[0].postMessage).toHaveBeenCalledTimes(2);

    completeWith(workers[0], "r2");
    await expect(second).resolves.toBe("r2");
    expect(workers[0].postMessage).toHaveBeenLastCalledWith("task-3");
    completeWith(workers[0], "r3");
    await expect(third).resolves.toBe("r3");
    await pool.terminate();
  });

  describe("error recovery", () => {
    it("rejects the in-flight task and spawns a replacement when a worker errors", async () => {
      const pool = makePool(1);
      const promise = pool.run("task-a");
      const crash = new Error("worker crashed");
      workers[0].emit("error", crash);
      await expect(promise).rejects.toThrow("worker crashed");
      // The dead worker is retired and replaced.
      expect(workers[0].terminate).toHaveBeenCalled();
      expect(WorkerMock).toHaveBeenCalledTimes(2);
      // The pool still works: the replacement worker serves new tasks.
      const next = pool.run("task-b");
      expect(workers[1].postMessage).toHaveBeenCalledWith("task-b");
      completeWith(workers[1], "recovered");
      await expect(next).resolves.toBe("recovered");
      await pool.terminate();
    });

    it("rejects the task whose result could not be received (messageerror) and keeps the worker serving", async () => {
      const pool = makePool(1);
      const lost = pool.run("src/pages/lost.html");
      const queued = pool.run("src/pages/next.html");
      workers[0].emit(
        "messageerror",
        new TypeError("Missing internal module 'internal/nope'"),
      );
      await expect(lost).rejects.toThrow(
        /result could not be received.*Missing internal module 'internal\/nope'/,
      );
      // Not a failure the worker reported: there is no detail to read.
      await expect(lost).rejects.not.toBeInstanceOf(WorkerTaskError);
      // The worker itself is fine: it was not retired, and it takes the next task.
      expect(workers[0].terminate).not.toHaveBeenCalled();
      expect(WorkerMock).toHaveBeenCalledTimes(1);
      expect(workers[0].postMessage).toHaveBeenLastCalledWith(
        "src/pages/next.html",
      );
      completeWith(workers[0], "next-done");
      await expect(queued).resolves.toBe("next-done");
      await pool.terminate();
    });

    it("ignores a messageerror from an idle worker instead of failing a later task", async () => {
      const pool = makePool(1);
      workers[0].emit("messageerror", new Error("stray"));
      const task = pool.run("src/pages/a.html");
      completeWith(workers[0], "a-done");
      await expect(task).resolves.toBe("a-done");
      await pool.terminate();
    });

    it("dispatches queued tasks to replacement worker when a worker crashes", async () => {
      const pool = makePool(1);
      const running = pool.run("task-1");
      const queued = pool.run("task-2");
      // task-2 is in queue because pool size is 1 and worker 0 is processing task-1
      const crash = new Error("worker crashed on task-1");
      workers[0].emit("error", crash);
      await expect(running).rejects.toThrow("worker crashed on task-1");

      // Replacement worker 1 should automatically be dispatched queued task-2
      expect(workers[1].postMessage).toHaveBeenCalledWith("task-2");
      completeWith(workers[1], "queued-done");
      await expect(queued).resolves.toBe("queued-done");
      await pool.terminate();
    });

    it("does not spawn a replacement for a worker erroring after terminate()", async () => {
      const pool = makePool(1);
      const terminatePromise = pool.terminate();
      workers[0].emit("error", new Error("late crash"));
      await terminatePromise;
      expect(WorkerMock).toHaveBeenCalledTimes(1);
    });

    it("rejects the active task on a clean exit(0)", async () => {
      const pool = makePool(1);
      const promise = pool.run("task-a");
      workers[0].emit("exit", 0);
      await expect(promise).rejects.toThrow("Worker exited with code 0");
      await pool.terminate();
    });

    it("retires an idle clean exit(0) and restores capacity for a later run", async () => {
      const pool = makePool(1);
      workers[0].emit("exit", 0);
      // A replacement is spawned for the retired (never-completed) worker.
      expect(WorkerMock).toHaveBeenCalledTimes(2);
      const promise = pool.run("task-b");
      expect(workers[1].postMessage).toHaveBeenCalledWith("task-b");
      completeWith(workers[1], "done");
      await expect(promise).resolves.toBe("done");
      await pool.terminate();
    });

    it("does not spawn a replacement for a worker exiting after terminate()", async () => {
      const pool = makePool(1);
      const terminatePromise = pool.terminate();
      workers[0].emit("exit", 0);
      await terminatePromise;
      expect(WorkerMock).toHaveBeenCalledTimes(1);
    });

    it("does not dispatch after shutdown even when a retire loop would want a replacement", async () => {
      const pool = makePool(2);
      await pool.terminate();
      // Any post-terminate exit/error must neither spawn nor dispatch.
      workers[0].emit("exit", 0);
      workers[1].emit("error", new Error("late"));
      expect(WorkerMock).toHaveBeenCalledTimes(2);
      for (const worker of workers) {
        expect(worker.postMessage).not.toHaveBeenCalled();
      }
    });

    it("re-dispatch throws by requeueing the untouched task to the replacement worker", async () => {
      const pool = makePool(1);
      // First dispatch attempt fails before delivery; the task must not be
      // stranded and must not have any side effects on the dead worker.
      workers[0].postMessage.mockImplementationOnce(() => {
        throw new Error("cannot post");
      });
      const promise = pool.run("task-a");
      // The unusable worker is retired and a replacement is spawned.
      expect(WorkerMock).toHaveBeenCalledTimes(2);
      // The alternative is paid back to the replacement, which completes it.
      expect(workers[1].postMessage).toHaveBeenCalledWith("task-a");
      completeWith(workers[1], "delivered-via-replacement");
      await expect(promise).resolves.toBe("delivered-via-replacement");
      await pool.terminate();
    });

    it("bounded startup respawn: repeated dead-before-completion workers exhaust capacity and reject callers", async () => {
      const pool = makePool(1);
      // Drive every startup attempt to death before it completes a task.
      // MAX_STARTUP_ATTEMPTS (4) workers are spawned and each dies idle.
      for (const worker of workers) {
        worker.emit("exit", 1);
      }
      expect(WorkerMock).toHaveBeenCalledTimes(4);
      // No further respawn: capacity is exhausted.
      workers[0].emit("exit", 1);
      expect(WorkerMock).toHaveBeenCalledTimes(4);
      // New callers settle promptly with a useful error instead of hanging.
      await expect(pool.run("forever")).rejects.toThrow(/no viable workers/);
      await pool.terminate();
    });

    describe("Node flags this thread was started with", () => {
      const realExecArgv = process.execArgv;
      afterEach(() => {
        process.execArgv = realExecArgv;
        WorkerMock.mockImplementation(function () {
          return spawnFake();
        });
      });

      /** `new Worker` refusing per-process flags, as Node does. */
      const refusePerProcessFlags = () =>
        WorkerMock.mockImplementation(function (
          this: unknown,
          ...args: unknown[]
        ) {
          const options = args[1] as { execArgv?: string[] };
          const bad = (options.execArgv ?? []).filter((arg) =>
            /^--(max-old-space-size|stack-size)=/.test(arg),
          );
          if (bad.length > 0) {
            throw Object.assign(
              new TypeError(
                `Initiated Worker with invalid execArgv flags: ${bad.join(", ")}`,
              ),
              { code: "ERR_WORKER_INVALID_EXEC_ARGV" },
            );
          }
          return spawnFake();
        });

      it("starts workers without --input-type and the flags Node refuses, keeping the rest", async () => {
        process.execArgv = [
          "--max-old-space-size=4096",
          "--import=./preload.mjs",
          "--stack-size=900",
          "--input-type=module",
          "--conditions=dev",
        ];
        refusePerProcessFlags();
        const pool = makePool(2);
        // One refused attempt, then both workers start from the remembered list.
        expect(WorkerMock).toHaveBeenCalledTimes(3);
        expect(workers).toHaveLength(2);
        for (const call of WorkerMock.mock.calls.slice(1)) {
          expect((call as unknown[])[1]).toMatchObject({
            execArgv: ["--import=./preload.mjs", "--conditions=dev"],
          });
        }
        const done = pool.run("task-a");
        const busy = workers.find((w) => w.postMessage.mock.calls.length > 0);
        completeWith(busy!, "ok");
        await expect(done).resolves.toBe("ok");
        await pool.terminate();
      });

      it("names the constructor error when no worker can start at all", async () => {
        WorkerMock.mockImplementation(function () {
          throw new Error("Cannot find module '/fake/worker.js'");
        });
        const pool = makePool(1);
        expect(WorkerMock).toHaveBeenCalledTimes(4);
        await expect(pool.run("t")).rejects.toThrow(
          "no viable workers: worker startup failed repeatedly; check the worker module (last error: Cannot find module '/fake/worker.js')",
        );
        await pool.terminate();
      });

      it("does not name a constructor error after a worker has since run a task", async () => {
        WorkerMock.mockImplementationOnce(function () {
          throw new Error("transient");
        });
        const pool = makePool(1);
        const first = pool.run("t1");
        completeWith(workers[0], "r1");
        await expect(first).resolves.toBe("r1");
        for (let i = 0; i < 5; i++) workers[workers.length - 1].emit("exit", 1);
        const error = await pool.run("t2").catch((e: Error) => e);
        expect(String(error)).toMatch(/no viable workers/);
        expect(String(error)).not.toContain("transient");
        await pool.terminate();
      });
    });

    it("does not duplicate idle entries for a worker that reports message then exit", async () => {
      const pool = makePool(1);
      const first = pool.run("task-1");
      completeWith(workers[0], "r1");
      await expect(first).resolves.toBe("r1");
      // The completed worker is once again idle; a queued follow-up is served
      // by the same worker, so no separate replacement is spawned.
      const second = pool.run("task-2");
      expect(WorkerMock).toHaveBeenCalledTimes(1);
      expect(workers[0].postMessage).toHaveBeenLastCalledWith("task-2");
      completeWith(workers[0], "r2");
      await expect(second).resolves.toBe("r2");
      // A late exit for the (already completed) worker retires it cleanly.
      workers[0].emit("exit", 0);
      await pool.terminate();
    });

    it("settles exactly once when a worker posts a message and exits in the same tick", async () => {
      const pool = makePool(1);
      const running = pool.run("task-1");
      // The worker reports success and exits before the pool processes the next
      // task's event-loop turn. The settle must happen exactly once (via the
      // message path); the follow-up exit must NOT double-retire the slot or
      // double-dispatch to a wasted replacement, and the completed worker's
      // freed capacity must be restored exactly once.
      let resolves = 0;
      const first = running.then((r) => {
        resolves += 1;
        return r;
      });
      workers[0].emit("message", { ok: true, result: "r1" });
      workers[0].emit("exit", 0);
      await expect(first).resolves.toBe("r1");
      expect(resolves).toBe(1);
      // The completed worker is unambiguously retired exactly once. A queued
      // follow-up is served by one replacement worker (not a doubled one),
      // proving capacity was not double-added to idle nor double-retired.
      const second = pool.run("task-2");
      expect(WorkerMock).toHaveBeenCalledTimes(2);
      expect(workers[1]).toBeDefined();
      expect(workers[1].postMessage).toHaveBeenCalledWith("task-2");
      // No duplicate idle/dispatch on the retired worker; only workers[0] was
      // the original, workers[1] the single replacement.
      const dispatched = workers.filter(
        (w) => w.postMessage.mock.calls.length > 0,
      );
      expect(dispatched.map((w) => workers.indexOf(w))).toEqual([0, 1]);
      completeWith(workers[1], "r2");
      await expect(second).resolves.toBe("r2");
      await pool.terminate();
    });

    it("settles exactly once when a worker exits and posts a message in the same tick", async () => {
      const pool = makePool(1);
      const running = pool.run("task-1");
      const first = running.then((r) => r);
      // Reverse ordering: exit fires first (rejecting the active task), then a
      // late message. The late message must be ignored because the slot is no
      // longer live, so the reject happens exactly once and no replacement is
      // double-dispatching a stale assignment.
      workers[0].emit("exit", 0);
      expect(WorkerMock).toHaveBeenCalledTimes(2); // replacement spawned once
      workers[0].emit("message", { ok: true, result: "stale" });
      await expect(first).rejects.toThrow("Worker exited with code 0");
      // The next task is served by the single replacement.
      const second = pool.run("task-2");
      expect(workers[1].postMessage).toHaveBeenCalledWith("task-2");
      completeWith(workers[1], "recovered");
      await expect(second).resolves.toBe("recovered");
      await pool.terminate();
    });
  });

  describe("terminate", () => {
    it("rejects queued tasks so no caller is left hanging", async () => {
      const pool = makePool(1);
      const running = pool.run("task-1");
      const queued = pool.run("task-2");
      const terminated = pool.terminate();
      await expect(queued).rejects.toThrow(
        "WorkerPool terminated before task ran",
      );
      await expect(running).rejects.toThrow(
        "WorkerPool terminated while task was in flight",
      );
      await terminated;
    });

    it("terminates every worker and always settles their terminate promises", async () => {
      const pool = makePool(2);
      await pool.terminate();
      expect(workers[0].terminate).toHaveBeenCalled();
      expect(workers[1].terminate).toHaveBeenCalled();
    });

    it("propagates a worker's terminate() rejection (current contract)", async () => {
      // terminate() awaits Promise.all over worker.terminate() with no
      // catch, so a rejecting worker surfaces to the caller.
      const pool = makePool(2);
      workers[0].terminate.mockRejectedValue(new Error("cannot stop"));
      await expect(pool.terminate()).rejects.toThrow("cannot stop");
      // The other worker is still terminated.
      expect(workers[1].terminate).toHaveBeenCalled();
    });

    it("handles worker error event when no job is pending", async () => {
      const pool = makePool(1);
      expect(() => {
        workers[0].emit("error", new Error("idle crash"));
      }).not.toThrow();
      await pool.terminate();
    });

    it("handles worker normal exit (code 0) without error", async () => {
      const pool = makePool(1);
      expect(() => {
        workers[0].emit("exit", 0);
      }).not.toThrow();
      await pool.terminate();
    });

    it("rejects run() calls made after terminate()", async () => {
      const pool = makePool(1);
      await pool.terminate();
      await expect(pool.run("too-late")).rejects.toThrow(
        "WorkerPool has been terminated",
      );
    });

    // For a process on its way out: the caller's tasks must not fail (a
    // failure would be reported as theirs), they simply never finish.
    it("with `abandon`, leaves queued, in-flight and later tasks unsettled, and still stops every worker", async () => {
      const pool = makePool(1);
      const settled: string[] = [];
      const track = (name: string, promise: Promise<string>) =>
        promise.then(
          () => settled.push(`${name} resolved`),
          () => settled.push(`${name} rejected`),
        );
      track("running", pool.run("task-1"));
      track("queued", pool.run("task-2"));
      await pool.terminate({ abandon: true });
      expect(workers[0].terminate).toHaveBeenCalled();
      // A late result or exit from the stopped worker settles nothing.
      completeWith(workers[0], "late");
      workers[0].emit("exit", 1);
      track("later", pool.run("task-3"));
      await new Promise((r) => setImmediate(r));
      expect(settled).toEqual([]);
      expect(WorkerMock).toHaveBeenCalledTimes(1);
    });

    it("a plain terminate after an abandoning one rejects nothing", async () => {
      const pool = makePool(1);
      const running = pool.run("task-1");
      const first = pool.terminate({ abandon: true });
      const second = pool.terminate();
      await Promise.all([first, second]);
      let settled = false;
      void running.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise((r) => setImmediate(r));
      expect(settled).toBe(false);
    });
  });

  // A build starts its pool before it knows how many pages it has (so worker
  // startup overlaps route expansion), then trims it to the job count.
  describe("shrink", () => {
    it("terminates surplus idle workers and never replaces them", async () => {
      const pool = makePool(4);
      await pool.shrink(1);
      expect(pool.size).toBe(1);
      const trimmed = workers.filter((w) => w.terminate.mock.calls.length);
      expect(trimmed).toHaveLength(3);
      // A late exit event from a trimmed worker must not count as a crash.
      for (const w of trimmed) w.emit("exit", 1);
      expect(WorkerMock).toHaveBeenCalledTimes(4);
      const result = pool.run("t1");
      const live = workers.find((w) => w.postMessage.mock.calls.length)!;
      completeWith(live, "r1");
      await expect(result).resolves.toBe("r1");
      await pool.terminate();
    });

    it("keeps the smaller size when a surviving worker later crashes", async () => {
      const pool = makePool(3);
      await pool.shrink(2);
      const first = pool.run("t1");
      const busy = workers.find((w) => w.postMessage.mock.calls.length)!;
      completeWith(busy, "r1");
      await first;
      busy.emit("exit", 1);
      // One replacement for the crashed worker, not a refill to three.
      expect(WorkerMock).toHaveBeenCalledTimes(4);
      expect(pool.size).toBe(2);
      await pool.terminate();
    });

    it("is a no-op when the pool is already at or below the size", async () => {
      const pool = makePool(2);
      await pool.shrink(5);
      expect(pool.size).toBe(2);
      expect(workers.every((w) => w.terminate.mock.calls.length === 0)).toBe(
        true,
      );
      await pool.terminate();
    });

    it("rejects a size below one instead of leaving queued work stranded", async () => {
      const pool = makePool(2);
      expect(() => pool.shrink(0)).toThrow(/at least 1/);
      expect(() => pool.shrink(1.5)).toThrow(/at least 1/);
      expect(pool.size).toBe(2);
      await pool.terminate();
    });

    it("never terminates a worker that holds a task", async () => {
      const pool = makePool(2);
      const pending = pool.run("t1");
      const busy = workers.find((w) => w.postMessage.mock.calls.length)!;
      await pool.shrink(1);
      expect(busy.terminate).not.toHaveBeenCalled();
      completeWith(busy, "r1");
      await expect(pending).resolves.toBe("r1");
      await pool.terminate();
    });

    it("retires a busy surplus worker once its task finishes", async () => {
      const pool = makePool(2);
      const a = pool.run("t1");
      const b = pool.run("t2");
      await pool.shrink(1);
      expect(pool.size).toBe(2);
      const holder = (task: string) =>
        workers.find((w) =>
          w.postMessage.mock.calls.some((c) => c[0] === task),
        )!;
      completeWith(holder("t1"), "r1");
      completeWith(holder("t2"), "r2");
      await expect(Promise.all([a, b])).resolves.toEqual(["r1", "r2"]);
      expect(pool.size).toBe(1);
      await pool.terminate();
    });

    it("trims at once without waiting for the threads to stop", () => {
      // The build dispatches its pages right after trimming; a thread busy
      // loading modules can take a couple of hundred milliseconds to stop.
      const pool = makePool(3);
      for (const w of workers)
        w.terminate.mockReturnValue(new Promise(() => {}));
      void pool.shrink(1);
      expect(pool.size).toBe(1);
      const task = pool.run("t1");
      const live = workers.find((w) => w.postMessage.mock.calls.length)!;
      expect(live).toBeDefined();
      completeWith(live, "r1");
      return expect(task).resolves.toBe("r1");
    });

    it("waits for trimmed workers in terminate()", async () => {
      const pool = makePool(3);
      let release!: () => void;
      workers[2].terminate.mockReturnValueOnce(
        new Promise((resolve) => (release = () => resolve(0))),
      );
      void pool.shrink(1);
      let done = false;
      const terminated = pool.terminate().then(() => (done = true));
      await Promise.resolve();
      await Promise.resolve();
      expect(done).toBe(false);
      release();
      await terminated;
      expect(done).toBe(true);
    });
  });

  // A build starts at most one worker per page before expansion, and grows
  // the pool once a dynamic route turns out to have more jobs than that.
  describe("grow", () => {
    it("spawns workers up to the new size, each with the configured settings first", async () => {
      const pool = makePool(1);
      pool.configure({ kind: "init" });
      pool.grow(3);
      expect(pool.size).toBe(3);
      expect(WorkerMock).toHaveBeenCalledTimes(3);
      for (const w of workers.slice(1))
        expect(w.postMessage.mock.calls[0]).toEqual([{ kind: "init" }]);
      await pool.terminate();
    });

    it("hands queued tasks to the new workers", async () => {
      const pool = makePool(1);
      const a = pool.run("t1");
      const b = pool.run("t2");
      pool.grow(2);
      const holder = (task: string) =>
        workers.find((w) =>
          w.postMessage.mock.calls.some((c) => c[0] === task),
        )!;
      expect(holder("t2")).toBe(workers[1]);
      completeWith(holder("t1"), "r1");
      completeWith(holder("t2"), "r2");
      await expect(Promise.all([a, b])).resolves.toEqual(["r1", "r2"]);
      await pool.terminate();
    });

    it("replaces a later crash up to the grown size", async () => {
      const pool = makePool(1);
      pool.grow(2);
      const task = pool.run("t1");
      const busy = workers.find((w) => w.postMessage.mock.calls.length)!;
      completeWith(busy, "r1");
      await task;
      busy.emit("exit", 1);
      expect(pool.size).toBe(2);
      await pool.terminate();
    });

    it("is a no-op at or below the current size", async () => {
      const pool = makePool(3);
      pool.grow(2);
      pool.grow(3);
      expect(WorkerMock).toHaveBeenCalledTimes(3);
      expect(workers.every((w) => w.terminate.mock.calls.length === 0)).toBe(
        true,
      );
      await pool.terminate();
    });

    it("rejects a size that is not a positive integer", async () => {
      const pool = makePool(1);
      expect(() => pool.grow(0)).toThrow(/at least 1/);
      expect(() => pool.grow(2.5)).toThrow(/at least 1/);
      expect(pool.size).toBe(1);
      await pool.terminate();
    });

    it("spawns nothing after terminate()", async () => {
      const pool = makePool(1);
      await pool.terminate();
      pool.grow(4);
      expect(WorkerMock).toHaveBeenCalledTimes(1);
    });

    it("spawns nothing once worker startup has failed repeatedly", async () => {
      const pool = makePool(1);
      // Each crash before a first task spends one startup attempt.
      for (let i = 0; i < 4; i++) workers[workers.length - 1].emit("exit", 1);
      const spawned = WorkerMock.mock.calls.length;
      pool.grow(4);
      expect(WorkerMock).toHaveBeenCalledTimes(spawned);
      await expect(pool.run("t1")).rejects.toThrow(/no viable workers/);
      await pool.terminate();
    });
  });

  // Settings that must reach every worker before its next task, including a
  // replacement spawned later, without being mistaken for a task reply.
  describe("configure", () => {
    it("posts the message to every live worker and replays it to replacements before their first task", async () => {
      const pool = makePool(2);
      pool.configure({ kind: "settings", n: 1 });
      for (const w of workers)
        expect(w.postMessage).toHaveBeenCalledWith({ kind: "settings", n: 1 });
      workers[0].emit("exit", 1);
      expect(workers).toHaveLength(3);
      expect(workers[2].postMessage.mock.calls[0]).toEqual([
        { kind: "settings", n: 1 },
      ]);
      const task = pool.run("t1");
      const target = workers.find((w) =>
        w.postMessage.mock.calls.some((c) => c[0] === "t1"),
      )!;
      completeWith(target, "r1");
      await expect(task).resolves.toBe("r1");
      await pool.terminate();
    });

    it("replays every message in order, so a replacement ends with the same settings", () => {
      // The build sends the component list first and, after trimming, the
      // worker count; a replacement needs both, applied in the same order.
      const pool = makePool(1);
      pool.configure({ kind: "init" });
      pool.configure({ n: 1 });
      pool.configure({ n: 2 });
      workers[0].emit("exit", 1);
      expect(workers[1].postMessage.mock.calls).toEqual([
        [{ kind: "init" }],
        [{ n: 1 }],
        [{ n: 2 }],
      ]);
      void pool.terminate();
    });

    it("retires a worker that cannot receive the message", async () => {
      const pool = makePool(2);
      workers[0].postMessage.mockImplementationOnce(() => {
        throw new Error("closed port");
      });
      pool.configure({ n: 1 });
      expect(workers[0].terminate).toHaveBeenCalled();
      expect(pool.size).toBe(2);
      await pool.terminate();
    });
  });

  // Node 24 can abort the whole process ("Check failed: (location_) !=
  // nullptr") when a worker is terminated while it is still evaluating an
  // ES module graph with top-level await, which the page worker's is. A pool
  // whose workers announce when they have loaded never stops one before.
  // Node 24's V8 frees a shared wasm import wrapper twice when one thread
  // tiers it up while the last thread using it is torn down, however that
  // thread stops ("Check failed: jit_page.has_value()"). The pool turns off
  // wasm code GC before its first worker exists (`wasm-code-gc.ts`).
  describe("wasm code GC", () => {
    it("is turned off before the first worker starts", () => {
      let workersAtCall = -1;
      avoidWasmWrapperRace.mockImplementationOnce(() => {
        workersAtCall = WorkerMock.mock.calls.length;
        return true;
      });
      makePool(2);
      expect(avoidWasmWrapperRace).toHaveBeenCalledTimes(1);
      expect(workersAtCall).toBe(0);
      expect(WorkerMock).toHaveBeenCalledTimes(2);
    });

    it("is turned off for every pool kind, with or without the stop options", () => {
      new WorkerPool("/fake/worker.js", 1, {});
      new WorkerPool("/fake/worker.js", 1, {}, { readySignal: true });
      new WorkerPool("/fake/worker.js", 1, {}, { stopSignal: true });
      expect(avoidWasmWrapperRace).toHaveBeenCalledTimes(3);
    });

    it("still starts every worker where nothing had to change (another V8, or the user asked for wasm code GC)", async () => {
      avoidWasmWrapperRace.mockImplementationOnce(() => false);
      const pool = makePool(2);
      expect(pool.size).toBe(2);
      const task = pool.run("t1");
      const busy = workers.find((w) =>
        w.postMessage.mock.calls.some(([message]) => message === "t1"),
      );
      expect(busy).toBeDefined();
      completeWith(busy!, "r1");
      await expect(task).resolves.toBe("r1");
      await pool.terminate();
    });

    it("is not asked again for replacements and growth, which start after it", () => {
      const pool = makePool(1);
      workers[0].emit("exit", 1);
      pool.grow(3);
      expect(WorkerMock).toHaveBeenCalledTimes(4);
      expect(avoidWasmWrapperRace).toHaveBeenCalledTimes(1);
    });
  });

  describe("readySignal", () => {
    const makeReadyPool = (size = 2) =>
      new WorkerPool<string, string>(
        "/fake/worker.js",
        size,
        {},
        { readySignal: true },
      );
    const ready = (worker: FakeWorker) =>
      worker.emit("message", { ready: true });

    it("does not stop a trimmed worker until it has loaded", async () => {
      const pool = makeReadyPool(3);
      const trimmed = pool.shrink(1);
      expect(pool.size).toBe(1);
      expect(workers.some((w) => w.terminate.mock.calls.length)).toBe(false);
      for (const w of workers) ready(w);
      await trimmed;
      expect(workers.filter((w) => w.terminate.mock.calls.length)).toHaveLength(
        2,
      );
      await pool.terminate();
    });

    it("waits for every worker to load before terminate() stops it", async () => {
      const pool = makeReadyPool(2);
      let done = false;
      const terminated = pool.terminate().then(() => (done = true));
      await Promise.resolve();
      expect(workers[0].terminate).not.toHaveBeenCalled();
      ready(workers[0]);
      ready(workers[1]);
      await terminated;
      expect(done).toBe(true);
      expect(workers[0].terminate).toHaveBeenCalled();
      expect(workers[1].terminate).toHaveBeenCalled();
    });

    it("does not wait for a worker that exits before it loads", async () => {
      const pool = makeReadyPool(1);
      const terminated = pool.terminate();
      workers[0].emit("exit", 1);
      await expect(terminated).resolves.toBeUndefined();
    });

    /** Advance fake time while the worker's thread spends it busy or waiting. */
    const spend = async (worker: FakeWorker, ms: number, busy: boolean) => {
      for (let left = ms; left > 0; left -= 100) {
        const step = Math.min(100, left);
        if (busy) worker.loop.active += step;
        else worker.loop.idle += step;
        await vi.advanceTimersByTimeAsync(step);
      }
    };

    it("never terminates a worker that is still evaluating past the grace period, and stops it once it loads", async () => {
      vi.useFakeTimers();
      try {
        const pool = makeReadyPool(1);
        let done = false;
        const terminated = pool.terminate().then(() => (done = true));
        // A bascik.config.ts that works for a minute at load time: slow, not stuck.
        await spend(workers[0], 60_000, true);
        expect(workers[0].terminate).not.toHaveBeenCalled();
        expect(done).toBe(false);
        ready(workers[0]);
        await terminated;
        expect(workers[0].terminate).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("terminates a worker that never loads once it is waiting rather than evaluating", async () => {
      vi.useFakeTimers();
      try {
        const pool = makeReadyPool(1);
        const terminated = pool.terminate();
        await spend(workers[0], 9_000, false);
        expect(workers[0].terminate).not.toHaveBeenCalled();
        // Past the grace, the first check that finds it waiting ends it.
        await spend(workers[0], 2_100, false);
        expect(workers[0].terminate).toHaveBeenCalledTimes(1);
        await terminated;
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps waiting while a stuck-looking worker is busy, and terminates it only after it starts waiting", async () => {
      vi.useFakeTimers();
      try {
        const pool = makeReadyPool(1);
        const terminated = pool.terminate();
        await spend(workers[0], 20_000, true);
        expect(workers[0].terminate).not.toHaveBeenCalled();
        await spend(workers[0], 1_100, false);
        expect(workers[0].terminate).toHaveBeenCalledTimes(1);
        await terminated;
      } finally {
        vi.useRealTimers();
      }
    });

    it("counts an event loop it cannot read as busy, never as waiting", async () => {
      vi.useFakeTimers();
      try {
        const pool = makeReadyPool(1);
        workers[0].performance.eventLoopUtilization.mockImplementation(() => {
          throw new Error("not available");
        });
        let done = false;
        const terminated = pool.terminate().then(() => (done = true));
        await vi.advanceTimersByTimeAsync(30_000);
        expect(workers[0].terminate).not.toHaveBeenCalled();
        // An exit still ends the wait.
        workers[0].emit("exit", 1);
        await terminated;
        expect(done).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("trims a slow worker only once it loads, and a busy trim never blocks the rest of the pool", async () => {
      vi.useFakeTimers();
      try {
        const pool = makeReadyPool(2);
        // The first idle worker is the one trimmed.
        const [slow, kept] = workers;
        const trimmed = pool.shrink(1);
        expect(pool.size).toBe(1);
        ready(kept);
        const task = pool.run("t1");
        completeWith(kept, "r1");
        await expect(task).resolves.toBe("r1");
        await spend(slow, 15_000, true);
        expect(slow.terminate).not.toHaveBeenCalled();
        ready(slow);
        await trimmed;
        expect(slow.terminate).toHaveBeenCalledTimes(1);
        expect(kept.terminate).not.toHaveBeenCalled();
        await pool.terminate();
      } finally {
        vi.useRealTimers();
      }
    });

    it("calls onSlowLoad once when a stop waits past the grace period, and never for an abandoned pool", async () => {
      vi.useFakeTimers();
      try {
        const onSlowLoad = vi.fn();
        const pool = new WorkerPool<string, string>(
          "/fake/worker.js",
          2,
          {},
          { readySignal: true, onSlowLoad },
        );
        const terminated = pool.terminate();
        await vi.advanceTimersByTimeAsync(9_000);
        expect(onSlowLoad).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(onSlowLoad).toHaveBeenCalledTimes(1);
        for (const w of workers) ready(w);
        await terminated;

        const quiet = vi.fn();
        const abandoned = new WorkerPool<string, string>(
          "/fake/worker.js",
          1,
          {},
          { readySignal: true, onSlowLoad: quiet },
        );
        const exiting = abandoned.terminate({ abandon: true });
        await vi.advanceTimersByTimeAsync(15_000);
        ready(workers[workers.length - 1]);
        await exiting;
        expect(quiet).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops the worker as usual when onSlowLoad throws", async () => {
      vi.useFakeTimers();
      try {
        const pool = new WorkerPool<string, string>(
          "/fake/worker.js",
          1,
          {},
          {
            readySignal: true,
            onSlowLoad: () => {
              throw new Error("reporter failed");
            },
          },
        );
        const terminated = pool.terminate();
        await vi.advanceTimersByTimeAsync(12_000);
        ready(workers[0]);
        await expect(terminated).resolves.toBeUndefined();
        expect(workers[0].terminate).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("never takes the ready signal for a task result", async () => {
      const pool = makeReadyPool(1);
      const task = pool.run("t1");
      // Loading finishes after the task was queued on the port.
      ready(workers[0]);
      let settled = false;
      void task.then(() => (settled = true));
      await Promise.resolve();
      expect(settled).toBe(false);
      completeWith(workers[0], "r1");
      await expect(task).resolves.toBe("r1");
      await pool.terminate();
    });

    it("stops a loaded worker at once", async () => {
      const pool = makeReadyPool(2);
      for (const w of workers) ready(w);
      await pool.shrink(1);
      expect(workers.filter((w) => w.terminate.mock.calls.length)).toHaveLength(
        1,
      );
      await pool.terminate();
    });
  });

  // An external `worker.terminate()` stops a thread wherever it is, and V8
  // can abort the whole process when that lands while the worker is still
  // allocating code ("Check failed: jit_page.has_value()", Node 24's wasm
  // code GC race, nodejs/node#66366). A pool whose workers understand a stop
  // message asks them to end themselves instead, and terminates only a
  // worker that does not.
  describe("stopSignal", () => {
    const STOP = { stop: true };
    const makeStopPool = (size = 2, readySignal = false) =>
      new WorkerPool<string, string>(
        "/fake/worker.js",
        size,
        {},
        { stopSignal: true, readySignal },
      );
    const stopsPosted = (worker: FakeWorker) =>
      worker.postMessage.mock.calls.filter(
        ([message]) => JSON.stringify(message) === JSON.stringify(STOP),
      ).length;

    it("asks every worker to stop and waits for it to exit instead of terminating it", async () => {
      const pool = makeStopPool(2);
      let done = false;
      const terminated = pool.terminate().then(() => (done = true));
      await Promise.resolve();
      for (const w of workers) expect(stopsPosted(w)).toBe(1);
      expect(done).toBe(false);
      for (const w of workers) w.emit("exit", 0);
      await terminated;
      for (const w of workers) expect(w.terminate).not.toHaveBeenCalled();
    });

    it("asks a trimmed worker to stop and never replaces it when it exits", async () => {
      const pool = makeStopPool(3);
      const trimmed = pool.shrink(1);
      const stopped = workers.filter((w) => stopsPosted(w) === 1);
      expect(stopped).toHaveLength(2);
      for (const w of stopped) w.emit("exit", 0);
      await trimmed;
      expect(WorkerMock).toHaveBeenCalledTimes(3);
      expect(pool.size).toBe(1);
      for (const w of workers) expect(w.terminate).not.toHaveBeenCalled();
      await pool.terminate();
    });

    it("terminates a worker that ignores the stop message after a grace period", async () => {
      vi.useFakeTimers();
      try {
        const pool = makeStopPool(1);
        const terminated = pool.terminate();
        await vi.advanceTimersByTimeAsync(0);
        expect(stopsPosted(workers[0])).toBe(1);
        await vi.advanceTimersByTimeAsync(2_500);
        expect(workers[0].terminate).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(workers[0].terminate).toHaveBeenCalledTimes(1);
        await terminated;
      } finally {
        vi.useRealTimers();
      }
    });

    it("neither asks nor terminates a worker that already exited on its own", async () => {
      const pool = makeStopPool(1);
      const first = workers[0];
      // An idle worker that exits by itself is retired and replaced.
      first.emit("exit", 0);
      expect(WorkerMock).toHaveBeenCalledTimes(2);
      expect(stopsPosted(first)).toBe(0);
      expect(first.terminate).not.toHaveBeenCalled();
      const replacement = workers[1];
      const terminated = pool.terminate();
      await Promise.resolve();
      replacement.emit("exit", 0);
      await expect(terminated).resolves.toBeUndefined();
      expect(first.terminate).not.toHaveBeenCalled();
    });

    it("terminates at once a worker that cannot receive the stop message", async () => {
      const pool = makeStopPool(1);
      workers[0].postMessage.mockImplementation(() => {
        throw new Error("port closed");
      });
      await pool.terminate();
      expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    });

    it("rejects queued and in-flight tasks as before while the workers stop", async () => {
      const pool = makeStopPool(1);
      const running = pool.run("t1");
      const queued = pool.run("t2");
      const terminated = pool.terminate();
      await expect(queued).rejects.toThrow("before task ran");
      await expect(running).rejects.toThrow("in flight");
      // A result the worker still posts while stopping settles nothing.
      completeWith(workers[0], "late");
      workers[0].emit("exit", 0);
      await terminated;
      expect(workers[0].terminate).not.toHaveBeenCalled();
    });

    it("with readySignal, sends the stop message only once the worker has loaded", async () => {
      const pool = makeStopPool(1, true);
      const terminated = pool.terminate();
      await Promise.resolve();
      expect(stopsPosted(workers[0])).toBe(0);
      workers[0].emit("message", { ready: true });
      await new Promise((resolve) => setImmediate(resolve));
      expect(stopsPosted(workers[0])).toBe(1);
      workers[0].emit("exit", 0);
      await terminated;
      expect(workers[0].terminate).not.toHaveBeenCalled();
    });

    it("with readySignal, terminates a stuck worker that never loaded without asking it to stop", async () => {
      vi.useFakeTimers();
      try {
        const pool = makeStopPool(1, true);
        const terminated = pool.terminate();
        // Waiting (idle event loop), not evaluating.
        workers[0].loop.idle = 1;
        await vi.advanceTimersByTimeAsync(9_000);
        workers[0].loop.idle = 9_000;
        expect(stopsPosted(workers[0])).toBe(0);
        expect(workers[0].terminate).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1_000);
        workers[0].loop.idle = 11_000;
        // A worker still in its module graph has no listener for the stop
        // message, so waiting STOP_GRACE_MS for a reply would only push the
        // terminate() to the exit bound.
        await vi.advanceTimersByTimeAsync(1_000);
        expect(stopsPosted(workers[0])).toBe(0);
        expect(workers[0].terminate).toHaveBeenCalledTimes(1);
        await terminated;
      } finally {
        vi.useRealTimers();
      }
    });

    it("with readySignal, asks a slow worker to stop once it loads instead of terminating it at the deadline", async () => {
      vi.useFakeTimers();
      try {
        const pool = makeStopPool(1, true);
        const terminated = pool.terminate();
        for (let t = 0; t < 30_000; t += 500) {
          workers[0].loop.active += 500;
          await vi.advanceTimersByTimeAsync(500);
        }
        expect(stopsPosted(workers[0])).toBe(0);
        expect(workers[0].terminate).not.toHaveBeenCalled();
        workers[0].emit("message", { ready: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(stopsPosted(workers[0])).toBe(1);
        workers[0].emit("exit", 0);
        await terminated;
        expect(workers[0].terminate).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("never sends the stop message to a pool's workers without the option", async () => {
      const pool = makePool(1);
      await pool.terminate();
      expect(stopsPosted(workers[0])).toBe(0);
      expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    });
  });
});
