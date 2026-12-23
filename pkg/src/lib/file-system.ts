import {
  readdir,
  rm,
  mkdir,
  copyFile,
  readFile,
  writeFile,
  stat,
  realpath,
  lstat,
  symlink,
  unlink,
  rename,
} from "node:fs/promises";
import {
  join,
  dirname,
  resolve,
  relative,
  isAbsolute,
  basename,
} from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import type { Dirent } from "node:fs";
import { BascikConfig, shouldLog } from "./config.ts";
import {
  displayComponentRoot,
  findComponentRoot,
  getComponentRoots,
} from "./component-roots.ts";
import { minifyCss } from "./css-minifier.ts";
import { minifyJs } from "./js-minifier.ts";
import { isStaticAssetPath } from "./asset-filter.ts";
import { isSourceLeftOutOfBuild } from "./build-exclusions.ts";
import { isNoSuchFileError } from "./fs-errors.ts";
import { isStrictSourceRead } from "./unreadable-source.ts";
import {
  isOpenFileLimitError,
  OPEN_FILE_LIMIT_FIX,
  withOpenFileSlot,
} from "./open-file-limit.ts";

export {
  forgetUnreadableSourceFile,
  reportUnreadableSourceFile,
  setStrictSourceReads,
} from "./unreadable-source.ts";
import { rewriteCssBasePaths, rewriteManifestBasePaths } from "./base-path.ts";
import { manifestCollector } from "./manifest.ts";
import { trimSlashes, trimTrailingSlashes } from "./slashes.ts";
import { stdout as colorOut } from "./colors.ts";

export { isInlineStylesheet, isStaticAssetPath } from "./asset-filter.ts";

let warnedSymlinkFallback = false;

/** Remove a destination link before writing, so Node never follows it into a source file. */
const unlinkDestinationSymlink = async (destPath: string): Promise<void> => {
  try {
    if ((await lstat(destPath)).isSymbolicLink()) await unlink(destPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
};

/** Whether this raw asset is untouched by the active pipeline and can be linked in development. */
const isLinkableAsset = (src: string): boolean => {
  const isCss = src.endsWith(".css");
  const isJavaScript = src.endsWith(".js");
  const isWebManifest =
    src.endsWith(".webmanifest") ||
    basename(src).toLowerCase() === "manifest.json";
  if (
    isCss &&
    ((BascikConfig.minify?.css ?? false) || BascikConfig.base !== "/")
  )
    return false;
  if (isJavaScript && (BascikConfig.minify?.js ?? false)) return false;
  return !(isWebManifest && BascikConfig.base !== "/");
};

/**
 * Strip a `<configuredDir>/` marker from a normalized path. Uses the LAST
 * occurrence so a path like `/Users/x/my-pages/pages/a.png` keeps only the
 * tail after the real directory.
 */
const stripDirMarker = (
  normalizedPath: string,
  configuredDir: string,
): string => {
  const marker = `${configuredDir}/`;
  const markerIndex = normalizedPath.lastIndexOf(marker);
  const suffix =
    markerIndex >= 0
      ? normalizedPath.slice(markerIndex + marker.length)
      : normalizedPath;
  return suffix.replace(/^\.?\//, "").replace(/^\//, "");
};

/**
 * A path relative to the project root, with forward slashes
 * (`src/pages/about.html`). Used where a message names a line and column, so
 * the location is the same text a stack frame shows and opens with Cmd+Click.
 */
export const getProjectPath = (path: string): string =>
  relative(process.cwd(), resolve(process.cwd(), path)).replace(/\\/g, "/");

/**
 * Resolve an absolute path to a `parentDir/...` relative path, normalizing
 * separators. For components, the owning root comes from `findComponentRoot`;
 * a root outside the project is displayed cwd-relative
 * (`../shared/components/x.html`), never as an absolute path.
 */
export const getRelativePath = (
  path: string,
  parentDir: "pages" | "components",
): string => {
  const normalizedPath = path.replace(/\\/g, "/");

  if (normalizedPath === parentDir) return parentDir;

  if (normalizedPath.startsWith(`${parentDir}/`)) {
    const relative = normalizedPath
      .slice(parentDir.length + 1)
      .replace(/^\.?\//, "")
      .replace(/^\//, "");
    return relative
      ? `${parentDir}/${relative}`.replace(/\/+/g, "/")
      : parentDir;
  }

  if (parentDir === "pages") {
    const configuredDir = BascikConfig.directory.pages.replace(/\\/g, "/");
    if (normalizedPath === configuredDir) return parentDir;
    const relative = stripDirMarker(normalizedPath, configuredDir);
    return relative
      ? `${parentDir}/${relative}`.replace(/\/+/g, "/")
      : parentDir;
  }

  const owningRoot = findComponentRoot(normalizedPath);
  if (owningRoot !== undefined) {
    const prefix = displayComponentRoot(owningRoot);
    const relative = normalizedPath
      .slice(owningRoot.length)
      .replace(/^\/+/, "");
    return relative ? `${prefix}/${relative}`.replace(/\/+/g, "/") : prefix;
  }

  // No configured root contains the path (relative roots in tests, or a
  // path handed over in a different spelling): fall back to marker matching
  // against each configured root in turn.
  for (const root of getComponentRoots()) {
    if (normalizedPath === root) return parentDir;
    if (normalizedPath.lastIndexOf(`${root}/`) >= 0) {
      const relative = stripDirMarker(normalizedPath, root);
      return relative
        ? `${parentDir}/${relative}`.replace(/\/+/g, "/")
        : parentDir;
    }
  }
  const relative = normalizedPath.replace(/^\.?\//, "").replace(/^\//, "");
  return relative ? `${parentDir}/${relative}`.replace(/\/+/g, "/") : parentDir;
};

const displayRelativePath = (path: string): string => {
  const normalized = path.replace(/\\/g, "/");
  const pagesDir = BascikConfig.directory.pages.replace(/\\/g, "/");

  if (normalized.includes(`/${pagesDir}/`)) {
    return `pages/${normalized.split(`/${pagesDir}/`)[1]}`;
  }
  if (normalized.startsWith(`${pagesDir}/`)) {
    return normalized;
  }
  const owningRoot = findComponentRoot(normalized);
  if (owningRoot !== undefined) {
    const rel = normalized.slice(owningRoot.length).replace(/^\/+/, "");
    return `${displayComponentRoot(owningRoot)}/${rel}`;
  }
  for (const componentsDir of getComponentRoots()) {
    if (normalized.includes(`/${componentsDir}/`)) {
      return `components/${normalized.split(`/${componentsDir}/`)[1]}`;
    }
    if (normalized.startsWith(`${componentsDir}/`)) {
      return normalized;
    }
  }
  // Compared as text, never compiled into a RegExp: a folder name such as
  // `site (copy)` or `build+site` is not a pattern, and a Windows
  // `build\site` is the same folder as `build/site`.
  const outDirRel = (
    relative(process.cwd(), BascikConfig.directory.out) || "dist"
  ).replace(/\\/g, "/");
  const display = normalized.replace(/^\.\//, "").replace(/^\//, "");
  return display.startsWith(`${outDirRel}/`)
    ? display.slice(outDirRel.length + 1)
    : display;
};

/** Stream-hash a file using SHA-256. Only used for change detection. */
async function calculateFileHash(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);

    stream.on("data", (chunk) => {
      hash.update(chunk);
    });

    stream.on("end", () => {
      resolve(hash.digest("hex"));
    });

    stream.on("error", (err) => {
      reject(err);
    });
  });
}

/**
 * Copies a file from src to destRoot, replicating its relative path from 'pages/'.
 * Only copies if the contents differ.
 */
export async function copyReplicatePath(
  src: string,
  destRoot: string,
): Promise<void> {
  const relativePath = getRelativePath(src, "pages");
  const relativePathWithoutPagesDir = relativePath.replace(/^pages[\\/]/, "");
  const destPath = resolve(destRoot, relativePathWithoutPagesDir);
  const destDir = dirname(destPath);

  // Make dir path for file
  await mkdir(destDir, { recursive: true });

  // Helper: compare generated/transformed text hash with destination file hash and write if changed
  const writeIfChanged = async (
    content: string,
    isMinified = false,
  ): Promise<void> => {
    const destHash = createHash("sha256")
      .update(await readFile(destPath).catch(() => ""))
      .digest("hex");
    const contentHash = createHash("sha256").update(content).digest("hex");
    const destinationIsSymlink = await lstat(destPath)
      .then((entry) => entry.isSymbolicLink())
      .catch(() => false);
    if (contentHash !== destHash || destinationIsSymlink) {
      await unlinkDestinationSymlink(destPath);
      await writeFile(destPath, content);
      if (canLogDevEvent(BascikConfig.logging?.copies, "info")) {
        console.log(
          colorOut.dim(isMinified ? "copied (minified):" : "copied:"),
          displayRelativePath(src),
        );
      }
    }
    // Record the DESTINATION after a successful write (or a hash-equal no-op),
    // never a source path the manifest collector would reject (prompt 100).
    // A failed write throws above and is not recorded as emitted.
    await manifestCollector.recordFileFromDisk(destPath);
  };

  // Only copy if file hashes differ
  try {
    const isMinifyCss = BascikConfig.minify?.css ?? false;
    const minifyJsCfg = BascikConfig.minify?.js ?? false;
    const isCss = src.endsWith(".css");
    const isWebManifest =
      src.endsWith(".webmanifest") ||
      basename(src).toLowerCase() === "manifest.json";

    if (isMinifyCss && isCss) {
      const minifyFn = isMinifyCss === true ? minifyCss : isMinifyCss;
      const css = rewriteCssBasePaths(
        (await readFile(src)).toString(),
        BascikConfig.base,
      );
      let minified: string;
      try {
        minified = await minifyFn(css);
      } catch (minErr) {
        const behavior = BascikConfig.onMinifyError ?? "error";
        if (behavior === "error") {
          console.error(`[bascik] CSS minification failed for ${src}:`, minErr);
          throw minErr;
        }
        console.warn(
          `[bascik] CSS minification failed for ${src}, falling back to unminified copy:`,
          minErr,
        );
        minified = css;
      }
      await writeIfChanged(minified, true);
      return;
    } else if (BascikConfig.base !== "/" && (isCss || isWebManifest)) {
      const source = (await readFile(src)).toString();
      const transformed = isCss
        ? rewriteCssBasePaths(source, BascikConfig.base)
        : rewriteManifestBasePaths(source, BascikConfig.base);
      await writeIfChanged(transformed, false);
      return;
    } else if (minifyJsCfg && src.endsWith(".js")) {
      const minifyFn = minifyJsCfg === true ? minifyJs : minifyJsCfg;
      let minified: string;
      try {
        minified = await minifyFn((await readFile(src)).toString());
      } catch (minErr) {
        const behavior = BascikConfig.onMinifyError ?? "error";
        if (behavior === "error") {
          console.error(`[bascik] JS minification failed for ${src}:`, minErr);
          throw minErr;
        }
        console.warn(
          `[bascik] JS minification failed for ${src}, falling back to unminified copy:`,
          minErr,
        );
        minified = (await readFile(src)).toString();
      }
      await writeIfChanged(minified, true);
      return;
    }

    const [srcHash, destHash] = await Promise.all([
      calculateFileHash(src),
      // The dest file might not exist, so return null
      calculateFileHash(destPath).catch(() => null),
    ]);
    const useSymlink =
      !BascikConfig.isBuild &&
      BascikConfig.assets?.symlink &&
      isLinkableAsset(src);
    const destinationIsSymlink = await lstat(destPath)
      .then((entry) => entry.isSymbolicLink())
      .catch(() => false);
    if (srcHash !== destHash || destinationIsSymlink !== Boolean(useSymlink)) {
      if (useSymlink) {
        // Create the replacement beside its destination, then atomically put
        // it in place. Removing the old link first leaves a request-visible
        // 404 window, and concurrent watcher events can otherwise mistake an
        // EEXIST race for an unavailable symlink capability.
        const temporaryLinkPath = join(
          destDir,
          `.${basename(destPath)}.bascik-link-${randomUUID()}`,
        );
        try {
          await symlink(relative(destDir, src), temporaryLinkPath, "file");
          await rename(temporaryLinkPath, destPath);
          if (canLogDevEvent(BascikConfig.logging?.copies, "info")) {
            console.log(colorOut.dim("linked:"), displayRelativePath(src));
          }
        } catch (error) {
          await rm(temporaryLinkPath, { force: true }).catch(() => {});
          // Windows can reject symlink creation when Developer Mode or the
          // required privilege is unavailable. Copying keeps dev usable.
          if (!warnedSymlinkFallback) {
            warnedSymlinkFallback = true;
            console.warn(
              "[bascik] could not create static-asset symlinks; copying assets instead. " +
                "On Windows, enable Developer Mode or grant symlink permission to use assets.symlink.",
            );
          }
          // Never follow an old destination link when falling back: doing so
          // can overwrite the source file it targets.
          await unlinkDestinationSymlink(destPath);
          await copyFile(src, destPath);
          if (canLogDevEvent(BascikConfig.logging?.copies, "info")) {
            console.log(colorOut.dim("copied:"), displayRelativePath(src));
          }
        }
      } else {
        await unlinkDestinationSymlink(destPath);
        await copyFile(src, destPath);
        if (canLogDevEvent(BascikConfig.logging?.copies, "info")) {
          console.log(colorOut.dim("copied:"), displayRelativePath(src));
        }
      }
    }
    // Record at the DESTINATION after a successful copy (or a hash-equal
    // no-op). Recording the source path was the prompt 100 raw-asset defect:
    // the collector rejects paths outside dist/, so the asset silently
    // vanished from the manifest.
    await manifestCollector.recordFileFromDisk(destPath);
  } catch (err) {
    // A source deleted since its folder was listed is the caller's to
    // judge (the dev server skips it); anything else is printed here.
    if (!(isNoSuchFileError(err) && !existsSync(src)))
      console.error("Failed to copy file:", src, err);
    throw err;
  }
}

/**
 * Every page under directory.pages. A pages folder that cannot be read is the
 * most likely first-run mistake (an empty folder, a project subfolder, a
 * project with no pages yet), so it is reported as a [bascik] error naming
 * the configured path, the folder it was resolved from, and the fix, in
 * build and dev alike, instead of Node's bare `ENOENT ... scandir` (audit 159
 * findings 38, 49, 139).
 */
export const pagesDirectoryError = (error: unknown): Error => {
  // A sub-folder's error already names that folder.
  if (error instanceof UnreadableFolderError) return error;
  const pages =
    relative(process.cwd(), resolve(BascikConfig.directory.pages)) || ".";
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT" || code === "ENOTDIR")
    return new Error(
      `[bascik] error: pages directory "${pages}" (directory.pages) ` +
        `${code === "ENOENT" ? "does not exist" : "is not a directory"} ` +
        `in ${process.cwd()}. Run bascik from the project root (the ` +
        `folder with package.json and src/pages), or set directory.pages ` +
        `in bascik.config.ts. To start a new project, run ` +
        `\`npm create bascik\` (or \`npx bascik init\` in an existing folder).`,
      { cause: error },
    );
  return new Error(
    `[bascik] error: could not read pages directory "${pages}" ` +
      `(directory.pages): ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
};

/**
 * Every file under directory.pages matching `filter`, with a readable error.
 * A build does not see the files `pages.excludeFromBuild` names. Every file is
 * asked about before `filter`, so listing the pages alone tells whether an
 * entry that names an image matched.
 */
export const readPagesDirectory = async (filter?: RegExp) => {
  try {
    const files = await deepReadDirFlat(BascikConfig.directory.pages);
    return files.filter(
      (filePath) =>
        !isSourceLeftOutOfBuild(filePath) && (!filter || filter.test(filePath)),
    );
  } catch (error) {
    throw pagesDirectoryError(error);
  }
};

export const listPages = async () => readPagesDirectory(/\.html$/);

type NestedPaths = (string | NestedPaths)[];

const flattenPaths = (items: NestedPaths): string[] => {
  const result: string[] = [];
  for (const item of items) {
    if (Array.isArray(item)) {
      result.push(...flattenPaths(item));
    } else {
      result.push(item);
    }
  }
  return result;
};

/** realpath that never throws; falls back to the input when the fs cannot answer. */
const safeRealpath = async (path: string): Promise<string> => {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
};

/**
 * A folder under a scanned root (a pages or components folder) that exists
 * but cannot be read, most often `chmod 000` or a folder owned by another
 * user. The message names the folder relative to the project.
 */
export class UnreadableFolderError extends Error {
  readonly folder: string;
  constructor(folder: string, cause: unknown) {
    const display =
      relative(process.cwd(), resolve(folder)).replace(/\\/g, "/") || ".";
    super(
      `[bascik] error: could not read folder "${display}": ` +
        `${cause instanceof Error ? cause.message : String(cause)}. ` +
        `Its files would be left out. ` +
        (isOpenFileLimitError(cause)
          ? OPEN_FILE_LIMIT_FIX
          : `Make the folder readable, or move it out of the project.`),
      { cause },
    );
    this.name = "UnreadableFolderError";
    this.folder = display;
  }
}

const warnedUnreadableFolders = new Set<string>();

const unreadableSubfolder = (dirPath: string, error: unknown): NestedPaths => {
  const code = (error as NodeJS.ErrnoException)?.code;
  // Removed (or replaced by a file) since its parent was listed: nothing to read.
  if (code === "ENOENT" || code === "ENOTDIR") return [];
  const unreadable = new UnreadableFolderError(dirPath, error);
  if (isStrictSourceRead()) throw unreadable;
  warnUnreadable(unreadable);
  return [];
};

// The dev server scans the same folders on every rebuild, and its file
// watchers report the same folder too: warn once per folder until it is
// readable again.
const warnUnreadable = (unreadable: UnreadableFolderError): void => {
  if (warnedUnreadableFolders.has(unreadable.folder)) return;
  warnedUnreadableFolders.add(unreadable.folder);
  console.warn(
    unreadable.message
      .replace("[bascik] error:", "[bascik] warning:")
      .replace("Its files would be left out.", "Skipping the files in it."),
  );
};

/**
 * The dev server's warning for a folder it cannot read, printed once per
 * folder whether a scan or a file watcher found it (Linux refuses to watch
 * an unreadable folder; macOS only refuses to list it).
 */
export const warnUnreadableFolder = (dirPath: string, error: unknown): void =>
  warnUnreadable(new UnreadableFolderError(dirPath, error));

/**
 * Recursive directory read that follows symlinks.
 *
 * Symlink policy (prompt 80): a symlinked directory is recursed and a
 * symlinked file is included, both under their LINK path so results stay
 * under the configured root. A per-traversal set of visited realpaths makes
 * cycles (`root/loop -> root`) terminate with one warning naming the link. A
 * dangling link (target missing) is skipped with one warning. Real entries at
 * each level are processed before symlinks so that when a link aliases a
 * sibling directory the real directory always wins.
 *
 * Originally adapted from https://stackoverflow.com/a/71166133/1469690
 */
const deepReadDir = async (
  dirPath: string,
  isRoot = true,
  visited: Set<string> = new Set(),
): Promise<NestedPaths> => {
  try {
    if (isRoot) visited.add(await safeRealpath(dirPath));
    // withFileTypes is what makes it return dirent
    const dirents = await withOpenFileSlot(() =>
      readdir(dirPath, { withFileTypes: true }),
    );
    if (warnedUnreadableFolders.size > 0)
      warnedUnreadableFolders.delete(
        relative(process.cwd(), resolve(dirPath)).replace(/\\/g, "/") || ".",
      );
    // Sort directory entries byte-wise at each level for deterministic traversal
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const isLink = (dirent: Dirent): boolean =>
      typeof dirent.isSymbolicLink === "function" && dirent.isSymbolicLink();
    const realEntries = dirents.filter((dirent) => !isLink(dirent));
    const linkEntries = dirents.filter(isLink);

    const realResults = await Promise.all(
      realEntries.map(async (dirent: Dirent) => {
        const path = join(dirPath, dirent.name);
        if (!dirent.isDirectory()) return path;
        visited.add(await safeRealpath(path));
        return deepReadDir(path, false, visited);
      }),
    );

    const linkResults: NestedPaths = [];
    for (const dirent of linkEntries) {
      const path = join(dirPath, dirent.name);
      let target: Awaited<ReturnType<typeof stat>>;
      try {
        target = await stat(path);
      } catch {
        console.warn(
          "[bascik] warning: skipping dangling symlink %s (target does not exist)",
          path,
        );
        continue;
      }
      if (!target.isDirectory()) {
        linkResults.push(path);
        continue;
      }
      const real = await safeRealpath(path);
      if (visited.has(real)) {
        console.warn(
          "[bascik] warning: symlink cycle: %s points at %s, which is already being scanned; skipping",
          path,
          real,
        );
        continue;
      }
      visited.add(real);
      linkResults.push(await deepReadDir(path, false, visited));
    }

    return [...realResults, ...linkResults];
  } catch (error) {
    if (isRoot || error instanceof UnreadableFolderError) throw error;
    return unreadableSubfolder(dirPath, error);
  }
};

/**
 *
 * @param {String} dirPath
 * @param {RegExp} filter
 * @returns
 */
export const deepReadDirFlat = async (
  dirPath: string,
  filter?: RegExp,
): Promise<string[]> => {
  const files = flattenPaths(await deepReadDir(dirPath));
  if (!filter) return files;
  return files.filter((filePath) => `${filePath}`.match(filter));
};

const copiedPageAssets = new Set<string>();

/**
 * The static assets under directory.pages the last copies wrote to the
 * output directory, so the dev server can clear them when the whole pages
 * folder is removed and no per-file event arrives.
 */
export const copiedPageAssetPaths = (): string[] => [...copiedPageAssets];

export const forgetCopiedPageAsset = (filePath: string): void => {
  copiedPageAssets.delete(filePath);
};

export const copyStaticAssets = async (): Promise<void> => {
  const pagesRoot = BascikConfig.directory.pages;
  const allPageFiles = await readPagesDirectory();
  const pageAssetFiles = allPageFiles.filter((filePath) =>
    isStaticAssetPath(filePath, pagesRoot, true),
  );
  for (const filePath of pageAssetFiles) copiedPageAssets.add(filePath);

  await Promise.all(
    pageAssetFiles.map((filePath) =>
      withOpenFileSlot(() =>
        copyReplicatePath(filePath, BascikConfig.directory.out),
      ).catch((error: unknown) => {
        // Deleted while the dev server was copying it (a folder being
        // removed): its own unlink event clears it. A build has no such race.
        if (
          BascikConfig.isBuild ||
          !isNoSuchFileError(error) ||
          existsSync(filePath)
        )
          throw error;
        copiedPageAssets.delete(filePath);
      }),
    ),
  );
};

export const getDirectoryPath = (pagePath: string): string => {
  const normalized = pagePath.replace(/\\/g, "/");
  return normalized.split("/").slice(1, -1).join("/");
};

export const getDistPagePath = (pagePath: string): string => {
  const outDirRel =
    (BascikConfig.directory.out
      ? relative(process.cwd(), BascikConfig.directory.out)
      : "") || "dist";
  const normalized = pagePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const relativePagePath = normalized.replace(/^pages\//, "");
  return `${outDirRel}/${relativePagePath}`;
};

/**
 * Resolve a source path (absolute or `pages/…`-relative) to its `dist/…`
 * counterpart.  Centralized so every caller — page removal, asset unlink,
 * asset unlinkDir — resolves the same way regardless of whether the watcher
 * handed us an absolute or relative path.
 */
export const toDistPath = (srcPath: string): string => {
  const outDirRel =
    (BascikConfig.directory.out
      ? relative(process.cwd(), BascikConfig.directory.out)
      : "") || "dist";
  const outputRoot = resolve(BascikConfig.directory.out);
  const normalizedOutputRoot = trimTrailingSlashes(
    outputRoot.replace(/\\/g, "/"),
  );
  const normalizedSrc = srcPath.replace(/\\/g, "/").replace(/\/+/g, "/");
  let targetPath = "";
  if (normalizedSrc.startsWith(`${outDirRel}/`)) {
    targetPath = normalizedSrc;
  } else if (normalizedSrc.startsWith(`${normalizedOutputRoot}/`)) {
    targetPath = `${outDirRel}/${normalizedSrc.slice(normalizedOutputRoot.length + 1)}`;
  } else {
    const sourceSegments = normalizedSrc.split("/");
    const configuredPagesDir = trimTrailingSlashes(
      BascikConfig.directory.pages.replace(/\\/g, "/"),
    );
    const hasConfiguredRoot = (configuredDir: string): boolean => {
      const root = trimSlashes(configuredDir);
      return (
        normalizedSrc.replace(/^\/+/, "").startsWith(`${root}/`) ||
        normalizedSrc.includes(`/${root}/`)
      );
    };
    const owningComponentRoot = findComponentRoot(normalizedSrc);
    const isComponentSource =
      normalizedSrc.startsWith("components/") ||
      owningComponentRoot !== undefined ||
      getComponentRoots().some((root) => hasConfiguredRoot(root));
    const hasSourceRoot =
      normalizedSrc.startsWith("pages/") ||
      hasConfiguredRoot(configuredPagesDir) ||
      isComponentSource;
    const isAbsoluteSource =
      normalizedSrc.startsWith("/") || /^[A-Za-z]:\//.test(normalizedSrc);
    if (
      sourceSegments.includes("..") ||
      !normalizedSrc.includes("/") ||
      (isAbsoluteSource && !hasSourceRoot)
    ) {
      throw new OutputPathError(srcPath);
    }
    if (owningComponentRoot !== undefined) {
      const rel = normalizedSrc
        .slice(owningComponentRoot.length)
        .replace(/^\/+/, "");
      targetPath = `${outDirRel}/${rel}`;
    } else if (
      isComponentSource &&
      !normalizedSrc.startsWith("pages/") &&
      !hasConfiguredRoot(configuredPagesDir)
    ) {
      const rel = getRelativePath(srcPath, "components");
      targetPath = rel.replace(/^components[\/]/, `${outDirRel}/`);
    } else {
      const rel = getRelativePath(srcPath, "pages");
      targetPath = rel.replace(/^pages[\/]/, `${outDirRel}/`);
    }
  }

  const resolvedTarget = resolve(targetPath);
  const relativeTarget = relative(outputRoot, resolvedTarget);
  if (
    !relativeTarget ||
    relativeTarget.startsWith("..") ||
    isAbsolute(relativeTarget)
  ) {
    throw new OutputPathError(srcPath);
  }
  return targetPath;
};

class OutputPathError extends Error {
  constructor(srcPath: string) {
    super(`Refusing path outside the configured output directory: ${srcPath}`);
  }
}

const canLogDevEvent = (
  flag: boolean | undefined,
  level: "info" | "debug" = "info",
) => {
  const configLevel = BascikConfig.logging?.level ?? "info";
  return (flag ?? true) && shouldLog(configLevel, level);
};

export const deleteDistFile = async (pagePath: string): Promise<void> => {
  try {
    const distPagePath = toDistPath(pagePath);
    await rm(distPagePath);
    if (canLogDevEvent(BascikConfig.logging?.deletes, "info")) {
      console.log(`deleted file: ${displayRelativePath(pagePath)}`);
    }
  } catch (error) {
    if (error instanceof OutputPathError) throw error;
    // File doesn't exist, that's ok.
    // Don't check prior, per node.js doc's say not to because race conditions
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    console.error("Error Deleting Dist File", error);
  }
};

export const deleteDistDir = async (dirPath: string): Promise<void> => {
  try {
    const distDirPath = toDistPath(dirPath);
    // recursive means delete directory
    // force means delete the file inside
    await rm(distDirPath, { recursive: true, force: true });
    if (canLogDevEvent(BascikConfig.logging?.deletes, "info")) {
      console.log(`deleted dir: ${displayRelativePath(dirPath)}`);
    }
  } catch (error) {
    if (error instanceof OutputPathError) throw error;
    // File doesn't exist, that's ok.
    // Don't check prior, per node.js doc's say not to because race conditions
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    console.error("Error Deleting Dist Directory", error);
  }
};
