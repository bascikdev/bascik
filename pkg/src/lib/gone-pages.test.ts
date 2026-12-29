import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

const { stat, pages, failedPages } = vi.hoisted(() => ({
  stat: vi.fn(),
  pages: vi.fn(),
  failedPages: vi.fn(),
}));
vi.mock("node:fs/promises", () => ({ stat, default: { stat } }));
vi.mock("./mem.ts", () => ({
  mem: { pages, pagesWhoseLastBuildFailed: failedPages },
}));

import { eventEmitter } from "./events.ts";
import {
  lookDelayMs,
  pagesWithoutFile,
  watchForGonePages,
} from "./gone-pages.ts";

const EMMA = "/site/src/pages/books/emma.html";
const DUNE = "/site/src/pages/books/dune.html";
const BOOK = "/site/src/pages/books/[slug].html";

/** The files on disk. Any other path fails with the error in `failures`, or ENOENT. */
const disk = new Set<string>();
const failures = new Map<string, string>();
const store = (...paths: string[]) =>
  pages.mockReturnValue(
    paths.map((absolutePagePath) => ({ absolutePagePath })),
  );

beforeEach(() => {
  disk.clear();
  failures.clear();
  store();
  failedPages.mockReturnValue([]);
  stat.mockReset().mockImplementation(async (path: string) => {
    if (disk.has(path)) return {};
    const code = failures.get(path) ?? "ENOENT";
    throw Object.assign(new Error(code), { code });
  });
});
afterEach(() => vi.useRealTimers());

describe("pagesWithoutFile", () => {
  it("names the stored and the failed pages whose file is gone", async () => {
    store(EMMA, DUNE);
    failedPages.mockReturnValue(["/site/src/pages/draft.html"]);
    disk.add(DUNE);
    expect(await pagesWithoutFile()).toEqual([
      EMMA,
      "/site/src/pages/draft.html",
    ]);
  });

  it("checks a route template once, however many pages it makes", async () => {
    store(BOOK, BOOK, BOOK);
    expect(await pagesWithoutFile()).toEqual([BOOK]);
    expect(stat).toHaveBeenCalledOnce();
  });

  it("counts a file whose folder became a file as gone, and one that cannot be read as there", async () => {
    store(EMMA, DUNE);
    failures.set(EMMA, "ENOTDIR").set(DUNE, "EACCES");
    expect(await pagesWithoutFile()).toEqual([EMMA]);
  });

  it("makes one check for each page, no more than 16 at a time", async () => {
    let running = 0;
    let most = 0;
    stat.mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise(setImmediate);
      running--;
    });
    store(...Array.from({ length: 1_000 }, (_, i) => `/pages/book-${i}.html`));
    expect(await pagesWithoutFile()).toEqual([]);
    expect(stat).toHaveBeenCalledTimes(1_000);
    expect(most).toBe(16);
  });
});

describe("watchForGonePages", () => {
  const start = () => {
    vi.useFakeTimers();
    const onUnlink = vi.fn();
    const onError = vi.fn();
    const stop = watchForGonePages(onUnlink, onError);
    onTestFinished(stop);
    return { onUnlink, onError, stop };
  };
  const moment = () => vi.advanceTimersByTimeAsync(lookDelayMs());

  it("a page whose file is still missing at the second look gets the unlink the watcher never sent", async () => {
    const { onUnlink, onError } = start();
    store(EMMA, DUNE);
    disk.add(DUNE);
    eventEmitter.emit("pages-built");
    expect(stat).not.toHaveBeenCalled();
    await moment();
    expect(onUnlink).not.toHaveBeenCalled();
    await moment();
    expect(onUnlink.mock.calls).toEqual([[EMMA]]);
    expect(onError).not.toHaveBeenCalled();
    // Only the missing page was looked for again.
    expect(stat).toHaveBeenCalledTimes(3);
  });

  it("a page that an editor deleted and wrote again keeps its place", async () => {
    const { onUnlink } = start();
    store(EMMA);
    eventEmitter.emit("pages-built");
    await moment();
    disk.add(EMMA);
    await moment();
    expect(stat).toHaveBeenCalledTimes(2);
    expect(onUnlink).not.toHaveBeenCalled();
  });

  it("a page whose own unlink came meanwhile is not removed twice", async () => {
    const { onUnlink } = start();
    store(EMMA);
    eventEmitter.emit("pages-built");
    await moment();
    store();
    await moment();
    expect(onUnlink).not.toHaveBeenCalled();
  });

  it("does not combine missing files from two different deletions of one page", async () => {
    const { onUnlink } = start();
    store(EMMA, DUNE);
    eventEmitter.emit("pages-built");
    await moment();
    // The watcher handles the first deletion. The page comes back and
    // disappears again while the next unlink is still in its atomic hold.
    store(DUNE);
    eventEmitter.emit("page-removed", EMMA);
    disk.add(EMMA);
    store(EMMA, DUNE);
    eventEmitter.emit("pages-built");
    disk.delete(EMMA);
    await moment();
    expect(onUnlink.mock.calls).toEqual([[DUNE]]);
    // If the second unlink never comes, the next pair of looks covers it.
    store(EMMA);
    await moment();
    await moment();
    expect(onUnlink.mock.calls).toEqual([[DUNE], [EMMA]]);
  });

  it("builds that end while a look waits or runs share one more after it", async () => {
    start();
    store(EMMA);
    disk.add(EMMA);
    for (let i = 0; i < 50; i++) eventEmitter.emit("pages-built");
    await moment();
    expect(stat).toHaveBeenCalledTimes(1);
    await moment();
    expect(stat).toHaveBeenCalledTimes(2);
    await moment();
    expect(stat).toHaveBeenCalledTimes(2);
  });

  it("waits longer when the watcher polls at an interval of its own", () => {
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    vi.stubEnv("CHOKIDAR_INTERVAL", undefined);
    expect(lookDelayMs()).toBe(500);
    vi.stubEnv("CHOKIDAR_INTERVAL", "1000");
    expect(lookDelayMs()).toBe(1_500);
  });

  it("shutdown cancels the wait, and a build that ends later starts none", async () => {
    const { stop, onUnlink } = start();
    store(EMMA);
    eventEmitter.emit("pages-built");
    expect(vi.getTimerCount()).toBe(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    eventEmitter.emit("pages-built");
    expect(vi.getTimerCount()).toBe(0);
    expect(onUnlink).not.toHaveBeenCalled();
  });

  it.each([1, 2])(
    "shutdown during check %i leaves no timer and removes nothing",
    async (check) => {
      const { stop, onUnlink } = start();
      store(EMMA);
      eventEmitter.emit("pages-built");
      if (check === 2) await moment();
      const file = Promise.withResolvers<void>();
      stat.mockImplementationOnce(() => file.promise);
      await moment();
      stop();
      file.reject(Object.assign(new Error("gone"), { code: "ENOENT" }));
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(onUnlink).not.toHaveBeenCalled();
    },
  );
});
