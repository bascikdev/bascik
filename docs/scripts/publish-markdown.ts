/**
 * Publishes each docs page's Markdown as `dist/assets/docs/<route>.md`, which
 * `skills/bascik/scripts/read-doc.mjs` prints.
 *
 * Run via pipeline.exec in bascik.config.ts (dev and build), or directly: node scripts/publish-markdown.ts
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { docsMarkdownFiles } from "./docs-markdown.ts";

const docsDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = process.env.BASCIK_OUT_DIR ?? join(docsDir, "dist");

const files = await docsMarkdownFiles();
await Promise.all(
  files.map(async ({ path, markdown }) => {
    const output = join(outDir, "assets/docs", path);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, markdown);
  }),
);
console.log(`[publish-markdown] wrote ${files.length} pages to assets/docs/`);
