import { expect, test, type Page } from "@playwright/test";
import { PORT } from "../playwright.config.ts";
import {
  bookshop,
  boxOf,
  click,
  doubleClick,
  drag,
  heading,
  highlighted,
  middle,
  NOT_TYPED,
  press,
  status,
  threeClicks,
  typing,
  view,
} from "./bookshop.ts";

// Where a drag over words is let go, and what stays when the words beside it are
// typed over: a drag that ends with nothing highlighted did nothing at all, and
// an element that the page's script looks for is never taken out unseen.
// (in-frame.js and typing-in-frame.js state the rules.)

const PAGE = "src/pages/let-go.html";
const MENU = "src/components/shop-menu/shop-menu.html";
const COUNT = '<span id="cart-count" data-testid="shop-menu-count">0</span>';
const { files, original, nothingChanged, onlyChanged, saveTakes, show } =
  bookshop(PORT + 98, {
    [PAGE]: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Let go</title>
    <link rel="stylesheet" href="/css/styles.css" />
    <style>
      main { padding-block: 0; }
      main > *, main section > * { margin-block: 6px; }
    </style>
  </head>
  <body>
    <shop-menu></shop-menu>
    <main>
      <h1>Shelves by the river</h1>
      <ul>
        <li>Ring <a href="tel:1">01 23</a></li>
        <li><b>Second hand</b> upstairs, <mark>half price</mark></li>
      </ul>
      <page-intro></page-intro>
      <p>Lines one<br />second line</p>
      <p>Item alpha <a href="/beta">beta link</a>, then more.</p>
      <p>Meet at <site-name></site-name> tonight</p>
      <p>You have <b id="stock">3</b> books left</p>
      <p>Open <time datetime="09:00">at nine</time> daily</p>
      <p>Made with <span class="soft">great care</span> here</p>
      <p>We hold <span class="total">forty</span> old maps</p>
      <p>Micro<wbr />scope lens</p>
      <p class="hours">Written in the file</p>
      <p>Read <a href="/x">along maps <map-name></map-name></a> <a href="/x">of old</a></p>
      <p>A lamp <svg data-testid="lamp" width="40" height="16"><rect width="40" height="16"/></svg> burns</p>
      <p role="status"></p>
      <p id="filled"></p>
      <p id="plain"></p>
      <closing-note></closing-note>
      <closing-note></closing-note>
      <script>
        document.getElementById("filled").hidden = false;
      </script>
      <script type="module">
        document.querySelector(".total").textContent = "forty";
        document.querySelector(".hours").textContent = "Closed today";
      </script>
    </main>
  </body>
</html>
`,
    [MENU]: `<nav data-testid="shop-menu">
  <ul>
    <li><a href="/new">New this week</a></li>
    <li><a id="cart-link" href="/cart">Cart ${COUNT}</a></li>
  </ul>
</nav>
<script type="module" src="shop-menu.ts"></script>
`,
    "src/components/shop-menu/shop-menu.ts": `const link = document.getElementById("cart-link") as HTMLAnchorElement;
const count = document.getElementById("cart-count") as HTMLSpanElement;
count.textContent = "0";
link.setAttribute("aria-label", "Cart, 0 books");
`,
    "src/components/page-intro/page-intro.html": `<section data-testid="page-intro">
  <h2>Tell us about</h2>
  <p>the book you want</p>
</section>
`,
    "src/components/closing-note/closing-note.html":
      '<p data-testid="closing-note">Quiet after six</p>\n',
    "src/components/map-name/map-name.html": "Willow\n",
    "src/components/site-name/site-name.html": "Lantern\n",
  });

test.beforeEach(({ page }) => show(page, "let-go.html"));

/* ---- The line (first, before there is anything to undo) ---- */

test('"There is nothing to undo." gives way to what is said of the next words', async ({
  page,
}) => {
  const undoNothing = async () => {
    await press(page, "ControlOrMeta+z");
    await expect(status(page)).toHaveText("There is nothing to undo.");
  };
  await undoNothing();
  await doubleClick(page, "Quiet");
  await expect(status(page)).toHaveText(/^These words are part of the/);
  await press(page, "Escape");
  await undoNothing();
  await page.mouse.move(...middle(await boxOf(page, "Lantern")));
  await doubleClick(page, "Lantern");
  await expect(status(page)).toHaveText(NOT_TYPED);
});

/* ---- A drag that ends with nothing highlighted ---- */

type Place = readonly [x: number, y: number];
const SIDES = ["left", "right", "above", "below"] as const;

/** Press on one end of these words, go over them, then let go there. */
async function letGo(
  page: Page,
  words: string,
  isBack: boolean,
  end: (from: Place, frame: Record<(typeof SIDES)[number], number>) => Place,
) {
  const { x, y, width, height } = await boxOf(page, words);
  const outer = (await page
    .getByTestId("studio-frame")
    .locator("iframe")
    .boundingBox())!;
  const ends: Place[] = [
    [x + 0.5, y + height / 2],
    [x + width - 0.5, y + height / 2],
  ];
  if (isBack) ends.reverse();
  await page.mouse.move(...ends[0]!);
  await page.mouse.down();
  await page.mouse.move(...ends[1]!, { steps: 8 });
  const last = end(ends[0]!, {
    left: outer.x - 15,
    right: outer.x + outer.width + 15,
    above: outer.y - 15,
    below: Math.min(outer.y + outer.height + 15, 890),
  });
  await page.mouse.move(...last, { steps: 8 });
  await page.mouse.up();
}
const outside =
  (side: (typeof SIDES)[number]): Parameters<typeof letGo>[3] =>
  ([x, y], frame) =>
    side === "left" || side === "right"
      ? [frame[side], y + 3]
      : [x, frame[side]];

/** The words to drag over, and whether they begin or end their text: then a
 * drag from there that goes on past that end leaves nothing highlighted. */
const WORDS = [
  ["Ring", "first"],
  ["upstairs,", ""],
  ["New this week", "first last"],
  ["Shelves", "first"],
  ["Tell us about", "first last"],
  ["beta link", ""],
  ["great care", ""],
] as const;

for (const hook of [0, 1500])
  for (const [words, ends] of WORDS)
    test(`"${words}", dragged over and let go outside the page on each side (saves take ${hook} ms): with nothing highlighted, nothing is chosen, said or taken out`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      saveTakes(hook);
      const inspector = page.getByTestId("studio-inspector");
      for (const isBack of [false, true])
        for (const side of SIDES) {
          const what = `${isBack ? "backwards" : "forwards"}, ${side}`;
          await letGo(page, words, isBack, outside(side));
          await page.waitForTimeout(150);
          const isOver = (await highlighted(page)) === "";
          const isPast = isBack
            ? ends.includes("last") && ["right", "below"].includes(side)
            : ends.includes("first") && ["left", "above"].includes(side);
          if (isPast) expect(isOver, what).toBe(true);
          await expect(status(page), what).toHaveText("");
          await expect(typing(page), what).toHaveCount(isOver ? 0 : 1);
          if (isOver) {
            await expect(inspector, what).toBeHidden();
            await press(page, "Delete", "Backspace");
            await page.waitForTimeout(100);
            await expect(inspector, what).toBeHidden();
          }
          expect(files(), what).toEqual(original());
          await press(page, "Escape", "Escape");
          await expect(inspector, what).toBeHidden();
        }
      await nothingChanged(page, hook);
    });

for (const [words, isBack, by] of [
  ["Ring", false, [0, -20]],
  ["Ring", false, [-6, 0]],
  ["New this week", true, [8, 14]],
  ["Shelves", false, [0, -14]],
  ["Tell us about", true, [10, 12]],
] as const)
  test(`"${words}", dragged over${isBack ? " backwards" : ""} and back, let go ${by.join(" and ")} pixels from where it began: nothing is said, and the words still open`, async ({
    page,
  }) => {
    await letGo(page, words, isBack, ([x, y]) => [x + by[0], y + by[1]]);
    await page.waitForTimeout(200);
    expect(await highlighted(page)).toBe("");
    await expect(status(page)).toHaveText("");
    await expect(page.getByTestId("studio-inspector")).toBeHidden();
    await press(page, "Delete");
    await nothingChanged(page, 0);
    await drag(page, words);
    await expect(typing(page)).toHaveCount(1);
    await expect(page.getByTestId("studio-inspector")).toBeVisible();
    expect(await highlighted(page)).toBe(words);
  });

test("what was chosen before a drag that ends with nothing highlighted stays chosen, and no key takes it out", async ({
  page,
}) => {
  await click(page, "alpha");
  await expect(heading(page)).toBeVisible();
  const chosen = await heading(page).textContent();
  await page.waitForTimeout(600);
  await letGo(page, "Ring", false, outside("left"));
  await page.waitForTimeout(200);
  await expect(heading(page)).toHaveText(chosen!);
  await expect(status(page)).toHaveText("");
  await press(page, "Delete");
  await expect(heading(page)).toHaveText(chosen!);
  await nothingChanged(page, 0);
});

test("a drag over a picture alone highlights it, and Delete takes it out", async ({
  page,
}) => {
  const lamp = (await view(page).getByTestId("lamp").boundingBox())!;
  const y = lamp.y + lamp.height / 2;
  await page.mouse.move(lamp.x - 1, y);
  await page.mouse.down();
  await page.mouse.move(lamp.x + lamp.width + 1, y, { steps: 6 });
  await page.mouse.up();
  await expect(typing(page)).toHaveCount(1);
  expect(await highlighted(page)).toBe("");
  await press(page, "Delete", "Enter");
  await expect.poll(() => files()[PAGE]).toMatch(/<p>A lamp\s+burns<\/p>/);
});

test("a drag over the end of a line alone, no letter of it, did nothing", async ({
  page,
}) => {
  const one = await boxOf(page, "Lines one");
  const second = await boxOf(page, "second line");
  await page.mouse.move(one.x + one.width + 40, one.y + one.height / 2);
  await page.mouse.down();
  await page.mouse.move(second.x + 0.5, second.y + second.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  await page.waitForTimeout(200);
  await expect(typing(page)).toHaveCount(0);
  await expect(status(page)).toHaveText("");
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  await press(page, "Delete");
  await nothingChanged(page, 0);
});

// (The browser itself loses the highlight there.)
test("a drag backwards from the first letter of a link over the words before it is never silent: they are highlighted, and only they go", async ({
  page,
}) => {
  const from = await boxOf(page, "of old");
  const letter = await boxOf(page, "along maps");
  await page.mouse.move(from.x + 2 * from.scale, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(letter.x + 0.5, letter.y + letter.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  await expect(typing(page)).toHaveCount(1);
  const words = await highlighted(page);
  expect(words).toMatch(/^along maps Willow( o)?$/);
  await page.keyboard.type("new");
  await press(page, "Enter");
  await expect.poll(() => files()[PAGE]).not.toEqual(original()[PAGE]);
  const [, kept = ""] = /Willow( o)?$/.exec(words)!;
  expect(files()[PAGE]).toMatch(/<p>Read .*new.*f old<\/a><\/p>/);
  expect(files()[PAGE]!.includes(">of old<")).toBe(kept === "");
});

test("a drag that does cover words that cannot be typed says so, let go outside the page too", async ({
  page,
}) => {
  await drag(page, "Lantern");
  await expect(status(page)).toHaveText(NOT_TYPED);
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  await press(page, "Escape");
  await expect(status(page)).toHaveText("");
  await letGo(page, "Lantern", false, outside("left"));
  await page.waitForTimeout(300);
  if ((await highlighted(page)) === "")
    await expect(typing(page)).toHaveCount(0);
  await press(page, "Delete", "Enter");
  await expect
    .poll(() => files()[PAGE])
    .toContain("<site-name></site-name> tonight");
});

for (const isBack of [false, true])
  for (const side of [...SIDES, "back"] as const)
    test(`words that a script wrote, dragged over ${isBack ? "backwards" : "forwards"} and let go ${side === "back" ? "where it began, 20 pixels up" : `outside the page, ${side}`}: refused when they are covered, and nothing is said when not`, async ({
      page,
    }) => {
      const words = "Closed today";
      await letGo(
        page,
        words,
        isBack,
        side === "back" ? ([x, y]) => [x, y - 20] : outside(side),
      );
      await page.waitForTimeout(200);
      // Up and left is before its first letter, down and right after its last.
      const goesOn = isBack ? ["left", "above", "back"] : ["right", "below"];
      await expect(status(page)).toHaveText(
        goesOn.includes(side) ? NOT_TYPED : "",
      );
      await expect(page.getByTestId("studio-inspector")).toBeHidden();
      await press(page, "Delete");
      await nothingChanged(page, 0);
    });

test("a drag that begins after the last letter of a heading and goes on over other words did nothing", async ({
  page,
}) => {
  const heading = await boxOf(page, "Shelves by the river");
  const item = await boxOf(page, "Ring");
  await page.mouse.move(heading.x + heading.width + 40, heading.y + 5);
  await page.mouse.down();
  await page.mouse.move(item.x + item.width, item.y + item.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(await highlighted(page)).toBe("");
  await expect(status(page)).toHaveText("");
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  await press(page, "Delete");
  await nothingChanged(page, 0);
});

/* ---- Beside words of a block that is chosen ---- */

for (const [words, isBack, by] of [
  ["Shelves", true, -3],
  ["Shelves", true, -7],
  ["01 23", false, 5],
] as const)
  test(`"${words}" in a block that is chosen, dragged over to ${Math.abs(by)} pixels beside it: highlighted, and typed over`, async ({
    page,
  }) => {
    await click(page, words);
    await expect(heading(page)).toBeVisible();
    await page.waitForTimeout(600);
    const { x, width } = await boxOf(page, words);
    await letGo(page, words, isBack, ([, y]) => [
      (by < 0 ? x : x + width) + by,
      y,
    ]);
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe(words);
    await page.keyboard.type("Tables");
    await press(page, "Enter");
    await onlyChanged(page, PAGE, words, "Tables");
  });

/* ---- An element that a script may look for ---- */

for (const how of ["three clicks", "its key", "Delete, then typing"])
  test(`the cart's count, which a script fills, stays when "Cart" is typed over by ${how}`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    if (how === "its key") {
      await doubleClick(page, "Cart");
      await expect(typing(page)).toHaveCount(1);
      await press(page, "ControlOrMeta+a");
    } else await threeClicks(page, "Cart", 90);
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe("Cart");
    if (how.startsWith("Delete")) await press(page, "Delete");
    await page.keyboard.type("Basket");
    await press(page, "Enter");
    await onlyChanged(page, MENU, "Cart <span", "Basket <span");
    await expect(view(page).getByTestId("shop-menu-count")).toHaveText("0");
    expect(errors).toEqual([]);
  });

test("a word that the page's own script writes is refused, with the line", async ({
  page,
}) => {
  const count = view(page).getByTestId("shop-menu-count");
  const { x, y, width, height } = (await count.boundingBox())!;
  await page.mouse.dblclick(x + width / 2, y + height / 2);
  await expect(status(page)).toHaveText(NOT_TYPED);
  await expect(typing(page)).toHaveCount(0);
  await page.keyboard.type("5");
  await press(page, "Delete", "Enter");
  await nothingChanged(page, 0);
});

for (const [what, word, shown, from, to] of [
  ["with an id", "books", "books left", "books left", "New"],
  ["that is more than formatting", "Open", "Open", "Open <time", "New <time"],
  ["that a script writes", "hold", "We hold", "We hold <", "New <"],
] as const)
  test(`an element ${what} in a sentence: three clicks take the words on one side, and it stays`, async ({
    page,
  }) => {
    await threeClicks(page, word, 90);
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe(shown);
    await page.keyboard.type("New");
    await press(page, "Enter");
    await onlyChanged(page, PAGE, from, to);
  });

test("words typed and taken back while typing are not taken for a script's: they open again", async ({
  page,
}) => {
  await doubleClick(page, "alpha");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("gamma");
  await press(page, "ControlOrMeta+z", "Enter");
  await expect(typing(page)).toHaveCount(0);
  await doubleClick(page, "alpha");
  await expect(typing(page)).toHaveCount(1);
  await expect(status(page)).toHaveText("");
});

test("a chosen link with an id, all there is in its item, is no block to move: a drag from it highlights its words", async ({
  page,
}) => {
  await doubleClick(page, "Cart");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "Escape");
  await expect(typing(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText("<a>");
  await page.waitForTimeout(600);
  await letGo(page, "Cart", true, ([x, y]) => [x - 30, y]);
  await expect(typing(page)).toHaveCount(1);
  // (Pressed at the edge of the last letter, the browser may leave it out.)
  expect(await highlighted(page)).toMatch(/^Cart?$/);
});

test("its own words are typed over by themselves, and its tag stays when they are gone", async ({
  page,
}) => {
  await doubleClick(page, "nine");
  await expect(typing(page)).toHaveText("at nine");
  await press(page, "ControlOrMeta+a", "Delete", "Enter");
  await onlyChanged(page, PAGE, ">at nine</time>", "></time>");
});

test("a styled word with no id goes with the sentence, tag and all", async ({
  page,
}) => {
  await threeClicks(page, "Made", 90);
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("New words");
  await press(page, "Enter");
  await onlyChanged(
    page,
    PAGE,
    'Made with <span class="soft">great care</span> here',
    "New words",
  );
});

test("an empty text that a script fills is not marked as one without words; another is", async ({
  page,
}) => {
  const says = (selector: string) =>
    view(page)
      .locator(selector)
      .evaluate((element) => getComputedStyle(element, "::before").content);
  await expect.poll(() => says("#plain")).toBe('"No words here"');
  expect(await says("[role=status]")).toBe("none");
  expect(await says("#filled")).toBe("none");
});

/* ---- Line breaks ---- */

for (const [key, word, keys] of [
  ["Backspace at the start of the line after it", "second", ["ArrowLeft"]],
  ["Delete at the end of the line before it", "one", ["ArrowRight"]],
] as const)
  test(`one press of ${key} takes out a line break, and Undo puts it back`, async ({
    page,
  }) => {
    await doubleClick(page, word);
    await expect(typing(page)).toHaveCount(1);
    await press(page, ...keys, key.split(" ")[0]!);
    await expect(typing(page)).toHaveText("Lines onesecond line");
    await expect(typing(page).locator("br")).toHaveCount(0);
    await press(page, "ControlOrMeta+z");
    await expect(typing(page).locator("br")).toHaveCount(1);
    await press(page, key.split(" ")[0]!, "Enter");
    await onlyChanged(page, PAGE, "one<br />second", "onesecond");
  });

for (const [key, words] of [
  ["Backspace", "Micrscope lens"],
  ["Delete", "Microcope lens"],
] as const)
  test(`a place where a word may break is not in the way of ${key}`, async ({
    page,
  }) => {
    await doubleClick(page, "lens");
    await expect(typing(page)).toHaveCount(1);
    // Right beside it.
    await typing(page)
      .locator("wbr")
      .evaluate(
        (wbr, isAfter) =>
          isAfter
            ? getSelection()!.collapse(wbr.nextSibling, 0)
            : getSelection()!.collapse(wbr.previousSibling, 5),
        key === "Backspace",
      );
    await press(page, key);
    await expect(typing(page)).toHaveText(words);
  });

/* ---- Rules of typing-in-frame.js that nothing else tried ---- */

test("a whole link dragged over from the space before it: the new words are the link's", async ({
  page,
}) => {
  const { x, width, y, height } = await boxOf(page, "alpha");
  const end = await boxOf(page, "beta link");
  await page.mouse.move(x + width + 0.5, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width, y + height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(typing(page)).toHaveCount(1);
  expect(
    await view(page)
      .locator("body")
      .evaluate(() => getSelection()!.toString()),
  ).toBe(" beta link");
  await page.keyboard.type("new");
  await press(page, "Enter");
  await expect.poll(() => files()[PAGE]).toContain('<a href="/beta">new</a>');
});

test("an input method that is left without writing leaves no step for Undo", async ({
  page,
}) => {
  await doubleClick(page, "alpha");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("gamma");
  const session = await page.context().newCDPSession(page);
  for (const text of ["\u306b", ""])
    await session.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await expect(typing(page)).toContainText("Item gamma beta link");
  await press(page, "ControlOrMeta+z");
  await expect(typing(page)).toContainText("Item alpha beta link");
});
