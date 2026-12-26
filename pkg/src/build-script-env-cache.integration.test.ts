import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, it, expect } from "vitest";
import { availableDevPort } from "./lib/adapter-dev-platform.ts";
import {
  BASCIK_CLI,
  buildScriptFixtureRoot,
  cleanupFixture,
  createFixtureDirs,
  readDistHtml,
  readFixtureFile,
  runRealBuildScriptBuild,
  writeFixtureFile,
} from "./lib/build-script-isolation.fixtures.ts";
import { BASCIK_OWN_VARIABLES } from "./lib/environment.ts";
import { LEAK_GUARD_ENV } from "./lib/process-leak-guard.test-helper.ts";

const execFileAsync = promisify(execFile);

/**
 * Environment-aware build-script cache keys. A build script that reads a
 * declared `scripts.cache.environment` variable must re-run (and re-emit) when
 * that variable's resolved value changes across two real `bascik --build`
 * invocations sharing the same on-disk cache. Unchanged values must reuse the
 * cached output. This exercises the real CLI, real child processes, and the
 * real disk cache under `node_modules/.cache/bascik/script-cache`.
 */
describe("scripts.cache.environment invalidates build-script cache (real CLI)", () => {
  const pageTemplate =
    (): string => `<!DOCTYPE html><html lang="en"><head><title>env</title></head><body>
<script data-bascik-build>
export default function () {
  return '<span data-testid="flag">' + process.env.MY_FEATURE_FLAG + '</span>';
}
</script>
</body></html>`;

  const writeEnvConfig = async (root: string): Promise<void> => {
    await writeFixtureFile(
      root,
      "bascik.config.js",
      `module.exports = {
  directory: { pages: "src/pages", components: ["src/components"] },
  scripts: { cache: { enabled: true, environment: ["MY_FEATURE_FLAG"] } },
  pipeline: { workers: false },
  generate: { sitemap: false, robots: false, cspHashes: false, manifest: false },
  minify: { html: false, css: false, js: false, identifiers: false },
};`,
    );
  };

  it("re-emits when a declared env value changes across builds sharing the cache", async () => {
    const root = buildScriptFixtureRoot("env-cache");
    try {
      await createFixtureDirs(root);
      await writeEnvConfig(root);
      await writeFixtureFile(root, "src/pages/index.html", pageTemplate());
      await writeFixtureFile(root, ".env.on", "MY_FEATURE_FLAG=on\n");
      await writeFixtureFile(root, ".env.off", "MY_FEATURE_FLAG=off\n");

      // First build: flag "on".
      await runRealBuildScriptBuild(root, ["--env-file=.env.on"]);
      const htmlOn = await readDistHtml(root, "index.html");
      expect(htmlOn).toContain('data-testid="flag">on</span>');

      // Second build with a different env file: the declared value changed, so
      // the cache key must differ and the script must re-run.
      await runRealBuildScriptBuild(root, ["--env-file=.env.off"]);
      const htmlOff = await readDistHtml(root, "index.html");
      expect(htmlOff).toContain('data-testid="flag">off</span>');

      // Back to "on": the original cache entry is reused (no re-execution
      // needed), and the emitted HTML reflects the cached value.
      await runRealBuildScriptBuild(root, ["--env-file=.env.on"]);
      const htmlOnAgain = await readDistHtml(root, "index.html");
      expect(htmlOnAgain).toContain('data-testid="flag">on</span>');
    } finally {
      await cleanupFixture(root);
    }
  }, 90000);

  it("an unchanged declared env value reuses the cache across builds", async () => {
    const root = buildScriptFixtureRoot("env-cache-stable");
    try {
      await createFixtureDirs(root);
      await writeEnvConfig(root);
      await writeFixtureFile(root, "src/pages/index.html", pageTemplate());
      await writeFixtureFile(root, ".env.stable", "MY_FEATURE_FLAG=stable\n");

      await runRealBuildScriptBuild(root, ["--env-file=.env.stable"]);
      const html1 = await readDistHtml(root, "index.html");
      expect(html1).toContain('data-testid="flag">stable</span>');

      // Same value, same key: the cached output is reused.
      await runRealBuildScriptBuild(root, ["--env-file=.env.stable"]);
      const html2 = await readDistHtml(root, "index.html");
      expect(html2).toEqual(html1);
    } finally {
      await cleanupFixture(root);
    }
  }, 90000);
});

describe("a component's build script that prints BASCIK_PAGES_DIR (real CLI)", () => {
  it("prints the new folder when directory.pages changes", async () => {
    const root = buildScriptFixtureRoot("env-pages-dir");
    try {
      await createFixtureDirs(root);
      for (const kind of ["build", "build-once"])
        await writeFixtureFile(
          root,
          `src/components/folder-${kind}.html`,
          `<p><script data-bascik-${kind}>
import { basename } from "node:path";
export default () => "${kind}: " + basename(process.env.BASCIK_PAGES_DIR);
</script></p>`,
        );
      for (const folder of ["pages", "pages2"]) {
        await writeFixtureFile(
          root,
          `src/${folder}/index.html`,
          `<!DOCTYPE html><html lang="en"><head><title>folder</title></head><body>
<folder-build></folder-build><folder-build-once></folder-build-once>
</body></html>`,
        );
        await writeFixtureFile(
          root,
          "bascik.config.js",
          `module.exports = {
  directory: { pages: "src/${folder}" },
  scripts: { cache: { enabled: true } },
  pipeline: { workers: false },
  generate: { sitemap: false, robots: false },
};`,
        );
        await runRealBuildScriptBuild(root);
        const html = await readDistHtml(root);
        expect(html).toContain(`build: ${folder}</p>`);
        expect(html).toContain(`build-once: ${folder}</p>`);
      }
    } finally {
      await cleanupFixture(root);
    }
  }, 90000);
});

describe("a build script that reads an undeclared variable (real CLI)", () => {
  const page = (name: string, body: string): string =>
    `<!DOCTYPE html><html lang="en"><head><title>${name}</title></head><body>
<script data-bascik-build>
${body}
</script>
</body></html>`;

  const writeConfig = (root: string, cache: string, workers = "false") =>
    writeFixtureFile(
      root,
      "bascik.config.js",
      `module.exports = {
  scripts: { cache: ${cache} },
  pipeline: { workers: ${workers} },
  generate: { sitemap: false, robots: false },
};`,
    );

  const undeclaredWarnings = (stderr: string): string[] =>
    stderr
      .split("\n")
      .filter((line) => line.includes("scripts.cache.environment"));

  const logo =
    "export default () => `<img alt='' src='/${process.env.MY_BRAND}-logo.svg'>`;";

  it("names the variable when brand B is built after brand A, and the named fix ships brand B", async () => {
    const root = buildScriptFixtureRoot("env-undeclared");
    try {
      await createFixtureDirs(root);
      await writeConfig(root, "{ enabled: true }");
      await writeFixtureFile(root, "src/pages/index.html", page("home", logo));
      await writeFixtureFile(root, ".env.a", "MY_BRAND=a\n");
      await writeFixtureFile(root, ".env.b", "MY_BRAND=b\n");

      await runRealBuildScriptBuild(root, ["--env-file=.env.a"]);
      const second = await runRealBuildScriptBuild(root, ["--env-file=.env.b"]);
      // The build still succeeds, with the old logo: what the warning is about.
      expect(await readDistHtml(root)).toContain("/a-logo.svg");
      expect(undeclaredWarnings(second.stderr)).toEqual([
        expect.stringContaining('Add "MY_BRAND" to scripts.cache.environment'),
      ]);

      await writeConfig(root, '{ enabled: true, environment: ["MY_BRAND"] }');
      await runRealBuildScriptBuild(root, ["--env-file=.env.a"]);
      const declared = await runRealBuildScriptBuild(root, [
        "--env-file=.env.b",
      ]);
      expect(await readDistHtml(root)).toContain("/b-logo.svg");
      expect(undeclaredWarnings(declared.stderr)).toEqual([]);
    } finally {
      await cleanupFixture(root);
    }
  }, 90000);

  it("warns once for a variable that pages on several workers read", async () => {
    const root = buildScriptFixtureRoot("env-undeclared-workers");
    try {
      await createFixtureDirs(root);
      await writeConfig(root, "{ enabled: true }", "3");
      for (let n = 0; n < 9; n++)
        await writeFixtureFile(
          root,
          `src/pages/page-${n}.html`,
          page(`page ${n}`, logo),
        );
      const { stderr } = await runRealBuildScriptBuild(root);
      expect(undeclaredWarnings(stderr)).toHaveLength(1);
    } finally {
      await cleanupFixture(root);
    }
  }, 90000);

  it("knows every variable that Bascik gives a script, in every mode and with every flag that sets one", async () => {
    const root = buildScriptFixtureRoot("env-own-variables");
    // Only what a process needs to start, so that no name in the shell that
    // runs this test hides one Bascik adds. The leak guard finds its processes by the marker.
    const env: NodeJS.ProcessEnv = {};
    for (const name of ["PATH", "TMPDIR", "TEMP", "TMP", LEAK_GUARD_ENV])
      if (process.env[name] !== undefined) env[name] = process.env[name];
    // What the system itself adds to a process started with that environment.
    const { stdout: names } = await execFileAsync(
      process.execPath,
      ["-p", "JSON.stringify(Object.keys(process.env))"],
      { env },
    );
    const systemNames = new Set<string>(JSON.parse(names));

    // Each script records the names it is given, and reads every listed one.
    const record = `
      import { appendFileSync } from "node:fs";
      const record = () => appendFileSync("given.txt", Object.keys(process.env).join("\\n") + "\\n");
      const reads = () => [${[...BASCIK_OWN_VARIABLES].map((name) => `process.env.${name}`).join(", ")}];`;
    const given = async (): Promise<string[]> => {
      const lines = (await readFixtureFile(root, "given.txt")).trim();
      await rm(join(root, "given.txt"));
      return [...new Set(lines.split("\n"))].filter(
        (name) => !systemNames.has(name),
      );
    };

    /** Run the CLI until it ends, or until it prints `stopAt`; returns what it printed. */
    const run = async (args: string[], stopAt?: string): Promise<string> => {
      const child = spawn(process.execPath, [BASCIK_CLI, ...args], {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const collect = (chunk: Buffer) => {
        output += chunk;
        if (stopAt && output.includes(stopAt)) child.kill();
      };
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      const timer = setTimeout(() => child.kill(), 60_000);
      const [code] = await once(child, "close");
      clearTimeout(timer);
      if (stopAt) expect(output).toContain(stopAt);
      else expect(code, output).toBe(0);
      return output;
    };

    try {
      await createFixtureDirs(root);
      await writeFixtureFile(
        root,
        "bascik.config.js",
        `module.exports = {
  scripts: { cache: { enabled: true } },
  pipeline: { workers: false, exec: [{ script: "scripts/record.mjs", phase: "pre" }] },
};`,
      );
      await writeFixtureFile(
        root,
        "scripts/record.mjs",
        `${record}\nrecord();`,
      );
      await writeFixtureFile(
        root,
        "src/pages/[slug].html",
        `<!DOCTYPE html><html lang="en"><head><title>own</title></head><body>
<script data-bascik-routes>${record}
export default () => { record(); return [{ params: { slug: "one" } }]; };
</script>
<script data-bascik-build>${record}
export default () => { record(); return String(reads().length); };
</script>
</body></html>`,
      );
      // Its runtime ends at once, which ends adapter dev mode.
      await writeFixtureFile(
        root,
        "adapter.mjs",
        `import { mkdir } from "node:fs/promises";
export default {
  name: "test",
  async build({ outDir }) {
    await mkdir(outDir, { recursive: true });
    return { publicDir: outDir };
  },
  dev: async () => ({ command: process.execPath, args: ["-e", ""], cwd: process.cwd() }),
};`,
      );

      const site = "--site-url=https://example.com";
      const level = "--log-level=warn";
      const port = `--port=${await availableDevPort()}`;
      const modes: [args: string[], stopAt?: string][] = [
        [["--build", site, level, "--log=build.log"]],
        [
          [
            site,
            level,
            port,
            "--host=127.0.0.1",
            "--allowed-hosts=example.com",
            "--no-pin",
          ],
          "Server running at",
        ],
        [["--target=./adapter.mjs", port]],
      ];
      const seen = new Set<string>();
      for (const [args, stopAt] of modes) {
        const output = await run(args, stopAt);
        const names = await given();
        // A name missing from the list would give a site a false warning.
        expect(
          names.filter((name) => !BASCIK_OWN_VARIABLES.has(name)),
          args.join(" "),
        ).toEqual([]);
        expect(names).toContain("BASCIK_PAGE_FILE");
        expect(undeclaredWarnings(output)).toEqual([]);
        for (const name of names) seen.add(name);
      }
      // And nothing is listed that Bascik does not set, but for its settings.
      expect(
        [...BASCIK_OWN_VARIABLES].filter((name) => !seen.has(name)),
      ).toEqual(["BASCIK_EVENTS", "BASCIK_MAX_CHILD_PROCESSES"]);
    } finally {
      await cleanupFixture(root);
    }
  }, 120000);
});
