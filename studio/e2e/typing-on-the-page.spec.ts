import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PORT } from "../playwright.config.ts";
import {
  ARTICLE,
  bookshop,
  boxOf,
  click,
  doubleClick,
  dragOver,
  dragTo,
  highlighted,
  HOOKS,
  listTakes,
  middle,
  ready,
  SHOP,
  status,
  view,
} from "./bookshop.ts";
import { choose } from "./menu.ts";
import { textHash } from "../src/source.ts";

// Words highlighted on a page are words to type over: exactly those go, are
// saved, and Undo brings them back. Real mouse and keys, with a save hook of
// 0, 0.3 and 1.5 s, and the list of what can be typed over 0 and 1.5 s late.

const WORDS = "words.html";
const CARD = "src/components/shelf-card/shelf-card.html";
const PIECES = "pieces.html";
const BLOCKS = "blocks.html";
const LAYOUT = `src/pages/${ARTICLE}`;
const VISIT = "src/components/visit-details/visit-details.html";
const pageWith = (main: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Words</title>
    <link rel="stylesheet" href="/css/styles.css" />
  </head>
  <body>
    <main>
${main}
    </main>
  </body>
</html>
`;
const {
  site,
  files,
  original,
  saveTakes,
  nothingChanged,
  drawnNow,
  show,
  showArticle,
} = bookshop(PORT + 80, {
  [`src/pages/${WORDS}`]: pageWith(`      <h1>Shelves for slow readers</h1>
      <p>Borrow &copy; anything twice.</p>
      <p>Find <a href="/events">events</a> and <b>signed</b> copies here.</p>
      <h2><a href="/shop">Browse every shelf</a></h2>
      <p>
        Open late on Fridays, with tea for everyone who stays to read and a chair
        by the window for each of them,
        until the last lamp goes out over the harbor and the boat has left.
      </p>
      <shelf-card data-bascik-prop-title="Tidal Letters" data-bascik-prop-author="Mara Lindqvist">Notes from <b>one island</b> a day.</shelf-card>
      <shelf-card data-bascik-prop-title="Paper Boats" data-bascik-prop-author="Theo Abara">Short trips by river.</shelf-card>
      <visit-details />`),
  "src/pages/find.html": pageWith("      <visit-details />"),
  "src/pages/hours.html": pageWith("      <visit-details />"),
  [`src/pages/${PIECES}`]: pageWith(`      <h1>Books for quiet mornings</h1>
      <p>Read <a href="/journal">our journal</a>, or <strong>call</strong> <em>any day</em> before noon.</p>
      <p>Welcome to <brand-name></brand-name>, friend of <a href="/shop">all <brand-name></brand-name> books</a>.</p>
      <p><crest-mark></crest-mark></p>
      <button type="button">Phone ahead</button>
      <details open><summary>Opening times</summary></details>
      <img alt="A shelf" width="60" height="60" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E" />`),
  [`src/pages/${BLOCKS}`]:
    pageWith(`      <tab-card><div data-bascik-slot="label">Zero fuss</div><p>Plain pages.</p></tab-card>
      <outer-note data-bascik-prop-title="Passed along" />
      <fixed-note />
      <shelf-card data-bascik-prop-title="Night Ferry" data-bascik-prop-author="Ana Ruiz">Slow trips.</shelf-card>`),
  "src/components/brand-name/brand-name.html": `<strong>Ferry <i>Books</i></strong>
`,
  "src/components/crest-mark/crest-mark.html": `<strong><i>Crest</i></strong>
`,
  "src/components/tab-card/tab-card.html": `<section>
  <header><div data-bascik-slot="label"></div></header>
  <div><div data-bascik-slot></div></div>
</section>
`,
  "src/components/outer-note/outer-note.html": `<aside>
  <shelf-card data-bascik-prop-title data-bascik-prop-author="Nobody"></shelf-card>
</aside>
`,
  "src/components/fixed-note/fixed-note.html": `<shelf-card data-bascik-prop-title="Same everywhere" data-bascik-prop-author="No one"></shelf-card>
`,
  [LAYOUT]: readFileSync(
    join(import.meta.dirname, "navigator-fixture", LAYOUT),
    "utf8",
  ).replace("</article>", "</article>\n      <p>Ask at the till.</p>"),
  [CARD]: `<article data-testid="shelf-card">
  <h3 data-bascik-prop-title>Untitled</h3>
  <p>By <b data-bascik-prop-author>someone</b></p>
  <p><span data-bascik-slot></span></p>
</article>
`,
  [VISIT]: `<section data-testid="visit-details">
  <h2>Beside the old ferry</h2>
  <button type="button">Call ahead</button>
</section>
`,
});

const LISTS = [0, 1500];
const typing = (page: Page) =>
  view(page).locator('[contenteditable="plaintext-only"]');
const PAGE = `src/pages/${WORDS}`;
const undo = (page: Page) => page.keyboard.press("ControlOrMeta+z");

/** Only this is new in the site's files, now and after any save on its way. */
async function onlyChanged(
  page: Page,
  hook: number,
  file: string,
  from: string,
  to: string,
) {
  const before = original();
  expect(before[file], `in ${file}`).toContain(from);
  const after = { ...before, [file]: before[file]!.replace(from, () => to) };
  await expect.poll(files, { timeout: 2 * hook + 5000 }).toEqual(after);
  await page.waitForTimeout(hook + 300);
  expect(files()).toEqual(after);
}

for (const hook of HOOKS)
  for (const list of LISTS)
    test.describe(`with a save hook of ${hook} ms and the list ${list} ms late`, () => {
      test.beforeEach(async ({ page }) => {
        saveTakes(hook);
        if (list > 0) await listTakes(page, list);
      });

      for (const [kind, word, file, from, to] of [
        ["a heading", "slow", PAGE, "for slow readers", "for readers"],
        [
          "a paragraph",
          "anything",
          PAGE,
          "&copy; anything twice",
          "&copy; twice",
        ],
        [
          "a text with a link and bold",
          "copies",
          PAGE,
          " copies here",
          " here",
        ],
        ["a link", "every", PAGE, "Browse every shelf", "Browse shelf"],
        ["a card's title", "Tidal", PAGE, "Tidal Letters", "Letters"],
        ["a card's author", "Mara", PAGE, "Mara Lindqvist", "Lindqvist"],
        ["a card's description", "Notes", PAGE, "Notes from", "from"],
        ["a block's own words", "ferry", VISIT, "old ferry", "old"],
        ["a button", "ahead", VISIT, "Call ahead", "Call"],
      ] as const)
        test(`a word of ${kind}, double clicked, then Delete: that word goes, and Undo brings it back`, async ({
          page,
        }) => {
          await show(page, WORDS);
          await doubleClick(page, word);
          if (list > 0) {
            // Not known yet: nothing goes, and the line says so.
            await page.keyboard.press("Delete");
            await expect(status(page)).toHaveText("Opening these words…");
          }
          await expect(typing(page)).toHaveCount(1);
          expect(await highlighted(page)).toBe(word);
          expect(files()).toEqual(original());
          await page.keyboard.press("Delete");
          await page.keyboard.press("Enter");
          await onlyChanged(page, hook, file, from, to);
          await undo(page);
          await expect
            .poll(files, { timeout: hook + 5000 })
            .toEqual(original());
        });

      for (const [chosen, first] of [
        ["never clicked", null],
        ["in a chosen block", "Shelves"],
        ["while another block is chosen", "Paper"],
      ] as const)
        test(`words dragged over ${chosen}, then Delete: only those words go`, async ({
          page,
        }) => {
          await show(page, WORDS);
          if (first) await click(page, first);
          await dragOver(page, "for slow");
          await expect(typing(page)).toHaveCount(1);
          expect(await highlighted(page)).toBe("for slow");
          await page.keyboard.press("Delete");
          await page.keyboard.press("Escape");
          await onlyChanged(page, hook, PAGE, "Shelves for slow", "Shelves");
        });

      test("a drag from a heading into the next text highlights and deletes words of the heading only", async ({
        page,
      }) => {
        await show(page, WORDS);
        await dragOver(page, "readers", "anything");
        await expect(typing(page)).toHaveCount(1);
        await page.keyboard.press("Delete");
        await page.keyboard.press("Enter");
        await onlyChanged(page, hook, PAGE, "slow readers", "slow");
      });
    });

for (const hook of HOOKS)
  test.describe(`with a save hook of ${hook} ms`, () => {
    test.beforeEach(() => saveTakes(hook));

    for (const pause of [100, 300])
      test(`three texts changed one after another, ${pause} ms apart, are all saved, with no warning`, async ({
        page,
      }) => {
        await show(page, WORDS);
        const said: string[] = [];
        for (const [word, typed] of [
          ["slow", "patient"],
          ["twice", "often"],
          ["copies", "books"],
        ] as const) {
          await doubleClick(page, word);
          await expect(typing(page)).toHaveCount(1);
          await page.keyboard.type(typed);
          await page.keyboard.press("Enter");
          await page.waitForTimeout(pause);
          said.push((await status(page).textContent())!);
        }
        for (const words of ["patient readers", "anything often", "books here"])
          await expect
            .poll(() => files()[PAGE], { timeout: 4 * hook + 5000 })
            .toContain(words);
        await page.waitForTimeout(hook + 300);
        said.push((await status(page).textContent())!);
        expect(said.join("")).toBe("");
      });

    test("one word changed: nothing is said about a change since, for 5 s", async ({
      page,
    }) => {
      await show(page, WORDS);
      await doubleClick(page, "slow");
      await page.keyboard.type("patient");
      await page.keyboard.press("Enter");
      for (let step = 0; step < 50; step++) {
        await page.waitForTimeout(100);
        expect(await status(page).textContent()).toBe("");
      }
      expect(files()[PAGE]).toContain("Shelves for patient readers");
    });

    for (const [what, words, from, to] of [
      ["a one-word link", "events", ">events</a>", ">talks</a>"],
      ["a one-word bold", "signed", "<b>signed</b>", "<b>talks</b>"],
      [
        "a link of a heading",
        "Browse every shelf",
        ">Browse every shelf</a>",
        ">talks</a>",
      ],
    ] as const)
      for (const way of ["type over", "Delete, then type"])
        test(`all of ${what} highlighted, ${way}: the new words are in its tag`, async ({
          page,
        }) => {
          await show(page, WORDS);
          if (words.includes(" ") || way === "type over")
            await dragOver(page, words);
          else await doubleClick(page, words);
          await expect(typing(page)).toHaveCount(1);
          expect(await highlighted(page)).toBe(words);
          if (way !== "type over") await page.keyboard.press("Delete");
          await page.keyboard.type("talks");
          await page.keyboard.press("Enter");
          await onlyChanged(page, hook, PAGE, from, to);
        });

    test("a link left empty in a sentence goes with its tag", async ({
      page,
    }) => {
      await show(page, WORDS);
      await doubleClick(page, "events");
      await expect(typing(page)).toHaveCount(1);
      await page.keyboard.press("Delete");
      await page.keyboard.press("Enter");
      await onlyChanged(
        page,
        hook,
        PAGE,
        'Find <a href="/events">events</a> and',
        "Find and",
      );
      // The sentence is what is chosen now, not the link that is gone.
      await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
        "<p>",
      );
      await expect(status(page)).toHaveText("");
    });

    test("words from the middle of a link into bold, deleted, leave both tags round what is left", async ({
      page,
    }) => {
      await show(page, WORDS);
      const from = await boxOf(page, "nts");
      await page.mouse.move(from.x, from.y + from.height / 2);
      await page.mouse.down();
      await dragTo(page, "sig");
      await expect(typing(page)).toHaveCount(1);
      await page.keyboard.press("Delete");
      await page.keyboard.press("Enter");
      await onlyChanged(
        page,
        hook,
        PAGE,
        ">events</a> and <b>signed</b>",
        ">eve</a><b>ned</b>",
      );
    });

    for (const [how, open, typed, from, to] of [
      [
        "a link and the words after it, dragged over",
        (page: Page) => dragOver(page, "our journal", "any day"),
        "us",
        '<a href="/journal">our journal</a>, or <strong>call</strong> <em>any day</em>',
        "us",
      ],
      [
        "bold and the italic after it, dragged over",
        (page: Page) => dragOver(page, "call", "any day"),
        "come",
        "<strong>call</strong> <em>any day</em>",
        "come",
      ],
      [
        "a sentence, by three clicks on its link",
        async (page: Page) =>
          page.mouse.click(...middle(await boxOf(page, "journal")), {
            clickCount: 3,
          }),
        "Come in.",
        'Read <a href="/journal">our journal</a>, or <strong>call</strong> <em>any day</em> before noon.',
        "Come in.",
      ],
    ] as const)
      test(`${how}, typed over: saved, and nothing is said of a change since`, async ({
        page,
      }) => {
        await show(page, PIECES);
        await open(page);
        await expect(typing(page)).toHaveCount(1);
        await page.keyboard.type(typed);
        await page.keyboard.press("Enter");
        await onlyChanged(page, hook, `src/pages/${PIECES}`, from, to);
        // The sentence is what is chosen: the link went with its words.
        await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
          "<p>",
        );
        for (let step = 0; step < 20; step++) {
          await page.waitForTimeout(100);
          expect(await status(page).textContent()).toBe("");
        }
      });

    test("a right click on highlighted words leaves them highlighted, and no key after it removes the block", async ({
      page,
    }) => {
      await show(page, PIECES);
      await doubleClick(page, "quiet");
      await expect(typing(page)).toHaveCount(1);
      const at = middle(await boxOf(page, "quiet"));
      await page.mouse.click(...at, { button: "right" });
      // The browser's own menu, which cuts and copies words.
      await expect(page.getByTestId("studio-context-menu")).toBeHidden();
      expect(await highlighted(page)).toBe("quiet");
      for (const key of ["Escape", "Delete", "Backspace"])
        await page.keyboard.press(key);
      await nothingChanged(page, hook);
      await doubleClick(page, "quiet");
      await expect(typing(page)).toHaveCount(1);
      await page.mouse.click(...at, { button: "right" });
      await page.keyboard.press("Delete");
      await page.keyboard.press("Enter");
      await onlyChanged(
        page,
        hook,
        `src/pages/${PIECES}`,
        "quiet mornings",
        "mornings",
      );
    });

    for (const [how, open] of [
      [
        "dragged over",
        (page: Page) => dragOver(page, "Paper Boats", "Paper Boats"),
      ],
      [
        "opened by two clicks",
        async (page: Page) => {
          await click(page, "Paper Boats");
          await page.waitForTimeout(600);
          await click(page, "Paper Boats");
          await expect(typing(page)).toHaveCount(1);
          await page.keyboard.press("ControlOrMeta+a");
        },
      ],
    ] as const)
      test(`a second card's title ${how} and emptied: Enter types in that title again`, async ({
        page,
      }) => {
        await show(page, WORDS);
        await open(page);
        await expect(typing(page)).toHaveCount(1);
        await page.keyboard.press("Delete");
        await page.keyboard.press("Enter");
        await onlyChanged(page, hook, PAGE, '"Paper Boats"', '""');
        await drawnNow(page);
        await page.keyboard.press("Enter");
        await expect(typing(page)).toHaveCount(1);
        await page.keyboard.type("New");
        await page.keyboard.press("Enter");
        await onlyChanged(page, hook, PAGE, '"Paper Boats"', '"New"');
      });

    test("an emptied paragraph keeps its place, says it has no words, and takes new ones", async ({
      page,
    }) => {
      await show(page, WORDS);
      const place = middle(await boxOf(page, "anything"));
      await page.mouse.click(...place, { clickCount: 3 });
      await expect(typing(page)).toHaveCount(1);
      expect(await highlighted(page)).toBe("Borrow © anything twice.");
      await page.keyboard.press("Delete");
      await page.keyboard.press("Enter");
      const empty = view(page).locator("main > p").first();
      const said = () =>
        empty.evaluate((p) => getComputedStyle(p, "::before").content);
      await expect.poll(said).toBe('"No words here"');
      await onlyChanged(
        page,
        hook,
        PAGE,
        "<p>Borrow &copy; anything twice.</p>",
        "<p></p>",
      );
      await ready(page);
      await expect.poll(said).toBe('"No words here"');
      // Look away, come back, and type.
      await click(page, "Paper");
      const box = (await empty.boundingBox())!;
      const at = [box.x + 10, box.y + box.height / 2] as const;
      await page.mouse.click(...at);
      await page.waitForTimeout(600);
      await page.mouse.click(...at);
      await expect(typing(page)).toHaveCount(1);
      await page.keyboard.type("Borrow two.");
      await page.keyboard.press("Enter");
      await onlyChanged(
        page,
        hook,
        PAGE,
        "<p>Borrow &copy; anything twice.</p>",
        "<p>Borrow two.</p>",
      );
    });

    test("a card's title, then its author 0.1 s later, are each saved in their own place", async ({
      page,
    }) => {
      await show(page, WORDS);
      await click(page, "Tidal");
      await page.waitForTimeout(600);
      await click(page, "Tidal");
      await expect(typing(page)).toHaveCount(1);
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("Low Water");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
      await doubleClick(page, "Lindqvist");
      await expect(typing(page)).toHaveCount(1);
      await page.keyboard.type("Berg");
      await page.keyboard.press("Enter");
      await onlyChanged(
        page,
        hook,
        PAGE,
        'data-bascik-prop-title="Tidal Letters" data-bascik-prop-author="Mara Lindqvist"',
        'data-bascik-prop-title="Low Water" data-bascik-prop-author="Mara Berg"',
      );
    });

    for (const end of ["Enter", "Escape", "undo"])
      test(`after ${end}, Delete and Backspace remove nothing`, async ({
        page,
      }) => {
        await show(page, WORDS);
        await doubleClick(page, "slow");
        await expect(typing(page)).toHaveCount(1);
        await page.keyboard.type("calm");
        await page.keyboard.press(end === "undo" ? "Enter" : end);
        await onlyChanged(page, hook, PAGE, "slow", "calm");
        if (end === "undo") {
          await undo(page);
          await expect
            .poll(files, { timeout: hook + 5000 })
            .toEqual(original());
        }
        const now = files();
        await ready(page);
        await page.keyboard.press("Delete");
        await page.keyboard.press("Backspace");
        await page.waitForTimeout(hook + 500);
        expect(files()).toEqual(now);
      });

    test("someone else changes the page while words are typed: their change stays, and the words stay on the line", async ({
      page,
    }) => {
      await show(page, WORDS);
      await doubleClick(page, "slow");
      await expect(typing(page)).toHaveCount(1);
      await page.keyboard.type("unhurried");
      const file = join(site(), PAGE);
      const theirs = original()[PAGE]!.replace("Browse every", "See every");
      writeFileSync(file, theirs);
      await page.waitForTimeout(1000);
      await expect(typing(page)).toHaveCount(1);
      await page.keyboard.press("Enter");
      await expect(status(page)).toContainText(
        "Shelves for unhurried readers",
        {
          timeout: hook + 5000,
        },
      );
      // Through a read that fails too.
      await page.route("**/api/canvas", (route) => route.abort());
      await page.waitForTimeout(5000);
      await expect(status(page)).toContainText("Shelves for unhurried readers");
      expect(files()[PAGE]).toBe(theirs);
    });
  });

/* ---- Pieces of a sentence, and what is kept among them ---- */

for (const [piece, first, over] of [
  ["link", "our journal", "our journal, or call any day"],
  ["bold", "call", "call any day"],
] as const)
  test(`a drag from a chosen ${piece} over the words after it highlights them, and moves nothing`, async ({
    page,
  }) => {
    await show(page, PIECES);
    await click(page, first);
    await expect(page.getByTestId("studio-inspector-heading")).toBeVisible();
    await page.waitForTimeout(600);
    await dragOver(page, first, "any day");
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe(over);
    await nothingChanged(page, 0);
  });

test("words beside a component are saved; the component is kept whole, with its own words typed in its own file", async ({
  page,
}) => {
  await show(page, PIECES);
  await doubleClick(page, "friend");
  await expect(typing(page)).toHaveCount(1);
  const editable = view(page).locator("strong", { hasText: "Ferry" });
  for (const at of [0, 1])
    expect(
      await editable
        .nth(at)
        .evaluate((each) => (each as HTMLElement).isContentEditable),
    ).toBe(false);
  await page.keyboard.type("chum");
  await page.keyboard.press("Enter");
  await onlyChanged(page, 0, `src/pages/${PIECES}`, "friend of", "chum of");
  await expect(status(page)).toHaveText("");
  await undo(page);
  await expect.poll(files).toEqual(original());
  await drawnNow(page);
  await doubleClick(page, "Ferry");
  await expect(typing(page)).toHaveCount(1);
  await expect(status(page)).toHaveText(
    "These words are part of the Brand name block. Changing them changes all 2 places that use it on this page.",
  );
  await page.keyboard.type("Harbor");
  await page.keyboard.press("Enter");
  await onlyChanged(
    page,
    0,
    "src/components/brand-name/brand-name.html",
    "Ferry",
    "Harbor",
  );
});

test("words added to a text that holds only a component go beside it, never into it", async ({
  page,
}) => {
  await show(page, PIECES);
  const box = await boxOf(page, "Crest");
  // The paragraph itself, past the component's words.
  await page.mouse.click(box.x + box.width + 40, box.y + box.height / 2);
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<p>");
  await page.keyboard.press("Enter");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  await onlyChanged(
    page,
    0,
    `src/pages/${PIECES}`,
    "</crest-mark>",
    "</crest-mark>!",
  );
});

for (const [what, word, from, to] of [
  ["a button", "ahead", "Phone ahead", "Phone us right now"],
  ["a summary", "times", "Opening times", "Opening us right now"],
] as const)
  test(`spaces typed in ${what} are written, and do not press it`, async ({
    page,
  }) => {
    await show(page, PIECES);
    await doubleClick(page, word);
    await expect(typing(page)).toHaveCount(1);
    await page.keyboard.type("us right now");
    expect(await view(page).locator("details[open]").count()).toBe(1);
    await page.keyboard.press("Enter");
    await onlyChanged(page, 0, `src/pages/${PIECES}`, from, to);
  });

test("the words that fill a named slot are typed where they are drawn, emptied and typed again", async ({
  page,
}) => {
  await show(page, BLOCKS);
  await dragOver(page, "Zero fuss");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  const file = `src/pages/${BLOCKS}`;
  await onlyChanged(page, 0, file, ">Zero fuss<", "><");
  await drawnNow(page);
  await expect
    .poll(() =>
      view(page)
        .locator("header")
        .evaluate((each) => getComputedStyle(each, "::before").content),
    )
    .toBe('"No words here"');
  await page.keyboard.press("Enter");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("No fuss");
  await page.keyboard.press("Enter");
  await onlyChanged(page, 0, file, "Zero fuss", "No fuss");
});

for (const [what, word] of [
  ["what a block writes into a card inside it", "Passed"],
  ["that card's title, not given there", "Untitled"],
  ["a title written in another block", "everywhere"],
] as const)
  test(`${what} is not typed there, and the line says who can change it`, async ({
    page,
  }) => {
    await show(page, BLOCKS);
    await doubleClick(page, word);
    await expect(status(page)).toHaveText(
      "These words can't be typed here. Ask your assistant to change them.",
    );
    await expect(typing(page)).toHaveCount(0);
    await page.keyboard.press("Delete");
    await nothingChanged(page, 0);
  });

/* ---- The page and its files, a moment apart ---- */

/** The studio's answer about a page's words waits until this is called. */
async function holdList(page: Page) {
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  await page.route("**/api/words?*", async (route) => {
    await held;
    await route.continue();
  });
  return answer;
}
/** The person's own change of the first heading, not made on its page. */
async function changeHeading(page: Page, text: string) {
  const h1 = view(page).locator("h1");
  const at = (await h1.getAttribute("data-bascik-at"))!;
  const answer = await page.request.post("/api/element", {
    data: {
      at,
      version: textHash(files()[PAGE]!),
      op: "text",
      text,
    },
  });
  expect(answer.ok(), await answer.text()).toBe(true);
}

for (const answered of [false, true])
  test(`someone else changed the page before its words were opened${answered ? ", the first click answered" : ""}: the line says so, and the page is drawn again`, async ({
    page,
  }) => {
    const answer = await holdList(page);
    await show(page, WORDS);
    await doubleClick(page, "slow");
    await expect(status(page)).toHaveText("Opening these words…");
    if (answered)
      await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
        "Shelves for slow readers",
      );
    writeFileSync(
      join(site(), PAGE),
      original()[PAGE]!.replace("slow readers", "slow walkers"),
    );
    // It waits for what was asked on it.
    await page.waitForTimeout(1000);
    await expect(view(page).locator("h1")).toHaveText(
      "Shelves for slow readers",
    );
    answer();
    // Either line is true. Which comes depends on whether the first click was
    // answered before the change.
    await expect(status(page)).toHaveText(
      /^(Someone else changed this page, so it is being drawn again\. Click these words once more\.|src\/pages\/words\.html changed since this was drawn\. Select the element again\.)$/,
    );
    await expect(view(page).locator("h1")).toHaveText(
      "Shelves for slow walkers",
    );
    await drawnNow(page);
    await doubleClick(page, "slow");
    await expect(typing(page)).toHaveCount(1);
  });

test("the person's own change saved before the words were opened: they open, and both are kept", async ({
  page,
}) => {
  const answer = await holdList(page);
  await show(page, WORDS);
  await doubleClick(page, "anything");
  await expect(status(page)).toHaveText("Opening these words…");
  await changeHeading(page, "Shelves for night owls");
  answer();
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("books");
  await page.keyboard.press("Enter");
  await expect.poll(() => files()[PAGE]).toContain("&copy; books twice");
  expect(files()[PAGE]).toContain("Shelves for night owls");
  await expect(status(page)).toHaveText("");
});

test("words typed over ones changed since are not saved over them, and stay on the line", async ({
  page,
}) => {
  await show(page, WORDS);
  await doubleClick(page, "slow");
  await expect(typing(page)).toHaveCount(1);
  await changeHeading(page, "Shelves for night owls");
  await page.keyboard.type("calm");
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText(
    "These words had changed since the page was drawn, so yours were not saved over them. What you typed: Shelves for calm readers",
  );
  expect(files()[PAGE]).toContain("Shelves for night owls");
});

test("a page closed while its words are being read leaves no error", async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await show(page, WORDS);
  const answer = await holdList(page);
  const opened = await page.request.post("/api/open", { data: { page: SHOP } });
  const { frame } = (await opened.json()) as { frame: { id: string } };
  await page.goto("/");
  const frames = page.getByTestId("studio-frame");
  await expect(frames).toHaveCount(2);
  for (const at of [0, 1])
    await expect(frames.nth(at)).not.toHaveAttribute("data-waiting");
  await page.request.post("/api/open", { data: { closeOthers: frame.id } });
  await expect(frames).toHaveCount(1);
  const read = page.waitForResponse("**/api/words?*");
  answer();
  await read;
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});

/* ---- How it opens, and what is said ---- */

for (const pace of [90, 250])
  test(`the two clicks ${pace} ms apart in a heading not chosen yet leave the word highlighted`, async ({
    page,
  }) => {
    await show(page, WORDS);
    await doubleClick(page, "slow", { pace });
    await expect(typing(page)).toHaveCount(1);
    await page.waitForTimeout(500);
    expect(await highlighted(page)).toBe("slow");
    await page.keyboard.type("calm");
    await page.keyboard.press("Enter");
    await onlyChanged(page, 0, PAGE, "slow", "calm");
  });

test("a double click held and dragged on highlights whole words, the first one too, and moves no chosen block", async ({
  page,
}) => {
  await show(page, WORDS);
  await doubleClick(page, "Shelves", { hold: true });
  const end = await boxOf(page, "slo");
  await page.mouse.move(end.x + end.width, end.y + end.height / 2, {
    steps: 10,
  });
  await page.mouse.up();
  await expect(typing(page)).toHaveCount(1);
  expect(await highlighted(page)).toBe("Shelves for slow");
  await page.keyboard.press("Enter");
  await doubleClick(page, "Shelves", { hold: true });
  await dragTo(page, "anything");
  await page.keyboard.press("Enter");
  await nothingChanged(page, 0);
  // Before it is known what can be typed over, too.
  await listTakes(page, 2500);
  await show(page, WORDS);
  await click(page, "slow");
  await expect(page.getByTestId("studio-inspector-text")).toBeVisible();
  await doubleClick(page, "Shelves", { hold: true });
  await dragTo(page, "copies");
  await nothingChanged(page, 0);
});

test("words deleted from the middle, the start and the end leave one space or none", async ({
  page,
}) => {
  await show(page, WORDS);
  for (const [word, left] of [
    ["slow", "<h1>Shelves for readers</h1>"],
    ["Shelves", "<h1>for readers</h1>"],
    ["readers", "<h1>for</h1>"],
  ] as const) {
    await drawnNow(page);
    await doubleClick(page, word);
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe(word);
    await page.keyboard.press("Delete");
    await page.keyboard.press("Enter");
    await expect.poll(() => files()[PAGE]).toContain(left);
    expect(files()[PAGE]).not.toContain("&nbsp;");
  }
});

test("a text changed twice while the first save is slow never shows its old words again", async ({
  page,
}) => {
  saveTakes(1500);
  await show(page, WORDS);
  await doubleClick(page, "slow");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await doubleClick(page, "Shelves");
  await expect(typing(page)).toHaveCount(1);
  await page.waitForTimeout(500);
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  const shown = new Set<string | null>();
  for (let step = 0; step < 80; step++) {
    const words = await view(page)
      .locator("h1")
      .allTextContents()
      // Between two drawings there is no page to ask.
      .catch(() => []);
    for (const each of words) shown.add(each);
    await page.waitForTimeout(50);
  }
  expect([...shown]).toEqual(["for readers"]);
  await onlyChanged(
    page,
    1500,
    PAGE,
    "Shelves for slow readers",
    "for readers",
  );
});

test("a double click on a chosen card's words opens the word, and its own line is what the panel shows", async ({
  page,
}) => {
  await show(page, WORDS);
  const panel = page.getByTestId("studio-inspector-heading");
  await click(page, "Tidal");
  await expect(panel).toHaveText("<shelf-card>");
  await page.waitForTimeout(600);
  await doubleClick(page, "Lindqvist");
  await expect(panel).toHaveText("<b>");
  expect(await highlighted(page)).toBe("Lindqvist");
  await page.keyboard.type("Berg");
  await page.keyboard.press("Enter");
  await onlyChanged(page, 0, PAGE, "Lindqvist", "Berg");
});

test("a paragraph on several lines of its file keeps its height when opened, and the caret is where it was clicked", async ({
  page,
}) => {
  await show(page, WORDS);
  const text = view(page).locator("main > p").nth(2);
  const { height } = (await text.boundingBox())!;
  await click(page, "chair");
  await page.waitForTimeout(600);
  await click(page, "chair");
  await expect(typing(page)).toHaveCount(1);
  expect((await text.boundingBox())!.height).toBeCloseTo(height, 0);
  await page.keyboard.type("+");
  await expect(text).toHaveText(/ (c\+hair|ch\+air|cha\+ir|chai\+r) by the/);
  const typed = /c[hai]*\+[hai]*r/.exec((await text.textContent())!)![0];
  await page.keyboard.press("Enter");
  // The formatter's lines stay.
  await onlyChanged(page, 0, PAGE, "chair\n        by", `${typed}\n        by`);
});

test("a chosen heading dragged out of its outline moves; dragged out and back it does not, and no words are opened", async ({
  page,
}) => {
  await show(page, WORDS);
  const [x, y] = middle(await boxOf(page, "slow"));
  const below = middle(await boxOf(page, "anything"));
  await click(page, "slow");
  await expect(page.getByTestId("studio-inspector-text")).toBeVisible();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(...below, { steps: 5 });
  await page.mouse.move(x, y, { steps: 5 });
  await page.mouse.up();
  await expect(typing(page)).toHaveCount(0);
  await nothingChanged(page, 0);

  await page.mouse.down();
  await page.mouse.move(below[0], below[1] + 8, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(() => files()[PAGE])
    .toMatch(/twice\.<\/p>\s*<h1>Shelves for slow readers<\/h1>/);
});

for (const [how, answer] of [
  ["refused", 500],
  ["never answered", null],
] as const)
  test(`the list ${how}: the line says so, no key removes anything, and Tab leaves the page`, async ({
    page,
  }) => {
    await page.route("**/api/words?*", (route) =>
      answer === null ? undefined : route.fulfill({ status: answer }),
    );
    await show(page, WORDS);
    await doubleClick(page, "slow");
    if (answer === null)
      await expect(status(page)).toHaveText("Opening these words…");
    await expect(status(page)).toHaveText(
      "The studio is not answering, so these words can't be opened yet.",
    );
    for (const key of ["Delete", "Backspace", "x"])
      await page.keyboard.press(key);
    await nothingChanged(page, 0);
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("studio-inspector-heading")).toBeFocused();
  });

test("Escape gives up on words still being opened, and they do not open later", async ({
  page,
}) => {
  await listTakes(page, 1000);
  await show(page, WORDS);
  await doubleClick(page, "slow");
  await expect(status(page)).toHaveText("Opening these words…");
  await page.keyboard.press("Escape");
  await expect(status(page)).toHaveText("");
  await page.waitForTimeout(1500);
  await expect(typing(page)).toHaveCount(0);
});

test("styled words pasted arrive as plain words", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await show(page, WORDS);
  await page.evaluate(() =>
    navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob(
          ['<h2 style="color: red">very <b>calm</b></h2>'],
          { type: "text/html" },
        ),
        "text/plain": new Blob(["very calm"], { type: "text/plain" }),
      }),
    ]),
  );
  await doubleClick(page, "slow");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+v");
  await page.keyboard.press("Enter");
  await onlyChanged(page, 0, PAGE, "slow", "very calm");
});

test("two spaces typed are one in the file, never `&nbsp;`", async ({
  page,
}) => {
  await show(page, WORDS);
  await doubleClick(page, "slow");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("very  calm");
  await page.keyboard.press("Enter");
  await onlyChanged(page, 0, PAGE, "slow", "very calm");
});

test("Shift+Enter is a line break", async ({ page }) => {
  await show(page, WORDS);
  await doubleClick(page, "slow");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("those");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("calm");
  await page.keyboard.press("Enter");
  await onlyChanged(page, 0, PAGE, "slow", "those<br />calm");
});

test("a letter with chosen words says how to type in them; Enter types at their end; Escape twice chooses nothing", async ({
  page,
}) => {
  await show(page, WORDS);
  await click(page, "slow");
  await expect(page.getByTestId("studio-inspector-text")).toBeVisible();
  await page.keyboard.press("x");
  await expect(status(page)).toHaveText("Press Enter to type in these words.");
  await page.keyboard.press("Enter");
  await expect(typing(page)).toHaveCount(1);
  await expect(status(page)).toHaveText("");
  await page.keyboard.type(" only");
  await page.keyboard.press("Escape");
  await onlyChanged(page, 0, PAGE, "slow readers", "slow readers only");
  await expect(page.getByTestId("studio-inspector")).toBeVisible();
  await ready(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
});

test("words several pages use say so while they are typed in; words of one page do not", async ({
  page,
}) => {
  await show(page, WORDS);
  await doubleClick(page, "ferry");
  await expect(typing(page)).toHaveCount(1);
  await expect(status(page)).toHaveText(
    "These words are part of the Visit details block. Changing them changes all 3 pages that use it.",
  );
  await page.keyboard.type("pier");
  await expect(status(page)).toContainText("all 3 pages");
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("");
  await onlyChanged(page, 0, VISIT, "ferry", "pier");
  await ready(page);
  await doubleClick(page, "Paper");
  await expect(typing(page)).toHaveCount(1);
  await page.waitForTimeout(500);
  await expect(status(page)).toHaveText("");
});

test("words of a layout say how many pages they change", async ({ page }) => {
  await showArticle(page);
  await doubleClick(page, "till");
  await expect(typing(page)).toHaveCount(1);
  await expect(status(page)).toHaveText(
    /^These words are in a layout\. Changing them changes all \d+ pages that use it\.$/,
  );
});

test("a drag over words a script made says where they are changed, and so does each key after it", async ({
  page,
}) => {
  await showArticle(page);
  await dragOver(page, "counter");
  await expect(status(page)).toHaveText(/^Your site puts these words together/);
  // Nothing was chosen.
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  for (const key of ["x", "Enter", "Delete", "Backspace"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(300);
    await expect(status(page)).toHaveText(/^Your site puts/);
  }
  await nothingChanged(page, 0);
});

test("the browser draws no ring of its own round words being typed", async ({
  page,
}) => {
  await show(page, WORDS);
  await doubleClick(page, "slow");
  await expect(typing(page)).toBeFocused();
  await expect(typing(page)).toHaveCSS("outline-style", "none");
});

for (const [where, name, word] of [
  ["in an article", ARTICLE, "counter"],
  ["in the menu", SHOP, "Events"],
] as const)
  test(`a second click on words a script made ${where} says where they are changed, a letter says it again, and Backspace removes nothing`, async ({
    page,
  }) => {
    const line =
      "Your site puts these words together, so they can't be typed here. Ask your assistant to change them.";
    if (name === ARTICLE) await showArticle(page);
    else await show(page, name);
    await click(page, word);
    await page.waitForTimeout(600);
    await expect(status(page)).toHaveText("");
    await click(page, word);
    await expect(status(page)).toHaveText(line);
    const flashed = page.evaluate(
      () =>
        new Promise((done) => {
          const { animate } = Element.prototype;
          Element.prototype.animate = function (...args) {
            Element.prototype.animate = animate;
            done((this as HTMLElement).dataset.testid);
            return animate.apply(this, args);
          };
        }),
    );
    await page.keyboard.press("x");
    expect(await flashed).toBe("studio-canvas-status");
    await expect(status(page)).toHaveText(line);
    await page.keyboard.press("Backspace");
    await nothingChanged(page, 0);
  });

test("a second click on a card's title types in it, and Backspace takes a letter, never the card", async ({
  page,
}) => {
  await show(page, WORDS);
  await click(page, "Paper Boats");
  await page.waitForTimeout(600);
  await click(page, "Paper Boats");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => files()[PAGE])
    .toMatch(
      /data-bascik-prop-title="[\w ]{10}" data-bascik-prop-author="Theo/,
    );
});

test("with two pages open, Tab from a chosen heading, and from its words, goes to the panel", async ({
  page,
}) => {
  await show(page, WORDS);
  const opened = await page.request.post("/api/open", {
    data: { page: SHOP },
  });
  expect(opened.ok()).toBe(true);
  await page.goto("/");
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
  const frame = page.getByTestId("studio-frame").first();
  await expect(frame).not.toHaveAttribute("data-waiting");
  const h1 = frame.frameLocator("iframe").locator("h1");
  const panel = page.getByTestId("studio-inspector-heading");
  await h1.click();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(panel).toBeFocused();
  await expect(panel).toHaveText("<h1>");
  await h1.click();
  await h1.click();
  await expect(h1).toHaveAttribute("contenteditable");
  await page.keyboard.press("Tab");
  await expect(panel).toBeFocused();
  await expect(panel).toHaveText("<h1>");
});

test("Type on the page is offered for a text, and for an image it says there are no words", async ({
  page,
}) => {
  const item = page.getByTestId("studio-menu-item-type-text");
  await show(page, PIECES);
  await view(page).locator("img").click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<img>",
  );
  await page.getByTestId("studio-menu-edit").click();
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await expect(item).toContainText(
    "There are no words here that can be typed on the page.",
  );
  await page.keyboard.press("Escape");
  await click(page, "quiet");
  await choose(page, "edit", "type-text");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  await onlyChanged(
    page,
    0,
    `src/pages/${PIECES}`,
    "quiet mornings",
    "quiet mornings!",
  );
});

test("a card of several texts says how to choose one: in the Edit menu, for a letter and for Enter", async ({
  page,
}) => {
  const several =
    "This holds more than one text. Double-click the words you mean.";
  await show(page, WORDS);
  await click(page, "Paper");
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<shelf-card>",
  );
  for (const key of ["x", "Enter"]) {
    await page.keyboard.press(key);
    await expect(status(page)).toHaveText(several);
    // Another block, then the card again: the line has gone.
    await click(page, "slow");
    await expect(status(page)).toHaveText("");
    await click(page, "Paper");
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<shelf-card>",
    );
  }
  await page.getByTestId("studio-menu-edit").click();
  const item = page.getByTestId("studio-menu-item-type-text");
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await expect(item).toContainText(several);
  await expect(page.getByTestId("studio-menu-item-delete")).toContainText(
    "Delete <shelf-card>",
  );
  await nothingChanged(page, 0);
});

test.describe("by touch", () => {
  test.use({ hasTouch: true });
  test("a double tap opens the word", async ({ page }) => {
    await show(page, WORDS);
    const at = middle(await boxOf(page, "slow"));
    await page.touchscreen.tap(...at);
    await page.waitForTimeout(90);
    await page.touchscreen.tap(...at);
    await expect(typing(page)).toHaveCount(1);
    expect(await highlighted(page)).toBe("slow");
  });
});
