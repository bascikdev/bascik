import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PORT } from "../playwright.config.ts";

// The studio's page names its icon (/api/theme/icon.svg: the theme's
// icon, else its logo, else the studio's own square icon), so the browser
// never asks for a missing /favicon.ico. Loading the studio answers no
// request with a 4xx and logs no error, with and without a theme. The
// headless shell asks for no icon at all, so these tests run in full
// Chromium, which does.
test.use({ channel: "chromium" });

const HERE = import.meta.dirname;
const STUDIO_PORT = PORT + 40;
const FRAMES_PORT = PORT + 41;
const STUDIO = `http://localhost:${STUDIO_PORT}`;
const THEME_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="#7a1f5c"/></svg>';
const THEME_LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#7a1f5c"/></svg>';

let base = "";
let studio: ChildProcess | undefined;

test.afterAll(async () => {
  if (studio && studio.exitCode === null) {
    const exited = new Promise((done) => studio!.once("exit", done));
    studio.kill("SIGTERM");
    await exited;
  }
  if (base) rmSync(base, { recursive: true, force: true });
});

/** A themed studio (with a logo and an icon) on STUDIO_PORT, started once. */
async function themedStudio(): Promise<void> {
  if (studio) return;
  base = mkdtempSync(join(tmpdir(), "bascik-studio-icon-"));
  for (const folder of ["fixture", "shared-components"]) {
    cpSync(join(HERE, folder), join(base, folder), { recursive: true });
  }
  const theme = join(base, "theme");
  mkdirSync(theme);
  writeFileSync(
    join(theme, "theme.json"),
    JSON.stringify({ name: "Acme Sites", label: "Acme Sites" }),
  );
  writeFileSync(join(theme, "theme.css"), "");
  writeFileSync(join(theme, "logo.svg"), THEME_LOGO);
  writeFileSync(join(theme, "icon.svg"), THEME_ICON);
  studio = spawn(
    process.execPath,
    [
      join(HERE, "..", "src", "cli.ts"),
      join(base, "fixture"),
      "--port",
      String(STUDIO_PORT),
      "--project-port",
      String(FRAMES_PORT),
      "--theme",
      theme,
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  await expect
    .poll(
      async () =>
        (await fetch(`${STUDIO}/api/canvas`).catch(() => null))?.status ?? 0,
      { timeout: 45_000 },
    )
    .toBe(200);
}

/**
 * Opens the studio at `url` and answers the icon it loaded and every
 * request that failed (4xx and up, or not answered) and console error,
 * for the studio's page and its frames.
 */
async function load(page: Page, url: string) {
  const failed: string[] = [];
  const errors: string[] = [];
  let icon: { url: string; type: string; body: string } | null = null;
  page.on("response", async (response) => {
    if (response.status() >= 400) {
      failed.push(`${response.status()} ${response.url()}`);
    }
    if (new URL(response.url()).pathname === "/favicon.ico") {
      failed.push(`asked for ${response.url()}`);
    }
    if (response.request().resourceType() === "other" && response.ok()) {
      const type = response.headers()["content-type"] ?? "";
      if (type.startsWith("image/")) {
        icon = { url: response.url(), type, body: await response.text() };
      }
    }
  });
  page.on("requestfailed", (request) => {
    // A frame's page reloaded by live reload cancels its own reads.
    if (request.failure()?.errorText !== "net::ERR_ABORTED") {
      failed.push(`${request.failure()?.errorText} ${request.url()}`);
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(`${message.text()} ${message.location().url}`);
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  await expect(page.getByTestId("studio-frame").first()).toBeVisible();
  await expect.poll(() => icon, { timeout: 10_000 }).not.toBeNull();
  // Two refreshes of the canvas, so their reads are seen too.
  await page.waitForTimeout(3500);
  return { failed, errors, icon: icon! };
}

/** The width and height of an SVG by its viewBox (or width and height). */
function sizeOf(svg: string): [number, number] {
  const box = /viewBox="[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/.exec(
    svg,
  );
  if (box) return [Number(box[1]), Number(box[2])];
  const width = /width="([\d.]+)"/.exec(svg);
  const height = /height="([\d.]+)"/.exec(svg);
  return [Number(width?.[1]), Number(height?.[1])];
}

test("without a theme, the icon is the studio's own square icon and nothing fails", async ({
  page,
}) => {
  const { failed, errors, icon } = await load(page, "/");
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
  // /api/theme/icon.svg leads to the studio's own /icon.svg.
  expect(new URL(icon.url).pathname).toBe("/icon.svg");
  expect(icon.type).toContain("image/svg+xml");
  // A browser draws an icon in a square: a wide one is a thin strip.
  const [width, height] = sizeOf(icon.body);
  expect(width).toBeGreaterThan(0);
  expect(width).toBe(height);
});

test("with a theme, the icon is the theme's icon and nothing fails", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await themedStudio();
  const { failed, errors, icon } = await load(page, `${STUDIO}/`);
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
  expect(new URL(icon.url).pathname).toBe("/api/theme/icon.svg");
  expect(icon.body).toBe(THEME_ICON);
});

test("a theme with a logo and no icon: the icon address leads to its logo", async () => {
  test.setTimeout(90_000);
  await themedStudio();
  rmSync(join(base, "theme", "icon.svg"));
  const response = await fetch(`${STUDIO}/api/theme/icon.svg`, {
    redirect: "manual",
  });
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/api/theme/logo.svg");
  const logo = await fetch(`${STUDIO}/api/theme/logo.svg`);
  expect(await logo.text()).toBe(THEME_LOGO);
});

test("without a theme, the icon address redirects to the studio's own, never a 404", async () => {
  const response = await fetch(`http://localhost:${PORT}/api/theme/icon.svg`, {
    redirect: "manual",
  });
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/icon.svg");
});
