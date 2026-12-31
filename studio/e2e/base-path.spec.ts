import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existingCanvas, PORT } from "../playwright.config.ts";

// A site published under a path: its config sets base "/shop", in its
// default export and for dev. The frames show its pages, with their styles
// and links, and its config file is left as it was.

const HERE = import.meta.dirname;
const STUDIO_PORT = PORT + 50;
const STUDIO = `http://localhost:${STUDIO_PORT}`;
const CONFIG = `export default {
  base: "/shop",
  directory: { components: ["src/components", "../shared-components"] },
};
export const dev = { base: "/shop" };
`;

let base = "";
let studio: ChildProcess | undefined;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  base = mkdtempSync(join(tmpdir(), "bascik-studio-base-path-"));
  for (const folder of ["fixture", "shared-components"]) {
    cpSync(join(HERE, folder), join(base, folder), { recursive: true });
  }
  const project = join(base, "fixture");
  writeFileSync(join(project, "bascik.config.ts"), CONFIG);
  const home = join(project, "src", "pages", "index.html");
  writeFileSync(
    home,
    readFileSync(home, "utf8").replace(
      "</main>",
      '<a href="/about">About us</a></main>',
    ),
  );
  existingCanvas(project);
  studio = spawn(
    process.execPath,
    [
      join(HERE, "..", "src", "cli.ts"),
      project,
      "--port",
      String(STUDIO_PORT),
      "--project-port",
      String(STUDIO_PORT + 1),
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  await expect
    .poll(
      async () =>
        (await fetch(`${STUDIO}/api/canvas`).catch(() => null))?.status ?? 0,
      { timeout: 90_000 },
    )
    .toBe(200);
});

test.afterAll(async () => {
  if (studio && studio.exitCode === null) {
    const exited = new Promise((done) => studio!.once("exit", done));
    studio.kill("SIGTERM");
    await exited;
  }
  if (base) rmSync(base, { recursive: true, force: true });
});

test('a site with base "/shop" shows its pages in frames', async ({ page }) => {
  const failed: string[] = [];
  page.on("response", (response) => {
    if (response.status() >= 400) {
      failed.push(`${response.status()} ${response.url()}`);
    }
  });
  const styles = page.waitForResponse((response) =>
    response.url().endsWith("/css/styles.css"),
  );
  await page.goto(STUDIO);
  const frame = (name: string) => page.frameLocator(`iframe[title="${name}"]`);
  await expect(
    frame("index.html").getByRole("heading", { name: "Corner Bookshop" }),
  ).toBeVisible();
  await expect(
    frame("about.html").getByRole("heading", { name: "About" }),
  ).toBeVisible();
  await expect(
    frame("index.html").getByRole("link", { name: "About us" }),
  ).toHaveAttribute("href", "/about");
  expect((await styles).ok()).toBe(true);
  expect(failed).toEqual([]);
  expect(readFileSync(join(base, "fixture", "bascik.config.ts"), "utf8")).toBe(
    CONFIG,
  );
});
