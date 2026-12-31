import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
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
import { choose } from "./menu.ts";

// The navigator (studio-navigator), View > All pages, what made a block and
// the code editor's reach, on a made-up bookshop with a journal
// (e2e/navigator-fixture: pages, a [slug] route made from content/posts,
// tag pages, a page made for each visit) and on a made-up site of 1,200
// pages. Each runs its own studio on its own ports, on its own copy.

const HERE = import.meta.dirname;
const SHOP_PORT = PORT + 20;
const BIG_PORT = PORT + 22;
const OLD_PORT = PORT + 24;

interface Studio {
  base: string;
  project: string;
  url: string;
  process: ChildProcess;
}

/** Start a studio on a copy of `make`'s project, and wait for it. */
async function start(
  port: number,
  make: (project: string) => void,
): Promise<Studio> {
  const base = mkdtempSync(join(tmpdir(), "bascik-studio-navigator-"));
  const project = join(base, "site");
  make(project);
  // The project's build scripts import @bascik/bascik: the studio's own.
  mkdirSync(join(project, "node_modules", "@bascik"), { recursive: true });
  symlinkSync(
    dirname(dirname(bascikBin())),
    join(project, "node_modules", "@bascik", "bascik"),
  );
  const child = spawn(
    process.execPath,
    [
      join(HERE, "..", "src", "cli.ts"),
      project,
      "--port",
      String(port),
      "--project-port",
      String(port + 1),
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const url = `http://localhost:${port}`;
  await expect
    .poll(
      async () =>
        (await fetch(`${url}/api/canvas`).catch(() => ({ status: 0 }))).status,
      { timeout: 90_000 },
    )
    .toBe(200);
  return { base, project, url, process: child };
}

async function stop(studio: Studio | undefined): Promise<void> {
  if (!studio) return;
  if (studio.process.exitCode === null) {
    const exited = new Promise((done) => studio.process.once("exit", done));
    studio.process.kill("SIGTERM");
    await exited;
  }
  rmSync(studio.base, { recursive: true, force: true });
}

const frames = (page: Page) => page.getByTestId("studio-frame");
const rows = (page: Page) => page.getByTestId("studio-navigator-row");
const row = (page: Page, name: string | RegExp) =>
  rows(page).filter({ has: page.getByText(name, { exact: true }) });

async function open(page: Page, studio: Studio, mode = "simple") {
  await page.addInitScript((chosen) => {
    localStorage.setItem("bascik-studio-mode", chosen);
  }, mode);
  await page.goto(studio.url);
  await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
}

/** Advanced words, as the person turns them on (View > Advanced mode). */
async function toAdvanced(page: Page) {
  await choose(page, "view", "advanced-mode");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "advanced");
}

test.describe("the bookshop", () => {
  let shop: Studio | undefined;
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    shop = await start(SHOP_PORT, (project) =>
      cpSync(join(HERE, "navigator-fixture"), project, { recursive: true }),
    );
  });
  test.afterAll(async () => stop(shop));

  test("a new project opens on Home alone, and the navigator lists Home first and errors last", async ({
    page,
  }) => {
    await open(page, shop!);
    await expect(frames(page)).toHaveCount(1);
    await expect(frames(page).locator("iframe")).toHaveAttribute(
      "title",
      "index.html",
    );
    // Open from 1312 wide (the default viewport is 1440).
    await expect(page.getByTestId("studio-navigator")).toBeVisible();
    await expect(rows(page).first()).toContainText("Home");
    await expect(rows(page).last()).toContainText("Page not found");
    await expect(row(page, "Blog posts")).toContainText("6 posts");
    await expect(row(page, "One page per tag")).toContainText("7 pages");
    // The tags folder holds only its template: no "Tags" row above it.
    await expect(rows(page).getByText("Tags", { exact: true })).toHaveCount(0);
    await expect(row(page, "Events")).toContainText("Live");
    // studio.json now keeps Home alone, as version 3.
    const saved = JSON.parse(
      readFileSync(join(shop!.project, "studio.json"), "utf8"),
    );
    expect(saved.version).toBe(3);
    expect(saved.frames.map((frame: { page: string }) => frame.page)).toEqual([
      "index.html",
    ]);
  });

  test("Simple words name pages; Advanced shows their addresses and files", async ({
    page,
  }) => {
    await open(page, shop!, "advanced");
    await expect(rows(page).first()).toContainText("/");
    await expect(row(page, "/journal/[slug]/")).toContainText("6 routes");
    await expect(row(page, "/journal/[slug]/")).toHaveAttribute(
      "title",
      /journal\/\[slug\]\/index\.html/,
    );
    const blocks = page.getByTestId("studio-navigator-tab-blocks");
    await expect(blocks.getByText("Components")).toBeVisible();
    await expect(blocks.getByText("Blocks")).toBeHidden();
    await page.getByTestId("studio-navigator-toggle").click();
    await expect(page.getByTestId("studio-navigator")).toBeHidden();
    // Ctrl/Cmd+\ opens it again, as View > Show navigator does.
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect(page.getByTestId("studio-navigator")).toBeVisible();
  });

  test("the keyboard moves through the tree and opens a page", async ({
    page,
  }) => {
    await open(page, shop!);
    await page.getByTestId("studio-navigator-find").focus();
    await page.keyboard.press("ArrowDown");
    await expect(row(page, "Home")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(row(page, "About")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(frames(page)).toHaveCount(2);
    await expect(
      frames(page).locator('iframe[title="about.html"]'),
    ).toBeVisible();
    await expect(row(page, "About")).toHaveAttribute("aria-current", "page");
    // Right opens a route's list; Left closes it again.
    await row(page, "Blog posts").focus();
    await page.keyboard.press("ArrowRight");
    await expect(row(page, "Blog posts")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(row(page, "On reading aloud")).toBeVisible();
    await row(page, "Blog posts").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(row(page, "On reading aloud")).toHaveCount(0);
  });

  test("a post opens from its route, and the inspector says what made a block", async ({
    page,
  }) => {
    await open(page, shop!);
    await row(page, "Blog posts").click();
    await expect(page.locator('[data-kind="route"]')).toHaveCount(6);
    await row(page, "On reading aloud").click();
    const post = frames(page).filter({
      has: page.locator('iframe[src$="/journal/reading-aloud/"]'),
    });
    await expect(post).toHaveCount(1);
    // Named by its heading, in the navigator and on its frame.
    await expect(post.getByTestId("studio-frame-title")).toContainText(
      "On reading aloud",
    );
    await expect(
      post.frameLocator("iframe").getByRole("heading", { level: 1 }),
    ).toHaveText("On reading aloud");
    await post.frameLocator("iframe").locator("h1").click();
    await expect(page.getByTestId("studio-inspector-origin-plain")).toHaveText(
      "Part of the layout every blog post uses. Some of it is filled in when the site builds.",
    );
    // Advanced: the developer's line, and the template opens in the editor.
    // The selection stays; its lines are now the developer's.
    await toAdvanced(page);
    await expect(
      page.getByTestId("studio-inspector-origin-advanced"),
    ).toContainText("src/pages/journal/[slug]/index.html");
    await page.getByTestId("studio-inspector-origin-open").click();
    await expect(page.getByTestId("studio-source-file")).toHaveText(
      "src/pages/journal/[slug]/index.html",
    );
    await expect(page.getByTestId("studio-source-lines")).toContainText("1\n2");
  });

  test("Build waits for the changes asked for before it", async ({ page }) => {
    const asked: string[] = [];
    let answer = () => {};
    const answered = new Promise<void>((done) => (answer = done));
    // Nothing is built or changed: only when each is asked for is looked at.
    await page.route("**/api/element", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      asked.push(route.request().postDataJSON().text);
      await answered;
      await route.fulfill({ status: 409, json: { error: "Not saved." } });
    });
    await page.route("**/api/build", (route) => {
      asked.push("build");
      return route.fulfill({ json: { ok: true, output: "", ms: 1 } });
    });
    await page.route("**/api/routes?*", (route) =>
      route.fulfill({ json: { built: null, total: 0, routes: [] } }),
    );
    await open(page, shop!);
    await row(page, "Blog posts").click();
    const build = page.getByTestId("studio-navigator-build");
    await expect(build).toBeVisible();
    const home = frames(page).filter({
      has: page.locator('[title="index.html"]'),
    });
    await expect(home).not.toHaveAttribute("data-waiting");
    await home
      .frameLocator("iframe")
      .getByRole("heading", { level: 1 })
      .click();
    const text = page.getByTestId("studio-inspector-text");
    await expect(text).toHaveValue("Books for the long evenings");
    await text.fill("Books for long evenings");
    // The press leaves the field, which sends it.
    await build.click();
    await expect(build).toHaveText("Building…");
    expect(asked).toEqual(["Books for long evenings"]);
    answer();
    await expect
      .poll(() => asked)
      .toEqual(["Books for long evenings", "build"]);
  });

  test("the code editor shows any file: read only in Simple, saved with Ctrl+S in Advanced", async ({
    page,
  }) => {
    await open(page, shop!);
    await page.getByTestId("studio-navigator-tab-files").click();
    await page
      .getByTestId("studio-navigator-link")
      .filter({ hasText: "How the site is built" })
      .click();
    await expect(page.getByTestId("studio-source-file")).toHaveText(
      "bascik.config.ts",
    );
    await expect(page.getByTestId("studio-source-text")).toHaveAttribute(
      "readonly",
      "",
    );
    await expect(page.getByTestId("studio-source-read-only")).toBeVisible();
    await expect(page.getByTestId("studio-source-save")).toBeHidden();
    await page.getByTestId("studio-source-close").click();

    await toAdvanced(page);
    // A path longer than the column ends in "…", the whole of it in its
    // title, never cut off bare.
    const long = page
      .getByTestId("studio-navigator-link")
      .filter({ hasText: "content/posts/a-visit-from-mara-ellison.md" });
    await expect(long).toHaveAttribute(
      "title",
      /content\/posts\/a-visit-from-mara-ellison\.md/,
    );
    expect(
      await long.evaluate((link) => ({
        cut: link.scrollWidth > link.clientWidth,
        ends: getComputedStyle(link).textOverflow,
      })),
    ).toEqual({ cut: true, ends: "ellipsis" });
    await page
      .getByTestId("studio-navigator-link")
      .filter({ hasText: "scripts/feed.ts" })
      .click();
    const text = page.getByTestId("studio-source-text");
    await expect(text).not.toHaveAttribute("readonly", "");
    await expect(page.getByTestId("studio-source-read-only")).toBeHidden();
    // A whole file opens at its start with nothing selected, and the
    // keyboard stays where it was: a key typed next replaces nothing.
    await expect(text).toHaveValue(/feed: the journal's feed/);
    const opened = await text.inputValue();
    expect(
      await text.evaluate((field: HTMLTextAreaElement) => [
        field.selectionStart,
        field.selectionEnd,
        document.activeElement === field,
      ]),
    ).toEqual([0, 0, false]);
    await text.click();
    // To the end of the file, as each platform's keys do it.
    await text.press(
      process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End",
    );
    expect(
      await text.evaluate(
        (field: HTMLTextAreaElement) =>
          field.selectionStart === field.value.length,
      ),
    ).toBe(true);
    await text.pressSequentially("\n// Written in the studio.");
    await text.press("ControlOrMeta+s");
    await expect(page.getByTestId("studio-source-note")).toHaveText(
      "Saved scripts/feed.ts.",
    );
    expect(readFileSync(join(shop!.project, "scripts/feed.ts"), "utf8")).toBe(
      `${opened}\n// Written in the studio.`,
    );
  });

  test("Blocks lists each reusable block and opens a page that uses it", async ({
    page,
  }) => {
    await open(page, shop!);
    await page.getByTestId("studio-navigator-tab-blocks").click();
    const card = page
      .getByTestId("studio-navigator-block")
      .filter({ hasText: "Book card" });
    await expect(card).toContainText("Used on 2 pages");
    await card.locator("summary").click();
    await card.getByText("On Fiction").click();
    await expect(
      frames(page).locator('iframe[title="shelves/fiction.html"]'),
    ).toBeVisible();
  });

  test("View > All pages shows a picture of each page; a click opens it live", async ({
    page,
  }) => {
    await open(page, shop!);
    await page.getByTestId("studio-navigator-all").click();
    const dialog = page.getByTestId("studio-all-pages");
    await expect(dialog).toBeVisible();
    const cards = page.getByTestId("studio-all-pages-card");
    await expect(cards).toHaveCount(8);
    await expect(page.getByTestId("studio-all-pages-note")).toHaveText(
      "1–9 of 9",
    );
    // A real picture of Home: the image loaded, at a quarter of 1280 × 800.
    const home = cards.filter({ hasText: "Home" }).locator("img");
    await expect
      .poll(
        () => home.evaluate((image: HTMLImageElement) => image.naturalWidth),
        {
          timeout: 30_000,
        },
      )
      .toBe(320);
    // Drawn whole: the picture's box keeps the picture's own shape, so
    // nothing of the page is cropped off its sides.
    const drawn = await home.evaluate((image: HTMLImageElement) => {
      const box = image.getBoundingClientRect();
      const frame = image.parentElement!.getBoundingClientRect();
      return {
        ratio: Math.round((box.width / box.height) * 100) / 100,
        natural: image.naturalWidth / image.naturalHeight,
        fills: Math.abs(box.width - frame.width) <= 2,
      };
    });
    expect(drawn).toEqual({ ratio: 1.6, natural: 1.6, fills: true });
    await cards.filter({ hasText: "About" }).click();
    await expect(dialog).toBeHidden();
    await expect(
      frames(page).locator('iframe[title="about.html"]'),
    ).toBeVisible();
  });

  test("on a phone the navigator is a drawer: closed at first, the whole width, closed again by opening a page", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await open(page, shop!);
    const navigator = page.getByTestId("studio-navigator");
    await expect(navigator).toBeHidden();
    // A phone's bar holds the brand and the menu button only: the
    // navigator is View, Show pages and blocks, in the menu's sheet.
    await expect(page.getByTestId("studio-navigator-toggle")).toBeHidden();
    await choose(page, "view", "navigator");
    await expect(navigator).toBeVisible();
    expect((await navigator.boundingBox())!.width).toBe(360);
    await row(page, "About").click();
    await expect(navigator).toBeHidden();
    await expect(
      frames(page).locator('iframe[title="about.html"]'),
    ).toBeVisible();
  });

  test("nothing overflows or wraps with the navigator open, from 360 to 7680 wide", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await open(page, shop!);
    // Simple's names, then Advanced's ("Components", "Site files").
    for (const [mode, width] of ["simple", "advanced"].flatMap((mode) =>
      [
        360, 375, 479, 480, 767, 768, 1023, 1024, 1311, 1312, 1440, 1920, 2560,
        3840, 5120, 7680,
      ].map((width) => [mode, width] as const),
    )) {
      if (
        mode === "advanced" &&
        (await page.locator("html").getAttribute("data-mode")) !== mode
      ) {
        await toAdvanced(page);
      }
      await page.setViewportSize({ width, height: 900 });
      // Crossing 1312 closes the drawer on the window's resize event: let
      // it run before asking whether the navigator is open.
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
      const navigator = page.getByTestId("studio-navigator");
      if (!(await navigator.isVisible())) {
        await choose(page, "view", "navigator");
      }
      await expect(navigator).toBeVisible();
      // The tree drawn (its rows' names are Simple's or Advanced's).
      await expect(rows(page)).not.toHaveCount(0);
      const problems = await page.evaluate(() => {
        const found: string[] = [];
        const root = document.documentElement;
        if (root.scrollWidth > innerWidth) {
          found.push(`the page is ${root.scrollWidth} wide`);
        }
        const nav = document.querySelector<HTMLElement>(
          '[data-testid="studio-navigator"]',
        )!;
        const box = nav.getBoundingClientRect();
        if (box.right > innerWidth + 0.5) found.push("navigator past the edge");
        for (const row of nav.querySelectorAll<HTMLElement>(
          '[data-testid="studio-navigator-row"]',
        )) {
          const rect = row.getBoundingClientRect();
          if (rect.height > 40) found.push(`a row wraps: ${row.textContent}`);
          if (rect.right > box.right + 0.5) found.push("a row past the panel");
        }
        const tabs = [...nav.querySelectorAll<HTMLElement>('[role="tab"]')].map(
          (tab) => tab.getBoundingClientRect().top,
        );
        if (new Set(tabs).size !== 1) found.push("the tabs are on two rows");
        // A tab's words keep a gap of TAB_ROOM px or more from each side
        // of its edge (a pill's round ends included), never touching it.
        const TAB_ROOM = 6;
        for (const tab of nav.querySelectorAll<HTMLElement>('[role="tab"]')) {
          const words =
            [...tab.querySelectorAll<HTMLElement>("span")].find((span) =>
              span.checkVisibility(),
            ) ?? tab;
          const range = document.createRange();
          range.selectNodeContents(words);
          const text = range.getBoundingClientRect();
          const edge = tab.getBoundingClientRect();
          const round = Math.min(
            parseFloat(getComputedStyle(tab).borderTopLeftRadius) || 0,
            edge.height / 2,
          );
          const room = Math.min(text.left - edge.left, edge.right - text.right);
          if (tab.scrollWidth > tab.clientWidth + 1 || room < TAB_ROOM) {
            found.push(
              `a tab's name has ${room.toFixed(1)}px to its edge: ${words.textContent?.trim()}`,
            );
          }
          // In a pill, the words also clear its round ends' curve.
          if (round > edge.height / 4 && room < round / 2) {
            found.push(
              `a tab's name is in its round end: ${words.textContent}`,
            );
          }
        }
        const bar = document.querySelector<HTMLElement>(
          '[data-testid="studio-header"] > div',
        )!;
        if (bar.scrollWidth > bar.clientWidth + 1)
          found.push("the bar overflows");
        return found;
      });
      expect(problems, `${mode}, ${width} wide`).toEqual([]);
    }
  });

  // Last in this group: the change marks its page for 10 minutes.
  test("a page an AI assistant changes is marked, and the key under the list says so", async ({
    page,
  }) => {
    await open(page, shop!);
    const key = page.getByTestId("studio-navigator-key");
    await expect(page.getByTestId("studio-navigator-key-canvas")).toHaveText(
      "On the canvas",
    );
    await expect(page.getByTestId("studio-navigator-key-changed")).toBeHidden();
    // One tool call, through the MCP server as an editor runs it.
    const server = spawn(
      process.execPath,
      [join(import.meta.dirname, "..", "src", "cli.ts"), "mcp", shop!.project],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    let written = "";
    server.stdout.on("data", (chunk: Buffer) => (written += chunk.toString()));
    server.stdin.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "edit_page",
          arguments: {
            page: "shelves/fiction.html",
            find: "<h1>Fiction</h1>",
            replace: "<h1>Fiction, new and old</h1>",
          },
        },
      }) + "\n",
    );
    await new Promise((done) => server.once("exit", done));
    expect(JSON.parse(written).result.isError).toBe(false);
    const fiction = row(page, "Fiction");
    await expect(fiction).toHaveAttribute(
      "aria-label",
      /changed by your AI assistant/,
    );
    await expect(page.getByTestId("studio-navigator-key-changed")).toHaveText(
      "Changed by your AI assistant",
    );
    await expect(key).toBeVisible();
  });
});

test.describe("a site of 1,200 pages", () => {
  let big: Studio | undefined;
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    big = await start(BIG_PORT, (project) => {
      const page = (title: string) =>
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1></body></html>`;
      mkdirSync(join(project, "src", "pages"), { recursive: true });
      writeFileSync(
        join(project, "bascik.config.ts"),
        "export default { sourcePositions: false };\n",
      );
      writeFileSync(
        join(project, "src/pages/index.html"),
        page("A Shelf of Authors"),
      );
      // Twelve shelves of a hundred authors, made-up names by number.
      for (let shelf = 1; shelf <= 12; shelf++) {
        const folder = join(project, "src/pages", `shelf-${shelf}`);
        mkdirSync(folder, { recursive: true });
        for (let n = 1; n <= 100; n++) {
          writeFileSync(
            join(folder, `author-${String(n).padStart(3, "0")}.html`),
            page(`Author ${shelf}-${n}`),
          );
        }
      }
    });
  });
  test.afterAll(async () => stop(big));

  test("the first paint has one frame; the navigator and All pages page through", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await open(page, big!);
    await expect(frames(page)).toHaveCount(1);
    const more = page.getByTestId("studio-navigator-more");
    // 1 + 1,200 pages and 12 folder rows.
    await expect(more).toHaveText("Show 100 more (100 of 1,213)");
    await expect(rows(page)).toHaveCount(100);
    await more.click();
    await expect(rows(page)).toHaveCount(200);
    await page.getByTestId("studio-navigator-find").fill("author-077");
    await expect(rows(page)).toHaveCount(12);
    await page.getByTestId("studio-navigator-find").fill("");

    await page.getByTestId("studio-navigator-all").click();
    const cards = page.getByTestId("studio-all-pages-card");
    // 24 rows a page: Home, a folder heading, 22 authors.
    await expect(page.getByTestId("studio-all-pages-note")).toHaveText(
      "1–24 of 1,213",
    );
    await expect(cards).toHaveCount(23);
    await page.getByTestId("studio-all-pages-next").click();
    await expect(page.getByTestId("studio-all-pages-note")).toHaveText(
      "25–48 of 1,213",
    );
    await expect(frames(page)).toHaveCount(1);
  });
});

// R2a (src/canvas.ts): a studio.json saved before the studio said who placed
// a frame, exactly as the old studio laid it out: a frame for every page in
// its old alphabetical order, Not found first, three to a row. Every frame
// is where the old layout put it, so the studio lays the same frames out
// again: Home first, Not found last, nothing removed.
test.describe("an old canvas", () => {
  let old: Studio | undefined;
  const pages = [
    "404.html",
    "about.html",
    "events.html",
    "index.html",
    "journal/index.html",
    "shelves/fiction.html",
  ];
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    old = await start(OLD_PORT, (project) => {
      cpSync(join(HERE, "navigator-fixture"), project, { recursive: true });
      const frames = pages.map((page, i) => ({
        id: `f${i + 1}`,
        page,
        x: (i % 3) * 1360,
        y: Math.floor(i / 3) * 960,
        width: 1280,
        height: 800,
      }));
      writeFileSync(
        join(project, "studio.json"),
        JSON.stringify({ version: 2, frames }),
      );
    });
  });
  test.afterAll(async () => stop(old));

  test("opens with Home first and Not found last, every frame kept", async ({
    page,
  }) => {
    await open(page, old!);
    await expect(frames(page)).toHaveCount(6);
    await expect(frames(page).first().locator("iframe")).toHaveAttribute(
      "title",
      "index.html",
    );
    await expect(frames(page).last().locator("iframe")).toHaveAttribute(
      "title",
      "404.html",
    );
    // Written once, as version 3: the same ids, Home at the top left.
    const saved = JSON.parse(
      readFileSync(join(old!.project, "studio.json"), "utf8"),
    );
    expect(saved.version).toBe(3);
    expect(saved.frames.map((frame: { page: string }) => frame.page)).toEqual([
      "index.html",
      "about.html",
      "events.html",
      "journal/index.html",
      "shelves/fiction.html",
      "404.html",
    ]);
    expect(saved.frames[0]).toEqual({
      id: "f4",
      page: "index.html",
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
    });
    // Reloading changes nothing.
    const text = readFileSync(join(old!.project, "studio.json"), "utf8");
    await page.reload();
    await expect(frames(page)).toHaveCount(6);
    expect(readFileSync(join(old!.project, "studio.json"), "utf8")).toBe(text);
  });
});
