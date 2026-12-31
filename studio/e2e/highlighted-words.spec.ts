import { expect, test, type Page } from "@playwright/test";
import { PORT } from "../playwright.config.ts";
import {
  ARTICLE,
  bookshop,
  boxOf,
  click,
  doubleClick,
  dragOver,
  heading,
  highlighted,
  HOOKS,
  middle,
  ready,
  SHOP,
  status,
  view,
} from "./bookshop.ts";
import { choose, holdDrawings, zoomOf } from "./menu.ts";

// Highlighted words are never a block: the Delete key removes a block only
// when the last thing done was choosing it, by a click that did not move or
// in the panel. What the words themselves do is in typing-on-the-page.spec.ts.

const { files, original, saveTakes, nothingChanged, show, showArticle } =
  bookshop(PORT + 70);
const shop = () => files()["src/pages/shop.html"]!;

const KEY_NOT_USED = "Click the element first, then press the key again.";
const SCRIPTED =
  "Your site puts these words together, so they can't be typed here. Ask your assistant to change them.";
const HOLDS_PAGE =
  "The Delete key leaves the main content alone, because it holds the page. To remove it, choose Delete in the Edit menu.";

for (const hook of HOOKS)
  test.describe(`with a save hook of ${hook} ms`, () => {
    test.beforeEach(() => saveTakes(hook));

    test("in an article: a word double clicked, then others dragged over, are not deleted, nor is the article", async ({
      page,
    }) => {
      await showArticle(page);
      await doubleClick(page, "counter");
      await dragOver(page, "Ask at the");
      await expect(status(page)).toHaveText(SCRIPTED);
      await page.keyboard.press("Delete");
      await page.keyboard.press("Backspace");
      await nothingChanged(page, hook);
      await expect(status(page)).toHaveText(HOLDS_PAGE);
    });

    test("words of an article dragged over, title and body, are not highlighted, and Delete removes nothing", async ({
      page,
    }) => {
      await showArticle(page);
      await dragOver(page, "glass", "counter");
      expect(await highlighted(page)).toBe("");
      await expect(status(page)).toHaveText(SCRIPTED);
      await expect(page.getByTestId("studio-inspector")).toBeHidden();
      await page.keyboard.press("Delete");
      await nothingChanged(page, hook);
    });

    test("Delete after a click on the empty edge beside an article leaves the article, and says why", async ({
      page,
    }) => {
      await showArticle(page);
      const title = await boxOf(page, "First editions");
      const main = (await view(page).locator("main").boundingBox())!;
      await page.mouse.click(main.x + 2, title.y + title.height / 2);
      await expect(heading(page)).toBeVisible();
      await page.keyboard.press("Delete");
      await nothingChanged(page, hook);
      await expect(status(page)).toHaveText(HOLDS_PAGE);
    });

    for (const [where, name, word] of [
      ["in the menu", SHOP, "Events"],
      ["in the article list", "journal/index.html", "editions"],
    ] as const)
      test(`a word ${where}, double clicked, says where it is changed, and Delete removes nothing`, async ({
        page,
      }) => {
        await show(page, name);
        await doubleClick(page, word);
        await expect(status(page)).toHaveText(SCRIPTED);
        await page.keyboard.press("Delete");
        await nothingChanged(page, hook);
        await expect(status(page)).toHaveText(SCRIPTED);
      });

    for (const [where, name, word, line] of [
      ["in an article", ARTICLE, "counter", HOLDS_PAGE],
      ["in the article list", "journal/index.html", "editions", SCRIPTED],
      ["in the menu", SHOP, "Events", SCRIPTED],
    ] as const)
      test(`a click on a word a script made ${where}, then Delete, removes nothing and says why, each time`, async ({
        page,
      }) => {
        if (name === ARTICLE) await showArticle(page);
        else await show(page, name);
        for (const time of [1, 2]) {
          await click(page, word);
          await expect(heading(page)).toBeVisible();
          // A second click is meant to type in them.
          await expect(status(page), `click ${time}`).toHaveText(
            time === 1 ? "" : SCRIPTED,
          );
          await page.keyboard.press("Delete");
          await expect(status(page), `Delete ${time}`).toHaveText(line);
        }
        // Nor does the key that copies a block say to click it again.
        await page.keyboard.press("ControlOrMeta+d");
        await expect(status(page)).toHaveText(SCRIPTED);
        await nothingChanged(page, hook);
      });

    test("Delete after Escape out of a heading's words leaves the heading", async ({
      page,
    }) => {
      await show(page, SHOP);
      const open = view(page).locator("h1[contenteditable]");
      await click(page, "evenings");
      await expect(page.getByTestId("studio-inspector-text")).toBeVisible();
      await click(page, "evenings");
      await expect(open).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(open).toHaveCount(0);
      await page.keyboard.press("Delete");
      await nothingChanged(page, hook);
      await expect(status(page)).toHaveText(KEY_NOT_USED);
    });

    test("a plain click, then Delete, removes the block, and Undo puts it back", async ({
      page,
    }) => {
      await show(page, SHOP);
      // Words highlighted before are forgotten by a click on a block.
      await dragOver(page, "circle on");
      await click(page, "Poetry");
      await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
        /Poetry/,
      );
      await page.keyboard.press("Delete");
      await expect
        .poll(() => shop().includes("Poetry"), { timeout: hook + 5000 })
        .toBe(false);
      await expect(view(page).getByText("Poetry")).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(files, { timeout: hook + 5000 }).toEqual(original());
    });
  });

/* ---- What a click chooses still moves and goes, and what holds the page ---- */

test("a chosen block is moved by dragging it, and the next Delete is not for it", async ({
  page,
}) => {
  await show(page, SHOP);
  await click(page, "Poetry");
  await expect(page.getByTestId("studio-inspector-text")).toBeVisible();
  const [x, y] = middle(await boxOf(page, "Poetry"));
  const heading = await boxOf(page, "Books");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, heading.y + 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(shop).toMatch(/Poetry[^]*Books for long evenings/);
  const moved = shop();
  await expect(view(page).locator("main > :first-child")).toContainText(
    "Poetry",
  );
  await page.keyboard.press("Delete");
  await expect(status(page)).toHaveText(KEY_NOT_USED);
  await page.waitForTimeout(500);
  expect(shop()).toBe(moved);
});

for (const what of ["an image", "a button"])
  test(`a click on ${what} forgets words highlighted before it, so Delete removes what was clicked`, async ({
    page,
  }) => {
    await show(page, SHOP);
    const block =
      what === "an image"
        ? view(page).locator("main > img")
        : view(page).getByRole("button", { name: "Buy" });
    const tag = what === "an image" ? "<img" : "<button";
    await dragOver(page, "circle on");
    await block.click();
    await expect(heading(page)).toContainText(tag);
    expect(await highlighted(page)).toBe("");
    await page.keyboard.press("Delete");
    await expect.poll(shop).not.toContain(tag);
  });

test("a press that moved and came back chooses nothing", async ({ page }) => {
  await show(page, SHOP);
  const [x, y] = middle(await boxOf(page, "Poetry"));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 5 });
  await page.mouse.move(x, y, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
});

/** Press on these words, move so many pixels of the screen, and release. */
async function unsteadyClick(page: Page, words: string, by: number) {
  const [x, y] = middle(await boxOf(page, words));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps: by });
  await page.mouse.up();
}

// The distance is the hand's, on the screen: a zoomed out page moves further
// under it.
for (const [zoom, outBy, still] of [
  ["at the zoom a page opens at", 0, 3],
  ["zoomed out", 3, 2],
] as const)
  test(`${zoom}, a click by a hand that moves ${still} pixels chooses, types and gives the block to the Delete key; a drag does not`, async ({
    page,
  }) => {
    await show(page, SHOP);
    const opened = await zoomOf(page);
    expect(opened).toBeLessThan(0.6);
    for (let step = 0; step < outBy; step++)
      await choose(page, "view", "zoom-out");
    if (outBy > 0) expect(await zoomOf(page)).toBeLessThan(0.3);

    await unsteadyClick(page, "Books for long evenings", 6);
    await page.waitForTimeout(300);
    await expect(page.getByTestId("studio-inspector")).toBeHidden();

    await unsteadyClick(page, "evenings", still);
    await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
      "Books for long evenings",
    );
    await unsteadyClick(page, "evenings", still);
    await expect(view(page).locator("h1[contenteditable]")).toHaveCount(1);
    await page.keyboard.press("Escape");

    await unsteadyClick(page, "Poetry", still);
    await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
      /Poetry/,
    );
    expect(await highlighted(page)).toBe("");
    await page.keyboard.press("Delete");
    await expect.poll(shop).not.toContain("Poetry");
  });

test("words highlighted from the text being typed in to outside it choose nothing, and Delete removes no block", async ({
  page,
}) => {
  await show(page, SHOP);
  await click(page, "evenings");
  await expect(page.getByTestId("studio-inspector-text")).toBeVisible();
  await click(page, "evenings");
  await expect(view(page).locator("h1[contenteditable]")).toHaveCount(1);
  await dragOver(page, "long", "window");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Delete");
  await nothingChanged(page, 0);
});

test("the Delete key leaves a page's main content and says so; Delete in the Edit menu removes it", async ({
  page,
}) => {
  await show(page, SHOP);
  const main = (await view(page).locator("main").boundingBox())!;
  await page.mouse.click(main.x + 2, main.y + main.height / 2);
  await expect(heading(page)).toHaveText("<main>");
  for (const key of ["Delete", "Backspace"]) {
    await page.keyboard.press(key);
    await expect(status(page)).toHaveText(HOLDS_PAGE);
  }
  await nothingChanged(page, 0);
  await choose(page, "edit", "delete");
  await expect.poll(shop).not.toContain("<main>");
  await expect(status(page)).toHaveText("");
});

test("a component that draws the main content is kept from the Delete key too", async ({
  page,
}) => {
  await show(page, "wrapped.html");
  const main = (await view(page).locator("main").boundingBox())!;
  await page.mouse.click(main.x + 2, main.y + main.height / 2);
  await expect(heading(page)).toContainText("main-column");
  await page.keyboard.press("Delete");
  await nothingChanged(page, 0);
  await expect(status(page)).toHaveText(HOLDS_PAGE);
});

test("the Delete key leaves a block of the layout every article shares; Delete in the Edit menu removes it", async ({
  page,
}) => {
  await showArticle(page);
  const header = view(page).getByTestId("site-header");
  const { width, height } = (await header.boundingBox())!;
  await header.click({ position: { x: width - 4, y: height / 2 } });
  await expect(heading(page)).toContainText("site-header");
  await page.keyboard.press("Delete");
  await nothingChanged(page, 0);
  await expect(status(page)).toHaveText(HOLDS_PAGE);
  await choose(page, "edit", "delete");
  await expect
    .poll(() => files()[`src/pages/${ARTICLE}`])
    .not.toContain("<site-header");
});

test("why words were not saved is not replaced by a key that deletes nothing", async ({
  page,
}) => {
  await show(page, SHOP);
  await click(page, "evenings");
  await expect(page.getByTestId("studio-inspector-text")).toBeVisible();
  await click(page, "evenings");
  await expect(view(page).locator("h1[contenteditable]")).toHaveCount(1);
  await page.route("**/api/element", (route) => route.abort());
  await page.keyboard.type("Our own ");
  await page.keyboard.press("Enter");
  await expect(status(page)).toContainText("Our own ");
  await expect(view(page).locator("h1")).toHaveText("Books for long evenings");
  await expect(page.getByTestId("studio-frame")).not.toHaveAttribute(
    "data-waiting",
  );
  await dragOver(page, "circle on");
  await page.keyboard.press("Delete");
  await page.waitForTimeout(300);
  await expect(status(page)).toContainText("Our own ");
});

test.describe("by touch", () => {
  test.use({ hasTouch: true });

  /** A finger on these words, moved down by so much, until it is lifted. */
  const touch = async (page: Page, words: string, moved = 0) => {
    const [x, y] = middle(await boxOf(page, words));
    const session = await page.context().newCDPSession(page);
    const send = (type: "touchStart" | "touchMove" | "touchEnd", at?: number) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: at === undefined ? [] : [{ x, y: at }],
      });
    await send("touchStart", y);
    if (moved) await send("touchMove", y + moved);
    return () => send("touchEnd");
  };
  const remove = (page: Page) => page.getByTestId("studio-context-delete");

  test("a tap chooses, a second tap types, and a long press opens the menu", async ({
    page,
  }) => {
    await show(page, SHOP);
    const at = middle(await boxOf(page, "evenings"));
    await page.touchscreen.tap(...at);
    await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
      "Books for long evenings",
    );
    await page.waitForTimeout(500);
    await page.touchscreen.tap(...at);
    await expect(view(page).locator("h1[contenteditable]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    // The browser makes no `contextmenu` of these touches, as Safari on an
    // iPhone never does. Lifting the finger is not a click: the menu stays.
    const lift = await touch(page, "Poetry");
    await expect(remove(page)).toBeVisible();
    await lift();
    await page.waitForTimeout(300);
    await expect(heading(page)).toHaveText("<p>");
    await expect(view(page).locator("[contenteditable]")).toHaveCount(0);
    await remove(page).tap();
    await expect.poll(shop).not.toContain("Poetry");
  });

  test("a click that does not say it is a finger's does nothing after a long press, and what comes next is used", async ({
    page,
  }) => {
    await show(page, SHOP);
    const longPress = async () => {
      const lift = await touch(page, "Poetry");
      await expect(remove(page)).toBeVisible();
      await lift();
    };
    await longPress();
    await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
      "Poetry by the window, new every week.",
    );
    await view(page)
      .getByText("Poetry")
      .evaluate((element) =>
        element.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            detail: 1,
          }),
        ),
      );
    await expect(view(page).locator("[contenteditable]")).toHaveCount(0);
    await expect(remove(page)).toBeVisible();
    // The mouse, the keyboard, and a press on the page as it is about to load.
    await click(page, "evenings");
    await expect(heading(page)).toHaveText("<h1>");
    await longPress();
    // Escape closes the menu, then chooses nothing: Enter is the link's.
    await page.keyboard.press("Escape");
    const link = view(page).getByRole("link", { name: "Opening" });
    await link.press("Escape");
    await expect(heading(page)).toBeHidden();
    await link.press("Enter");
    await expect(heading(page)).toHaveText("<a>");
    await longPress();
    const at = middle(await boxOf(page, "evenings"));
    const drawAgain = await holdDrawings(page);
    await view(page)
      .locator("main")
      .evaluate(() => location.reload());
    await expect(page.getByTestId("studio-frame")).toHaveAttribute(
      "data-waiting",
      "",
    );
    await page.mouse.click(...at);
    await expect(heading(page)).toHaveText("<h1>");
    await drawAgain();
    await ready(page);
  });

  // Before the studio's own half second or after it: phones differ.
  for (const after of [300, 650])
    test(`a long press the browser has its own event for, after ${after} ms, opens the menu once`, async ({
      page,
    }) => {
      await page.addInitScript((after) => {
        // As Chrome on Android sends it, on every system this runs on.
        addEventListener("pointerdown", (event) =>
          setTimeout(() => {
            const { clientX, clientY } = event;
            event.target!.dispatchEvent(
              new PointerEvent("contextmenu", {
                pointerType: "touch",
                bubbles: true,
                cancelable: true,
                clientX,
                clientY,
              }),
            );
          }, after),
        );
        const opened = window as unknown as { menus: number };
        opened.menus = 0;
        addEventListener("message", (event) => {
          if (event.data?.type === "menu") opened.menus += 1;
        });
      }, after);
      await show(page, SHOP);
      const lift = await touch(page, "Poetry");
      await expect(remove(page)).toBeVisible();
      await page.waitForTimeout(500);
      await lift();
      const menus = () =>
        page.evaluate(() => (window as unknown as { menus: number }).menus);
      expect(await menus()).toBe(1);
      await expect(remove(page)).toBeVisible();
    });

  test("a finger that moves on, or is lifted, opens no menu", async ({
    page,
  }) => {
    await show(page, SHOP);
    for (const moved of [60, 0]) {
      const lift = await touch(page, "Poetry", moved);
      if (moved === 0) await lift();
      await page.waitForTimeout(900);
      await expect(remove(page)).toHaveCount(0);
      if (moved) await lift();
    }
    // Words the page itself moves by touch: the browser takes no scroll of it.
    await view(page)
      .getByText("Poetry")
      .evaluate((element) => (element.style.touchAction = "none"));
    const lift = await touch(page, "Poetry", 60);
    await page.waitForTimeout(900);
    await expect(remove(page)).toHaveCount(0);
    await lift();
    expect(files()).toEqual(original());
  });
});
