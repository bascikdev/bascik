/**
 * Which copy of a package a deployed bundle holds, with real esbuild builds.
 * `bascik --build` and `bascik --server` follow the same rule
 * (pkg/src/lib/project-packages-hook.integration.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { projectPackagesPlugin } from "./project-packages-plugin.js";

const PLUGIN = "src/project-packages-plugin.ts";

let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bascik plugin ")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const write = async (files: Record<string, string>): Promise<void> => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};

/** A package at `folder` whose one file exports `copy`, unless `file` is false. */
const writePackage = (
  folder: string,
  copy: string,
  manifest: object = { exports: "./index.js" },
  file = true,
) =>
  write({
    [`${folder}/package.json`]: JSON.stringify(manifest),
    ...(file
      ? { [`${folder}/index.js`]: `export const copy = "${copy}";` }
      : {}),
  });

/** Bundles shared/helper.mjs for the project at workspace/site. */
const bundle = async (source: string): Promise<string> => {
  await write({
    "shared/helper.mjs": source,
    "workspace/site/bascik.config.ts": "",
  });
  const result = await build({
    entryPoints: [join(root, "shared/helper.mjs")],
    bundle: true,
    write: false,
    format: "esm",
    logLevel: "silent",
    plugins: [projectPackagesPlugin(join(root, "workspace/site"))],
  });
  return result.outputFiles[0].text;
};
const IMPORT = 'export { copy } from "titles";';

describe("projectPackagesPlugin", () => {
  it.each(["workspace/site", "workspace"])(
    "finds a package in %s/node_modules",
    async (folder) => {
      await writePackage(`${folder}/node_modules/titles`, "the project's");
      expect(await bundle(IMPORT)).toContain("the project's");
    },
  );

  it("prefers the shared folder's own copy", async () => {
    await writePackage("workspace/site/node_modules/titles", "the project's");
    await writePackage("shared/node_modules/titles", "the folder's");
    const code = await bundle(IMPORT);
    expect(code).toContain("the folder's");
    expect(code).not.toContain("the project's");
  });

  it.each([
    ["an unbuilt `exports` file", { exports: "./index.js" }, "titles"],
    ["an unbuilt `main` file", { main: "./index.js" }, "titles"],
    ["a missing subpath file", {}, "titles/index.js"],
  ])(
    "reports %s in the shared folder's own copy",
    async (_, manifest, name) => {
      await writePackage("workspace/site/node_modules/titles", "x", manifest);
      await writePackage("shared/node_modules/titles", "", manifest, false);
      await expect(bundle(`export { copy } from "${name}";`)).rejects.toThrow(
        `Could not resolve "${name}"`,
      );
    },
  );

  it("reports a missing file behind the shared folder's own `#` import", async () => {
    const manifest = '{ "imports": { "#lib/*": "./lib/*" } }';
    await write({
      "workspace/site/package.json": manifest,
      "workspace/site/lib/copy.js": 'export const copy = "the project\'s";',
      "shared/package.json": manifest,
    });
    await expect(
      bundle('export { copy } from "#lib/copy.js";'),
    ).rejects.toThrow('Could not resolve "#lib/copy.js"');
  });

  it("lets the shared folder's package import itself by name", async () => {
    await writePackage("workspace/site/node_modules/titles", "the project's");
    await writePackage("shared", "the folder's", {
      name: "titles",
      exports: "./index.js",
    });
    expect(await bundle(IMPORT)).toContain("the folder's");
  });

  it("leaves an installed package's own missing import, and a require(), missing", async () => {
    await writePackage("workspace/site/node_modules/titles", "the project's");
    await write({
      "shared/node_modules/probe/index.js":
        'export const probe = import("titles").catch(() => "none");',
    });
    const code = await bundle(
      'export { probe } from "probe"; try { require("titles"); } catch {}',
    );
    expect(code).not.toContain("the project's");
  });

  it("names the package and the importing file when neither has it", async () => {
    await expect(bundle(IMPORT)).rejects.toThrow(
      /helper\.mjs:1:21: ERROR: Could not resolve "titles"/,
    );
  });

  it("is the same file in both adapters", () => {
    const source = (adapter: string) =>
      readFileSync(
        new URL(`../../${adapter}/${PLUGIN}`, import.meta.url),
        "utf8",
      );
    expect(source("netlify")).toBe(source("cloudflare"));
  });
});
