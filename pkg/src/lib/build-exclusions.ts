import { existsSync } from "node:fs";
import { matchesGlob, relative, resolve } from "node:path";
import { BascikConfig } from "./config.ts";
import { pagesRelativeGlob } from "./targeted-build.ts";

/**
 * `pages.excludeFromBuild`: the files under `directory.pages` that only the
 * dev server serves. `readPagesDirectory` asks here for every source file and
 * `processAllPages` for every page a `[param]` template generates, so nothing
 * later in a build (the sitemap, the manifest, a `post` script reading the
 * output, a serverless bundle) meets a page that was left out.
 */

const WILDCARD = /[*?{(]/;

/** The entry relative to `directory.pages`; one that starts with the folder itself is accepted. */
const normalizeEntry = (entry: string): string => {
  const posix = entry.replace(/\\/g, "/");
  return (
    pagesRelativeGlob(posix, BascikConfig.directory.pages) ??
    posix.replace(/^\.?\/+/, "")
  );
};

/** Every folder above a path: `a/b/c.html` gives `a` and `a/b`. */
const foldersAbove = (path: string): string[] => {
  const segments = path.split("/").slice(0, -1);
  return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
};

/**
 * Whether one entry names `path` (both relative to `directory.pages`).
 * `drafts/**` and `drafts/` name a folder and everything in it, dotfiles
 * included; an entry without a wildcard names a file or a folder; any other
 * entry is a `path.matchesGlob` pattern. Brackets are always literal: in a
 * page path they name a route parameter (`blog/[slug].html`).
 */
export const entryNamesPath = (entry: string, path: string): boolean => {
  const name = entry.replace(/\/(\*\*)?$/, "");
  const candidates =
    name !== entry
      ? foldersAbove(path)
      : WILDCARD.test(entry)
        ? [path]
        : [path, ...foldersAbove(path)];
  const pattern = name.replaceAll("[", "[[]");
  return candidates.some(
    (candidate) => candidate === name || matchesGlob(candidate, pattern),
  );
};

const leftOutPages = new Set<string>();
const matchedEntries = new Set<string>();

/** Whether this build leaves out a path relative to `directory.pages`. Always false outside a build. */
const isLeftOut = (path: string): boolean => {
  if (!BascikConfig.isBuild) return false;
  const matched = (BascikConfig.pages?.excludeFromBuild ?? []).filter((entry) =>
    entryNamesPath(normalizeEntry(entry), path),
  );
  for (const entry of matched) matchedEntries.add(entry);
  if (matched.length > 0 && path.endsWith(".html")) leftOutPages.add(path);
  return matched.length > 0;
};

/** For a source file under `directory.pages`. */
export const isSourceLeftOutOfBuild = (filePath: string): boolean =>
  isLeftOut(
    relative(resolve(BascikConfig.directory.pages), resolve(filePath)).replace(
      /\\/g,
      "/",
    ),
  );

/** For a page's output path (`pages/blog/hello.html`), so a page a template generates can be named too. */
export const isOutputLeftOutOfBuild = (relativePagePath: string): boolean =>
  isLeftOut(relativePagePath.replace(/\\/g, "/").replace(/^pages\//, ""));

/**
 * What the build says once its pages are known: how many it left out, and
 * each entry that names one file or folder and matched nothing, since a
 * misspelled name publishes the page it was meant to hold back. A wildcard
 * that matches nothing is not reported: `drafts/**` may wait for a first draft.
 */
export const describeLeftOutPages = (): {
  count: number;
  unmatched: string[];
} => ({
  count: leftOutPages.size,
  unmatched: (BascikConfig.pages?.excludeFromBuild ?? []).filter(
    (entry) =>
      !WILDCARD.test(entry) &&
      // Only a page a template generates has no source file of its name.
      !matchedEntries.has(entry) &&
      !existsSync(resolve(BascikConfig.directory.pages, normalizeEntry(entry))),
  ),
});
