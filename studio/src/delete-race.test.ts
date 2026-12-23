import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deleteIfUnchanged } from "./project.ts";

// Another process (an agent's MCP server, an editor) saves the file at the
// worst moment of a delete: after it was read and found unchanged, just
// before a call that moves or removes it.
const other = vi.hoisted(() => ({
  /** Run once, just before the nth rename or rm from now (0 is the next). */
  at: 0,
  save: null as (() => Promise<void>) | null,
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
