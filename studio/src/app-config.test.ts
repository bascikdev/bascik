// The studio's app (studio/app) runs on the Bascik dev server, which reloads an API route when a module it
// imports changes, but only for modules inside the app's own folders or a folder in pipeline.watchPaths. Its API
// routes import the studio's own modules from ../src, so every module the app imports from outside its folder
// must sit under a watched path, or an edit to it is ignored until the studio restarts.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { expect, test } from "vitest";
import config from "../app/bascik.config.ts";

const APP = resolve(import.meta.dirname, "..", "app");

/** Every .ts file under a folder. O(files). */
function tsFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

/** The relative modules each file imports, resolved to absolute paths. O(file size). */
function relativeImports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)].map((match) =>
    resolve(dirname(file), match[1]!),
  );
}

const inside = (path: string, folder: string): boolean =>
  !relative(folder, path).startsWith("..") &&
  !relative(folder, path).startsWith(sep);

test("every module the app imports from outside its folder is under a watched path", () => {
  const watched = (config.pipeline?.watchPaths ?? []).map((path) =>
    resolve(APP, path),
  );
  const outside = tsFiles(join(APP, "src"))
    .flatMap(relativeImports)
    .filter((module) => !inside(module, APP));
  // The API routes do import from ../src today; this test is not vacuous.
  expect(outside.length).toBeGreaterThan(0);
  const unwatched = [
    ...new Set(
      outside
        .filter((module) => !watched.some((folder) => inside(module, folder)))
        .map((module) => relative(APP, module)),
    ),
  ];
  expect(unwatched).toEqual([]);
});

test("the app's server never answers for a change still being made", () => {
  // A save hook may take SAVE_HOOK_MS for each file a change writes. A limit of the server's own would answer that a
  // change failed when its file was written.
  expect(config.http?.apiTimeout).toBe(0);
});
