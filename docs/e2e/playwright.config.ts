import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseE2ePort } from "./site.ts";

// Recompute every reused scoping result and fail on any difference (scoping-template.ts).
process.env.BASCIK_VERIFY_SCOPING_TEMPLATES ??= "1";

const e2eDir = fileURLToPath(new URL(".", import.meta.url));
const pkgIndex = join(e2eDir, "../../pkg/dist/index.js");
const e2ePort = parseE2ePort(process.env.BASCIK_E2E_PORT);
const baseURL = `http://localhost:${e2ePort}`;
// e2e/bascik.config.ts builds into docs/.e2e/dist (site.ts), so a running `yarn docs:dev` (port 8080, docs/dist)
// and this run never share an output directory, a private .bascik folder, or a port.
const bascik = `node ${pkgIndex} --config e2e/bascik.config.ts`;
// The newsletter pages post to the newsletter service. The run starts that service on this machine (workerd, a
// local database, a made-up Gmail; newsletter/scripts/local.ts) and builds the docs pointing at it, so
// newsletter.spec.ts signs up, confirms and unsubscribes for real without anything leaving the machine. The form
// renders Turnstile with Cloudflare's always-passing test key; newsletter.spec.ts serves a made-up widget in its
// place, and the local service's made-up siteverify accepts its token.
const newsletterPort = e2ePort + 200;
const newsletterURL = `http://127.0.0.1:${newsletterPort}`;
process.env.NEWSLETTER_E2E_URL = newsletterURL;
process.env.NEWSLETTER_E2E_GMAIL_URL = `http://127.0.0.1:${newsletterPort + 1}`;

export default defineConfig({
  testDir: "./",
  // Runs after the web server is up: pays the server's first-request compression of the search index.
  globalSetup: "./warm-server.ts",
  workers: 4,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL,
    headless: true,
  },
  webServer: [
    {
      command: `node scripts/build.ts && NEWSLETTER_PORT=${newsletterPort} NEWSLETTER_SITE_ORIGIN=${baseURL} node scripts/serve-local.ts`,
      cwd: join(e2eDir, "../../newsletter"),
      url: newsletterURL,
      reuseExistingServer:
        !process.env.CI && Boolean(process.env.BASCIK_E2E_PORT),
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: `NODE_OPTIONS=--disable-warning=ExperimentalWarning BASCIK_SITE_URL=https://bascik.dev NEWSLETTER_API_URL=${newsletterURL} NEWSLETTER_TURNSTILE_SITE_KEY=1x00000000000000000000BB ${bascik} --build && NODE_OPTIONS=--disable-warning=ExperimentalWarning ${bascik} --server --port ${e2ePort}`,
      cwd: join(e2eDir, ".."),
      url: baseURL,
      // The build runs before the server starts, and the sidebar's "On this page" script reruns for every page
      // (it reads the page's Markdown, which the script cache cannot see), so a build can pass Playwright's 60s default.
      timeout: 180_000,
      // A server already on the port is used only when BASCIK_E2E_PORT names it (one started with `yarn e2e:serve`).
      // Otherwise a taken port fails the run instead of testing whatever answers there.
      reuseExistingServer:
        !process.env.CI && Boolean(process.env.BASCIK_E2E_PORT),
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
