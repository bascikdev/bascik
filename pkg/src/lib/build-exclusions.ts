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
  const name = entry.replace(/\/(\*\*\/?)?$/, "");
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

/** The configured entries that name a path relative to `directory.pages`. */
const entriesNaming = (path: string): string[] =>
  (BascikConfig.pages?.excludeFromBuild ?? []).filter((entry) =>
    entryNamesPath(normalizeEntry(entry), path),
  );

const pagesRelativePath = (filePath: string): string =>
  relative(resolve(BascikConfig.directory.pages), resolve(filePath)).replace(
    /\\/g,
    "/",
  );

/**
 * Whether the option names a source file, asked in dev and `--check` too,
 * where nothing is left out but a warning can say what a build will do.
 */
export const isNamedInExcludeFromBuild = (filePath: string): boolean =>
  entriesNaming(pagesRelativePath(filePath)).length > 0;

const leftOutPages = new Set<string>();
const matchedEntries = new Set<string>();

/** Whether this build leaves out a path relative to `directory.pages`. Always false outside a build. */
const isLeftOut = (path: string): boolean => {
  if (!BascikConfig.isBuild) return false;
  const matched = entriesNaming(path);
  for (const entry of matched) matchedEntries.add(entry);
  if (matched.length > 0 && path.endsWith(".html")) leftOutPages.add(path);
  return matched.length > 0;
};

/** For a source file under `directory.pages`. */
export const isSourceLeftOutOfBuild = (filePath: string): boolean =>
  isLeftOut(pagesRelativePath(filePath));

/** For a page's output path (`pages/blog/hello.html`), so a page a template generates can be named too. */
export const isOutputLeftOutOfBuild = (relativePagePath: string): boolean =>
  isLeftOut(relativePagePath.replace(/\\/g, "/").replace(/^pages\//, ""));

/**
 * What the build says once its pages are known: how many it left out, and each
 * entry that matched nothing, since a misspelled entry publishes the pages it
 * was meant to hold back. A name (`about.html`, `drafts`) that matches nothing
 * is a mistake; a wildcard may be waiting for a first draft, so it is apart.
 */
export const describeLeftOutPages = (): {
  count: number;
  unmatchedNames: string[];
  unmatchedWildcards: string[];
} => {
  const unmatched = (BascikConfig.pages?.excludeFromBuild ?? []).filter(
    (entry) => !matchedEntries.has(entry),
  );
  return {
    count: leftOutPages.size,
    unmatchedNames: unmatched.filter((entry) => !WILDCARD.test(entry)),
    unmatchedWildcards: unmatched.filter((entry) => WILDCARD.test(entry)),
  };
};
