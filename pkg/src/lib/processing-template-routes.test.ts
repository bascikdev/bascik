import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const mocks = vi.hoisted(() => ({
  executeRoutesScript: vi.fn(),
  deleteDistFile: vi.fn(async () => {}),
}));

vi.mock("./routes.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./routes.ts")>()),
  executeRoutesScript: mocks.executeRoutesScript,
}));
// The real config, in a copy whose `isBuild` a test can set.
vi.mock("./config.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./config.ts")>();
  return { ...real, BascikConfig: { ...real.BascikConfig } };
});
vi.mock("./file-system.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./file-system.ts")>()),
  deleteDistFile: mocks.deleteDistFile,
}));

import { BascikConfig } from "./config.ts";
import {
  clearTemplateRoutesCache,
  expandPageToJobs,
  removePage,
  templateRoutesForGraph,
} from "./processing.ts";

const root = await mkdtemp(join(tmpdir(), "bascik-template-routes-"));
let count = 0;

/** A new template file, so each test owns its page's generations. */
const template = async (): Promise<string> => {
  const dir = join(root, String(count++));
  await mkdir(dir, { recursive: true });
  const path = join(dir, "[slug].html");
  await writeFile(path, "<main></main>");
  return path;
};

/** What a job that claimed only `page` hands to the expansion. */
const claimOf = (page: string, generation: number) => ({
  generations: new Map([[page, generation]]),
  edits: 0,
  pagesLeft: new Map(),
});

const routes = (...slugs: string[]) => ({
  routes: slugs.map((slug) => ({ params: { slug } })),
  cleanedHtml: "<main></main>",
  rejected: [],
});

beforeEach(() => {
  mocks.executeRoutesScript.mockReset();
  clearTemplateRoutesCache();
  (BascikConfig as { isBuild: boolean }).isBuild = false;
});

afterAll(async () => {
  (BascikConfig as { isBuild: boolean }).isBuild = false;
  await rm(root, { recursive: true, force: true });
});

// A page no job has claimed is at generation 0; `removePage` claims the next.
describe("the dev server's record of each template's routes", () => {
  it("records the routes of the newest claim's expansion", async () => {
    const page = await template();
    mocks.executeRoutesScript.mockResolvedValue(routes("dune", "emma"));
    await expandPageToJobs(page, undefined, claimOf(page, 0));
    expect(templateRoutesForGraph.get(page)).toEqual({
      status: "ok",
      routes: [{ slug: "dune" }, { slug: "emma" }],
      rejected: [],
    });
  });

  it("records a routes script that threw, then rethrows it", async () => {
    const page = await template();
    mocks.executeRoutesScript.mockRejectedValue(new Error("boom"));
    await expect(
      expandPageToJobs(page, undefined, claimOf(page, 0)),
    ).rejects.toThrow("boom");
    expect(templateRoutesForGraph.get(page)).toEqual({
      status: "error",
      error: "boom",
      rejected: [],
    });
  });

  it("records a template it could not read", async () => {
    const page = join(root, "missing", "[slug].html");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await expandPageToJobs(page, undefined, claimOf(page, 0))).toEqual(
        [],
      );
    } finally {
      warn.mockRestore();
    }
    expect(templateRoutesForGraph.get(page)).toMatchObject({
      status: "error",
      error: expect.stringContaining("ENOENT"),
    });
  });

  it("drops the record when the template is deleted, and a late expansion does not bring it back", async () => {
    const page = await template();
    mocks.executeRoutesScript.mockResolvedValue(routes("dune"));
    await expandPageToJobs(page, undefined, claimOf(page, 0));
    await removePage(page);
    expect(templateRoutesForGraph.get(page)).toBeUndefined();
    // An expansion claimed before the delete finishes after it.
    await expandPageToJobs(page, undefined, claimOf(page, 0));
    expect(templateRoutesForGraph.get(page)).toBeUndefined();
  });

  it("never lets an older expansion that finishes later write over a newer one", async () => {
    const page = await template();
    await removePage(page); // claims generation 1
    mocks.executeRoutesScript.mockResolvedValueOnce(routes("newer"));
    await expandPageToJobs(page, undefined, claimOf(page, 1));
    mocks.executeRoutesScript.mockResolvedValueOnce(routes("older"));
    await expandPageToJobs(page, undefined, claimOf(page, 0));
    expect(templateRoutesForGraph.get(page)).toMatchObject({
      routes: [{ slug: "newer" }],
    });
  });

  it("records nothing for an expansion without a claim, or in a build", async () => {
    const page = await template();
    mocks.executeRoutesScript.mockResolvedValue(routes("dune"));
    await expandPageToJobs(page);
    expect(templateRoutesForGraph.get(page)).toBeUndefined();
    (BascikConfig as { isBuild: boolean }).isBuild = true;
    await expandPageToJobs(page, undefined, claimOf(page, 0));
    expect(templateRoutesForGraph.get(page)).toBeUndefined();
  });
});
