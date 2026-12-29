import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEditQueue, createWriteGuard } from "./edit-queue.ts";
import { createSourceCycle } from "./source-cycle.ts";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";

beforeEach(() => vi.useFakeTimers({ now: 0 }));
afterEach(() => vi.useRealTimers());

it("starts an ordinary save without advancing time or scheduling a timer", async () => {
  const compile = vi.fn(async () => {});
  const cycle = createSourceCycle({
    entries: [],
    run: vi.fn(),
    compile,
    emitter: new EventEmitter(),
  });
  cycle.enqueue("src/pages/index.html");
  await cycle.idle();
  expect(compile).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  cycle.close();
});
it.each([50, 500])(
  "runs each phase just twice for a leading save and %i neighbors",
  async (count) => {
    const run = vi.fn(async () => {});
    const compile = vi.fn(async () => {});
    const cycle = createSourceCycle({
      entries: (["pre", "parallel", "post"] as const).map((phase) => ({
        phase,
        script: phase + ".ts",
        watch: ["content/"],
      })),
      run,
      compile,
      emitter: new EventEmitter(),
    });
    cycle.enqueue("content/first.md");
    await cycle.idle();
    for (let i = 0; i < count; i++) cycle.enqueue("content/" + i + ".md");
    await vi.advanceTimersByTimeAsync(23);
    expect(compile).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(compile).toHaveBeenCalledTimes(2);
    expect(compile.mock.calls.at(-1)).toEqual([
      Array.from({ length: count }, (_, i) => resolve("content/" + i + ".md")),
      expect.any(Function),
      expect.any(Map),
    ]);
    expect(run).toHaveBeenCalledTimes(6);
    cycle.close();
  },
);
it("makes progress in a continuous stream and retains the last version", async () => {
  const starts: number[] = [];
  const values: number[] = [];
  const queue = createEditQueue<number>(async (batch) => {
    starts.push(Date.now());
    values.push(batch.get("book")!);
  });
  for (let n = 0; n < 100; n++) {
    queue.enqueue("book", n);
    await vi.advanceTimersByTimeAsync(5);
  }
  await vi.runAllTimersAsync();
  expect(starts.slice(0, 4)).toEqual([0, 155, 305, 455]);
  expect(values.at(-1)).toBe(99);
});
it("queues one trailing batch and counts time spent behind a slow build", async () => {
  const gate = Promise.withResolvers<void>();
  const results: unknown[] = [];
  const queue = createEditQueue<number>(async (batch, wait) => {
    results.push([[...batch], wait]);
    await gate.promise;
  });
  queue.enqueue("first", 0);
  await vi.advanceTimersByTimeAsync(10);
  queue.enqueue("a", 1);
  queue.enqueue("b", 2);
  queue.enqueue("a", 3);
  await vi.advanceTimersByTimeAsync(990);
  expect(results).toHaveLength(1);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(results).toEqual([
    [[["first", 0]], 0],
    [
      [
        ["a", 3],
        ["b", 2],
      ],
      990,
    ],
  ]);
});
it("a late stat cannot publish after a newer write or a delete", async () => {
  const old = Promise.withResolvers<{ size: number; mtimeMs: number }>();
  const full = { size: 5, mtimeMs: 3 };
  const inspect = vi
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValue(full);
  const guard = createWriteGuard(undefined, inspect);
  const stale = vi.fn(),
    fresh = vi.fn();
  guard.write("book", full, stale);
  guard.write("book", full, fresh);
  guard.write("gone", full, stale);
  guard.cancel("gone");
  old.resolve(full);
  await vi.advanceTimersByTimeAsync(0);
  expect(fresh).toHaveBeenCalledExactlyOnceWith(0);
  expect(stale).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it.each([0, 1, 5, 10, 30, 60, 100, 150, 300])(
  "a truncate followed by data after %i ms gives one save",
  async (gap) => {
    let snapshot = { size: 0, mtimeMs: 0 };
    const guard = createWriteGuard(undefined, async () => snapshot);
    const ready = vi.fn();
    guard.write("book", snapshot, ready);
    await vi.advanceTimersByTimeAsync(gap);
    expect(ready).not.toHaveBeenCalled();
    snapshot = { size: 10, mtimeMs: 1 };
    guard.write("book", snapshot, ready);
    await vi.runAllTimersAsync();
    expect(ready).toHaveBeenCalledExactlyOnceWith(0);
  },
);
it("checks size and mtime, releases an intentional empty file and cancels on close", async () => {
  let snapshot = { size: 4, mtimeMs: 1 };
  const guard = createWriteGuard(undefined, async () => snapshot);
  const ready = vi.fn();
  guard.write("book", { size: 3, mtimeMs: 1 }, ready);
  await vi.advanceTimersByTimeAsync(59);
  snapshot = { size: 4, mtimeMs: 2 };
  await vi.advanceTimersByTimeAsync(60);
  expect(ready).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ready).toHaveBeenCalledOnce();
  snapshot = { size: 0, mtimeMs: 3 };
  guard.write("book", snapshot, ready);
  await vi.advanceTimersByTimeAsync(320);
  expect(ready).toHaveBeenCalledTimes(2);
  guard.write("book", snapshot, ready);
  await vi.advanceTimersByTimeAsync(1);
  guard.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("a stream cannot keep completed post publications held forever", async () => {
  const emitter = new EventEmitter();
  const sent = vi.fn();
  emitter.on("transpiled", sent);
  let jobs = 0;
  const cycle = createSourceCycle({
    emitter,
    entries: [{ script: "post.ts", phase: "post", watch: ["content/"] }],
    run: async () => {},
    compile: async (_paths, publish) => {
      publish("transpiled", { relativePagePath: "index.html" });
      if (++jobs < 10) cycle.enqueue("content/book.md");
      await new Promise((done) => setTimeout(done, 50));
    },
  });
  cycle.enqueue("content/book.md");
  await vi.advanceTimersByTimeAsync(230);
  expect(sent).toHaveBeenCalledOnce();
  cycle.close();
  await vi.runAllTimersAsync();
});

it("keeps the kind of a later edit during pre and retries a failed deletion as a deletion", async () => {
  const gate = Promise.withResolvers<void>();
  const observed: string[] = [];
  const path = resolve("content/book.md");
  const cycle = createSourceCycle({
    emitter: new EventEmitter(),
    entries: [{ script: "pre.ts", watch: ["content/"] }],
    run: () => gate.promise,
    compile: async (_paths, _publish, changes) => {
      observed.push(changes.get(path)!);
      if (observed.length === 2) throw Error("postpone");
    },
  });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    cycle.enqueue(path);
    await vi.advanceTimersByTimeAsync(0);
    cycle.enqueue(path, 0, "unlink");
    gate.resolve();
    await vi.advanceTimersByTimeAsync(100);
    cycle.enqueue("content/other.md");
    await cycle.idle();
    expect(observed).toEqual(["change", "unlink", "unlink"]);
  } finally {
    error.mockRestore();
    cycle.close();
  }
});

it("the watcher callback ends only after its queued build publishes", async () => {
  const snapshot = { size: 1, mtimeMs: 1 };
  const gate = Promise.withResolvers<void>();
  const queue = createEditQueue(async () => gate.promise);
  const guard = createWriteGuard(undefined, async () => snapshot);
  const done = vi.fn();
  const result = guard
    .write("book", snapshot, (since) => queue.enqueue("book", 1, since))
    .then(done);
  await vi.advanceTimersByTimeAsync(100);
  expect(done).not.toHaveBeenCalled();
  gate.resolve();
  await result;
  expect(done).toHaveBeenCalledOnce();
});

it("groups a stream delivered as one change per file every 50 ms", async () => {
  const revisions: number[] = [];
  const queue = createEditQueue<number>(async (batch) => {
    revisions.push(batch.get("book")!);
  });
  for (let n = 0; n < 10; n++) {
    queue.enqueue("book", n);
    await vi.advanceTimersByTimeAsync(50);
  }
  await vi.runAllTimersAsync();
  expect(revisions).toEqual([0, 3, 6, 9]);
});

it("gives a missing path one atomic hold and lets a replacement take over", async () => {
  const full = { size: 10, mtimeMs: 0 };
  const inspect = vi.fn().mockRejectedValue(new Error("missing"));
  const ready = vi.fn();
  const guard = createWriteGuard(undefined, inspect);
  guard.write("book", full, ready);
  guard.write("missing", full, ready);
  await vi.advanceTimersByTimeAsync(99);
  expect(ready).not.toHaveBeenCalled();
  inspect.mockResolvedValueOnce(full);
  await guard.write("book", full, ready);
  expect(ready).toHaveBeenCalledExactlyOnceWith(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(ready).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("stops checking a moving file at the deadline measured from the first event", async () => {
  let size = 1;
  const snapshot = () => ({ size: size++, mtimeMs: Date.now() });
  const guard = createWriteGuard(undefined, async () => snapshot());
  const ready = vi.fn();
  for (let i = 0; i < 10; i++) {
    guard.write("book", snapshot(), ready);
    await vi.advanceTimersByTimeAsync(30);
  }
  await vi.advanceTimersByTimeAsync(19);
  expect(ready).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ready).toHaveBeenCalledExactlyOnceWith(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("delivers a possible replay as well as rewrites and replacements", async () => {
  let file = { size: 30, mtimeMs: 1.25, ctimeMs: 1.25, ino: 1 };
  const guard = createWriteGuard(undefined, async () => file);
  const ready = vi.fn();
  const save = () => guard.write("book", file, ready);
  await save();
  await vi.advanceTimersByTimeAsync(50);
  await save();
  expect(ready).toHaveBeenCalledTimes(2);
  file = { ...file, ctimeMs: 1.75 };
  await save();
  file = { ...file, ino: 2 };
  await save();
  guard.cancel("book");
  await save();
  await vi.advanceTimersByTimeAsync(100);
  await save();
  expect(ready).toHaveBeenCalledTimes(6);
  file = { ...file, ctimeMs: 2 };
  await save();
  await save();
  expect(ready).toHaveBeenCalledTimes(8);
});

it("keeps the first three neighbors in the shortest gather", async () => {
  const build = vi.fn(async () => {});
  const queue = createEditQueue(build);
  queue.enqueue("first", 0);
  await queue.idle();
  for (const extension of ["html", "css", "ts"])
    queue.enqueue("card." + extension, 1);
  await vi.advanceTimersByTimeAsync(5);
  expect(build).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(build).toHaveBeenCalledTimes(2);
});

it("switches from the replay delay to the group delay when a different path joins", async () => {
  const build = vi.fn(async () => {});
  const queue = createEditQueue(build);
  queue.enqueue("card", 0);
  await queue.idle();
  await vi.advanceTimersByTimeAsync(50);
  queue.enqueue("card", 1);
  queue.enqueue("title", 1);
  await vi.advanceTimersByTimeAsync(6);
  expect(build).toHaveBeenCalledTimes(2);
});

it.each([1, 50])(
  "builds both versions when notifications %i ms apart share inode, size, mtime and ctime",
  async (gap) => {
    const file = { size: 1, mtimeMs: 1.25, ctimeMs: 1.25, ino: 1 };
    const guard = createWriteGuard(undefined, async () => ({ ...file }));
    let bytes = "A";
    const built: string[] = [];
    const queue = createEditQueue(async () => {
      built.push(bytes);
    });
    const save = () =>
      guard.write("book", file, (since) =>
        queue.enqueue("book", "change", since),
      );
    await save();
    expect(built).toEqual(["A"]);
    await vi.advanceTimersByTimeAsync(gap);
    bytes = "B";
    const second = save();
    await vi.advanceTimersByTimeAsync(60);
    await second;
    expect(built).toEqual(["A", "B"]);
  },
);
