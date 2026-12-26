import { expect, test, type Frame, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PORT } from "../playwright.config.ts";
import { bascikBin } from "../src/routes.ts";
import { textHash } from "../src/source.ts";
import { choose, holdDrawings, zoomOf } from "./menu.ts";

// Highlighted words are never a block: the Delete key removes a block only
// when the last thing done was choosing it, by a click that did not move or
// in the panel. Real mouse and keys on a made-up bookshop, in its own studio
// whose save hook takes 0, 0.3 or 1.5 s, and all of the site's files compared
// after each.

const HERE = import.meta.dirname;
const STUDIO_PORT = PORT + 70;
const HOOKS = [0, 300, 1500];
const ARTICLE = "journal/[slug]/index.html";
const SHOP = "shop.html";

/** What the test bookshop has besides the navigator's: a heading and texts
 * side by side, bold in a sentence, a card, and a menu made by a script. */
const OWN: Record<string, string> = {
  "src/pages/shop.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>The shop</title>
    <link rel="stylesheet" href="/css/styles.css" />
  </head>
  <body>
    <site-header />
    <main>
      <h1>Books for long evenings</h1>
      <a href="/wrapped">Opening hours</a>
      <p>Poetry by the window, new every week.</p>
      <h2>Reading circle on Thursdays</h2>
      <button style="user-select: none">Buy</button>
      <img alt="" width="60" height="60" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E" />
      <p>Bring a book you <strong>really love</strong> and a friend.</p>
      <pick-card data-bascik-prop-title="Salt Roads">Stories about the sea.</pick-card>
    </main>
  </body>
</html>
`,
  "src/pages/wrapped.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Opening hours</title>
    <link rel="stylesheet" href="/css/styles.css" />
  </head>
  <body>
    <main-column>
      <h1>Opening hours</h1>
    </main-column>
  </body>
</html>
`,
  "src/components/main-column/main-column.html": `<main data-bascik-slot></main>
`,
  "src/components/pick-card/pick-card.html": `<article data-testid="pick-card">
  <h3 data-bascik-prop-title>Untitled</h3>
  <p data-bascik-slot></p>
</article>
`,
  "src/components/site-header/site-header.html": `<header data-testid="site-header">
  <nav>
    <script data-bascik-build type="text/typescript">
      export default () =>
        ["Journal", "Events"].map((word) => \`<a href="/\${word.toLowerCase()}">\${word}</a> \`).join("");
    </script>
  </nav>
</header>
`,
};

let base = "";
let studio: ChildProcess | undefined;
let original: Record<string, string> = {};
const site = () => join(base, "site");
const files = () =>
  Object.fromEntries(
    globSync("{src,content}/**/*.{html,ts,css,md}", { cwd: site() })
      .sort()
      .map((name) => [name, readFileSync(join(site(), name), "utf8")]),
  );

test.use({ baseURL: `http://localhost:${STUDIO_PORT}` });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  base = mkdtempSync(join(tmpdir(), "bascik-studio-words-"));
  cpSync(join(HERE, "navigator-fixture"), site(), { recursive: true });
  for (const [name, html] of Object.entries(OWN)) {
    mkdirSync(dirname(join(site(), name)), { recursive: true });
    writeFileSync(join(site(), name), html);
  }
  // The project's build scripts import @bascik/bascik: the studio's own.
  mkdirSync(join(site(), "node_modules", "@bascik"), { recursive: true });
  symlinkSync(
    dirname(dirname(bascikBin())),
    join(site(), "node_modules", "@bascik", "bascik"),
  );
  original = files();
  writeFileSync(
    join(base, "hook.mjs"),
    `import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
export default () => setTimeout(Number(readFileSync(${JSON.stringify(join(base, "wait"))}, "utf8")));
`,
  );
  saveTakes(0);
  studio = spawn(
    process.execPath,
    [
      join(HERE, "..", "src", "cli.ts"),
      site(),
      "--port",
      String(STUDIO_PORT),
      "--project-port",
      String(STUDIO_PORT + 1),
      "--save-hook",
      join(base, "hook.mjs"),
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  await expect
    .poll(
      () =>
        fetch(`http://localhost:${STUDIO_PORT}/api/canvas`).then(
          (response) => response.status,
          () => 0,
        ),
      { timeout: 90_000 },
    )
    .toBe(200);
});

test.afterAll(async () => {
  if (studio && studio.exitCode === null) {
    const exited = new Promise((done) => studio!.once("exit", done));
    studio.kill("SIGTERM");
    await exited;
  }
  if (base) rmSync(base, { recursive: true, force: true });
});

// A test that failed leaves its change: the next starts from the same site.
test.afterEach(async () => {
  saveTakes(0);
  const changed = Object.entries(files()).filter(
    ([name, text]) => text !== original[name],
  );
  for (const [name] of changed)
    writeFileSync(join(site(), name), original[name]!);
  // Its pages are drawn again before the next test, not during it.
  if (changed.length > 0) await new Promise((done) => setTimeout(done, 1000));
});

const shop = () => files()["src/pages/shop.html"]!;

/** How long the save hook takes from now on. */
const saveTakes = (ms: number) => writeFileSync(join(base, "wait"), String(ms));

/** No file changes, now or once a change on its way would be saved. */
async function nothingChanged(page: Page, hook: number) {
  await page.waitForTimeout(hook + 500);
  expect(files()).toEqual(original);
}

const view = (page: Page) =>
  page.getByTestId("studio-frame").frameLocator("iframe");
const status = (page: Page) => page.getByTestId("studio-canvas-status");
const heading = (page: Page) => page.getByTestId("studio-inspector-heading");
const WORDS_KEPT = "Those words were not deleted.";
const KEY_NOT_USED = "Click the element first, then press the key again.";
const SCRIPTED =
  "Your site puts these words together, so they can't be typed here. Ask your assistant to change them.";
const HOLDS_PAGE =
  "The Delete key leaves the main content alone, because it holds the page. To remove it, choose Delete in the Edit menu.";

/** Show this page alone, ready for a click. */
async function show(page: Page, name: string, route?: string) {
  const opened = await page.request.post("/api/open", {
    data: { page: name, route },
  });
  expect(opened.ok(), await opened.text()).toBe(true);
  const { frame } = (await opened.json()) as { frame: { id: string } };
  await page.request.post("/api/open", { data: { closeOthers: frame.id } });
  await page.goto("/");
  await expect(page.getByTestId("studio-frame")).toHaveCount(1);
  await expect(view(page).locator("main")).toBeVisible();
  // Drawn from the files as they are now: a test before it may have left a
  // change that is only just taken back.
  await expect
    .poll(async () => {
      const drawn = JSON.parse(
        (await view(page)
          .locator("[data-bascik-source-hashes]")
          .getAttribute("data-bascik-source-hashes")) ?? "{}",
      ) as Record<string, string>;
      const now = files();
      return Object.entries(drawn).filter(
        ([name, hash]) => name in now && !hash.startsWith(textHash(now[name]!)),
      );
    })
    .toEqual([]);
  await ready(page);
}
/** The page in the frame takes a click and a key. */
const ready = (page: Page) =>
  expect(page.getByTestId("studio-frame")).not.toHaveAttribute("data-waiting");
const showArticle = (page: Page) =>
  show(page, ARTICLE, "/journal/first-editions/");

type Box = { x: number; y: number; width: number; height: number };

/** Where these words are drawn, on screen. */
async function boxOf(page: Page, words: string): Promise<Box> {
  const element = await page
    .getByTestId("studio-frame")
    .locator("iframe")
    .elementHandle();
  const frame = (await element!.contentFrame()) as Frame;
  const outer = (await element!.boundingBox())!;
  const found = await frame.evaluate((words) => {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const from = node.textContent!.indexOf(words);
      if (from < 0 || node.parentElement!.closest("script, style")) continue;
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, from + words.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height, page: innerWidth };
    }
    return null;
  }, words);
  if (!found) throw new Error(`not on the page: ${words}`);
  const scale = outer.width / found.page;
  return {
    x: outer.x + found.x * scale,
    y: outer.y + found.y * scale,
    width: found.width * scale,
    height: found.height * scale,
  };
}
const middle = ({ x, y, width, height }: Box) =>
  [x + width / 2, y + height / 2] as const;

const click = async (page: Page, words: string) =>
  page.mouse.click(...middle(await boxOf(page, words)));

/** At a person's pace, so the studio can answer between the two clicks. */
async function doubleClick(page: Page, words: string, hold = false) {
  await page.mouse.move(...middle(await boxOf(page, words)));
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
  await page.waitForTimeout(90);
  await page.mouse.down({ clickCount: 2 });
  if (!hold) await page.mouse.up({ clickCount: 2 });
}

/** Drag from the start of some words to the end of others. */
async function dragOver(page: Page, from: string, to = from) {
  const start = await boxOf(page, from);
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await dragTo(page, to);
}
async function dragTo(page: Page, words: string) {
  const end = await boxOf(page, words);
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, {
    steps: 10,
  });
  await page.mouse.up();
}

/** What the page has highlighted, on one line. */
const highlighted = (page: Page) =>
  view(page)
    .locator("body")
    .evaluate(() => getSelection()!.toString().replace(/\s+/g, " ").trim());

/** The answer to what is chosen comes this late. */
async function lookupTakes(page: Page, ms: number) {
  await page.route("**/api/element?*", async (route) => {
    await new Promise((done) => setTimeout(done, ms));
    await route.continue();
  });
}

for (const hook of HOOKS)
  test.describe(`with a save hook of ${hook} ms`, () => {
    test.beforeEach(() => saveTakes(hook));

    test("in an article: a word double clicked, then others dragged over, are not deleted, nor is the article", async ({
      page,
    }) => {
      await showArticle(page);
      await doubleClick(page, "counter");
      await dragOver(page, "Ask at the");
      expect(await highlighted(page)).toBe("Ask at the");
      await page.keyboard.press("Delete");
      await page.keyboard.press("Backspace");
      await nothingChanged(page, hook);
      await expect(status(page)).toHaveText(WORDS_KEPT);
    });

    for (const [where, name, from, to] of [
      ["in a heading", SHOP, "for long evenings", "for long evenings"],
      ["from a heading into the next text", SHOP, "evenings", "window"],
      ["from an article's title into its body", ARTICLE, "glass", "counter"],
    ] as const)
      test(`words never clicked, dragged over ${where}, delete nothing`, async ({
        page,
      }) => {
        if (name === ARTICLE) await showArticle(page);
        else await show(page, name);
        await dragOver(page, from, to);
        expect(await highlighted(page)).toContain(from);
        await expect(page.getByTestId("studio-inspector")).toBeHidden();
        await page.keyboard.press("Delete");
        await nothingChanged(page, hook);
        await expect(status(page)).toHaveText(WORDS_KEPT);
      });

    test("words dragged over in one heading while another is chosen delete neither", async ({
      page,
    }) => {
      await show(page, SHOP);
      await click(page, "long evenings");
      await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
        "Books for long evenings",
      );
      await dragOver(page, "circle on");
      await page.keyboard.press("Delete");
      await nothingChanged(page, hook);
      await expect(status(page)).toHaveText(WORDS_KEPT);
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

    test("a double click held and dragged on deletes nothing", async ({
      page,
    }) => {
      await show(page, SHOP);
      await doubleClick(page, "Poetry", true);
      await dragTo(page, "window");
      await page.keyboard.press("Delete");
      await nothingChanged(page, hook);
      await expect(status(page)).toHaveText(WORDS_KEPT);
    });

    test("a word of a heading double clicked before the studio knows the heading's words is not deleted, nor is the heading", async ({
      page,
    }) => {
      await show(page, SHOP);
      await lookupTakes(page, 300);
      await doubleClick(page, "evenings");
      await page.keyboard.press("Delete");
      await nothingChanged(page, hook);
      await expect(status(page)).toHaveText(WORDS_KEPT);
    });

    // The browser highlights nothing on a double click in a link: the line is
    // the one for words a script made.
    for (const [where, name, word, line] of [
      ["in the menu", SHOP, "Events", SCRIPTED],
      ["in the article list", "journal/index.html", "editions", SCRIPTED],
      ["beside bold words", SHOP, "Bring", WORDS_KEPT],
    ] as const)
      test(`a word ${where}, double clicked, deletes nothing`, async ({
        page,
      }) => {
        await show(page, name);
        await doubleClick(page, word);
        await page.keyboard.press("Delete");
        await nothingChanged(page, hook);
        await expect(status(page)).toHaveText(line);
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
          // The click has put the line of the time before away.
          await expect(status(page), `click ${time}`).toHaveText("");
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

    test("a card's title clicked twice and typed at is not saved into its description", async ({
      page,
    }) => {
      await show(page, SHOP);
      await click(page, "Salt Roads");
      await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
        "Salt Roads",
      );
      await click(page, "Salt Roads");
      await page.keyboard.type("x");
      await page.keyboard.press("Enter");
      await nothingChanged(page, hook);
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
      await expect.poll(files, { timeout: hook + 5000 }).toEqual(original);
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

test("a word in a link double clicked before the studio knows its words, then Delete, leaves the link", async ({
  page,
}) => {
  await show(page, SHOP);
  await lookupTakes(page, 300);
  await doubleClick(page, "Opening hours");
  await page.keyboard.press("Delete");
  await nothingChanged(page, 0);
  await expect(status(page)).toHaveText(KEY_NOT_USED);
});

test("a heading highlighted whole by three clicks is not deleted once its page is loaded again", async ({
  page,
}) => {
  await show(page, SHOP);
  await lookupTakes(page, 500);
  await doubleClick(page, "evenings");
  await page.mouse.down({ clickCount: 3 });
  await page.mouse.up({ clickCount: 3 });
  expect(await highlighted(page)).toBe("Books for long evenings");
  // Someone else saves a file the page is drawn from.
  await view(page)
    .locator("h1")
    .evaluate((h1) => h1.setAttribute("data-old", ""));
  const header = join(site(), "src/components/site-header/site-header.html");
  const was = readFileSync(header, "utf8");
  writeFileSync(header, `${was}<!-- saved -->\n`);
  await expect(view(page).locator("h1")).not.toHaveAttribute("data-old");
  await ready(page);
  await page.keyboard.press("Delete");
  // A change waits for what is chosen to be read first.
  await page.waitForTimeout(1500);
  expect(shop()).toBe(original["src/pages/shop.html"]);
});

test("a card is not offered for typing on the page, where its title would be saved with its words", async ({
  page,
}) => {
  await show(page, SHOP);
  await click(page, "Salt Roads");
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Salt Roads",
  );
  await page.getByTestId("studio-menu-edit").click();
  await expect(page.getByTestId("studio-menu-item-type-text")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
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
    await view(page).getByRole("link", { name: "Opening" }).press("Enter");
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
    expect(files()).toEqual(original);
  });
});
