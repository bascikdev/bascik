/**
 * A Bascik project on disk, as the studio reads and writes it: its pages
 * (`src/pages/**.html`) and its components (every root its config names in
 * `directory.components`, `src/components` when it names none). Every name
 * that reaches the disk is checked here first, so nothing above this module
 * can read or write outside the pages folder, the component roots, and the
 * project's own text files (`projectFile`).
 *
 * No tool of an agent replaces a text it has not read (`changeInTurn`): a
 * whole file is written over the version that was read, a piece of one is
 * replaced in the file as it is now, and a new file is only made where there
 * is none.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  copyFile,
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { saved, textBefore } from "./saves.ts";
import { textHash } from "./source.ts";
import { routeOf, sortPages, TEMPLATE_NAME, isTemplate } from "./page-order.ts";

/** The studio's own scripts in each page a frame shows, in the order they are
 * loaded (app/src/pages): typing in a text, and what uses it. */
export const IN_FRAME = ["/typing-in-frame.js", "/in-frame.js"];

export { routeOf };

export interface Project {
  /** The project's folder, absolute and with links resolved. */
  root: string;
  pagesDir: string;
  /**
   * The component roots the project's config names, in its order: absolute,
   * with links resolved when the folder is there. A root may be outside the
   * project (a folder shared by several sites). A new component goes in the
   * first.
   */
  componentRoots: string[];
}

/** The largest page or component the studio writes: 1 MiB of text. */
export const MAX_SOURCE_BYTES = 1024 * 1024;

/**
 * A page's name is its path under `src/pages` with `/` between folders:
 * lowercase letters, digits, `-` and `_`, ending in `.html`. That admits no
 * `..`, no leading `/`, no backslash and no dynamic route (`[slug].html`),
 * which is one template for many pages and not one frame.
 */
const PAGE_NAME = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*\.html$/;

/** A component's name is its tag: lowercase words joined by hyphens. */
const COMPONENT_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** The names Bascik looks for a project's config under, in its order. */
const CONFIG_FILES = [
  "bascik.config.js",
  "bascik.config.mjs",
  "bascik.config.ts",
];

/** The project's own config file, when it has one. */
export const configFile = (root: string): string | undefined =>
  CONFIG_FILES.map((name) => join(root, name)).find((file) => existsSync(file));

/**
 * `componentRoots` are as the config writes them, relative to the project's
 * folder or absolute: `["src/components", "../components"]`.
 */
export function openProject(
  root: string,
  componentRoots: readonly string[] = ["src/components"],
): Project {
  const absolute = resolve(root);
  if (!existsSync(join(absolute, "src", "pages"))) {
    throw new Error(
      `${absolute} is not a Bascik project: it has no src/pages folder.`,
    );
  }
  if (componentRoots.length === 0) {
    throw new Error("A project has at least one component root.");
  }
  const real = realpathSync(absolute);
  return {
    root: real,
    pagesDir: join(real, "src", "pages"),
    componentRoots: componentRoots.map((entry) => {
      const path = resolve(real, entry);
      // A root that is not there yet holds no link.
      return existsSync(path) ? realpathSync(path) : path;
    }),
  };
}

/**
 * The component roots the project's config names, read the way Bascik's dev
 * server reads them: the `dev` export's `directory.components` when it has
 * one, then the default export's, then `src/components`. A string is one
 * root. The config is imported, as the dev server imports it.
 */
export async function configuredComponentRoots(
  root: string,
): Promise<string[]> {
  const file = configFile(resolve(root));
  if (!file) return ["src/components"];
  let config: {
    default?: { directory?: { components?: unknown } };
    dev?: { directory?: { components?: unknown } };
  };
  try {
    config = await import(pathToFileURL(file).href);
  } catch (error) {
    throw new Error(`${file} could not be read: ${(error as Error).message}`);
  }
  const named =
    config.dev?.directory?.components ??
    config.default?.directory?.components ??
    "src/components";
  const roots = typeof named === "string" ? [named] : named;
  if (
    !Array.isArray(roots) ||
    roots.length === 0 ||
    !roots.every((each) => typeof each === "string" && each !== "")
  ) {
    throw new Error(
      `directory.components in ${file} is not a folder or a list of folders.`,
    );
  }
  return roots;
}

/**
 * Whether the project's config leaves attribute inheritance on
 * (`scoping.inheritAttributes`, the `dev` export first, as the dev server
 * reads it). A variant is picked by an attribute the tag forwards to the
 * component's root, so with it off a variant cannot reach the root.
 */
export async function inheritsAttributes(root: string): Promise<boolean> {
  const file = configFile(resolve(root));
  if (!file) return true;
  type Scoping = { scoping?: { inheritAttributes?: unknown } };
  let config: { default?: Scoping; dev?: Scoping };
  try {
    config = await import(pathToFileURL(file).href);
  } catch (error) {
    throw new Error(`${file} could not be read: ${(error as Error).message}`);
  }
  return (
    (config.dev?.scoping?.inheritAttributes ??
      config.default?.scoping?.inheritAttributes) !== false
  );
}

/** The pages folder or the component root a real path is in, if any. */
export function editableRoot(
  project: Project,
  real: string,
): { kind: "page" | "component"; root: string } | null {
  if (isInside(project.pagesDir, real)) {
    return { kind: "page", root: project.pagesDir };
  }
  const root = project.componentRoots.find((each) => isInside(each, real));
  return root ? { kind: "component", root } : null;
}

/** True when `path` is in `dir`, both real paths. */
const isInside = (dir: string, path: string): boolean =>
  path.startsWith(dir + sep);

/**
 * Refuse a path that a link takes outside `dir`. The name rules already
 * refuse `..`; this covers a folder inside the project that is a link to
 * somewhere else. Only the part of the path that exists can be a link.
 */
function insideOrThrow(dir: string, path: string): string {
  // A folder that is not there yet holds no link.
  if (!existsSync(dir)) return path;
  let existing = path;
  while (!existsSync(existing)) existing = dirname(existing);
  const real = realpathSync(existing);
  const base = realpathSync(dir);
  if (real !== base && !real.startsWith(base + sep)) {
    throw new Error(`${path} is outside ${dir}.`);
  }
  return path;
}

export function pageFile(project: Project, page: string): string {
  if (!PAGE_NAME.test(page)) {
    throw new Error(
      `"${page}" is not a page name. Use lowercase letters, digits, - and _, with / between folders, ending in .html (for example blog/first-post.html).`,
    );
  }
  return insideOrThrow(project.pagesDir, join(project.pagesDir, page));
}

/** Every `.html` file under `dir`, as paths relative to it, sorted. */
async function htmlFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".html"))
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(dir.length + 1)
        .split(sep)
        .join("/"),
    )
    .sort();
}

/**
 * The project's pages, Home first, error pages last (page-order.ts, R1). A
 * file whose name is not a page name is left out, and so is a dynamic
 * route template (listTemplates).
 */
export async function listPages(project: Project): Promise<string[]> {
  const files = await htmlFiles(project.pagesDir);
  return sortPages(files.filter((file) => PAGE_NAME.test(file)));
}

/**
 * The project's dynamic route templates (`blog/[slug]/index.html`): one
 * file that Bascik makes many pages from. In R1 order.
 */
export async function listTemplates(project: Project): Promise<string[]> {
  const files = await htmlFiles(project.pagesDir);
  return sortPages(
    files.filter((file) => isTemplate(file) && TEMPLATE_NAME.test(file)),
  );
}

/** Pages and templates together, in R1 order: what the navigator lists. */
export async function listSitePages(project: Project): Promise<string[]> {
  const files = await htmlFiles(project.pagesDir);
  return sortPages(
    files.filter(
      (file) =>
        PAGE_NAME.test(file) || (isTemplate(file) && TEMPLATE_NAME.test(file)),
    ),
  );
}

/**
 * The file of a page or a template, for reading and framing: names as
 * TEMPLATE_NAME admits them, inside the pages folder. Writes keep pageFile.
 */
export function sitePageFile(project: Project, page: string): string {
  if (!PAGE_NAME.test(page) && !TEMPLATE_NAME.test(page)) {
    throw new Error(
      `"${page}" is not a page of this site. Give its path under src/pages, such as about.html or blog/[slug]/index.html.`,
    );
  }
  return insideOrThrow(project.pagesDir, join(project.pagesDir, page));
}

function checkSource(source: string): void {
  if (Buffer.byteLength(source) > MAX_SOURCE_BYTES) {
    throw new Error("The source is larger than 1 MiB.");
  }
}

/**
 * What hears of each project file just before the studio writes it, for the
 * tool call in progress (after-change.ts reads the page's build before the
 * change, to know when the dev server has built the change).
 */
const writeWatch = new AsyncLocalStorage<(path: string) => Promise<void>>();

/** Run `run`; `before` is called with each file just before it is written. */
export const watchingWrites = <T>(
  before: (path: string) => Promise<void>,
  run: () => Promise<T>,
): Promise<T> => writeWatch.run(before, run);

let temporaries = 0;
/** A name beside `path` that no other write in flight is using. */
export const temporaryName = (path: string): string =>
  `${path}.${process.pid}.${temporaries++}.tmp`;

/** True when the error says the file is not there. */
export const isMissing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

/** Why the disk refused, in plain words. */
const REFUSALS: Record<string, string> = {
  EACCES: "no permission",
  EPERM: "no permission",
  EROFS: "the disk is read-only",
  ENOSPC: "the disk is full",
  EDQUOT: "the disk is full",
  EBUSY: "another program is using it",
};

/** A failed read, write or delete's reason, for a person's message. */
export function reasonOf(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === undefined) return message;
  return REFUSALS[code] ?? `the disk refused it, error ${code}`;
}

/** What a refusal ends with when doing the same again may work. */
const TRY_AGAIN = " Try again.";

/**
 * Why a later step of a command failed, to put beside what its first step
 * made: without "Try again", since the whole command again would make that
 * twice.
 */
export const whyNot = (error: unknown): string =>
  (error as Error).message.replace(TRY_AGAIN, "");

/** A claim this old was left by a studio that was killed: a job holds one for
    milliseconds. */
const CLAIM_LEFT_MS = 10_000;
const isLeft = (claimed: string): boolean => {
  const stats = statSync(claimed, { throwIfNoEntry: false });
  return stats !== undefined && Date.now() - stats.mtimeMs >= CLAIM_LEFT_MS;
};

const isTaken = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException).code === "EEXIST";

/**
 * Make the claim `file`, or throw when another process has it. One that was
 * left is removed first. Only the process that has claimed the claim itself
 * may do that, and it looks at its age again then: the one it saw may have
 * been removed, and the file claimed anew, in between.
 */
function take(file: string): void {
  const make = () => closeSync(openSync(file, "wx"));
  try {
    make();
  } catch (error) {
    if (!isTaken(error)) throw error;
    if (isLeft(file)) {
      const removing = `${file}.tmp`;
      take(removing);
      try {
        if (isLeft(file)) rmSync(file, { force: true });
      } finally {
        rmSync(removing, { force: true });
      }
    }
    make();
  }
}

/**
 * Claim the file at `path` against the studio's other processes (the canvas,
 * and an agent's MCP server): a file beside it that only one of them can
 * make. Answers how to give it up. Claimed by another, the file is being
 * saved there at this moment, and the caller is told so rather than made to
 * wait. The refusal speaks of this file only: a command that writes several
 * says itself what became of the others. A folder that takes no such file (it
 * is not there, or cannot be written) has nothing to claim: the job itself
 * says what is wrong.
 */
function claim(path: string): () => void {
  const file = `${path}.saving.tmp`;
  try {
    take(file);
  } catch (error) {
    if (!isTaken(error)) return () => undefined;
    throw new Error(
      `${basename(path)} is being saved by someone else at this moment, so it was left as it is.${TRY_AGAIN}`,
    );
  }
  return () => rmSync(file, { force: true });
}

const turns = new Map<string, Promise<unknown>>();
/**
 * Run `job` after the ones already changing the file at `path`, and with the
 * file claimed, so a save and a delete of the same file never overlap, in
 * this process or another of the studio's. A person's editor claims nothing.
 */
async function inTurn<T>(path: string, job: () => Promise<T>): Promise<T> {
  const run = (turns.get(path) ?? Promise.resolve()).then(async () => {
    const release = claim(path);
    try {
      return await job();
    } finally {
      release();
    }
  });
  const settled = run.catch(() => undefined);
  turns.set(path, settled);
  try {
    return await run;
  } finally {
    if (turns.get(path) === settled) turns.delete(path);
  }
}

/**
 * Run `job` holding the turn of every file in `paths`. They are taken in one
 * order, whoever asks, so two such jobs never wait for each other.
 */
export const inTurns = <T>(
  paths: readonly string[],
  job: () => Promise<T>,
): Promise<T> =>
  [...new Set(paths)]
    .sort()
    .reduceRight<() => Promise<T>>(
      (inner, path) => () => inTurn(path, inner),
      job,
    )();

/** The text of a file that is to be changed. Written back as UTF-8, a file in
    another encoding would be damaged, so it is refused. */
export function editableUtf8(bytes: Buffer, name: string): string {
  const text = bytes.toString("utf8");
  if (Buffer.from(text).equals(bytes)) return text;
  throw new Error(
    `${name} is not UTF-8 text, so the studio does not change it.`,
  );
}

/** The text now of a file to be changed, or null when there is no file. */
function textNow(path: string): string | null {
  try {
    return editableUtf8(readFileSync(path), basename(path));
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/**
 * Put the file at `from` at `path` too, in one step that refuses (EEXIST) when
 * a file is there: nobody sees half of it. On a disk without links it is
 * copied, which refuses the same but is not one step.
 */
async function placeNew(from: string, path: string): Promise<void> {
  try {
    await link(from, path);
  } catch (error) {
    if (isTaken(error)) throw error;
    await copyFile(from, path, constants.COPYFILE_EXCL);
  }
}

/** What a change makes of a file's text (null: no file). It throws to refuse
    the change, and may be asked more than once. */
export type TextChange = (held: string | null) => string;

/**
 * Give `change` the text the file at `path` holds now (null: no file) and
 * write what it answers. Every write of a page, a component, another text
 * file or the canvas goes through here, so none replaces a text it was not
 * given.
 *
 * It is read and written in one `inTurn`, so no change made in the studio,
 * by the person or an agent, comes between. An editor's save may: the file is
 * read again just before it is replaced, and when it holds something else
 * nothing is written and the error is `stale`. A file that was not there is
 * only ever made, never replaced. One instant is left, as for undo: what an
 * editor saves between that last look and the rename right after it.
 *
 * Written through a temporary file, so a reader never sees half a file. The
 * caller tells the save hook.
 */
export function changeInTurn(
  path: string,
  change: TextChange,
  stale: string,
): Promise<{ before: string | null; after: string }> {
  return inTurn(path, async () => {
    const before = textNow(path);
    const after = change(before);
    checkSource(after);
    if (after === before) return { before, after };
    const temporary = temporaryName(path);
    if (before === null) mkdirSync(dirname(path), { recursive: true });
    try {
      writeFileSync(temporary, after);
      if (textNow(path) !== before) throw new Error(stale);
      if (before === null) await placeNew(temporary, path);
      else renameSync(temporary, path);
    } catch (error) {
      throw isTaken(error) ? new Error(stale) : error;
    } finally {
      rmSync(temporary, { force: true });
    }
    return { before, after };
  });
}

/**
 * `changeInTurn` for a file of the site: the tool call in progress and the
 * save hook hear of it. A change that is refused as the file is now, or that
 * changes nothing, is not announced. Returns what the file was given.
 */
async function changeText(
  path: string,
  change: TextChange,
  stale: string,
): Promise<string> {
  const held = textNow(path);
  const wanted = change(held);
  checkSource(wanted);
  if (wanted === held) return wanted;
  await writeWatch.getStore()?.(path);
  const { before, after } = await changeInTurn(path, change, stale);
  if (after !== before) await saved(path, before, after);
  return after;
}

/**
 * Put `after` in the file at `path` in place of `before`, which is what was
 * read, and only while the file still holds it: an editor or another agent
 * may have saved or deleted it while the change was worked out. Otherwise
 * nothing is written and the error is `stale`, which says what to do.
 */
export async function writeIfUnchanged(
  path: string,
  before: string,
  after: string,
  stale: string,
): Promise<void> {
  checkSource(after);
  if (after === before) return;
  await changeText(
    path,
    (held) => {
      if (held !== before) throw new Error(stale);
      return after;
    },
    stale,
  );
}

/** Make a new file. One already there is left as it is, and the error is `taken`. */
const writeNew = (
  path: string,
  source: string,
  taken: string,
): Promise<string> =>
  changeText(
    path,
    (held) => {
      if (held !== null) throw new Error(taken);
      return source;
    },
    taken,
  );

/**
 * Write a whole file, for someone who has read it: `version` is the one they
 * read (`textHash`), and only that text is replaced. Without a version they
 * have read nothing, so the file is made, and one that is there is refused.
 */
function saveWhole(
  path: string,
  name: string,
  source: string,
  version: string | undefined,
): Promise<string> {
  if (version === undefined) {
    return writeNew(
      path,
      source,
      `${name} is already there, so nothing was written. To replace it, read it first and send the version that reading gives with the whole new text. To change part of it, edit it.`,
    );
  }
  const stale = `${name} changed since that version was read, so nothing was written and the newer text is kept. Read it again, make your change to what it holds now, and send the new version.`;
  return changeText(
    path,
    (held) => {
      if (held === null) {
        throw new Error(
          `${name} is no longer there, so nothing was written. To make it again, leave the version out.`,
        );
      }
      if (textHash(held) !== version) throw new Error(stale);
      return source;
    },
    stale,
  );
}

/** One piece of a file's text, and what to put in its place. */
export interface Edit {
  find: string;
  replace: string;
}

/**
 * Replace the one place `find` is at. The file's own text is read, edited and
 * written in one turn, so what somebody else changed elsewhere in it since
 * the agent read it is kept, and `find` says what is replaced: there is
 * nothing to refuse unless that piece itself is no longer there.
 */
function editText(
  path: string,
  name: string,
  { find, replace }: Edit,
): Promise<string> {
  return changeText(
    path,
    (held) => {
      if (held === null) throw new Error(`There is no ${name}.`);
      const at = find === "" ? -1 : held.indexOf(find);
      if (at === -1) {
        throw new Error(
          `${name} does not contain that text. It may have changed since you read it: read it again.`,
        );
      }
      if (held.indexOf(find, at + 1) !== -1) {
        throw new Error(
          `That text is in ${name} more than once. Include more of what is around it.`,
        );
      }
      return held.slice(0, at) + replace + held.slice(at + find.length);
    },
    `${name} was saved by someone else at the same moment, so nothing was written. Read it again, then make the change again.`,
  );
}

/** What `deleteIfUnchanged` says: how a person knows the file, that it
    changed since it was read, and that it is not there. */
interface DeleteWords {
  name: string;
  stale: string;
  gone: string;
}

/**
 * Delete the file at `path`, only while it still holds `before`, which is
 * what was read: otherwise nothing is deleted and the error is `stale`. A
 * file that is not UTF-8 text is refused too: undo and the save hook keep
 * its text, which could not bring it back byte for byte. The save hook, if
 * any, hears of it after.
 *
 * The file is moved aside and read again there before it is deleted, so a
 * save another process makes meanwhile is never deleted unseen: it is put
 * back, unless a newer file has taken its place.
 */
export async function deleteIfUnchanged(
  path: string,
  before: string,
  { name, stale, gone }: DeleteWords,
): Promise<void> {
  const expected = Buffer.from(before);
  await inTurn(path, async () => {
    const aside = temporaryName(path);
    try {
      const bytes = await readFile(path);
      if (bytes.toString("utf8") !== before) throw new Error(stale);
      if (!bytes.equals(expected)) {
        throw new Error(
          `${name} has characters that are not UTF-8 text, so Undo could not bring it back exactly. It was not deleted: delete the file by hand.`,
        );
      }
      await rename(path, aside);
    } catch (error) {
      if (isMissing(error)) throw new Error(gone);
      if ((error as NodeJS.ErrnoException).code === undefined) throw error;
      throw new Error(
        `${name} could not be deleted (${reasonOf(error)}). It was left as it is.`,
      );
    }
    let problem = "";
    try {
      if (!(await removeAside(aside, path, expected))) problem = stale;
    } catch (error) {
      if (error instanceof NotPutBack) throw error;
      problem = `${name} could not be deleted (${reasonOf(error)}). It was left as it is.`;
    }
    if (problem !== "") throw new Error(problem);
  });
  await saved(path, before, null);
}

/** Remove the file moved from `path` to `aside` if it holds `expected`; if
    not, a save got there first: put it back, and answer false. It is put
    back when it cannot be removed, too. */
async function removeAside(
  aside: string,
  path: string,
  expected: Buffer,
): Promise<boolean> {
  let removed = false;
  try {
    if ((await readFile(aside)).equals(expected)) {
      await rm(aside);
      removed = true;
    }
  } finally {
    if (!removed) await putBack(aside, path);
  }
  return removed;
}

/** A file's text, or null when there is no file. */
export async function textOf(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/**
 * Write `text` to a temporary file beside `path`, making the folder when it
 * is not there, and answer its name. `path` itself is not touched.
 */
export async function writeBeside(path: string, text: string): Promise<string> {
  const temporary = temporaryName(path);
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, text);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return temporary;
}

/**
 * Make the file at `path` hold `after` where it holds `before` (null: no
 * file), or answer false and leave it. `temporary` is what `writeBeside`
 * made: it holds `after` (nothing, for a delete), and is gone afterwards.
 * For undo, inside `inTurns`: nothing in this process can come between the
 * look and the change, nor in another of the studio's. Of an editor's save, a
 * delete and a file put back lose nothing; a file replaced has the same moment
 * `writeIfUnchanged` has.
 */
export async function putInPlace(
  temporary: string,
  path: string,
  before: string | null,
  after: string | null,
): Promise<boolean> {
  let movedAside = false;
  try {
    if ((await textOf(path)) !== before) return false;
    if (after === null) {
      await rename(path, temporary);
      movedAside = true;
    } else if (before !== null) await rename(temporary, path);
    else await placeNew(temporary, path);
  } catch (error) {
    if (isTaken(error) || (after === null && isMissing(error))) return false;
    throw error;
  } finally {
    // Moved aside, it is the person's own file: removeAside looks after it.
    if (!movedAside) {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }
  return !movedAside || removeAside(temporary, path, Buffer.from(before ?? ""));
}

/** The one failure of a delete that leaves the file out of its place. */
export class NotPutBack extends Error {}

/** Move a file back to its name, unless a newer file has it: a rename would
    replace that file. */
async function putBack(aside: string, path: string): Promise<void> {
  try {
    await placeNew(aside, path);
  } catch (error) {
    if (!isTaken(error)) {
      throw new NotPutBack(
        `${basename(path)} was not deleted, but it could not be put back in its place either (${reasonOf(error)}). Its words are in ${basename(aside)}, beside it.`,
      );
    }
  }
  // The words are back in their place: a copy left behind loses nothing.
  await rm(aside, { force: true }).catch(() => undefined);
}

export function pageExists(project: Project, page: string): boolean {
  return existsSync(pageFile(project, page));
}

export async function readPage(
  project: Project,
  page: string,
): Promise<string> {
  const file = pageFile(project, page);
  if (!existsSync(file)) throw new Error(`There is no page ${page}.`);
  return readFile(file, "utf8");
}

/** Write a whole page: a new one, or, with the version read, over that text. */
export async function savePage(
  project: Project,
  page: string,
  source: string,
  version?: string,
): Promise<void> {
  await saveWhole(pageFile(project, page), page, source, version);
}

/** Change one piece of a page. */
export async function editPage(
  project: Project,
  page: string,
  edit: Edit,
): Promise<void> {
  await editText(pageFile(project, page), page, edit);
}

/** Make a page. A name that is taken is refused with `taken`. */
export async function addPage(
  project: Project,
  page: string,
  source: string,
  taken = `There is already a page ${page}.`,
): Promise<void> {
  await writeNew(pageFile(project, page), source, taken);
}

export async function deletePage(
  project: Project,
  page: string,
): Promise<void> {
  const file = pageFile(project, page);
  if (!existsSync(file)) throw new Error(`There is no page ${page}.`);
  const before = await inTurn(file, async () => {
    const held = await textBefore(file);
    try {
      await rm(file);
    } catch (error) {
      throw new Error(
        isMissing(error)
          ? `There is no page ${page}.`
          : `${page} could not be deleted (${reasonOf(error)}).`,
      );
    }
    return held;
  });
  await saved(file, before, null);
}

export interface ComponentFile {
  name: string;
  /**
   * Relative to the project, with `/` between folders. A component in a
   * root outside the project starts with `../`.
   */
  path: string;
}

/**
 * The project's components: each `.html` file under each component root,
 * in the roots' order. O(files in the roots).
 */
export async function listComponents(
  project: Project,
): Promise<ComponentFile[]> {
  const found: ComponentFile[] = [];
  for (const root of project.componentRoots) {
    for (const file of await htmlFiles(root)) {
      const name = file.slice(file.lastIndexOf("/") + 1, -".html".length);
      if (!COMPONENT_NAME.test(name)) continue;
      found.push({
        name,
        path: relative(project.root, join(root, file)).split(sep).join("/"),
      });
    }
  }
  return found;
}

/**
 * Where a component's template is: the file that already has that name, in
 * whichever root holds it, or `<name>/<name>.html` in the first root for a
 * new one. Two files with the same name are refused, as Bascik refuses them:
 * either could be meant.
 */
export async function componentFile(
  project: Project,
  name: string,
): Promise<string> {
  if (!COMPONENT_NAME.test(name)) {
    throw new Error(
      `"${name}" is not a component name. Use lowercase words joined by hyphens (for example book-card).`,
    );
  }
  const existing = (await listComponents(project)).filter(
    (component) => component.name === name,
  );
  if (existing.length > 1) {
    throw new Error(
      `Two component files define <${name}>: ${existing.map((each) => each.path).join(" and ")}. Rename one.`,
    );
  }
  const first = project.componentRoots[0]!;
  const path = existing[0]
    ? join(project.root, existing[0].path)
    : join(first, name, `${name}.html`);
  const root = existing[0]
    ? project.componentRoots.find((each) => path.startsWith(each + sep))!
    : first;
  return insideOrThrow(root, path);
}

export async function readComponent(
  project: Project,
  name: string,
): Promise<string> {
  const file = await componentFile(project, name);
  if (!existsSync(file)) throw new Error(`There is no component ${name}.`);
  return readFile(file, "utf8");
}

/** Write a component's whole template, by the rule of savePage. */
export async function saveComponent(
  project: Project,
  name: string,
  source: string,
  version?: string,
): Promise<void> {
  const file = await componentFile(project, name);
  await saveWhole(file, `<${name}>`, source, version);
}

/** Change one piece of a component's template. Returns the whole of it. */
export async function editComponent(
  project: Project,
  name: string,
  edit: Edit,
): Promise<string> {
  return editText(await componentFile(project, name), `<${name}>`, edit);
}

/** Make a component. A name that is taken is refused. Returns its file. */
export async function addComponent(
  project: Project,
  name: string,
  source: string,
): Promise<string> {
  const file = await componentFile(project, name);
  await writeNew(file, source, `There is already a component <${name}>.`);
  return file;
}

/**
 * Where a file of a component the project does not have yet goes:
 * `<first component root>/<component>/<path>`. Refuses a name that is not a
 * component's, a path that is not plain names joined by `/`, a path that
 * leaves the folder through a link, and a file that is already there.
 */
export function newComponentFile(
  project: Project,
  component: string,
  path: string,
): string {
  const parts = path.split("/");
  if (
    !COMPONENT_NAME.test(component) ||
    parts.some((part) => !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(part))
  ) {
    throw new Error(
      `"${component}/${path}" is not a component's file the studio can write.`,
    );
  }
  const first = project.componentRoots[0]!;
  const file = insideOrThrow(first, join(first, component, ...parts));
  if (existsSync(file)) throw new Error(notWrittenOver(project, file));
  return file;
}

const notWrittenOver = (project: Project, file: string): string =>
  `${relative(project.root, file).split(sep).join("/")} is already there, and the studio does not write over it. Nothing was written.`;

/** Write one file of a new component (see newComponentFile). Returns the file. */
export async function addComponentFile(
  project: Project,
  component: string,
  path: string,
  source: string,
): Promise<string> {
  const file = newComponentFile(project, component, path);
  await writeNew(file, source, notWrittenOver(project, file));
  return file;
}

/**
 * Take back new files a call wrote (addComponentFile, addComponent) when it
 * then failed, and the folders that leaves empty. A file that cannot be
 * removed, or that somebody changed since, is left and returned, for the error
 * to name; one already gone needs nothing.
 */
export async function removeAddedFiles(
  added: readonly { file: string; source: string }[],
): Promise<string[]> {
  const left: string[] = [];
  for (const { file, source } of added) {
    try {
      const words = { name: file, stale: "It changed.", gone: "It is gone." };
      await deleteIfUnchanged(file, source, words);
      // Only an empty folder goes; one that holds anything stays.
      await rmdir(dirname(file)).catch(() => {});
    } catch {
      if (existsSync(file)) left.push(file);
    }
  }
  return left;
}

/**
 * The name a copy of a page gets when none is given: under `drafts/`, the
 * page's name and the first free number. `index.html` gives
 * `drafts/index-1.html`; a copy of that draft gives `drafts/index-2.html`.
 * Looks at up to 1000 names, far more drafts than a canvas holds.
 */
export function draftName(project: Project, page: string): string {
  const base = page
    .slice(page.lastIndexOf("/") + 1, -".html".length)
    .replace(/-\d+$/, "");
  for (let number = 1; number <= 1000; number++) {
    const name = `drafts/${base}-${number}.html`;
    if (!pageExists(project, name)) return name;
  }
  throw new Error(`There are too many drafts of ${page}. Delete some.`);
}

/** Copy a page to a new page. Refuses a name that is taken. */
export async function copyPage(
  project: Project,
  page: string,
  as?: string,
): Promise<string> {
  // Read first: a page that is not there is the error to report.
  const source = await readPage(project, page);
  const name = as ?? draftName(project, page);
  if (pageExists(project, name)) {
    throw new Error(`There is already a page ${name}.`);
  }
  await addPage(project, name, source);
  return name;
}

/** Files of the project's `src` a person or an agent may read as text. */
const TEXT_FILE = /\.(html|css|ts|js|mjs|json|md|txt|svg)$/;
/** The most files listed: more than a site's `src` holds. */
const MAX_FILES = 2000;

/** A component root as list_components writes paths: from the project's folder. */
const shownRoot = (project: Project, root: string): string =>
  relative(project.root, root).split(sep).join("/");

/**
 * The folders read_file and edit_file reach, as said in their errors: `src`
 * (paths from it) and every component root outside `src` (paths from the
 * project's folder, as list_components shows them).
 */
function allowedFolders(project: Project): string {
  const outside = project.componentRoots
    .map((root) => shownRoot(project, root))
    .filter((root) => root !== "src" && !root.startsWith("src/"));
  return [
    "src (give the path from src, such as pages/css/styles.css)",
    ...outside.map(
      (root) =>
        `${root}/ (give the path as list_components shows it, such as ${root}/site-header/links.ts)`,
    ),
  ].join(" and ");
}

/**
 * Whether a path from a component root outside the project is left out, by
 * projectFile's rules for the project itself: an empty part, `.` or `..`, a
 * name starting with `.` (`.env`, `.git`), installed packages, build output.
 */
const leftOut = (rest: string): boolean =>
  rest.split("/").some((part) => part === "" || part.startsWith(".")) ||
  DENIED_FOLDERS.has(rest.split("/")[0]!);

/**
 * A text file an agent may read or replace: a path from `src`, or a path
 * from the project's folder that starts with a component root outside
 * `src` (`../components/site-header/links.ts`, the companion files beside a
 * shared component). No `..` beyond the root's own prefix, no absolute
 * path, a text file only, and its real path (links followed) inside `src`
 * or inside that root. Returns the file and the name it is shown by.
 */
function sourceFile(
  project: Project,
  path: string,
): { file: string; shown: string } {
  const refuse = (): never => {
    throw new Error(
      `"${path}" is not a text file the studio can reach. It reaches text files in ${allowedFolders(project)}.`,
    );
  };
  if (path.startsWith("/") || path.includes("\\") || !TEXT_FILE.test(path)) {
    return refuse();
  }
  for (const root of project.componentRoots) {
    const prefix = shownRoot(project, root) + "/";
    if (prefix.startsWith("src/") || !path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    if (leftOut(rest)) return refuse();
    return { file: linkInside(root, join(root, rest)), shown: path };
  }
  if (path.split("/").includes("..")) return refuse();
  const src = join(project.root, "src");
  return { file: linkInside(src, join(src, path)), shown: `src/${path}` };

  /** insideOrThrow, with a message that names the path as it was given. */
  function linkInside(dir: string, file: string): string {
    try {
      return insideOrThrow(dir, file);
    } catch {
      throw new Error(
        `"${path}" leads outside its folder through a link. The studio reaches text files in ${allowedFolders(project)}.`,
      );
    }
  }
}

/**
 * Every text file under `src`, as paths from it, then every text file in
 * each component root outside `src`, as paths from the project's folder
 * (`../components/site-header/links.ts`), sorted. A file the studio would
 * not open (leftOut) is not named. O(files).
 */
export async function listFiles(project: Project): Promise<string[]> {
  const textFiles = async (dir: string): Promise<string[]> => {
    if (!existsSync(dir)) return [];
    const entries = await readdir(dir, {
      recursive: true,
      withFileTypes: true,
    });
    return entries
      .filter((entry) => entry.isFile() && TEXT_FILE.test(entry.name))
      .map((entry) =>
        relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"),
      )
      .filter((file) => !leftOut(file));
  };
  const src = join(project.root, "src");
  const found = (await textFiles(src)).sort();
  for (const root of project.componentRoots) {
    const shown = shownRoot(project, root);
    if (shown === "src" || shown.startsWith("src/")) continue;
    found.push(
      ...(await textFiles(root)).map((file) => `${shown}/${file}`).sort(),
    );
  }
  return found.slice(0, MAX_FILES);
}

/** Where a running canvas writes down the address of the project's dev server. */
export const serverFile = (project: Project): string =>
  join(project.root, ".bascik", "studio", "server.json");

/**
 * The code editor's and read_file/write_file's reach over the whole project
 * (Collin, 14 Dec 2026: "all the code has to be able to be there ... the
 * whole code editor"): any text file under the project's folder, by its
 * path from that folder (`src/pages/index.html`, `bascik.config.ts`,
 * `scripts/feed.ts`, `content/posts/hello.md`), and the files of component
 * roots outside it (`../components/site-header/links.ts`). Refused, and
 * why:
 * - a name or folder starting with `.` (`.env`, which holds secrets;
 *   `.git`; `.bascik`, the tools' own state);
 * - `node_modules` (installed code, not the site's) and `dist` (build
 *   output, written again by every build);
 * - an absolute path, a backslash, `..` past a component root's prefix, a
 *   link that leads outside, a file that is not text (by extension);
 * - more than 1 MiB.
 */
const PROJECT_TEXT_FILE =
  /\.(html|css|ts|mts|cts|js|mjs|cjs|json|jsonc|md|txt|svg|xml|yml|yaml|toml)$/;
const DENIED_FOLDERS = new Set(["node_modules", "dist"]);

export function projectFile(
  project: Project,
  path: string,
): { file: string; shown: string } {
  if (path.startsWith("../")) return sourceFile(project, path);
  const parts = path.split("/");
  const refuse = (why: string): never => {
    throw new Error(`"${path}" is not a file the studio can reach: ${why}`);
  };
  if (path === "" || path.startsWith("/") || path.includes("\\")) {
    refuse(
      "give its path from the project's folder, such as src/pages/index.html.",
    );
  }
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    refuse("give its path from the project's folder, without . or .. parts.");
  }
  if (parts.some((part) => part.startsWith("."))) {
    refuse(
      "files and folders starting with . (such as .env) are left out; they hold secrets and tools' own state.",
    );
  }
  if (DENIED_FOLDERS.has(parts[0]!)) {
    refuse(
      `${parts[0]} is not the site's own code (installed packages or build output).`,
    );
  }
  if (!PROJECT_TEXT_FILE.test(path)) {
    refuse(
      "only text files (pages, styles, scripts, config, Markdown, JSON, SVG) are reached.",
    );
  }
  try {
    return {
      file: insideOrThrow(project.root, join(project.root, ...parts)),
      shown: path,
    };
  } catch {
    return refuse("it leads outside the project's folder through a link.");
  }
}

/** What a person is told when a file changed since they opened it to edit. An
    agent is told what it can do instead (tools.ts). */
export const OPEN_AGAIN = "Copy your changes, close it and open it again.";

/** Read a project file (projectFile's reach). */
export async function readProjectFile(
  project: Project,
  path: string,
): Promise<string> {
  const { file, shown } = projectFile(project, path);
  if (!existsSync(file)) throw new Error(`There is no file ${shown}.`);
  if ((await stat(file)).size > MAX_SOURCE_BYTES) {
    throw new Error(`${shown} is larger than 1 MiB.`);
  }
  return readFile(file, "utf8");
}

/**
 * Write a project file whole, by the rule of savePage, making its folders
 * when they are not there (projectFile's reach). Returns the name it is
 * shown by.
 */
export async function saveProjectFile(
  project: Project,
  path: string,
  source: string,
  version?: string,
): Promise<string> {
  const { file, shown } = projectFile(project, path);
  await saveWhole(file, shown, source, version);
  return shown;
}

/** Change one piece of a project file. Returns the name it is shown by. */
export async function editProjectFile(
  project: Project,
  path: string,
  edit: Edit,
): Promise<string> {
  const { file, shown } = projectFile(project, path);
  await editText(file, shown, edit);
  return shown;
}

/**
 * Replace a project file only when it still holds `before` (what the editor
 * opened): otherwise nothing is written and the error says so. Returns the
 * name it is shown by.
 */
export async function writeProjectFileIfUnchanged(
  project: Project,
  path: string,
  before: string,
  after: string,
): Promise<string> {
  const { file, shown } = projectFile(project, path);
  if (!existsSync(file)) throw new Error(`There is no file ${shown}.`);
  await writeIfUnchanged(
    file,
    before,
    after,
    `${shown} changed since you opened it. ${OPEN_AGAIN}`,
  );
  return shown;
}

/**
 * Every file projectFile reaches under the project's folder, by path from
 * it, sorted; then the files of component roots outside it, as listFiles
 * names them. At most MAX_FILES. O(files).
 */
export async function listProjectFiles(project: Project): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (found.length >= MAX_FILES) return;
      if (entry.name.startsWith(".")) continue;
      const path = prefix + entry.name;
      if (entry.isDirectory()) {
        if (prefix === "" && DENIED_FOLDERS.has(entry.name)) continue;
        await walk(join(dir, entry.name), `${path}/`);
      } else if (entry.isFile() && PROJECT_TEXT_FILE.test(entry.name)) {
        found.push(path);
      }
    }
  };
  await walk(project.root, "");
  const outside = (await listFiles(project)).filter((file) =>
    file.startsWith("../"),
  );
  return [...found, ...outside].slice(0, MAX_FILES);
}

/**
 * A path as read_file and edit_file took it before the project-wide reach
 * (from `src`: `pages/css/styles.css`), or as they take it now (from the
 * project's folder: `src/pages/css/styles.css`, `bascik.config.ts`). The
 * rule: a path starting with `/` (refused by the reach) or `../`, or whose first part is a file or folder
 * at the project's root, is from the project's folder; any other is from
 * `src`.
 */
export function fromProjectOrSrc(project: Project, path: string): string {
  const first = path.split("/")[0]!;
  if (
    path.startsWith("/") ||
    path.startsWith("../") ||
    (first !== "" && existsSync(join(project.root, first)))
  ) {
    return path;
  }
  return `src/${path}`;
}

/** What a path written without the project's own folders may start with. */
const SITE_FOLDER = /^(pages|components|api)\/(.*)$/is;

/** The folder of form handlers, absolute: `directory.api` (`dev` first, as the dev server reads it), else `src/api`. */
async function apiFolder(project: Project): Promise<string> {
  const file = configFile(project.root);
  let named: unknown;
  if (file) {
    try {
      const config = await import(pathToFileURL(file).href);
      named = config.dev?.directory?.api ?? config.default?.directory?.api;
    } catch {
      // A config that does not load is the dev server's error to show.
    }
  }
  return resolve(
    project.root,
    typeof named === "string" && named ? named : "src/api",
  );
}

/**
 * Where write_file puts a path. The rule: `pages/`, `components/` and `api/`,
 * in any case, are where this project keeps those files (`pages/about.html`
 * is `src/pages/about.html`; a component goes in the first root), so a file
 * never lands where the site does not look. A path in one of those folders
 * stays, as does one that names a file already there, and one in a folder of
 * that name at the project's top level that is something else (another tool's
 * `api`). Any other path is from the project's folder: `scripts/feed.ts` may
 * be its first file there.
 */
export async function forNewFile(
  project: Project,
  path: string,
): Promise<string> {
  const [, typed, rest] = SITE_FOLDER.exec(path) ?? [];
  if (typed === undefined || rest === undefined) return path;
  const name = typed.toLowerCase();
  const kept =
    name === "pages"
      ? [project.pagesDir]
      : name === "components"
        ? project.componentRoots
        : [await apiFolder(project)];
  const file = join(project.root, name, rest);
  if (kept.some((folder) => isInside(folder, file))) return `${name}/${rest}`;
  if (existsSync(join(project.root, path))) return path;
  const top = join(project.root, name);
  if (
    existsSync(join(project.root, typed)) &&
    !kept.some((folder) => isInside(top, folder))
  ) {
    return path;
  }
  const folder = relative(project.root, kept[0]!).split(sep).join("/");
  return `${folder}/${rest}`;
}
