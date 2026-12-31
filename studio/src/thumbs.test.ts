import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { editProjectFile, openProject } from "./project.ts";
import { siteStamp } from "./thumbs.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bascik-studio-thumbs-"));
  await mkdir(join(root, "src/pages"), { recursive: true });
  for (let i = 0; i < 10; i++) {
    await writeFile(join(root, `src/pages/page-${i}.html`), "<h1>Page</h1>\n");
  }
  await writeFile(join(root, "src/pages/styles.css"), "a { top: 0; }\n");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

// Each save is a temporary file that lives for a moment. The canvas asks for
// the stamp as saves land, and showed the person "ENOENT: no such file".
it("reads the site's stamp while files are being saved", async () => {
  const project = await openProject(root);
  let now = Date.now();
  // Past the second a stamp is kept for, so every call reads the folder.
  vi.spyOn(Date, "now").mockImplementation(() => (now += 2_000));
  let saving = true;
  const saves = (async () => {
    for (let i = 0; saving; i++) {
      await editProjectFile(project, "src/pages/styles.css", {
        find: `top: ${i};`,
        replace: `top: ${i + 1};`,
      });
      // A save is one turn of the event loop: let the reads have theirs.
      await new Promise((done) => setImmediate(done));
    }
  })();
  try {
    for (let i = 0; i < 40; i++) {
      expect(await siteStamp(project)).toMatch(/^\d+$/);
    }
  } finally {
    saving = false;
    await saves;
  }
});
