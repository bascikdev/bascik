import { it, expect } from "vitest";
import { mkdtemp, rm, writeFile, open, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { watch } from "chokidar";
import { createWriteGuard } from "./edit-queue.ts";
import { UNLINK_HOLD_MS } from "./edit-timing.ts";
import { readFileSync } from "node:fs";

it("reads the final bytes after real truncation, replacement and a burst", async () => {
  const root = await mkdtemp(join(tmpdir(), "bascik-write-"));
  const path = join(root, "book.html");
  await writeFile(path, "Start");
  const guard = createWriteGuard();
  const watcher = watch(root, {
    ignoreInitial: true,
    atomic: UNLINK_HOLD_MS,
    alwaysStat: true,
  });
  const values: string[] = [];
  try {
    watcher.on("all", (kind, file, stats) => {
      if (file !== path) return;
      if (kind === "unlink") guard.cancel(path);
      if (kind === "change" || kind === "add")
        guard.write(path, stats, () => values.push(readFileSync(path, "utf8")));
    });
    await once(watcher, "ready");
    const handle = await open(path, "w");
    try {
      await handle.write("First");
      await handle.write(" page");
    } finally {
      await handle.close();
    }
    await expect.poll(() => values.at(-1)).toBe("First page");
    await writeFile(join(root, "replacement"), "Second");
    await rename(join(root, "replacement"), path);
    await expect.poll(() => values.at(-1)).toBe("Second");
    for (let n = 0; n < 30; n++) await writeFile(path, "Book " + n);
    await expect.poll(() => values.at(-1)).toBe("Book 29");
  } finally {
    guard.close();
    await watcher.close();
    await rm(root, { recursive: true, force: true });
  }
});
