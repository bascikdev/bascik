/**
 * @module event-stream
 *
 * Machine-readable events from the dev server and the build
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * A tool that drives Bascik (an editor, a test runner, a coding agent) needs
 * to know what happened without reading terminal text: the server is ready
 * at this URL, a save rebuilt these files, this script ran for so long, this
 * file failed at that line. Every such fact is one event: a JSON object with
 * `time` (ISO 8601) and `kind`, described by {@link BascikEventBody}.
 *
 * Where events go:
 *   - `--events <path>` (or `BASCIK_EVENTS`) appends them to a file as NDJSON,
 *     one object per line; `--events -` writes them to stdout, and every
 *     human-readable line moves to stderr so the stream stays parseable.
 *     Dev server and `--build` only.
 *   - The dev server always keeps the last {@link EVENT_BACKLOG_LIMIT} events
 *     in memory and serves them, then every new one, as server-sent events at
 *     `GET /__bascik/events` (see {@link attachEventStreamClient}).
 *
 * One writer: only the main thread writes. A page worker thread hands each
 * event to its pool over its message port ({@link installEventRelay},
 * {@link EVENT_RELAY_KEY}); the port is ordered, so a worker's events arrive
 * before the result of the page that produced them.
 *
 * Rules (each one tested in event-stream.test.ts):
 *   - A bad target fails at startup ({@link openEventSink} throws a message
 *     that names the path and what is wrong with it).
 *   - A write that fails later (disk full, the reader closed the pipe) warns
 *     once and stops writing events there; it never ends the process.
 *   - The backlog is a fixed ring: the oldest event is dropped at the cap.
 *   - An SSE client with more than {@link EVENT_CLIENT_BUFFER_LIMIT_BYTES}
 *     waiting to be sent is disconnected; it can reconnect and read the
 *     backlog again. At most {@link MAX_EVENT_STREAM_CLIENTS} clients.
 */

import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  BuildScriptError,
  ComponentCssSyntaxError,
  ComponentSyntaxError,
  ServerScriptError,
  locateBuildError,
} from "./build-error.ts";
import { stripColors } from "./colors.ts";
import type { BascikResponse } from "./server.ts";

/** The schema version, sent in every `hello`. Raised when a field changes meaning or goes away. */
export const EVENT_SCHEMA_VERSION = 1;

/** How many events the dev server keeps for SSE replay. Older ones are dropped. */
export const EVENT_BACKLOG_LIMIT = 500;

/** Most SSE clients on `/__bascik/events` at once; one more gets a 503. */
export const MAX_EVENT_STREAM_CLIENTS = 20;

/** Bytes an SSE client may have waiting to be sent before it is disconnected (1 MiB). */
export const EVENT_CLIENT_BUFFER_LIMIT_BYTES = 1024 * 1024;

/** Interval of the SSE comment that keeps idle connections open and finds dead ones. */
export const EVENT_STREAM_HEARTBEAT_MS = 20_000;

/**
 * How long one write to a pipe (`--events -`) may wait for a reader that is
 * not reading before it counts as a failed write.
 */
export const EVENT_PIPE_STALL_LIMIT_MS = 1_000;

/** The environment form of `--events`. The flag wins over it. */
export const EVENTS_ENV_VAR = "BASCIK_EVENTS";

/**
 * Most bytes one serialized event may take. A longer one is shortened by
 * {@link boundEvent}, so the replayed backlog is at most
 * {@link EVENT_BACKLOG_LIMIT} x this (about 1 MB) by construction.
 */
export const EVENT_MAX_BYTES = 2048;

/** Appended to a string {@link boundEvent} shortened. */
export const EVENT_TRUNCATED_MARK = "… (truncated)";

/** The key of a worker-to-main message that carries an event, never a page result. */
export const EVENT_RELAY_KEY = "bascik:event";

/** The SSE path, below `base`. */
export const EVENT_STREAM_PATH = "/__bascik/events";

export type ScriptEventType =
  "build" | "build-once" | "routes" | "server" | "stream";

/**
 * Stable identifiers for what failed. A tool can branch on them; the message
 * is for people and may change wording.
 */
export type ErrorEventCode =
  | "build-script"
  | "routes-script"
  | "server-script"
  | "component-syntax"
  | "component-css-syntax"
  | "page"
  | "exec"
  | "watch"
  | "other";

export type BascikEventBody =
  | {
      kind: "hello";
      /** {@link EVENT_SCHEMA_VERSION}. */
      version: number;
      /** The installed `@bascik/bascik` version. */
      bascik: string;
      mode: "dev" | "build";
    }
  | { kind: "ready"; url: string }
  | {
      kind: "rebuild";
      files: string[];
      ms: number;
      /** Time from the first observed edit until work started. */
      waitMs?: number;
      /** How many more files changed than `files` lists (set only when shortened). */
      more?: number;
    }
  | {
      kind: "script";
      type: ScriptEventType;
      file: string;
      ms: number;
      ok: boolean;
    }
  | {
      kind: "error";
      code: ErrorEventCode;
      message: string;
      file?: string;
      line?: number;
      column?: number;
    }
  | { kind: "exec"; name: string; ms: number; exitCode: number | null }
  /** `--build` only: the last event, whether the build succeeded or not. */
  | { kind: "done"; ok: boolean; ms: number };

export type BascikEvent = { time: string } & BascikEventBody;

// ─── Serializer ──────────────────────────────────────────────────────────────

/**
 * One NDJSON line. `JSON.stringify` escapes every newline inside a string, so
 * the only newline is the one that ends the line.
 */
export const serializeEvent = (event: BascikEvent): string =>
  `${JSON.stringify(event)}\n`;

/** One SSE frame carrying the same object. */
export const eventFrame = (event: BascikEvent, id?: string): string =>
  `${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(event)}\n\n`;

/** Whole milliseconds, never negative. */
export const elapsedMs = (startedAt: number): number =>
  Math.max(0, Math.round(performance.now() - startedAt));

const eventBytes = (event: object): number =>
  Buffer.byteLength(JSON.stringify(event), "utf8");

const shorten = (text: string, chars: number): string =>
  text.length <= chars ? text : text.slice(0, chars) + EVENT_TRUNCATED_MARK;

/**
 * Keep an event within {@link EVENT_MAX_BYTES}. Most events already fit and
 * are returned as they are. Otherwise, in this order and only as far as
 * needed: the `files` list is halved (its first entries kept, `more` counting
 * the rest), then each long string (`message`, `file`, `url`, `name`, each
 * entry of `files`) is halved, with {@link EVENT_TRUNCATED_MARK} at the cut.
 * Every step at least halves something, so it ends after O(log n) steps, each
 * O(EVENT_MAX_BYTES) once the first cut has brought strings down to it.
 */
export const boundEvent = (event: BascikEvent): BascikEvent => {
  if (eventBytes(event) <= EVENT_MAX_BYTES) return event;
  const bounded = { ...event } as Record<string, unknown>;
  const fits = (): boolean => eventBytes(bounded) <= EVENT_MAX_BYTES;
  if (Array.isArray(bounded.files)) {
    const all = bounded.files as string[];
    let files = all.map((file) => shorten(file, EVENT_MAX_BYTES));
    bounded.files = files;
    while (!fits() && files.length > 1) {
      files = files.slice(0, Math.ceil(files.length / 2));
      bounded.files = files;
      bounded.more = all.length - files.length;
    }
  }
  for (const key of ["message", "file", "url", "name"]) {
    if (typeof bounded[key] === "string")
      bounded[key] = shorten(bounded[key] as string, EVENT_MAX_BYTES);
  }
  let chars = EVENT_MAX_BYTES;
  while (!fits() && chars > 1) {
    chars = Math.floor(chars / 2);
    for (const key of ["message", "file", "url", "name"]) {
      const value = bounded[key];
      if (typeof value === "string" && value.length > chars)
        bounded[key] = shorten(stripMark(value), chars);
    }
    if (Array.isArray(bounded.files))
      bounded.files = (bounded.files as string[]).map((file) =>
        file.length > chars ? shorten(stripMark(file), chars) : file,
      );
  }
  return bounded as BascikEvent;
};

const stripMark = (text: string): string =>
  text.endsWith(EVENT_TRUNCATED_MARK)
    ? text.slice(0, -EVENT_TRUNCATED_MARK.length)
    : text;

// ─── Ring buffer ─────────────────────────────────────────────────────────────

/** A fixed-size ring: `push` is O(1) and drops the oldest at the cap; `toArray` is O(size). */
export class EventRing {
  readonly capacity: number;
  readonly #items: (BascikEvent | undefined)[];
  #start = 0;
  #size = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.#items = new Array(capacity);
  }

  get size(): number {
    return this.#size;
  }

  push(event: BascikEvent): void {
    if (this.capacity === 0) return;
    if (this.#size < this.capacity) {
      this.#items[(this.#start + this.#size) % this.capacity] = event;
      this.#size++;
      return;
    }
    this.#items[this.#start] = event;
    this.#start = (this.#start + 1) % this.capacity;
  }

  /** Oldest first. */
  toArray(): BascikEvent[] {
    const out: BascikEvent[] = [];
    for (let i = 0; i < this.#size; i++)
      out.push(this.#items[(this.#start + i) % this.capacity]!);
    return out;
  }
}

// ─── Sinks (file or stdout) ──────────────────────────────────────────────────

export interface EventSink {
  /** Where the events go, as the user named it: a path, or `-`. */
  readonly target: string;
  write(text: string): void;
  close(): void;
}

const sleepCell = new Int32Array(new SharedArrayBuffer(4));

/**
 * Write all of `text` to `fd`. A pipe whose reader is slow answers EAGAIN;
 * the write waits for it in 1 ms steps, up to `stallLimitMs` without any
 * progress, then throws. The wait blocks this thread (the event loop), so a
 * reader that stops reading costs one write about `stallLimitMs` once; the
 * failure then stops all event writing.
 */
export const writeFully = (
  fd: number,
  text: string,
  stallLimitMs: number = EVENT_PIPE_STALL_LIMIT_MS,
  write: typeof writeSync = writeSync,
): void => {
  let buffer = Buffer.from(text, "utf8");
  let waitedMs = 0;
  while (buffer.length > 0) {
    try {
      const written = write(fd, buffer);
      buffer = buffer.subarray(written);
      // The reader is moving: the stall budget is for a reader that is not.
      if (written > 0) waitedMs = 0;
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException)?.code !== "EAGAIN" ||
        waitedMs >= stallLimitMs
      )
        throw error;
      Atomics.wait(sleepCell, 0, 0, 1);
      waitedMs++;
    }
  }
};

/** Why an events target cannot be opened, in words that say what to do. */
const openFailureMessage = (
  source: string,
  target: string,
  path: string,
  error: NodeJS.ErrnoException,
): string => {
  const prefix = `[bascik] error: ${source} "${target}"`;
  switch (error.code) {
    case "ENOENT":
    case "ENOTDIR":
    case "EEXIST":
      return `${prefix}: cannot create the folder ${dirname(path)}, because a file is in the way. Name a path whose folders are folders.`;
    case "EISDIR":
      return `${prefix} is a folder. Name a file, such as ${join(target, "events.ndjson")}.`;
    case "EACCES":
    case "EPERM":
      return `${prefix}: permission denied writing ${path}. Name a file you can write.`;
    default:
      return `${prefix}: cannot open ${path} (${error.code ?? "error"}): ${error.message}`;
  }
};

/**
 * Open the events target, or throw a message that names it. `-` is stdout.
 * Its folder is created when missing. A file is opened for appending, so a
 * second run adds to it; each run starts
 * with its own `hello`. `source` names where the target came from
 * (`--events` or `BASCIK_EVENTS`).
 */
export const openEventSink = (
  target: string,
  source: string,
  cwd: string = process.cwd(),
): EventSink => {
  if (target === "-") {
    return { target, write: (text) => writeFully(1, text), close: () => {} };
  }
  const path = resolve(cwd, target);
  let fd: number;
  try {
    // A missing folder is created, as `--log` creates its own.
    mkdirSync(dirname(path), { recursive: true });
    fd = openSync(path, "a");
    // Windows opens a folder for appending without an error, where POSIX
    // refuses it with EISDIR: check, so a folder fails the same everywhere.
    if (fstatSync(fd).isDirectory()) {
      closeSync(fd);
      throw Object.assign(new Error(`EISDIR: ${path}`), { code: "EISDIR" });
    }
  } catch (error) {
    throw new Error(
      openFailureMessage(source, target, path, error as NodeJS.ErrnoException),
    );
  }
  return {
    target,
    write: (text) => writeFully(fd, text),
    close: () => {
      try {
        closeSync(fd);
      } catch {}
    },
  };
};

// ─── The bus ─────────────────────────────────────────────────────────────────

let sink: EventSink | null = null;
let backlog: EventRing | null = null;
let relay: ((event: BascikEvent) => void) | null = null;
let helloBody: Extract<BascikEventBody, { kind: "hello" }> | null = null;
/** The latest `ready`, kept beside the backlog so a late client always gets it. */
let lastReady: BascikEvent | null = null;
const subscribers = new Set<(event: BascikEvent) => void>();
/**
 * Each recorded event's place in this run, for the SSE `id:` field
 * (`<run>-<n>`). A client that reconnects sends the last id it saw as
 * `Last-Event-ID` and gets only newer events; `run` changes with every dev
 * server start, so an id from an earlier run replays everything kept.
 */
const runId = randomUUID().slice(0, 8);
let eventCount = 0;
const eventNumbers = new WeakMap<BascikEvent, number>();
const sseId = (event: BascikEvent): string | undefined => {
  const n = eventNumbers.get(event);
  return n === undefined ? undefined : `${runId}-${n}`;
};
/** The event number in a `Last-Event-ID` of this run, or -1 for none or another run's. */
const lastSeenNumber = (lastEventId: string | undefined): number => {
  const match = /^([0-9a-f]{8})-(\d+)$/.exec(lastEventId?.trim() ?? "");
  return match && match[1] === runId ? Number(match[2]) : -1;
};
let warn: (message: string) => void = (message) => console.warn(message);

/** Whether this thread records events (a sink, the dev backlog, or a relay to the main thread). */
export const eventsRecorded = (): boolean =>
  sink !== null || backlog !== null || relay !== null;

/** True when events go to stdout (`--events -`): human output belongs on stderr then. */
export const eventsUseStdout = (): boolean => sink?.target === "-";

const writeToSink = (event: BascikEvent): void => {
  if (!sink) return;
  try {
    sink.write(serializeEvent(event));
  } catch (error) {
    const failed = sink;
    sink = null;
    failed.close();
    const code = (error as NodeJS.ErrnoException)?.code;
    warn(
      `[bascik] warning: could not write events to ${failed.target === "-" ? "stdout" : failed.target}` +
        `${code ? ` (${code})` : ""}: ${error instanceof Error ? error.message : String(error)}. ` +
        `No more events are written there; Bascik keeps running.`,
    );
  }
};

const deliver = (event: BascikEvent): void => {
  if (event.kind === "ready") lastReady = event;
  eventNumbers.set(event, ++eventCount);
  writeToSink(event);
  backlog?.push(event);
  for (const subscriber of subscribers) subscriber(event);
};

/**
 * Record one event. Returns at once when nothing records: no sink, no dev backlog, no
 * relay (`bascik --server`, a build without `--events`).
 */
export const emitEvent = (body: BascikEventBody): void => {
  if (!eventsRecorded()) return;
  const event = boundEvent({
    time: new Date().toISOString(),
    ...body,
  } as BascikEvent);
  if (relay) relay(event);
  else deliver(event);
};

/** An event a page worker relayed: already stamped, recorded as it is. */
export const acceptRelayedEvent = (event: unknown): void => {
  if (sink === null && backlog === null) return;
  if (
    typeof event !== "object" ||
    event === null ||
    typeof (event as BascikEvent).kind !== "string" ||
    typeof (event as BascikEvent).time !== "string"
  )
    return;
  deliver(boundEvent(event as BascikEvent));
};

/** In a page worker: send every event to the main thread instead of recording it here. */
export const installEventRelay = (send: (event: BascikEvent) => void): void => {
  relay = send;
};

/**
 * Start writing events to `target` and write `hello` first. Throws (from
 * {@link openEventSink}) for a target that cannot be opened.
 */
export const startEventSink = (
  target: string,
  source: string,
  hello: Extract<BascikEventBody, { kind: "hello" }>,
  cwd?: string,
): void => useEventSink(openEventSink(target, source, cwd), hello);

/** Write events to an open sink, `hello` first (the seam unit tests use). */
export const useEventSink = (
  opened: EventSink,
  hello: Extract<BascikEventBody, { kind: "hello" }>,
): void => {
  sink = opened;
  helloBody = hello;
  writeToSink({ time: new Date().toISOString(), ...hello });
};

/** Dev server: keep the last {@link EVENT_BACKLOG_LIMIT} events for SSE replay. */
export const startEventBacklog = (
  hello: Extract<BascikEventBody, { kind: "hello" }>,
  capacity: number = EVENT_BACKLOG_LIMIT,
): void => {
  backlog ??= new EventRing(capacity);
  helloBody = hello;
};

/** The events kept for replay, oldest first (empty outside the dev server). */
export const eventBacklog = (): BascikEvent[] => backlog?.toArray() ?? [];

/** Listen for every new event; returns the unsubscribe. */
export const subscribeEvents = (
  listener: (event: BascikEvent) => void,
): (() => void) => {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
};

/**
 * Move every human-readable line written to stdout (console.log, worker
 * output piped through `process.stdout`) to stderr, so stdout carries only
 * events. The events themselves are written to file descriptor 1 directly.
 */
export const moveHumanOutputToStderr = (): void => {
  const stderr = process.stderr;
  process.stdout.write = stderr.write.bind(
    stderr,
  ) as typeof process.stdout.write;
};

export const _resetEventStreamForTesting = (
  options: { warn?: (message: string) => void } = {},
): void => {
  sink?.close();
  sink = null;
  backlog = null;
  relay = null;
  helloBody = null;
  lastReady = null;
  subscribers.clear();
  for (const client of [...clients]) closeClient(client);
  warn = options.warn ?? ((message) => console.warn(message));
};

// ─── Error events ────────────────────────────────────────────────────────────

/** Walk `error` and its `cause` chain (cycle-safe), outermost first. */
const causeChain = (error: unknown): unknown[] => {
  const chain: unknown[] = [];
  const seen = new Set<unknown>();
  let current = error;
  while (
    typeof current === "object" &&
    current !== null &&
    !seen.has(current)
  ) {
    seen.add(current);
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
};

/** The stable code for one failure (not an aggregate), from its class or its message header. */
export const errorCodeOf = (error: unknown): ErrorEventCode => {
  // A wrapper that joins failures (the compile scope's AggregateError) is
  // named by its first failure, the one `locateBuildError` reports.
  if (error instanceof AggregateError && error.errors.length > 0)
    return errorCodeOf(error.errors[0]);
  const chain = causeChain(error);
  for (const value of chain) {
    if (value instanceof BuildScriptError) return "build-script";
    if (value instanceof ComponentCssSyntaxError) return "component-css-syntax";
    if (value instanceof ComponentSyntaxError) return "component-syntax";
    if (value instanceof ServerScriptError) return "server-script";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("[bascik] build script error")) return "build-script";
  if (message.includes("[bascik] routes script error")) return "routes-script";
  if (message.includes("[bascik] server script error")) return "server-script";
  if (/\[bascik\] exec "/.test(message)) return "exec";
  if (chain.some((value) => (value as Error).name === "PageProcessingError"))
    return "page";
  return "other";
};

const projectPath = (path: string): string =>
  relative(process.cwd(), resolve(process.cwd(), path)).replace(/\\/g, "/") ||
  ".";

/**
 * One `error` event body per failure in `error`: an aggregate (a build with
 * several page errors, several failures joined) is split into its parts, to
 * any depth. O(number of failures).
 */
export const errorEventsOf = (
  error: unknown,
): Extract<BascikEventBody, { kind: "error" }>[] => {
  const out: Extract<BascikEventBody, { kind: "error" }>[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (value instanceof AggregateError && !seen.has(value)) {
      seen.add(value);
      for (const child of value.errors) visit(child);
      return;
    }
    const located = locateBuildError(value);
    const pagePath = (value as { pagePath?: unknown } | null)?.pagePath;
    const file =
      located?.file ??
      (typeof pagePath === "string" ? projectPath(pagePath) : undefined);
    // The located failure's own message, without the stage a page error
    // puts in front of it ("transpile page: ").
    const own = causeChain(value).find(
      (link) =>
        link instanceof BuildScriptError ||
        link instanceof ComponentSyntaxError ||
        link instanceof ServerScriptError,
    );
    const messageOf = own ?? value;
    out.push({
      kind: "error",
      code: errorCodeOf(value),
      message: stripColors(
        messageOf instanceof Error ? messageOf.message : String(messageOf),
      ),
      ...(file !== undefined ? { file } : {}),
      ...(located?.line !== undefined ? { line: located.line } : {}),
      ...(located?.column !== undefined ? { column: located.column } : {}),
    });
  };
  visit(error);
  return out;
};

/** The emitters {@link forwardBuildErrorsAsEvents} already listens to. */
const forwardedEmitters = new WeakSet<object>();

/**
 * The dev server: every failure the browser overlay is told about (a
 * `build-error` on the event bus) is an `error` event too. Installed before
 * the dev server's first exec phase, so no failure comes before it; once per
 * emitter. A failure without a `code` gets the one its message's header names
 * (see {@link errorCodeOf}).
 */
export const forwardBuildErrorsAsEvents = (emitter: {
  on(
    name: "build-error",
    listener: (failure: {
      message: string;
      code?: ErrorEventCode;
      file?: string;
      line?: number;
      column?: number;
    }) => void,
  ): unknown;
}): void => {
  if (forwardedEmitters.has(emitter)) return;
  forwardedEmitters.add(emitter);
  emitter.on("build-error", (failure) =>
    emitEvent({
      kind: "error",
      code: failure.code ?? errorCodeOf(new Error(failure.message)),
      message: stripColors(failure.message),
      ...(failure.file !== undefined ? { file: failure.file } : {}),
      ...(failure.line !== undefined ? { line: failure.line } : {}),
      ...(failure.column !== undefined ? { column: failure.column } : {}),
    }),
  );
};

/** Record every failure in `error` as an `error` event. */
export const emitErrorEvents = (error: unknown): void => {
  if (!eventsRecorded()) return;
  for (const body of errorEventsOf(error)) emitEvent(body);
};

/**
 * Time one script run and record a `script` event when it settles: `ok`
 * when it resolved, not when it threw (the error is rethrown).
 */
export const timeScript = async <T>(
  type: ScriptEventType,
  file: string,
  run: () => Promise<T>,
): Promise<T> => {
  const startedAt = performance.now();
  try {
    const result = await run();
    emitEvent({
      kind: "script",
      type,
      file,
      ms: elapsedMs(startedAt),
      ok: true,
    });
    return result;
  } catch (error) {
    emitEvent({
      kind: "script",
      type,
      file,
      ms: elapsedMs(startedAt),
      ok: false,
    });
    throw error;
  }
};

// ─── SSE clients ─────────────────────────────────────────────────────────────

interface EventStreamClient {
  res: BascikResponse;
  unsubscribe: () => void;
  /** Bytes the replay left waiting when it ended; allowed on top of the live limit. */
  replayBytes: number;
}

const clients = new Set<EventStreamClient>();
let heartbeat: NodeJS.Timeout | null = null;

const closeClient = (client: EventStreamClient): void => {
  if (!clients.delete(client)) return;
  client.unsubscribe();
  try {
    client.res.close();
  } catch {}
  if (clients.size === 0 && heartbeat) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
};

/** Bytes the response has accepted but not yet sent. */
const bufferedBytes = (res: BascikResponse): number =>
  (res.writable as { writableLength?: number } | undefined)?.writableLength ??
  0;

/**
 * Write one frame. A client that is gone (ECONNRESET, EPIPE, a destroyed
 * stream) is closed and forgotten; nothing is thrown. For a live frame
 * (`checkBuffer`), so is a client with more than
 * {@link EVENT_CLIENT_BUFFER_LIMIT_BYTES} waiting beyond what its replay
 * left waiting (at most about 1 MB): it has stopped reading.
 * The replay on connect is not checked, because it is bounded by
 * construction (the hello, the ready and at most {@link EVENT_BACKLOG_LIMIT}
 * events of at most {@link EVENT_MAX_BYTES} each).
 */
const sendToClient = (
  client: EventStreamClient,
  frame: string,
  checkBuffer = true,
): void => {
  if (client.res.destroyed) {
    closeClient(client);
    return;
  }
  try {
    client.res.write(frame);
  } catch {
    closeClient(client);
    return;
  }
  if (
    checkBuffer &&
    bufferedBytes(client.res) >
      EVENT_CLIENT_BUFFER_LIMIT_BYTES + client.replayBytes
  )
    closeClient(client);
};

/** Whether one more client would be refused. */
export const eventStreamAtCapacity = (): boolean =>
  clients.size >= MAX_EVENT_STREAM_CLIENTS;

/** Open SSE clients, for tests and the shutdown handler. */
export const eventStreamClientCount = (): number => clients.size;

/**
 * Serve one SSE client whose 200 and headers are already sent: a `hello`,
 * the latest `ready` (when the ring no longer holds it), the backlog oldest
 * first, then every new event as it happens. A `lastEventId` of this run
 * (the `Last-Event-ID` a reconnecting client sends) leaves out every event it
 * already had. The caller checks {@link eventStreamAtCapacity} before
 * committing the 200.
 */
export const attachEventStreamClient = (
  res: BascikResponse,
  lastEventId?: string,
): void => {
  const client: EventStreamClient = {
    res,
    unsubscribe: () => {},
    replayBytes: 0,
  };
  const seen = lastSeenNumber(lastEventId);
  const isNew = (event: BascikEvent): boolean =>
    (eventNumbers.get(event) ?? 0) > seen;
  clients.add(client);
  res.on("close", () => closeClient(client));
  if (helloBody)
    sendToClient(
      client,
      eventFrame({ time: new Date().toISOString(), ...helloBody }),
      false,
    );
  const kept = eventBacklog();
  if (lastReady && !kept.includes(lastReady) && isNew(lastReady))
    sendToClient(client, eventFrame(lastReady, sseId(lastReady)), false);
  for (const event of kept) {
    if (!clients.has(client)) return;
    if (isNew(event))
      sendToClient(client, eventFrame(event, sseId(event)), false);
  }
  if (!clients.has(client)) return;
  // What the replay left waiting is allowed on top of the live limit, so a
  // client still reading a large replay is not dropped by the next event.
  client.replayBytes = bufferedBytes(res);
  client.unsubscribe = subscribeEvents((event) =>
    sendToClient(client, eventFrame(event, sseId(event))),
  );
  if (!heartbeat) {
    heartbeat = setInterval(() => {
      for (const open of [...clients]) sendToClient(open, ": ping\n\n");
    }, EVENT_STREAM_HEARTBEAT_MS);
    heartbeat.unref();
  }
};

/** Close every SSE client (server shutdown). */
export const closeEventStreamClients = (): void => {
  for (const client of [...clients]) closeClient(client);
};
