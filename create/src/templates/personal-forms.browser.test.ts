/**
 * What a visitor sees after sending a template's contact form with JavaScript
 * off, in a real build served by `bascik --server`: a note that the form needs
 * JavaScript, nothing they typed in the address, and no word that it was sent.
 */
import { chromium, type Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { scaffold } from "../scaffold.ts";
import { templateNamed } from "../templates.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const BASCIK_CLI = join(REPO_ROOT, "pkg/bin/bascik.js");
const ENV = { ...process.env, BASCIK_SITE_URL: "https://books.example" };

const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
};

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

/** Runs `use` against a new site, built and served as a visitor gets it. */
async function withSite(
  template: string,
  use: (origin: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bascik no script-"));
  let server: ChildProcess | undefined;
  try {
    await scaffold("site", root, { template: templateNamed(template) });
    const site = join(root, "site");
    await symlink(
      await realpath(join(REPO_ROOT, "node_modules")),
      join(site, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await promisify(execFile)(process.execPath, [BASCIK_CLI, "--build"], {
      cwd: site,
      env: ENV,
    });
    const port = await freePort();
    server = spawn(
      process.execPath,
      [BASCIK_CLI, "--server", "--port", String(port)],
      { cwd: site, env: ENV, stdio: "ignore" },
    );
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
    if (server && server.exitCode === null) {
      const exited = new Promise((done) => server!.once("exit", done));
      server.kill();
      await exited;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

describe("a contact form sent with JavaScript off", () => {
  it.each([
    ["default", "/contact", "contact-form"],
    ["corporate", "/contact", "contact-form"],
    ["portfolio", "/contact", "contact-form"],
    ["landing", "/", "waitlist-signup"],
  ])(
    "%s: keeps the visitor's words out of the address and does not say they were sent",
    async (template, path, form) => {
      await withSite(template, async (origin) => {
        const page = await browser.newPage({ javaScriptEnabled: false });
        try {
          await page.goto(origin + path);
          // getByText skips <noscript>, so the note is found by its element.
          const note = page.locator("form noscript p");
          expect(await note.isVisible()).toBe(true);
          expect(await note.innerText()).toBe(
            "This form needs JavaScript to send.",
          );
          await page.getByTestId(`${form}-name`).fill("Jane");
          await page.getByTestId(`${form}-email`).fill("jane@example.com");
          if (form === "contact-form")
            await page
              .getByTestId(`${form}-message`)
              .fill("Is Persuasion back in stock soon?");
          if (template === "corporate")
            await page.getByTestId(`${form}-topic`).selectOption("other");
          const [response] = await Promise.all([
            page.waitForResponse(
              (answer) => answer.request().method() === "POST",
            ),
            page.getByTestId(`${form}-submit`).click(),
          ]);
          // Nothing on this site takes the form, and the server says so.
          expect(response.status()).toBe(405);
          await page.waitForLoadState();
          expect(page.url()).toBe(origin + path);
          expect(await page.locator("body").innerText()).not.toMatch(
            /thank|sent/i,
          );
        } finally {
          await page.close();
        }
      });
    },
    90_000,
  );
});
