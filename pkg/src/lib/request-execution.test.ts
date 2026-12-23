/**
 * Prompt 132: the host-neutral request execution core.
 *
 * Everything here runs with injected handlers and Web streams. No filesystem,
 * no ScriptRegistry, no Node response objects. The Node path (`server-scripts.ts`,
 * `api-runtime.ts`) is the behavior oracle: the same plans and semantics must
 * yield the same bytes, status, and headers here.
 */
import { describe, it, expect, vi } from "vitest";
import {
  composeBufferedResponse,
  streamComposedResponse,
  dispatchApiHandler,
  PayloadTooLargeError,
  invokeWithDeadline,
  STREAM_LOOKAHEAD,
  type ExecutionPlan,
  type ExecutionSegment,
  type ScriptJobRunner,
  type StreamWriter,
} from "./request-execution.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

const staticSeg = (text: string): ExecutionSegment => ({
  kind: "static",
  bytes: enc.encode(text),
});
const scriptSeg = (
  id: string,
  mode: "server" | "stream",
): ExecutionSegment => ({ kind: "script", mode, id });
const plan = (...segments: ExecutionSegment[]): ExecutionPlan => ({
  segments,
  firstStreamIndex: segments.findIndex(
    (s) => s.kind === "script" && s.mode === "stream",
  ),
});

type Deferred = {
  promise: Promise<string>;
  resolve: (v: string) => void;
  reject: (e: Error) => void;
};
const deferred = (): Deferred => {
  let resolve!: (v: string) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const runnerFrom = (
  table: Record<string, Deferred | (() => Promise<string>)>,
): ScriptJobRunner => {
  const runner: ScriptJobRunner = vi.fn(async (id: string) => {
    const target = table[id];
    if (!target) throw new Error(`unrouted job ${id}`);
    return typeof target === "function" ? target() : target.promise;
  });
  return runner;
};

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe("composeBufferedResponse", () => {
  it("runs every job and joins outputs with static bytes in document order", async () => {
    const runner = runnerFrom({
      a: () => Promise.resolve("<b>A</b>"),
      b: () => Promise.resolve("<i>B</i>"),
    });
    const bytes = await composeBufferedResponse(
      plan(
        staticSeg("<p>x</p>"),
        scriptSeg("a", "server"),
        staticSeg("<p>y</p>"),
        scriptSeg("b", "stream"),
        staticSeg("<p>z</p>"),
      ),
      runner,
    );
    expect(dec.decode(bytes)).toBe("<p>x</p><b>A</b><p>y</p><i>B</i><p>z</p>");
  });

  it("propagates a job failure so the host can still send a 500 (nothing committed)", async () => {
    const runner = runnerFrom({ a: () => Promise.reject(new Error("boom")) });
    await expect(
      composeBufferedResponse(plan(scriptSeg("a", "server")), runner),
    ).rejects.toThrow("boom");
  });

  it("round-trips multi-byte UTF-8 byte-exact", async () => {
    const runner = runnerFrom({ a: () => Promise.resolve("日本 🚀") });
    const bytes = await composeBufferedResponse(
      plan(staticSeg("héllo "), scriptSeg("a", "server"), staticSeg(" ünï")),
      runner,
    );
    expect(dec.decode(bytes)).toBe("héllo 日本 🚀 ünï");
  });
});

describe("streamComposedResponse", () => {
  const collectingWriter = () => {
    const writes: string[] = [];
    let gate: (() => void) | undefined;
    const writer: StreamWriter = {
      write: vi.fn(async (chunk: Uint8Array) => {
        writes.push(dec.decode(chunk));
        if (gate)
          await new Promise<void>((r) => {
            gate = r;
          });
      }),
    };
    return {
      writes,
      writer,
      stall: () => {
        gate = () => {};
      },
      release: () => {
        const g = gate;
        gate = undefined;
        g?.();
      },
    };
  };

  it("ready resolves only after every server job settles; commit gates writes; done finishes in order", async () => {
    const a = deferred();
    const s = deferred();
    const runner = runnerFrom({ a, s });
    const { writes, writer } = collectingWriter();
    const streamer = streamComposedResponse(
      plan(
        staticSeg("1"),
        scriptSeg("a", "server"),
        staticSeg("2"),
        scriptSeg("s", "stream"),
        staticSeg("3"),
      ),
      runner,
      writer,
    );
    let ready = false;
    void streamer.ready.then(() => {
      ready = true;
    });
    await tick();
    expect(ready).toBe(false);
    a.resolve("A");
    await streamer.ready;
    expect(writes).toEqual([]);
    streamer.commit();
    await tick();
    // Static prefix and server output flow before the stream job resolves.
    expect(writes).toEqual(["1", "A", "2"]);
    s.resolve("S");
    await streamer.done;
    expect(writes).toEqual(["1", "A", "2", "S", "3"]);
  });

  it("a server job failure rejects ready and never writes; done settles quietly", async () => {
    const runner = runnerFrom({
      a: () => Promise.reject(new Error("precommit")),
    });
    const { writes, writer } = collectingWriter();
    const streamer = streamComposedResponse(
      plan(staticSeg("1"), scriptSeg("a", "server")),
      runner,
      writer,
    );
    await expect(streamer.ready).rejects.toThrow("precommit");
    await expect(streamer.done).resolves.toBeUndefined();
    expect(writes).toEqual([]);
  });

  it("a stream job failure after commit is reported through onStreamError and written as empty", async () => {
    const runner = runnerFrom({
      s: () => Promise.reject(new Error("postcommit")),
    });
    const { writes, writer } = collectingWriter();
    const onStreamError = vi.fn();
    const streamer = streamComposedResponse(
      plan(staticSeg("1"), scriptSeg("s", "stream"), staticSeg("2")),
      runner,
      writer,
      { onStreamError },
    );
    await streamer.ready;
    streamer.commit();
    await streamer.done;
    expect(writes).toEqual(["1", "2"]);
    expect(onStreamError).toHaveBeenCalledTimes(1);
    expect(onStreamError.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  it("bounded lookahead: at most STREAM_LOOKAHEAD + 1 stream jobs are in flight beyond the cursor", async () => {
    const jobs = ["s1", "s2", "s3", "s4"].map(() => deferred());
    const table = Object.fromEntries(jobs.map((d, i) => [`s${i + 1}`, d]));
    const runner = runnerFrom(table);
    const { writer } = collectingWriter();
    const streamer = streamComposedResponse(
      plan(
        scriptSeg("s1", "stream"),
        scriptSeg("s2", "stream"),
        scriptSeg("s3", "stream"),
        scriptSeg("s4", "stream"),
      ),
      runner,
      writer,
    );
    await streamer.ready;
    streamer.commit();
    await tick();
    expect((runner as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      STREAM_LOOKAHEAD + 1,
    );
    jobs[0].resolve("1");
    await tick();
    expect((runner as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      STREAM_LOOKAHEAD + 2,
    );
    jobs[1].resolve("2");
    jobs[2].resolve("3");
    jobs[3].resolve("4");
    await streamer.done;
  });

  it("abort before commit: nothing is written and done settles", async () => {
    const a = deferred();
    const runner = runnerFrom({ a });
    const { writes, writer } = collectingWriter();
    const abort = new AbortController();
    const streamer = streamComposedResponse(
      plan(staticSeg("1"), scriptSeg("a", "server")),
      runner,
      writer,
      { signal: abort.signal },
    );
    abort.abort();
    a.resolve("A");
    await streamer.ready;
    streamer.commit();
    await streamer.done;
    expect(writes).toEqual([]);
  });

  it("abort while pulling: the walk stops and the writer is not called again", async () => {
    const s = deferred();
    const runner = runnerFrom({ s });
    const { writes, writer } = collectingWriter();
    const abort = new AbortController();
    const streamer = streamComposedResponse(
      plan(staticSeg("1"), scriptSeg("s", "stream"), staticSeg("2")),
      runner,
      writer,
      { signal: abort.signal },
    );
    await streamer.ready;
    streamer.commit();
    await tick();
    expect(writes).toEqual(["1"]);
    abort.abort();
    s.resolve("S");
    await streamer.done;
    expect(writes).toEqual(["1"]);
  });

  it("toReadableStream returns a Response body without awaiting completion, and honors reader demand", async () => {
    const s = deferred();
    const runner = runnerFrom({ s });
    const streamer = streamComposedResponse(
      plan(staticSeg("head"), scriptSeg("s", "stream"), staticSeg("tail")),
      runner,
      undefined,
    );
    await streamer.ready;
    const body = streamer.toReadableStream();
    // The body exists before the stream job has resolved: no full-body await.
    const reader = body.getReader();
    const first = await reader.read();
    expect(dec.decode(first.value)).toBe("head");
    s.resolve("S");
    const second = await reader.read();
    expect(dec.decode(second.value)).toBe("S");
    const third = await reader.read();
    expect(dec.decode(third.value)).toBe("tail");
    expect((await reader.read()).done).toBe(true);
  });

  it("toReadableStream: reader cancel aborts remaining jobs", async () => {
    const s1 = deferred();
    const s2 = deferred();
    const runner = runnerFrom({ s1, s2 });
    const streamer = streamComposedResponse(
      plan(
        staticSeg("a"),
        scriptSeg("s1", "stream"),
        scriptSeg("s2", "stream"),
      ),
      runner,
      undefined,
    );
    await streamer.ready;
    const reader = streamer.toReadableStream().getReader();
    await reader.read();
    await reader.cancel();
    expect(streamer.signal.aborted).toBe(true);
    s1.resolve("x");
    await streamer.done;
  });
});

describe("invokeWithDeadline", () => {
  it("resolves the handler value and clears the timer", async () => {
    const clock = {
      setTimeout: vi.fn(() => 1 as unknown as ReturnType<typeof setTimeout>),
      clearTimeout: vi.fn(),
    };
    const result = await invokeWithDeadline(async () => "ok", {
      timeoutMs: 100,
      clock,
    });
    expect(result).toEqual({
      ok: true,
      value: "ok",
      timedOut: false,
      aborted: false,
    });
    expect(clock.clearTimeout).toHaveBeenCalled();
  });

  it("reports a deadline as timedOut and aborts the handler signal", async () => {
    let fire!: () => void;
    const clock = {
      setTimeout: vi.fn((cb: () => void) => {
        fire = cb;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }),
      clearTimeout: vi.fn(),
    };
    let seenSignal: AbortSignal | undefined;
    const pending = invokeWithDeadline(
      ({ signal }) => {
        seenSignal = signal;
        return new Promise<string>(() => {});
      },
      { timeoutMs: 5, clock },
    );
    fire();
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(seenSignal?.aborted).toBe(true);
  });

  it("a pre-aborted upstream signal settles as aborted without invoking the handler", async () => {
    const handler = vi.fn();
    const abort = new AbortController();
    abort.abort(new Error("gone"));
    const result = await invokeWithDeadline(handler, { signal: abort.signal });
    expect(handler).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.aborted).toBe(true);
    expect(result.timedOut).toBe(false);
  });

  // An abort reason is the caller's, not something the script threw, so it
  // is never described as "The script threw ...".
  it.each([
    ["a string", "client went away", "client went away"],
    ["a number", 42, "42"],
    ["an object", { code: "SHUTDOWN" }, '{"code":"SHUTDOWN"}'],
    ["null", null, "null"],
  ])(
    "an abort reason that is %s keeps its own message, before or during the call",
    async (_label, reason, message) => {
      const before = new AbortController();
      before.abort(reason);
      const preAborted = await invokeWithDeadline(() => "never", {
        signal: before.signal,
      });
      const during = new AbortController();
      const pending = invokeWithDeadline(() => new Promise<string>(() => {}), {
        signal: during.signal,
      });
      during.abort(reason);
      const midCall = await pending;
      for (const result of [preAborted, midCall]) {
        expect(result.ok).toBe(false);
        expect(result.aborted).toBe(true);
        expect(result.thrown).toBe(reason);
        expect(result.error).toBeInstanceOf(Error);
        expect(result.error?.message).toBe(message);
        expect(result.error?.message).not.toContain("The script threw");
      }
    },
  );

  it("an Error abort reason is the error itself", async () => {
    const reason = new Error("server shutting down");
    const abort = new AbortController();
    const pending = invokeWithDeadline(() => new Promise<string>(() => {}), {
      signal: abort.signal,
    });
    abort.abort(reason);
    const result = await pending;
    expect(result.aborted).toBe(true);
    expect(result.error).toBe(reason);
  });

  it("an abort with no reason reports the platform's AbortError", async () => {
    const abort = new AbortController();
    abort.abort();
    const result = await invokeWithDeadline(() => "never", {
      signal: abort.signal,
    });
    expect(result.aborted).toBe(true);
    expect(result.error?.name).toBe("AbortError");
    expect(result.error?.message).not.toContain("The script threw");
  });

  it("a script that throws a string is still described as a thrown non-Error", async () => {
    const result = await invokeWithDeadline(() => {
      throw "not found";
    });
    expect(result.aborted).toBe(false);
    expect(result.error?.message).toMatch(
      /^The script threw the string "not found", not an Error/,
    );
  });

  it("a string a script throws before an abort is described as thrown, not as the abort", async () => {
    const abort = new AbortController();
    const result = await invokeWithDeadline(
      () => Promise.reject("plain failure"),
      { signal: abort.signal },
    );
    abort.abort("too late");
    expect(result.aborted).toBe(false);
    expect(result.error?.message).toMatch(
      /^The script threw the string "plain failure"/,
    );
  });

  it("observes a late rejection after settlement without an unhandled rejection", async () => {
    let fire!: () => void;
    const clock = {
      setTimeout: vi.fn((cb: () => void) => {
        fire = cb;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }),
      clearTimeout: vi.fn(),
    };
    let rejectLate!: (e: Error) => void;
    const pending = invokeWithDeadline(
      () =>
        new Promise<string>((_, rej) => {
          rejectLate = rej;
        }),
      { timeoutMs: 5, clock },
    );
    fire();
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    rejectLate(new Error("late"));
    await tick();
  });
});

describe("dispatchApiHandler", () => {
  const mod = {
    GET: vi.fn(async (req: Request, ctx: { params: Record<string, string> }) =>
      Response.json({ id: ctx.params.id, u: req.url }),
    ),
    POST: vi.fn(
      async () =>
        new Response("created", {
          status: 201,
          headers: [
            ["set-cookie", "a=1"],
            ["set-cookie", "b=2"],
          ],
        }),
    ),
  };
  const ctx = { params: { id: "7" }, remoteIp: "10.0.0.1" };

  it("returns 405 with a sorted Allow header for an unexported method", async () => {
    const res = await dispatchApiHandler(
      mod,
      new Request("http://x/api/u/7", { method: "DELETE" }),
      ctx,
    );
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD, OPTIONS, POST");
    expect(res.headers.has("connection")).toBe(false);
  });

  it("misuse: an export named after a method outside the allowlist is never dispatched; the request is a 405 with the route's Allow (F086)", async () => {
    const PURGE = vi.fn(async () => new Response("purged"));
    // A helper whose name merely looks like a method.
    const SEARCH = vi.fn((q: unknown) => String(q));
    const onError = vi.fn();
    const custom = { GET: mod.GET, PURGE, SEARCH, QUERY: "not a function" };
    for (const method of ["PURGE", "SEARCH", "purge", "QUERY", "REPORT"]) {
      const res = await dispatchApiHandler(
        custom,
        new Request("http://x/api/u/7", { method }),
        ctx,
        { onError },
      );
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow"), method).toBe("GET, HEAD, OPTIONS");
    }
    expect(PURGE).not.toHaveBeenCalled();
    expect(SEARCH).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("auto-OPTIONS is 204 with Allow and no CORS", async () => {
    const res = await dispatchApiHandler(
      mod,
      new Request("http://x/api/u/7", { method: "OPTIONS" }),
      ctx,
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("allow")).toBe("GET, HEAD, OPTIONS, POST");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("derived HEAD keeps status and headers and strips the body", async () => {
    const res = await dispatchApiHandler(
      mod,
      new Request("http://x/api/u/7", { method: "HEAD" }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.body).toBeNull();
  });

  it("derived HEAD cancels the GET handler's body, so a streamed upstream is released (F088)", async () => {
    const cancel = vi.fn();
    let pulls = 0;
    const streaming = {
      GET: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulls++;
              controller.enqueue(new TextEncoder().encode("chunk"));
            },
            cancel,
          }),
          { headers: { "content-type": "text/plain" } },
        ),
    };
    const res = await dispatchApiHandler(
      streaming,
      new Request("http://x/api/u/7", { method: "HEAD" }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    expect(pulls).toBeLessThanOrEqual(1);
  });

  it("misuse: derived HEAD over a GET body whose cancel() throws still answers with the headers", async () => {
    const onError = vi.fn();
    const failing = {
      GET: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              throw new Error("cancel failed");
            },
          }),
          { status: 203 },
        ),
    };
    const res = await dispatchApiHandler(
      failing,
      new Request("http://x/api/u/7", { method: "HEAD" }),
      ctx,
      { onError },
    );
    expect(res.status).toBe(203);
    expect(res.body).toBeNull();
    // A rejected cancel() is swallowed: no unhandled rejection, no log.
    await tick();
    await tick();
    expect(onError).not.toHaveBeenCalled();
  });

  it("passes params and the request through and preserves multiple Set-Cookie", async () => {
    const res = await dispatchApiHandler(
      mod,
      new Request("http://x/api/u/7", { method: "GET" }),
      ctx,
    );
    expect(await res.json()).toEqual({ id: "7", u: "http://x/api/u/7" });
    const post = await dispatchApiHandler(
      mod,
      new Request("http://x/api/u/7", { method: "POST" }),
      ctx,
    );
    expect(post.status).toBe(201);
    expect(post.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  });

  it("a non-Response return is a generic 500 and the details go to the logger only", async () => {
    const onError = vi.fn();
    const res = await dispatchApiHandler(
      { GET: async () => "nope" },
      new Request("http://x/api", { method: "GET" }),
      ctx,
      { onError },
    );
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Internal Server Error");
    expect(onError).toHaveBeenCalled();
  });

  it("a thrown error is a generic 500; a timeout is 504; an upstream abort is 499", async () => {
    const thrown = await dispatchApiHandler(
      {
        GET: async () => {
          throw new Error("secret detail");
        },
      },
      new Request("http://x/api"),
      ctx,
      { onError: () => {} },
    );
    expect(thrown.status).toBe(500);
    expect(await thrown.text()).not.toContain("secret detail");

    let fire!: () => void;
    const clock = {
      setTimeout: vi.fn((cb: () => void) => {
        fire = cb;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }),
      clearTimeout: vi.fn(),
    };
    const pending = dispatchApiHandler(
      { GET: () => new Promise<Response>(() => {}) },
      new Request("http://x/api"),
      ctx,
      { timeoutMs: 5, clock, onError: () => {} },
    );
    fire();
    expect((await pending).status).toBe(504);

    const abort = new AbortController();
    const aborted = dispatchApiHandler(
      { GET: () => new Promise<Response>(() => {}) },
      new Request("http://x/api"),
      ctx,
      { signal: abort.signal },
    );
    abort.abort();
    expect((await aborted).status).toBe(499);
  });

  it("the handler receives a cooperative signal and the platform context untouched", async () => {
    let seen: unknown;
    const platform = { name: "test", env: { KV: 1 } };
    await dispatchApiHandler(
      {
        GET: async (_r: Request, c: unknown, o: { signal: AbortSignal }) => {
          seen = { c, hasSignal: o.signal instanceof AbortSignal };
          return new Response("ok");
        },
      },
      new Request("http://x/api"),
      { ...ctx, platform },
    );
    expect(seen).toEqual({ c: { ...ctx, platform }, hasSignal: true });
  });
});

/**
 * A fired deadline (or an upstream abort) decides the outcome on every host:
 * a handler that settles once the signal has aborted, even synchronously
 * inside its own abort listener, is a timeout (or an abort), never a success
 * with whatever it returned. A handler that settled before the deadline
 * fired keeps its value even when the timer fires in the same tick. The
 * clock is driven by hand so the boundary is decided by ordering, not sleeps.
 */
describe("invokeWithDeadline: a fired deadline wins", () => {
  const manualClock = () => {
    let fire: (() => void) | undefined;
    const clock = {
      setTimeout: vi.fn((cb: () => void) => {
        fire = cb;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }),
      clearTimeout: vi.fn(),
    };
    return {
      clock,
      fire: () => {
        if (!fire) throw new Error("no deadline was scheduled");
        fire();
      },
    };
  };
  const resolvesOnAbort =
    <T>(value: T) =>
    ({ signal }: { signal: AbortSignal }) =>
      new Promise<T>((resolve) => {
        signal.addEventListener("abort", () => resolve(value), { once: true });
      });

  it("misuse: a handler that resolves synchronously inside its abort listener at the deadline is a timeout, not its value", async () => {
    const { clock, fire } = manualClock();
    const pending = invokeWithDeadline(resolvesOnAbort("late"), {
      timeoutMs: 5,
      clock,
    });
    fire();
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
    expect(result.timedOut).toBe(true);
    expect(result.aborted).toBe(false);
    expect(result.error?.message).toMatch(/timed out after 5ms/);
  });

  it("misuse: a handler that resolves with an empty string inside its abort listener is still a timeout", async () => {
    const { clock, fire } = manualClock();
    const pending = invokeWithDeadline(resolvesOnAbort(""), {
      timeoutMs: 5,
      clock,
    });
    fire();
    const result = await pending;
    expect(result).toMatchObject({ ok: false, timedOut: true });
  });

  it("misuse: a handler that resolves in a microtask after the abort is a timeout", async () => {
    const { clock, fire } = manualClock();
    const pending = invokeWithDeadline(
      ({ signal }) =>
        new Promise<string>((resolve) => {
          signal.addEventListener("abort", () =>
            queueMicrotask(() => resolve("late")),
          );
        }),
      { timeoutMs: 5, clock },
    );
    fire();
    const result = await pending;
    expect(result).toMatchObject({ ok: false, timedOut: true });
  });

  it("misuse: a handler that ignores the signal and resolves after the deadline is a timeout", async () => {
    const { clock, fire } = manualClock();
    let resolveLate!: (v: string) => void;
    const pending = invokeWithDeadline(
      () =>
        new Promise<string>((resolve) => {
          resolveLate = resolve;
        }),
      { timeoutMs: 5, clock },
    );
    fire();
    resolveLate("late");
    const result = await pending;
    expect(result).toMatchObject({ ok: false, timedOut: true });
  });

  it("misuse: a handler that rejects with a non-Error inside its abort listener is a timeout carrying the timeout error", async () => {
    const { clock, fire } = manualClock();
    const pending = invokeWithDeadline(
      ({ signal }) =>
        new Promise<string>((_, reject) => {
          signal.addEventListener("abort", () => reject("not an error"));
        }),
      { timeoutMs: 5, clock },
    );
    fire();
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.error?.message).toMatch(/timed out after 5ms/);
  });

  it("boundary: a handler that resolved before the deadline keeps its value when the timer fires in the same tick", async () => {
    const { clock, fire } = manualClock();
    let resolveNow!: (v: string) => void;
    const pending = invokeWithDeadline(
      () =>
        new Promise<string>((resolve) => {
          resolveNow = resolve;
        }),
      { timeoutMs: 5, clock },
    );
    // Settled first, then the timer fires before any microtask runs.
    resolveNow("in time");
    fire();
    const result = await pending;
    expect(result).toEqual({
      ok: true,
      value: "in time",
      timedOut: false,
      aborted: false,
    });
  });

  it("boundary: a synchronous return value is never a timeout, even when the timer fires before it is awaited", async () => {
    const { clock, fire } = manualClock();
    const pending = invokeWithDeadline(() => "sync", { timeoutMs: 5, clock });
    fire();
    const result = await pending;
    expect(result).toMatchObject({ ok: true, value: "sync", timedOut: false });
  });

  it("misuse: an upstream abort that the handler answers by resolving inside its listener is an abort, not a timeout and not a success", async () => {
    const { clock } = manualClock();
    const upstream = new AbortController();
    const pending = invokeWithDeadline(resolvesOnAbort("late"), {
      timeoutMs: 5,
      clock,
      signal: upstream.signal,
    });
    upstream.abort(new Error("client went away"));
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
    expect(result.aborted).toBe(true);
    expect(result.timedOut).toBe(false);
  });

  it("an upstream abort after the deadline fired stays a timeout", async () => {
    const { clock, fire } = manualClock();
    const upstream = new AbortController();
    const pending = invokeWithDeadline(resolvesOnAbort("late"), {
      timeoutMs: 5,
      clock,
      signal: upstream.signal,
    });
    fire();
    upstream.abort();
    const result = await pending;
    expect(result).toMatchObject({ ok: false, timedOut: true, aborted: false });
  });

  it("misuse: an already aborted upstream signal with a deadline is an abort; the handler never runs and no timer is left", async () => {
    const { clock } = manualClock();
    const upstream = new AbortController();
    upstream.abort();
    const handler = vi.fn(resolvesOnAbort("late"));
    const result = await invokeWithDeadline(handler, {
      timeoutMs: 5,
      clock,
      signal: upstream.signal,
    });
    expect(handler).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, aborted: true, timedOut: false });
  });

  it("misuse: a timeout of 0 or unset means no deadline: nothing is scheduled and a late value is a success", async () => {
    for (const timeoutMs of [0, undefined]) {
      const { clock } = manualClock();
      let resolveLate!: (v: string) => void;
      const pending = invokeWithDeadline(
        () =>
          new Promise<string>((resolve) => {
            resolveLate = resolve;
          }),
        { timeoutMs, clock },
      );
      await tick();
      resolveLate("late but fine");
      const result = await pending;
      expect(clock.setTimeout, String(timeoutMs)).not.toHaveBeenCalled();
      expect(result, String(timeoutMs)).toEqual({
        ok: true,
        value: "late but fine",
        timedOut: false,
        aborted: false,
      });
    }
  });

  it("misuse: a non-Error rejection is reported as an Error and kept raw as `thrown`, so a reset code survives", async () => {
    const plain = { code: "ECONNRESET" };
    const result = await invokeWithDeadline(() => Promise.reject(plain), {
      timeoutMs: 5,
      clock: manualClock().clock,
    });
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(false);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.thrown).toBe(plain);
  });

  // Pins current behavior, not a recommendation. A listener that throws is
  // not a rejection: `AbortController.abort()` cannot catch it, and Node
  // reports it as an uncaught exception, which the production server's crash
  // handler treats as fatal, exactly like a throw in any other callback a
  // script schedules (a timer, a stream "data" event). The request itself is
  // still a timeout.
  it("misuse: a handler that throws a non-Error inside its abort listener is still a timeout, and the throw surfaces as an uncaught exception", async () => {
    const { clock, fire } = manualClock();
    const saved = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    const uncaught: unknown[] = [];
    process.on("uncaughtException", (err) => uncaught.push(err));
    try {
      const pending = invokeWithDeadline(
        ({ signal }) =>
          new Promise<string>(() => {
            signal.addEventListener("abort", () => {
              throw "boom";
            });
          }),
        { timeoutMs: 5, clock },
      );
      fire();
      const result = await pending;
      await new Promise((r) => setImmediate(r));
      expect(result).toMatchObject({ ok: false, timedOut: true });
      expect(result.error?.message).toMatch(/timed out after 5ms/);
      expect(uncaught).toEqual(["boom"]);
    } finally {
      process.removeAllListeners("uncaughtException");
      for (const l of saved) process.on("uncaughtException", l);
    }
  });
});

describe("dispatchApiHandler: a default export is the handler for every other allowed method", () => {
  const ctx = { params: {}, remoteIp: "10.0.0.1" };
  const request = (method: string, body?: string) =>
    new Request("https://books.example/api/shelf", { method, body });
  const echo = () =>
    vi.fn(
      async (req: Request, context: unknown, extra: { signal: AbortSignal }) =>
        Response.json({
          method: req.method,
          hasContext: context === ctx,
          hasSignal: extra.signal instanceof AbortSignal,
        }),
    );

  it.each(["GET", "POST", "PUT", "PATCH", "DELETE"])(
    "runs the default export for %s with the request, the context and the signal",
    async (method) => {
      const mod = { default: echo() };
      const res = await dispatchApiHandler(mod, request(method), ctx);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        method,
        hasContext: true,
        hasSignal: true,
      });
      expect(mod.default).toHaveBeenCalledTimes(1);
    },
  );

  it("a named export wins over the default, and the default takes what is left", async () => {
    const mod = {
      GET: vi.fn(async () => new Response("named")),
      default: vi.fn(async (req: Request) => new Response(req.method)),
    };
    expect(
      await (await dispatchApiHandler(mod, request("GET"), ctx)).text(),
    ).toBe("named");
    expect(
      await (await dispatchApiHandler(mod, request("DELETE"), ctx)).text(),
    ).toBe("DELETE");
    expect(mod.GET).toHaveBeenCalledTimes(1);
    expect(mod.default).toHaveBeenCalledTimes(1);
  });

  it("OPTIONS reaches the default export, so a handler can answer a CORS preflight itself", async () => {
    const mod = {
      default: vi.fn(
        async () =>
          new Response(null, {
            status: 204,
            headers: { "access-control-allow-origin": "https://books.example" },
          }),
      ),
    };
    const res = await dispatchApiHandler(mod, request("OPTIONS"), ctx);
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(
      "https://books.example",
    );
    expect(res.headers.get("allow")).toBeNull();
    expect(mod.default).toHaveBeenCalledTimes(1);
  });

  it("a named OPTIONS export still wins over the default", async () => {
    const mod = {
      OPTIONS: vi.fn(async () => new Response(null, { status: 204 })),
      default: vi.fn(async () => new Response("default")),
    };
    await dispatchApiHandler(mod, request("OPTIONS"), ctx);
    expect(mod.OPTIONS).toHaveBeenCalledTimes(1);
    expect(mod.default).not.toHaveBeenCalled();
  });

  it("HEAD derives from a named GET before it falls to the default", async () => {
    const mod = {
      GET: vi.fn(
        async () => new Response("body", { headers: { "x-from": "get" } }),
      ),
      default: vi.fn(async () => new Response("default")),
    };
    const res = await dispatchApiHandler(mod, request("HEAD"), ctx);
    expect(res.headers.get("x-from")).toBe("get");
    expect(await res.text()).toBe("");
    expect(mod.default).not.toHaveBeenCalled();
  });

  it("HEAD handled by the default goes out with its status and headers and no body", async () => {
    const cancel = vi.fn();
    const mod = {
      default: vi.fn(
        async () =>
          new Response(new ReadableStream({ cancel }), {
            status: 206,
            headers: { "x-from": "default" },
          }),
      ),
    };
    const res = await dispatchApiHandler(mod, request("HEAD"), ctx);
    expect(res.status).toBe(206);
    expect(res.headers.get("x-from")).toBe("default");
    expect(res.body).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("misuse: the default export does not widen the allowlist; PURGE is a 405 that lists every allowed method", async () => {
    const mod = { default: vi.fn(async () => new Response("never")) };
    const res = await dispatchApiHandler(mod, request("PURGE"), ctx);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe(
      "DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT",
    );
    expect(mod.default).not.toHaveBeenCalled();
  });

  it("misuse: a default export that is not a function changes nothing", async () => {
    const mod = {
      GET: vi.fn(async () => new Response("ok")),
      default: { GET: () => new Response("object") },
    };
    const res = await dispatchApiHandler(mod, request("POST", "x"), ctx);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
    const options = await dispatchApiHandler(mod, request("OPTIONS"), ctx);
    expect(options.status).toBe(204);
    expect(options.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
  });

  it("misuse: a default export that throws or returns no Response is the same generic 500 a named handler gets", async () => {
    const onError = vi.fn();
    const thrown = await dispatchApiHandler(
      {
        default: async () => {
          throw new Error("secret detail");
        },
      },
      request("POST", "x"),
      ctx,
      { onError },
    );
    expect(thrown.status).toBe(500);
    expect(await thrown.text()).toBe("Internal Server Error");
    const notResponse = await dispatchApiHandler(
      { default: async () => "plain string" },
      request("POST", "x"),
      ctx,
      { onError },
    );
    expect(notResponse.status).toBe(500);
    expect(onError).toHaveBeenCalledTimes(2);
  });
});

describe("dispatchApiHandler: a fired deadline wins", () => {
  const ctx = { params: {}, remoteIp: "10.0.0.1" };
  const manualClock = () => {
    let fire!: () => void;
    return {
      clock: {
        setTimeout: vi.fn((cb: () => void) => {
          fire = cb;
          return 1 as unknown as ReturnType<typeof setTimeout>;
        }),
        clearTimeout: vi.fn(),
      },
      fire: () => fire(),
    };
  };
  const answersOnAbort = {
    GET: (_r: Request, _c: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise<Response>((resolve) => {
        signal.addEventListener("abort", () => resolve(new Response("late")), {
          once: true,
        });
      }),
  };

  it("misuse: a handler that returns a Response inside its abort listener at the deadline is a 504, not a 200", async () => {
    const { clock, fire } = manualClock();
    const onError = vi.fn();
    const pending = dispatchApiHandler(
      answersOnAbort,
      new Request("http://x/api"),
      ctx,
      { timeoutMs: 5, clock, onError },
    );
    fire();
    const res = await pending;
    expect(res.status).toBe(504);
    expect(await res.text()).toBe("Gateway Timeout");
    expect(onError).toHaveBeenCalledWith(
      expect.stringMatching(/timed out .* after 5ms/),
    );
  });

  it("misuse: a handler that returns a Response inside its abort listener on a client abort is a 499, not a 200 or a 504", async () => {
    const { clock } = manualClock();
    const upstream = new AbortController();
    const pending = dispatchApiHandler(
      answersOnAbort,
      new Request("http://x/api"),
      ctx,
      { timeoutMs: 5, clock, signal: upstream.signal, onError: () => {} },
    );
    upstream.abort();
    expect((await pending).status).toBe(499);
  });

  it("boundary: a Response returned before the deadline is delivered when the timer fires in the same tick", async () => {
    const { clock, fire } = manualClock();
    let respond!: (r: Response) => void;
    const pending = dispatchApiHandler(
      {
        GET: () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      },
      new Request("http://x/api"),
      ctx,
      { timeoutMs: 5, clock, onError: () => {} },
    );
    respond(new Response("in time"));
    fire();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("in time");
  });
});

describe("dispatchApiHandler: maxBodySize", () => {
  const ctx = {
    params: {},
    remoteIp: "",
    platform: { name: "test" },
  } as unknown as Parameters<typeof dispatchApiHandler>[2];

  /** A body of `chunks` chunks of 10 bytes that counts what is taken from it. */
  const source = (chunks: number) => {
    const seen = { pulled: 0, canceled: false };
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (seen.pulled === chunks) return controller.close();
          seen.pulled++;
          controller.enqueue(new Uint8Array(10));
        },
        cancel() {
          seen.canceled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { seen, stream };
  };
  const post = (
    body: ReadableStream<Uint8Array>,
    headers: Record<string, string> = {},
    method = "POST",
  ) =>
    new Request("http://x/api/books", {
      method,
      headers,
      body,
      duplex: "half",
    } as RequestInit);
  const size = {
    POST: async (req: Request) =>
      Response.json({ bytes: (await req.arrayBuffer()).byteLength }),
  };

  it("a declared length over the limit is a 413 with the handler never run and nothing read", async () => {
    const POST = vi.fn();
    const { seen, stream } = source(5);
    const res = await dispatchApiHandler(
      { POST },
      post(stream, { "content-length": "21" }),
      ctx,
      { maxBodySize: 20 },
    );
    expect(res.status).toBe(413);
    expect(await res.text()).toBe("Payload Too Large");
    expect(POST).not.toHaveBeenCalled();
    expect(seen.pulled).toBe(0);
  });

  it.each([
    ["no length", {}],
    ["a length smaller than the body", { "content-length": "5" }],
    ["a malformed length", { "content-length": "1e1" }],
  ])(
    "%s: reading stops at the chunk that passes the limit, and the answer is 413",
    async (_name, headers) => {
      const onError = vi.fn();
      const { seen, stream } = source(Number.POSITIVE_INFINITY);
      const res = await dispatchApiHandler(size, post(stream, headers), ctx, {
        maxBodySize: 20,
        onError,
      });
      expect(res.status).toBe(413);
      expect(seen).toEqual({ pulled: 3, canceled: true });
      expect(onError).not.toHaveBeenCalled();
    },
  );

  it("a body of exactly the limit is read whole, with the request's headers and URL", async () => {
    const { stream } = source(2);
    const POST = async (req: Request) =>
      Response.json({
        bytes: (await req.arrayBuffer()).byteLength,
        url: req.url,
        header: req.headers.get("x-book"),
      });
    const res = await dispatchApiHandler(
      { POST },
      post(stream, { "x-book": "Emma" }),
      ctx,
      { maxBodySize: 20 },
    );
    expect(await res.json()).toEqual({
      bytes: 20,
      url: "http://x/api/books",
      header: "Emma",
    });
  });

  it("a declared length of exactly the limit is within it", async () => {
    const request = post(source(2).stream, { "content-length": "20" });
    const res = await dispatchApiHandler(size, request, ctx, {
      maxBodySize: 20,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ bytes: 20 });
  });

  it.each(["GET", "HEAD"])(
    "a %s handler gets no body, on a host whose requests carry one",
    async (method) => {
      // Node's Request refuses to be built with a GET body; workerd's has one.
      const { seen, stream } = source(3);
      const request = new Request("http://x/api/books", {
        method,
        headers: { "content-length": "30", "x-book": "Emma" },
      });
      Object.defineProperty(request, "body", { value: stream });
      const handler = vi.fn(
        async (req: Request) => new Response(await req.text()),
      );
      const res = await dispatchApiHandler({ default: handler }, request, ctx, {
        maxBodySize: 20,
      });
      expect(res.status).toBe(200);
      const handled = handler.mock.calls[0][0];
      expect(handled.body).toBeNull();
      expect(handled.method).toBe(method);
      expect(handled.headers.get("x-book")).toBe("Emma");
      expect(seen.pulled).toBe(0);
    },
  );

  it("a handler that cancels the body cancels its source", async () => {
    const { seen, stream } = source(3);
    const POST = async (req: Request) => {
      await req.body?.cancel();
      return new Response("not wanted");
    };
    const res = await dispatchApiHandler({ POST }, post(stream), ctx, {
      maxBodySize: 20,
    });
    expect(res.status).toBe(200);
    expect(seen).toEqual({ pulled: 0, canceled: true });
  });

  it("a handler that catches the failed read gives its own answer", async () => {
    const { stream } = source(3);
    const POST = async (req: Request) => {
      try {
        await req.text();
      } catch (err) {
        return new Response((err as Error).name, { status: 400 });
      }
      return new Response("read");
    };
    const res = await dispatchApiHandler({ POST }, post(stream), ctx, {
      maxBodySize: 20,
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("PayloadTooLargeError");
  });

  it("a handler that never reads the body runs, and nothing is read for it", async () => {
    const { seen, stream } = source(5);
    const res = await dispatchApiHandler(
      { POST: () => new Response("ok") },
      post(stream),
      ctx,
      { maxBodySize: 20 },
    );
    expect(res.status).toBe(200);
    expect(seen.pulled).toBe(0);
  });

  it("the method policy comes first: 405 and the automatic OPTIONS answer", async () => {
    const headers = { "content-length": "21" };
    const at = (method: string) =>
      dispatchApiHandler(size, post(source(3).stream, headers, method), ctx, {
        maxBodySize: 20,
      });
    expect((await at("PUT")).status).toBe(405);
    expect((await at("OPTIONS")).status).toBe(204);
  });

  it.each([[undefined], [0], [20]])(
    "maxBodySize %s: a handler's own error named PayloadTooLargeError is a reported 500",
    async (max) => {
      const error = Object.assign(new Error("Cover image too large"), {
        name: "PayloadTooLargeError",
      });
      const onError = vi.fn();
      const POST = () => {
        throw error;
      };
      const res = await dispatchApiHandler(
        { POST },
        post(source(1).stream),
        ctx,
        { maxBodySize: max, onError },
      );
      expect(res.status).toBe(500);
      expect(onError).toHaveBeenCalledWith(expect.any(String), error);
    },
  );

  it("answers 413 when the runtime rebuilt the limit's error and kept only its name", async () => {
    const POST = async (req: Request) => {
      await req.text().catch((error: Error) => {
        throw Object.assign(new Error(error.message), { name: error.name });
      });
    };
    const res = await dispatchApiHandler(
      { POST },
      post(source(3).stream),
      ctx,
      {
        maxBodySize: 20,
      },
    );
    expect(res.status).toBe(413);
  });

  it("without a limit, even a PayloadTooLargeError a handler throws is a 500", async () => {
    const POST = () => {
      throw new PayloadTooLargeError();
    };
    const res = await dispatchApiHandler({ POST }, post(source(1).stream), ctx);
    expect(res.status).toBe(500);
  });

  it.each([[undefined], [0]])("maxBodySize %s is no limit", async (max) => {
    const request = post(source(5).stream, { "content-length": "50" });
    const POST = vi.fn(size.POST);
    const res = await dispatchApiHandler({ POST }, request, ctx, {
      maxBodySize: max,
    });
    expect(await res.json()).toEqual({ bytes: 50 });
    expect(POST.mock.calls[0][0]).toBe(request);
  });
});
