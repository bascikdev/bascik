/**
 * A site that still has a retired setting (RETIRED_SETTINGS in
 * config-validation.ts), through the real CLI: it builds as if the setting
 * were not there, and says so in one line, whether pages are compiled on the
 * main thread or in workers, which load the same config.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const TIMEOUT_MS = 90_000;
const PKG_ENTRY = resolve(import.meta.dirname, "../index.ts");

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bascik-retired-settings-"));
  mkdirSync(join(root, "src/pages"), { recursive: true });
  writeFileSync(join(root, "package.json"), '{ "type": "module" }');
  for (const book of ["index", "salt-road", "paper-tide", "north-shelf"])
    writeFileSync(
      join(root, `src/pages/${book}.html`),
      `<!doctype html><html lang="en"><head><title>${book}</title></head><body><h1>${book}</h1></body></html>`,
    );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("generate.sitemapLastmod", { timeout: TIMEOUT_MS }, () => {
  it.each([
    [true, false],
    [false, false],
    [true, 2],
  ])(
    "%s does nothing and is mentioned once, with workers %s",
    (value, workers) => {
      writeFileSync(
        join(root, "bascik.config.mjs"),
        `export default ${JSON.stringify({ generate: { sitemapLastmod: value }, pipeline: { workers } })};`,
      );
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [PKG_ENTRY, "--build", "--site-url", "https://books.example"],
        {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, NO_COLOR: "1", VITEST: "" },
          timeout: TIMEOUT_MS,
          killSignal: "SIGKILL",
        },
      );
      const output = stdout + stderr;
      expect(status, output).toBe(0);
      expect(output.match(/generate\.sitemapLastmod/g)).toHaveLength(1);
      const sitemap = readFileSync(join(root, "dist/sitemap.xml"), "utf8");
      expect(sitemap.match(/<loc>/g)).toHaveLength(4);
      expect(sitemap).not.toContain("lastmod");
    },
  );
});
