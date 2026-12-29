import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { MOVING_MS } from "./edit-timing.ts";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const mocks = vi.hoisted(() => ({
  watch: vi.fn(),
  run: vi.fn(),
  batch: vi.fn(),
  recordEdit: vi.fn(),
  all: vi.fn(),
  remove: vi.fn(),
  deps: vi.fn(),
  components: vi.fn(),
  planPages: vi.fn(),
  failedPages: vi.fn(),
  checkComponents: vi.fn(),
  buildScripts: vi.fn(),
  importers: vi.fn(),
  clear: vi.fn(),
  copy: vi.fn(),
  invalidateComponents: vi.fn(),
  storedPages: vi.fn(),
  copiedAssets: vi.fn(),
  forgetAsset: vi.fn(),
  shutdown: [] as (() => Promise<void>)[],
  config: {
    directory: {
      pages: "src/pages",
      components: ["src/components"],
      out: "dist",
    },
    pipeline: {
      watchPaths: ["content/*.md"],
      exec: [{ script: "scripts/pre.ts", watch: ["content/*.md"] }] as {
        script: string;
        watch: string[];
        phase?: "post";
      }[],
    },
  },
}));
vi.mock("chokidar", () => ({ default: { watch: mocks.watch } }));
vi.mock("./config.ts", async () => ({
  BascikConfig: mocks.config,
  shouldLog: (await import("./log-level.ts")).shouldLog,
}));
vi.mock("./events.ts", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    eventEmitter: new EventEmitter(),
    registerShutdownHandler: (fn: () => Promise<void>) =>
      mocks.shutdown.push(fn),
  };
});
vi.mock("./exec.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./exec.ts")>()),
  runScript: mocks.run,
}));
vi.mock("./processing.ts", () => ({
  processAllPages: mocks.all,
  processPageBatch: mocks.batch,
  recordEdit: mocks.recordEdit,
  checkComponentsLoad: mocks.checkComponents,
  removePage: mocks.remove,
}));
// Every member watch-source.ts and pages-root-removal.ts read. A missing one
// throws inside the watcher, where the error becomes a "watch error" log line
// instead of a failure: afterEach fails any test that logs one.
vi.mock("./mem.ts", () => ({
  mem: {
    openPages: [],
    pages: mocks.storedPages,
    pagesDependentOnFile: mocks.deps,
    pagesThisComponentIsUsedOn: mocks.components,
    pagesWithServerScriptPlan: mocks.planPages,
    pagesWhoseLastBuildFailed: mocks.failedPages,
  },
}));
vi.mock("./components.ts", () => ({
  invalidateComponentListCache: mocks.invalidateComponents,
  componentsImportingStylesheet: mocks.importers,
  componentsHaveBuildScripts: mocks.buildScripts,
}));
vi.mock("./build-scripts.ts", () => ({ clearBuildScriptCaches: mocks.clear }));
vi.mock("./file-system.ts", () => ({
  copyStaticAssets: mocks.copy,
  copyReplicatePath: mocks.copy,
  deleteDistFile: mocks.remove,
  deleteDistDir: mocks.remove,
  copiedPageAssetPaths: mocks.copiedAssets,
  forgetCopiedPageAsset: mocks.forgetAsset,
}));
vi.mock("./asset-filter.ts", () => ({
  isInlineStylesheet: () => false,
  isStaticAssetPath: () => false,
}));

import { watchSourceCycles } from "./watch-source.ts";
import { eventEmitter } from "./events.ts";
import { publishFileBuilt } from "./compilation-events.ts";

// The pages folder is a real folder (pages-root-removal.ts checks the disk
// for it), so a test can remove it and put it back. Mem stores page paths
// relative to the project, as `alias` gives them.
let pagesDir = "";
const inPages = (path: string) => join(pagesDir, path);
const alias = (path: string) => relative(process.cwd(), inPages(path));
let consoleError: MockInstance<typeof console.error>;
let consoleWarn: MockInstance<typeof console.warn>;
let consoleLog: MockInstance<typeof console.log>;

let watcher: EventEmitter & { close: ReturnType<typeof vi.fn> };
beforeEach(() => {
  vi.useFakeTimers();
  pagesDir = join(
    mkdtempSync(join(tmpdir(), "bascik-watch-source-")),
    "src/pages",
  );
  mkdirSync(pagesDir, { recursive: true });
  mocks.config.directory.pages = pagesDir;
  consoleError = vi.spyOn(console, "error");
  consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
  consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
  mocks.storedPages.mockReset().mockReturnValue([]);
  mocks.copiedAssets.mockReset().mockReturnValue([]);
  mocks.forgetAsset.mockReset();
  for (const mock of [
    mocks.run,
    mocks.batch,
    mocks.all,
    mocks.remove,
    mocks.copy,
  ])
    mock.mockReset().mockResolvedValue(undefined);
  mocks.clear.mockReset();
  mocks.invalidateComponents.mockReset();
  mocks.deps.mockReset().mockReturnValue([alias("consumer.html")]);
  mocks.components.mockReset().mockReturnValue([]);
  mocks.planPages.mockReset().mockReturnValue([]);
  mocks.failedPages.mockReset().mockReturnValue([]);
  mocks.buildScripts.mockReset().mockReturnValue(false);
  mocks.importers.mockReset().mockReturnValue([]);
  mocks.config.pipeline.watchPaths = ["content/*.md"];
  mocks.config.pipeline.exec = [
    { script: "scripts/pre.ts", watch: ["content/*.md"] },
  ];
  watcher = Object.assign(new EventEmitter(), {
    close: vi.fn().mockResolvedValue(undefined),
  });
  mocks.watch.mockReset().mockImplementation(() => {
    queueMicrotask(() => watcher.emit("ready"));
    return watcher;
  });
});
afterEach(async () => {
  for (const close of mocks.shutdown.splice(0)) await close();
  eventEmitter.removeAllListeners();
  vi.useRealTimers();
  rmSync(join(pagesDir, "../.."), { recursive: true, force: true });
  const watchErrors = consoleError.mock.calls.filter((args) =>
    String(args[0]).includes("watch error"),
  );
  consoleError.mockRestore();
  consoleWarn.mockRestore();
  consoleLog.mockRestore();
  expect(watchErrors).toEqual([]);
});

describe("source observer and phase queue integration", () => {
  it("deduplicates a directly edited page also found under a relative dependency alias", async () => {
    mocks.deps.mockReturnValue([alias("index.html")]);
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    watcher.emit("all", "change", inPages("index.html"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("index.html"),
    ]);
  });
  it("watches glob roots once, filters nonmatches and output writes, and compiles one associated batch", async () => {
    const pre = Promise.withResolvers<void>();
    mocks.run.mockReturnValueOnce(pre.promise);
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    expect(mocks.watch).toHaveBeenCalledTimes(1);
    const [roots, options] = mocks.watch.mock.calls[0];
    expect(roots.filter((root: string) => root === "content")).toHaveLength(1);
    expect(options.ignored(resolve("dist/generated.json"))).toBe(true);
    watcher.emit("all", "change", "content/ignored.txt");
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.run).not.toHaveBeenCalled();
    watcher.emit("all", "change", "content/doc.md");
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.batch).not.toHaveBeenCalled();
    pre.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("consumer.html"),
    ]);
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it("says that a page's file has built well at once, though another page of the same edit fails", async () => {
    consoleError.mockImplementation(() => {});
    const said = vi.fn();
    eventEmitter.on("file-built", said);
    try {
      mocks.batch.mockImplementationOnce(async () => {
        publishFileBuilt();
        throw new Error("Another page is broken");
      });
      await watchSourceCycles(vi.fn());
      eventEmitter.emit("boot-done");
      watcher.emit("all", "change", inPages("index.html"));
      await vi.advanceTimersByTimeAsync(50);
      expect(mocks.batch).toHaveBeenCalledOnce();
      expect(said).toHaveBeenCalledOnce();
    } finally {
      eventEmitter.off("file-built", said);
      consoleError.mockClear();
    }
  });

  it("says that a page's file was deleted when its cycle ends, though another page fails", async () => {
    consoleError.mockImplementation(() => {});
    const said = vi.fn();
    eventEmitter.on("file-removed", said);
    try {
      mocks.config.pipeline.exec = [
        { script: "scripts/post.ts", phase: "post", watch: ["src/"] },
      ];
      await watchSourceCycles(vi.fn());
      eventEmitter.emit("boot-done");
      mocks.all.mockClear();
      mocks.all.mockImplementationOnce(async () => {
        expect(said).not.toHaveBeenCalled();
        throw new Error("Another page is broken");
      });
      watcher.emit("all", "unlink", inPages("about.html"));
      await vi.advanceTimersByTimeAsync(50);
      expect(mocks.all).toHaveBeenCalledOnce();
      expect(said.mock.calls).toEqual([[inPages("about.html")]]);
      // It is said once, not again after the next edit.
      watcher.emit("all", "change", inPages("index.html"));
      await vi.advanceTimersByTimeAsync(50);
      expect(said).toHaveBeenCalledOnce();
    } finally {
      eventEmitter.off("file-removed", said);
      consoleError.mockClear();
    }
  });

  // The watcher reports a removed folder at once, and the files that were in it
  // 100 ms later (its `atomic` hold), here as chokidar orders them.
  const removeFolder = (folder: string, page: string) => {
    const { atomic } = mocks.watch.mock.calls[0][1];
    setTimeout(() => watcher.emit("all", "unlink", inPages(page)), atomic);
    watcher.emit("all", "unlinkDir", inPages(folder));
  };

  it("deleting a folder is one cycle with the pages that were in it, so a tab reloads once", async () => {
    const said = vi.fn();
    eventEmitter.on("file-removed", said);
    try {
      mocks.config.pipeline.exec = [
        { script: "scripts/pre.ts", watch: [`${alias("")}/`] },
      ];
      await watchSourceCycles(vi.fn());
      eventEmitter.emit("boot-done");
      mocks.all.mockClear();
      removeFolder("books", "books/emma.html");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(mocks.all).toHaveBeenCalledOnce();
      expect(mocks.remove.mock.calls).toEqual(
        expect.arrayContaining([
          [inPages("books")],
          [inPages("books/emma.html")],
        ]),
      );
      expect(said.mock.calls).toEqual([[inPages("books/emma.html")]]);
    } finally {
      eventEmitter.off("file-removed", said);
    }
  });

  // A page can disappear between watcher scans.
  it("a page found gone after a build is handled as if its unlink had come", async () => {
    const said = vi.fn();
    eventEmitter.on("file-removed", said);
    const page = inPages("books/emma.html");
    mocks.storedPages.mockReturnValue([{ absolutePagePath: page }]);
    mocks.remove.mockImplementation(async (path) => {
      if (path === page) mocks.storedPages.mockReturnValue([]);
    });
    try {
      await watchSourceCycles(vi.fn());
      eventEmitter.emit("boot-done");
      mocks.all.mockClear();
      eventEmitter.emit("pages-built");
      await vi.waitFor(() => expect(said).toHaveBeenCalled(), {
        timeout: 5_000,
      });
      expect(said.mock.calls).toEqual([[page]]);
      expect(mocks.remove.mock.calls).toEqual([[page]]);
      expect(mocks.all).toHaveBeenCalledOnce();
    } finally {
      eventEmitter.off("file-removed", said);
    }
  });

  it("the look for gone pages ends with the server", async () => {
    await watchSourceCycles(vi.fn());
    expect(eventEmitter.listenerCount("pages-built")).toBe(1);
    for (const close of mocks.shutdown.splice(0)) await close();
    expect(eventEmitter.listenerCount("pages-built")).toBe(0);
  });

  it("a folder deleted during boot is handled once boot is done", async () => {
    await watchSourceCycles(vi.fn());
    mocks.all.mockClear();
    removeFolder("books", "books/emma.html");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.all).not.toHaveBeenCalled();
    eventEmitter.emit("boot-done");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.all).toHaveBeenCalledOnce();
    expect(mocks.remove).toHaveBeenCalledWith(inPages("books"));
  });

  it("a folder put back before its files' events is built once, as the folder that is there", async () => {
    mocks.deps.mockReturnValue([]);
    mocks.config.pipeline.exec = [
      { script: "scripts/pre.ts", watch: [`${alias("")}/`] },
    ];
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.all.mockClear();
    watcher.emit("all", "unlinkDir", inPages("books"));
    watcher.emit("all", "addDir", inPages("books"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.all).toHaveBeenCalledOnce();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("a root-level glob does not watch node_modules, .git or the output (F187)", async () => {
    mocks.config.pipeline.watchPaths = ["**/*.md"];
    mocks.config.pipeline.exec = [
      { script: "scripts/pre.ts", watch: ["*.json"] },
    ];
    await watchSourceCycles(vi.fn());
    const [roots, options] = mocks.watch.mock.calls[0];
    expect(roots).toContain(".");
    for (const ignored of [
      "node_modules",
      "node_modules/pkg/README.md",
      ".git",
      ".git/HEAD",
      "src/pages/node_modules/x/a.md",
      "dist/notes.md",
      ".bascik/dist/server-scripts.json",
    ])
      expect(options.ignored(resolve(ignored)), ignored).toBe(true);
    for (const watched of ["README.md", "content/doc.md", "package.json"])
      expect(options.ignored(resolve(watched)), watched).toBe(false);
  });

  it("an explicit watch root inside node_modules is still watched", async () => {
    mocks.config.pipeline.watchPaths = [
      "**/*.css",
      "node_modules/@milk/frother-ui/dist",
    ];
    mocks.config.pipeline.exec = [];
    await watchSourceCycles(vi.fn());
    const [, options] = mocks.watch.mock.calls[0];
    expect(
      options.ignored(resolve("node_modules/@milk/frother-ui/dist/a.css")),
    ).toBe(false);
    expect(options.ignored(resolve("node_modules/other/a.css"))).toBe(true);
    expect(
      options.ignored(
        resolve("node_modules/@milk/frother-ui/dist/node_modules/x/a.css"),
      ),
    ).toBe(true);
  });

  it("exec-only source changes rebuild dependents and edits during boot are retained", async () => {
    mocks.config.pipeline.watchPaths = [];
    await watchSourceCycles(vi.fn());
    watcher.emit("all", "change", "content/doc.md");
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks.run).not.toHaveBeenCalled();
    eventEmitter.emit("boot-done");
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("consumer.html"),
    ]);
  });

  it("page edits do not rerun unmatched scripts and unknown source dependencies fall back to pages", async () => {
    mocks.deps.mockReturnValue([]);
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.all.mockClear();
    watcher.emit("all", "change", inPages("index.html"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("index.html"),
    ]);
    watcher.emit("all", "change", "content/doc.md");
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.all).toHaveBeenCalledTimes(1);
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it("rebuilds the pages of components whose stylesheets import an edited partial", async () => {
    mocks.deps.mockReturnValue([]);
    const partial = resolve("src/components/shared/tokens.css");
    mocks.importers.mockImplementation((path: string) =>
      path === partial ? ["my-card"] : [],
    );
    mocks.components.mockImplementation((name: string) =>
      name === "my-card" ? [alias("a.html"), alias("b.html")] : [],
    );
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.all.mockClear();
    watcher.emit("all", "change", "src/components/shared/tokens.css");
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.importers).toHaveBeenCalledWith(partial);
    expect(mocks.all).not.toHaveBeenCalled();
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("a.html"),
      inPages("b.html"),
    ]);
  });

  it("rescans static assets after a removed page directory is recreated", async () => {
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.copy.mockClear();
    mocks.all.mockClear();

    watcher.emit("all", "unlinkDir", inPages("images"));
    await vi.advanceTimersByTimeAsync(150);

    expect(mocks.remove).toHaveBeenCalledWith(inPages("images"));
    expect(mocks.copy).not.toHaveBeenCalled();

    watcher.emit("all", "addDir", inPages("images"));
    await vi.advanceTimersByTimeAsync(MOVING_MS - 1);
    expect(mocks.copy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(mocks.copy).toHaveBeenCalledOnce();
    expect(mocks.all).toHaveBeenCalledTimes(2);
  });

  it("runs the boot compile hook only after the source watcher is ready", async () => {
    const ready = Promise.withResolvers<void>();
    mocks.watch.mockReset().mockImplementation(() => {
      queueMicrotask(() => ready.promise.then(() => watcher.emit("ready")));
      return watcher;
    });
    const bootCompile = vi.fn(
      async (compileInitialSources: () => Promise<void>) => {
        expect(mocks.copy).not.toHaveBeenCalled();
        expect(mocks.all).not.toHaveBeenCalled();
        await compileInitialSources();
      },
    );

    const watchPromise = watchSourceCycles(vi.fn(), bootCompile);

    expect(bootCompile).not.toHaveBeenCalled();
    ready.resolve();
    await watchPromise;

    expect(bootCompile).toHaveBeenCalledOnce();
    expect(mocks.copy).toHaveBeenCalledTimes(1);
    expect(mocks.all).toHaveBeenCalledTimes(1);
  });

  it("keeps component list cache and unrelated build script memos warm on a direct page HTML edit", async () => {
    mocks.deps.mockReturnValue([]);
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.clear.mockClear();
    mocks.invalidateComponents.mockClear();

    const editedPage = inPages("index.html");
    watcher.emit("all", "change", editedPage);
    await vi.advanceTimersByTimeAsync(50);

    expect(mocks.invalidateComponents).not.toHaveBeenCalled();
    expect(mocks.clear).toHaveBeenCalledExactlyOnceWith(editedPage);
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([editedPage]);
  });

  it("clears all build script caches when a matching pre producer runs before a page edit", async () => {
    mocks.deps.mockReturnValue([]);
    mocks.config.pipeline.exec = [
      { script: "scripts/pre.ts", watch: [alias("*.html")] },
    ];
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.clear.mockClear();

    const editedPage = inPages("index.html");
    watcher.emit("all", "change", editedPage);
    await vi.advanceTimersByTimeAsync(50);

    expect(mocks.run).toHaveBeenCalledOnce();
    expect(mocks.clear).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([editedPage]);
  });

  it("invalidates component list cache and clears per-path build script memo when a component file changes", async () => {
    mocks.deps.mockReturnValue([]);
    mocks.components.mockReturnValue([alias("index.html")]);
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.clear.mockClear();
    mocks.invalidateComponents.mockClear();

    const editedComponent = resolve("src/components/my-card/my-card.html");
    watcher.emit("all", "change", editedComponent);
    await vi.advanceTimersByTimeAsync(50);

    expect(mocks.invalidateComponents).toHaveBeenCalledOnce();
    expect(mocks.clear).toHaveBeenCalledExactlyOnceWith(editedComponent);
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("index.html"),
    ]);
  });

  it("loads the components when one that no page uses changes, so its mistakes are said", async () => {
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.checkComponents.mockClear();
    mocks.deps.mockReturnValue([]);
    watcher.emit("all", "change", inPages("index.html"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.checkComponents).not.toHaveBeenCalled();
    watcher.emit("all", "change", resolve("src/components/unused.html"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.checkComponents).toHaveBeenCalledOnce();
  });

  it("rebuilds a page whose last build failed when a component file changes, though no index names it (finding 40)", async () => {
    mocks.deps.mockReturnValue([]);
    mocks.failedPages.mockReturnValue([alias("cycle.html")]);
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");

    watcher.emit("all", "change", resolve("src/components/b-card.html"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("cycle.html"),
    ]);

    // A page edit does not need them: only component inputs can fix an expansion failure.
    mocks.batch.mockClear();
    watcher.emit("all", "change", inPages("index.html"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("index.html"),
    ]);
  });

  it("rebuilds every page with a server-script plan when a component input changes, or a cache clear may reach a component build script, and only then (prompt 157)", async () => {
    // /catalog uses no component in its own markup: its server script returns
    // a component tag at request time, rendered with the manifest of the
    // component list the page was stored against. A component edit (any
    // list invalidation) must re-store it with the next list, whether or
    // not a tab has it open; a direct page edit keeps the list and does not.
    mocks.deps.mockReturnValue([]);
    mocks.components.mockReturnValue([alias("index.html")]);
    mocks.planPages.mockReturnValue([alias("catalog.html")]);
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.batch.mockClear();

    watcher.emit("all", "change", resolve("src/components/card/card.html"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.invalidateComponents).toHaveBeenCalledOnce();
    expect(mocks.batch).toHaveBeenCalledOnce();
    expect([...mocks.batch.mock.calls[0][0]].sort()).toEqual(
      [inPages("index.html"), inPages("catalog.html")].sort(),
    );

    mocks.batch.mockClear();
    mocks.invalidateComponents.mockClear();
    mocks.deps.mockReturnValue([alias("about.html")]);
    watcher.emit("all", "change", inPages("about.html"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.invalidateComponents).not.toHaveBeenCalled();
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("about.html"),
    ]);

    // A watched input clears the build caches, and with them the list. No
    // component has a build script, so nothing a plan page renders at
    // request time can have read it: only its dependents rebuild.
    mocks.batch.mockClear();
    mocks.deps.mockReturnValue([alias("consumer.html")]);
    watcher.emit("all", "change", resolve("content/post.md"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.invalidateComponents).toHaveBeenCalledOnce();
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith([
      inPages("consumer.html"),
    ]);

    // With a component build script, which may read the input (a menu built
    // from content/menu.json) and which only the manifest build ran for a
    // component met in script output, the plan pages rebuild too (D6).
    mocks.batch.mockClear();
    mocks.invalidateComponents.mockClear();
    mocks.buildScripts.mockReturnValue(true);
    watcher.emit("all", "change", resolve("content/post.md"));
    await vi.advanceTimersByTimeAsync(MOVING_MS - 1);
    expect(mocks.batch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.invalidateComponents).toHaveBeenCalledOnce();
    expect(mocks.batch).toHaveBeenCalledOnce();
    expect([...mocks.batch.mock.calls[0][0]].sort()).toEqual(
      [inPages("consumer.html"), inPages("catalog.html")].sort(),
    );
  });

  it("deleting a component used only in script output rebuilds every page with a server-script plan, so the tag passes through from the next manifest (prompt 157)", async () => {
    mocks.deps.mockReturnValue([]);
    mocks.planPages.mockReturnValue([alias("catalog.html")]);
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.batch.mockClear();

    watcher.emit("all", "unlink", resolve("src/components/card/card.html"));
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.invalidateComponents).toHaveBeenCalledOnce();
    expect(mocks.batch).toHaveBeenCalledOnce();
    expect([...mocks.batch.mock.calls[0][0]]).toContain(
      inPages("catalog.html"),
    );
  });
});

// With exec watch entries this observer, not watch.ts, owns the pages folder.
// The spawned dev server covers it end to end in
// dev-pages-folder-removed.integration.test.ts; these pin each step.
describe("source observer when the pages folder is removed", () => {
  const warnings = () =>
    consoleWarn.mock.calls.filter((args) =>
      String(args[0]).includes("(directory.pages) was removed"),
    );

  it("warns once, clears the pages' output without touching the output root, skips rebuilds, and rebuilds everything when the folder is back", async () => {
    writeFileSync(inPages("index.html"), "<h1>Middlemarch</h1>");
    mocks.storedPages.mockReturnValue([
      { absolutePagePath: inPages("index.html") },
    ]);
    // One that never built is not stored, and its error goes with it too.
    mocks.failedPages.mockReturnValueOnce([inPages("never.html")]);
    mocks.copiedAssets.mockReturnValue([inPages("covers/middlemarch.txt")]);
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    for (const mock of [mocks.all, mocks.batch, mocks.copy, mocks.remove])
      mock.mockClear();

    rmSync(pagesDir, { recursive: true, force: true });
    watcher.emit("all", "unlink", inPages("index.html"));
    watcher.emit("all", "unlinkDir", pagesDir);
    await vi.advanceTimersByTimeAsync(150);

    expect(warnings()).toHaveLength(1);
    expect(mocks.remove).toHaveBeenCalledWith(inPages("index.html"));
    // The rest is cleared after real checks on the disk, which the fake clock
    // does not wait for. The asset is the last of it.
    await vi.waitFor(
      () =>
        expect(mocks.forgetAsset).toHaveBeenCalledWith(
          inPages("covers/middlemarch.txt"),
        ),
      { timeout: 5_000, interval: 1 },
    );
    expect(mocks.remove).toHaveBeenCalledWith(inPages("never.html"));
    expect(mocks.remove).toHaveBeenCalledWith(
      inPages("covers/middlemarch.txt"),
    );
    expect(mocks.remove).not.toHaveBeenCalledWith(pagesDir);
    expect(mocks.all).not.toHaveBeenCalled();
    expect(mocks.batch).not.toHaveBeenCalled();

    // Later events, and the folder check, while it is gone: still quiet.
    watcher.emit("all", "unlink", inPages("about.html"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(warnings()).toHaveLength(1);
    expect(mocks.all).not.toHaveBeenCalled();
    expect(mocks.batch).not.toHaveBeenCalled();

    // Put back with no watcher event (`rm -rf src`, then a branch switch):
    // the folder check rebuilds its pages and static files.
    mkdirSync(pagesDir, { recursive: true });
    writeFileSync(inPages("index.html"), "<h1>Middlemarch</h1>");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(
      consoleLog.mock.calls.some((args) => String(args[0]).includes("is back")),
    ).toBe(true);
    expect(mocks.copy).toHaveBeenCalledOnce();
    expect(mocks.all).toHaveBeenCalledOnce();
    expect(warnings()).toHaveLength(1);
  });

  it("a rebuild that fails because the folder went mid-compile is the removal, not a build error", async () => {
    const reported: unknown[] = [];
    eventEmitter.on("build-error", (payload) => reported.push(payload));
    await watchSourceCycles(vi.fn());
    eventEmitter.emit("boot-done");
    mocks.batch.mockImplementationOnce(async () => {
      rmSync(pagesDir, { recursive: true, force: true });
      throw new Error(`pages directory ${pagesDir} does not exist`);
    });

    watcher.emit("all", "change", inPages("index.html"));
    await vi.advanceTimersByTimeAsync(50);

    expect(mocks.batch).toHaveBeenCalledOnce();
    expect(warnings()).toHaveLength(1);
    expect(reported).toEqual([]);
  });
});

// WHY: chokidar 6 reports initial-scan failures (EACCES on a watched folder)
// as `error` events, and an `error` event with no listener throws. A `once`
// listener left the watcher bare after the first failure, so a second
// failure crashed `bascik dev` instead of reporting.
describe("source observer errors (chokidar 6)", () => {
  it("rejects boot on the first scan error and survives a second one", async () => {
    const first = Object.assign(new Error("EACCES: permission denied"), {
      code: "EACCES",
    });
    mocks.watch.mockReset().mockImplementation(() => {
      queueMicrotask(() => {
        watcher.emit("error", first);
        watcher.emit("error", new Error("EACCES again"));
      });
      return watcher;
    });
    await expect(watchSourceCycles(vi.fn())).rejects.toBe(first);
    expect(watcher.listenerCount("error")).toBeGreaterThan(0);
    expect(() => watcher.emit("error", new Error("later"))).not.toThrow();
  });

  it("reports a watcher error after boot as a build error", async () => {
    const reported: unknown[] = [];
    eventEmitter.on("build-error", (payload) => reported.push(payload));
    await watchSourceCycles(vi.fn());
    expect(() =>
      watcher.emit("error", new Error("EMFILE: too many open files")),
    ).not.toThrow();
    expect(reported).toEqual([
      { code: "watch", message: "EMFILE: too many open files" },
    ]);
  });
});

it("claims the union of a page, components and known watched inputs once in an exec cycle", async () => {
  const card = resolve("src/components/card.html"),
    css = resolve("src/components/card.css"),
    md = resolve("content/book.md");
  mocks.components.mockReturnValue([alias("index.html"), alias("card.html")]);
  mocks.failedPages.mockReturnValue([alias("failed.html")]);
  mocks.planPages.mockReturnValue([alias("script.html")]);
  mocks.deps.mockImplementation((path) =>
    path === md ? [alias("card.html"), alias("book.html")] : [],
  );
  await watchSourceCycles(vi.fn());
  eventEmitter.emit("boot-done");
  mocks.all.mockClear();
  for (const path of [inPages("index.html"), card, css, md])
    watcher.emit("all", "change", path);
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.recordEdit.mock.calls).toEqual([[card], [css], [md]]);
  expect(mocks.all).not.toHaveBeenCalled();
  expect(mocks.batch).toHaveBeenCalledOnce();
  expect(mocks.batch.mock.calls[0][0].sort()).toEqual(
    ["index", "card", "failed", "script", "book"]
      .map((n) => inPages(n + ".html"))
      .sort(),
  );
});
