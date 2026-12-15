/**
 * @module source-hashes
 * The `sourceHashes` setting: which source files a dev page was compiled
 * from, each with the SHA-256 of the bytes the compiler read.
 *
 * A tool that writes a source file and then looks at the rebuilt page has to
 * know that the page it sees was compiled from its write, not from a compile
 * of the same page that began just before. The page's version only says the
 * page was compiled again. So each file is hashed from the very bytes that
 * went into the compile, never read or stat'ed a second time: a hash made
 * from a later look at the file could name content the page does not hold.
 *
 * Listed: the page's own file, and for every component expanded into the
 * page its `.html` file, companion stylesheet and companion scripts. Files
 * reached another way (an `@import`, a module a script imports, a file a
 * build script reads, `assets.inlineStyles`) are not listed, and a file that
 * is not listed gives a tool no answer rather than a wrong one.
 */
import { createHash } from "node:crypto";
import { relative, sep } from "node:path";
import { BascikConfig } from "./config.ts";

/** The live-reload script's attribute that carries a page's source hashes. */
export const SOURCE_HASHES_ATTR = "data-bascik-source-hashes";

/** Lowercase hex SHA-256 of each file, by its path from the project's folder with `/`. */
export type SourceHashes = Record<string, string>;

/**
 * An empty record to fill when the dev server is asked for source hashes,
 * otherwise undefined, and then nothing is hashed. A build and the
 * production server never record them, whatever the config says.
 */
export const newSourceHashes = (): SourceHashes | undefined =>
  BascikConfig.sourceHashes &&
  !BascikConfig.isBuild &&
  !BascikConfig.isProdServer
    ? {}
    : undefined;

/** Record `file` as read: `bytes` are the bytes the compile goes on to use. */
export const recordSourceHash = (
  hashes: SourceHashes | undefined,
  file: string,
  bytes: Uint8Array,
): void => {
  if (!hashes) return;
  hashes[relative(process.cwd(), file).split(sep).join("/")] = createHash(
    "sha256",
  )
    .update(bytes)
    .digest("hex");
};
