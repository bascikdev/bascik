import { expect, type Page } from "@playwright/test";

// Run a menu bar item the way a person does: open its menu (Edit, View,
// Insert, Site) and choose it; when the bar is collapsed (a phone, or a
// window too narrow for it), open the menu button's sheet, open the
// menu's section and choose it there. lib/menu.ts names the items.

export type MenuId = "edit" | "view" | "insert" | "site";

export async function choose(
  page: Page,
  menu: MenuId,
  command: string,
): Promise<void> {
  // After a resize the header measures itself before the next paint:
  // decide between the bar and the sheet once that has run.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  const trigger = page.getByTestId(`studio-menu-${menu}`);
  if (await trigger.isVisible()) {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") {
      await trigger.click();
    }
    const item = page.getByTestId(`studio-menu-item-${command}`);
    await expect(item).not.toHaveAttribute("aria-disabled", "true");
    await item.click();
    return;
  }
  await page.getByTestId("studio-header-menu-button").click();
  const section = page.getByTestId(`studio-menu-sheet-${menu}`);
  if ((await section.getAttribute("open")) === null) {
    await section.locator("summary").click();
  }
  const item = page.getByTestId(`studio-menu-sheet-item-${command}`);
  await expect(item).not.toHaveAttribute("aria-disabled", "true");
  await item.click();
}

/** Hold what the studio's page does at its next drawings, as on a slow computer:
 * a page about to load again is told to go two drawings on. Answers with what
 * lets them happen. */
export async function holdDrawings(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const draw = window.requestAnimationFrame;
    const waiting: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (each) => waiting.push(each);
    Object.assign(window, {
      drawAgain: () => {
        window.requestAnimationFrame = draw;
        for (const each of waiting) draw(each);
      },
    });
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { drawAgain: () => void }).drawAgain(),
    );
}

/** The canvas's zoom, from the readout in the header (1 for 100%). */
export async function zoomOf(page: Page): Promise<number> {
  return (
    Number(
      (await page.getByTestId("studio-zoom").innerText()).replace("%", ""),
    ) / 100
  );
}

/** The canvas's frames, in the browser of the studio's page, as the API has them. */
export async function canvasFrames(
  page: Page,
): Promise<{ id: string; page: string; width: number }[]> {
  return page.evaluate(async () => {
    const data = await (await fetch("/api/canvas")).json();
    return data.frames;
  });
}

/**
 * Take frames off the canvas from the studio's page (so the write guard
 * sees the studio's own origin): a spec that viewed the pages at another
 * size leaves the canvas as it found it for the specs after it.
 */
export async function removeFrames(page: Page, ids: string[]): Promise<void> {
  await page.evaluate(async (ids) => {
    for (const id of ids) {
      const response = await fetch("/api/frame", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!response.ok) throw new Error(`frame ${id}: ${response.status}`);
    }
  }, ids);
}

/**
 * Open pages on the canvas as the navigator does (POST /api/open): a page
 * has a frame only once someone opens it (src/canvas.ts, R2). Each one
 * already on the canvas keeps its frame.
 */
export async function openPages(page: Page, ...pages: string[]): Promise<void> {
  for (const name of pages) {
    const response = await page.request.post("/api/open", {
      data: { page: name },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
}
