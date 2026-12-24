import { describe, it, expect } from "vitest";
import {
  buildScriptFixtureRoot,
  cleanupFixture,
  createFixtureDirs,
  readDistHtml,
  runRealBuildScriptBuild,
  writeFixtureFile,
} from "./lib/build-script-isolation.fixtures.ts";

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

  it("is silent for every variable that Bascik or Node adds to a script's environment", async () => {
    const root = buildScriptFixtureRoot("env-own-variables");
    const flags = [
      "--site-url=https://example.com",
      "--log-level=info",
      "--log=build.log",
    ];
    try {
      await createFixtureDirs(root);
      await writeConfig(root, "{ enabled: true }");
      await writeFixtureFile(
        root,
        "src/pages/index.html",
        page(
          "home",
          "export default () => `<pre>${Object.keys(process.env).join(' ')}</pre>`;",
        ),
      );
      await runRealBuildScriptBuild(root, flags);
      const given = /<pre>([^<]*)/
        .exec(await readDistHtml(root))![1]
        .split(/\s+/)
        // What a build cannot be given twice: the names this test run has already.
        .filter((name) => process.env[name] === undefined);
      // Set by a run of its own kind only: a dynamic route, or an exec script.
      const all = [...given, "BASCIK_ROUTE", "BASCIK_OUT_DIR"];
      expect(all).toEqual(
        expect.arrayContaining(["BASCIK_PAGE_FILE", "BASCIK_SITE_URL"]),
      );

      await writeFixtureFile(
        root,
        "src/pages/index.html",
        page(
          "home",
          `export default () => String([${all.map((name) => `process.env.${name}`).join(", ")}].length);`,
        ),
      );
      const { stderr } = await runRealBuildScriptBuild(root, flags);
      expect(undeclaredWarnings(stderr)).toEqual([]);
    } finally {
      await cleanupFixture(root);
    }
  }, 90000);
});
