/**
 * The resolve hook that finds the project's packages for inline server and stream scripts, which
 * run as `data:` URL modules, and for files in a folder outside the project.
 * registerHooks is process-wide, so each case runs in its own Node.js process.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const hookUrl = pathToFileURL(
  fileURLToPath(new URL("./project-packages-hook.ts", import.meta.url)),
).href;

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), "bascik-data-hook-")));
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({
      name: "hook-site",
      type: "module",
      imports: { "#lib/*": "./src/lib/*" },
    }),
  );
  mkdirSync(join(project, "src/lib"), { recursive: true });
  writeFileSync(
    join(project, "src/lib/format.js"),
    "export const fmt = () => 'formatted';\n",
  );
  mkdirSync(join(project, "node_modules/dep"), { recursive: true });
  writeFileSync(
    join(project, "node_modules/dep/package.json"),
    JSON.stringify({ name: "dep", type: "module", exports: "./index.js" }),
  );
  writeFileSync(
    join(project, "node_modules/dep/index.js"),
    "export const dep = () => 'from dep';\n",
  );
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** Run an inline module (as server-scripts.ts does) in a fresh process with the hook installed. */
const runInline = (moduleSource: string) => {
  const runner = join(project, "runner.mjs");
  writeFileSync(
    runner,
    [
      `import { installProjectPackagesHook } from ${JSON.stringify(hookUrl)};`,
      `installProjectPackagesHook(${JSON.stringify(project)});`,
      `const url = "data:text/javascript;charset=utf-8," + encodeURIComponent(${JSON.stringify(moduleSource)});`,
      "try {",
      "  const mod = await import(url);",
      "  console.log(mod.default());",
      "} catch (error) {",
      "  console.log(`${error.code}: ${error.message}`);",
      "}",
    ].join("\n"),
  );
  return spawnSync(process.execPath, [runner], {
    cwd: project,
    encoding: "utf8",
  }).stdout.trim();
};

describe("installProjectPackagesHook", () => {
  it("resolves a package `imports` (#) specifier from an inline script (F046)", () => {
    expect(
      runInline(
        'import { fmt } from "#lib/format.js"; export default () => fmt();',
      ),
    ).toBe("formatted");
  });

  it("still resolves a bare package specifier", () => {
    expect(
      runInline('import { dep } from "dep"; export default () => dep();'),
    ).toBe("from dep");
  });

  it("names the specifier when a # import is not in package.json imports", () => {
    const out = runInline(
      'import { x } from "#missing/x.js"; export default () => x;',
    );
    expect(out).toMatch(/^ERR_PACKAGE_IMPORT_NOT_DEFINED: /);
    expect(out).toContain("#missing/x.js");
  });

  describe("from a file outside the project", () => {
    let shared: string;
    const importsShared = (name: string) =>
      runInline(
        `import { value } from ${JSON.stringify(pathToFileURL(join(shared, name)).href)}; export default () => value;`,
      );

    beforeEach(() => {
      shared = realpathSync(
        mkdtempSync(join(tmpdir(), "bascik shared parts-")),
      );
    });
    afterEach(() => {
      rmSync(shared, { recursive: true, force: true });
    });

    it("finds a package in the project", () => {
      writeFileSync(
        join(shared, "helper.mjs"),
        'import { dep } from "dep"; export const value = dep();',
      );
      expect(importsShared("helper.mjs")).toBe("from dep");
    });

    it("finds a scoped package's subpath in the project", () => {
      mkdirSync(join(project, "node_modules/@books/titles"), {
        recursive: true,
      });
      writeFileSync(
        join(project, "node_modules/@books/titles/package.json"),
        '{ "name": "@books/titles", "exports": { "./html": "./html.mjs" } }',
      );
      writeFileSync(
        join(project, "node_modules/@books/titles/html.mjs"),
        "export const title = 'Emma';",
      );
      writeFileSync(
        join(shared, "helper.mjs"),
        'export { title as value } from "@books/titles/html";',
      );
      expect(importsShared("helper.mjs")).toBe("Emma");
    });

    it("names the importing file when the project has no such package either", () => {
      writeFileSync(
        join(shared, "helper.mjs"),
        'import "no-such-package"; export const value = 1;',
      );
      const out = importsShared("helper.mjs");
      expect(out).toMatch(/^ERR_MODULE_NOT_FOUND: /);
      expect(out).toContain("no-such-package");
      expect(out).toContain("helper.mjs");
    });

    it("does not look in the project for a missing relative file", () => {
      writeFileSync(join(project, "value.mjs"), "export const value = 1;");
      writeFileSync(
        join(shared, "helper.mjs"),
        'export { value } from "./value.mjs";',
      );
      expect(importsShared("helper.mjs")).toMatch(/^ERR_MODULE_NOT_FOUND: /);
    });

    it("leaves a package's own missing imports missing", () => {
      mkdirSync(join(shared, "node_modules/probe"), { recursive: true });
      writeFileSync(
        join(shared, "node_modules/probe/index.mjs"),
        'export const value = await import("dep").then(() => "found", () => "not found");',
      );
      expect(importsShared("node_modules/probe/index.mjs")).toBe("not found");
    });

    describe("when the project has a file of the same name", () => {
      const missingFile = (name: string) =>
        new RegExp(`^ERR_MODULE_NOT_FOUND: Cannot find .*${name}`);

      it("reports a missing file behind the folder's own `#` import", () => {
        writeFileSync(
          join(shared, "package.json"),
          '{ "type": "module", "imports": { "#lib/*": "./src/lib/*", "#dep": "dep" } }',
        );
        writeFileSync(
          join(shared, "file.mjs"),
          'import { fmt } from "#lib/format.js"; export const value = fmt();',
        );
        writeFileSync(
          join(shared, "package.mjs"),
          'import { dep } from "#dep"; export const value = dep();',
        );
        expect(importsShared("file.mjs")).toMatch(
          missingFile("src.lib.format\\.js"),
        );
        expect(importsShared("package.mjs")).toMatch(missingFile("dep"));
      });

      it.each([
        ["an unbuilt `exports` file", { exports: "./dist/index.js" }, "dep"],
        ["an unbuilt `main` file", { main: "./dist/index.js" }, "dep"],
        ["a missing subpath file", {}, "dep/index.js"],
      ])("reports %s in the folder's own copy", (_, manifest, specifier) => {
        mkdirSync(join(shared, "node_modules/dep"), { recursive: true });
        writeFileSync(
          join(shared, "node_modules/dep/package.json"),
          JSON.stringify({ name: "dep", type: "module", ...manifest }),
        );
        // The project's copy has every file the shared copy lacks.
        writeFileSync(
          join(project, "node_modules/dep/package.json"),
          '{ "name": "dep", "type": "module", "main": "./index.js" }',
        );
        writeFileSync(
          join(shared, "helper.mjs"),
          `import { dep } from ${JSON.stringify(specifier)}; export const value = dep();`,
        );
        const out = importsShared("helper.mjs");
        expect(out).toMatch(missingFile("index\\.js"));
        expect(out).toContain(shared);
      });
    });
  });
});
