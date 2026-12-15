import { expect, test, type Page } from "@playwright/test";
import { choose } from "./menu.ts";

// Frames never overlap (Collin, 13 Dec 2026, at 800px wide and 17%: "the UI
// of the pages is overlapping"). A frame's title is drawn at one size on
// screen whatever the zoom, so in the world it is taller the further out the
// canvas is zoomed; the canvas lays the rows out by the frames' drawn
// heights, title included, so no two frame boxes (title and page) ever
// intersect. Checked mechanically at several window widths and zooms, after
// "Fit", after zooming to one frame and then every frame again, and with
// the desktop frames alone (View as desktop).

interface Frame {
  id: string;
}

/** Enough frames for two rows (a row holds three 1280-wide frames). */
const EXTRA = [
  { page: "index.html" },
  { page: "about.html" },
  { page: "index.html", width: 375 },
];
const WIDTHS = [360, 800, 1440, 3840];
const ZOOMS = [0.05, 0.08, 0.17, 0.3, 0.6, 1];

/** Every pair of frame boxes, on screen, that intersect (by more than 0.5px). */
async function overlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const boxes = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="studio-frame"]'),
    ].map((frame) => ({
      name: frame.querySelector("button")?.getAttribute("aria-label") ?? "",
      box: frame.getBoundingClientRect(),
    }));
    const found: string[] = [];
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i].box;
        const b = boxes[j].box;
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (across > 0.5 && down > 0.5) {
          found.push(
            `${boxes[i].name} and ${boxes[j].name} overlap by ${Math.round(across)} × ${Math.round(down)}`,
          );
        }
      }
    }
    return found;
  });
}

test("frames never overlap, at any zoom, width or frame choice", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const added: string[] = [];
  try {
    for (const data of EXTRA) {
      const response = await page.request.put("/api/frame", { data });
      expect(response.ok()).toBe(true);
      added.push(((await response.json()) as Frame).id);
    }
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      for (const scale of ZOOMS) {
        await page.goto("/");
        await page.evaluate(
          (scale) =>
            sessionStorage.setItem(
              "bascik-studio-view",
              JSON.stringify({ x: 40, y: 80, scale }),
            ),
          scale,
        );
        await page.reload();
        await expect(page.getByTestId("studio-frame")).toHaveCount(
          2 + EXTRA.length,
        );
        expect(await overlaps(page), `${width}px wide at ${scale}`).toEqual([]);
      }
      // Fit, then one frame (View, Zoom to the selected frame), every frame
      // again, and the desktop frames alone (View as desktop: every page
      // has one, so nothing is added), from the menu bar or, at 360, its
      // sheet.
      await choose(page, "view", "zoom-fit");
      expect(await overlaps(page), `${width}px wide, fitted`).toEqual([]);
      await page
        .getByTestId("studio-frame")
        .last()
        .getByTestId("studio-frame-title")
        .focus();
      await choose(page, "view", "zoom-selection");
      expect(await overlaps(page), `${width}px wide, one frame`).toEqual([]);
      await choose(page, "view", "zoom-fit");
      expect(await overlaps(page), `${width}px wide, every frame`).toEqual([]);
      await choose(page, "view", "view-desktop");
      expect(await overlaps(page), `${width}px wide, desktop`).toEqual([]);
      await page.evaluate(() =>
        localStorage.setItem("bascik-studio-view-size", "all"),
      );
    }
    // Dragging a frame by its title into a row of its own, under the
    // others: the rows are placed again at every move, so nothing overlaps
    // while it moves or after it lands.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() =>
      sessionStorage.setItem(
        "bascik-studio-view",
        JSON.stringify({ x: 40, y: 80, scale: 0.1 }),
      ),
    );
    await page.reload();
    await expect(page.getByTestId("studio-frame")).toHaveCount(
      2 + EXTRA.length,
    );
    // Its full title is its accessible name, whatever fits at this zoom.
    const title = page.locator(
      '[data-testid="studio-frame-title"][aria-label*="375"]',
    );
    const box = (await title.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const step of [20, 60, 120]) {
      await page.mouse.move(x, y + step, { steps: 3 });
      expect(await overlaps(page), `dragged ${step}px`).toEqual([]);
    }
    await page.mouse.up();
    expect(await overlaps(page), "dropped").toEqual([]);
  } finally {
    for (const id of added) {
      await page.request.delete("/api/frame", { data: { id } });
    }
  }
});
