import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deleteIfUnchanged, writeIfUnchanged } from "./project.ts";
import { History } from "./undo.ts";

// Another process (an agent's MCP server, an editor) saves the file at the
// worst moment of a delete: after it was read and found unchanged, just
// before a call that moves or removes it.
const other = vi.hoisted(() => ({
  /** Run once, just before the nth rename or rm from now (0 is the next). */
  at: 0,
  save: null as (() => Promise<void>) | null,
  /** Run just before a file is put in a place where none is. */
  place: null as (() => Promise<void>) | null,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const after = async () => {
    if (!other.save || other.at-- > 0) return;
    const { save } = other;
    other.save = null;
    await save();
  };
  return {
    ...real,
    rename: async (...args: Parameters<typeof real.rename>) => {
      await after();
      return real.rename(...args);
    },
    link: async (...args: Parameters<typeof real.link>) => {
      await other.place?.();
      return real.link(...args);
    },
    copyFile: async (...args: Parameters<typeof real.copyFile>) => {
      await other.place?.();
      return real.copyFile(...args);
    },
    rm: async (...args: Parameters<typeof real.rm>) => {
      await after();
      return real.rm(...args);
    },
  };
});

const words = {
  name: "The article ink",
  stale: "It changed.",
  gone: "It is not there.",
};
let folder: string;
let path: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "studio-delete-race-"));
  path = join(folder, "ink.md");
  await writeFile(path, "Opened");
});
afterEach(async () => {
  other.save = null;
  other.place = null;
  await rm(folder, { recursive: true, force: true });
});

test("a save just before the file goes is refused as changed, and its words stay", async () => {
  other.at = 0;
  other.save = () => writeFile(path, "Saved by another");
  await expect(deleteIfUnchanged(path, "Opened", words)).rejects.toThrow(
    "It changed.",
  );
  expect(await readFile(path, "utf8")).toBe("Saved by another");
  expect(await readdir(folder)).toEqual(["ink.md"]);
});

test("a file written at the name once the delete took the old one is kept", async () => {
  other.at = 1;
  other.save = () => writeFile(path, "New file");
  await deleteIfUnchanged(path, "Opened", words);
  expect(other.save).toBeNull();
  expect(await readFile(path, "utf8")).toBe("New file");
  expect(await readdir(folder)).toEqual(["ink.md"]);
});

test("a file another process deleted first is said to be gone", async () => {
  other.at = 0;
  other.save = async () => {
    await rm(path);
  };
  await expect(deleteIfUnchanged(path, "Opened", words)).rejects.toThrow(
    "It is not there.",
  );
  expect(await readdir(folder)).toEqual([]);
});

test("put back, a file never takes the place of a newer one", async () => {
  other.save = () => writeFile(path, "Saved by another");
  other.place = () => writeFile(path, "Newer still");
  await expect(deleteIfUnchanged(path, "Opened", words)).rejects.toThrow(
    "It changed.",
  );
  expect(await readFile(path, "utf8")).toBe("Newer still");
  expect(await readdir(folder)).toEqual(["ink.md"]);
});

test("a file that cannot be put back is kept beside its place, and the error says where", async () => {
  other.save = () => writeFile(path, "Saved by another");
  other.place = () => Promise.reject(new Error("no space left"));
  const said = await deleteIfUnchanged(path, "Opened", words).then(
    () => "",
    (error: Error) => error.message,
  );
  const [left] = await readdir(folder);
  expect(said).toBe(
    `ink.md was not deleted, but it could not be put back in its place either (no space left). Its words are in ${left}, beside it.`,
  );
  expect(await readFile(join(folder, left!), "utf8")).toBe("Saved by another");
});

/** A history whose next redo deletes the file, or whose next undo brings it back. */
async function deleted(ready: "undo" | "redo"): Promise<History> {
  const history = new History();
  history.record("delete", [{ path, before: "Opened", after: null }]);
  await rm(path);
  if (ready === "redo") await history.undo(folder);
  return history;
}

test("a save at the same moment as a redo of a delete is kept, or refused", async () => {
  for (let round = 0; round < 50; round++) {
    await writeFile(path, "Opened");
    const history = await deleted("redo");
    const [saved, redone] = await Promise.allSettled([
      writeIfUnchanged(path, "Opened", "Saved", "It changed."),
      history.redo(folder),
    ]);
    expect([saved.status, redone.status].sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    if (saved.status === "fulfilled") {
      expect(await readFile(path, "utf8")).toBe("Saved");
    }
    expect((await readdir(folder)).length).toBeLessThanOrEqual(1);
  }
});

test("another process's save just before a redo of a delete stays, and it says so", async () => {
  const history = await deleted("redo");
  other.at = 0;
  other.save = () => writeFile(path, "Saved by another");
  await expect(history.redo(folder)).rejects.toThrow("Nothing was redone: ");
  expect(await readFile(path, "utf8")).toBe("Saved by another");
  expect(await readdir(folder)).toEqual(["ink.md"]);
});

test("undoing a delete never takes the place of a file made there since", async () => {
  const history = await deleted("undo");
  other.place = () => writeFile(path, "Made by another");
  await expect(history.undo(folder)).rejects.toThrow("Nothing was undone: ");
  expect(await readFile(path, "utf8")).toBe("Made by another");
  expect(await readdir(folder)).toEqual(["ink.md"]);
});

/** A history whose next undo puts "one" back in a.md, then in b.md. */
async function twoFiles(): Promise<{ history: History; a: string; b: string }> {
  const [a, b] = [join(folder, "a.md"), join(folder, "b.md")];
  await rm(path);
  await writeFile(a, "two");
  await writeFile(b, "two");
  const history = new History();
  history.record("move", [
    { path: b, before: "one", after: "two" },
    { path: a, before: "one", after: "two" },
  ]);
  return { history, a, b };
}
const inUse = () =>
  Object.assign(new Error("EBUSY: resource busy, rename '/x'"), {
    code: "EBUSY",
  });

test("a file that cannot be put in place puts back the one before it, and the same undo works later", async () => {
  const { history, a, b } = await twoFiles();
  // a.md's rename, its temporary file's removal, then b.md's rename.
  other.at = 2;
  other.save = () => Promise.reject(inUse());
  const heard: string[] = [];
  const hear = async (file: string) => void heard.push(file);
  await expect(history.undo(folder, hear)).rejects.toThrow(
    /^Nothing was undone: b\.md could not be written \(another program is using it\)\.$/,
  );
  expect(await readFile(a, "utf8")).toBe("two");
  expect(await readFile(b, "utf8")).toBe("two");
  expect(heard).toEqual([]);
  expect((await readdir(folder)).sort()).toEqual(["a.md", "b.md"]);

  expect(await history.undo(folder, hear)).toBe("move");
  expect(await readFile(a, "utf8")).toBe("one");
  expect(await readFile(b, "utf8")).toBe("one");
  expect(heard).toEqual([a, b]);
});

test("a file that cannot be put back is named, and the save hook hears of it", async () => {
  const { history, a, b } = await twoFiles();
  other.at = 2;
  other.save = async () => {
    await writeFile(a, "Saved by another");
    throw inUse();
  };
  const heard: string[] = [];
  await expect(
    history.undo(folder, async (file) => void heard.push(file)),
  ).rejects.toThrow(
    "Only partly undone: b.md could not be written (another program is using it). Already undone and not put back: a.md.",
  );
  expect(await readFile(a, "utf8")).toBe("Saved by another");
  expect(await readFile(b, "utf8")).toBe("two");
  expect(heard).toEqual([a]);
  expect((await readdir(folder)).sort()).toEqual(["a.md", "b.md"]);
});

test("a file that is out of its place after a failed undo is named, with where its words are", async () => {
  const [a, b] = [join(folder, "a.md"), join(folder, "b.md")];
  await rm(path);
  await writeFile(b, "two");
  const history = new History();
  history.record("move", [
    { path: b, before: "one", after: "two" },
    { path: a, before: "one", after: null },
  ]);
  // a.md is brought back and its temporary file removed; b.md's rename fails.
  other.at = 1;
  other.save = async () => {
    // Then b.md's temporary file is removed, and a.md is moved aside again.
    other.at = 1;
    other.save = () => writeFile(a, "Saved by another");
    other.place = () => Promise.reject(new Error("no space left"));
    throw inUse();
  };
  const said = await history.undo(folder).then(
    () => "",
    (error: Error) => error.message,
  );
  const left = (await readdir(folder)).find((name) => name !== "b.md")!;
  expect(said).toBe(
    `Only partly undone: b.md could not be written (another program is using it). Already undone and not put back: a.md. a.md was not deleted, but it could not be put back in its place either (no space left). Its words are in ${left}, beside it.`,
  );
  expect(await readFile(join(folder, left), "utf8")).toBe("Saved by another");
});
