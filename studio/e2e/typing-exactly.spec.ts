import { expect, test, type Page } from "@playwright/test";
import { PORT } from "../playwright.config.ts";
import {
  bookshop,
  boxOf,
  click,
  doubleClick,
  heading,
  highlighted,
  highlightedExactly,
  middle,
  drag,
  NOT_TYPED,
  press,
  status,
  threeClicks,
  typing,
  view,
} from "./bookshop.ts";

// What is highlighted on the page is what goes, and nothing else, wherever a
// drag begins or ends among links, bold, components and pictures, and new words
// come where the old ones were. (typing-in-frame.js states the rules; words
// drawn at random are in typing-at-random.spec.ts.)

const PAGE = "src/pages/exactly.html";
const CARD = "src/components/shelf-card/shelf-card.html";
const BRAND = "src/components/brand-name/brand-name.html";
const { files, original, nothingChanged, onlyChanged, show } = bookshop(
  PORT + 90,
  {
    [PAGE]: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Exactly</title>
    <link rel="stylesheet" href="/css/styles.css" />
    <!-- All of it is in view. -->
    <style>
      main { padding-block: 0; }
      main > * { margin-block: 4px; }
    </style>
  </head>
  <body>
    <main>
      <h1>A quiet shop by the river</h1>
      <p style="padding: 8px 40px"><a href="/a">First button</a> <a href="/b">Second button</a></p>
      <p>Read <a href="/journal">our journal</a>, or <strong>call us</strong> <em>any day</em> before noon.</p>
      <p>Welcome to <brand-name></brand-name>, friend of books.</p>
      <p><crest-mark></crest-mark> opens the sentence.</p>
      <p>The sentence closes with <crest-mark></crest-mark></p>
      <shelf-card data-bascik-prop-title="Tidal Letters" data-bascik-prop-author="Mara Lindqvist">Notes from <b>one island</b> a day.</shelf-card>
      <h2>Meet at <site-name></site-name> tonight</h2>
      <p>Copyright <this-year></this-year> Harbor shop.</p>
      <p>Written <by-line></by-line> by hand.</p>
      <p><star-mark></star-mark><star-mark></star-mark> Rated highly</p>
      <p>Between <site-name></site-name><this-year></this-year> unsure</p>
      <p><svg width="10" height="10"></svg>chime</p>
      <p>Silent <no-words></no-words>partner here</p>
      <button type="button"><svg width="10" height="10"></svg> Ring ahead</button>
      <p>Na\u00efve caf\u00e9 \u{1F4DA} shelves &copy; always</p>
      <pre>Mon   nine
Tue   <site-name></site-name>  zero</pre>
    </main>
  </body>
</html>
`,
    [CARD]: `<article data-testid="shelf-card">
  <h3 data-bascik-prop-title>Untitled</h3>
  <p>By <b data-bascik-prop-author>someone</b> of this shop</p>
  <p><span data-bascik-slot></span></p>
</article>
`,
    [BRAND]: "<strong>Ferry Books</strong>\n",
    "src/components/crest-mark/crest-mark.html": "<strong>Crest</strong>\n",
    "src/components/star-mark/star-mark.html": "<b>*</b>\n",
    "src/components/no-words/no-words.html": "<!-- Nothing yet. -->\n",
    "src/components/site-name/site-name.html": "Lantern\n",
    "src/components/this-year/this-year.html": `<script data-bascik-build type="text/typescript">
  export default () => "2031";
</script>
`,
    "src/components/by-line/by-line.html": "by <b>Ann</b>\n",
  },
);

test.beforeEach(({ page }) => show(page, "exactly.html"));

/* ---- A drag that begins or ends beside what is kept whole ---- */

const WELCOME = "Welcome to <brand-name></brand-name>, friend of books.";
for (const back of [false, true])
  for (const before of [0, 2, 4]) {
    const how = `${before} px ${back ? "after them, backwards" : "before them"}`;
    const open = (page: Page, words: string) =>
      drag(page, words, { before, back });

    for (const [act, typed] of [
      ["Delete", ""],
      ["new words", "Ana"],
    ] as const)
      test(`a card's author, dragged over from ${how}, then ${act}: only that card's author changes`, async ({
        page,
      }) => {
        await open(page, "Mara Lindqvist");
        await expect(typing(page)).toHaveCount(1);
        expect(await highlighted(page)).toBe("Mara Lindqvist");
        await (typed ? page.keyboard.type(typed) : press(page, "Delete"));
        await press(page, "Enter");
        await onlyChanged(page, PAGE, "Mara Lindqvist", typed);
      });

    test(`a component's first word, dragged over from ${how}: what is highlighted goes, where it is written`, async ({
      page,
    }) => {
      await open(page, "Ferry");
      await expect(typing(page)).toHaveCount(1);
      const shown = await highlightedExactly(page);
      expect(shown).toMatch(/^Ferry( B?)?$/);
      await page.keyboard.type("Quay");
      await press(page, "Enter");
      await onlyChanged(page, BRAND, shown, "Quay");
    });

    test(`words before a component, dragged over from ${how}: only those go`, async ({
      page,
    }) => {
      await open(page, "come to");
      await expect(typing(page)).toHaveCount(1);
      const shown = await highlightedExactly(page);
      expect(shown).toMatch(/^e?l?come to ?$/);
      await press(page, "Delete", "Enter");
      await onlyChanged(page, PAGE, shown, "");
    });

    test(`the last word of a link, dragged over from ${how}: the new word is in the link, when all the old ones were`, async ({
      page,
    }) => {
      await open(page, "journal");
      await expect(typing(page)).toHaveCount(1);
      const shown = await highlightedExactly(page);
      expect(shown).toMatch(/^r? ?journal,?$/);
      await page.keyboard.type("paper");
      await press(page, "Enter");
      const isLinks = !shown.endsWith(",");
      const left = "our journal".replace(shown.replace(",", ""), "");
      if (isLinks)
        return onlyChanged(page, PAGE, "our journal</a>", `${left}paper</a>`);
      // A space at the end of a link is put after it.
      const space = /\s*$/.exec(left)![0];
      const link = left.trimEnd();
      await onlyChanged(
        page,
        PAGE,
        "our journal</a>,",
        `${link}</a>${space}paper`,
      );
    });
  }

for (const back of [false, true])
  test(`a component by itself, dragged over ${back ? "backwards" : "forwards"}: its own words go, in its file`, async ({
    page,
  }) => {
    await drag(page, "Ferry Books", { back });
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe("Ferry Books");
    await page.keyboard.type("Harbor Books");
    await press(page, "Enter");
    await onlyChanged(page, BRAND, "Ferry Books", "Harbor Books");
  });

for (const back of [false, true])
  test(`words on both sides of a component, dragged over ${back ? "backwards" : "forwards"}: it goes with them, and Undo brings all back`, async ({
    page,
  }) => {
    await drag(page, ["come to", "friend"], { back });
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toMatch(/^come to Ferry Books ?, friend$/);
    await press(page, "Delete", "Enter");
    await onlyChanged(page, PAGE, WELCOME, "Wel of books.");
    await press(page, "ControlOrMeta+z");
    await expect.poll(files).toEqual(original());
  });

test("a drag that begins on an icon, or up to 8 pixels of the screen left of a text, highlights its words", async ({
  page,
}) => {
  const box = await boxOf(page, "A quiet");
  expect(box.scale).toBeLessThan(0.7);
  await page.mouse.move(box.x - 7.5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width, box.y + box.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await expect(typing(page)).toHaveCount(1);
  expect(await highlighted(page)).toBe("A quiet");
  await press(page, "Escape");
  const icon = (await view(page).locator("button svg").boundingBox())!;
  const end = await boxOf(page, "Ring");
  await page.mouse.move(icon.x + 2, icon.y + icon.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width, end.y + end.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await expect(typing(page)).toHaveCount(1);
  expect(await highlighted(page)).toBe("Ring");
});

test("words from a card's author on: only those beside it are highlighted, without the space between", async ({
  page,
}) => {
  await drag(page, ["qvist", "this shop"]);
  await expect(typing(page)).toHaveCount(1);
  expect(await highlightedExactly(page)).toBe("of this shop");
  await press(page, "Delete", "Enter");
  await onlyChanged(page, CARD, "</b> of this shop", "</b>");
});

/* ---- Where new words come ---- */

for (const [what, word, typed, from, to] of [
  ["a link", "journal", "paper", "our journal</a>", "our paper</a>"],
  ["bold", "us", "them", "call us</strong>", "call them</strong>"],
  ["italic", "day", "night", "any day</em>", "any night</em>"],
] as const)
  for (const way of ["typed over", "deleted, then typed"])
    test(`the last word of ${what}, ${way}: the new word stays in it`, async ({
      page,
    }) => {
      await doubleClick(page, word);
      await expect(typing(page)).toHaveCount(1);
      if (way !== "typed over") await press(page, "Delete");
      await page.keyboard.type(typed);
      await press(page, "Enter");
      await onlyChanged(page, PAGE, from, to);
    });

for (const [what, word, from, to] of [
  ["a link types after it", "journal", "our journal</a>", "our journal</a>s"],
  ["bold types in it", "us", "call us</strong>", "call uss</strong>"],
] as const)
  test(`the caret at the end of ${what}`, async ({ page }) => {
    await doubleClick(page, word);
    await expect(typing(page)).toHaveCount(1);
    await press(page, "ArrowRight");
    await page.keyboard.type("s");
    await press(page, "Enter");
    await onlyChanged(page, PAGE, from, to);
  });

/* ---- Three clicks: the whole text ---- */

for (const pace of [20, 200])
  for (const [what, word, from] of [
    ["words before a component", "Welcome", WELCOME],
    ["words after a component", "friend", WELCOME],
    [
      "a component first",
      "opens",
      "<crest-mark></crest-mark> opens the sentence.",
    ],
    [
      "a component last",
      "closes",
      "The sentence closes with <crest-mark></crest-mark>",
    ],
    [
      "a component of plain text",
      "Harbor",
      "Copyright <this-year></this-year> Harbor shop.",
    ],
    [
      "a button with an icon",
      "ahead",
      '<svg width="10" height="10"></svg> Ring ahead',
    ],
  ] as const)
    test(`three clicks ${pace} ms apart take the whole text: ${what}`, async ({
      page,
    }) => {
      await threeClicks(page, word, pace);
      await expect(typing(page)).toHaveCount(1);
      await page.keyboard.type("New words");
      await press(page, "Enter");
      await onlyChanged(page, PAGE, from, "New words");
    });

test("three clicks beside a card's author take the words on that side, not the author", async ({
  page,
}) => {
  await threeClicks(page, "By", 90);
  await expect(typing(page)).toHaveCount(1);
  expect(await highlighted(page)).toBe("By");
  await page.keyboard.type("Of");
  await press(page, "Enter");
  await onlyChanged(page, CARD, "<p>By ", "<p>Of ");
});

/* ---- What a component draws ---- */

for (const [what, word, typed, from, to] of [
  [
    "plain text",
    "tonight",
    "today",
    "</site-name> tonight",
    "</site-name> today",
  ],
  ["plain text, before it", "Meet", "Join", "Meet at", "Join at"],
  ["a build script's text", "Harbor", "Quay", "Harbor shop", "Quay shop"],
  ["text beside an element", "Written", "Told", "Written <by", "Told <by"],
  ["text beside an element, after it", "hand", "post", "by hand", "by post"],
  ["elements side by side", "highly", "well", "Rated highly", "Rated well"],
  ["nothing", "partner", "friend", ">partner", ">friend"],
  ["plain text, in a pre", "zero", "two", "  zero", "  two"],
] as const)
  test(`a sentence with a component that draws ${what} is typed in and saved`, async ({
    page,
  }) => {
    await doubleClick(page, word);
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe(word);
    await page.keyboard.type(typed);
    await press(page, "Enter");
    await onlyChanged(page, PAGE, from, to);
  });

for (const [what, word] of [
  ["a component's plain text", "Lantern"],
  ["a sentence where two components cannot be told apart", "unsure"],
] as const)
  test(`${what} is not typed there, and the line says who can change it`, async ({
    page,
  }) => {
    for (const open of [doubleClick, drag]) {
      await open(page, word);
      await expect(status(page)).toHaveText(NOT_TYPED);
      await expect(typing(page)).toHaveCount(0);
      expect(await highlighted(page)).toBe("");
      await press(page, "Delete", "x");
      await expect(status(page)).toHaveText(NOT_TYPED);
      await click(page, "quiet");
      await expect(status(page)).toHaveText("");
    }
    await nothingChanged(page, 0);
  });

for (const before of [1, 4, 7.5])
  test(`a drag that begins ${before} px left of words that are not typed there says so`, async ({
    page,
  }) => {
    const { x, y, width, height } = await boxOf(page, "Between");
    await page.mouse.move(x - before, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width, y + height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(status(page)).toHaveText(NOT_TYPED);
    await expect(typing(page)).toHaveCount(0);
  });

test("four words of one sentence changed at once one after another are all saved", async ({
  page,
}) => {
  for (const [word, typed] of [
    ["noon", "nine"],
    ["call", "ring"],
    ["Read", "See"],
    ["journal", "paper"],
  ] as const) {
    // Made again when the page was gone between the two clicks: the line says so.
    await expect(async () => {
      await doubleClick(page, word);
      await expect(typing(page)).toHaveCount(1, { timeout: 500 });
      expect(await highlighted(page)).toBe(word);
    }).toPass();
    await page.keyboard.type(typed, { delay: 40 });
    await press(page, "Enter");
    await page.waitForTimeout(50);
  }
  await onlyChanged(
    page,
    PAGE,
    'Read <a href="/journal">our journal</a>, or <strong>call us</strong> <em>any day</em> before noon.',
    'See <a href="/journal">our paper</a>, or <strong>ring us</strong> <em>any day</em> before nine.',
  );
});

/* ---- Keys ---- */

for (const [what, open, keys, from, to] of [
  [
    "Backspace right after a component highlights it, and the next takes it out",
    "friend",
    ["ArrowLeft", "Backspace", "Backspace", "Backspace", "Backspace"],
    "<brand-name></brand-name>, friend",
    "friend",
  ],
  [
    "Backspace takes one letter each, an accent and an emoji too",
    "shelves",
    ["ArrowLeft", "Backspace", "Backspace", "Backspace", "Backspace"],
    "caf\u00e9 \u{1F4DA} shelves",
    "cafshelves",
  ],
  [
    "a word deleted by its key",
    "quiet",
    ["ArrowRight", "Word+Backspace"],
    "A quiet shop",
    "A shop",
  ],
  [
    "a line deleted by its key",
    "shop",
    ["ArrowLeft", "Meta+Backspace"],
    "A quiet shop",
    "shop",
  ],
  [
    "all of a sentence chosen by its key and deleted",
    "friend",
    ["ControlOrMeta+a", "Delete"],
    WELCOME,
    "",
  ],
  [
    "Shift with the arrows over a component",
    "friend",
    ["ArrowLeft", ...Array(4).fill("Shift+ArrowLeft"), "Delete"],
    "to <brand-name></brand-name>, friend",
    "to friend",
  ],
  [
    "cut, and pasted two letters on",
    "quiet",
    ["ControlOrMeta+x", "ArrowRight", "ArrowRight", "ControlOrMeta+v"],
    "A quiet shop by the river",
    "A squiethop by the river",
  ],
  [
    "a line break, then a letter",
    "river",
    ["ArrowRight", "Shift+Enter", "b"],
    "the river",
    "the river<br />b",
  ],
  [
    "Undo and Redo while typing",
    "journal",
    ["Delete", "ControlOrMeta+z", "ControlOrMeta+Shift+z", "x"],
    "our journal</a>",
    "our x</a>",
  ],
] as [string, string, string[], string, string][])
  test(what, async ({ page, context }) => {
    test.skip(
      keys.includes("Meta+Backspace") && process.platform !== "darwin",
      "a Mac's key",
    );
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await doubleClick(page, open);
    await expect(typing(page)).toHaveCount(1);
    await press(page, ...keys, "Enter");
    await onlyChanged(page, PAGE, from, to);
  });

test("a key beside a card's author takes nothing of it", async ({ page }) => {
  await doubleClick(page, "By");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "ArrowRight", "ArrowRight", "Delete", "Delete", "Enter");
  await nothingChanged(page, 0);
});

test("a copied sentence is pasted as plain words, its component too", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await doubleClick(page, "friend");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "ControlOrMeta+a", "ControlOrMeta+c", "ControlOrMeta+v");
  await press(page, "Enter");
  await onlyChanged(
    page,
    PAGE,
    WELCOME,
    "Welcome to Ferry Books , friend of books.",
  );
});

test("Undo while typing takes back all the letters typed in one go, and the words are the file's again", async ({
  page,
}) => {
  await doubleClick(page, "quiet");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("calm");
  await press(page, "ControlOrMeta+z");
  await expect(typing(page)).toHaveText("A quiet shop by the river");
  await press(page, "Enter");
  await nothingChanged(page, 0);
});

test("Undo while typing highlights again what was, a new change ends Redo, and a pause ends a step", async ({
  page,
}) => {
  await doubleClick(page, "quiet");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("calm");
  await press(page, "ControlOrMeta+z");
  expect(await highlighted(page)).toBe("quiet");
  await page.keyboard.type("big");
  await press(page, "ControlOrMeta+Shift+z");
  await expect(typing(page)).toHaveText("A big shop by the river");
  await page.waitForTimeout(1100);
  await page.keyboard.type("ger");
  await press(page, "ControlOrMeta+z");
  await expect(typing(page)).toHaveText("A big shop by the river");
  await press(page, "Enter");
  await onlyChanged(page, PAGE, "quiet", "big");
});

test("a highlight made backwards and cut grows and shrinks at the end it was made to", async ({
  page,
}) => {
  await drag(page, ["qvist", "this shop"], { back: true });
  await expect(typing(page)).toHaveCount(1);
  expect(await highlighted(page)).toBe("of this shop");
  await press(page, "Shift+ArrowRight");
  expect(await highlighted(page)).toBe("f this shop");
});

test("one made backwards while the text was open keeps its direction too", async ({
  page,
}) => {
  // (Not the word that the drag begins on: a press on highlighted words picks
  // them up.)
  await doubleClick(page, "this");
  await expect(typing(page)).toHaveCount(1);
  await drag(page, ["qvist", "this shop"], { back: true });
  // With the space beside the name, which is highlighted here too.
  await expect.poll(() => highlightedExactly(page)).toBe(" of this shop");
  await page.waitForTimeout(200);
  await press(page, "Shift+ArrowRight");
  expect(await highlightedExactly(page)).toBe("of this shop");
});

test("a spelling correction takes the place of its word", async ({ page }) => {
  await doubleClick(page, "quiet");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "ArrowRight");
  // What the browser says when a correction is chosen in its own menu.
  await typing(page).evaluate((element) => {
    const text = [...element.childNodes].find((node) =>
      node.textContent!.includes("quiet"),
    )!;
    const startOffset = text.textContent!.indexOf("quiet");
    const word = new StaticRange({
      startContainer: text,
      startOffset,
      endContainer: text,
      endOffset: startOffset + "quiet".length,
    });
    element.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "insertReplacementText",
        data: "quite",
        targetRanges: [word],
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await press(page, "Enter");
  await onlyChanged(page, PAGE, "quiet", "quite");
});

test("a press on a component in the text being typed in keeps the words and leaves it", async ({
  page,
}) => {
  await doubleClick(page, "friend");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("lover");
  await click(page, "Ferry");
  await expect(typing(page)).toHaveCount(0);
  await onlyChanged(page, PAGE, "friend of", "lover of");
});

test("a chosen icon stays chosen when the words beside it were typed in", async ({
  page,
}) => {
  const icon = (await view(page).locator("p svg").first().boundingBox())!;
  await page.mouse.click(icon.x + 2, icon.y + 2);
  await expect(heading(page)).toBeVisible();
  const chosen = await heading(page).textContent();
  const end = await boxOf(page, "chime");
  await page.mouse.move(icon.x + 2, icon.y + icon.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width, end.y + end.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await expect(typing(page)).toHaveCount(1);
  await press(page, "Enter");
  await expect(typing(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(heading(page)).toHaveText(chosen!);
});

test("Enter that is an input method's own does not end typing", async ({
  page,
}) => {
  await doubleClick(page, "quiet");
  await expect(typing(page)).toHaveCount(1);
  // Safari says so by this code alone.
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 229,
  });
  await expect(typing(page)).toHaveCount(1);
});

test("a sentence left with only an icon takes new words", async ({ page }) => {
  await doubleClick(page, "chime");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "Delete");
  await page.keyboard.type("bell");
  await press(page, "Enter");
  await onlyChanged(page, PAGE, "</svg>chime", "</svg>bell");
});

test("a line typed stays on the page while it is saved, and in the next change", async ({
  page,
}) => {
  const heading = view(page).locator("h1");
  const { height } = (await heading.boundingBox())!;
  await doubleClick(page, "shop");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "ArrowRight", "Shift+Enter");
  await press(page, "Enter");
  expect((await heading.boundingBox())!.height).toBeGreaterThan(height * 1.5);
  await doubleClick(page, "quiet");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("calm");
  await press(page, "Enter");
  await onlyChanged(
    page,
    PAGE,
    "A quiet shop by the river",
    "A calm shop<br />by the river",
  );
});

test("a line break at the end of a text gives the caret a line at once", async ({
  page,
}) => {
  const heading = view(page).locator("h1");
  const { height } = (await heading.boundingBox())!;
  await doubleClick(page, "river");
  await expect(typing(page)).toHaveCount(1);
  await press(page, "ArrowRight", "Shift+Enter");
  expect((await heading.boundingBox())!.height).toBeGreaterThan(height * 1.5);
  await page.keyboard.type("b");
  await press(page, "Enter");
  await onlyChanged(page, PAGE, "the river", "the river<br />b");
});

/* ---- Input methods, by the browser's own commands for them ---- */

/** Letters an input method shows one after another, then what it writes. */
async function compose(page: Page, steps: string[], text: string) {
  const session = await page.context().newCDPSession(page);
  for (const each of steps)
    await session.send("Input.imeSetComposition", {
      text: each,
      selectionStart: each.length,
      selectionEnd: each.length,
    });
  await session.send("Input.insertText", { text });
}
for (const [what, word, keys, steps, text, from, to] of [
  [
    "an accent",
    "quiet",
    ["ArrowRight"],
    ["\u00b4"],
    "\u00e9",
    "quiet",
    "quiet\u00e9",
  ],
  [
    "over a word",
    "quiet",
    [],
    ["\u306b", "\u306b\u307b"],
    "\u65e5\u672c",
    "quiet",
    "\u65e5\u672c",
  ],
  [
    "over a link's last word",
    "journal",
    [],
    ["\u306b"],
    "\u65e5",
    "journal</a>",
    "\u65e5</a>",
  ],
  [
    "over a sentence with a component",
    "friend",
    ["ControlOrMeta+a"],
    ["\u306b"],
    "\u65e5",
    WELCOME,
    "\u65e5",
  ],
] as [string, string, string[], string[], string, string, string][])
  test(`what an input method writes ${what} is typed there, and Undo takes it back`, async ({
    page,
  }) => {
    await doubleClick(page, word);
    await expect(typing(page)).toHaveCount(1);
    await press(page, ...keys);
    const before = await typing(page).textContent();
    await compose(page, steps, text);
    const after = await typing(page).textContent();
    expect(after).toContain(text);
    await press(page, "ControlOrMeta+z");
    await expect(typing(page)).toHaveText(before!);
    await press(page, "ControlOrMeta+Shift+z", "Enter");
    await onlyChanged(page, PAGE, from, to);
  });

/* ---- What can be dragged to another place ---- */

test("two links side by side with no words round them are put in another order by dragging", async ({
  page,
}) => {
  const from = middle(await boxOf(page, "First button"));
  await click(page, "First button");
  await expect(page.getByTestId("studio-inspector-text")).toBeVisible();
  await page.waitForTimeout(600);
  const to = await boxOf(page, "Second button");
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 4, to.y + to.height / 2, {
    steps: 10,
  });
  await page.mouse.up();
  await expect
    .poll(() => files()[PAGE])
    .toContain('<a href="/b">Second button</a> <a href="/a">First button</a>');
  await expect(typing(page)).toHaveCount(0);
});
