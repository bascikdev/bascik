import { expect, test, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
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

// Words highlighted on a page are words to type over: exactly those go, are
// saved, and Undo brings them back. Real mouse and keys, with a save hook of
// 0, 0.3 and 1.5 s, and the list of what can be typed over 0 and 1.5 s late.

const WORDS = "words.html";
const CARD = "src/components/shelf-card/shelf-card.html";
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
  await page.keyboard.press("Enter");
  // The formatter's lines stay.
  await expect
    .poll(() => files()[PAGE])
    .toMatch(/and a c\S+r\n {8}by the window for each of them,\n {8}until/);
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

test("Type on the page is offered for a text, and not for a card of several", async ({
  page,
}) => {
  const item = page.getByTestId("studio-menu-item-type-text");
  await show(page, WORDS);
  await click(page, "Paper");
  await page.getByTestId("studio-menu-edit").click();
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await click(page, "slow");
  await choose(page, "edit", "type-text");
  await expect(typing(page)).toHaveCount(1);
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  await onlyChanged(page, 0, PAGE, "slow readers", "slow readers!");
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
