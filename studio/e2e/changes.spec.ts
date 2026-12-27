import { expect, test, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { choose, zoomOf } from "./menu.ts";

// When an agent changes a page through a tool, the canvas shows the person
// where: the frame comes into view when none of the changed frames is, and
// its title says "changed" for a few seconds (studio-canvas.ts, showChange).

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const ABOUT_TEXT = "A small shop run by Sam Rivera.";

/** One tool call from an agent, through the MCP server as an editor runs it. */
async function mcpCall(name: string, args: object): Promise<string> {
  const server = spawn(
    process.execPath,
    [join(import.meta.dirname, "..", "src", "cli.ts"), "mcp", PROJECT],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  let written = "";
  server.stdout.on("data", (chunk: Buffer) => (written += chunk.toString()));
  server.stdin.end(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }) + "\n",
  );
  await new Promise((resolve) => server.once("exit", resolve));
  const reply = JSON.parse(written);
  expect(reply.result.isError).toBe(false);
  return reply.result.content[0].text;
}

const frameOf = (page: Page, name: string) =>
  page.getByTestId("studio-frame").filter({
    has: page.getByTestId("studio-frame-title").filter({ hasText: name }),
  });

/** Open the canvas with the view somewhere with no frame in sight. */
async function openLookingAway(page: Page): Promise<void> {
  await page.goto("/");
  await expect(frameOf(page, "about.html")).toBeVisible();
  await page.evaluate(() =>
    sessionStorage.setItem(
      "bascik-studio-view",
      JSON.stringify({ x: -20000, y: -20000, scale: 0.5 }),
    ),
  );
  await page.reload();
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
  // The first read of the canvas has happened: a change after it is news.
  await page.waitForTimeout(1600);
}

/** True when at least half of the element's box is inside the canvas. */
async function mostlyInCanvas(page: Page, name: string): Promise<boolean> {
  const frame = await frameOf(page, name).locator("iframe").boundingBox();
  const canvas = await page.getByTestId("studio-canvas").boundingBox();
  if (!frame || !canvas) return false;
  const across =
    Math.min(frame.x + frame.width, canvas.x + canvas.width) -
    Math.max(frame.x, canvas.x);
  const down =
    Math.min(frame.y + frame.height, canvas.y + canvas.height) -
    Math.max(frame.y, canvas.y);
  return (
    Math.max(0, across) * Math.max(0, down) >= 0.5 * frame.width * frame.height
  );
}

const zoom = async (page: Page) => Math.round((await zoomOf(page)) * 100);

async function changeAbout(): Promise<void> {
  await mcpCall("edit_page", {
    page: "about.html",
    find: ABOUT_TEXT,
    replace: "A small shop run by Sam Rivera, since 1998.",
  });
}

async function restoreAbout(): Promise<void> {
  await mcpCall("edit_page", {
    page: "about.html",
    find: "A small shop run by Sam Rivera, since 1998.",
    replace: ABOUT_TEXT,
  });
}

test("a page an agent changes off-screen comes into view, its title marked changed", async ({
  page,
}) => {
  await openLookingAway(page);
  expect(await mostlyInCanvas(page, "about.html")).toBe(false);
  try {
    const about = frameOf(page, "about.html");
    const marked = async () => {
      await expect(about).toHaveAttribute("data-changed", /\d+/, {
        timeout: 10_000,
      });
      await expect(
        about.getByTestId("studio-frame-title"),
      ).toHaveAccessibleName(/^changed · about\.html/);
      await expect.poll(() => mostlyInCanvas(page, "about.html")).toBe(true);
    };
    // The mark is there before the agent's tool answers: it reviews the page
    // first, which can take longer than the mark lasts.
    await Promise.all([marked(), changeAbout()]);
    // The mark goes after a few seconds; the frame stays where it is.
    await expect(about).not.toHaveAttribute("data-changed", /.*/, {
      timeout: 8_000,
    });
  } finally {
    await restoreAbout();
  }
});

test("what an agent changed is outlined and tagged where it is on the page, then cleared", async ({
  page,
}) => {
  await page.goto("/");
  const about = frameOf(page, "about.html").frameLocator("iframe");
  const tag = about.locator('[data-bascik-studio="changed-by-ai"]');
  await expect(tag).toBeHidden();
  try {
    await changeAbout();
    // The tag is on the paragraph the agent changed, after the frame
    // loaded the change: its left edge at the paragraph's, just above it.
    const paragraph = about.getByText("since 1998");
    await expect(paragraph).toBeVisible({ timeout: 5_000 });
    await expect(tag).toBeVisible({ timeout: 5_000 });
    await expect(tag).toHaveText("AI");
    await expect(async () => {
      const on = (await paragraph.boundingBox())!;
      const label = (await tag.boundingBox())!;
      const scale = await zoomOf(page);
      expect(Math.abs(label.x - on.x)).toBeLessThanOrEqual(4 * scale + 1);
      expect(label.y).toBeLessThan(on.y);
      // The tag is drawn in the page and grown by the zoom (up to 3
      // times), so on screen it is about 22px tall at any zoom from 33%.
      const grow = Math.min(3, Math.max(1, 1 / scale));
      expect(on.y - label.y).toBeLessThanOrEqual((22 * grow + 5) * scale + 2);
      expect(label.height).toBeGreaterThanOrEqual(Math.min(22, 66 * scale) - 1);
    }).toPass({ timeout: 3_000 });
    // It takes no clicks: the paragraph under it is still selected by one.
    await paragraph.click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<p>",
    );
    // News, not a state: it goes with the title's "changed".
    await expect(tag).toBeHidden({ timeout: 8_000 });
  } finally {
    await restoreAbout();
  }
});

test("the view does not move while the person has something selected in another frame", async ({
  page,
}) => {
  await page.goto("/");
  const index = frameOf(page, "index.html");
  await expect(index.frameLocator("iframe").locator("h1")).toBeVisible();
  // Show only the index frame (View, Zoom to the selected frame fits its
  // width), then select its heading.
  await index.getByTestId("studio-frame-title").click();
  await choose(page, "view", "zoom-selection");
  await index.frameLocator("iframe").locator("h1").click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  await page.waitForTimeout(1600);
  expect(await mostlyInCanvas(page, "about.html")).toBe(false);
  const before = await page.evaluate(() =>
    sessionStorage.getItem("bascik-studio-view"),
  );
  try {
    await changeAbout();
    await expect(frameOf(page, "about.html")).toHaveAttribute(
      "data-changed",
      /\d+/,
      { timeout: 5_000 },
    );
    expect(
      await page.evaluate(() => sessionStorage.getItem("bascik-studio-view")),
    ).toBe(before);
  } finally {
    await restoreAbout();
  }
});

test("a new page's frame is added in view", async ({ page }) => {
  await openLookingAway(page);
  try {
    await mcpCall("write_page", {
      page: "drafts/changed-new.html",
      html: "<!doctype html><html><head><title>New</title></head><body><main><h1>New page</h1></main></body></html>",
    });
    const added = frameOf(page, "changed-new.html");
    await expect(added).toHaveAttribute("data-changed", /\d+/, {
      timeout: 5_000,
    });
    await expect
      .poll(() => mostlyInCanvas(page, "changed-new.html"))
      .toBe(true);
  } finally {
    await mcpCall("delete_page", { page: "drafts/changed-new.html" });
  }
});

test("at 720 wide the changed frame fills the canvas: its width, at a readable zoom", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 900 });
  await openLookingAway(page);
  try {
    await changeAbout();
    await expect(frameOf(page, "about.html")).toHaveAttribute(
      "data-changed",
      /\d+/,
      { timeout: 5_000 },
    );
    await expect.poll(() => mostlyInCanvas(page, "about.html")).toBe(true);
    // One 1280 frame across 720 - 2 × 16: 54%, never every frame (under 30%).
    expect(await zoom(page)).toBe(Math.round(((720 - 32) / 1280) * 100));
    // The frame fitted is the changed one.
    const about = await frameOf(page, "about.html").getAttribute("data-frame");
    await expect(page.getByTestId("studio-canvas")).toHaveAttribute(
      "data-focused",
      about!,
    );
  } finally {
    await restoreAbout();
  }
});

test("at 720 wide a change to a frame out of view moves the view to it; one readable in view stays", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
  // Fit shows the home page's frame, the first frame in a narrow window.
  await choose(page, "view", "zoom-fit");
  await expect.poll(() => mostlyInCanvas(page, "index.html")).toBe(true);
  expect(await mostlyInCanvas(page, "about.html")).toBe(false);
  await page.waitForTimeout(1600);
  try {
    await changeAbout();
    await expect.poll(() => mostlyInCanvas(page, "about.html")).toBe(true);
    await expect(frameOf(page, "about.html")).not.toHaveAttribute(
      "data-changed",
      /.*/,
      { timeout: 8_000 },
    );
    // Changed again while it is in view and readable: the view stays.
    const before = await page.evaluate(() =>
      sessionStorage.getItem("bascik-studio-view"),
    );
    await restoreAbout();
    await expect(frameOf(page, "about.html")).toHaveAttribute(
      "data-changed",
      /\d+/,
      { timeout: 5_000 },
    );
    expect(
      await page.evaluate(() => sessionStorage.getItem("bascik-studio-view")),
    ).toBe(before);
  } catch (error) {
    await restoreAbout().catch(() => undefined);
    throw error;
  }
});
