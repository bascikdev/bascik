import { describe, it, expect } from "vitest";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  cleanupFixture,
  createPackageFixtureDirs,
  packageFixtureRoot,
  readDistHtml,
  runRealPackageBuild,
  writeFixtureFile,
  writeInstalledPackage,
  writePackageBuildConfig,
} from "./lib/build-script-package.fixtures.ts";

const execFileAsync = promisify(execFile);

/** Run a shell command inside the fixture root (creates directory symlinks). */
async function runInFixtureShell(root: string, command: string): Promise<void> {
  const { stdout, stderr } = await execFileAsync("sh", ["-c", command], {
    cwd: root,
    encoding: "utf8",
  });
  if (stderr) throw new Error(stderr);
  void stdout;
}

/**
 * Prompt 104 P1 regression anchor. A build script imports an installed package.
 * Upgrade the package (preserving script text + disk cache), and a FRESH CLI
 * build must invalidate the output cache and emit the new package's generated
 * content. Pre-fix, `computeScriptCacheKey` included the script text and local
 * file deps but never the resolved package graph, so the old output was replayed.
 *
 * Every test here is a REAL fresh-process `bascik --build` against an isolated
 * fixture with a real `node_modules` + real on-disk script cache. An in-memory
 * mock of a changing cache key cannot prove package resolution parity.
 */
describe("build-script package dependency identity (real fresh-process CLI builds)", () => {
  for (const workers of [false, true]) {
    it(`invalidates the output when a bare installed package is upgraded (workers=${workers})`, async () => {
      const root = packageFixtureRoot(`upgrade-${workers}`);
      try {
        await createPackageFixtureDirs(root);
        await writePackageBuildConfig(root, workers);
        await writeInstalledPackage(
          root,
          "audit-dependency",
          "audit-dependency",
          "1.0.0",
          "dependency-version-one",
        );
        await writeFixtureFile(
          root,
          "src/pages/index.html",
          `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>
<script data-bascik-build>
import { value } from 'audit-dependency';
export default function () {
  return '<span data-testid="pkg">' + value + '</span>';
}
</script>
</body></html>`,
        );

        // COLD, actual source CLI full build emits value one.
        await runRealPackageBuild(root);
        expect(await readDistHtml(root, "index.html")).toContain(
          'data-testid="pkg">dependency-version-one</span>',
        );

        // Upgrade the package in place; script text and cache are preserved.
        await writeInstalledPackage(
          root,
          "audit-dependency",
          "audit-dependency",
          "2.0.0",
          "dependency-version-two",
        );

        // Fresh --build --only must NOT replay the cached value one.
        await runRealPackageBuild(root, ["--only", "index.html"]);
        const html = await readDistHtml(root, "index.html");
        expect(html).toContain(
          'data-testid="pkg">dependency-version-two</span>',
        );
        expect(html).not.toContain("dependency-version-one");
      } finally {
        await cleanupFixture(root);
      }
    }, 90000);
  }

  for (const workers of [false, true]) {
    it(`invalidates when a same-version user-linked package content changes (workers=${workers})`, async () => {
      const root = packageFixtureRoot(`linked-${workers}`);
      try {
        await createPackageFixtureDirs(root);
        await writePackageBuildConfig(root, workers);

        // The "package" lives OUTSIDE node_modules (like a workspace / file: dep)
        // and is user-linked into node_modules via a directory symlink.
        await writeFixtureFile(
          root,
          "vendor/renderer/package.json",
          JSON.stringify(
            {
              name: "renderer",
              version: "1.0.0",
              type: "module",
              main: "index.mjs",
            },
            null,
            2,
          ),
        );
        await writeFixtureFile(
          root,
          "vendor/renderer/index.mjs",
          `export const value = "linked-version-one";`,
        );
        await writeFixtureFile(
          root,
          "vendor/renderer/another.mjs",
          `export const other = "renderer::linked-version-one";`,
        );
        // Directory symlink node_modules/renderer -> ../vendor/renderer
        await runInFixtureShell(
          root,
          "ln -s ../vendor/renderer node_modules/renderer",
        );

        await writeFixtureFile(
          root,
          "src/pages/index.html",
          `<!DOCTYPE html><html lang="en"><head><title>l</title></head><body>
<script data-bascik-build>
import { value } from 'renderer';
export default function () {
  return '<span data-testid="pkg">' + value + '</span>';
}
</script>
</body></html>`,
        );

        await runRealPackageBuild(root);
        expect(await readDistHtml(root, "index.html")).toContain(
          'data-testid="pkg">linked-version-one</span>',
        );

        // Same version, content change only (in-place linked workspace edit).
        await writeFixtureFile(
          root,
          "vendor/renderer/index.mjs",
          `export const value = "linked-version-two";`,
        );

        await runRealPackageBuild(root, ["--only", "index.html"]);
        const html = await readDistHtml(root, "index.html");
        expect(html).toContain('data-testid="pkg">linked-version-two</span>');
        expect(html).not.toContain("linked-version-one");
      } finally {
        await cleanupFixture(root);
      }
    }, 90000);
  }

  for (const workers of [false, true]) {
    it(`tracks subpath exports and a package that imports another package (workers=${workers})`, async () => {
      const root = packageFixtureRoot(`subgraph-${workers}`);
      try {
        await createPackageFixtureDirs(root);
        await writePackageBuildConfig(root, workers);

        // Base dependency (imported by the middle package's own subpath file).
        await writeFixtureFile(
          root,
          "node_modules/dep-base/package.json",
          JSON.stringify(
            {
              name: "dep-base",
              version: "1.0.0",
              type: "module",
              exports: { ".": "./index.mjs" },
            },
            null,
            2,
          ),
        );
        await writeFixtureFile(
          root,
          "node_modules/dep-base/index.mjs",
          `export const value = "base-A";`,
        );

        // Middle package: top-level + ./sub subpath, and its subpath file imports dep-base.
        await writeFixtureFile(
          root,
          "node_modules/audit-lib/package.json",
          JSON.stringify(
            {
              name: "audit-lib",
              version: "1.0.0",
              type: "module",
              exports: { ".": "./index.mjs", "./sub": "./sub.mjs" },
            },
            null,
            2,
          ),
        );
        await writeFixtureFile(
          root,
          "node_modules/audit-lib/index.mjs",
          `export const top = "lib-top-A";`,
        );
        await writeFixtureFile(
          root,
          "node_modules/audit-lib/sub.mjs",
          `import { value } from 'dep-base';\nexport const sub = "lib-sub:" + value;`,
        );

        await writeFixtureFile(
          root,
          "src/pages/index.html",
          `<!DOCTYPE html><html lang="en"><head><title>s</title></head><body>
<script data-bascik-build>
import { top } from 'audit-lib';
import { sub } from 'audit-lib/sub';
export default function () {
  return '<span data-testid="pkg">' + top + '|' + sub + '</span>';
}
</script>
</body></html>`,
        );

        await runRealPackageBuild(root);
        expect(await readDistHtml(root, "index.html")).toContain(
          'data-testid="pkg">lib-top-A|lib-sub:base-A</span>',
        );

        // Change dep-base (a transitive package input) in place.
        await writeFixtureFile(
          root,
          "node_modules/dep-base/index.mjs",
          `export const value = "base-B";`,
        );

        await runRealPackageBuild(root, ["--only", "index.html"]);
        const html = await readDistHtml(root, "index.html");
        expect(html).toContain(
          'data-testid="pkg">lib-top-A|lib-sub:base-B</span>',
        );
        expect(html).not.toContain("base-A");
      } finally {
        await cleanupFixture(root);
      }
    }, 90000);
  }

  // The script's own text names no package here: only its helper does.
  const HELPER_PAGE = (
    helper: string,
  ) => `<!DOCTYPE html><html lang="en"><head><title>Books</title></head><body>
<script data-bascik-build>
import { title } from '${helper}';
export default () => title();
</script>
</body></html>`;
  const HELPER = `import { value } from 'book-title';
export const title = () => '<cite>' + value + '</cite>';`;

  for (const workers of [false, true]) {
    it(`invalidates when a package imported by a helper's helper is upgraded (workers=${workers})`, async () => {
      const root = packageFixtureRoot(`helper-${workers}`);
      const install = (version: string, value: string) =>
        writeInstalledPackage(root, "book-title", "book-title", version, value);
      try {
        await createPackageFixtureDirs(root);
        await writePackageBuildConfig(root, workers);
        await install("1.0.0", "Emma");
        await writeFixtureFile(root, "src/lib/title.mjs", HELPER);
        await writeFixtureFile(
          root,
          "src/lib/index.mjs",
          `export { title } from './title.mjs';`,
        );
        await writeFixtureFile(
          root,
          "src/pages/index.html",
          HELPER_PAGE("../lib/index.mjs"),
        );
        await runRealPackageBuild(root);
        expect(await readDistHtml(root)).toContain("<cite>Emma</cite>");

        await install("2.0.0", "Persuasion");
        await runRealPackageBuild(root);
        expect(await readDistHtml(root)).toContain("<cite>Persuasion</cite>");

        // Nothing changed: the third build answers from the cache.
        const { stdout } = await runRealPackageBuild(root);
        expect(stdout).toContain("0 build scripts ran, 1 from cache");
      } finally {
        await cleanupFixture(root);
      }
    }, 90000);
  }

  for (const workers of [false, true]) {
    it(`runs a script that reads the clock in every build, and once for the pages that share it (workers=${workers})`, async () => {
      const root = packageFixtureRoot(`clock-${workers}`);
      try {
        await createPackageFixtureDirs(root);
        await writePackageBuildConfig(root, workers);
        await writeFixtureFile(
          root,
          "src/lib/printed.mjs",
          "export const printed = () => '<time>' + Date.now() + '</time>';",
        );
        await writeFixtureFile(
          root,
          "src/components/site-footer.html",
          `<footer>
<script data-bascik-build>
import { printed } from '../lib/printed.mjs';
export default () => printed();
</script>
<script data-bascik-build-once>export default () => '<b>' + new Date().getTime() + '</b>';</script>
<script data-bascik-build>export default () => '<cite>Emma</cite>';</script>
</footer>`,
        );
        for (const page of ["index", "about", "books"])
          await writeFixtureFile(
            root,
            `src/pages/${page}.html`,
            `<!DOCTYPE html><html lang="en"><head><title>${page}</title></head><body><site-footer></site-footer></body></html>`,
          );
        const times = async () => {
          const html = await readDistHtml(root);
          expect(html).toContain("<cite>Emma</cite>");
          const found = /<time>(\d+)<\/time>\s*<b>(\d+)<\/b>/.exec(html);
          return [Number(found?.[1]), Number(found?.[2])];
        };
        await runRealPackageBuild(root);
        const [build, once] = await times();

        const { stdout } = await runRealPackageBuild(root);
        const [nextBuild, nextOnce] = await times();
        expect(nextBuild).toBeGreaterThan(build);
        expect(nextOnce).toBeGreaterThan(once);
        // Six uses on three pages: the three without a clock are all cached.
        const ran = Number(/(\d+) build scripts? ran/.exec(stdout)?.[1]);
        expect(ran).toBeGreaterThanOrEqual(1);
        expect(ran).toBeLessThanOrEqual(3);
      } finally {
        await cleanupFixture(root);
      }
    }, 90000);
  }

  it("notices a copy of a package added to, then removed from, a shared folder outside the project", async () => {
    const root = packageFixtureRoot("shared-copy");
    const site = join(root, "site");
    try {
      await createPackageFixtureDirs(site);
      await writePackageBuildConfig(site, false);
      // Hoisted above both the site and the shared folder.
      await writeInstalledPackage(
        root,
        "book-title",
        "book-title",
        "1.0.0",
        "the hoisted copy",
      );
      await writeFixtureFile(root, "shared/lib/title.mjs", HELPER);
      await writeFixtureFile(
        site,
        "src/pages/index.html",
        HELPER_PAGE("../../../shared/lib/title.mjs"),
      );
      await runRealPackageBuild(site);
      expect(await readDistHtml(site)).toContain("the hoisted copy");

      const shared = join(root, "shared");
      await writeInstalledPackage(
        shared,
        "book-title",
        "book-title",
        "1.0.0",
        "the shared copy",
      );
      await runRealPackageBuild(site);
      expect(await readDistHtml(site)).toContain("the shared copy");

      await cleanupFixture(join(shared, "node_modules"));
      await runRealPackageBuild(site);
      expect(await readDistHtml(site)).toContain("the hoisted copy");
    } finally {
      await cleanupFixture(root);
    }
  }, 90000);

  describe("cache-hit guarantees", () => {
    it("keeps emitting identical output for an unchanged package (worker and serial)", async () => {
      // Run the same fixture twice per mode without touching the package.
      for (const workers of [false, true]) {
        const root = packageFixtureRoot(`unchanged-${workers}`);
        try {
          await createPackageFixtureDirs(root);
          await writePackageBuildConfig(root, workers);
          await writeInstalledPackage(
            root,
            "stable-pkg",
            "stable-pkg",
            "1.0.0",
            "stable-value",
          );
          await writeFixtureFile(
            root,
            "src/pages/index.html",
            `<!DOCTYPE html><html lang="en"><head><title>u</title></head><body>
<script data-bascik-build>
import { value } from 'stable-pkg';
export default function () {
  return '<span data-testid="pkg">' + value + '</span>';
}
</script>
</body></html>`,
          );

          await runRealPackageBuild(root);
          const first = await readDistHtml(root, "index.html");
          expect(first).toContain("stable-value");

          // Unchanged inputs: identical artifact bytes across a fresh process.
          await runRealPackageBuild(root);
          const second = await readDistHtml(root, "index.html");
          expect(second).toEqual(first);
          expect(second).toContain("stable-value");
        } finally {
          await cleanupFixture(root);
        }
      }
    }, 120000);

    it("preserves a missing-package marker so resolution failure stays a cache miss, not a stale replay", async () => {
      const root = packageFixtureRoot("missing");
      try {
        await createPackageFixtureDirs(root);
        await writePackageBuildConfig(root, false);
        await writeFixtureFile(
          root,
          "src/pages/index.html",
          `<!DOCTYPE html><html lang="en"><head><title>m</title></head><body>
<script data-bascik-build>
import { value } from 'not-installed-pkg';
export default function () {
  return '<span data-testid="pkg">' + value + '</span>';
}
</script>
</body></html>`,
        );

        // Fresh process: resolution fails at execute time; build error surfaced
        // and the CLI exits non-zero. Capture stderr rather than letting the
        // helper throw.
        let failureStderr = "";
        try {
          await runRealPackageBuild(root);
        } catch (err) {
          failureStderr = String((err as { stderr?: string })?.stderr ?? err);
        }
        expect(failureStderr).toMatch(
          /ERR_MODULE_NOT_FOUND|Cannot find|not-installed-pkg/,
        );

        // Install it, then a fresh build resolves and emits content (no stale replay).
        await writeInstalledPackage(
          root,
          "not-installed-pkg",
          "not-installed-pkg",
          "1.0.0",
          "now-installed",
        );
        await runRealPackageBuild(root);
        const html = await readDistHtml(root, "index.html");
        expect(html).toContain('data-testid="pkg">now-installed</span>');
      } finally {
        await cleanupFixture(root);
      }
    }, 90000);
  });
});
