/**
 * What happens to a real send once a person connects a generated form, checked
 * with a stand-in provider: `npm test` and `npm run e2e` send nothing, and the
 * running site sends.
 *
 * Each project here is a real scaffold with the stand-in's call written where
 * the template's own comment says the provider goes, tested by the generated
 * Vitest and Playwright configs (on a free port instead of 8080).
 */
import { chromium } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { scaffold, type Adapter } from "../scaffold.ts";
import { templateNamed } from "../templates.ts";
import { ANSWER_OUTSIDE_POSTS } from "./outside-posts.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const BASCIK_CLI = join(REPO_ROOT, "pkg/bin/bascik.js");
const require = createRequire(import.meta.url);
const VITEST_CLI = join(
  dirname(require.resolve("vitest/package.json")),
  "vitest.mjs",
);
const PLAYWRIGHT_CLI = join(REPO_ROOT, "node_modules/@playwright/test/cli.js");

/** The stand-in provider: counts what reaches it. */
let provider: Server;
let providerUrl = "";
let received: string[] = [];
const roots: string[] = [];

const listen = (server: Server): Promise<number> =>
  new Promise((done) =>
    server.listen(0, "127.0.0.1", () =>
      done((server.address() as AddressInfo).port),
    ),
  );

async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((done) => probe.close(done));
  return port;
}

beforeAll(async () => {
  provider = createServer((request, response) => {
    // A browser asks with OPTIONS before a PUT to another host.
    if (request.method !== "OPTIONS") received.push(request.url ?? "");
    request.resume();
    response.writeHead(200, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "PUT",
    });
    response.end("{}");
  });
  providerUrl = `http://127.0.0.1:${await listen(provider)}/send`;
});
afterEach(() => {
  received = [];
});
afterAll(async () => {
  provider.closeAllConnections();
  await new Promise((done) => provider.close(done));
  await Promise.all(
    roots.map((root) =>
      rm(root, { recursive: true, force: true, maxRetries: 5 }),
    ),
  );
});

/** The environment a person's shell has: no BASCIK_CHECKS, whatever runs this suite. */
function shell(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
  delete env.BASCIK_CHECKS;
  delete env.BASCIK_SITE_URL;
  delete env.FORCE_COLOR;
  return env;
}

const run = (
  cwd: string,
  args: string[],
): Promise<{ code: number; output: string }> =>
  new Promise((done) =>
    execFile(
      process.execPath,
      args,
      { cwd, env: shell(), timeout: 150_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) =>
        done({
          code: error ? Number(error.code) || 1 : 0,
          output: `${stdout}\n${stderr}`,
        }),
    ),
  );

/** Replaces text that must be in the file exactly once, so a reworded template fails here by name. */
async function edit(path: string, from: string, to: string): Promise<void> {
  const text = await readFile(path, "utf8");
  expect(text.split(from), `${path}: ${from}`).toHaveLength(2);
  await writeFile(
    path,
    text.replace(from, () => to),
  );
}

async function project(
  template: string,
  adapter?: Adapter,
): Promise<{ site: string; port: number }> {
  const root = await mkdtemp(join(tmpdir(), `bascik-sends-${template}-`));
  roots.push(root);
  await scaffold("site", root, { template: templateNamed(template), adapter });
  const site = join(root, "site");
  await symlink(
    await realpath(join(REPO_ROOT, "node_modules")),
    join(site, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const port = await freePort();
  const config = join(site, "e2e/playwright.config.ts");
  const text = await readFile(config, "utf8");
  await writeFile(config, text.replaceAll("8080", String(port)));
  return { site, port };
}

const e2e = (site: string, grep: string) =>
  run(site, [
    PLAYWRIGHT_CLI,
    "test",
    "--config",
    "e2e/playwright.config.ts",
    "--reporter=line",
    "--grep",
    grep,
  ]);

/** Runs `use` against the built site, served as `npx bascik --server` serves it. */
async function serving(
  site: string,
  port: number,
  use: (origin: string) => Promise<void>,
): Promise<void> {
  const server = spawn(
    process.execPath,
    [BASCIK_CLI, "--server", "--port", String(port)],
    { cwd: site, env: shell(), stdio: "ignore" },
  );
  const exited = new Promise((done) => server.once("exit", done));
  try {
    const origin = `http://localhost:${port}`;
    await expect
      .poll(
        () =>
          fetch(origin).then(
            (response) => response.ok,
            () => false,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    await use(origin);
  } finally {
    server.kill();
    await exited;
  }
}

describe("landing template with an adapter: a provider added where the comment says", () => {
  it("misuse: npm test and npm run e2e post valid addresses and send nothing; the running site sends", async () => {
    const { site, port } = await project("landing", "cloudflare");
    await edit(
      join(site, "src/api/waitlist.ts"),
      "// Save result.value with your email provider here.",
      `await fetch("${providerUrl}", { method: "POST", body: result.value.email });\n    //`,
    );

    const unit = await run(site, [VITEST_CLI, "run", "src/api"]);
    expect(unit.code, unit.output).toBe(0);
    expect(received, "npm test").toEqual([]);

    const browser = await e2e(site, "sign-up form accepts|waitlist API");
    expect(browser.code, browser.output).toBe(0);
    expect(browser.output).toContain("2 passed");
    expect(received, "npm run e2e").toEqual([]);

    await serving(site, port, async (origin) => {
      const response = await fetch(`${origin}/api/waitlist`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "reader@example.com" }),
      });
      expect(response.status).toBe(201);
    });
    expect(received, "the running site").toEqual(["/send"]);
  }, 240_000);
});

describe("templates whose form is sent from the browser: a form service on another host", () => {
  const SEND = `await fetch("PROVIDER", { method: "METHOD", body: new FormData(form) })`;
  it.each([
    [
      "default",
      "PUT",
      "src/components/contact-form/contact-form.html",
      "// Nothing receives the form yet:",
      `void (async () => { ${SEND}; })();\n    //`,
    ],
    [
      "default",
      "POST",
      "src/components/contact-form/contact-form.html",
      "// Nothing receives the form yet:",
      `void (async () => { ${SEND}; })();\n    //`,
    ],
    [
      "corporate",
      "POST",
      "src/components/contact-form/contact-form.ts",
      "// Nothing receives the form yet:",
      `void (async () => { ${SEND}; })();\n  //`,
    ],
    [
      "portfolio",
      "POST",
      "src/components/contact-form/contact-form.html",
      "// Nothing receives the form yet:",
      `void (async () => { ${SEND}; })();\n    //`,
    ],
    [
      "landing",
      "POST",
      "src/components/waitlist-signup/waitlist-signup.html",
      "const send = async (): Promise<string> => '';",
      `const send = async (): Promise<string> => { ${SEND}; return ''; };`,
    ],
  ])(
    "misuse: the %s template's browser test submits the form with %s and the service gets nothing",
    async (template, method, file, from, to) => {
      const { site } = await project(template);
      await edit(
        join(site, file),
        from,
        to.replace("PROVIDER", providerUrl).replace("METHOD", method),
      );
      const grep = "form (answers|says|reports|accepts)";

      const guarded = await e2e(site, grep);
      expect(guarded.code, guarded.output).toBe(0);
      expect(guarded.output).toContain("1 passed");
      expect(received).toEqual([]);

      // Without the spec's answer for other hosts, the same test does send.
      const spec = join(site, "e2e/app.spec.ts");
      const text = await readFile(spec, "utf8");
      const block = [
        ANSWER_OUTSIDE_POSTS,
        ANSWER_OUTSIDE_POSTS.replaceAll("'", '"'),
      ].find((candidate) => text.includes(candidate));
      expect(block, "the spec answers for other hosts").toBeDefined();
      await writeFile(spec, text.replace(block!, ""));
      const open = await e2e(site, grep);
      expect(open.code, open.output).toBe(0);
      expect(received).toEqual(["/send"]);
    },
    240_000,
  );
});

describe("the contact form example copied into a new project, as its docs page says", () => {
  /** Deletes the template's own form and copies the example's three files, with no --force. */
  async function copyExampleForm(site: string): Promise<void> {
    const { createExamplesBundle } = (await import(
      pathToFileURL(join(REPO_ROOT, "docs/scripts/examples-bundle.ts")).href
    )) as { createExamplesBundle(dir: string): Promise<unknown> };
    const bundle = join(site, "../examples.json");
    await writeFile(
      bundle,
      JSON.stringify(await createExamplesBundle(join(REPO_ROOT, "examples"))),
    );
    await rm(join(site, "src/components/contact-form"), { recursive: true });
    const added = await run(site, [
      join(REPO_ROOT, "skills/bascik/scripts/add-example.mjs"),
      "contact-form",
      "--source",
      bundle,
    ]);
    expect(added.code, added.output).toBe(0);
    expect(added.output).toContain("3 files written");
  }

  it.each(["default", "corporate", "portfolio"])(
    "%s: the checks, the build and npm test pass, and the button has the site's own color",
    async (template) => {
      const { site, port } = await project(template);
      await copyExampleForm(site);
      for (const args of [
        [BASCIK_CLI, "--check"],
        [VITEST_CLI, "run"],
        [BASCIK_CLI, "--build", "--site-url", "https://example.com"],
      ]) {
        const result = await run(site, args);
        expect(result.code, result.output).toBe(0);
      }
      const browser = await chromium.launch();
      try {
        await serving(site, port, async (origin) => {
          const page = await browser.newPage();
          await page.goto(`${origin}/contact`);
          const button = page.getByTestId("contact-form-submit");
          const [actual, own] = await button.evaluate((element) => {
            const { style } = document.body;
            style.background = "var(--accent, var(--brand))";
            return [element, document.body].map(
              (each) => getComputedStyle(each).backgroundColor,
            );
          });
          expect(own).toMatch(/^rgb\(/);
          expect(actual).toBe(own);
          expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(
            44,
          );
          // At phone width the form stands clear of what is above it.
          await page.setViewportSize({ width: 375, height: 900 });
          const gap = await page
            .getByTestId("contact-form")
            .evaluate((form) => {
              const above =
                form.previousElementSibling ??
                form.parentElement!.previousElementSibling!;
              return (
                form.getBoundingClientRect().top -
                above.getBoundingClientRect().bottom
              );
            });
          expect(gap).toBeGreaterThanOrEqual(24);
        });
      } finally {
        await browser.close();
      }
    },
    240_000,
  );

  it("default: npm run e2e passes and keeps nothing; the running site keeps the message", async () => {
    const { site, port } = await project("default");
    await copyExampleForm(site);
    const browser = await e2e(site, "contact form answers");
    expect(browser.code, browser.output).toBe(0);
    expect(browser.output).toContain("1 passed");
    expect(existsSync(join(site, ".messages"))).toBe(false);

    await serving(site, port, async (origin) => {
      const response = await fetch(`${origin}/api/contact`, {
        method: "POST",
        body: new URLSearchParams({
          name: "Mara Quill",
          email: "mara@example.com",
          message: "Is Persuasion in stock?",
        }),
        redirect: "manual",
      });
      expect(response.status).toBe(303);
    });
    const read = await run(site, ["src/lib/messages.ts"]);
    expect(read.output).toContain("message: Is Persuasion in stock?");
  }, 240_000);
});
