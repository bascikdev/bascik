import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("playwright-core");
  vi.resetModules();
  delete process.env.CHROMIUM_PATH;
});

/** browser.ts with a playwright-core whose launch always fails. */
async function withoutChromium() {
  const launch = vi.fn(async (options: object) => {
    throw new Error(
      `browserType.launch: Executable doesn't exist (${JSON.stringify(options)})\nmore lines`,
    );
  });
  vi.doMock("playwright-core", () => ({ chromium: { launch } }));
  return { launch, ...(await import("./browser.ts")) };
}

test("with no Chromium, the review says how to install one, after trying Playwright's and Chrome", async () => {
  const { launch, launchChromium, INSTALL_COMMAND } = await withoutChromium();
  await expect(launchChromium()).rejects.toThrow(
    `Review needs a Chromium, and none could start. Install one with: ${INSTALL_COMMAND} (or install Google Chrome, or set CHROMIUM_PATH to a Chromium executable). Tried: browserType.launch: Executable doesn't exist ({}) / browserType.launch: Executable doesn't exist ({"channel":"chrome"})`,
  );
  expect(launch).toHaveBeenCalledTimes(2);
});

test("a CHROMIUM_PATH that does not start is named, and nothing else is tried", async () => {
  process.env.CHROMIUM_PATH = "/no/such/chromium";
  const { launch, launchChromium } = await withoutChromium();
  await expect(launchChromium()).rejects.toThrow(
    "Review could not start the Chromium at CHROMIUM_PATH (/no/such/chromium): browserType.launch: Executable doesn't exist",
  );
  expect(launch).toHaveBeenCalledTimes(1);
});
