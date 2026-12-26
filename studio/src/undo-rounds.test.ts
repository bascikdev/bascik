/**
 * Undo under random use: rounds of overlapping changes, some failing part
 * way, with Undo and Redo pressed among them. After each round, every Redo on
 * offer works, undoing everything gives the start and redoing it gives the
 * end. A round is decided by its seed, which a failure names: UNDO_SEED=17
 * runs that one alone.
 */
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { deletePage, type Project, textOf } from "./project.ts";
import { withSaves } from "./saves.ts";
import { overwritePage, testProject } from "./test-project.ts";
import { type FileChange, History } from "./undo.ts";

const PAGES = ["x.html", "y.html", "z.html"];
const ROUNDS = 300;
const ACTIONS = 24;

/** Numbers from 0 up to 1, the same ones for the same seed (mulberry32). */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** A change in progress. Its writes are made one after another. */
interface Open {
  label: string;
  onWritten: (file: FileChange) => void;
  writes: Promise<unknown>;
  end: (error?: Error) => void;
  ended: Promise<unknown>;
}

/** Play one round. Answers what went wrong, with what was done; "" if nothing. */
async function round(project: Project, seed: number): Promise<string> {
  const random = randomFrom(seed);
  const below = (count: number) => Math.floor(random() * count);
  const log: string[] = [];
  const problems: string[] = [];
  const history = new History();
  const file = (page: string) => join(project.pagesDir, page);
  const texts = () => Promise.all(PAGES.map((page) => textOf(file(page))));

  // Few texts, so a page often returns to one it held; or never the same one.
  const few = random() < 0.7;
  let written = 0;
  const newText = () => (few ? `text ${below(3)}` : `text ${++written}`);
  for (const page of PAGES) {
    await rm(file(page), { force: true });
    if (random() < 0.6) await writeFile(file(page), newText());
  }
  const start = await texts();

  const open: Open[] = [];
  const running: Promise<unknown>[] = [];
  let begun = 0;
  const begin = () => {
    const label = `change ${++begun}`;
    let onWritten!: Open["onWritten"];
    let end!: Open["end"];
    const ended = history
      .change(label, (hear) => {
        onWritten = hear;
        return new Promise<void>((resolve, reject) => {
          end = (error) => (error ? reject(error) : resolve());
        });
      })
      .catch(() => undefined);
    open.push({ label, onWritten, writes: Promise.resolve(), end, ended });
    log.push(`${label} begins`);
  };
  const write = (change: Open) => {
    const page = PAGES[below(PAGES.length)]!;
    const text = random() < 0.2 ? null : newText();
    log.push(`${change.label}: ${page} = ${text}`);
    const run = () =>
      text === null
        ? deletePage(project, page)
        : overwritePage(project, page, text);
    // Refused when the page is not there, or goes at that very moment.
    change.writes = change.writes
      .then(() => withSaves("test", undefined, run, change.onWritten))
      .catch(({ message }: Error) => log.push(`refused: ${message}`));
    return change.writes;
  };
  const end = (change: Open) => {
    open.splice(open.indexOf(change), 1);
    const error = random() < 0.2 ? new Error("Part way.") : undefined;
    log.push(`${change.label} ${error ? "fails" : "ends"}`);
    return change.writes.then(() => {
      change.end(error);
      return change.ended;
    });
  };
  const press = (direction: "undo" | "redo") => {
    log.push(`${direction} pressed`);
    const before = begun;
    return history[direction](project.root).then(
      (label) => log.push(`${direction}: ${label}`),
      ({ message }: Error) => {
        log.push(`${direction}: ${message}`);
        const newer = begun > before && message.includes("changed since");
        if (!newer && !message.startsWith("There is nothing to")) {
          problems.push(`refused with no newer change: ${message}`);
        }
      },
    );
  };

  for (let action = 0; action < ACTIONS; action++) {
    const kind = random();
    if (open.length === 0 || (kind < 0.15 && open.length < 3)) begin();
    const change = open[below(open.length)]!;
    if (kind >= 0.3 && kind < 0.45) {
      // It waits for the changes in progress, so the round goes on.
      running.push(press(random() < 0.75 ? "undo" : "redo"));
    } else {
      const done = kind < 0.75 ? write(change) : end(change);
      running.push(done);
      if (random() < 0.7) await done;
    }
  }
  while (open.length > 0) running.push(end(open[0]!));
  await Promise.all(running);

  // At most one for each change begun, so a Redo offered for ever ends too.
  for (let left = begun; left > 0 && history.state().redo !== null; left--) {
    const offered = history.state().redo;
    const label = await history
      .redo(project.root)
      .catch(({ message }: Error) => message);
    if (label !== offered) problems.push(`redo of ${offered}: ${label}`);
  }
  const last = await texts();
  let undone = 0;
  for (let left = history.done.length; left > 0; left--) {
    const offered = history.state().undo;
    const label = await history
      .undo(project.root)
      .catch(({ message }: Error) => message);
    if (label !== offered) problems.push(`undo of ${offered}: ${label}`);
    undone++;
  }
  const first = await texts();
  if (`${first}` !== `${start}`) {
    problems.push(`all undone: ${first}; the start was ${start}`);
  }
  for (; undone > 0; undone--) {
    await history
      .redo(project.root)
      .catch(({ message }: Error) => problems.push(`redo: ${message}`));
  }
  const again = await texts();
  if (`${again}` !== `${last}`) {
    problems.push(`all redone: ${again}; the end was ${last}`);
  }
  return problems.length > 0
    ? [`seed ${seed}`, ...problems, ...log].join("\n  ")
    : "";
}

test("whatever is changed, undone and redone at once, everything can be taken back and made again", async () => {
  const project = testProject();
  const only = Number(process.env.UNDO_SEED ?? 0);
  const failed: string[] = [];
  for (let seed = only || 1; seed <= (only || ROUNDS); seed++) {
    const problem = await round(project, seed);
    if (problem) failed.push(problem);
  }
  expect(
    failed.length,
    `${failed.length} rounds failed. The first:\n${failed[0]}\nThe seeds: ${failed.map((each) => /\d+/.exec(each)).join()}`,
  ).toBe(0);
}, 60_000);
