import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// Recompute every reused scoping result and fail on any difference (scoping-template.ts).
process.env.BASCIK_VERIFY_SCOPING_TEMPLATES ??= "1";

// Each main lane builds into its own output directory (pkg/e2e and
// base-fixture read it as directory.out) so the lanes can run at the same
// time without one lane's build or dev-server cleanup erasing another's.
// Set before the webServer commands start, so it reaches them and the workers.
process.env.BASCIK_E2E_OUT ??= "dist-static";
const outName = process.env.BASCIK_E2E_OUT;

const e2eDir = fileURLToPath(new URL(".", import.meta.url));
const pkgDir = join(e2eDir, "..");
const baseFixtureDir = join(e2eDir, "base-fixture");
/** Specs that run against base-fixture (base path, opt-in name scoping, no custom minifier). */
const BASE_FIXTURE_SPECS = [
  "**/base-serving.test.ts",
  "**/base-name-scoping.test.ts",
  "**/base-raw-text-end.test.ts",
];
const staticTestIgnore = [
  // Dedicated to the symlink-enabled live-dev fixture.
  "**/static-asset-symlinks.test.ts",
  "**/server-scripts.test.ts",
  // The static harness (e2e/server.ts) serves files and cannot execute server
  // scripts; the `<script type="text/bascik-server" data-bascik-server-id>`
  // placeholder is inert. Static output therefore cannot stream, and this
  // suite would only fail for the wrong reason here.
  "**/server-scripts-stream.test.ts",
  // Request-time components (prompt 157) render server-script output, which
  // the static harness never runs. Ignored rather than skipped from inside:
  // detecting the lane from a response would read an unspliced marker or
  // placeholder, the very failure that suite exists to catch, as a skip.
  "**/server-components.test.ts",
  "**/api-routes.test.ts",
  "**/dev-server-reload.test.ts",
  // Starts its own dev server in a temporary project (audit 159 finding 43).
  "**/dev-boot-component-error.test.ts",
  "**/prod-server.test.ts",
  "**/preserve-server-form.test.ts",
  // Content-hash ETags, cache-control mapping, and 304 revalidation are
  // Bascik server features (mem.ts / server.ts). The static build config
  // serves dist/ with a minimal harness server that has none of this, so
  // this suite only runs against playwright.server*.config.ts.
  "**/caching-layer.test.ts",
  // Byte ranges (audit 159 finding 34) are a Bascik server feature; the
  // static harness answers every request with the whole file.
  "**/range-requests.test.ts",
  // The security headers, HSTS, private dynamic pages and dotfile 404s are
  // Bascik server features; the static harness sends none of them.
  "**/security-defaults.test.ts",
  // bascik-add-dev exercises dynamic component addition during live dev watching
  "**/bascik-add-dev.test.ts",
  // Dev-exec lifecycle runs against its own exec-fixture config
  "**/dev-exec-lifecycle.test.ts",
  // Spawns the CLI in temporary projects; runs in its own lane.
  "**/exec-error-policy.test.ts",
];

export default defineConfig({
  testDir: "./tests",
  // Own results dir (pkg/test-results/static): Playwright clears its outputDir at
  // run start and keeps .last-run.json there, so lanes must not share one.
  outputDir: "../test-results/static",
  workers: 4,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: "http://localhost:4200",
    headless: true,
  },
  projects: [
    {
      name: "default",
      testIgnore: [...staticTestIgnore, ...BASE_FIXTURE_SPECS],
    },
    {
      name: "base-static",
      testMatch: BASE_FIXTURE_SPECS,
      use: { baseURL: "http://localhost:9550" },
    },
  ],
  webServer: [
    {
      // 1. Build the fixture site using the current pkg dist.
      //    BASCIK_SITE_URL is set through the harness (not a checked-in .env or
      //    config key) so the tests prove the environment-variable path works.
      // 2. Serve the lane's output dir with the minimal static file server.
      command: `BASCIK_SITE_URL=http://localhost:4200 node ${pkgDir}/dist/index.js --build && node server.ts 4200 ${outName}`,
      cwd: e2eDir,
      url: "http://localhost:4200/scope-test",
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: `BASCIK_SITE_URL=http://localhost:9550 node ${pkgDir}/dist/index.js --build && node ../server.ts 9550 ${outName} /sub/`,
      cwd: baseFixtureDir,
      url: "http://localhost:9550/sub/",
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
