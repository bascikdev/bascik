/**
 * The save hook (`--save-hook ./on-save.mjs`): a function of the person's
 * own, called after every successful write of a project file the studio
 * makes (a page, a component, a file beside one, `studio.json`, a page
 * or an article deleted), with `{ file, before, after, tool, user }`, for their own
 * history, backup or git commits.
 *
 * The rules:
 * - It is called after the file is written, once per file written, in the
 *   order they were written. `before` is the text the file held, or null
 *   when it was new; `after` is the text written, or null when the file was
 *   deleted. `file` is the path from the project's folder, with `/`
 *   (`src/pages/index.html`, `../components/site-header/site-header.html`).
 *   `tool` is the MCP tool's name, or the studio API's method and path
 *   (`POST /api/element`). `user` is what the auth hook returned, if any.
 * - A hook that throws, rejects or takes longer than SAVE_HOOK_MS never
 *   undoes the write: the file is the person's work, and a backup that
 *   failed is no reason to lose it, nor to leave one file of a two-file
 *   change written and the other not. The failure is said in the tool's
 *   answer as a warning (and on the studio's standard error), so neither
 *   the agent nor the person thinks the backup was made.
 * - The studio's own files under `.bascik/` are not project files: no call.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export interface SaveEvent {
  file: string;
  before: string | null;
  after: string | null;
  tool: string;
  user?: string;
}

export type SaveHook = (event: SaveEvent) => unknown;

/** How long the studio waits for the save hook before it warns and goes on. */
export const SAVE_HOOK_MS = 10_000;

interface Hooked {
  hook: SaveHook;
  root: string;
  timeoutMs: number;
}
let hooked: Hooked | null = null;

interface Context {
  tool: string;
  user?: string;
  warnings: string[];
  /** Every file written so far, when the change keeps them. */
  journal?: Written[];
  /** Told of each of them, at once. */
  onWritten?: (file: Written) => void;
}

/** A file written, with its text before and after (null: no file). */
interface Written {
  path: string;
  before: string | null;
  after: string | null;
}
const context = new AsyncLocalStorage<Context>();

/** Set (or, with null, take off) the save hook for a project's folder. */
export function setSaveHook(
  hook: SaveHook | null,
  root: string,
  timeoutMs = SAVE_HOOK_MS,
): void {
  hooked = hook ? { hook, root, timeoutMs } : null;
}

/**
 * Load the save hook module: its default export must be a function. Every
 * error says which module and what to change.
 */
export async function loadSaveHook(path: string): Promise<SaveHook> {
  return loadHookFunction(path, "--save-hook");
}

/** A module's default export, which must be a function. */
export async function loadHookFunction<F>(
  path: string,
  flag: string,
): Promise<F> {
  const file = isAbsolute(path) ? path : resolve(path);
  let module: { default?: unknown };
  try {
    module = await import(pathToFileURL(file).href);
  } catch (error) {
    throw new Error(
      `${flag} ${path}: the module could not be loaded (${(error as Error).message}).`,
    );
  }
  if (typeof module.default !== "function") {
    throw new Error(
      `${flag} ${path}: the module must export a default function.`,
    );
  }
  return module.default as F;
}

/** True when a write must read the file's old text for the hook. */
export const watchingSaves = (): boolean => hooked !== null;

/**
 * The file's text, or null when it does not exist. Read for `before`, when
 * the save hook or undo needs it.
 */
export async function textBefore(path: string): Promise<string | null> {
  if (!hooked && !context.getStore()?.journal) return null;
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Run a tool or an API change, collecting the save hook's warnings for its
 * answer. With `onWritten`, every file it writes is kept too, with its text
 * before and after, and `onWritten` hears of each as soon as it is written,
 * before the save hook does. Undo needs that: the hook may take its whole
 * time, and what was written before a failure must be taken back too.
 */
export async function withSaves<T>(
  tool: string,
  user: string | undefined,
  run: () => Promise<T>,
  onWritten?: (file: Written) => void,
): Promise<{ value: T; warnings: string[] }> {
  const store: Context = {
    tool,
    user,
    warnings: [],
    ...(onWritten ? { journal: [], onWritten } : {}),
  };
  const value = await context.run(store, run);
  return { value, warnings: store.warnings };
}

/**
 * The files the running tool or change has written so far, with their text
 * before and after, when it keeps them (`journal`); else none. Read by
 * changes.ts to tell the canvas where on a page an agent worked.
 */
export const writtenSoFar = (): readonly Written[] =>
  context.getStore()?.journal ?? [];

/** Call the save hook, if there is one, after a file was written. */
export async function saved(
  path: string,
  before: string | null,
  after: string | null,
): Promise<void> {
  const store = context.getStore();
  store?.journal?.push({ path, before, after });
  store?.onWritten?.({ path, before, after });
  if (!hooked) return;
  const file = relative(hooked.root, path).split(sep).join("/");
  const event: SaveEvent = {
    file,
    before,
    after,
    tool: store?.tool ?? "unknown",
    ...(store?.user !== undefined ? { user: store.user } : {}),
  };
  const { hook, timeoutMs } = hooked;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(() => hook(event)),
      new Promise((_, failed) => {
        timer = setTimeout(
          () => failed(new Error(`it did not finish within ${timeoutMs} ms`)),
          timeoutMs,
        );
      }),
    ]);
  } catch (error) {
    const warning = `The save hook failed for ${file} (${error instanceof Error ? error.message : String(error)}). The file was ${after === null ? "deleted" : "written"}; the hook's own record of it may be missing.`;
    store?.warnings.push(warning);
    console.error(warning);
  } finally {
    clearTimeout(timer);
  }
}
