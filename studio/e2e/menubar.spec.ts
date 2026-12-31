import { expect, test, type Page } from "@playwright/test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  canvasFrames,
  choose,
  openPages,
  removeFrames,
  zoomOf,
} from "./menu.ts";

// The menu bar (studio-header/menubar.ts, lib/menu.ts): Edit, View, Insert
// and Site, used with the keyboard as the WAI-ARIA menubar pattern says;
// undo and redo of the person's own changes; a new page from the site's
// layout; the view sizes; the zoom keys; and on a phone the menus as
// sections of the menu button's sheet.

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const PAGES = join(PROJECT, "src", "pages");
const LIST = join(PAGES, "reading-list.html");
const NEW_PAGE = join(PAGES, "opening-hours.html");

const LIST_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Reading list</title>
  </head>
  <body>
    <main>
      <h1>Reading list</h1>
      <p>First: Refactoring the Monolith</p>
      <p>Second: Practical Type Systems</p>
    </main>
  </body>
</html>
`;

const list = (page: Page) =>
  page
    .getByTestId("studio-frame")
    .filter({ hasText: "reading-list.html" })
    .frameLocator("iframe");

const openMenu = async (page: Page, menu: string) => {
  await page.getByTestId(`studio-menu-${menu}`).click();
  await expect(page.getByTestId(`studio-menu-${menu}-list`)).toBeVisible();
};

test.beforeEach(async ({ page }) => {
  // Written back only when changed: a write with the same text still makes
  // the dev server build and the frame reload, and a click in the old page
  // just before that reload selects nothing.
  if (!existsSync(LIST) || readFileSync(LIST, "utf8") !== LIST_HTML) {
    writeFileSync(LIST, LIST_HTML);
  }
  // The page this spec writes is opened, as the navigator opens it.
  await openPages(page, "reading-list.html");
  await page.goto("/");
  await expect(list(page).locator("h1")).toHaveText("Reading list", {
    timeout: 15_000,
  });
  // Its page said it is ready: until then the frame takes no pointer (the
  // canvas under it gets a click), so a click before it selects nothing.
  await expect(
    page.getByTestId("studio-frame").filter({ hasText: "reading-list.html" }),
  ).not.toHaveAttribute("data-waiting");
});

test.afterAll(() => {
  rmSync(LIST, { force: true });
  rmSync(NEW_PAGE, { force: true });
});

test("the menu bar works from the keyboard: arrows, Home and End, typeahead, Enter and Escape", async ({
  page,
}) => {
  const bar = page.getByTestId("studio-menubar");
  await expect(bar).toHaveAttribute("role", "menubar");
  const edit = page.getByTestId("studio-menu-edit");
  const view = page.getByTestId("studio-menu-view");
  // One tab stop: the first menu's name.
  await expect(edit).toHaveAttribute("tabindex", "0");
  await expect(view).toHaveAttribute("tabindex", "-1");
  await edit.focus();
  await page.keyboard.press("ArrowRight");
  await expect(view).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByTestId("studio-menu-site")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(edit).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId("studio-menu-site")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(edit).toBeFocused();

  // Down opens the menu on its first item; an item that is off is still
  // reached (it says why), as the pattern says.
  await page.keyboard.press("ArrowDown");
  await expect(edit).toHaveAttribute("aria-expanded", "true");
  const undo = page.getByTestId("studio-menu-item-undo");
  await expect(undo).toBeFocused();
  await expect(undo).toHaveAttribute("aria-keyshortcuts", /(Meta|Control)\+Z/);
  // An item that is off is still reached, and says why (nothing is
  // selected, so Duplicate is off).
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const copy = page.getByTestId("studio-menu-item-duplicate");
  await expect(copy).toBeFocused();
  await expect(copy).toHaveAttribute("aria-disabled", "true");
  await expect(copy).toHaveAttribute(
    "aria-description",
    "Select a block on a page first.",
  );
  // Right moves to the next menu, open.
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("studio-menu-view-list")).toBeVisible();
  await expect(page.getByTestId("studio-menu-edit-list")).toBeHidden();
  // Typeahead: "z" goes to the first item starting with it.
  await page.keyboard.press("z");
  await expect(page.getByTestId("studio-menu-item-zoom-in")).toBeFocused();
  // End goes to the last item (Advanced: Remove this frame).
  await page.keyboard.press("End");
  await expect(page.getByTestId("studio-menu-item-remove-frame")).toBeFocused();
  // Escape closes it and gives the focus back to its name.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("studio-menu-view-list")).toBeHidden();
  await expect(view).toBeFocused();
  // Enter on an item runs it and closes the menu.
  const before = await zoomOf(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("z");
  await expect(page.getByTestId("studio-menu-item-zoom-in")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("studio-menu-view-list")).toBeHidden();
  await expect.poll(() => zoomOf(page)).toBeGreaterThan(before);
  // A press outside closes an open menu.
  await openMenu(page, "insert");
  await page.mouse.click(700, 600);
  await expect(page.getByTestId("studio-menu-insert-list")).toBeHidden();
});

test("a move is undone and redone from Edit and from the keyboard; a file changed since is never overwritten", async ({
  page,
}) => {
  const first = list(page).locator("p").first();
  await first.click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<p>");
  await choose(page, "edit", "move-ahead");
  await expect
    .poll(() => readFileSync(LIST, "utf8"))
    .toMatch(/Second[\s\S]*First/);
  await openMenu(page, "edit");
  await expect(page.getByTestId("studio-menu-item-undo")).toHaveText(
    /Undo move/,
  );
  await page.keyboard.press("Escape");

  // Cmd+Z (Ctrl+Z off a Mac) takes it back; Redo is offered.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => readFileSync(LIST, "utf8")).toBe(LIST_HTML);
  await openMenu(page, "edit");
  await expect(page.getByTestId("studio-menu-item-redo")).toHaveText(
    /Redo move/,
  );
  await page.keyboard.press("Escape");
  await choose(page, "edit", "redo");
  await expect
    .poll(() => readFileSync(LIST, "utf8"))
    .toMatch(/Second[\s\S]*First/);

  // Someone else changes the file: undo leaves it and says why.
  const theirs = readFileSync(LIST, "utf8").replace(
    "<h1>Reading list</h1>",
    "<h1>Reading list for June</h1>",
  );
  writeFileSync(LIST, theirs);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByTestId("studio-canvas-status")).toContainText(
    "Nothing was undone: Reading list has been changed since",
  );
  expect(readFileSync(LIST, "utf8")).toBe(theirs);
  // The step is dropped: nothing left to take back from this test.
  await openMenu(page, "edit");
  await expect(page.getByTestId("studio-menu-item-undo")).not.toHaveText(
    /Undo move/,
  );
  await page.keyboard.press("Escape");
});

test("Insert, New page makes a page from the site's layout with its own frame, and refuses a name in use", async ({
  page,
}) => {
  rmSync(NEW_PAGE, { force: true });
  await list(page).locator("h1").click();
  await choose(page, "insert", "new-page");
  const dialog = page.getByTestId("studio-new-page");
  await expect(dialog).toBeVisible();
  const name = page.getByTestId("studio-new-page-name");
  await expect(name).toBeFocused();
  // A name already in use.
  await name.fill("Reading list");
  await page.getByTestId("studio-new-page-add").click();
  await expect(page.getByTestId("studio-new-page-error")).toContainText(
    "There is already a page reading-list.html",
  );
  await name.fill("Opening hours");
  await page.getByTestId("studio-new-page-add").click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => existsSync(NEW_PAGE)).toBe(true);
  const made = readFileSync(NEW_PAGE, "utf8");
  expect(made).toContain("<title>Opening hours</title>");
  expect(made).toMatch(/<main>\s*<h1>Opening hours<\/h1>\s*<\/main>/);
  const frame = page
    .getByTestId("studio-frame")
    .filter({ hasText: "opening-hours.html" });
  await expect(frame).toHaveCount(1);
  await expect(frame).toHaveClass(/selected/);
  await expect(frame.frameLocator("iframe").locator("h1")).toHaveText(
    "Opening hours",
  );
  // And it is a step: undo takes the page away.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => existsSync(NEW_PAGE)).toBe(false);
  await expect(frame).toHaveCount(0);
});

test("View sizes: one checked, the frames at that size added and shown, kept across a reload, all sizes shows every frame", async ({
  page,
}) => {
  const start = await canvasFrames(page);
  try {
    await choose(page, "view", "view-tablet");
    const pages = new Set(start.map((frame) => frame.page));
    await expect
      .poll(
        async () =>
          (await canvasFrames(page)).filter((f) => f.width === 768).length,
      )
      .toBe(pages.size);
    const shown = page.getByTestId("studio-frame").filter({ visible: true });
    await expect(shown).toHaveCount(pages.size);
    for (const title of await shown.getByTestId("studio-frame-title").all()) {
      await expect(title).toHaveAccessibleName(/ · 768 × 1024$/);
    }
    await openMenu(page, "view");
    await expect(
      page.getByTestId("studio-menu-item-view-tablet"),
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      page
        .getByTestId("studio-menu-view-list")
        .locator('[aria-checked="true"][role="menuitemradio"]'),
    ).toHaveCount(1);
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(shown).toHaveCount(pages.size);

    await choose(page, "view", "view-desktop");
    await expect(shown).toHaveCount(pages.size);
    for (const title of await shown.getByTestId("studio-frame-title").all()) {
      await expect(title).toHaveAccessibleName(/ · 1280 × 800$/);
    }
  } finally {
    const added = (await canvasFrames(page)).filter(
      (frame) => !start.some((kept) => kept.id === frame.id),
    );
    await removeFrames(
      page,
      added.map((frame) => frame.id),
    );
    await page.evaluate(() =>
      localStorage.setItem("bascik-studio-view-size", "all"),
    );
  }
});

test("the zoom keys change the zoom the readout shows, and a click on the readout sets 100%", async ({
  page,
}) => {
  await choose(page, "view", "zoom-fit");
  const fitted = await zoomOf(page);
  await page.keyboard.press("ControlOrMeta+=");
  await expect.poll(() => zoomOf(page)).toBeGreaterThan(fitted);
  const bigger = await zoomOf(page);
  await page.keyboard.press("ControlOrMeta+-");
  await page.keyboard.press("ControlOrMeta+-");
  await expect.poll(() => zoomOf(page)).toBeLessThan(bigger);
  await page.keyboard.press("ControlOrMeta+0");
  await expect.poll(() => zoomOf(page)).toBe(1);
  await openMenu(page, "view");
  await expect(page.getByTestId("studio-menu-item-zoom-100")).toHaveAttribute(
    "aria-description",
    "It is at 100%.",
  );
  await page.keyboard.press("Escape");
  await choose(page, "view", "zoom-fit");
  const readout = page.getByTestId("studio-zoom");
  await expect(readout).toHaveAccessibleName(/^Zoom \d+%\. Zoom to 100%$/);
  await readout.click();
  await expect.poll(() => zoomOf(page)).toBe(1);
});

test("Site lists Articles only for a site that keeps articles", async ({
  page,
}) => {
  // The fixture keeps articles (content/posts).
  await openMenu(page, "site");
  await expect(page.getByTestId("studio-menu-item-articles")).toBeVisible();
  await page.keyboard.press("Escape");
});

/** Every 20px from 360 to 1920, then the very wide screens (UI rule 3a). */
const WIDTHS = [
  ...Array.from({ length: (1920 - 360) / 20 + 1 }, (_, i) => 360 + i * 20),
  639,
  641,
  2560,
  3840,
  5120,
  7680,
];

test("the menu bar is one row and nothing in the header overflows, from 360 to 7680; on a phone the sheet holds the menus", async ({
  page,
}) => {
  test.setTimeout(180_000);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    // The header measures itself in a ResizeObserver, before the next
    // paint: measure after two frames, as a person would see it.
    const found = await page.evaluate(async () => {
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
      const problems: string[] = [];
      const header = document.querySelector('[data-testid="studio-header"]')!;
      const row = header.firstElementChild!;
      if (document.documentElement.scrollWidth > innerWidth) {
        problems.push("the page scrolls sideways");
      }
      if (row.scrollWidth > row.clientWidth + 1) {
        problems.push("the header's row is cut off");
      }
      const shown = (element: Element) => element.getClientRects().length > 0;
      const bar = document.querySelector('[data-testid="studio-menubar"]')!;
      const names = [...bar.children].filter(shown);
      const middle = (() => {
        const box = row.getBoundingClientRect();
        return box.top + box.height / 2;
      })();
      for (const each of [...row.children, ...names].filter(shown)) {
        const box = each.getBoundingClientRect();
        if (Math.abs(box.top + box.height / 2 - middle) > 1) {
          problems.push(
            `${(each as HTMLElement).dataset.testid ?? each.tagName} off the center line`,
          );
        }
        if (box.left < 0 || box.right > innerWidth) {
          problems.push(
            `${(each as HTMLElement).dataset.testid} past the window`,
          );
        }
      }
      const nav = row.querySelector("nav")!;
      return {
        problems,
        // Read when a check fails: what the header measured.
        sizes: `row ${row.scrollWidth}/${row.clientWidth}, nav ${nav.scrollWidth}/${nav.clientWidth}, window ${innerWidth}`,
        menus: names.length,
        button: shown(
          document.querySelector('[data-testid="studio-header-menu-button"]')!,
        ),
      };
    });
    expect(found.problems, `${width}px`).toEqual([]);
    // Either the four menus or the menu button, never both, never neither.
    expect(found.button, `${width}px`).toBe(found.menus === 0);
    if (!found.button) expect(found.menus, `${width}px`).toBe(4);
    if (width < 640) expect(found.button, `${width}px`).toBe(true);
    if (width >= 1024) {
      expect(found.button, `${width}px: ${found.sizes}`).toBe(false);
    }
  }
  // The phone's sheet: each menu a section, an item run from it.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByTestId("studio-header-menu-button").click();
  const sections = page.getByTestId("studio-header-menu-sections");
  await expect(sections.locator("summary")).toHaveText([
    "Edit",
    "View",
    "Insert",
    "Site",
  ]);
  await page.getByTestId("studio-menu-sheet-view").locator("summary").click();
  await expect(
    page.getByTestId("studio-menu-sheet-item-view-all"),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("studio-menu-sheet-item-zoom-100").click();
  await expect(page.getByTestId("studio-header-account-menu")).toBeHidden();
});
