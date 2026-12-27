import { expect, test, type Page } from "@playwright/test";
import { PORT } from "../playwright.config.ts";
import {
  bookshop,
  boxOf,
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

// An element in a sentence with nothing in it, which a script of the page fills
// at load, later, or never: it stays when the words beside it go, is in no
// key's way, and a text that the person emptied can still be found on the page.
// (in-frame.js and typing-in-frame.js state the rules.)

const PAGE = "src/pages/filled.html";
const { files, nothingChanged, onlyChanged, show } = bookshop(PORT + 92, {
  [PAGE]: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Filled</title>
    <link rel="stylesheet" href="/css/styles.css" />
    <style>
      main > * { margin-block: 6px; }
      .star { display: inline-block; width: 16px; height: 16px; background: gold; }
    </style>
  </head>
  <body>
    <main>
      <h1>Your order</h1>
      <p>Sum <strong id="sum" data-testid="sum"></strong></p>
      <p>Total <span id="total"></span> books</p>
      <p>Pages <b data-count></b> read</p>
      <p>Weight <strong id="kg"> </strong> grams</p>
      <p>Hours <time></time> vary</p>
      <p>Closing <span class="x"><em id="deep"></em></span> soon</p>
      <p>Postage <span class="post" data-testid="post"></span></p>
      <p>Rated <i class="star" data-testid="star"></i> highly</p>
      <p>First shelf<br />upper room</p>
      <h2 id="later">Late words</h2>
      <p>Points <b id="points"></b></p>
      <p id="notice"></p>
    </main>
    <script>
      const sum = document.getElementById("sum");
      sum.textContent = "$12.00";
      document.querySelector(".post").textContent = "$3.00";
      const fill = () => {
        for (const id of ["total", "kg", "deep"])
          document.getElementById(id).textContent = "12";
        document.querySelector("[data-count]").textContent = "12";
        document.querySelector("time").textContent = "12";
      };
      addEventListener("fill", fill);
      const later = document.getElementById("later");
      const notice = document.getElementById("notice");
      const points = document.getElementById("points");
    </script>
  </body>
</html>
`,
});

/** What the page's scripts could not do. */
const errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(String(error)));
  await show(page, "filled.html");
});

/** The page's own script fills what it left empty at load. */
const fill = (page: Page) =>
  view(page)
    .locator("body")
    .evaluate(() => void dispatchEvent(new Event("fill")));

/** The first word of each sentence, the word after the element, and it. */
const LATER = [
  ["Total", "books", '<span id="total"></span>'],
  ["Pages", "read", "<b data-count></b>"],
  ["Weight", "grams", '<strong id="kg"> </strong>'],
  ["Hours", "vary", "<time></time>"],
  ["Closing", "soon", '<span class="x"><em id="deep"></em></span>'],
] as const;

for (const [first, last, element] of LATER) {
  test(`${element}, filled later, stays when the words beside it are typed over or taken out`, async ({
    page,
  }) => {
    await threeClicks(page, first, 90);
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe(first);
    await page.keyboard.type("Now");
    await press(page, "Enter");
    await onlyChanged(page, PAGE, `${first} ${element}`, `Now ${element}`);
    await fill(page);
    await expect(view(page).getByText(/^Now 12 /)).toHaveText(`Now 12 ${last}`);
    expect(errors).toEqual([]);
  });

  test(`a drag from "${first}" to "${last}" past ${element} takes the side it shows, and the element stays`, async ({
    page,
  }) => {
    await drag(page, [first, last]);
    await expect(typing(page)).toHaveCount(1);
    const side = await highlighted(page);
    expect([first, last]).toContain(side);
    await press(page, "Delete", "Enter");
    await expect.poll(() => files()[PAGE]).not.toContain(side);
    expect(files()[PAGE]).toContain(element);
    expect(files()[PAGE]).toContain(side === first ? last : first);
    await fill(page);
    expect(errors).toEqual([]);
  });

  test(`Backspace goes past ${element}, which nobody sees, a letter at each press, and Undo brings each back`, async ({
    page,
  }) => {
    await doubleClick(page, last);
    await expect(typing(page)).toHaveCount(1);
    await press(page, "ArrowLeft", "Backspace");
    // (A space of its own stays in it.)
    const own = element.includes("> <") ? " " : "";
    const words = () => typing(page).evaluate((text) => text.textContent);
    expect(await words()).toBe(`${first}${own}${last}`);
    await press(page, "Backspace");
    expect(await words()).toBe(`${first.slice(0, -1)}${own}${last}`);
    await press(page, "ControlOrMeta+z", "ControlOrMeta+z");
    expect(await words()).toBe(`${first} ${own}${last}`);
    await press(page, "Backspace", "Enter");
    // Both of the file's spaces were drawn as one, and that one is gone.
    await onlyChanged(
      page,
      PAGE,
      `${first} ${element} ${last}`,
      `${first}${element}${last}`,
    );
  });
}

for (const [words, id, element, shown] of [
  ["Sum", "sum", '<strong id="sum" data-testid="sum"></strong>', "$12.00"],
  ["Postage", "post", '<span class="post" data-testid="post"></span>', "$3.00"],
] as const)
  test(`${element}, filled as the page loads, stays when "${words}" is typed over, and its own words are refused`, async ({
    page,
  }) => {
    const filled = view(page).getByTestId(id);
    await expect(filled).toHaveText(shown);
    await threeClicks(page, words, 90);
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe(words);
    await page.keyboard.type("To pay");
    await press(page, "Enter");
    await onlyChanged(page, PAGE, `${words} ${element}`, `To pay ${element}`);
    await expect(filled).toHaveText(shown);
    expect(errors).toEqual([]);
    const { x, y, width, height } = (await filled.boundingBox())!;
    await page.mouse.dblclick(x + width / 2, y + height / 2);
    await expect(status(page)).toHaveText(NOT_TYPED);
    await expect(typing(page)).toHaveCount(0);
  });

test("an icon that a style draws still goes with the sentence it is highlighted in", async ({
  page,
}) => {
  await threeClicks(page, "Rated", 90);
  await expect(typing(page)).toHaveCount(1);
  expect(await highlighted(page)).toMatch(/^Rated +highly$/);
  await page.keyboard.type("Loved");
  await press(page, "Enter");
  await onlyChanged(
    page,
    PAGE,
    'Rated <i class="star" data-testid="star"></i> highly',
    "Loved",
  );
});

/* ---- The key for a line ---- */

/** The editing keys that a Mac has as Cmd+Backspace and Ctrl+K, on any system:
 * what the browser is told when they are pressed. */
async function lineKey(page: Page, isBack: boolean) {
  const session = await page.context().newCDPSession(page);
  const key = isBack ? "Backspace" : "Delete";
  const code = isBack ? 8 : 46;
  await session.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key,
    code: key,
    windowsVirtualKeyCode: code,
    commands: [isBack ? "deleteToBeginningOfLine" : "deleteToEndOfLine"],
  });
  await session.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code: key,
    windowsVirtualKeyCode: code,
  });
}

for (const [isBack, word, to] of [
  [true, "upper", "ArrowLeft"],
  [false, "shelf", "ArrowRight"],
] as const)
  test(`the key that takes a line ${isBack ? "back to its start" : "on to its end"} joins two lines when there is none of it to take`, async ({
    page,
  }) => {
    await doubleClick(page, word);
    await expect(typing(page)).toHaveCount(1);
    await press(page, to);
    await lineKey(page, isBack);
    await expect(typing(page)).toHaveText("First shelfupper room");
    await expect(typing(page).locator("br")).toHaveCount(0);
    await press(page, "ControlOrMeta+z");
    await expect(typing(page).locator("br")).toHaveCount(1);
    // With something on that side in its line, that is what goes.
    await press(page, isBack ? "End" : "Home");
    await lineKey(page, isBack);
    await expect(typing(page)).toHaveText(
      isBack ? "First shelf" : "upper room",
    );
    await press(page, "ControlOrMeta+z", to);
    await press(page, "Escape");
    await nothingChanged(page, 0);
  });

test("that key joins a line just made with Shift+Enter too", async ({
  page,
}) => {
  await doubleClick(page, "room");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "ArrowLeft", "Shift+Enter");
  await expect(typing(page)).toHaveText(/upper ?\nroom/, {
    useInnerText: true,
  });
  await lineKey(page, true);
  await press(page, "Enter");
  await expect(typing(page)).toHaveCount(0);
  await expect.poll(() => files()[PAGE]).toMatch(/<br \/>upper ?room<\/p>/);
});

/* ---- A text that the person emptied ---- */

for (const [what, word, selector, from, to] of [
  [
    "whose id a script names",
    "Late",
    "#later",
    '<h2 id="later">Late words</h2>',
    '<h2 id="later"></h2>',
  ],
  [
    "with an empty element left in it",
    "Points",
    "p:has(#points)",
    'Points <b id="points"></b>',
    '<b id="points"></b>',
  ],
] as const)
  test(`a text ${what}, emptied, keeps a place on the page to type in again, also once it is drawn again`, async ({
    page,
  }) => {
    const text = view(page).locator(selector);
    const says = (element: Element) =>
      getComputedStyle(element, "::before").content;
    await threeClicks(page, word, 90);
    await text.evaluate((element) => element.setAttribute("title", "before"));
    await press(page, "Delete", "Enter");
    await expect.poll(() => text.evaluate(says)).toBe('"No words here"');
    await onlyChanged(page, PAGE, from, to);
    await expect(text).not.toHaveAttribute("title");
    await expect.poll(() => text.evaluate(says)).toBe('"No words here"');
    // One that was empty all along is a script's to fill.
    expect(await view(page).locator("#notice").evaluate(says)).toBe("none");
  });

test("an emptied text whose id a script names is typed in again where it says that it has no words", async ({
  page,
}) => {
  await threeClicks(page, "Late", 90);
  await press(page, "Delete", "Enter");
  const text = view(page).locator("#later");
  await expect.poll(() => files()[PAGE]).toContain('<h2 id="later"></h2>');
  await page.waitForTimeout(1500);
  const { x, y, height } = (await text.boundingBox())!;
  expect(height).toBeGreaterThan(8);
  await page.mouse.dblclick(x + 20, y + height / 2);
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("New words");
  await press(page, "Enter");
  await onlyChanged(page, PAGE, "Late words", "New words");
});
