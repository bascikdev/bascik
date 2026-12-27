import { expect, test, type Page } from "@playwright/test";
import { PORT } from "../playwright.config.ts";
import {
  bookshop,
  boxOf,
  click,
  doubleClick,
  drag,
  highlighted,
  NOT_TYPED,
  press,
  status,
  threeClicks,
  typing,
  view,
} from "./bookshop.ts";

// Typing beside what a text keeps whole (pictures, components, build scripts):
// a piece goes only when it is painted as highlighted, nothing is written beside
// one whose own words were meant, and the file keeps the spaces round it.
// (typing-in-frame.js states the rules.)

const PAGE = "src/pages/pieces.html";
const { files, original, nothingChanged, onlyChanged, show } = bookshop(
  PORT + 96,
  {
    [PAGE]: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Pieces</title>
    <link rel="stylesheet" href="/css/styles.css" />
    <style>
      main { padding-block: 0; }
      main > * { margin-block: 4px; }
      .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; }
    </style>
  </head>
  <body>
    <main>
      <h2>Open until <close-time></close-time> on Sundays</h2>
      <h3>Meet at <site-name></site-name> tonight</h3>
      <p>Bold <b><site-name></site-name></b> holder.</p>
      <p>Strong <b>at <brand-name></brand-name></b> tail.</p>
      <p>Linked <a href="/z">see <brand-name></brand-name></a> inside.</p>
      <p><em>one <brand-name></brand-name></em> <em>two</em> ends.</p>
      <p>Visit <new-tab></new-tab></p>
      <button type="button"><svg width="24" height="24"><circle cx="12" cy="12" r="5" /></svg> Reserve today</button>
      <p>Ring <svg width="24" height="24"><circle cx="12" cy="12" r="5" /></svg> ahead</p>
      <p>&copy; <script data-bascik-build type="text/typescript">export default () => "2044";</script> Fern Quill, made with <b>care</b>.</p>
      <p>Ask at <front-desk></front-desk>, please.</p>
      <p>Walk <quiet-mark></quiet-mark> along the quay</p>
      <p><quiet-mark></quiet-mark> Begin early</p>
      <p>Stay for supper <quiet-mark></quiet-mark></p>
      <ul><li><a href="/m">Maps</a></li></ul>
    </main>
  </body>
</html>
`,
    "src/components/close-time/close-time.html": "six o'clock\n",
    "src/components/front-desk/front-desk.html": "the desk <b></b>\n",
    "src/components/quiet-mark/quiet-mark.html": "<strong></strong>\n",
    "src/components/new-tab/new-tab.html":
      '<a href="/n">our notes<span class="hidden"> (new tab)</span></a>\n',
    "src/components/brand-name/brand-name.html":
      "<strong>Ferry Books</strong>\n",
    "src/components/site-name/site-name.html": "Lantern\n",
  },
);

test.beforeEach(({ page }) => show(page, "pieces.html"));

const icon = (page: Page, around: string) =>
  view(page)
    .locator(around, { has: view(page).locator("svg") })
    .locator("svg");
/** Whether it is painted as highlighted words are. */
const isPainted = (page: Page, around: string) =>
  icon(page, around).evaluate((svg) => {
    const { outlineStyle, backgroundColor } = getComputedStyle(svg);
    return outlineStyle === "solid" && !/^rgba\(.*, 0\)$/.test(backgroundColor);
  });
const SVG =
  '<svg width="24" height="24"><circle cx="12" cy="12" r="5" /></svg>';
const RESERVE = `${SVG} Reserve today`;

for (const [how, typed] of [
  ["three clicks", "Hold one"],
  ["three clicks", ""],
  ["its key", "Hold one"],
  ["its key", ""],
] as const)
  test(`a button's icon, highlighted with all of it by ${how}, is painted, and goes for ${typed || "nothing"}`, async ({
    page,
  }) => {
    if (how === "three clicks") await threeClicks(page, "Reserve", 90);
    else {
      await doubleClick(page, "Reserve");
      await expect(typing(page)).toHaveCount(1);
      expect(await isPainted(page, "button")).toBe(false);
      await press(page, "ControlOrMeta+a");
    }
    await expect(typing(page)).toHaveCount(1);
    await expect.poll(() => isPainted(page, "button")).toBe(true);
    await (typed ? page.keyboard.type(typed) : press(page, "Delete"));
    await press(page, "Enter");
    await onlyChanged(page, PAGE, RESERVE, typed);
  });

test("an icon that is not painted stays when the words beside it go", async ({
  page,
}) => {
  await drag(page, "Reserve today");
  await expect(typing(page)).toHaveCount(1);
  await page.waitForTimeout(100);
  expect(await isPainted(page, "button")).toBe(false);
  await page.keyboard.type("Hold one");
  await press(page, "Enter");
  await onlyChanged(page, PAGE, "Reserve today", "Hold one");
});

test("an icon between highlighted words is painted and goes with them; Backspace beside it paints it first", async ({
  page,
}) => {
  await drag(page, ["Ring", "ahead"]);
  await expect(typing(page)).toHaveCount(1);
  await expect.poll(() => isPainted(page, "p")).toBe(true);
  await press(page, "ArrowRight");
  await expect.poll(() => isPainted(page, "p")).toBe(false);
  await press(page, "Word+ArrowLeft", "Backspace", "Backspace");
  await expect.poll(() => isPainted(page, "p")).toBe(true);
  await press(page, "Backspace", "Enter");
  await onlyChanged(page, PAGE, `Ring ${SVG} ahead`, "Ring ahead");
});

for (const word of ["clock", "Lantern"])
  for (const pace of [30, 120, 220])
    test(`a component's plain text (${word}), double clicked ${pace} ms apart in a sentence that was chosen, is not typed there or beside it`, async ({
      page,
    }) => {
      await click(page, word === "clock" ? "Sundays" : "tonight");
      await expect(page.getByTestId("studio-inspector")).toBeVisible();
      await page.waitForTimeout(600);
      await doubleClick(page, word, { pace });
      await expect(status(page)).toHaveText(NOT_TYPED);
      await expect(typing(page)).toHaveCount(0);
      await page.keyboard.type("Harbor");
      await press(page, "Delete", "Backspace", "Enter");
      await nothingChanged(page, 0);
    });

test("a component's plain text, dragged over while the words round it are typed in: those are kept, and the line says why it is not typed", async ({
  page,
}) => {
  await doubleClick(page, "Sundays");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("Mondays");
  await drag(page, "o'clock");
  await expect(status(page)).toHaveText(NOT_TYPED);
  await expect(typing(page)).toHaveCount(0);
  await press(page, "Delete");
  await expect
    .poll(() => files()[PAGE])
    .toBe(original()[PAGE]!.replace("Sundays", "Mondays"));
});

for (const [what, word, typed, from, to] of [
  ["bold, plain text", "holder", "keeper", "holder", "keeper"],
  ["bold", "Strong", "Firm", "Strong", "Firm"],
  ["a link", "Linked", "Tied", "Linked", "Tied"],
  ["italic, before another", "ends", "stops", "ends", "stops"],
] as const)
  test(`a component last in ${what}: the space after it stays in the file`, async ({
    page,
  }) => {
    await doubleClick(page, word);
    await expect(typing(page)).toHaveCount(1);
    await page.keyboard.type(typed);
    await press(page, "Enter");
    await onlyChanged(page, PAGE, from, to);
  });

test("a component that ends in words for screen readers is taken with the last letter that is seen", async ({
  page,
}) => {
  await drag(page, ["Visit", "our notes"]);
  await expect(typing(page)).toHaveCount(1);
  expect(await highlighted(page)).toContain("our notes");
  await press(page, "Delete", "Enter");
  await onlyChanged(page, PAGE, "Visit <new-tab></new-tab>", "");
});

test("a sentence with a build script in it is typed in round what that prints", async ({
  page,
}) => {
  await doubleClick(page, "Quill");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("Press");
  await press(page, "Enter");
  await onlyChanged(page, PAGE, "Fern Quill", "Fern Press");
  await doubleClick(page, "2044");
  await expect(status(page)).toHaveText(NOT_TYPED);
});

test("a word deleted by its key: a component there is highlighted first", async ({
  page,
}) => {
  await doubleClick(page, "tonight");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "ArrowLeft", "Word+Backspace");
  expect(await highlighted(page)).toBe("Lantern");
  await expect(typing(page)).toContainText("Lantern");
  await press(page, "Delete", "Enter");
  await onlyChanged(
    page,
    PAGE,
    "Meet at <site-name></site-name> tonight",
    "Meet at tonight",
  );
});

test("words typed at the end of a link that is all of its text are drawn in it", async ({
  page,
}) => {
  await doubleClick(page, "Maps");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "ArrowRight");
  await page.keyboard.type(" here");
  await expect(view(page).locator('a[href="/m"]')).toHaveText("Maps here");
  await press(page, "Enter");
  await onlyChanged(page, PAGE, "Maps</a>", "Maps here</a>");
});

test("a component that draws an empty element: no word moves as the sentence opens", async ({
  page,
}) => {
  const before = await boxOf(page, "please");
  await doubleClick(page, "please");
  await expect(typing(page)).toHaveText("Ask at the desk , please.");
  expect(await highlighted(page)).toBe("please");
  expect((await boxOf(page, "please")).x).toBeCloseTo(before.x, 1);
});

for (const [where, word] of [
  ["after", "along"],
  ["at the start, after", "Begin"],
  ["at the end, before", "supper"],
] as const)
  test(`a space ${where} a component that draws nothing is not drawn either: it stays in the file when the word beside it is typed over`, async ({
    page,
  }) => {
    await doubleClick(page, word);
    await expect(typing(page)).toHaveCount(1);
    await page.keyboard.type("new");
    await press(page, "Enter");
    await onlyChanged(page, PAGE, word, "new");
  });
