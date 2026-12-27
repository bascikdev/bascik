/**
 * Undo and redo for the changes a person makes in the studio (Edit, Undo).
 *
 * The rules:
 * - A step is one change made through the studio's own API (a text typed on
 *   the page, a block moved, a page added, an article saved or deleted):
 *   every project file it wrote, with the text before and after (null: no
 *   file). A change that wrote nothing, or left every file as it was, is no
 *   step. Steps are kept in the studio's server, newest last, at most
 *   MAX_STEPS; they end when the studio stops.
 * - Where frames sit on the canvas (`studio.json`) is not a step: undo takes
 *   back changes to the site, not the arrangement of the canvas.
 * - Undo never overwrites what someone else wrote (an editor, or an agent
 *   over MCP, which runs in another process and makes no steps). When a file
 *   of the step no longer holds what the step wrote, nothing is undone, the
 *   step is dropped, and the error says which file. A file an agent is saving
 *   at that moment is not touched either, and the step stays. One instant is
 *   left: what an editor saves between the last look at a file and its
 *   replacement is lost (`putInPlace`).
 * - An undo happens whole or changes nothing (`putFiles`): every new text is
 *   written beside its file before the first file is replaced, and a file
 *   replaced before a later one fails is put back (one that cannot be is
 *   named in the error). At most an empty folder made for a file stays. The
 *   step stays, so the same undo works once the cause is gone.
 * - Undo takes back the newest step begun before its request came. A studio
 *   window sends it when the changes asked for before it are answered, and
 *   those asked for after it when it is (app/src/lib/saved.ts), so that is
 *   the last change the person meant. It waits for the changes in progress at
 *   that moment (another window's, one whose window gave up on its answer),
 *   whose save hooks may still be running, not for one begun later. When
 *   another change wrote a file of the step after the step did, nothing is
 *   undone, whatever the file holds now, and both steps stay: the next undo
 *   takes back the later one.
 * - Steps are in the order their first file was written, not the order they
 *   finished: a slow save hook does not make a change newer. But a step that
 *   wrote over a file of another always comes after it, whichever began
 *   first. Two changes that each wrote over the other cannot be taken back
 *   one at a time: they become one step, with any step between them, as old
 *   as the oldest. So a change begun after Undo was pressed is taken back
 *   too when it joined a step begun before.
 * - Redo is the same in the other direction. A change that wrote a file
 *   clears what could be redone when it ends, as in every editor, also one
 *   that left every file as it was and so is no step: what was undone may
 *   have been made on a text it wrote. A step undone or redone while a newer
 *   change was made is not put back among those that can be redone.
 * - Undo and redo are not steps themselves. One runs at a time, in the order
 *   pressed.
 * - Nothing waits for ever. A change waits for an undo only while its files
 *   are put back, not for its save hook; and a save hook is given up on after
 *   SAVE_HOOK_MS (saves.ts), even one that itself asks for an undo.
 */
import { rm } from "node:fs/promises";
import { basename, relative, sep } from "node:path";
import { pageTitle } from "./navigator.ts";
import {
  inTurns,
  NotPutBack,
  putInPlace,
  reasonOf,
  textOf,
  writeBeside,
} from "./project.ts";

/** One file, and what was or will be written to it. */
export interface FileChange {
  /** Absolute. */
  path: string;
  before: string | null;
  after: string | null;
}

/** One write of a step. `at` is when: a place in the history's own count,
    not a time. */
interface Write extends FileChange {
  at: number;
}

export interface Step {
  /** What it was, in plain words, for "Undo typing", "Redo move". */
  label: string;
  /** Every write, in order: a file written twice is here twice. */
  files: Write[];
  /** When the change began, in the same count. */
  begun: number;
}

/** What Edit offers now: the labels, or null when there is nothing. */
export interface HistoryState {
  undo: string | null;
  redo: string | null;
}

/** The most steps kept: older ones are dropped first. */
export const MAX_STEPS = 100;

/** The canvas's own file: never part of a step. */
const CANVAS_FILE = "studio.json";

/** What `putFiles` did. */
export interface Put {
  /** The files it leaves changed: all it had to, or, after a failure, those
      that could not be put back (nearly always none). */
  written: FileChange[];
  /** Why it did not finish, for the person; null when it did. */
  problem: string | null;
  /** The file someone else changed, when that is why. */
  changed: string | null;
}

/** A file does not hold what was expected: someone changed it. */
class ChangedSince extends Error {}

/** A file as a person knows it: a page by its name, another by its path. */
function shownName(root: string, path: string): string {
  const name = relative(root, path).split(sep).join("/");
  const page = /^src\/pages\/(.+\.html)$/.exec(name)?.[1];
  return page ? pageTitle(page, null) : name;
}

/**
 * What the writes did to each file: its first `before` and last `after`. One
 * that somebody else wrote between two of the writes is in it twice, which
 * `putFiles` refuses. O(writes).
 */
function merged(writes: readonly Write[]): FileChange[] {
  const files: FileChange[] = [];
  const latest = new Map<string, FileChange>();
  for (const { path, before, after } of writes) {
    const known = latest.get(path);
    if (known?.after === before) known.after = after;
    else {
      const file = { path, before, after };
      files.push(file);
      latest.set(path, file);
    }
  }
  return files;
}

/** Whether a step left any file other than it was. O(its writes). */
const changedAny = (step: Step): boolean =>
  merged(step.files).some((file) => file.before !== file.after);

/** When a step first wrote each of its files. O(its writes). */
function firstWrites(step: Step): Map<string, number> {
  const first = new Map<string, number>();
  for (const { path, at } of step.files) {
    if (!first.has(path)) first.set(path, at);
  }
  return first;
}

/** Whether a step wrote one of these files after `first`. The texts cannot
    tell: a page may be back to one it held before. O(the step's writes). */
const wroteOver = (step: Step, first: ReadonlyMap<string, number>): boolean =>
  step.files.some(({ path, at }) => at > (first.get(path) ?? Infinity));

/**
 * Put a step among the others, by the rule on their order above.
 * O(the writes of all steps).
 */
function place(steps: Step[], step: Step): void {
  const first = firstWrites(step);
  const last = new Map(step.files.map(({ path, at }) => [path, at]));
  // After every step it wrote over, and before every step that wrote over it.
  const lowest =
    steps.findLastIndex((each) =>
      each.files.some(({ path, at }) => at < (last.get(path) ?? 0)),
    ) + 1;
  const over = steps.findIndex((each) => wroteOver(each, first));
  const highest = over === -1 ? steps.length : over;
  if (lowest <= highest) {
    const wrote = step.files[0]!.at;
    const byTime = steps.findLastIndex((each) => each.files[0]!.at < wrote) + 1;
    steps.splice(Math.min(Math.max(byTime, lowest), highest), 0, step);
    return;
  }
  const joined = [...steps.slice(highest, lowest), step].sort(
    (a, b) => a.files[0]!.at - b.files[0]!.at,
  );
  steps.splice(highest, lowest - highest, {
    // One of them may be joined already: each change is named once.
    label: [
      ...new Set(joined.flatMap((each) => each.label.split(" and "))),
    ].join(" and "),
    files: joined.flatMap((each) => each.files).sort((a, b) => a.at - b.at),
    begun: Math.min(...joined.map((each) => each.begun)),
  });
}

/**
 * Make every file hold its `after` where it holds its `before`, or change
 * nothing: all are looked at, then all new texts are written beside their
 * files, then each is put in place. A file that already holds its `after`, or
 * has nothing to change, is skipped. One listed twice (`merged`) counts as
 * changed by someone else, and so does one `wroteSince` answers true for,
 * whatever it holds. The caller tells the save hook of `written`. `done` is
 * the word for what is being done. O(files), and a `wroteSince` for each.
 */
export function putFiles(
  root: string,
  files: readonly FileChange[],
  done: "undone" | "redone",
  wroteSince: (path: string) => boolean = () => false,
): Promise<Put> {
  return inTurns(
    files.map((file) => file.path),
    async () => {
      const wanted: FileChange[] = [];
      const temporaries: string[] = [];
      const written: FileChange[] = [];
      // The file being worked on, and what is being done to it, for the error.
      let file = files[0]!;
      let what = "read";
      let problem: string;
      let changed: string | null = null;
      try {
        const seen = new Set<string>();
        for (file of files) {
          if (seen.has(file.path)) throw new ChangedSince();
          seen.add(file.path);
          const held = await textOf(file.path);
          // Asked after the read: a write is in the history by then.
          if (wroteSince(file.path)) throw new ChangedSince();
          if (held === file.after || file.before === file.after) continue;
          if (held !== file.before) throw new ChangedSince();
          wanted.push(file);
        }
        for (file of wanted) {
          what = file.after === null ? "deleted" : "written";
          // For a delete, an empty one: it shows the folder can be written to.
          temporaries.push(await writeBeside(file.path, file.after ?? ""));
        }
        for (file of wanted) {
          what = file.after === null ? "deleted" : "written";
          const { path, before, after } = file;
          if (!(await putInPlace(temporaries.shift()!, path, before, after))) {
            throw new ChangedSince();
          }
          written.push(file);
        }
        return { written, problem: null, changed };
      } catch (error) {
        const name = shownName(root, file.path);
        if (error instanceof ChangedSince) {
          changed = file.path;
          problem = `${name} has been changed since (by a newer change, your assistant or an editor), so it was left as it is.`;
        } else if (error instanceof NotPutBack) problem = error.message;
        else problem = `${name} could not be ${what} (${reasonOf(error)}).`;
      }
      for (const temporary of temporaries) {
        await rm(temporary, { force: true }).catch(() => undefined);
      }

      const left: FileChange[] = [];
      // Where the words of a file out of its place are.
      let kept = "";
      for (const file of written) {
        const { path, before, after } = file;
        try {
          const temporary = await writeBeside(path, before ?? "");
          if (await putInPlace(temporary, path, after, before)) continue;
        } catch (error) {
          // Any other failure is said below, by the file's name.
          if (error instanceof NotPutBack) kept += ` ${error.message}`;
        }
        left.push(file);
      }
      const names = left.map((file) => shownName(root, file.path)).join(", ");
      return {
        written: left,
        problem: names
          ? `Only partly ${done}: ${problem} Already ${done} and not put back: ${names}.${kept}`
          : `Nothing was ${done}: ${problem}`,
        changed,
      };
    },
  ).catch((error: Error) => ({
    // A file another of the studio's processes is saving: nothing was begun.
    written: [],
    problem: `Nothing was ${done}: ${error.message}`,
    changed: null,
  }));
}

export class History {
  done: Step[] = [];
  undone: Step[] = [];
  #count = 0;
  /** When the newest change that wrote a file and has ended began. */
  #newest = 0;
  /** The changes in progress, each with a promise of its end. */
  #changing = new Map<Step, Promise<void>>();
  /** The step being undone or redone: in neither list meanwhile. */
  #taken: Step[] = [];
  #busy: Promise<unknown> = Promise.resolve();

  /**
   * Run a change and keep what it writes as a step, also when it fails part
   * way. `run` calls `onWritten` for each file as soon as it is written.
   */
  async change<T>(
    label: string,
    run: (onWritten: (file: FileChange) => void) => Promise<T>,
  ): Promise<T> {
    const step: Step = { label, files: [], begun: ++this.#count };
    let ended = (): void => undefined;
    this.#changing.set(step, new Promise((resolve) => (ended = resolve)));
    try {
      return await run((file) => this.#wrote(step, file));
    } finally {
      this.#changing.delete(step);
      this.#keep(step);
      ended();
    }
  }

  /** Keep a change already made as a step. */
  record(label: string, files: readonly FileChange[]): void {
    const step: Step = { label, files: [], begun: ++this.#count };
    for (const file of files) this.#wrote(step, file);
    this.#keep(step);
  }

  /** The canvas's own file is left out, and a write of what was there. */
  #wrote(step: Step, file: FileChange): void {
    if (basename(file.path) === CANVAS_FILE) return;
    if (file.before === file.after) return;
    step.files.push({ ...file, at: ++this.#count });
  }

  #keep(step: Step): void {
    if (step.files.length === 0) return;
    this.#newest = Math.max(this.#newest, step.begun);
    this.undone = [];
    this.#place(step);
  }

  #place(step: Step): void {
    place(this.done, step);
    this.#dropEmpty();
    if (this.done.length > MAX_STEPS) this.done.shift();
  }

  /** A step that left every file as it was is not kept, unless a step not in
      the list now wrote over it: they may become one when that one is. */
  #dropEmpty(): void {
    const others = [...this.#changing.keys(), ...this.#taken];
    this.done = this.done.filter((each) => {
      if (changedAny(each)) return true;
      const first = firstWrites(each);
      return others.some((other) => wroteOver(other, first));
    });
  }

  /** A change in progress counts once it has written: undo would wait for
      it and take it back, and there will be nothing to redo. */
  state(): HistoryState {
    const writing = [...this.#changing.keys()].filter(
      (step) => step.files.length > 0,
    );
    const steps = [...this.done];
    for (const step of writing) place(steps, step);
    return {
      undo: steps.at(-1)?.label ?? null,
      redo: writing.length > 0 ? null : (this.undone.at(-1)?.label ?? null),
    };
  }

  /** Take back the newest step. Answers its label. */
  undo(root: string, onWrite?: OnWrite): Promise<string> {
    return this.#run("undo", root, onWrite);
  }

  /** Make again the step undone last. Answers its label. */
  redo(root: string, onWrite?: OnWrite): Promise<string> {
    return this.#run("redo", root, onWrite);
  }

  #run(
    direction: "undo" | "redo",
    root: string,
    onWrite?: OnWrite,
  ): Promise<string> {
    const pressed = this.#count;
    const before = [this.#busy, ...this.#changing.values()];
    const run = Promise.all(before).then(() =>
      this.#apply(direction, root, pressed, onWrite),
    );
    this.#busy = run.catch(() => undefined);
    return run;
  }

  async #apply(
    direction: "undo" | "redo",
    root: string,
    pressed: number,
    onWrite?: OnWrite,
  ): Promise<string> {
    const from = direction === "undo" ? this.done : this.undone;
    const at = from.findLastIndex((each) => each.begun <= pressed);
    if (at === -1) throw new Error(`There is nothing to ${direction}.`);
    // Off its list before anything is awaited: a step recorded meanwhile
    // must never be the one taken off.
    const step = from.splice(at, 1)[0]!;
    this.#taken = [step];
    const keep = (list: "undo" | "redo"): void => {
      if (list === "undo") this.#place(step);
      else if (this.#newest <= pressed) this.undone.push(step);
    };
    // Last written first, so the files go back the way they came.
    const changes = merged(step.files);
    const files =
      direction === "undo"
        ? changes
            .map(({ path, before, after }) => ({
              path,
              before: after,
              after: before,
            }))
            .reverse()
        : changes;
    // Whether another change wrote the file after this step first did.
    const first = firstWrites(step);
    const wroteSince = (path: string): boolean => {
      const since = new Map([[path, first.get(path)!]]);
      return [...this.done, ...this.#changing.keys()].some((each) =>
        wroteOver(each, since),
      );
    };
    const { written, problem, changed } = await putFiles(
      root,
      files,
      direction === "undo" ? "undone" : "redone",
      wroteSince,
    );
    const stays = changed === null || wroteSince(changed);
    this.#taken = [];
    if (problem === null) keep(direction === "undo" ? "redo" : "undo");
    else if (stays) keep(direction);
    this.#dropEmpty();
    for (const file of written) {
      await onWrite?.(file.path, file.before, file.after);
    }
    if (problem !== null) throw new Error(problem);
    return step.label;
  }
}

/** Told after each file undo or redo writes: the save hook's call. */
export type OnWrite = (
  path: string,
  before: string | null,
  after: string | null,
) => Promise<void>;

/** The studio's one history, for the API's changes. */
export const history = new History();

const ELEMENT_OPS: Record<string, string> = {
  text: "text change",
  words: "text change",
  style: "style change",
  "variant-style": "style change",
  prop: "change",
  setting: "setting change",
  variant: "variant",
  "new-variant": "new variant",
  step: "move",
  move: "move",
  duplicate: "copy",
  remove: "delete",
  insert: "new block",
  extract: "new block",
};

/** Calls that change no file of the site. They are not steps, so an undo
    does not wait for them: a build or a review can take minutes. */
const NOT_STEPS = new Set([
  "POST /api/frame",
  "PUT /api/frame",
  "DELETE /api/frame",
  "POST /api/open",
  "POST /api/selection",
  "POST /api/review",
  "POST /api/build",
]);

/**
 * A step's name from the API call that made it, in plain words: what the
 * menu says after "Undo". An op not in the table is "change"; null when the
 * call is not a step.
 */
export function labelFor(
  tool: string,
  body: Record<string, unknown>,
): string | null {
  if (NOT_STEPS.has(tool)) return null;
  if (tool === "POST /api/element") {
    return ELEMENT_OPS[String(body.op)] ?? "change";
  }
  if (tool === "PUT /api/page") return "copy of a page";
  if (tool === "POST /api/compare") return "use of a draft";
  if (tool === "POST /api/new-page") return "new page";
  if (tool === "DELETE /api/posts") return "delete of an article";
  if (tool.endsWith("/api/posts")) return "article";
  if (tool === "POST /api/file") return "source edit";
  if (tool.endsWith("/api/tokens")) return "design change";
  return "change";
}
