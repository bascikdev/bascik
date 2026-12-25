import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolve } from "node:path";

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock("./paths.js", () => ({
  getHttpPath: vi.fn((p: string) => p),
}));

vi.mock("./file-system.js", () => ({
  getRelativePath: vi.fn((p: string) => p),
}));

// ─────────────────────────────────────────────────────────────────────────────

// Use dynamic imports so each test gets a fresh MemoryStore instance
let mem: Awaited<typeof import("./mem.ts")>["mem"];

beforeEach(async () => {
  vi.resetModules();
  // Re-import mem; the mocked paths/file-system factories are called fresh
  const memMod = await import("./mem.ts");
  mem = memMod.mem;
});

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const storeSample = async (key = "test-page", components: string[] = []) => {
  // With identity mocks, relativePagePath == absolutePagePath == httpPath
  await mem.storePage({
    relativePagePath: key,
    absolutePagePath: key,
    pageContent: `<html><body>Page: ${key}</body></html>`,
    usedComponentsNames: components,
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// storePage / getPage round-trip
// ─────────────────────────────────────────────────────────────────────────────

describe("storePage emits page-stored", () => {
  it("fires once the page is retrievable, with the relative page path", async () => {
    // Same fresh module graph as `mem`, so this is the emitter mem uses.
    const { eventEmitter } = await import("./events.ts");
    const seen: Array<{ relativePagePath: string; stored: boolean }> = [];
    const listener = ({ relativePagePath }: { relativePagePath: string }) =>
      seen.push({
        relativePagePath,
        stored: mem.getPageExact(relativePagePath) !== undefined,
      });
    eventEmitter.on("page-stored", listener);
    try {
      await storeSample("evt-test");
    } finally {
      eventEmitter.removeListener("page-stored", listener);
    }
    expect(seen).toEqual([{ relativePagePath: "evt-test", stored: true }]);
  });
});

describe("storePage + getPage round-trip", () => {
  it("returns the stored page for the correct httpPath", async () => {
    await storeSample("rt-test");
    const page = mem.getPage("rt-test");
    expect(page).toBeDefined();
    expect(page?.relativePagePath).toBe("rt-test");
    expect(page?.absolutePagePath).toBe("rt-test");
  });

  it("page content is stored as a Buffer", async () => {
    await storeSample("buf-test");
    const page = mem.getPage("buf-test");
    expect(Buffer.isBuffer(page?.content)).toBe(true);
  });

  it("page compressedContent is eventually populated as a Buffer (background compression)", async () => {
    await storeSample("br-test");
    await vi.waitFor(() => {
      const page = mem.getPage("br-test");
      expect(Buffer.isBuffer(page?.compressedContent)).toBe(true);
    });
  });

  it("page gzipContent is eventually populated alongside brotli, and both round-trip to the original bytes", async () => {
    const { gunzipSync, brotliDecompressSync } = await import("node:zlib");
    await storeSample("gz-test");
    await vi.waitFor(() => {
      const page = mem.getPage("gz-test");
      expect(Buffer.isBuffer(page?.gzipContent)).toBe(true);
      expect(Buffer.isBuffer(page?.compressedContent)).toBe(true);
    });
    const page = mem.getPage("gz-test")!;
    expect(gunzipSync(page.gzipContent!).equals(page.content)).toBe(true);
    expect(
      brotliDecompressSync(page.compressedContent!).equals(page.content),
    ).toBe(true);
  });

  it("a stale background gzip result never attaches to a page that was re-stored in the meantime", async () => {
    await storeSample("gz-race");
    const first = mem.getPage("gz-race")!;
    await mem.storePage({
      relativePagePath: "gz-race",
      absolutePagePath: "gz-race",
      pageContent: "<html><body>replaced</body></html>",
    });
    const second = mem.getPage("gz-race")!;
    expect(second.content).not.toBe(first.content);
    await vi.waitFor(() => {
      expect(Buffer.isBuffer(second.gzipContent)).toBe(true);
    });
    const { gunzipSync } = await import("node:zlib");
    expect(gunzipSync(second.gzipContent!).toString()).toBe(
      "<html><body>replaced</body></html>",
    );
  });

  it("keeps the page's CSP hashes with its content, and replaces them with it", async () => {
    // The dev server builds the Content-Security-Policy header from these,
    // so they must change in the same step as the content they describe.
    const store = (script: string) =>
      mem.storePage({
        relativePagePath: "csp-page",
        absolutePagePath: "csp-page",
        pageContent: `<html><body><script>${script}</script></body></html>`,
        cspHashes: { scripts: [`sha256-${script}`], styles: [] },
      });
    await store("first");
    expect(mem.getPage("csp-page")?.cspHashes).toEqual({
      scripts: ["sha256-first"],
      styles: [],
    });
    await store("second");
    const page = mem.getPage("csp-page");
    expect(page?.content.toString()).toContain("second");
    expect(page?.cspHashes).toEqual({ scripts: ["sha256-second"], styles: [] });
    // A page stored without hashes (the production server) carries none.
    await storeSample("no-csp");
    expect(mem.getPage("no-csp")).not.toHaveProperty("cspHashes");
  });

  it("stores usedComponentsSet as a Set", async () => {
    await storeSample("comp-test", ["my-nav", "my-footer"]);
    const page = mem.getPage("comp-test");
    expect(page?.usedComponentsSet).toBeInstanceOf(Set);
    expect(page?.usedComponentsSet.has("my-nav")).toBe(true);
    expect(page?.usedComponentsSet.has("my-footer")).toBe(true);
  });

  it("pre-computes etag property on StoredPage", async () => {
    await storeSample("etag-test");
    const page = mem.getPage("etag-test");
    expect(page?.etag).toBeDefined();
    expect(typeof page?.etag).toBe("string");
    expect(page?.etag?.startsWith('"')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// getPage fallback to 404
// ─────────────────────────────────────────────────────────────────────────────

describe("getPage fallback to /404", () => {
  it("returns undefined when path not found and no /404 page stored", () => {
    const page = mem.getPage("/definitely-not-stored");
    expect(page).toBeUndefined();
  });

  it("returns the /404 page as a fallback for unknown paths", async () => {
    await storeSample("/404");
    const fallback = mem.getPage("/this-does-not-exist");
    expect(fallback).toBeDefined();
    expect(fallback?.relativePagePath).toBe("/404");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// removePage
// ─────────────────────────────────────────────────────────────────────────────

describe("removePage", () => {
  it("removes the page so getPage returns undefined", async () => {
    await storeSample("remove-me");
    expect(mem.getPage("remove-me")).toBeDefined();
    mem.removePage("remove-me");
    expect(mem.getPage("remove-me")).toBeUndefined();
  });

  it("does nothing when the page does not exist", () => {
    // Should not throw
    expect(() => mem.removePage("nonexistent-key")).not.toThrow();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Component reverse-index (pagesThisComponentIsUsedOn)
// ─────────────────────────────────────────────────────────────────────────────

describe("pagesThisComponentIsUsedOn", () => {
  it("returns pages that use the given component", async () => {
    await storeSample("page-a", ["my-nav"]);
    await storeSample("page-b", ["my-nav", "my-footer"]);
    const pages = mem.pagesThisComponentIsUsedOn("my-nav");
    expect(pages).toContain("page-a");
    expect(pages).toContain("page-b");
  });

  it("returns an empty array for a component that has no pages", () => {
    expect(mem.pagesThisComponentIsUsedOn("unused-comp")).toEqual([]);
  });

  it("removes a page from the component index when the page is removed", async () => {
    await storeSample("comp-page", ["my-widget"]);
    expect(mem.pagesThisComponentIsUsedOn("my-widget")).toContain("comp-page");
    mem.removePage("comp-page");
    expect(mem.pagesThisComponentIsUsedOn("my-widget")).not.toContain(
      "comp-page",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Update (store same page twice)
// ─────────────────────────────────────────────────────────────────────────────

describe("storePage update", () => {
  it("overwrites an existing page with new content", async () => {
    await mem.storePage({
      relativePagePath: "update-test",
      absolutePagePath: "update-test",
      pageContent: "<html>v1</html>",
    });
    await mem.storePage({
      relativePagePath: "update-test",
      absolutePagePath: "update-test",
      pageContent: "<html>v2</html>",
    });
    const page = mem.getPage("update-test");
    // The content buffer should contain v2
    expect(page?.content.toString()).toContain("v2");
    expect(page?.content.toString()).not.toContain("v1");
  });

  it("updates the component index when a page drops a component", async () => {
    // First store with two components
    await mem.storePage({
      relativePagePath: "upd-comp",
      absolutePagePath: "upd-comp",
      pageContent: "<html></html>",
      usedComponentsNames: ["comp-a", "comp-b"],
    });
    expect(mem.pagesThisComponentIsUsedOn("comp-b")).toContain("upd-comp");

    // Re-store with only comp-a (comp-b dropped)
    await mem.storePage({
      relativePagePath: "upd-comp",
      absolutePagePath: "upd-comp",
      pageContent: "<html></html>",
      usedComponentsNames: ["comp-a"],
    });
    expect(mem.pagesThisComponentIsUsedOn("comp-a")).toContain("upd-comp");
    expect(mem.pagesThisComponentIsUsedOn("comp-b")).not.toContain("upd-comp");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// fileDependencies / pagesDependentOnFile
// ─────────────────────────────────────────────────────────────────────────────

describe("fileDependencies and pagesDependentOnFile", () => {
  it("returns empty array for an unknown file path", () => {
    expect(mem.pagesDependentOnFile("content/unknown.md")).toEqual([]);
  });

  it("returns the list of pages that depend on a specific file", async () => {
    await mem.storePage({
      relativePagePath: "pages/cli.html",
      absolutePagePath: "pages/cli.html",
      pageContent: "<html></html>",
      fileDependencies: ["content/cli.md", "scripts/md-renderer.ts"],
    });

    await mem.storePage({
      relativePagePath: "pages/testing.html",
      absolutePagePath: "pages/testing.html",
      pageContent: "<html></html>",
      fileDependencies: ["content/testing.md", "scripts/md-renderer.ts"],
    });

    expect(mem.pagesDependentOnFile("content/cli.md")).toEqual([
      "pages/cli.html",
    ]);
    expect(mem.pagesDependentOnFile("content/testing.md")).toEqual([
      "pages/testing.html",
    ]);
    expect(mem.pagesDependentOnFile("scripts/md-renderer.ts")).toContain(
      "pages/cli.html",
    );
    expect(mem.pagesDependentOnFile("scripts/md-renderer.ts")).toContain(
      "pages/testing.html",
    );
  });

  it("normalizes path strings so absolute, relative, and ./ paths match", async () => {
    await mem.storePage({
      relativePagePath: "pages/cli.html",
      absolutePagePath: "pages/cli.html",
      pageContent: "<html></html>",
      fileDependencies: ["./content/cli.md"],
    });

    expect(mem.pagesDependentOnFile("content/cli.md")).toEqual([
      "pages/cli.html",
    ]);
    expect(mem.pagesDependentOnFile(`${process.cwd()}/content/cli.md`)).toEqual(
      ["pages/cli.html"],
    );
  });

  it("updates file dependencies when a page is updated", async () => {
    await mem.storePage({
      relativePagePath: "pages/dynamic.html",
      absolutePagePath: "pages/dynamic.html",
      pageContent: "<html></html>",
      fileDependencies: ["content/old.md"],
    });
    expect(mem.pagesDependentOnFile("content/old.md")).toEqual([
      "pages/dynamic.html",
    ]);

    await mem.storePage({
      relativePagePath: "pages/dynamic.html",
      absolutePagePath: "pages/dynamic.html",
      pageContent: "<html></html>",
      fileDependencies: ["content/new.md"],
    });
    expect(mem.pagesDependentOnFile("content/old.md")).toEqual([]);
    expect(mem.pagesDependentOnFile("content/new.md")).toEqual([
      "pages/dynamic.html",
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Failed-dependency index (prompt 99)
// ─────────────────────────────────────────────────────────────────────────────

describe("failed dependencies so a missing helper is tracked", () => {
  const PAGE = "pages/missing-import.html";

  it("pagesDependentOnFile returns a page with recorded failed dependencies", () => {
    mem.recordFailedDependencies(PAGE, ["src/lib/new-helper.ts"]);
    expect(mem.pagesDependentOnFile("src/lib/new-helper.ts")).toContain(PAGE);
  });

  it("replacing failed dependencies removes obsolete entries", () => {
    mem.recordFailedDependencies(PAGE, ["src/lib/old-helper.ts"]);
    mem.recordFailedDependencies(PAGE, ["src/lib/new-helper.ts"]);
    expect(mem.pagesDependentOnFile("src/lib/old-helper.ts")).toEqual([]);
    expect(mem.pagesDependentOnFile("src/lib/new-helper.ts")).toContain(PAGE);
  });

  it("re-recording with no missing deps clears the page's failed dependencies", () => {
    mem.recordFailedDependencies(PAGE, ["src/lib/missing-helper.ts"]);
    mem.recordFailedDependencies(PAGE, []);
    expect(mem.pagesDependentOnFile("src/lib/missing-helper.ts")).toEqual([]);
  });

  it("removing a page clears its failed dependencies", async () => {
    mem.recordFailedDependencies(PAGE, ["src/lib/ghost-helper.ts"]);
    mem.removePage(PAGE);
    expect(mem.pagesDependentOnFile("src/lib/ghost-helper.ts")).toEqual([]);
  });

  it("does not let a page's failed deps leak to another page on removal", async () => {
    const other = "pages/other.html";
    mem.recordFailedDependencies(PAGE, ["src/lib/shared-helper.ts"]);
    mem.recordFailedDependencies(other, ["src/lib/shared-helper.ts"]);
    mem.removePage(PAGE);
    expect(mem.pagesDependentOnFile("src/lib/shared-helper.ts")).toEqual([
      other,
    ]);
  });
});

// Finding 40: a page that fails during component expansion (a cycle, a component build
// script that throws) is never stored, so no component index names it. Remembering that
// its last build failed lets a component edit rebuild it.
describe("pages whose last build failed", () => {
  const PAGE = "pages/cycle.html";

  it("lists a page recorded as failed, once", () => {
    mem.recordFailedPage(PAGE);
    mem.recordFailedPage(PAGE);
    expect(mem.pagesWhoseLastBuildFailed()).toEqual([PAGE]);
  });

  it("forgets the page when it is stored successfully", async () => {
    mem.recordFailedPage("test-page");
    await storeSample("test-page");
    expect(mem.pagesWhoseLastBuildFailed()).toEqual([]);
  });

  it("keeps the error a page's newest build failed with until the page is stored", async () => {
    mem.recordFailedPage("test-page", { message: "Broken" });
    // An older job that fails later says nothing about the page as it is.
    mem.recordFailedPage("test-page");
    mem.recordFailedPage(PAGE);
    expect(mem.buildErrors()).toEqual([["test-page", { message: "Broken" }]]);
    expect(mem.hasBuildError(resolve("test-page"))).toBe(true);
    expect(mem.hasBuildError(PAGE)).toBe(false);
    await storeSample("test-page");
    expect(mem.buildErrors()).toEqual([]);
    expect(mem.hasBuildError("test-page")).toBe(false);
  });

  it("forgets a page that has nothing left to mend", () => {
    mem.recordFailedPage(PAGE, { message: "Broken" });
    expect(mem.forgetFailedPage(resolve(PAGE))).toBe(true);
    expect(mem.pagesWhoseLastBuildFailed()).toEqual([]);
    expect(mem.forgetFailedPage(PAGE)).toBe(false);
  });

  it("forgets a page that was never stored when it is removed", () => {
    mem.recordFailedPage(PAGE);
    mem.recordFailedPage("pages/other.html");
    mem.removePage(PAGE);
    expect(mem.pagesWhoseLastBuildFailed()).toEqual(["pages/other.html"]);
  });

  it("treats relative and absolute spellings of a page as one", () => {
    mem.recordFailedPage(PAGE);
    mem.removePage(resolve(PAGE));
    expect(mem.pagesWhoseLastBuildFailed()).toEqual([]);
  });

  it("forgets it on removal by relative path too", async () => {
    await storeSample("test-page");
    mem.recordFailedPage("test-page");
    mem.removeByRelativePath("test-page");
    expect(mem.pagesWhoseLastBuildFailed()).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// In-flight rebuilds & dirty page tracking
// ─────────────────────────────────────────────────────────────────────────────

describe("dirty page tracking and pending in-flight rebuilds", () => {
  it("marks a page dirty when dependencies change and resolves getPage after rebuild", async () => {
    await storeSample("doc-page");
    expect(mem.isDirty("doc-page")).toBe(false);

    mem.markDirty("doc-page");
    expect(mem.isDirty("doc-page")).toBe(true);

    let resolved = false;
    const rebuildPromise = mem.waitForFreshPage("doc-page").then((page) => {
      resolved = true;
      return page;
    });

    expect(resolved).toBe(false);

    // Now store fresh rebuild
    await mem.storePage({
      relativePagePath: "doc-page",
      absolutePagePath: "doc-page",
      pageContent: "<html><body>Fresh Version</body></html>",
    });

    const freshPage = await rebuildPromise;
    expect(resolved).toBe(true);
    expect(mem.isDirty("doc-page")).toBe(false);
    expect(freshPage?.content.toString("utf8")).toContain("Fresh Version");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Open-page tracking
// ─────────────────────────────────────────────────────────────────────────────

describe("openPages tracking", () => {
  it("starts empty", () => {
    expect(mem.openPages).toEqual([]);
  });

  it("trackOpenPage adds an http path", () => {
    mem.trackOpenPage("/about");
    expect(mem.openPages).toContain("/about");
  });

  it("untrackOpenPage removes the path", () => {
    mem.trackOpenPage("/about");
    mem.untrackOpenPage("/about");
    expect(mem.openPages).not.toContain("/about");
  });

  it("tracks multiple pages independently", () => {
    mem.trackOpenPage("/about");
    mem.trackOpenPage("/faq");
    expect(mem.openPages).toContain("/about");
    expect(mem.openPages).toContain("/faq");
  });

  it("untracking one page does not affect others", () => {
    mem.trackOpenPage("/about");
    mem.trackOpenPage("/faq");
    mem.untrackOpenPage("/about");
    expect(mem.openPages).not.toContain("/about");
    expect(mem.openPages).toContain("/faq");
  });

  it("tracking the same path twice does not duplicate it", () => {
    mem.trackOpenPage("/about");
    mem.trackOpenPage("/about");
    expect(mem.openPages.filter((p) => p === "/about")).toHaveLength(1);
  });

  it("untracking a path that was never tracked is a no-op", () => {
    expect(() => mem.untrackOpenPage("/never-tracked")).not.toThrow();
    expect(mem.openPages).toEqual([]);
  });

  it("untracking one connection for a path does not remove it when another is open", () => {
    mem.trackOpenPage("/about");
    mem.trackOpenPage("/about");
    mem.untrackOpenPage("/about");
    expect(mem.openPages).toContain("/about");
  });

  it("untracking all connections for a path removes it", () => {
    mem.trackOpenPage("/about");
    mem.trackOpenPage("/about");
    mem.untrackOpenPage("/about");
    mem.untrackOpenPage("/about");
    expect(mem.openPages).not.toContain("/about");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Boot state: isBooting / setBootingDone
// ─────────────────────────────────────────────────────────────────────────────

describe("boot state", () => {
  it("isBooting is true on a fresh MemoryStore", () => {
    expect(mem.isBooting).toBe(true);
  });

  it("setBootingDone sets isBooting to false", () => {
    mem.setBootingDone();
    expect(mem.isBooting).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Prompt 67: the server-script plan is computed at store time
// ─────────────────────────────────────────────────────────────────────────────

describe("storePage precomputes serverScriptPlan", () => {
  it("stores a 5-segment plan for a page with two server scripts whose bytes round-trip", async () => {
    const html =
      `<p>a</p><script data-bascik-server>export default function() { return '1'; }</script><p>b</p>` +
      `<script data-bascik-stream>export default function() { return '2'; }</script><p>c</p>`;
    await mem.storePage({
      relativePagePath: "plan-page",
      absolutePagePath: "plan-page",
      pageContent: html,
      usedComponentsNames: [],
    });
    const page = mem.getPage("plan-page")!;
    expect(page.serverScriptPlan).toBeDefined();
    const plan = page.serverScriptPlan!;
    expect("segments" in plan).toBe(true);
    if (!("segments" in plan)) return;
    expect(
      plan.segments.map((s) => (s.kind === "static" ? "static" : s.mode)),
    ).toEqual(["static", "server", "static", "stream", "static"]);
    expect(plan.firstStreamIndex).toBe(3);
    const rebuilt = Buffer.concat(
      plan.segments.map((s) =>
        s.kind === "static" ? s.bytes : Buffer.from(s.job.fullTag),
      ),
    ).toString();
    expect(rebuilt).toBe(html);
    expect(
      (page as unknown as Record<string, unknown>).hasServerScripts,
    ).toBeUndefined();
  });

  it("stores no plan for a page without server scripts", async () => {
    await mem.storePage({
      relativePagePath: "static-page",
      absolutePagePath: "static-page",
      pageContent: "<p>static</p>",
      usedComponentsNames: [],
    });
    expect(mem.getPage("static-page")!.serverScriptPlan).toBeUndefined();
  });

  it("stores no plan for a page that only talks about server scripts", async () => {
    // A documentation page, a blog post, or an escaped code sample contains the directive's name as
    // text. Nothing on it runs per request, so it must stay a plain cacheable, compressible page. The
    // byte pre-filter matches it, so the exact scan is what must decide.
    const prose =
      "<p>Add <code>data-bascik-server</code> to a script. Streaming uses data-bascik-stream.</p>";
    const escaped =
      "<pre><code>&lt;script data-bascik-server&gt;export default () =&gt; 1&lt;/script&gt;</code></pre>";
    const comment = "<!-- <script data-bascik-server>old()</script> -->";
    for (const [name, html] of [
      ["prose", prose],
      ["escaped-sample", escaped],
      ["only-a-mention-in-an-attribute", '<p title="data-bascik-server">x</p>'],
    ] as const) {
      await mem.storePage({
        relativePagePath: name,
        absolutePagePath: name,
        pageContent: html,
        usedComponentsNames: [],
      });
      expect(mem.getPage(name)!.serverScriptPlan, name).toBeUndefined();
    }
    // An HTML comment is not a script either, but the exact scan is regex-based and does not parse
    // comments. It is pinned here so a change to that behavior is a deliberate one.
    await mem.storePage({
      relativePagePath: "commented",
      absolutePagePath: "commented",
      pageContent: comment,
      usedComponentsNames: [],
    });
    expect(mem.getPage("commented")!.serverScriptPlan).toBeDefined();
  });

  it("keeps the plan for a page with a real script among text that also mentions the directive", async () => {
    const html =
      "<p>The <code>data-bascik-server</code> attribute runs code per request.</p>" +
      "<script data-bascik-server>export default function() { return '1'; }</script>";
    await mem.storePage({
      relativePagePath: "mixed",
      absolutePagePath: "mixed",
      pageContent: html,
      usedComponentsNames: [],
    });
    const plan = mem.getPage("mixed")!.serverScriptPlan!;
    expect(
      "segments" in plan &&
        plan.segments.some((segment) => segment.kind === "script"),
    ).toBe(true);
  });

  it("keeps the plan for a sidecar placeholder, which is a real script", async () => {
    const html =
      '<script type="text/bascik-server" data-bascik-server-id="missing-id"></script>';
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await mem.storePage({
        relativePagePath: "placeholder",
        absolutePagePath: "placeholder",
        pageContent: html,
        usedComponentsNames: [],
      });
      // The sidecar has no such id, so planning fails. That failure must still be stored (and fail
      // production startup validation), not hidden by the new "no script means no plan" rule.
      const plan = mem.getPage("placeholder")!.serverScriptPlan;
      expect(plan && "error" in plan).toBe(true);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("stores a planner error on the page instead of throwing, so other pages still load", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const bad = `<script data-bascik-server data-bascik-build>x</script>`;
      await expect(
        mem.storePage({
          relativePagePath: "bad-page",
          absolutePagePath: "bad-page",
          pageContent: bad,
          usedComponentsNames: [],
        }),
      ).resolves.not.toThrow();
      const page = mem.getPage("bad-page")!;
      expect(page.serverScriptPlan).toBeDefined();
      expect("error" in page.serverScriptPlan!).toBe(true);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// storePage carries the component manifest of its publication (prompt 157)
// ─────────────────────────────────────────────────────────────────────────────

describe("storePage carries the component manifest of its publication (prompt 157)", () => {
  // A page's server and stream scripts render component tags at request time
  // with the manifest its page was built against (D6). The store keeps the
  // reference it was handed, so a page re-stored by a later publication
  // carries that publication's manifest while a page the publication did not
  // touch keeps the old one: a request never mixes two versions.
  const manifestFor = (
    version: string,
  ): import("./component-manifest.ts").ComponentManifest => ({
    schema: 1,
    identifiers: false,
    minifyHtml: false,
    base: "/",
    inheritAttributes: true,
    components: {
      "server-card": {
        name: "server-card",
        filePath: `src/components/server-card/server-card.html#${version}`,
        template: null,
        css: null,
        jobs: [],
        cspStable: { style: true, script: true },
        scriptHashes: [],
      },
    },
  });
  const SERVER_PAGE = `<p>a</p><script data-bascik-server>export default () => '<server-card></server-card>';</script>`;

  it("a StoredPage carries the manifest it was stored with, by reference", async () => {
    const manifest = manifestFor("one");
    await mem.storePage({
      relativePagePath: "manifest-page",
      absolutePagePath: "manifest-page",
      pageContent: SERVER_PAGE,
      usedComponentsNames: [],
      componentManifest: manifest,
    });
    const page = mem.getPage("manifest-page")!;
    expect(page.serverScriptPlan).toBeDefined();
    expect(page.componentManifest).toBe(manifest);
  });

  it("a page stored after invalidation carries the new manifest and the old page keeps the old reference", async () => {
    const first = manifestFor("one");
    await mem.storePage({
      relativePagePath: "page-a",
      absolutePagePath: "page-a",
      pageContent: SERVER_PAGE,
      usedComponentsNames: [],
      componentManifest: first,
    });
    await mem.storePage({
      relativePagePath: "page-b",
      absolutePagePath: "page-b",
      pageContent: SERVER_PAGE,
      usedComponentsNames: [],
      componentManifest: first,
    });

    // The component list was invalidated and only page-b was re-stored.
    const second = manifestFor("two");
    await mem.storePage({
      relativePagePath: "page-b",
      absolutePagePath: "page-b",
      pageContent: SERVER_PAGE,
      usedComponentsNames: [],
      componentManifest: second,
    });

    expect(mem.getPage("page-a")!.componentManifest).toBe(first);
    expect(mem.getPage("page-b")!.componentManifest).toBe(second);
    expect(mem.getPage("page-b")!.componentManifest).not.toBe(first);
  });

  // Prompt 157 remeasure: the renderer's per-page work (the component tag
  // search, the plan's modes) is done when the page is stored, so the first
  // request to a server or stream route does not pay for it.
  const renderable = () => {
    const manifest = manifestFor("one");
    manifest.components["server-card"].template = {
      fileContent: ["<p>card</p>"],
    } as never;
    return manifest;
  };

  it("storing a server page with a renderable manifest compiles its component search then", async () => {
    const { __componentScanStatsForTests: stats } =
      await import("./component-scan-stats.ts");
    const before = stats.searchesCompiled;
    await mem.storePage({
      relativePagePath: "prepared-page",
      absolutePagePath: "prepared-page",
      pageContent: SERVER_PAGE,
      usedComponentsNames: [],
      componentManifest: renderable(),
    });
    expect(stats.searchesCompiled).toBe(before + 1);
  });

  it("misuse: a static page stored with a manifest prepares nothing", async () => {
    const { __componentScanStatsForTests: stats } =
      await import("./component-scan-stats.ts");
    const before = stats.searchesCompiled;
    await mem.storePage({
      relativePagePath: "static-with-manifest",
      absolutePagePath: "static-with-manifest",
      pageContent: "<p>static</p>",
      usedComponentsNames: [],
      componentManifest: renderable(),
    });
    expect(stats.searchesCompiled).toBe(before);
  });

  it("a page stored without a manifest carries none, so a static site pays nothing", async () => {
    await mem.storePage({
      relativePagePath: "plain-page",
      absolutePagePath: "plain-page",
      pageContent: "<p>static</p>",
      usedComponentsNames: [],
    });
    expect(mem.getPage("plain-page")!.componentManifest).toBeUndefined();
  });
});
