/**
 * The Chromium a review runs in. The studio depends on `playwright-core` (the
 * same version as the repository's `@playwright/test`, kept equal by a test)
 * for the driver; a browser comes from, in order:
 *
 * 1. `CHROMIUM_PATH`, an executable the person names (as the studio's own
 *    Playwright config reads it);
 * 2. the Chromium Playwright installs (`npx playwright-core install
 *    chromium`; CI's `npx playwright install chromium` installs the same
 *    one, since the versions are equal);
 * 3. Google Chrome, installed the usual way (Playwright's `chrome` channel).
 *
 * When none starts, the review says so with the command that installs one.
 */
import { createRequire } from "node:module";
import type { Browser } from "playwright-core";

const PLAYWRIGHT_VERSION = (
  createRequire(import.meta.url)("playwright-core/package.json") as {
    version: string;
  }
).version;

export const INSTALL_COMMAND = `npx playwright-core@${PLAYWRIGHT_VERSION} install chromium`;

/** Start a headless Chromium. The caller closes it. */
export async function launchChromium(): Promise<Browser> {
  const { chromium } = await import("playwright-core");
  const path = process.env.CHROMIUM_PATH;
  if (path) {
    try {
      return await chromium.launch({ executablePath: path });
    } catch (error) {
      throw new Error(
        `Review could not start the Chromium at CHROMIUM_PATH (${path}): ${firstLine(error)}`,
      );
    }
  }
  const tried: string[] = [];
  for (const options of [{}, { channel: "chrome" }]) {
    try {
      return await chromium.launch(options);
    } catch (error) {
      tried.push(firstLine(error));
    }
  }
  throw new Error(
    `Review needs a Chromium, and none could start. Install one with: ${INSTALL_COMMAND} (or install Google Chrome, or set CHROMIUM_PATH to a Chromium executable). Tried: ${tried.join(" / ")}`,
  );
}

const firstLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "unknown error";
