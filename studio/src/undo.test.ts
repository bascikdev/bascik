import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  type FileChange,
  History,
  labelFor,
  MAX_STEPS,
  putFiles,
} from "./undo.ts";

let root: string;
const at = (name: string) => join(root, name);
const text = (name: string) => readFile(at(name), "utf8");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "studio-undo-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("nothing to undo or redo at first, and saying so", async () => {
  const history = new History();
  expect(history.state()).toEqual({ undo: null, redo: null });
  await expect(history.undo(root)).rejects.toThrow("There is nothing to undo.");
  await expect(history.redo(root)).rejects.toThrow("There is nothing to redo.");
});

test("undo puts a file back and redo writes it again", async () => {
  const history = new History();
  await writeFile(at("a.html"), "two");
  history.record("text change", [
    { path: at("a.html"), before: "one", after: "two" },
  ]);
  expect(history.state()).toEqual({ undo: "text change", redo: null });
  expect(await history.undo(root)).toBe("text change");
  expect(await text("a.html")).toBe("one");
  expect(history.state()).toEqual({ undo: null, redo: "text change" });
  expect(await history.redo(root)).toBe("text change");
  expect(await text("a.html")).toBe("two");
  expect(history.state()).toEqual({ undo: "text change", redo: null });
});

test("undoing a new file deletes it; redoing writes it again", async () => {
  const history = new History();
  await writeFile(at("new.html"), "page");
  history.record("new page", [
    { path: at("new.html"), before: null, after: "page" },
  ]);
  await history.undo(root);
  expect(existsSync(at("new.html"))).toBe(false);
  await history.redo(root);
  expect(await text("new.html")).toBe("page");
});

test("a file written twice in one step ends as it began", async () => {
  const history = new History();
  await writeFile(at("a.html"), "three");
  history.record("change", [
    { path: at("a.html"), before: "one", after: "two" },
    { path: at("a.html"), before: "two", after: "three" },
  ]);
  const heard: unknown[] = [];
  await history.undo(root, async (...event) => void heard.push(event));
  expect(await text("a.html")).toBe("one");
  expect(heard).toEqual([[at("a.html"), "three", "one"]]);
});

test("a change made since is never overwritten: nothing is written and the step goes", async () => {
  const history = new History();
  await writeFile(at("a.html"), "two");
  await writeFile(at("b.html"), "B2");
  history.record("move", [
    { path: at("a.html"), before: "one", after: "two" },
    { path: at("b.html"), before: "B1", after: "B2" },
  ]);
  await writeFile(at("b.html"), "the assistant's");
  await expect(history.undo(root)).rejects.toThrow(
    /^Nothing was undone: b\.html has been changed since /,
  );
  expect(await text("a.html")).toBe("two");
  expect(await text("b.html")).toBe("the assistant's");
  expect(history.state()).toEqual({ undo: null, redo: null });
});

test("the canvas's own file and steps that changed nothing are not kept", () => {
  const history = new History();
  history.record("frame", [
    { path: at("studio.json"), before: "{}", after: "{ }" },
  ]);
  history.record("same", [{ path: at("a.html"), before: "x", after: "x" }]);
  expect(history.done).toEqual([]);
});

test("a new step clears what could be redone", async () => {
  const history = new History();
  await writeFile(at("a.html"), "two");
  history.record("first", [
    { path: at("a.html"), before: "one", after: "two" },
  ]);
  await history.undo(root);
  history.record("second", [{ path: at("c.html"), before: null, after: "c" }]);
  expect(history.state()).toEqual({ undo: "second", redo: null });
});

test("at most MAX_STEPS steps are kept, the oldest dropped first", () => {
  const history = new History();
  for (let i = 0; i <= MAX_STEPS; i++) {
    history.record(`step ${i}`, [
      { path: at(`${i}.html`), before: null, after: "x" },
    ]);
  }
  expect(history.done).toHaveLength(MAX_STEPS);
  expect(history.done[0]!.label).toBe("step 1");
});

test("the save hook hears each file undo writes", async () => {
  const history = new History();
  await writeFile(at("a.html"), "two");
  history.record("text change", [
    { path: at("a.html"), before: "one", after: "two" },
  ]);
  const heard: unknown[] = [];
  await history.undo(root, async (...event) => {
    heard.push(event);
  });
  expect(heard).toEqual([[at("a.html"), "two", "one"]]);
});

test("labels name the change in plain words", () => {
  expect(labelFor("POST /api/element", { op: "text" })).toBe("text change");
  expect(labelFor("POST /api/element", { op: "step" })).toBe("move");
  expect(labelFor("POST /api/element", { op: "remove" })).toBe("delete");
  expect(labelFor("POST /api/element", { op: "duplicate" })).toBe("copy");
  expect(labelFor("POST /api/element", { op: "something new" })).toBe("change");
  expect(labelFor("POST /api/new-page", {})).toBe("new page");
  expect(labelFor("PUT /api/page", {})).toBe("copy of a page");
  expect(labelFor("POST /api/build", {})).toBeNull();
  expect(labelFor("POST /api/frame", {})).toBeNull();
  expect(labelFor("POST /api/posts", {})).toBe("article");
  expect(labelFor("DELETE /api/posts", {})).toBe("delete of an article");
});

// The panel promises "To bring it back, choose Edit, Undo", so a step made
// while an undo or a redo is still at work must be the next one undone.
test.each([
  ["undo", "writing"],
  ["undo", "telling"],
  ["redo", "writing"],
  ["redo", "telling"],
] as const)(
  "an article deleted during an %s (%s) is brought back by the next undo",
  async (direction, when) => {
    const history = new History();
    await writeFile(at("a.html"), "two");
    await writeFile(at("ink.md"), "Words");
    history.record("older", [
      { path: at("old.html"), before: null, after: "old" },
    ]);
    history.record("text change", [
      { path: at("a.html"), before: "one", after: "two" },
    ]);
    if (direction === "redo") await history.undo(root);
    const remove = async () => {
      await rm(at("ink.md"));
      history.record("delete of an article", [
        { path: at("ink.md"), before: "Words", after: null },
      ]);
    };
    // While its files are written, and while the save hook hears of them.
    if (when === "writing") {
      const running = history[direction](root);
      await Promise.resolve();
      await Promise.all([running, remove()]);
    } else await history[direction](root, remove);
    expect(history.done.map((step) => step.label)).toEqual(
      direction === "undo"
        ? ["older", "delete of an article"]
        : ["older", "text change", "delete of an article"],
    );
    expect(history.state().redo).toBeNull();
    expect(await history.undo(root)).toBe("delete of an article");
    expect(await text("ink.md")).toBe("Words");
  },
);

test("a step whose files could not be written stays, and a newer one stays newest", async () => {
  const history = new History();
  await writeFile(at("a.html"), "two");
  history.record("text change", [
    { path: at("a.html"), before: "one", after: "two" },
  ]);
  await chmod(root, 0o500);
  const undone = history.undo(root);
  await Promise.resolve();
  history.record("newer", [
    { path: at("b.html"), before: "one", after: "two" },
  ]);
  await expect(undone).rejects.toThrow(
    /^Nothing was undone: a\.html could not be written \(no permission\)\.$/,
  );
  await chmod(root, 0o700);
  expect(history.done.map((step) => step.label)).toEqual([
    "text change",
    "newer",
  ]);
});

test("undone files whose save hook fails can still be redone", async () => {
  const history = new History();
  await writeFile(at("a.html"), "two");
  history.record("text change", [
    { path: at("a.html"), before: "one", after: "two" },
  ]);
  await expect(
    history.undo(root, () => Promise.reject(new Error("Not saved."))),
  ).rejects.toThrow("Not saved.");
  expect(await text("a.html")).toBe("one");
  expect(history.state()).toEqual({ undo: null, redo: "text change" });
});

/** src/pages/index.html, and about/index.html in a folder of its own: one
    step wrote both, about first, so undo writes Home first. */
async function twoPages(): Promise<{ home: string; about: string }> {
  const home = at("src/pages/index.html");
  const about = at("src/pages/about/index.html");
  await mkdir(at("src/pages/about"), { recursive: true });
  await writeFile(home, "two");
  await writeFile(about, "two");
  return { home, about };
}

test.each(["undo", "redo"] as const)(
  "an %s changes nothing when one of its files cannot be written, and works once it can",
  async (direction) => {
    const { home, about } = await twoPages();
    const history = new History();
    history.record("move", [
      {
        path: direction === "undo" ? about : home,
        before: "one",
        after: "two",
      },
      {
        path: direction === "undo" ? home : about,
        before: "one",
        after: "two",
      },
    ]);
    if (direction === "redo") await history.undo(root);
    const [now, then] = direction === "undo" ? ["two", "one"] : ["one", "two"];
    const folder = at("src/pages/about");
    await chmod(folder, 0o500);
    try {
      await expect(history[direction](root)).rejects.toThrow(
        `Nothing was ${direction === "undo" ? "undone" : "redone"}: About could not be written (no permission).`,
      );
    } finally {
      await chmod(folder, 0o700);
    }
    expect(await readFile(home, "utf8")).toBe(now);
    expect(await readFile(about, "utf8")).toBe(now);
    expect(await readdir(at("src/pages"))).toEqual(["about", "index.html"]);
    expect(await readdir(folder)).toEqual(["index.html"]);

    expect(await history[direction](root)).toBe("move");
    expect(await readFile(home, "utf8")).toBe(then);
    expect(await readFile(about, "utf8")).toBe(then);
  },
);

test("the page that could not be written is named as the person knows it", async () => {
  const { home } = await twoPages();
  const history = new History();
  history.record("text change", [{ path: home, before: "one", after: "two" }]);
  await chmod(at("src/pages"), 0o500);
  try {
    await expect(history.undo(root)).rejects.toThrow(
      /^Nothing was undone: Home could not be written \(no permission\)\.$/,
    );
  } finally {
    await chmod(at("src/pages"), 0o700);
  }
});

test("a file in a folder that cannot be written is not deleted, and no other file changes", async () => {
  const { home, about } = await twoPages();
  const history = new History();
  history.record("new page", [
    { path: about, before: null, after: "two" },
    { path: home, before: "one", after: "two" },
  ]);
  await chmod(at("src/pages/about"), 0o500);
  try {
    await expect(history.undo(root)).rejects.toThrow(
      "Nothing was undone: About could not be deleted (no permission).",
    );
  } finally {
    await chmod(at("src/pages/about"), 0o700);
  }
  expect(await readFile(home, "utf8")).toBe("two");
  expect(await readFile(about, "utf8")).toBe("two");
});

test("a file that cannot be read is not called changed, and its step stays", async () => {
  const history = new History();
  await writeFile(at("a.html"), "two");
  history.record("text change", [
    { path: at("a.html"), before: "one", after: "two" },
  ]);
  await chmod(at("a.html"), 0o000);
  await expect(history.undo(root)).rejects.toThrow(
    "Nothing was undone: a.html could not be read (no permission).",
  );
  await chmod(at("a.html"), 0o600);
  expect(await history.undo(root)).toBe("text change");
});

test("a file that already holds the wanted text is skipped, and the save hook does not hear of it", async () => {
  const history = new History();
  await writeFile(at("a.html"), "one");
  await writeFile(at("b.html"), "two");
  history.record("move", [
    { path: at("a.html"), before: "one", after: "two" },
    { path: at("b.html"), before: "one", after: "two" },
  ]);
  const heard: string[] = [];
  await history.undo(root, async (path) => void heard.push(path));
  expect(await text("b.html")).toBe("one");
  expect(heard).toEqual([at("b.html")]);
});

test("at most MAX_STEPS steps are kept when a step goes back in", async () => {
  const history = new History();
  for (let i = 0; i < MAX_STEPS; i++) {
    await writeFile(at(`${i}.html`), "x");
    history.record(`step ${i}`, [
      { path: at(`${i}.html`), before: null, after: "x" },
    ]);
  }
  await history.undo(root);
  // "newer" is made once the redo has begun, so the step goes in before it.
  const redone = history.redo(root);
  while (history.undone.length > 0) await Promise.resolve();
  history.record("newer", [{ path: at("n.html"), before: null, after: "n" }]);
  await redone;
  history.record("newest", [{ path: at("m.html"), before: null, after: "m" }]);
  expect(history.done).toHaveLength(MAX_STEPS);
  expect(history.done.slice(-3).map((step) => step.label)).toEqual([
    `step ${MAX_STEPS - 1}`,
    "newer",
    "newest",
  ]);
});

test("two jobs that want the same files in opposite orders both finish", async () => {
  await writeFile(at("a.html"), "1");
  await writeFile(at("b.html"), "1");
  const change = (name: string, before: string, after: string) => ({
    path: at(name),
    before,
    after,
  });
  const [first, second] = await Promise.all([
    putFiles(
      root,
      [change("a.html", "1", "2"), change("b.html", "1", "2")],
      "undone",
    ),
    putFiles(
      root,
      [change("b.html", "2", "3"), change("a.html", "2", "3")],
      "undone",
    ),
  ]);
  expect([first.problem, second.problem]).toEqual([null, null]);
  expect([await text("a.html"), await text("b.html")]).toEqual(["3", "3"]);
});

/**
 * Changes at the same time: each word is one write, the change's number and
 * the file ("2x"). A change begins with its first write and ends after its
 * last, or in the order `ends` names.
 */
async function overlapping(script: string, ends = ""): Promise<History> {
  const history = new History();
  const writes = script.split(" ");
  const running = new Map<
    string,
    { write: (file: string) => Promise<void>; end: () => Promise<void> }
  >();
  const begin = async (change: string) => {
    const [begun, ended] = [gate(), gate()];
    const finished = history.change(change, async (onWritten) => {
      running.set(change, {
        write: async (file) => {
          const before = await text(file).catch(() => null);
          const after = `${before ?? ""}${change}`;
          await writeFile(at(file), after);
          onWritten({ path: at(file), before, after });
        },
        end: async () => {
          ended.open();
          await finished;
        },
      });
      begun.open();
      await ended.closed;
    });
    await begun.closed;
  };
  for (const [index, [change, file]] of writes.entries()) {
    if (!running.has(change!)) await begin(change!);
    await running.get(change!)!.write(file!);
    const more = writes.slice(index + 1).some((each) => each[0] === change);
    if (!ends && !more) await running.get(change!)!.end();
  }
  for (const change of ends) await running.get(change)!.end();
  return history;
}
/** A promise and what ends it. */
function gate() {
  let open = (): void => undefined;
  const closed = new Promise<void>((resolve) => (open = resolve));
  return { closed, open };
}
const held = async () =>
  Promise.all(["x", "y"].map((file) => text(file).catch(() => null)));

test.each([
  ["a slow change that later writes over a quicker one", "1x 2y 1y", "", "1,2"],
  [
    "a slow change that wrote first and goes on elsewhere",
    "1x 2x 1y",
    "",
    "2,1",
  ],
  ["changes that end in another order", "1x 2x 3x", "312", "3,2,1"],
  ["two that wrote over each other's file", "1x 2x 2y 1y", "", "1 and 2"],
  ["one that wrote before and after the other", "1x 2x 1x", "", "1 and 2"],
  [
    "two such, with a later one on the same file",
    "1x 2x 1x 3x",
    "",
    "3,1 and 2",
  ],
])(
  "every step can be undone and redone: %s",
  async (_, script, ends, undone) => {
    const history = await overlapping(script, ends);
    const last = await held();
    const labels: string[] = [];
    while (history.state().undo !== null) {
      const offered = history.state().undo;
      labels.push(await history.undo(root));
      expect(labels.at(-1)).toBe(offered);
    }
    expect(labels.join()).toBe(undone);
    expect(await held()).toEqual([null, null]);
    while (history.state().redo !== null) await history.redo(root);
    expect(await held()).toEqual(last);
  },
);

test("a file someone else wrote between two writes of one step is left as it is", async () => {
  const history = new History();
  await writeFile(at("a.html"), "three");
  history.record("change", [
    { path: at("a.html"), before: "one", after: "two" },
    { path: at("a.html"), before: "theirs", after: "three" },
  ]);
  await expect(history.undo(root)).rejects.toThrow(
    /^Nothing was undone: a\.html has been changed since /,
  );
  expect(await text("a.html")).toBe("three");
});

test("a reason with no plain words of its own still says what refused it", async () => {
  const history = new History();
  await writeFile(at("folder"), "a file where the folder was");
  history.record("text change", [
    { path: at("folder/a.html"), before: "one", after: "two" },
  ]);
  await expect(history.undo(root)).rejects.toThrow(
    /^Nothing was undone: folder\/a\.html could not be read \(the disk refused it, error ENOTDIR\)\.$/,
  );
});

test("a step is kept when the change that wrote over it joins an older step meanwhile", async () => {
  const history = new History();
  const write = async (
    onWritten: (file: FileChange) => void,
    name: string,
    after: string,
  ) => {
    const before = await text(name).catch(() => null);
    await writeFile(at(name), after);
    onWritten({ path: at(name), before, after });
  };
  const [firstGoesOn, laterEnds] = [gate(), gate()];
  const [firstWrote, laterWrote] = [gate(), gate()];
  const first = history.change("first", async (onWritten) => {
    await write(onWritten, "y", "1");
    firstWrote.open();
    await firstGoesOn.closed;
    await write(onWritten, "y", "1 again");
  });
  await firstWrote.closed;
  await history.change("meant", (onWritten) => write(onWritten, "x", "2"));
  const refused = expect(history.undo(root)).rejects.toThrow(
    "Nothing was undone: x has been changed since",
  );
  const later = history.change("later", async (onWritten) => {
    await write(onWritten, "y", "3");
    await write(onWritten, "x", "3");
    laterWrote.open();
    await laterEnds.closed;
  });
  await laterWrote.closed;
  firstGoesOn.open();
  await first;
  // The undo has taken "meant" off the list and is reading its file.
  while (history.done.length > 1) await Promise.resolve();
  laterEnds.open();
  await Promise.all([later, refused]);
  expect(await history.undo(root)).toBe("first and later");
  expect(await held()).toEqual(["2", null]);
  expect(await history.undo(root)).toBe("meant");
  expect(await held()).toEqual([null, null]);
});
