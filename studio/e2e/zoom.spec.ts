import { expect, test, type Page } from "@playwright/test";

// Pinch, Ctrl+wheel and Ctrl +/- zoom the canvas wherever the pointer is,
// over a frame too, and never the browser's page: over a ready frame its
// page (in-frame.js) sends the gesture to the canvas; over a frame whose
// page is not ready, the frame takes no pointer and the canvas catches it.

const zoom = async (page: Page) =>
  Number(
    (await page.getByTestId("studio-canvas-fit").innerText()).replace("%", ""),
  );

const index = (page: Page) =>
  page
    .getByTestId("studio-frame")
    .filter({ has: page.locator('iframe[title="index.html"]') });

/** Ctrl+wheel in, with the pointer over the middle of `index.html`'s page. */
async function pinchOverIndex(page: Page): Promise<void> {
  const box = (await index(page).locator("iframe").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -300);
  await page.keyboard.up("Control");
}

test("Ctrl+wheel over a ready frame zooms the canvas, not the browser's page", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    index(page).frameLocator("iframe").getByRole("heading", { level: 1 }),
  ).toBeVisible();
  await expect(index(page)).not.toHaveAttribute("data-waiting");
  const before = await zoom(page);
  await pinchOverIndex(page);
  await expect.poll(() => zoom(page)).toBeGreaterThan(before);
  expect(await page.evaluate(() => visualViewport?.scale ?? 1)).toBe(1);

  // Ctrl and + with the keyboard in the frame's page zooms the canvas too.
  const now = await zoom(page);
  await index(page).frameLocator("iframe").locator("body").press("Control+=");
  await expect.poll(() => zoom(page)).toBeGreaterThan(now);
});

test("Ctrl+wheel over a frame whose page never got ready still zooms the canvas", async ({
  page,
}) => {
  // The page's studio script never arrives: the frame never says ready.
  await page.route("**/in-frame.js*", (route) => route.abort());
  await page.goto("/");
  await expect(index(page)).toHaveAttribute("data-waiting", "");
  const before = await zoom(page);
  await pinchOverIndex(page);
  await expect.poll(() => zoom(page)).toBeGreaterThan(before);
  expect(await page.evaluate(() => visualViewport?.scale ?? 1)).toBe(1);
});

test("a frame whose page never gets ready is loaded again 5 times, then left with a note", async ({
  page,
}) => {
  // Each load of a frame's page asks for its studio script once; it never
  // arrives, so neither frame (index.html, about.html) ever says ready.
  let loads = 0;
  // The frames' own live reload is cut off: a connecting page reloads when a
  // static file changed after the page began loading, which it measures with
  // performance.now(). That restarts at 0 in every new page in a browser, but
  // the fake clock below keeps it running across loads, so once an earlier
  // test has changed a stylesheet each new load would reload at once.
  await page.route("**/bascik-live-reload*", (route) => route.abort());
  await page.route("**/in-frame.js*", (route) => {
    loads += 1;
    return route.abort();
  });
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
  await expect.poll(() => loads).toBe(2);
  // 2 + 4 + 8 + 8 + 8 seconds (ready.ts), then a minute more with none.
  for (let second = 0; second < 90; second += 1) {
    await page.clock.runFor(1000);
  }
  await expect.poll(() => loads).toBe(2 * (1 + 5));
  await expect(page.getByTestId("studio-canvas-status")).toContainText(
    "did not finish loading",
  );
  await page.clock.runFor(60_000);
  expect(loads).toBe(12);
});
