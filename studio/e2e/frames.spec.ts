import { expect, test } from "@playwright/test";

interface Frame {
  id: string;
  page: string;
}

// Each frame holds the project's live-reload connection (an EventSource)
// open. A browser allows 6 HTTP/1.1 connections to one host and port, so
// once 6 frames on one origin have connected, a frame added after them
// never gets its page: it stays blank (the trials' most visible defect).
// Each frame is served from its own origin, `f<N>.localhost`, so every
// frame has its own 6.
const EXTRA = 6;

test("more than 6 frames all draw their page", async ({ page }) => {
  test.setTimeout(120_000);
  const added: string[] = [];
  try {
    for (let i = 0; i < EXTRA; i += 1) {
      const response = await page.request.put("/api/frame", {
        data: { page: i % 2 ? "about.html" : "index.html", width: 375 },
      });
      expect(response.ok()).toBe(true);
      added.push(((await response.json()) as Frame).id);
    }
    await page.goto("/");
    const frames = page.getByTestId("studio-frame");
    await expect(frames).toHaveCount(EXTRA + 2);
    for (let i = 0; i < EXTRA + 2; i += 1) {
      await expect(
        frames.nth(i).frameLocator("iframe").locator("h1"),
        `frame ${i + 1} of ${EXTRA + 2}`,
      ).toBeVisible({ timeout: 10_000 });
    }
    // Every frame has drawn and connected; now one more, as an agent's new
    // page or a person's + Phone adds it while the canvas is open.
    const response = await page.request.put("/api/frame", {
      data: { page: "about.html", width: 375 },
    });
    expect(response.ok()).toBe(true);
    added.push(((await response.json()) as Frame).id);
    await expect(frames).toHaveCount(EXTRA + 3);
    const last = frames.nth(EXTRA + 2);
    await expect(
      last.frameLocator("iframe").locator("h1"),
      "the frame added after the others",
    ).toBeVisible({ timeout: 10_000 });
    // Each frame speaks from its own origin, and the canvas still hears it:
    // a click in the last frame selects there.
    const src = await last.locator("iframe").getAttribute("src");
    expect(new URL(src!).hostname).toMatch(/^f\d+\.localhost$/);
    await last.frameLocator("iframe").locator("h1").click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<h1>",
    );
  } finally {
    for (const id of added) {
      await page.request.delete("/api/frame", { data: { id } });
    }
  }
});

test("a frame's page cannot call the studio's write API", async ({ page }) => {
  await page.goto("/");
  const frame = page
    .getByTestId("studio-frame")
    .first()
    .frameLocator("iframe")
    .locator("h1");
  await expect(frame).toBeVisible();
  const child = page.frames().find((each) => /\.localhost:/.test(each.url()));
  expect(child, "a frame on its own origin").toBeTruthy();
  const studio = new URL(page.url()).origin;
  const status = await child!.evaluate(async (url) => {
    try {
      const response = await fetch(`${url}/api/frame`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ page: "index.html" }),
      });
      return response.status;
    } catch {
      return "blocked";
    }
  }, studio);
  // Either the browser blocks the cross-origin request, or the guard
  // answers 403; never a frame added.
  expect(status === 403 || status === "blocked").toBe(true);
  const { frames } = await (await page.request.get("/api/canvas")).json();
  expect(frames).toHaveLength(2);
});
