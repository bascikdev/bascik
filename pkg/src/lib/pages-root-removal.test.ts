/**
 * The pages folder is removed and no watcher says so, as `rm -rf src` can
 * leave it: the check for the folder is then the only one to clear its pages.
 * No build ends either, so the look for gone pages (gone-pages.ts) never
 * starts. Real files, page store and output folder.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The real config is read only.
vi.mock("./config.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./config.ts")>();
  return { ...actual, BascikConfig: { ...actual.BascikConfig } };
});

import { BascikConfig } from "./config.ts";
import { mem } from "./mem.ts";
import { createPagesRootRemoval } from "./pages-root-removal.ts";

let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bascik-pages-root-")));
  Object.assign(BascikConfig, {
    directory: {
      ...BascikConfig.directory,
      pages: join(root, "src/pages"),
      out: join(root, "dist"),
    },
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("a removed pages folder takes its stored pages and their output with it", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const source = join(root, "src/pages/emma.html");
  const output = join(root, "dist/emma.html");
  for (const folder of ["src/pages", "dist"])
    await mkdir(join(root, folder), { recursive: true });
  await writeFile(source, "<h1>Emma</h1>");
  await writeFile(output, "<h1>Emma</h1>");
  await mem.storePage({
    relativePagePath: "emma.html",
    absolutePagePath: source,
    pageContent: "<h1>Emma</h1>",
  });
  const removal = createPagesRootRemoval();
  expect(removal.isMissing()).toBe(false);
  expect(mem.pages()).toHaveLength(1);

  await rm(join(root, "src"), { recursive: true });
  expect(removal.isMissing()).toBe(true);
  await vi.waitFor(() => {
    expect(mem.pages()).toEqual([]);
    expect(existsSync(output)).toBe(false);
  });
  expect(warn).toHaveBeenCalledOnce();
});
