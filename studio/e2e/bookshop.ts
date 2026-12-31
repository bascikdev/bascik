/**
 * A made-up bookshop in a studio of its own, whose save hook takes as long as a
 * test says, with all of the site's files to compare after each. Real mouse and
 * keys on words of its pages.
 */
import {
  expect,
  test,
  type Frame,
  type Page,
  type Request,
} from "@playwright/test";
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
import { bascikBin } from "../src/routes.ts";
import { textHash } from "../src/source.ts";

const HERE = import.meta.dirname;
export const HOOKS = [0, 300, 1500];
export const ARTICLE = "journal/[slug]/index.html";
export const SHOP = "shop.html";

/** What the test bookshop has besides the navigator's: a heading and texts
 * side by side, bold in a sentence, a card, and a menu made by a script. */
export const BOOKSHOP: Record<string, string> = {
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

/** Start its studio for a spec file, with these files too. */
export function bookshop(port: number, own: Record<string, string> = {}) {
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

  test.use({ baseURL: `http://localhost:${port}` });

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    base = mkdtempSync(join(tmpdir(), "bascik-studio-words-"));
    cpSync(join(HERE, "navigator-fixture"), site(), { recursive: true });
    for (const [name, html] of Object.entries({ ...BOOKSHOP, ...own })) {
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
        String(port),
        "--project-port",
        String(port + 1),
        "--save-hook",
        join(base, "hook.mjs"),
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    await expect
      .poll(
        () =>
          fetch(`http://localhost:${port}/api/canvas`).then(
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

  /** The changes the studio was asked for and has not answered. */
  const asked = new Set<Request>();
  test.beforeEach(({ page }) => {
    asked.clear();
    page.on("request", (request) => {
      if (request.method() === "POST") asked.add(request);
    });
    for (const event of ["requestfinished", "requestfailed"] as const)
      page.on(event as "requestfinished", (request) => asked.delete(request));
  });

  // A test leaves its change, and maybe one still on its way, which is waited
  // for: the next starts from the same site.
  test.afterEach(async () => {
    saveTakes(0);
    const quiet = { since: Date.now() };
    await expect
      .poll(
        () => {
          if (asked.size > 0) quiet.since = Date.now();
          return Date.now() - quiet.since;
        },
        { intervals: [50], timeout: 10_000 },
      )
      .toBeGreaterThan(200);
    const changed = Object.entries(files()).filter(
      ([name, text]) => text !== original[name],
    );
    // Pages last: the dev server can keep the older words of a component that
    // is saved together with a page that starts to use it.
    const isPage = ([name]: [string, string]) => name.startsWith("src/pages/");
    for (const some of [
      changed.filter((each) => !isPage(each)),
      changed.filter(isPage),
    ]) {
      for (const [name] of some)
        writeFileSync(join(site(), name), original[name]!);
      // Its pages are drawn again before the next test, not during it.
      if (some.length > 0) await new Promise((done) => setTimeout(done, 1000));
    }
  });

  /** How long the save hook takes from now on. */
  const saveTakes = (ms: number) =>
    writeFileSync(join(base, "wait"), String(ms));

  /** No file changes, now or once a change on its way would be saved. */
  async function nothingChanged(page: Page, hook: number) {
    await page.waitForTimeout(hook + 500);
    expect(files()).toEqual(original);
  }

  /** Only this is new in the site's files, now and a little later. */
  async function onlyChanged(
    page: Page,
    file: string,
    from: string,
    to: string,
  ) {
    const before = original;
    expect(before[file], `in ${file}`).toContain(from);
    const after = { ...before, [file]: before[file]!.replace(from, () => to) };
    await expect.poll(files).toEqual(after);
    await page.waitForTimeout(300);
    expect(files()).toEqual(after);
    await expect(status(page)).toHaveText("");
  }

  /** The page is drawn from the files as they are now, and takes a click: an
   * earlier change, or one just taken back, may be on its way. */
  async function drawnNow(page: Page) {
    await expect
      .poll(async () => {
        const drawn = JSON.parse(
          (await view(page)
            .locator("[data-bascik-source-hashes]")
            .getAttribute("data-bascik-source-hashes")) ?? "{}",
        ) as Record<string, string>;
        const now = files();
        return Object.entries(drawn).filter(
          ([name, hash]) =>
            name in now && !hash.startsWith(textHash(now[name]!)),
        );
      })
      .toEqual([]);
    await ready(page);
  }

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
    await drawnNow(page);
  }
  const showArticle = (page: Page) =>
    show(page, ARTICLE, "/journal/first-editions/");

  return {
    site,
    files,
    original: () => original,
    saveTakes,
    nothingChanged,
    onlyChanged,
    drawnNow,
    show,
    showArticle,
  };
}

export const view = (page: Page) =>
  page.getByTestId("studio-frame").frameLocator("iframe");
export const status = (page: Page) => page.getByTestId("studio-canvas-status");
export const heading = (page: Page) =>
  page.getByTestId("studio-inspector-heading");
/** The page in the frame takes a click and a key. */
export const ready = (page: Page) =>
  expect(page.getByTestId("studio-frame")).not.toHaveAttribute("data-waiting");
export type Box = { x: number; y: number; width: number; height: number };
/** `scale`: how much of its size the frame draws the page at. */
export type Drawn = Box & { scale: number };

/** Where these words are drawn, on screen. A page that is loaded again just
 * then, as after every save, is asked once more. */
export const boxOf = (page: Page, words: string): Promise<Drawn> =>
  drawnAt(page, words).catch((error: Error) => {
    if (!/context was destroyed|frame was detached/i.test(error.message))
      throw error;
    return drawnAt(page, words);
  });
async function drawnAt(page: Page, words: string): Promise<Drawn> {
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
    scale,
  };
}
export const middle = ({ x, y, width, height }: Box) =>
  [x + width / 2, y + height / 2] as const;

export const click = async (page: Page, words: string) =>
  page.mouse.click(...middle(await boxOf(page, words)));

/** At a person's pace, so the studio can answer between the two clicks. */
export async function doubleClick(
  page: Page,
  words: string,
  { hold = false, pace = 90 } = {},
) {
  await page.mouse.move(...middle(await boxOf(page, words)));
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
  await page.waitForTimeout(pace);
  await page.mouse.down({ clickCount: 2 });
  if (!hold) await page.mouse.up({ clickCount: 2 });
}

/** Drag from the start of some words to the end of others. */
export async function dragOver(page: Page, from: string, to = from) {
  const start = await boxOf(page, from);
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await dragTo(page, to);
}
export async function dragTo(page: Page, words: string) {
  const end = await boxOf(page, words);
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, {
    steps: 10,
  });
  await page.mouse.up();
}

/** What the page has highlighted, on one line. */
export const highlighted = (page: Page) =>
  view(page)
    .locator("body")
    .evaluate(() => getSelection()!.toString().replace(/\s+/g, " ").trim());
/** With the spaces beside it. */
export const highlightedExactly = (page: Page) =>
  view(page)
    .locator("body")
    .evaluate(() => getSelection()!.toString());

/** The studio says this late what can be typed over on a page. */
export async function listTakes(page: Page, ms: number) {
  await page.route("**/api/words?*", async (route) => {
    await new Promise((done) => setTimeout(done, ms));
    await route.continue();
  });
}

/* ---- Typing on the page ---- */

export const NOT_TYPED =
  "These words can't be typed here. Ask your assistant to change them.";
export const typing = (page: Page) =>
  view(page).locator('[contenteditable="plaintext-only"]');
/** Keys, one after another. `Word+` is the key held to go by the word: Alt on
 * a Mac, Control elsewhere. */
export const press = async (page: Page, ...keys: string[]) => {
  const word = process.platform === "darwin" ? "Alt+" : "Control+";
  for (const key of keys) await page.keyboard.press(key.replace("Word+", word));
};

/** Drag from the first of these words to the last, beginning this many of the
 * page's pixels before them, or backwards, beginning as many after them. */
export async function drag(
  page: Page,
  words: string | [from: string, to: string],
  { before = 0, back = false } = {},
) {
  const [first, last] = typeof words === "string" ? [words, words] : words;
  const from = await boxOf(page, first);
  const by = before * from.scale;
  const to = await boxOf(page, last);
  const left = [from.x, from.y + from.height / 2] as const;
  const right = [to.x + to.width, to.y + to.height / 2] as const;
  await page.mouse.move(
    ...(back
      ? ([right[0] + by, right[1]] as const)
      : ([left[0] - by, left[1]] as const)),
  );
  await page.mouse.down();
  await page.mouse.move(...(back ? left : right), { steps: 12 });
  await page.mouse.up();
}

export async function threeClicks(page: Page, word: string, pace: number) {
  await page.mouse.move(...middle(await boxOf(page, word)));
  for (const clickCount of [1, 2, 3]) {
    await page.mouse.down({ clickCount });
    await page.mouse.up({ clickCount });
    await page.waitForTimeout(pace);
  }
}
