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
  expect(labelFor("POST /api/element", { op: "words" })).toBe("text change");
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

/** Begin a change that writes and ends when told to. */
function begin(history: History, label: string) {
  let onWritten!: (file: FileChange) => void;
  let finish!: () => void;
  const ended = history.change(label, (hear) => {
    onWritten = hear;
    return new Promise<void>((resolve) => (finish = resolve));
  });
  return {
    write: async (name: string, after: string) => {
      const before = await text(name).catch(() => null);
      await writeFile(at(name), after);
      onWritten({ path: at(name), before, after });
    },
    end: () => {
      finish();
      return ended;
    },
  };
}
/** One whole change of one file. */
async function change(
  history: History,
  label: string,
  name: string,
  after: string,
): Promise<void> {
  const { write, end } = begin(history, label);
  await write(name, after);
  await end();
}

/**
 * Changes at the same time: each word is one write, the change's number and
 * the file ("2x"). A change begins with its first write and ends after its
 * last, or in the order `ends` names. Its label is its number, or its place
 * in `labels`.
 */
async function overlapping(
  script: string,
  ends = "",
  labels: string[] = [],
): Promise<History> {
  const history = new History();
  const writes = script.split(" ");
  const running = new Map<string, ReturnType<typeof begin>>();
  for (const [index, [number, file]] of writes.entries()) {
    if (!running.has(number!)) {
      const label = labels[Number(number) - 1] ?? number!;
      running.set(number!, begin(history, label));
    }
    const before = await text(file!).catch(() => "");
    await running.get(number!)!.write(file!, `${before}${number}`);
    const more = writes.slice(index + 1).some((each) => each[0] === number);
    if (!ends && !more) await running.get(number!)!.end();
  }
  for (const number of ends) await running.get(number)!.end();
  return history;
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
  const first = begin(history, "first");
  await first.write("y", "1");
  await change(history, "meant", "x", "2");
  const refused = expect(history.undo(root)).rejects.toThrow(
    "Nothing was undone: x has been changed since",
  );
  const later = begin(history, "later");
  await later.write("y", "3");
  await later.write("x", "3");
  await first.write("y", "1 again");
  await first.end();
  // The undo has taken "meant" off the list and is reading its file.
  while (history.done.length > 1) await Promise.resolve();
  await Promise.all([later.end(), refused]);
  expect(await history.undo(root)).toBe("first and later");
  expect(await held()).toEqual(["2", null]);
  expect(await history.undo(root)).toBe("meant");
  expect(await held()).toEqual([null, null]);
});

// The text alone cannot tell that a file changed since: a newer change may
// have written the very text the undo wants.
test.each([
  ["a switch set on, then off", "off", ["on"], "off"],
  ["red, blue, green, then blue", "red", ["blue", "green"], "blue"],
])(
  "an undo that waited says so when a newer change wrote the text it wants: %s",
  async (_, start, texts, newer) => {
    const history = new History();
    await writeFile(at("x"), start);
    const slow = begin(history, "slow");
    await slow.write("y", "slow");
    for (const each of texts) await change(history, `to ${each}`, "x", each);
    const refused = expect(history.undo(root)).rejects.toThrow(
      "Nothing was undone: x has been changed since (by a newer change,",
    );
    await change(history, "newer", "x", newer);
    await Promise.all([slow.end(), refused]);
    expect(await text("x")).toBe(newer);

    expect(await history.undo(root)).toBe("newer");
    expect(await text("x")).toBe(texts.at(-1));
    while (history.state().undo !== null) await history.undo(root);
    expect(await held()).toEqual([start, null]);
    while (history.state().redo !== null) await history.redo(root);
    expect(await held()).toEqual([newer, "slow"]);
  },
);

test("a redo says so when a newer change wrote the text it wants", async () => {
  const history = new History();
  await writeFile(at("x"), "off");
  await change(history, "older", "x", "on");
  const newer: ReturnType<typeof begin>[] = [];
  const undone = history.undo(root, async () => {
    newer.push(begin(history, "newer"));
    await newer[0]!.write("x", "on");
  });
  const refused = expect(history.redo(root)).rejects.toThrow(
    "Nothing was redone: x has been changed since",
  );
  await Promise.all([undone, refused]);
  await newer[0]!.end();
  expect(history.state()).toEqual({ undo: "newer", redo: null });
  await history.undo(root);
  expect(await text("x")).toBe("off");
});

test("a write after Undo was pressed, by a change begun before it, is no newer change", async () => {
  const history = new History();
  const older = begin(history, "older");
  const newest = begin(history, "newest");
  const undone = history.undo(root);
  await older.write("x", "1");
  await newest.write("x", "2");
  await Promise.all([older.end(), newest.end()]);
  expect(await undone).toBe("newest");
  expect(await text("x")).toBe("1");
});

test("a step goes when someone outside changed a file that only older steps wrote too", async () => {
  const history = new History();
  await change(history, "older", "x", "1");
  await change(history, "newest", "x", "2");
  await writeFile(at("x"), "the assistant's");
  await expect(history.undo(root)).rejects.toThrow("Nothing was undone: x has");
  expect(history.done.map((step) => step.label)).toEqual(["older"]);
});

test("a file a step left as it was counts when a newer change wrote it", async () => {
  const history = new History();
  await writeFile(at("x"), "a");
  const first = begin(history, "first");
  await first.write("x", "b");
  await first.write("y", "1");
  const refused = expect(history.undo(root)).rejects.toThrow(
    "Nothing was undone: x has been changed since",
  );
  const second = begin(history, "second");
  await second.write("x", "c");
  await second.write("x", "b");
  await first.write("x", "a");
  await Promise.all([first.end(), refused]);
  await second.write("x", "c");
  await second.end();
  expect(await history.undo(root)).toBe("first and second");
  expect(await held()).toEqual(["a", null]);
});

test("a change that brought its file back is one step with the change made between", async () => {
  const history = new History();
  await writeFile(at("x"), "a");
  const first = begin(history, "first");
  const second = begin(history, "second");
  await first.write("x", "b");
  await second.write("x", "c");
  await second.write("x", "b");
  await first.write("x", "a");
  await first.end();
  await second.write("x", "c");
  await second.end();
  expect(await history.undo(root)).toBe("first and second");
  expect(await text("x")).toBe("a");
});

test("so is one that ends while the other is being undone", async () => {
  const history = new History();
  await writeFile(at("x"), "a");
  const first = begin(history, "first");
  await first.write("x", "b");
  const refused = expect(history.undo(root)).rejects.toThrow(
    "Nothing was undone: x has been changed since",
  );
  const second = begin(history, "second");
  await second.write("x", "c");
  await first.write("x", "b");
  await first.write("x", "c");
  await second.write("x", "b");
  await first.end();
  while (history.done.length > 0) await Promise.resolve();
  await Promise.all([second.end(), refused]);
  expect(await history.undo(root)).toBe("first and second");
  expect(await text("x")).toBe("a");
});

test("writing what was there is no step, and what was undone can still be redone", async () => {
  const history = new History();
  await change(history, "older", "x", "1");
  await change(history, "newest", "y", "1");
  await history.undo(root);
  await change(history, "same", "x", "1");
  expect(history.state()).toEqual({ undo: "older", redo: "newest" });
});

test.each(["a", "c"])(
  "a change that put its file back is no step, but clears what could be redone (the undone step wrote %s)",
  async (wrote) => {
    const history = new History();
    await writeFile(at("x"), "a");
    const second = begin(history, "second");
    const undone = history.undo(root);
    const first = begin(history, "first");
    await first.write("x", "b");
    await second.write("x", wrote);
    await second.end();
    expect(await undone).toBe("second");
    expect(await text("x")).toBe("b");
    await first.write("x", "a");
    await first.end();
    // "second" was made on a text that is no longer there.
    expect(history.state()).toEqual({ undo: null, redo: null });
    expect(await text("x")).toBe("a");
  },
);

test("a change that joins an older step during a redo still clears what could be redone", async () => {
  const history = new History();
  const older = begin(history, "older");
  await older.write("x", "1");
  await change(history, "undone", "y", "1");
  const undone = history.undo(root);
  const redone = history.redo(root);
  const newer = begin(history, "newer");
  await newer.write("x", "2");
  await older.write("x", "3");
  await older.end();
  await undone;
  // The redo is at work now: its step is in neither list.
  while (history.undone.length > 0) await Promise.resolve();
  await newer.write("y", "2");
  await newer.end();
  await expect(redone).rejects.toThrow("Nothing was redone: ");
  expect(history.state()).toEqual({ undo: "older and newer", redo: null });
});

test("undo and redo pressed at once run one at a time, in the order pressed", async () => {
  const history = new History();
  await change(history, "change", "x", "1");
  const pressed = [history.undo(root), history.redo(root), history.undo(root)];
  expect(await Promise.all(pressed)).toEqual(["change", "change", "change"]);
  expect(await held()).toEqual([null, null]);
});

test("a change that joins an older step is taken back with it, though begun after Undo was pressed", async () => {
  const history = new History();
  const first = begin(history, "first");
  await first.write("x", "1");
  const undone = history.undo(root);
  const second = begin(history, "second");
  await second.write("x", "2");
  await second.end();
  await first.write("x", "3");
  await first.end();
  expect(await undone).toBe("first and second");
  expect(await held()).toEqual([null, null]);
});

test("a change in progress is offered only once it has written", async () => {
  const history = new History();
  await change(history, "older", "x", "1");
  await change(history, "newer", "x", "2");
  await history.undo(root);
  const running = begin(history, "running");
  expect(history.state()).toEqual({ undo: "older", redo: "newer" });
  await running.write("y", "1");
  expect(history.state()).toEqual({ undo: "running", redo: null });
  await running.end();
});

test("a file listed twice is left as it is, though each time it holds a text expected", async () => {
  await writeFile(at("a.html"), "one");
  const { written, problem } = await putFiles(
    root,
    [
      { path: at("a.html"), before: "one", after: "two" },
      { path: at("a.html"), before: "theirs", after: "one" },
    ],
    "undone",
  );
  expect(problem).toMatch(
    /^Nothing was undone: a\.html has been changed since /,
  );
  expect(written).toEqual([]);
  expect(await text("a.html")).toBe("one");
});

test("a joined step names each change once, also when it is joined again", async () => {
  const labels = ["use of a draft", "text change", "text change"];
  const history = await overlapping("1x 3y 2x 1x 1y 3y", "", labels);
  expect(history.state().undo).toBe("use of a draft and text change");
  await history.undo(root);
  expect(await held()).toEqual([null, null]);
});

test("a write of the text already there joins no steps", async () => {
  const history = new History();
  const first = begin(history, "first");
  const same = begin(history, "same");
  await first.write("x", "1");
  await same.write("x", "1");
  await first.write("x", "2");
  await Promise.all([same.end(), first.end()]);
  expect(await history.undo(root)).toBe("first");
});

test("a file a step left as it was does not stop its undo when someone outside changed it", async () => {
  const history = new History();
  await writeFile(at("x"), "1");
  await writeFile(at("y"), "1");
  const both = begin(history, "both");
  await both.write("x", "2");
  await both.write("y", "2");
  await both.write("x", "1");
  await both.end();
  await writeFile(at("x"), "the assistant's");
  expect(await history.undo(root)).toBe("both");
  expect(await held()).toEqual(["the assistant's", "1"]);
});

test("a change that brought its file back is no step once the step it was kept for is dropped", async () => {
  const history = new History();
  await writeFile(at("x"), "a");
  const first = begin(history, "first");
  await first.write("x", "b");
  const refused = expect(history.undo(root)).rejects.toThrow(
    "Nothing was undone: y has been changed since",
  );
  const second = begin(history, "second");
  await second.write("x", "c");
  await first.write("x", "b");
  await first.write("x", "c");
  await second.write("x", "b");
  await first.write("y", "1");
  await writeFile(at("y"), "the assistant's");
  await first.end();
  while (history.done.length > 0) await Promise.resolve();
  await Promise.all([second.end(), refused]);
  expect(history.state()).toEqual({ undo: null, redo: null });
});
