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
 *   still holds exactly what the step wrote. When any file of the step
 *   changed since (an agent, an editor, another tab), nothing is written,
 *   the step is dropped, and the error says which file and why, so a
 *   change of someone else's is never lost to an undo. The studio's own
 *   saves wait while the files are looked at and changed; should another
 *   process save one in that moment, that file is left alone and the error
 *   says whether files before it were already changed.
 * - Redo is the same in the other direction. A new step clears what could
 *   be redone, as in every editor.
 * - Undo and redo themselves are not steps (they move one between the two
 *   lists). One runs at a time.
 * - A change can be made while one runs. Its step is the newest, so the next
 *   undo takes it back: a step redone goes in before it, and a step undone
 *   cannot be redone, as after any new step.
 */
import { basename, relative, sep } from "node:path";
import { changeIfHolds, inTurns, textOf } from "./project.ts";

/** One file a step wrote. */
export interface FileChange {
  /** Absolute. */
  path: string;
  before: string | null;
  after: string | null;
}

export interface Step {
  /** What it was, in plain words, for "Undo typing", "Redo move". */
  label: string;
  files: FileChange[];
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

export class History {
  done: Step[] = [];
  undone: Step[] = [];
  #busy: Promise<unknown> = Promise.resolve();

  /**
   * Keep a step. The files are merged per path (first `before`, last
   * `after`), the canvas's file is left out, and a step that wrote nothing
   * (or wrote back what was there) is not kept.
   */
  record(label: string, files: readonly FileChange[]): void {
    const merged = new Map<string, FileChange>();
    for (const file of files) {
      if (basename(file.path) === CANVAS_FILE) continue;
      const known = merged.get(file.path);
      merged.set(
        file.path,
        known ? { ...known, after: file.after } : { ...file },
      );
    }
    const kept = [...merged.values()].filter(
      (file) => file.before !== file.after,
    );
    if (kept.length === 0) return;
    this.done.push({ label, files: kept });
    if (this.done.length > MAX_STEPS) this.done.shift();
    this.undone = [];
  }

  state(): HistoryState {
    return {
      undo: this.done.at(-1)?.label ?? null,
      redo: this.undone.at(-1)?.label ?? null,
    };
  }

  /** Take back the newest step. Answers its label. */
  undo(root: string, onWrite?: OnWrite): Promise<string> {
    return this.#run(() => this.#apply("undo", root, onWrite));
  }

  /** Make again the step undone last. Answers its label. */
  redo(root: string, onWrite?: OnWrite): Promise<string> {
    return this.#run(() => this.#apply("redo", root, onWrite));
  }

  #run<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#busy.then(job);
    this.#busy = run.catch(() => undefined);
    return run;
  }

  async #apply(
    direction: "undo" | "redo",
    root: string,
    onWrite?: OnWrite,
  ): Promise<string> {
    const from = direction === "undo" ? this.done : this.undone;
    // Off its list before anything is awaited: a step recorded meanwhile
    // must never be the one taken off.
    const step = from.pop();
    if (!step) {
      throw new Error(
        direction === "undo"
          ? "There is nothing to undo."
          : "There is nothing to redo.",
      );
    }
    const newest = this.done.at(-1);
    const keep = (kept: "undo" | "redo"): void => {
      if (kept === "undo") {
        this.done.splice(this.done.lastIndexOf(newest!) + 1, 0, step);
      } else if (this.done.at(-1) === newest) this.undone.push(step);
    };
    // Each file must hold what this direction expects to find, or nothing
    // is written: a change made since is someone's work.
    const expect = (file: FileChange) =>
      direction === "undo" ? file.after : file.before;
    const put = (file: FileChange) =>
      direction === "undo" ? file.before : file.after;
    const changed = (file: FileChange, some: boolean): Error => {
      dropped = true;
      const name = relative(root, file.path).split(sep).join("/");
      const done = direction === "undo" ? "undone" : "redone";
      return new Error(
        `${name} changed after that (by your assistant, an editor or another window), so it was left as it is. ${some ? `The rest was only partly ${done}.` : `Nothing was ${done}.`}`,
      );
    };
    // Last written first, so a file written twice ends as it began.
    const order = direction === "undo" ? [...step.files].reverse() : step.files;
    const written: FileChange[] = [];
    let dropped = false;
    try {
      await inTurns(
        order.map((file) => file.path),
        async () => {
          for (const file of step.files) {
            if ((await textOf(file.path)) !== expect(file)) {
              throw changed(file, false);
            }
          }
          for (const file of order) {
            if (!(await changeIfHolds(file.path, expect(file), put(file)))) {
              throw changed(file, written.length > 0);
            }
            written.push(file);
          }
        },
      );
      keep(direction === "undo" ? "redo" : "undo");
    } catch (error) {
      if (!dropped) keep(direction);
      throw error;
    } finally {
      for (const file of written) {
        await onWrite?.(file.path, expect(file), put(file));
      }
    }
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

/**
 * A step's name from the API call that made it, in plain words: what the
 * menu says after "Undo". An op not in the table is "change".
 */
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

export function labelFor(tool: string, body: Record<string, unknown>): string {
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
