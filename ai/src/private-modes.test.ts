/**
 * The disk stores keep a reader's data private to the user the server runs
 * as: folders `0700`, files `0600`, whatever the process umask allows more.
 */
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diskFiles } from "./files.ts";
import { fileMemories } from "./memory.ts";
import { fileStore, newConversation } from "./store.ts";

const READER = "11111111-1111-4111-8111-111111111111";
const ID = "33333333-3333-4333-8333-333333333333";

/** Every folder and file under `root` (root included), with its permission bits. */
async function modesUnder(root: string): Promise<Map<string, number>> {
  const modes = new Map<string, number>();
  modes.set(".", (await stat(root)).mode & 0o777);
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    modes.set(path.slice(root.length + 1), (await stat(path)).mode & 0o777);
  }
  return modes;
}

function expectPrivate(modes: Map<string, number>, files: number): void {
  const entries = [...modes].filter(([name]) => name !== ".");
  expect(entries.filter(([name]) => /\.(json|bin)$/.test(name)).length).toBe(
    files,
  );
  for (const [name, mode] of entries) {
    const expected = /\.(json|bin)$/.test(name) ? 0o600 : 0o700;
    expect({ name, mode: mode.toString(8) }).toEqual({
      name,
      mode: expected.toString(8),
    });
  }
}

describe.skipIf(process.platform === "win32")("disk store permissions", () => {
  let parent: string;
  let previousUmask: number;
  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), "genui-modes-"));
    // A permissive umask, so the test sees the modes the stores ask for.
    previousUmask = process.umask(0o022);
  });
  afterEach(async () => {
    process.umask(previousUmask);
    await rm(parent, { recursive: true, force: true });
  });

  it("fileStore creates its folders 0700 and conversations 0600", async () => {
    const root = join(parent, "conversations");
    await fileStore(root).save(READER, { ...newConversation(), id: ID });
    const modes = await modesUnder(root);
    expect(modes.get(".")?.toString(8)).toBe("700");
    expectPrivate(modes, 1);
  });

  it("fileStore makes an existing world-readable conversation private on its next save", async () => {
    const root = join(parent, "conversations");
    const { chmod } = await import("node:fs/promises");
    const store = fileStore(root);
    await store.save(READER, { ...newConversation(), id: ID });
    const file = join(root, READER, `${ID}.json`);
    await chmod(file, 0o644);
    await store.save(READER, { ...newConversation(), id: ID, title: "Again" });
    expect(((await stat(file)).mode & 0o777).toString(8)).toBe("600");
  });

  it("fileMemories creates its folder 0700 and lists 0600", async () => {
    const root = join(parent, "memory");
    await fileMemories(root).add(READER, {
      id: "a",
      text: "Reads Le Guin.",
      created: 1,
    });
    const modes = await modesUnder(root);
    expect(modes.get(".")?.toString(8)).toBe("700");
    expectPrivate(modes, 1);
  });

  it("diskFiles creates its folders 0700 and uploads 0600", async () => {
    const root = join(parent, "uploads");
    const bytes = new Uint8Array([1, 2, 3]);
    await diskFiles(root).put(READER, ID, {
      name: "cover.png",
      mediaType: "image/png",
      size: bytes.length,
      bytes,
    });
    const modes = await modesUnder(root);
    expect(modes.get(".")?.toString(8)).toBe("700");
    expectPrivate(modes, 2);
  });
});
