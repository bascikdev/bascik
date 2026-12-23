/**
 * Undo and redo for the changes a person makes in the studio (Edit, Undo).
 *
 * The rules:
 * - A step is one change made through the studio's own API (a text typed on
 *   the page, a block moved, a page added, an article saved or deleted): every project
 *   file it wrote, with the text it held before and the text written
 *   (null for a file that was new, or deleted). Steps are kept in the
 *   studio's server, newest last, at most MAX_STEPS; they end when the
 *   studio stops.
 * - Where frames sit on the canvas (`studio.json`) is not a step: undo takes
 *   back changes to the site, not the arrangement of the canvas.
 * - Changes an agent makes over MCP run in another process and are not
 *   steps. They are never overwritten: undo puts a file back only when it
 *   still holds exactly what the step wrote. When someone else changed any
 *   file of the step since (an agent, an editor), nothing is undone, the
 *   step is dropped, and the error says which file.
 * - An undo happens whole or changes nothing (`putFiles`): every new text is
 *   written beside its file before the first file is replaced, and a file
 *   replaced before a later one fails is put back (one that cannot be is
 *   named in the error). At most an empty folder made for a file stays. The
 *   step stays, so the same undo works once the cause is gone.
 * - Redo is the same in the other direction. A new step clears what could
 *   be redone, as in every editor.
 * - Undo takes back the newest change begun before it was pressed. It waits
 *   for the changes in progress at that moment, whose save hooks may still
 *   be running, and never for one begun later. When a later one has already
 *   written the same file, nothing is undone and both steps stay: the next
 *   undo takes back the later one. A change that ends without having
 *   written anything (it was refused) is no step, so an undo that waited for
 *   it takes back the change before it; Redo makes that one again.
 * - Steps are in the order their first file was written, not the order they
 *   finished: a slow save hook does not make a change newer. But a step that
 *   wrote over a file of another always comes after it, whichever began
 *   first, or the other's undo would find its file changed. Two changes that
 *   each wrote over the other cannot be taken back one at a time: they
 *   become one step, with any step between them.
 * - Undo and redo themselves are not steps (they move one between the two
 *   lists). One runs at a time, in the order pressed. A step undone while a
 *   newer change was made cannot be redone.
 * - Nothing waits for ever. An undo waits only for what began before it; a
 *   change waits for an undo only while its files are put back, not for its
 *   save hook; and a save hook is given up on after SAVE_HOOK_MS (saves.ts),
 *   even one that itself asks for an undo.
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
 * What the writes did to each file: its first `before` and last `after`. A
 * file left as it was is not in it. One that somebody else wrote between two
 * of the writes is in it twice, which `putFiles` refuses. O(writes).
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
  return files.filter((file) => file.before !== file.after);
}

/**
 * Put a step among the others, by the rule on their order above.
 * O(the writes of all steps).
 */
function place(steps: Step[], step: Step): void {
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  for (const { path, at } of step.files) {
    if (!first.has(path)) first.set(path, at);
    last.set(path, at);
  }
  // After every step it wrote over, and before every step that wrote over it.
  const lowest =
    steps.findLastIndex((each) =>
      each.files.some(({ path, at }) => at < (last.get(path) ?? 0)),
    ) + 1;
  const over = steps.findIndex((each) =>
    each.files.some(({ path, at }) => at > (first.get(path) ?? Infinity)),
  );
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
    label: [...new Set(joined.map((each) => each.label))].join(" and "),
    files: joined.flatMap((each) => each.files).sort((a, b) => a.at - b.at),
    begun: Math.min(...joined.map((each) => each.begun)),
  });
}

/**
 * Make every file hold its `after` where it holds its `before`, or change
 * nothing: all are looked at, then all new texts are written beside their
 * files, then each is put in place. A file that already holds its `after` is
 * skipped, and one listed twice counts as changed by someone else (`merged`).
 * The caller tells the save hook of `written`. `done` is the word for what is
 * being done. O(files).
 */
export function putFiles(
  root: string,
  files: readonly FileChange[],
  done: "undone" | "redone",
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
          if (held === file.after) continue;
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
      for (const file of written.reverse()) {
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
  );
}

export class History {
  done: Step[] = [];
  undone: Step[] = [];
  #count = 0;
  /** The changes in progress, each with a promise of its end. */
  #changing = new Map<Step, Promise<void>>();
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

  /** The canvas's own file is left out. */
  #wrote(step: Step, file: FileChange): void {
    if (basename(file.path) === CANVAS_FILE) return;
    step.files.push({ ...file, at: ++this.#count });
  }

  /** A step that wrote nothing, or wrote back what was there, is not kept. */
  #keep(step: Step): void {
    if (merged(step.files).length === 0) return;
    this.#place(step);
    this.undone = [];
  }

  #place(step: Step): void {
    place(this.done, step);
    if (this.done.length > MAX_STEPS) this.done.shift();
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
    const keep = (list: "undo" | "redo"): void => {
      if (list === "undo") this.#place(step);
      else if (this.done.every((each) => each.begun <= pressed)) {
        this.undone.push(step);
      }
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
    const { written, problem, changed } = await putFiles(
      root,
      files,
      direction === "undo" ? "undone" : "redone",
    );
    const byNewerChange = [...this.done, ...this.#changing.keys()].some(
      (each) =>
        each.files.some(({ path, at }) => path === changed && at > pressed),
    );
    if (problem === null) keep(direction === "undo" ? "redo" : "undo");
    else if (changed === null || byNewerChange) keep(direction);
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
