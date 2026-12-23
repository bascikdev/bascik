import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { History, labelFor, MAX_STEPS } from "./undo.ts";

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
  expect(history.done[0]!.files).toEqual([
    { path: at("a.html"), before: "one", after: "three" },
  ]);
  await history.undo(root);
  expect(await text("a.html")).toBe("one");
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
    /b\.html changed after that .* Nothing was undone\./,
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
  await expect(undone).rejects.toThrow("EACCES");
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
