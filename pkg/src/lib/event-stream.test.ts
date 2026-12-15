import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BuildScriptError,
  ComponentCssSyntaxError,
  ServerScriptError,
} from "./build-error.ts";
import {
  EVENT_BACKLOG_LIMIT,
  EVENT_CLIENT_BUFFER_LIMIT_BYTES,
  EVENT_MAX_BYTES,
  EVENT_SCHEMA_VERSION,
  EVENT_TRUNCATED_MARK,
  EventRing,
  MAX_EVENT_STREAM_CLIENTS,
  _resetEventStreamForTesting,
  acceptRelayedEvent,
  attachEventStreamClient,
  boundEvent,
  closeEventStreamClients,
  emitErrorEvents,
  emitEvent,
  errorCodeOf,
  errorEventsOf,
  eventBacklog,
  eventFrame,
  eventStreamAtCapacity,
  eventStreamClientCount,
  eventsRecorded,
  eventsUseStdout,
  forwardBuildErrorsAsEvents,
  installEventRelay,
  moveHumanOutputToStderr,
  openEventSink,
  serializeEvent,
  startEventBacklog,
  startEventSink,
  timeScript,
  useEventSink,
  writeFully,
  type BascikEvent,
  type EventSink,
} from "./event-stream.ts";
import {
  PageProcessingAggregateError,
  PageProcessingError,
} from "./page-diagnostics.ts";
import type { BascikResponse } from "./server.ts";

const HELLO = {
  kind: "hello" as const,
  version: EVENT_SCHEMA_VERSION,
  bascik: "1.0.0",
  mode: "dev" as const,
};

const memorySink = (target = "memory"): EventSink & { lines: string[] } => {
  const lines: string[] = [];
  return {
    target,
    lines,
    write: (text) => {
      lines.push(text);
    },
    close: () => {},
  };
};

const parse = (lines: string[]): BascikEvent[] =>
  lines.map((line) => JSON.parse(line) as BascikEvent);

let warnings: string[] = [];
beforeEach(() => {
  warnings = [];
  _resetEventStreamForTesting({ warn: (message) => warnings.push(message) });
});
afterEach(() => _resetEventStreamForTesting());

describe("serializeEvent", () => {
  it("writes one JSON line with time first and the newline only at the end", () => {
    const line = serializeEvent({
      time: "2026-12-14T00:00:00.000Z",
      kind: "error",
      code: "build-script",
      message: 'first line\nsecond "line"\r\n ',
      file: "src/pages/index.html",
      line: 3,
    });
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toMatch(/[\n\r]/);
    expect(
      line.startsWith('{"time":"2026-12-14T00:00:00.000Z","kind":"error"'),
    ).toBe(true);
    expect(JSON.parse(line)).toMatchObject({
      message: 'first line\nsecond "line"\r\n ',
      line: 3,
    });
  });

  it("leaves out a field that is undefined", () => {
    const line = serializeEvent({
      time: "t",
      kind: "error",
      code: "other",
      message: "m",
      file: undefined,
    });
    expect(JSON.parse(line)).toEqual({
      time: "t",
      kind: "error",
      code: "other",
      message: "m",
    });
  });

  it("frames the same object as one SSE data line", () => {
    const event: BascikEvent = {
      time: "t",
      kind: "ready",
      url: "http://localhost:3000",
    };
    expect(eventFrame(event)).toBe(`data: ${JSON.stringify(event)}\n\n`);
  });
});

describe("boundEvent", () => {
  const bytes = (event: object) =>
    Buffer.byteLength(JSON.stringify(event), "utf8");

  it("returns an event that fits as it is", () => {
    const event: BascikEvent = {
      time: "2026-12-14T00:00:00.000Z",
      kind: "rebuild",
      files: ["src/pages/index.html"],
      ms: 3,
    };
    expect(boundEvent(event)).toBe(event);
  });

  it("shortens a long message to fit, marking the cut", () => {
    const bounded = boundEvent({
      time: "2026-12-14T00:00:00.000Z",
      kind: "error",
      code: "build-script",
      message: "x".repeat(50_000),
      file: "src/pages/index.html",
      line: 4,
    });
    expect(bytes(bounded)).toBeLessThanOrEqual(EVENT_MAX_BYTES);
    if (bounded.kind !== "error") throw new Error("kind");
    expect(bounded.message.endsWith(EVENT_TRUNCATED_MARK)).toBe(true);
    expect(bounded.message.slice(0, -EVENT_TRUNCATED_MARK.length)).toMatch(
      /^x+$/,
    );
    expect(bounded.kind === "error" && bounded.file).toBe(
      "src/pages/index.html",
    );
  });

  it("keeps a message of multi-byte characters within the byte limit", () => {
    const bounded = boundEvent({
      time: "2026-12-14T00:00:00.000Z",
      kind: "error",
      code: "other",
      message: "\u0001é📚".repeat(2000),
    });
    expect(bytes(bounded)).toBeLessThanOrEqual(EVENT_MAX_BYTES);
  });

  it("lists the first files of a long list and counts the rest in `more`", () => {
    const files = Array.from(
      { length: 400 },
      (_, i) => `src/pages/books/book-${i}.html`,
    );
    const bounded = boundEvent({
      time: "2026-12-14T00:00:00.000Z",
      kind: "rebuild",
      files,
      ms: 9,
    });
    expect(bytes(bounded)).toBeLessThanOrEqual(EVENT_MAX_BYTES);
    if (bounded.kind !== "rebuild") throw new Error("kind");
    expect(bounded.files).toEqual(files.slice(0, bounded.files.length));
    expect(bounded.files.length + bounded.more!).toBe(400);
  });

  it("is applied to every recorded event, relayed ones included", () => {
    startEventBacklog(HELLO);
    emitEvent({ kind: "error", code: "other", message: "y".repeat(10_000) });
    acceptRelayedEvent({
      time: "2026-12-14T00:00:00.000Z",
      kind: "error",
      code: "other",
      message: "z".repeat(10_000),
    });
    for (const event of eventBacklog())
      expect(bytes(event)).toBeLessThanOrEqual(EVENT_MAX_BYTES);
  });
});

describe("EventRing", () => {
  const event = (n: number): BascikEvent => ({
    time: String(n),
    kind: "rebuild",
    files: [`f${n}`],
    ms: n,
  });

  it("keeps everything up to the cap, oldest first", () => {
    const ring = new EventRing(3);
    ring.push(event(1));
    ring.push(event(2));
    expect(ring.toArray().map((e) => e.time)).toEqual(["1", "2"]);
  });

  it("drops the oldest at the cap and never grows past it", () => {
    const ring = new EventRing(3);
    for (let n = 1; n <= 10; n++) ring.push(event(n));
    expect(ring.size).toBe(3);
    expect(ring.toArray().map((e) => e.time)).toEqual(["8", "9", "10"]);
  });

  it("keeps nothing with a cap of zero", () => {
    const ring = new EventRing(0);
    ring.push(event(1));
    expect(ring.toArray()).toEqual([]);
  });

  it("is what the dev backlog uses: only the last events are replayed", () => {
    startEventBacklog(HELLO, 3);
    for (let n = 1; n <= 5; n++)
      emitEvent({ kind: "rebuild", files: [`f${n}`], ms: n });
    expect(eventBacklog().map((e) => (e as { ms: number }).ms)).toEqual([
      3, 4, 5,
    ]);
  });
});

describe("writeFully", () => {
  it("writes the rest after a partial write", () => {
    const written: string[] = [];
    const write = vi.fn((_fd: number, buffer: Buffer) => {
      const n = Math.min(3, buffer.length);
      written.push(buffer.subarray(0, n).toString());
      return n;
    });
    writeFully(9, "abcdefgh", 10, write as never);
    expect(written.join("")).toBe("abcdefgh");
  });

  it("waits through EAGAIN from a slow pipe reader", () => {
    let calls = 0;
    const write = vi.fn((_fd: number, buffer: Buffer) => {
      if (calls++ < 2)
        throw Object.assign(new Error("try again"), { code: "EAGAIN" });
      return buffer.length;
    });
    writeFully(9, "line\n", 50, write as never);
    expect(write).toHaveBeenCalledTimes(3);
  });

  it("throws once the reader has not read for longer than the stall limit", () => {
    const write = vi.fn(() => {
      throw Object.assign(new Error("try again"), { code: "EAGAIN" });
    });
    expect(() => writeFully(9, "line\n", 3, write as never)).toThrow(
      "try again",
    );
  });

  it("starts the stall budget again after every write that makes progress", () => {
    // Each byte is accepted only after two EAGAINs: 3 bytes take 6 waits in
    // all, more than the limit of 3, but never more than 2 in a row.
    let refusals = 0;
    const write = vi.fn((_fd: number, buffer: Buffer) => {
      if (refusals < 2) {
        refusals++;
        throw Object.assign(new Error("try again"), { code: "EAGAIN" });
      }
      refusals = 0;
      return Math.min(1, buffer.length);
    });
    expect(() => writeFully(9, "abc", 3, write as never)).not.toThrow();
    expect(write).toHaveBeenCalledTimes(9);
  });

  it("throws any other error at once", () => {
    const write = vi.fn(() => {
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    });
    expect(() => writeFully(9, "line\n", 1000, write as never)).toThrow(
      "no space",
    );
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe("openEventSink", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bascik-events-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("creates a missing folder, as --log does", async () => {
    const sink = openEventSink(".bascik/runs/events.ndjson", "--events", dir);
    sink.write("{}\n");
    sink.close();
    expect(
      await readFile(join(dir, ".bascik/runs/events.ndjson"), "utf8"),
    ).toBe("{}\n");
  });

  it("refuses a path through a file, naming the folder it cannot create", async () => {
    await writeFile(join(dir, "notes.txt"), "a file");
    expect(() =>
      openEventSink("notes.txt/events.ndjson", "--events", dir),
    ).toThrow(
      `[bascik] error: --events "notes.txt/events.ndjson": cannot create the folder ${join(dir, "notes.txt")}, because a file is in the way.`,
    );
  });

  it("refuses a folder, naming where it came from", async () => {
    await mkdir(join(dir, "logs"));
    // The same file is named however many slashes the folder was given with.
    for (const target of ["logs", "logs/", "logs///"])
      expect(() => openEventSink(target, "BASCIK_EVENTS", dir)).toThrow(
        `[bascik] error: BASCIK_EVENTS "${target}" is a folder. Name a file, such as ${join("logs", "events.ndjson")}.`,
      );
  });

  it("appends: a second run adds to the file after the first", async () => {
    for (const run of ["first", "second"]) {
      const sink = openEventSink("events.ndjson", "--events", dir);
      sink.write(`${run}\n`);
      sink.close();
    }
    expect(await readFile(join(dir, "events.ndjson"), "utf8")).toBe(
      "first\nsecond\n",
    );
  });

  it("names stdout `-`", () => {
    expect(openEventSink("-", "--events").target).toBe("-");
  });
});

describe("the event bus", () => {
  it("records nothing, and returns at once, when no sink or backlog is set", () => {
    expect(eventsRecorded()).toBe(false);
    emitEvent({ kind: "ready", url: "http://localhost:3000" });
    expect(eventBacklog()).toEqual([]);
  });

  it("writes hello first, then each event with an ISO time", () => {
    const sink = memorySink();
    useEventSink(sink, HELLO);
    emitEvent({ kind: "ready", url: "http://localhost:3001" });
    const events = parse(sink.lines);
    expect(events.map((e) => e.kind)).toEqual(["hello", "ready"]);
    expect(events[0]).toMatchObject({
      version: EVENT_SCHEMA_VERSION,
      bascik: "1.0.0",
    });
    expect(new Date(events[1].time).toISOString()).toBe(events[1].time);
  });

  it("warns once and stops writing when a write fails mid-run, without throwing", () => {
    let fail = false;
    const lines: string[] = [];
    const close = vi.fn();
    useEventSink(
      {
        target: "events.ndjson",
        write: (text) => {
          if (fail)
            throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
          lines.push(text);
        },
        close,
      },
      HELLO,
    );
    startEventBacklog(HELLO);
    fail = true;
    expect(() =>
      emitEvent({ kind: "ready", url: "http://localhost:3000" }),
    ).not.toThrow();
    emitEvent({ kind: "ready", url: "http://localhost:3000" });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      "could not write events to events.ndjson (ENOSPC)",
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(lines).toHaveLength(1);
    // The dev backlog keeps working without the file.
    expect(eventBacklog()).toHaveLength(2);
  });

  it("says stdout for a failed `-` target", () => {
    useEventSink(
      {
        target: "-",
        write: () => {
          throw Object.assign(new Error("broken pipe"), { code: "EPIPE" });
        },
        close: () => {},
      },
      HELLO,
    );
    expect(warnings[0]).toContain("could not write events to stdout (EPIPE)");
    expect(eventsUseStdout()).toBe(false);
  });

  it("reports stdout mode only while events go to stdout", () => {
    useEventSink(memorySink("-"), HELLO);
    expect(eventsUseStdout()).toBe(true);
  });

  it("opens the target through startEventSink and fails before writing for a bad one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bascik-events-"));
    try {
      await mkdir(join(dir, "taken"));
      expect(() => startEventSink("taken", "--events", HELLO, dir)).toThrow(
        "is a folder",
      );
      expect(eventsRecorded()).toBe(false);
      startEventSink("events.ndjson", "--events", HELLO, dir);
      emitEvent({ kind: "ready", url: "http://localhost:3000" });
      const lines = (await readFile(join(dir, "events.ndjson"), "utf8"))
        .trim()
        .split("\n");
      expect(parse(lines).map((e) => e.kind)).toEqual(["hello", "ready"]);
    } finally {
      _resetEventStreamForTesting();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("in a page worker hands events to the relay instead of recording them", () => {
    const relayed: BascikEvent[] = [];
    installEventRelay((event) => relayed.push(event));
    emitEvent({ kind: "exec", name: "scripts/a.ts", ms: 1, exitCode: 0 });
    expect(relayed).toHaveLength(1);
    expect(relayed[0]).toMatchObject({ kind: "exec", name: "scripts/a.ts" });
    expect(typeof relayed[0].time).toBe("string");
    expect(eventBacklog()).toEqual([]);
  });

  it("records a relayed event as it came, and ignores a message that is not one", () => {
    const sink = memorySink();
    useEventSink(sink, HELLO);
    acceptRelayedEvent({
      time: "2026-12-14T00:00:00.000Z",
      kind: "rebuild",
      files: [],
      ms: 0,
    });
    acceptRelayedEvent(null);
    acceptRelayedEvent({ kind: "rebuild" });
    acceptRelayedEvent("rebuild");
    const events = parse(sink.lines);
    expect(events.map((e) => e.kind)).toEqual(["hello", "rebuild"]);
    expect(events[1].time).toBe("2026-12-14T00:00:00.000Z");
  });
});

describe("timeScript", () => {
  it("sends ok: true with the duration when the run resolves", async () => {
    startEventBacklog(HELLO);
    await expect(
      timeScript("build", "src/pages/index.html", async () => "out"),
    ).resolves.toBe("out");
    expect(eventBacklog()[0]).toMatchObject({
      kind: "script",
      type: "build",
      file: "src/pages/index.html",
      ok: true,
    });
    expect((eventBacklog()[0] as { ms: number }).ms).toBeGreaterThanOrEqual(0);
  });

  it("sends ok: false and rethrows when the run throws", async () => {
    startEventBacklog(HELLO);
    const failure = new Error("no books");
    await expect(
      timeScript("routes", "src/pages/[slug].html", async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(eventBacklog()[0]).toMatchObject({ type: "routes", ok: false });
  });
});

describe("error events", () => {
  const location = {
    sourceFile: "src/components/book-card.html",
    line: 4,
    column: 2,
  };

  it("names a build script failure inside a page error with its file, line and own message", () => {
    const scriptError = new BuildScriptError(
      '[bascik] build script error in "src/components/book-card.html" at (line 4, column 2):\nError: no books',
      location,
    );
    const pageError = new PageProcessingError(
      "/project/src/pages/index.html",
      "transpile page",
      scriptError,
    );
    expect(
      errorEventsOf(new PageProcessingAggregateError([pageError])),
    ).toEqual([
      {
        kind: "error",
        code: "build-script",
        message: scriptError.message,
        file: "src/components/book-card.html",
        line: 4,
        column: 2,
      },
    ]);
  });

  it("splits an aggregate into one event per failure, to any depth", () => {
    const events = errorEventsOf(
      new AggregateError([
        new Error('[bascik] exec "scripts/feed.ts" exited with code 2'),
        new AggregateError([
          new Error(
            '[bascik] routes script error in "src/pages/[slug].html":\nboom',
          ),
          new Error("something else"),
        ]),
      ]),
    );
    expect(events.map((e) => e.code)).toEqual([
      "exec",
      "routes-script",
      "other",
    ]);
  });

  it("names a page error's page when nothing more precise is known", () => {
    const pageError = new PageProcessingError(
      join(process.cwd(), "src/pages/about.html"),
      "read page",
      new Error("EACCES: permission denied"),
    );
    expect(errorEventsOf(pageError)).toEqual([
      {
        kind: "error",
        code: "page",
        message: "read page: EACCES: permission denied",
        file: "src/pages/about.html",
      },
    ]);
  });

  it("gives each failure class its stable code", () => {
    expect(errorCodeOf(new ComponentCssSyntaxError("bad css", location))).toBe(
      "component-css-syntax",
    );
    expect(
      errorCodeOf(new ServerScriptError("[bascik] server script error")),
    ).toBe("server-script");
    expect(errorCodeOf("a thrown string")).toBe("other");
    // A wrapper of several failures is named by its first.
    expect(
      errorCodeOf(
        new AggregateError(
          [new ServerScriptError("[bascik] server script error"), new Error()],
          "wrapped",
        ),
      ),
    ).toBe("server-script");
    expect(errorCodeOf(new AggregateError([], "empty"))).toBe("other");
  });

  it("does not loop on a cause chain that points back at itself", () => {
    const error = new Error("loop") as Error & { cause?: unknown };
    error.cause = error;
    expect(errorCodeOf(error)).toBe("other");
  });

  it("strips terminal colors from the message", () => {
    expect(errorEventsOf(new Error("\u001b[31mred\u001b[39m"))[0].message).toBe(
      "red",
    );
  });

  it("records nothing when no sink or backlog is set", () => {
    emitErrorEvents(new Error("x"));
    expect(eventBacklog()).toEqual([]);
  });
});

/** A response double: records writes, can refuse them, and reports a buffered length. */
const fakeResponse = () => {
  const emitter = new EventEmitter();
  const state = {
    frames: [] as string[],
    destroyed: false,
    closed: 0,
    writableLength: 0,
    throwOnWrite: undefined as Error | undefined,
    // A client that reads nothing: every byte written stays buffered.
    neverDrains: false,
  };
  const res = {
    headersSent: true,
    get destroyed() {
      return state.destroyed;
    },
    writable: {
      get writableLength() {
        return state.writableLength;
      },
    } as unknown as NodeJS.WritableStream,
    respond: () => {},
    write: (chunk: string | Buffer) => {
      if (state.throwOnWrite) throw state.throwOnWrite;
      state.frames.push(String(chunk));
      if (state.neverDrains)
        state.writableLength += Buffer.byteLength(String(chunk));
      return true;
    },
    end: () => {},
    close: () => {
      state.closed++;
      state.destroyed = true;
    },
    on: (event: string, cb: () => void) => emitter.on(event, cb),
    off: (event: string, cb: () => void) => emitter.off(event, cb),
  } as unknown as BascikResponse;
  const dataOf = (frame: string): string | undefined =>
    frame
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice(6);
  const events = () =>
    state.frames
      .map(dataOf)
      .filter((data) => data !== undefined)
      .map((data) => JSON.parse(data) as BascikEvent);
  const ids = () =>
    state.frames
      .map((frame) => /^id: (.+)$/m.exec(frame)?.[1])
      .filter((id) => id !== undefined);
  return { res, state, emitter, events, ids };
};

describe("SSE clients", () => {
  it("sends hello, then the backlog oldest first, then each new event", () => {
    startEventBacklog(HELLO);
    emitEvent({ kind: "ready", url: "http://localhost:3000" });
    const client = fakeResponse();
    attachEventStreamClient(client.res);
    emitEvent({ kind: "rebuild", files: ["src/pages/index.html"], ms: 12 });
    expect(client.events().map((e) => e.kind)).toEqual([
      "hello",
      "ready",
      "rebuild",
    ]);
    expect(client.state.frames.every((frame) => frame.endsWith("\n\n"))).toBe(
      true,
    );
  });

  it("forgets a client whose socket is gone (EPIPE) and keeps serving the others", () => {
    startEventBacklog(HELLO);
    const broken = fakeResponse();
    const healthy = fakeResponse();
    attachEventStreamClient(broken.res);
    attachEventStreamClient(healthy.res);
    broken.state.throwOnWrite = Object.assign(new Error("write EPIPE"), {
      code: "EPIPE",
    });
    expect(() =>
      emitEvent({ kind: "ready", url: "http://localhost:3000" }),
    ).not.toThrow();
    expect(eventStreamClientCount()).toBe(1);
    expect(broken.state.closed).toBe(1);
    expect(healthy.events().map((e) => e.kind)).toEqual(["hello", "ready"]);
  });

  it("forgets a client that disconnected (ECONNRESET closes the response)", () => {
    startEventBacklog(HELLO);
    const client = fakeResponse();
    attachEventStreamClient(client.res);
    client.emitter.emit("close");
    expect(eventStreamClientCount()).toBe(0);
    emitEvent({ kind: "ready", url: "http://localhost:3000" });
    expect(client.events().map((e) => e.kind)).toEqual(["hello"]);
  });

  it("disconnects a client that falls more than the buffer limit behind", () => {
    startEventBacklog(HELLO);
    const slow = fakeResponse();
    attachEventStreamClient(slow.res);
    slow.state.writableLength = EVENT_CLIENT_BUFFER_LIMIT_BYTES + 1;
    emitEvent({ kind: "ready", url: "http://localhost:3000" });
    expect(eventStreamClientCount()).toBe(0);
    expect(slow.state.closed).toBe(1);
    emitEvent({ kind: "rebuild", files: [], ms: 1 });
    expect(slow.events().map((e) => e.kind)).toEqual(["hello", "ready"]);
  });

  it("replays a full backlog of large events without dropping the new client", () => {
    startEventBacklog(HELLO);
    emitEvent({ kind: "ready", url: "http://localhost:3000" });
    // 500 failures with 2.5 KB messages, as stack traces and code frames are.
    for (let i = 0; i < EVENT_BACKLOG_LIMIT; i++)
      emitEvent({ kind: "error", code: "page", message: "e".repeat(2500) });
    const client = fakeResponse();
    client.state.neverDrains = true;
    attachEventStreamClient(client.res);
    expect(eventStreamClientCount()).toBe(1);
    // The whole replay is within the limit by construction.
    expect(client.state.writableLength).toBeLessThanOrEqual(
      EVENT_CLIENT_BUFFER_LIMIT_BYTES,
    );
    // The client is still reading its replay when new events arrive: they
    // are allowed on top of what the replay left waiting.
    for (let i = 0; i < 10; i++)
      emitEvent({ kind: "error", code: "page", message: "f".repeat(2500) });
    expect(eventStreamClientCount()).toBe(1);
    emitEvent({ kind: "rebuild", files: ["src/pages/index.html"], ms: 2 });
    const kinds = client.events().map((e) => e.kind);
    expect(kinds[0]).toBe("hello");
    expect(kinds.at(-1)).toBe("rebuild");
    // hello, the ready the ring dropped, the 500 kept, the 11 live.
    expect(kinds).toHaveLength(1 + 1 + EVENT_BACKLOG_LIMIT + 11);
    // A client that stays stuck is dropped once the limit is passed.
    for (let i = 0; i < 5000 && eventStreamClientCount() > 0; i++)
      emitEvent({ kind: "error", code: "page", message: "g".repeat(2500) });
    expect(eventStreamClientCount()).toBe(0);
  });

  it("sends the latest ready after hello even once the ring dropped it", () => {
    startEventBacklog(HELLO, 3);
    emitEvent({ kind: "ready", url: "http://localhost:4000" });
    for (let i = 0; i < 5; i++)
      emitEvent({ kind: "rebuild", files: [`f${i}.html`], ms: 1 });
    const client = fakeResponse();
    attachEventStreamClient(client.res);
    expect(client.events().map((e) => e.kind)).toEqual([
      "hello",
      "ready",
      "rebuild",
      "rebuild",
      "rebuild",
    ]);
  });

  it("numbers each frame, and after a Last-Event-ID of this run sends only what is newer", () => {
    startEventBacklog(HELLO);
    emitEvent({ kind: "ready", url: "http://localhost:4000" });
    emitEvent({ kind: "rebuild", files: ["a.html"], ms: 1 });
    const first = fakeResponse();
    attachEventStreamClient(first.res);
    const [readyId, rebuildId] = first.ids();
    expect(readyId).toMatch(/^[0-9a-f]{8}-\d+$/);
    expect(rebuildId).not.toBe(readyId);
    emitEvent({ kind: "rebuild", files: ["b.html"], ms: 1 });

    const again = fakeResponse();
    attachEventStreamClient(again.res, rebuildId);
    expect(again.events().map((e) => e.kind === "rebuild" && e.files)).toEqual([
      false,
      ["b.html"],
    ]);
    expect(again.events()[0].kind).toBe("hello");

    // An id from another run (the server restarted) replays everything kept.
    const restarted = fakeResponse();
    attachEventStreamClient(restarted.res, "00000000-1");
    expect(restarted.events().map((e) => e.kind)).toEqual([
      "hello",
      "ready",
      "rebuild",
      "rebuild",
    ]);
  });

  it("does not send ready twice while the ring still holds it", () => {
    startEventBacklog(HELLO);
    emitEvent({ kind: "ready", url: "http://localhost:4000" });
    const client = fakeResponse();
    attachEventStreamClient(client.res);
    expect(client.events().map((e) => e.kind)).toEqual(["hello", "ready"]);
  });

  it("stops at the cap and closes every client at shutdown", () => {
    startEventBacklog(HELLO);
    const responses = Array.from(
      { length: MAX_EVENT_STREAM_CLIENTS },
      fakeResponse,
    );
    for (const { res } of responses) attachEventStreamClient(res);
    expect(eventStreamAtCapacity()).toBe(true);
    closeEventStreamClients();
    expect(eventStreamClientCount()).toBe(0);
    expect(responses.every(({ state }) => state.closed === 1)).toBe(true);
    expect(eventStreamAtCapacity()).toBe(false);
  });
});

describe("forwardBuildErrorsAsEvents", () => {
  it("turns each build-error into an error event, once per emitter", () => {
    startEventBacklog(HELLO);
    const bus = new EventEmitter();
    forwardBuildErrorsAsEvents(bus);
    forwardBuildErrorsAsEvents(bus);
    bus.emit("build-error", {
      code: "exec",
      message: "exec failed: \u001b[31mexit 3\u001b[39m",
      file: "scripts/prepare-books.mjs",
    });
    expect(eventBacklog()).toEqual([
      expect.objectContaining({
        kind: "error",
        code: "exec",
        message: "exec failed: exit 3",
        file: "scripts/prepare-books.mjs",
      }),
    ]);
  });

  it("takes the code from the message's header when the failure has none", () => {
    startEventBacklog(HELLO);
    const bus = new EventEmitter();
    forwardBuildErrorsAsEvents(bus);
    bus.emit("build-error", {
      message: "[bascik] build script error in src/pages/index.html: boom",
    });
    bus.emit("build-error", { message: "something else" });
    expect(eventBacklog().map((e) => e.kind === "error" && e.code)).toEqual([
      "build-script",
      "other",
    ]);
  });
});

describe("moveHumanOutputToStderr", () => {
  it("sends stdout writes to stderr", () => {
    const originalStdoutWrite = process.stdout.write;
    const originalStderrWrite = process.stderr.write;
    const toStderr: string[] = [];
    process.stderr.write = ((chunk: string) => {
      toStderr.push(chunk);
      return true;
    }) as typeof process.stderr.write;
    try {
      moveHumanOutputToStderr();
      process.stdout.write("Server running at http://localhost:3000\n");
    } finally {
      process.stdout.write = originalStdoutWrite;
      process.stderr.write = originalStderrWrite;
    }
    expect(toStderr).toEqual(["Server running at http://localhost:3000\n"]);
  });
});
