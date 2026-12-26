import { expect, test, type Locator, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseSource, textHash, walk } from "../src/source.ts";
import { PROJECT_PORT } from "../playwright.config.ts";
import { choose, holdDrawings, openPages, removeFrames } from "./menu.ts";
import {
  RELOAD_TRIES,
  reloadDelay,
} from "../app/src/components/studio-canvas/ready.ts";

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const SHELF = join(PROJECT, "src", "pages", "shelf.html");
const ABOUT = join(PROJECT, "src", "pages", "about.html");
const ABOUT_HTML = readFileSync(ABOUT, "utf8").replace(/ data-mark="\d+"/, "");

const card = (title: string, author: string) =>
  `      <book-card data-bascik-prop-title="${title}" data-bascik-prop-author="${author}" />`;

const SHELF_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Staff picks</title>
  </head>
  <body>
    <main>
      <h1>Staff picks</h1>
      <p><a href="/about">About the shop</a></p>
${card("Refactoring the Monolith", "Grace Lin")}
${card("Practical Type Systems", "Ada Okafor")}
${card("Shipping Small Changes", "Sam Rivera")}
    </main>
  </body>
</html>
`;

const source = () => readFileSync(SHELF, "utf8");
const titles = () =>
  [...source().matchAll(/data-bascik-prop-title="([^"]+)"/g)].map((m) => m[1]);

const shelf = (page: Page) =>
  page
    .getByTestId("studio-frame")
    .filter({ hasText: "shelf.html" })
    .frameLocator("iframe");

const shelfFrame = (page: Page) =>
  page.getByTestId("studio-frame").filter({ hasText: "shelf.html" });

/**
 * Click an element in the frame until the inspector shows it. Every save
 * reloads the frame, and its page is drawn a few milliseconds before the
 * studio's script runs in it (dev scripts load last): a click in that moment
 * selects nothing, so it is made again, as a person would.
 */
const selectCard = async (page: Page, author: string, title: string) => {
  await expect(async () => {
    await shelf(page).getByText(author).first().click();
    await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
      title,
      { timeout: 2000 },
    );
  }).toPass({ timeout: 15_000 });
};

/** Wait until the frame shows the file as it is now, not as it was, and its
 * page answers a click: every save loads it again, and until the studio's
 * script runs in it the frame takes no pointer. */
const drawn = async (page: Page) => {
  await showsFile(page);
  await expect(shelfFrame(page)).not.toHaveAttribute("data-waiting");
};

/** Wait until the frame shows the file as it is now, ready or not: drawn from
 * this version of it, as its page says, and with what it holds. */
const showsFile = async (page: Page) => {
  await expect(
    shelf(page).locator("[data-bascik-source-hashes]"),
  ).toHaveAttribute(
    "data-bascik-source-hashes",
    new RegExp(`"src/pages/shelf\\.html":"${textHash(source())}`),
  );
  await expect(shelf(page).locator("main")).toHaveAttribute(
    "data-bascik-at",
    "src/pages/shelf.html:8:5",
  );
  await expect(shelf(page).getByTestId("book-card").locator("h2")).toHaveText(
    [...walk(parseSource(source()))]
      .filter((element) => element.tag === "book-card")
      .map(
        (element) =>
          element.attributes.find(
            (attribute) => attribute.name === "data-bascik-prop-title",
          )?.value ?? "Untitled",
      ),
  );
  // And main's children, one per element the file writes there: a page
  // still showing a card an earlier test added (and the reload yet to come)
  // is not the file as it is now.
  const main = [...walk(parseSource(source()))].find(
    (element) => element.tag === "main",
  );
  await expect(shelf(page).locator("main > *")).toHaveCount(
    main?.children.length ?? 0,
  );
  // And its heading's words, which a test may have typed over.
  const words = /<h1>([^<]*)<\/h1>/.exec(source())?.[1] ?? "";
  await expect(shelf(page).getByRole("heading", { level: 1 })).toHaveText(
    words.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"),
  );
};

// Each test starts from the same page, with nothing selected.
test.beforeEach(async ({ page }) => {
  if (!existsSync(SHELF) || source() !== SHELF_HTML)
    writeFileSync(SHELF, SHELF_HTML);
  // The dev server hears of files in the order they were written. Once it
  // gives another page as written after this one, it has heard of every write
  // to it, the last test's too, and none loads the page again under a click.
  const mark = `data-mark="${Date.now()}"`;
  writeFileSync(ABOUT, ABOUT_HTML.replace("<html", `<html ${mark}`));
  await expect
    .poll(async () =>
      (await fetch(`http://localhost:${PROJECT_PORT}/about`)).text(),
    )
    .toContain(mark);
  // The page this spec writes is opened, as the navigator opens it.
  await openPages(page, "shelf.html");
  await page.goto("/");
  await drawn(page);
});
test.afterAll(() => {
  rmSync(SHELF, { force: true });
  writeFileSync(ABOUT, ABOUT_HTML);
});

test("clicking text selects it, and editing it changes the page's file", async ({
  page,
}) => {
  await shelf(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  await expect(page.getByTestId("studio-inspector-where")).toHaveText(
    "src/pages/shelf.html, line 9",
  );
  const text = page.getByTestId("studio-inspector-text");
  await expect(text).toHaveValue("Staff picks");
  await text.fill("Staff picks & <rereads>");
  await text.blur();
  await expect(shelf(page).getByRole("heading", { level: 1 })).toHaveText(
    "Staff picks & <rereads>",
  );
  expect(source()).toContain("<h1>Staff picks &amp; &lt;rereads&gt;</h1>");
  // Nothing else in the file changed.
  expect(
    source().replace("Staff picks &amp; &lt;rereads&gt;", "Staff picks"),
  ).toBe(SHELF_HTML);
  // The selection followed the element through the redraw.
  await expect(text).toHaveValue("Staff picks & <rereads>");
});

test("selected text is typed over on the page: Enter and Escape keep it in the file, and Undo puts it back", async ({
  page,
}) => {
  const heading = shelf(page).getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("Staff picks");
  await heading.click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Staff picks",
  );
  // A second click types where it lands; the page's words, nothing else.
  await heading.click();
  await expect(heading).toHaveAttribute("contenteditable", "plaintext-only");
  await heading.press("ControlOrMeta+a");
  await heading.pressSequentially("Our <favorite> picks");
  await heading.press("Enter");
  await expect.poll(source).toContain("<h1>Our &lt;favorite&gt; picks</h1>");
  expect(source().replace("Our &lt;favorite&gt; picks", "Staff picks")).toBe(
    SHELF_HTML,
  );
  await drawn(page);

  // Escape keeps them too: a change made by mistake is one Undo away.
  const typed = shelf(page).getByRole("heading", { level: 1 });
  await typed.click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Our <favorite> picks",
  );
  await typed.click();
  await typed.press("End");
  await typed.pressSequentially(" again");
  await typed.press("Escape");
  await expect(typed).not.toHaveAttribute("contenteditable");
  await expect
    .poll(source)
    .toContain("<h1>Our &lt;favorite&gt; picks again</h1>");
  await drawn(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(source).toContain("<h1>Our &lt;favorite&gt; picks</h1>");
  await drawn(page);

  // The right-click menu offers it too.
  await typed.click({ button: "right" });
  await page.getByTestId("studio-context-edit-text").click();
  await expect(typed).toHaveAttribute("contenteditable", "plaintext-only");
  await typed.press("Escape");
});

test("typed words are saved when Select goes off mid-typing, and the page's own keys never see them", async ({
  page,
}) => {
  const heading = shelf(page).getByRole("heading", { level: 1 });
  await heading.click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Staff picks",
  );
  // The page's own shortcuts: none fire while the person types.
  await heading.evaluate(() => {
    (window as unknown as { keys: number }).keys = 0;
    document.addEventListener("keydown", () => {
      (window as unknown as { keys: number }).keys += 1;
    });
  });
  await heading.click();
  await expect(heading).toHaveAttribute("contenteditable", "plaintext-only");
  await heading.press("End");
  await heading.pressSequentially(" today");
  await expect(shelfFrame(page)).toHaveAttribute("data-typing", "");
  expect(
    await heading.evaluate(() => (window as unknown as { keys: number }).keys),
  ).toBe(0);
  // Select goes off before the words arrive: they are still saved, at the
  // version the element was read at.
  await choose(page, "edit", "click-to-edit");
  await expect.poll(source).toContain("<h1>Staff picks today</h1>");
  await choose(page, "edit", "click-to-edit");
  await drawn(page);
});

test("closing the studio while words are being typed on the page asks first", async ({
  page,
}) => {
  const heading = shelf(page).getByRole("heading", { level: 1 });
  await heading.click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Staff picks",
  );
  await heading.click();
  await expect(heading).toHaveAttribute("contenteditable", "plaintext-only");
  await heading.pressSequentially(" now");
  // The canvas knows the words are being typed (the frame says so).
  await expect(shelfFrame(page)).toHaveAttribute("data-typing", "");
  const asked = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
});

test("a typed save the file refuses shows the file's words again, with why", async ({
  page,
}) => {
  await page.route("**/api/element", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 409,
          json: { error: "shelf.html changed since it was read." },
        })
      : route.fallback(),
  );
  const heading = shelf(page).getByRole("heading", { level: 1 });
  await heading.click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Staff picks",
  );
  await heading.click();
  await heading.press("ControlOrMeta+a");
  await heading.pressSequentially("Never saved");
  await heading.press("Enter");
  await expect(page.getByTestId("studio-canvas-status")).toContainText(
    "changed since it was read",
  );
  // The frame loaded its page again: the file's words, not the typed ones.
  await expect(shelf(page).getByRole("heading", { level: 1 })).toHaveText(
    "Staff picks",
  );
  expect(source()).toBe(SHELF_HTML);
});

test("words over 10,000 characters are not saved, and the note says so", async ({
  page,
}) => {
  const heading = shelf(page).getByRole("heading", { level: 1 });
  await heading.click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Staff picks",
  );
  await heading.click();
  await expect(heading).toHaveAttribute("contenteditable", "plaintext-only");
  await heading.evaluate((element) => {
    element.textContent = "a".repeat(10_001);
  });
  await heading.press("Enter");
  await expect(page.getByTestId("studio-canvas-status")).toContainText(
    "over 10,000 characters",
  );
  await expect(heading).toHaveText("Staff picks");
  expect(source()).toBe(SHELF_HTML);
});

test("a card's author typed on the page changes that card only", async ({
  page,
}) => {
  // The line is in the card's template, its words on this card's tag.
  const title = shelf(page).getByText("Ada Okafor");
  await title.dblclick();
  await expect(page.getByTestId("studio-inspector-heading")).not.toHaveText(
    "<book-card>",
  );
  await expect(title).toHaveAttribute("contenteditable", "plaintext-only");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Bea Holm");
  await page.keyboard.press("Enter");
  await expect.poll(source).toBe(SHELF_HTML.replace("Ada Okafor", "Bea Holm"));
});

test("a component's tag is selected with one click and its props are edited", async ({
  page,
}) => {
  await shelf(page).getByText("Ada Okafor").click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<book-card>",
  );
  const title = page.getByTestId("studio-inspector-title");
  await expect(title).toHaveValue("Practical Type Systems");
  await title.fill("Types in Practice");
  await title.press("Enter");
  await expect(shelf(page).getByText("Types in Practice")).toBeVisible();
  expect(titles()).toEqual([
    "Refactoring the Monolith",
    "Types in Practice",
    "Shipping Small Changes",
  ]);
});

test("a double click selects inside the component, in the component's file", async ({
  page,
}) => {
  await shelf(page).getByText("Grace Lin").dblclick();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<p>");
  await expect(page.getByTestId("studio-inspector-where")).toContainText(
    "src/components/book-card/book-card.html",
  );
  // The path leads back out to the tag written in the page, named after
  // its component.
  const steps = page.getByTestId("studio-inspector-step");
  await expect(steps).toContainText(["book-card", "article", "p"]);
  await expect(steps.filter({ hasText: "component" })).toHaveCount(0);
  await steps.filter({ hasText: /^book-card$/ }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<book-card>",
  );
  await expect(page.getByTestId("studio-inspector-where")).toContainText(
    "src/pages/shelf.html",
  );
});

test("component roots distinguish template and usage, and a shared component folder is edited like any other", async ({
  page,
}) => {
  const first = shelf(page)
    .getByTestId("book-card")
    .filter({ hasText: "Grace Lin" });
  await expect(first).toHaveAttribute(
    "data-bascik-at",
    /^src\/components\/book-card\/book-card\.html:\d+:\d+$/,
  );
  await expect(first).toHaveAttribute(
    "data-bascik-used-at",
    "src/pages/shelf.html:11:7",
  );
  // The fixture's config names ../shared-components, outside the project.
  const file = join(PROJECT, "..", "shared-components", "shared-card.html");
  const before = readFileSync(file, "utf8");
  const html = SHELF_HTML.replace(
    "</main>",
    '<shared-card data-bascik-prop-title="Shared books" /></main>',
  );
  try {
    writeFileSync(SHELF, html);
    const shared = shelf(page).getByTestId("shared-card");
    await expect(shared.locator("h2")).toHaveText("Shared books");
    await expect(shared).toHaveAttribute(
      "data-bascik-at",
      /^\.\.\/shared-components\/shared-card\.html:\d+:\d+$/,
    );
    await shared.click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<shared-card>",
    );
    await expect(page.getByTestId("studio-inspector-shared")).toBeHidden();
    await shared.getByText("From the shared folder").dblclick();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<p>",
    );
    await expect(page.getByTestId("studio-inspector-where")).toContainText(
      "../shared-components/shared-card.html",
    );
    await expect(page.getByTestId("studio-inspector-shared")).toHaveText(
      "Shared: other sites that use this folder change too.",
      { useInnerText: true },
    );
    const text = page.getByTestId("studio-inspector-text");
    await text.fill("From every site's shelf");
    await text.blur();
    await expect(shared.locator("p")).toHaveText("From every site's shelf");
    expect(readFileSync(file, "utf8")).toBe(
      before.replace("From the shared folder", "From every site's shelf"),
    );
    // The page that uses it did not change.
    expect(source()).toBe(html);
  } finally {
    writeFileSync(file, before);
    // Wait for the page to show the component as restored: the reload that
    // write causes lands here, not in the middle of the next test's click.
    await expect(
      shelf(page).getByTestId("shared-card").locator("p"),
    ).toHaveText("From the shared folder");
  }
});

test("a page's element takes no style: the panel points to components", async ({
  page,
}) => {
  await shelf(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-style-where")).toHaveText(
    "Styles live in components. Make a component of this markup below, then double-click into it to style it.",
  );
  await expect(page.getByTestId("studio-inspector-extract")).toBeVisible();
  await expect(page.getByTestId("studio-inspector-color")).toHaveCount(0);

  await shelf(page).getByText("Ada Okafor").click();
  await expect(page.getByTestId("studio-inspector-style-where")).toHaveText(
    "Styles live in the component. Double-click to edit the component's styles, or pick a variant for this one.",
  );
  await expect(page.getByTestId("studio-inspector-color")).toHaveCount(0);

  // Asked directly, the server refuses too, and the file is not touched.
  const selected = () =>
    JSON.parse(
      readFileSync(
        join(PROJECT, ".bascik", "studio", "selection.json"),
        "utf8",
      ),
    ) as { at: string; version: string };
  await expect.poll(() => selected().at).toBe("src/pages/shelf.html:12:7");
  const selection = selected();
  const response = await page.request.post("/api/element", {
    data: {
      at: selection.at,
      version: selection.version,
      op: "style",
      property: "color",
      value: "red",
    },
  });
  expect(response.status()).toBe(400);
  expect((await response.json()).error).toMatch(/^Styles live in components/);
  expect(source()).toBe(SHELF_HTML);
});

test("a style inside a component is written once, in the component, for every use", async ({
  page,
}) => {
  const file = join(
    PROJECT,
    "src",
    "components",
    "book-card",
    "book-card.html",
  );
  const before = readFileSync(file, "utf8");
  try {
    await shelf(page).getByText("Grace Lin").dblclick();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<p>",
    );
    await expect(
      page.getByTestId("studio-inspector-style-where"),
    ).toContainText("every place it is used");
    // What the component's rule already says is shown.
    const color = page.getByTestId("studio-inspector-color");
    await expect(color).toHaveValue("#6b6862");
    await color.fill("rgb(180, 81, 44)");
    await color.press("Enter");
    for (const author of ["Grace Lin", "Ada Okafor", "Sam Rivera"]) {
      await expect(shelf(page).getByText(author)).toHaveCSS(
        "color",
        "rgb(180, 81, 44)",
      );
    }
    expect(readFileSync(file, "utf8")).toBe(
      before.replace("color: #6b6862;", "color: rgb(180, 81, 44);"),
    );
    expect(readFileSync(file, "utf8")).not.toContain("style=");
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<p>",
    );
    await expect(color).toHaveValue("rgb(180, 81, 44)");
  } finally {
    writeFileSync(file, before);
  }
});

test("plain markup on a page becomes a component with its text as a prop", async ({
  page,
}) => {
  const folder = join(PROJECT, "src", "components", "shelf-title");
  try {
    await shelf(page).getByRole("heading", { level: 1 }).click();
    // A name that is taken is refused, and stays to be changed.
    const name = page.getByTestId("studio-inspector-extract-name");
    await name.fill("book-card");
    await name.press("Enter");
    await expect(page.getByTestId("studio-inspector-note")).toHaveText(
      "There is already a component <book-card>.",
    );
    await expect(name).toHaveValue("book-card");
    await name.fill("shelf-title");
    await page.getByTestId("studio-inspector-extract-make").click();
    // The selection is now the component's tag, with the text as a prop.
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<shelf-title>",
    );
    await expect(page.getByTestId("studio-inspector-extract")).toBeHidden();
    expect(source()).toContain(
      '<shelf-title data-bascik-prop-title="Staff picks" />',
    );
    expect(readFileSync(join(folder, "shelf-title.html"), "utf8")).toBe(
      '<h1 data-testid="shelf-title" data-bascik-prop-title>Staff picks</h1>\n',
    );
    // The page draws the same, now through the component, and the prop edits it.
    await expect(shelf(page).getByTestId("shelf-title")).toHaveText(
      "Staff picks",
    );
    const prop = page.getByTestId("studio-inspector-title");
    await prop.fill("This week");
    await prop.press("Enter");
    await expect(shelf(page).getByTestId("shelf-title")).toHaveText(
      "This week",
    );
  } finally {
    writeFileSync(SHELF, SHELF_HTML);
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a component is added after the selection, and its props are offered with their defaults", async ({
  page,
}) => {
  await shelf(page).getByText("Sam Rivera").click();
  await page
    .getByTestId("studio-inspector-insert-name")
    .selectOption("book-card");
  await page.getByTestId("studio-inspector-insert-add").click();
  await expect(shelf(page).getByTestId("book-card")).toHaveCount(4);
  expect(source()).toContain(
    `${card("Shipping Small Changes", "Sam Rivera")}\n      <book-card />\n`,
  );
  await drawn(page);
  // The new one shows the component's defaults, and offers its props.
  const added = shelf(page).getByTestId("book-card").nth(3);
  await expect(added).toContainText("Untitled");
  await added.click();
  const title = page.getByTestId("studio-inspector-title");
  await expect(title).toHaveValue("");
  await expect(title).toHaveAttribute("placeholder", "Untitled");
  await title.fill("A Fourth Book");
  await title.press("Enter");
  await expect(added).toContainText("A Fourth Book");
  expect(source()).toContain(
    '<book-card data-bascik-prop-title="A Fourth Book" />',
  );
  // An emptied prop is taken off the tag: the default shows again.
  await expect(title).toHaveValue("A Fourth Book");
  await title.fill("");
  await title.press("Enter");
  await expect(added).toContainText("Untitled");
  expect(source()).toContain("      <book-card />\n");
});

/** A slow server: each change and each reading of an element takes a while. */
const slow = async (page: Page) => {
  const asked: string[] = [];
  await page.route("**/api/element*", async (route) => {
    asked.push(route.request().method());
    await new Promise((done) => setTimeout(done, 400));
    await route.continue();
  });
  return asked;
};

/** Hold every change, or every reading, of an element (or of another
 * address) until released. */
const hold = async (
  page: Page,
  method: "POST" | "GET",
  address: string | RegExp = "**/api/element*",
) => {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(address, async (route) => {
    if (route.request().method() === method) await held;
    await route.continue();
  });
  return () => release();
};

const GRACE = card("Refactoring the Monolith", "Grace Lin") + "\n";
const ADA = card("Practical Type Systems", "Ada Okafor") + "\n";
const SAM = card("Shipping Small Changes", "Sam Rivera") + "\n";
const without = (line: string) => SHELF_HTML.replace(line, "");

test("a quick second move is made too, during the save and during the reading after it", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const asked = await slow(page);
  const ahead = page.getByTestId("studio-inspector-move-ahead");
  // Clicked while the first move is being saved.
  await ahead.click();
  await ahead.click();
  await expect
    .poll(source)
    .toBe(SHELF_HTML.replace(GRACE + ADA + SAM, ADA + SAM + GRACE));
  await expect(ahead).toBeDisabled();
  // Clicked while the moved element is being read again.
  const back = page.getByTestId("studio-inspector-move-back");
  asked.length = 0;
  await back.click();
  await expect.poll(() => asked.join(" ")).toContain("POST GET");
  await back.click();
  await expect.poll(source).toBe(SHELF_HTML);
});

test("a quick second change of an element that stays in place is made too", async ({
  page,
}) => {
  await selectCard(page, "Sam Rivera", "Shipping Small Changes");
  await slow(page);
  const duplicate = page.getByTestId("studio-inspector-duplicate");
  await duplicate.click();
  await duplicate.click();
  await expect.poll(source).toBe(SHELF_HTML.replace(SAM, SAM + SAM + SAM));
  // Typed words are saved by the click on Duplicate, which then waits.
  await drawn(page);
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  await page.getByTestId("studio-inspector-title").fill("A New Title");
  await duplicate.click();
  const renamed = card("A New Title", "Grace Lin") + "\n";
  await expect
    .poll(source)
    .toBe(
      SHELF_HTML.replace(SAM, SAM + SAM + SAM).replace(
        GRACE,
        renamed + renamed,
      ),
    );
});

test("a double click on Delete deletes one element and says nothing is wrong", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const asked = await slow(page);
  const remove = page.getByTestId("studio-inspector-remove");
  await remove.click();
  await remove.click();
  await expect.poll(source).toBe(without(GRACE));
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  // Long enough for a second one to be sent and answered.
  await page.waitForTimeout(1500);
  expect(asked.filter((method) => method === "POST")).toHaveLength(1);
  await expect(page.getByTestId("studio-inspector-note")).toHaveText("");
  expect(source()).toBe(without(GRACE));
});

test("a change still waiting when another element is selected is made to its own element", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const release = await hold(page, "POST");
  await page.getByTestId("studio-inspector-move-ahead").click();
  await page.getByTestId("studio-inspector-remove").click();
  await shelf(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  release();
  await expect.poll(source).toBe(without(GRACE));
});

test("a button used while the next element is being read changes the one the panel shows", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const release = await hold(page, "GET");
  const asked = page.waitForRequest(/\/api\/element\?/);
  await shelf(page).getByText("Sam Rivera").click();
  await asked;
  await page.getByTestId("studio-inspector-remove").click();
  release();
  await expect.poll(source).toBe(without(GRACE));
});

test("Delete from the menu is not made to an element selected while the first was read", async ({
  page,
}) => {
  await drawn(page);
  const release = await hold(page, "GET");
  await shelf(page).getByText("Grace Lin").click({ button: "right" });
  await page
    .getByTestId("studio-context-menu")
    .getByRole("menuitem", { name: "Delete" })
    .click();
  await shelf(page).getByText("Sam Rivera").click();
  release();
  await expect(page.getByTestId("studio-inspector-note")).toHaveText(
    "The change was not made: another element was selected first.",
  );
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Shipping Small Changes",
  );
  expect(source()).toBe(SHELF_HTML);
});

/** Move the Grace Lin card down, and hold the answer until released: the
 * Ada Okafor card is then drawn where the moved one was. */
const moveWithLateAnswer = async (page: Page) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  let first = true;
  await page.route("**/api/element", async (route) => {
    const response = await route.fetch();
    if (first) {
      first = false;
      await held;
    }
    await route.fulfill({ response });
  });
  await page.getByTestId("studio-inspector-move-ahead").click();
  await expect.poll(source).toBe(SHELF_HTML.replace(GRACE + ADA, ADA + GRACE));
  await drawn(page);
  return () => release();
};

test("a late answer does not take the selection from the element now in that place", async ({
  page,
}) => {
  const release = await moveWithLateAnswer(page);
  await selectCard(page, "Ada Okafor", "Practical Type Systems");
  const answered = page.waitForResponse("**/api/element");
  release();
  await answered;
  // Long enough for the panel to be drawn for another element.
  await page.waitForTimeout(700);
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Practical Type Systems",
  );
  await page.getByTestId("studio-inspector-remove").click();
  await expect.poll(source).toBe(without(ADA));
});

test("the Delete key never deletes the element that was in that place before", async ({
  page,
}) => {
  const release = await moveWithLateAnswer(page);
  const read = await hold(page, "GET");
  const asked = page.waitForRequest(/\/api\/element\?/);
  await expect(async () => {
    await shelf(page).getByText("Ada Okafor").click();
    await asked;
  }).toPass({ timeout: 10_000 });
  await page.keyboard.press("Delete");
  release();
  read();
  await page.waitForTimeout(1500);
  // Ada's was asked for; the moved card is never the one that goes.
  expect(source()).toContain("Grace Lin");
  expect([
    without(ADA),
    SHELF_HTML.replace(GRACE + ADA, ADA + GRACE),
  ]).toContain(source());
});

test("Delete right after a twin was moved says why it was not made", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  await page.getByTestId("studio-inspector-duplicate").click();
  await expect(shelf(page).getByTestId("book-card")).toHaveCount(4);
  await drawn(page);
  // The second of the two, which then moves past another card.
  const where = page.getByTestId("studio-inspector-where");
  await expect(async () => {
    await shelf(page).getByText("Grace Lin").nth(1).click();
    await expect(where).toHaveText("src/pages/shelf.html, line 12", {
      timeout: 2000,
    });
  }).toPass({ timeout: 15_000 });
  await slow(page);
  await page.getByTestId("studio-inspector-move-ahead").click();
  await page.getByTestId("studio-inspector-remove").click();
  // Which of the two it now is cannot be told, so none is deleted.
  await expect(page.getByTestId("studio-inspector-note")).toHaveText(
    "The last change was not made. Select the element again, then try once more.",
  );
  expect(source()).toBe(SHELF_HTML.replace(GRACE + ADA, GRACE + ADA + GRACE));
});

test("why a change was not made stays until the element is selected again", async ({
  page,
}) => {
  await selectCard(page, "Sam Rivera", "Shipping Small Changes");
  const note = page.getByTestId("studio-inspector-note");
  await page.route("**/api/element", (route) =>
    route.fulfill({
      status: 409,
      json: { error: "The file changed. Select the element again." },
    }),
  );
  await page.getByTestId("studio-inspector-duplicate").click();
  await expect(note).toHaveText("The file changed. Select the element again.");
  await shelf(page).getByText("Sam Rivera").click();
  await expect(note).toHaveText("");
});

test("Move up, Move down, Duplicate and Delete change the order in the file, and say where the element goes", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const back = page.getByTestId("studio-inspector-move-back");
  const ahead = page.getByTestId("studio-inspector-move-ahead");
  // The cards sit in a column, so the moves read up and down.
  await expect(back).toHaveAccessibleName("Move up");
  await expect(ahead).toHaveAccessibleName("Move down");
  await ahead.click();
  await expect
    .poll(titles)
    .toEqual([
      "Practical Type Systems",
      "Refactoring the Monolith",
      "Shipping Small Changes",
    ]);
  // The same element is still selected, so Move up undoes it.
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Refactoring the Monolith",
  );
  await back.click();
  await expect.poll(source).toBe(SHELF_HTML);

  // The heading is the first element in <main>: Move up is off, and says why.
  // Clicked again when the moves' reload took the click (see selectCard).
  await drawn(page);
  await expect(async () => {
    await shelf(page).getByRole("heading", { level: 1 }).click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<h1>",
      { timeout: 2000 },
    );
  }).toPass({ timeout: 15_000 });
  await expect(back).toBeDisabled();
  await expect(back).toHaveAttribute("title", "It is already the first.");
  await expect(ahead).toBeEnabled();
  expect(source()).toBe(SHELF_HTML);

  await selectCard(page, "Sam Rivera", "Shipping Small Changes");
  await expect(ahead).toBeDisabled();
  await page.getByTestId("studio-inspector-duplicate").click();
  await expect(shelf(page).getByTestId("book-card")).toHaveCount(4);
  await drawn(page);
  await selectCard(page, "Sam Rivera", "Shipping Small Changes");
  await expect(
    page.getByTestId("studio-inspector-remove"),
  ).toHaveAccessibleName("Delete");
  await page.getByTestId("studio-inspector-remove").click();
  await expect(shelf(page).getByTestId("book-card")).toHaveCount(3);
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  await expect.poll(source).toBe(SHELF_HTML);
});

test("right-click opens a menu on the element with what can be done to it, from the keyboard too", async ({
  page,
}) => {
  await shelf(page).getByText("Ada Okafor").click({ button: "right" });
  const menu = page.getByTestId("studio-context-menu");
  await expect(menu).toBeVisible();
  // It selected the element under the pointer.
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<book-card>",
  );
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Edit in the inspector",
    /Edit inside <book-card>/,
    /Open <book-card>.s source/,
    /View source/,
    /Move up/,
    /Move down/,
    "Add a component after",
    /Duplicate/,
    /Delete/,
  ]);
  // The menu stays inside the window.
  const inside = await menu.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return (
      box.left >= 0 &&
      box.top >= 0 &&
      box.right <= innerWidth &&
      box.bottom <= innerHeight
    );
  });
  expect(inside).toBe(true);
  // Arrow keys walk it; Escape closes it.
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByTestId("studio-context-inside")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // An item does what it says: Move down changes the file.
  await shelf(page).getByText("Ada Okafor").click({ button: "right" });
  await menu.getByTestId("studio-context-move-ahead").click();
  await expect(menu).toBeHidden();
  await expect
    .poll(titles)
    .toEqual([
      "Refactoring the Monolith",
      "Shipping Small Changes",
      "Practical Type Systems",
    ]);
  // The moved page first: the one before the move reads as the file will be.
  await drawn(page);
  writeFileSync(SHELF, SHELF_HTML);
  await drawn(page);

  // Edit inside selects the component's own root, in its own file.
  await shelf(page).getByText("Ada Okafor").click({ button: "right" });
  await menu.getByTestId("studio-context-inside").click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<article>",
  );
  await expect(page.getByTestId("studio-inspector-where")).toContainText(
    "src/components/book-card/book-card.html",
  );
});

/** Load the frame's page again, as every save does, and hold the studio's
 * script in it: the page is drawn, and not ready, until released. */
const reloadHeld = async (page: Page) => {
  const release = await hold(page, "GET", "**/in-frame.js*");
  const asked = page.waitForRequest(/\/in-frame\.js/);
  await shelf(page)
    .locator("main")
    .evaluate(() => location.reload());
  await asked;
  await showsFile(page);
  return release;
};

test("a page being drawn again takes no click until the studio's script runs in it", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const release = await reloadHeld(page);
  await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
  // A click on a link now would leave the page being edited.
  const link = shelf(page).getByRole("link", { name: "About the shop" });
  const box = (await link.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  // It is said, and Delete does not act on what was selected before.
  const status = page.getByTestId("studio-canvas-status");
  await expect(status).toHaveText(
    "That page was still loading, so nothing was selected. Click it again.",
  );
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  await page.keyboard.press("Delete");
  // A right click is said to be lost, too.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {
    button: "right",
  });
  await expect(status).toHaveText(STILL_LOADING);
  release();
  await drawn(page);
  // Ready again: a right click opens the menu.
  await shelf(page).getByText("Ada Okafor").click({ button: "right" });
  await expect(status).toHaveText("");
  expect(source()).toBe(SHELF_HTML);
  await expect(page.getByTestId("studio-context-menu")).toBeVisible();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Practical Type Systems",
  );
});

test("a click made just as a page loads again is never lost: it selects, or it is said to click again", async ({
  page,
}) => {
  // Whether the frame still took the pointer when its page left it: then a
  // click goes to no page at all, and nobody hears of it.
  await page.addInitScript(() => {
    const noted = window as unknown as { left: boolean[] };
    noted.left = [];
    addEventListener("message", ({ data, origin }) => {
      if (data?.type !== "leaving") return;
      // By its address: a page that is gone names no window.
      const view = [...document.querySelectorAll("iframe")].find(
        (each) => new URL(each.src).origin === origin,
      )!;
      noted.left.push(getComputedStyle(view).pointerEvents !== "none");
    });
  });
  await page.reload();
  await drawn(page);
  const status = page.getByTestId("studio-canvas-status");
  const heading = page.getByTestId("studio-inspector-heading");
  for (let wait = 0; wait <= 40; wait += 4) {
    await selectCard(page, "Ada Okafor", "Practical Type Systems");
    const words = (await linkIn(page).boundingBox())!;
    await page.mouse.move(words.x + 5, words.y + words.height / 2);
    await shelf(page)
      .locator("main")
      .evaluate(() => void setTimeout(() => location.reload()));
    await page.waitForTimeout(wait);
    await page.mouse.down();
    await page.mouse.up();
    await expect
      .poll(async () =>
        (await status.innerText()) === STILL_LOADING
          ? "said"
          : await heading.innerText(),
      )
      .toMatch(/^(said|<a>)$/);
    await drawn(page);
  }
  const left = await page.evaluate(
    () => (window as unknown as { left: boolean[] }).left,
  );
  expect(left.length).toBeGreaterThan(5);
  expect(left).not.toContain(true);
});

test("a click on a page that is about to load again is made there, a double click too, and it loads after it", async ({
  page,
}) => {
  await selectCard(page, "Ada Okafor", "Practical Type Systems");
  const drawAgain = await holdDrawings(page);
  const main = shelf(page).locator("main");
  await main.evaluate((main) => {
    main.dataset.old = "";
    location.reload();
  });
  const aboutToGo = () =>
    expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
  await aboutToGo();
  const at = async (words: string) => {
    const box = (await shelf(page).getByText(words).boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  };
  const heading = page.getByTestId("studio-inspector-heading");
  await page.mouse.click(...(await at("About the shop")));
  await expect(heading).toHaveText("<a>");
  await aboutToGo();
  await page.mouse.dblclick(...(await at("Grace Lin")));
  await expect(heading).toHaveText("<p>");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText("");
  await expect(main).toHaveAttribute("data-old", "");
  await drawAgain();
  // The double click opened the words: the page stays until they are left.
  await page.keyboard.press("Escape");
  await expect(main).not.toHaveAttribute("data-old");
  await drawn(page);
  await expect(heading).toHaveText("<p>");
});

test("a right click on a page that is about to load again opens the menu there, which stays as it loads", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const drawAgain = await holdDrawings(page);
  const main = shelf(page).locator("main");
  await main.evaluate((main) => {
    main.dataset.old = "";
    location.reload();
  });
  await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
  const ada = (await shelf(page).getByText("Ada Okafor").boundingBox())!;
  // The browser's own menu does not open over the studio's.
  await page.evaluate(() =>
    document.addEventListener("contextmenu", (event) => {
      document.body.dataset.browserMenu = String(!event.defaultPrevented);
    }),
  );
  await page.mouse.click(ada.x + ada.width / 2, ada.y + ada.height / 2, {
    button: "right",
  });
  const menu = page.getByTestId("studio-context-menu");
  await expect(menu).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute(
    "data-browser-menu",
    "false",
  );
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Practical Type Systems",
  );
  await expect(page.getByTestId("studio-canvas-status")).toHaveText("");
  await expect(main).toHaveAttribute("data-old", "");
  await drawAgain();
  await expect(main).not.toHaveAttribute("data-old");
  await drawn(page);
  await menu.getByTestId("studio-context-delete").click();
  await expect.poll(source).toBe(without(ADA));
});

test("a right press on a page that is about to load again says and changes nothing where the menu comes at the release", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const drawAgain = await holdDrawings(page);
  await shelf(page)
    .locator("main")
    .evaluate(() => location.reload());
  await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
  const ada = (await shelf(page).getByText("Ada Okafor").boundingBox())!;
  // Windows sends `contextmenu` at the release, macOS and Linux with the
  // press: sent one by one here, so it is the same test on each.
  const send = (type: string) =>
    shelfFrame(page).evaluate(
      (frame, { type, x, y }) => {
        const at = { button: 2, clientX: x, clientY: y };
        frame.dispatchEvent(new MouseEvent(type, { bubbles: true, ...at }));
      },
      { type, x: ada.x + ada.width / 2, y: ada.y + ada.height / 2 },
    );
  const chosen = page.getByTestId("studio-inspector-title");
  await send("mousedown");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText("");
  await expect(chosen).toHaveValue("Refactoring the Monolith");
  await send("contextmenu");
  await expect(page.getByTestId("studio-context-menu")).toBeVisible();
  await expect(chosen).toHaveValue("Practical Type Systems");
  await drawAgain();
  await drawn(page);
});

test("an open right-click menu stays while its page is drawn again, and its items still work", async ({
  page,
}) => {
  const menu = page.getByTestId("studio-context-menu");
  await shelf(page).getByText("Ada Okafor").click({ button: "right" });
  await expect(menu).toBeVisible();
  const release = await reloadHeld(page);
  await expect(menu).toBeVisible();
  // Chosen while the page cannot hear it: done once it can.
  await menu.getByTestId("studio-context-inside").click();
  release();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<article>",
  );
});

/** From here on the page stays as it was drawn when its file changes, as in
 * the moment before every redraw. */
const staysAsDrawn = async (page: Page) => {
  await page.route("**/bascik-live-reload*", (route) => route.abort());
  await page.reload();
  await drawn(page);
};

test("a right-click menu's item is refused when another element now has the place it was opened on", async ({
  page,
}) => {
  const menu = page.getByTestId("studio-context-menu");
  const stale = "That was not done: the page has changed";
  await shelf(page).getByText("Ada Okafor").click({ button: "right" });
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Practical Type Systems",
  );
  // The file changes, and its page is drawn again, under the open menu: the
  // Grace Lin card is now where the Ada Okafor card was.
  const swapped = SHELF_HTML.replace(GRACE + ADA, ADA + GRACE);
  writeFileSync(SHELF, swapped);
  await drawn(page);
  await menu.getByTestId("studio-context-inside").click();
  await expect(page.getByTestId("studio-canvas-status")).toContainText(stale);
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<book-card>",
  );

  // And when the file changed before the menu was opened, on a page that has
  // not been drawn again: the file's element there is not the one clicked.
  await staysAsDrawn(page);
  writeFileSync(SHELF, SHELF_HTML);
  await shelf(page).getByText("Grace Lin").click({ button: "right" });
  await menu.getByTestId("studio-context-delete").click();
  await expect(page.getByTestId("studio-inspector-note")).toContainText(
    `That was not done. ${CHANGED}`,
  );
  expect(source()).toBe(SHELF_HTML);
});

test("a right-click menu closes when another element is selected, so its items never act on that one", async ({
  page,
}) => {
  await shelf(page).getByText("Ada Okafor").click({ button: "right" });
  const menu = page.getByTestId("studio-context-menu");
  await expect(menu).toBeVisible();
  // As a list in the panel does, its answer from the page coming late.
  await page.evaluate(
    (detail) =>
      document.dispatchEvent(new CustomEvent("studio:select", { detail })),
    {
      frame: await shelfFrame(page).getAttribute("data-frame"),
      at: "src/pages/shelf.html:9:7",
    },
  );
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  await expect(menu).toBeHidden();
});

test("Edit inside chosen while the page loads is refused when another element has the place once it is drawn", async ({
  page,
}) => {
  await shelf(page).getByText("Ada Okafor").click({ button: "right" });
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Practical Type Systems",
  );
  const release = await hold(page, "GET", "**/in-frame.js*");
  writeFileSync(SHELF, SHELF_HTML.replace(GRACE + ADA, ADA + GRACE));
  await showsFile(page);
  await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
  await page.getByTestId("studio-context-inside").click();
  release();
  await expect(page.getByTestId("studio-canvas-status")).toContainText(
    "That was not done: the page has changed",
  );
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<book-card>",
  );
});

/* ---- The person's own changes are not someone else's ---- */

for (const how of ["the panel", "the page"])
  test(`words changed in ${how} are saved by a click on the next element, which is selected and edited`, async ({
    page,
  }) => {
    const heading = shelf(page).getByRole("heading", { level: 1 });
    const text = page.getByTestId("studio-inspector-text");
    await heading.click();
    await expect(text).toHaveValue("Staff picks");
    if (how === "the panel") await text.fill("Our picks");
    else {
      await heading.click();
      await expect(heading).toHaveAttribute(
        "contenteditable",
        "plaintext-only",
      );
      await heading.press("ControlOrMeta+a");
      await heading.pressSequentially("Our picks");
    }
    // As a hand clicks: the press saves the words, the release selects.
    await shelf(page).getByText("Grace Lin").click({ delay: 80 });
    const title = page.getByTestId("studio-inspector-title");
    await expect(title).toHaveValue("Refactoring the Monolith");
    await expect.poll(source).toContain("<h1>Our picks</h1>");
    await title.fill("The Next One");
    await title.press("Enter");
    await expect
      .poll(source)
      .toBe(
        SHELF_HTML.replace("<h1>Staff picks", "<h1>Our picks").replace(
          "Refactoring the Monolith",
          "The Next One",
        ),
      );
    await expect(page.getByTestId("studio-inspector-note")).toHaveText("");
    await expect(page.getByTestId("studio-canvas-status")).toHaveText("");
  });

test("a page not drawn again yet after the person's own changes is edited on as it is seen", async ({
  page,
}) => {
  await staysAsDrawn(page);
  const heading = shelf(page).getByRole("heading", { level: 1 });
  const cards = shelf(page).getByTestId("book-card");
  const status = page.getByTestId("studio-canvas-status");
  // A copy of the heading puts every element after it a line further down.
  await heading.click();
  await page.getByTestId("studio-inspector-duplicate").click();
  const h1 = "      <h1>Staff picks</h1>\n";
  const two = SHELF_HTML.replace(h1, h1 + h1);
  await expect.poll(source).toBe(two);
  // A click, then a drag.
  await cards.first().click();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Refactoring the Monolith",
  );
  await cards.first().dragTo(cards.nth(1), {
    targetPosition: {
      x: 40,
      y: (await cards.nth(1).boundingBox())!.height - 4,
    },
  });
  await expect.poll(source).toBe(two.replace(GRACE + ADA, ADA + GRACE));
  // The right-click menu.
  await cards.nth(1).click({ button: "right" });
  await page.getByTestId("studio-context-delete").click();
  await expect.poll(source).toBe(two.replace(ADA, ""));
  // Typing on the page, in the heading that was copied.
  await heading.click();
  const text = page.getByTestId("studio-inspector-text");
  await expect(text).toHaveValue("Staff picks");
  await heading.click();
  await expect(heading).toHaveAttribute("contenteditable", "plaintext-only");
  await heading.press("ControlOrMeta+a");
  await heading.pressSequentially("Our picks");
  await heading.press("Enter");
  const typed = two
    .replace(ADA, "")
    .replace("Staff picks</h1>", "Our picks</h1>");
  await expect.poll(source).toBe(typed);
  // And after an undo, which is the person's own too. The menu bar's, as a
  // key pressed in a frame would go to the page.
  await choose(page, "edit", "undo");
  await expect.poll(source).toBe(two.replace(ADA, ""));
  await cards.last().click();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Shipping Small Changes",
  );
  await expect(status).toHaveText("");
  // An agent's change is not: the page shows another file now.
  writeFileSync(SHELF, OTHER_HEADING);
  await cards.first().click();
  await expect(page.getByTestId("studio-inspector-note")).toContainText(
    CHANGED,
  );
});

test("while a save is slow, the next element is selected and typed in, and nothing typed is drawn over", async ({
  page,
}) => {
  await shelf(page).getByRole("heading", { level: 1 }).click();
  const text = page.getByTestId("studio-inspector-text");
  await expect(text).toHaveValue("Staff picks");
  const release = await hold(page, "POST");
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/element$/.test(request.url()))
      saves++;
  });
  await text.fill("Our picks");
  await shelf(page).getByText("Grace Lin").click();
  const title = page.getByTestId("studio-inspector-title");
  await expect(title).toHaveValue("Refactoring the Monolith");
  await title.fill("The Next");
  // The first save is answered meanwhile, and the page drawn again.
  release();
  await expect.poll(source).toContain("Our picks");
  await drawn(page);
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("The Next");
  await page.keyboard.type(" One");
  await page.keyboard.press("Enter");
  await expect
    .poll(source)
    .toBe(
      SHELF_HTML.replace("<h1>Staff picks", "<h1>Our picks").replace(
        "Refactoring the Monolith",
        "The Next One",
      ),
    );
  await expect(page.getByTestId("studio-inspector-note")).toHaveText("");
  // The heading's words, and the title's once: not half of them before.
  expect(saves).toBe(2);
});

test("words being typed in the panel stay when the element cannot be read again, and are refused with what they were", async ({
  page,
}) => {
  await shelf(page).getByRole("heading", { level: 1 }).click();
  const text = page.getByTestId("studio-inspector-text");
  await expect(text).toHaveValue("Staff picks");
  const release = await hold(page, "POST");
  await text.fill("Our picks");
  await shelf(page).getByText("Grace Lin").click();
  const title = page.getByTestId("studio-inspector-title");
  await expect(title).toHaveValue("Refactoring the Monolith");
  await title.fill("The Next One");
  // The save is answered; before the element is read again, which waits for
  // the words, an agent changes the file.
  const answered = page.waitForResponse("**/api/element");
  release();
  await answered;
  writeFileSync(SHELF, OTHER_HEADING);
  await showsFile(page);
  await expect(title).toHaveValue("The Next One");
  await title.press("Enter");
  const note = page.getByTestId("studio-inspector-note");
  await expect(note).toContainText(CHANGED);
  await expect(note).toContainText("What you typed: The Next One");
  expect(source()).toBe(OTHER_HEADING);
});

test("Tab from a changed field goes on to the next one, which keeps the keyboard when the panel is drawn again", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const title = page.getByTestId("studio-inspector-title");
  const author = page.getByTestId("studio-inspector-author");
  await title.fill("A New Title");
  // Drawn again: the field with the keyboard is a new one.
  await author.evaluate((field) => field.setAttribute("data-old", ""));
  await title.press("Tab");
  await expect(author).not.toHaveAttribute("data-old");
  await expect(author).toBeFocused();
  // Its words are selected, as Tab left them.
  await page.keyboard.type("Lee Marsh");
  await page.keyboard.press("Enter");
  await expect
    .poll(source)
    .toBe(SHELF_HTML.replace(GRACE, card("A New Title", "Lee Marsh") + "\n"));
});

const frameIds = async (page: Page): Promise<string[]> => {
  const { frames } = await (await page.request.get("/api/canvas")).json();
  return frames.map(({ id }: { id: string }) => id);
};

test("an element shown in two frames is typed in and dragged in either", async ({
  page,
}) => {
  const kept = await frameIds(page);
  await choose(page, "view", "view-all");
  const frames = shelfFrame(page);
  await expect(frames).toHaveCount(3);
  await expect(frames.and(page.locator("[data-waiting]"))).toHaveCount(0);
  const [first, other] = [0, 1].map((n) =>
    frames.nth(n).frameLocator("iframe"),
  );
  await first!.getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Staff picks",
  );
  const heading = other!.getByRole("heading", { level: 1 });
  await heading.click();
  await expect(heading).toHaveAttribute("contenteditable", "plaintext-only");
  await heading.press("ControlOrMeta+a");
  await heading.pressSequentially("Our picks");
  await heading.press("Enter");
  const typed = SHELF_HTML.replace("<h1>Staff picks", "<h1>Our picks");
  await expect.poll(source).toBe(typed);
  await expect(first!.getByRole("heading", { level: 1 })).toHaveText(
    "Our picks",
  );
  await expect(heading).toHaveText("Our picks");
  await expect(frames.and(page.locator("[data-waiting]"))).toHaveCount(0);

  await first!.getByText("Grace Lin").click();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Refactoring the Monolith",
  );
  const cards = other!.getByTestId("book-card");
  await cards.first().dragTo(cards.nth(1), {
    targetPosition: {
      x: 40,
      y: (await cards.nth(1).boundingBox())!.height - 4,
    },
  });
  await expect.poll(source).toBe(typed.replace(GRACE + ADA, ADA + GRACE));
  // The frames the view added go again, for the specs after this one.
  await choose(page, "view", "view-desktop");
  for (const id of await frameIds(page))
    if (!kept.includes(id))
      await page.request.delete("/api/frame", { data: { id } });
});

test("words the canvas did not expect are not saved, and are shown to copy", async ({
  page,
}) => {
  const heading = shelf(page).getByRole("heading", { level: 1 });
  // Words on the page that are not the file's.
  await heading.evaluate((element) => {
    element.textContent = "Lost words";
    parent.postMessage(
      {
        studio: true,
        type: "text",
        at: element.getAttribute("data-bascik-at"),
        text: "Lost words",
      },
      "*",
    );
  });
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    "That was not done: the page has changed since it was drawn. Select the element again. What you typed: Lost words",
  );
  await expect(heading).toHaveText("Staff picks");
  expect(source()).toBe(SHELF_HTML);
});

/* ---- A page stays while it is in use ---- */

const CARD_FILE = join(PROJECT, "src/components/book-card/book-card.html");
/** Save the component the page's cards are drawn from, as an agent does. The
 * page's own file stays as it is. Answers with how to put it back. */
const cardSaved = (change: (html: string) => string) => {
  const before = readFileSync(CARD_FILE, "utf8");
  writeFileSync(CARD_FILE, change(before));
  return () => writeFileSync(CARD_FILE, before);
};
const restyled = (html: string) => `${html}\n<!-- restyled -->\n`;

const linkIn = (page: Page) => shelf(page).locator("main > p > a");
const LINK = "About the shop";
const withLink = (words: string) => SHELF_HTML.replace(LINK, words);

/** Select an element and start typing over all of its words. */
const typeOver = async (page: Page, element: Locator, words: string) => {
  await element.click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(words);
  await element.click();
  await expect(element).toHaveAttribute("contenteditable", "plaintext-only");
  await expect(shelfFrame(page)).toHaveAttribute("data-typing", "");
  await page.keyboard.press("ControlOrMeta+a");
};

/** From here on the page notes that it was asked to load again: `asked` is
 * done once it was, on the page as it is drawn now. */
const watchLoads = async (page: Page) => {
  const main = shelf(page).locator("main");
  await main.evaluate(() => {
    const noted = window as unknown as { asked: Promise<boolean> };
    noted.asked = new Promise((done) =>
      navigation.addEventListener("navigate", () => done(true)),
    );
  });
  return () =>
    expect(
      main.evaluate(() => (window as unknown as { asked: unknown }).asked),
    ).resolves.toBe(true);
};

test("words being typed are kept whole when someone else's save would load the page again", async ({
  page,
}) => {
  await typeOver(page, linkIn(page), LINK);
  await page.keyboard.type("All about our ");
  const asked = await watchLoads(page);
  const putBack = cardSaved(restyled);
  try {
    await asked();
    // The keyboard is still in the words, Backspace too.
    await page.keyboard.type("lovely shopp");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await expect.poll(source).toBe(withLink("All about our lovely shop"));
    // The load that waited is made now: the page is the file's.
    await drawn(page);
    await expect(page.getByTestId("studio-canvas-status")).toHaveText("");
    await expect(
      shelf(page).locator("main", { has: page.locator("a") }),
    ).toHaveCount(1);
    expect(
      await shelf(page)
        .locator("main")
        .evaluate(() => "asked" in window),
    ).toBe(false);
  } finally {
    putBack();
  }
});

test("words being typed are kept whole while the page of the person's own last save is still on its way", async ({
  page,
}) => {
  const heading = shelf(page).getByRole("heading", { level: 1 });
  await typeOver(page, heading, "Staff picks");
  const release = await hold(page, "GET", /\/shelf(\?|$)/);
  const coming = page.waitForRequest(/\/shelf(\?|$)/);
  await page.keyboard.type("Our picks");
  await page.keyboard.press("Enter");
  await coming;
  await typeOver(page, linkIn(page), LINK);
  await page.keyboard.type("All about ");
  release();
  await page.keyboard.type("our shopp");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await expect
    .poll(source)
    .toBe(
      withLink("All about our shop").replace(
        "<h1>Staff picks",
        "<h1>Our picks",
      ),
    );
  await drawn(page);
});

test("words refused in one element do not cut off the words being typed in the next", async ({
  page,
}) => {
  let refuse = () => {};
  const refused = new Promise<void>((done) => (refuse = done));
  await page.route(
    "**/api/element",
    async (route) => {
      await refused;
      await route.fulfill({ status: 409, json: { error: "Not saved." } });
    },
    { times: 1 },
  );
  const heading = shelf(page).getByRole("heading", { level: 1 });
  await typeOver(page, heading, "Staff picks");
  await page.keyboard.type("Never saved");
  await page.keyboard.press("Enter");
  await typeOver(page, linkIn(page), LINK);
  await page.keyboard.type("All about ");
  const asked = await watchLoads(page);
  refuse();
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    "Not saved. What you typed: Never saved",
  );
  await asked();
  await page.keyboard.type("our shop");
  await page.keyboard.press("Enter");
  await expect.poll(source).toBe(withLink("All about our shop"));
  await drawn(page);
});

/** Save the cards' component with a script that fails, and wait until every
 * frame says so: the last one to has the keyboard. Answers with what mends it
 * and waits until the page is drawn again. */
const breakBuild = async (page: Page) => {
  const putBack = cardSaved(
    (html) =>
      `${html}\n<script data-bascik-build>
import { readFileSync } from "node:fs";
const page = readFileSync(process.env.BASCIK_PAGE_FILE, "utf8");
throw new Error("Broken: " + page.match(/about">([^<]*)/)?.[1]);
</script>\n`,
  );
  const frames = page.getByTestId("studio-frame");
  const overlay = (frame: Locator) =>
    frame.frameLocator("iframe").getByTestId("bascik-build-error-overlay");
  return {
    putBack,
    opened: async () => {
      for (let n = 0; n < (await frames.count()); n++)
        await expect(overlay(frames.nth(n))).toBeVisible();
    },
    /** The page saved with these words was built, and failed too. Mended while
     * it is still being built, the dev server can say that it failed after the
     * mended page has loaded, and the error then stays open over it. */
    failedWith: (words: string) =>
      expect(overlay(shelfFrame(page))).toContainText(`Broken: ${words}`),
    mend: async () => {
      putBack();
      await expect(overlay(shelfFrame(page))).toHaveCount(0);
      await drawn(page);
    },
  };
};

/** No key pressed so far was a command: a change waits for the one before it,
 * so an element deleted by one would be gone by now too. An element chosen
 * again is deleted by the key. */
const onlyAdaGoes = async (page: Page, was: string) => {
  await selectCard(page, "Ada Okafor", "Practical Type Systems");
  await shelf(page).locator("body").press("Delete");
  await expect.poll(source).not.toContain("Ada Okafor");
  expect(source()).toBe(was.replace(ADA, ""));
};

const KEY_NOT_USED = "Click the element first, then press the key again.";
/** While the studio has not said yet which words can be typed over. */
const OPENING = "Opening these words…";

/** With a press on a frame whose page is not ready. */
const STILL_LOADING =
  "That page was still loading, so nothing was selected. Click it again.";

/** From here on, wait with what this answers for an event in the studio. */
const happens = async (page: Page, type: string) => {
  const seen = await page.evaluateHandle((type) => {
    const promise = new Promise<void>((done) =>
      document.addEventListener(type, () => done(), { once: true }),
    );
    return { promise };
  }, type);
  return () => seen.evaluate(({ promise }) => promise);
};

/** What a list in the studio sends when an entry is chosen. */
const chooseInList = async (page: Page, ...places: string[]) => {
  const frame = await shelfFrame(page).getAttribute("data-frame");
  await page.evaluate(
    ({ frame, places }) => {
      for (const at of places)
        document.dispatchEvent(
          new CustomEvent(at === "inside" ? "studio:enter" : "studio:select", {
            detail: { frame, at: `src/pages/shelf.html:${at}` },
          }),
        );
    },
    { frame, places },
  );
};

for (const where of ["on the page", "in the panel"])
  test(`a build error mended while words are typed ${where} leaves the keys that follow text`, async ({
    page,
  }) => {
    if (where === "on the page") await typeOver(page, linkIn(page), LINK);
    else {
      await linkIn(page).click();
      const text = page.getByTestId("studio-inspector-text");
      await expect(text).toHaveValue(LINK);
      await text.click();
      await page.keyboard.press("ControlOrMeta+a");
    }
    await page.keyboard.type("All about");
    const { putBack, opened, failedWith, mend } = await breakBuild(page);
    try {
      await opened();
      await expect.poll(source).toBe(withLink("All about"));
      await failedWith("All about");
      await mend();
    } finally {
      putBack();
    }
    await page.keyboard.type("shopp");
    await page.keyboard.press("Backspace");
    await shelf(page).locator("body").press("Backspace");
    await onlyAdaGoes(page, withLink("All about"));
  });

for (const press of ["a frame that is still loading", "a frame's title"])
  test(`words typed in the panel are saved when the next press is on ${press}`, async ({
    page,
  }) => {
    await shelf(page).getByRole("heading", { level: 1 }).click();
    const text = page.getByTestId("studio-inspector-text");
    await expect(text).toHaveValue("Staff picks");
    await text.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Our very own picks");
    let release = () => {};
    const status = page.getByTestId("studio-canvas-status");
    const save = await hold(page, "POST");
    if (press === "a frame's title")
      await shelfFrame(page).getByTestId("studio-frame-title").click();
    else {
      release = await reloadHeld(page);
      await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
      const box = (await shelfFrame(page).boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(status).toHaveText(STILL_LOADING);
    }
    // The press saves the words too, and it stays said once they are saved.
    const saved = await happens(page, "studio:saved");
    save();
    await saved();
    if (press !== "a frame's title")
      await expect(status).toHaveText(STILL_LOADING);
    await expect
      .poll(source)
      .toBe(SHELF_HTML.replace("<h1>Staff picks", "<h1>Our very own picks"));
    await expect(page.getByTestId("studio-inspector")).toBeHidden();
    await expect(page.getByTestId("studio-inspector-note")).toHaveText("");
    release();
    await drawn(page);
  });

test("a press on a page that is loading stays said once the words typed on another page are saved", async ({
  page,
}) => {
  await typeOver(page, linkIn(page), LINK);
  await page.keyboard.type("All about");
  const save = await hold(page, "POST");
  const release = await hold(page, "GET", "**/in-frame.js*");
  const about = page
    .getByTestId("studio-frame")
    .filter({ hasText: "about.html" });
  const asked = page.waitForRequest(/\/in-frame\.js/);
  await about
    .frameLocator("iframe")
    .locator("main")
    .evaluate(() => location.reload());
  await asked;
  const box = (await about.boundingBox())!;
  const sent = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().endsWith("/api/element"),
  );
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await sent;
  const status = page.getByTestId("studio-canvas-status");
  await expect(status).toHaveText(STILL_LOADING);
  save();
  await expect.poll(source).toBe(withLink("All about"));
  release();
  // The saved words are drawn: the studio has had the answer.
  await drawn(page);
  await expect(status).toHaveText(STILL_LOADING);
});

test("after Enter or Escape in the words the keys stay text, so Delete deletes nothing, and Undo works", async ({
  page,
}) => {
  await typeOver(page, linkIn(page), LINK);
  await page.keyboard.type("All about");
  await page.keyboard.press("Enter");
  await expect.poll(source).toBe(withLink("All about"));
  await drawn(page);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(source).toBe(SHELF_HTML);
  await drawn(page);
  await typeOver(page, linkIn(page), LINK);
  await page.keyboard.type("Kept too");
  await page.keyboard.press("Escape");
  await expect.poll(source).toBe(withLink("Kept too"));
  await drawn(page);
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    KEY_NOT_USED,
  );
  await onlyAdaGoes(page, withLink("Kept too"));
});

test("words typed in the page's own field leave the keys text once the page is loaded again", async ({
  page,
}) => {
  const withField = SHELF_HTML.replace(
    /<p><a.*<\/p>/,
    '<input aria-label="Find a book" />',
  );
  writeFileSync(SHELF, withField);
  await drawn(page);
  const field = shelf(page).getByLabel("Find a book");
  await field.click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<input>",
  );
  await page.keyboard.type("poems");
  await expect(field).toHaveValue("poems");
  const putBack = cardSaved(restyled);
  try {
    // The page drawn again has an empty field.
    await expect(field).toHaveValue("");
    await drawn(page);
    await shelf(page).locator("body").press("Backspace");
    await onlyAdaGoes(page, withField);
  } finally {
    putBack();
  }
});

test("an element a list names on a page still loading is not selected once the person has gone on to type", async ({
  page,
}) => {
  await shelf(page).getByRole("heading", { level: 1 }).click();
  const text = page.getByTestId("studio-inspector-text");
  await expect(text).toHaveValue("Staff picks");
  const release = await reloadHeld(page);
  await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
  await chooseInList(page, "10:10");
  await text.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and");
  release();
  await drawn(page);
  await page.keyboard.type(" more");
  await expect(text).toBeFocused();
  // Nor does the page outline it: the outline is a box as large as it is.
  const outlined = (element: Locator) =>
    element.evaluate((element) => {
      const { left, top } = element.getBoundingClientRect();
      return [
        ...document.querySelectorAll<HTMLElement>(
          "body > [aria-hidden=true] > div",
        ),
      ].some((box) => {
        const at = box.getBoundingClientRect();
        return (
          box.style.outlineWidth === "2px" && at.left === left && at.top === top
        );
      });
    });
  await expect
    .poll(() => outlined(shelf(page).getByRole("heading", { level: 1 })))
    .toBe(true);
  expect(await outlined(linkIn(page))).toBe(false);
  await page.keyboard.press("Tab");
  await expect
    .poll(source)
    .toBe(SHELF_HTML.replace("<h1>Staff picks", "<h1>Staff picks and more"));
});

for (const first of ["11:7", "inside"])
  test(`of two choices made before the page answers, the last one counts (first ${first})`, async ({
    page,
  }) => {
    await selectCard(page, "Ada Okafor", "Practical Type Systems");
    await chooseInList(page, first, "13:7");
    await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
      "Shipping Small Changes",
    );
    await page.keyboard.press("Delete");
    await expect.poll(source).toBe(without(SAM));
  });

test("letters typed after one click on a text go nowhere, and Backspace deletes nothing", async ({
  page,
}) => {
  await linkIn(page).click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(LINK);
  await page.keyboard.type("shopp");
  await page.keyboard.press("Backspace");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    KEY_NOT_USED,
  );
  await onlyAdaGoes(page, SHELF_HTML);
  await expect(page.getByTestId("studio-canvas-status")).toHaveText("");
});

test("Delete after a press on another page in the navigator deletes nothing, and says why", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const row = (route: string) =>
    page.getByTestId("studio-navigator-row").filter({ hasText: route });
  // The site's pages are read and drawn again after the key, and the row takes
  // the keyboard back: nothing the person did, so it stays said.
  const release = await hold(page, "GET", "**/api/pages*");
  await row("/about").click();
  await page.keyboard.press("Delete");
  const status = page.getByTestId("studio-canvas-status");
  await expect(status).toHaveText(KEY_NOT_USED);
  const focused = await happens(page, "focusin");
  release();
  await focused();
  await expect(status).toHaveText(KEY_NOT_USED);
  await row("/shelf").click();
  await expect(status).toHaveText("");
  await onlyAdaGoes(page, SHELF_HTML);
});

test("a key that is text is not used after a button of the panel, and says why; nor is it after a drag, until the element is clicked", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  await page.getByTestId("studio-inspector-title").fill("Our own");
  await page.getByTestId("studio-inspector-move-ahead").click();
  const own = card("Our own", "Grace Lin") + "\n";
  await expect.poll(source).toBe(SHELF_HTML.replace(GRACE + ADA, ADA + own));
  await drawn(page);
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    KEY_NOT_USED,
  );
  const cards = shelf(page).getByTestId("book-card");
  await cards.nth(1).dragTo(cards.nth(0), { targetPosition: { x: 40, y: 4 } });
  await expect.poll(source).toBe(SHELF_HTML.replace(GRACE, own));
  await drawn(page);
  await page.keyboard.press("Delete");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    KEY_NOT_USED,
  );
  // (A click on the chosen card's own words would type in them.)
  await shelf(page).getByRole("heading", { level: 1 }).click();
  await selectCard(page, "Grace Lin", "Our own");
  await page.keyboard.press("Delete");
  await expect.poll(source).toBe(without(GRACE));
});

test("a page loaded again before the first letter is typed leaves Backspace text", async ({
  page,
}) => {
  await typeOver(page, linkIn(page), LINK);
  const drawnAgain = page.waitForRequest(/\/shelf(\?|$)/);
  await shelfFrame(page)
    .locator("iframe")
    .evaluate((view: HTMLIFrameElement) => (view.src = String(view.src)));
  await drawnAgain;
  await drawn(page);
  await shelf(page).locator("body").press("Backspace");
  await onlyAdaGoes(page, SHELF_HTML);
});

for (const how of ["cut off", "too long", "refused", "refused in the panel"])
  test(`Undo by its key waits after words that were ${how}, and their note stays, until an element is chosen`, async ({
    page,
  }) => {
    const undone: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/undo")) undone.push(request.url());
    });
    // An earlier change, which Undo would take back.
    await selectCard(page, "Grace Lin", "Refactoring the Monolith");
    await page.getByTestId("studio-inspector-title").fill("Our own");
    await page.keyboard.press("Enter");
    const changed = SHELF_HTML.replace("Refactoring the Monolith", "Our own");
    await expect.poll(source).toBe(changed);
    await drawn(page);

    const inPanel = how === "refused in the panel";
    const note = page.getByTestId(
      inPanel ? "studio-inspector-note" : "studio-canvas-status",
    );
    if (how.startsWith("refused"))
      await page.route(
        "**/api/element",
        (route) =>
          route.fulfill({ status: 409, json: { error: "Not saved." } }),
        { times: 1 },
      );
    if (inPanel) {
      await linkIn(page).click();
      const text = page.getByTestId("studio-inspector-text");
      await expect(text).toHaveValue(LINK);
      await text.fill("Lovely words");
      // Leaving the field for no other one: the keys are not a field's own.
      await page.getByTestId("studio-inspector-heading").click();
    } else {
      await typeOver(page, linkIn(page), LINK);
      if (how === "too long")
        await page.keyboard.insertText("x".repeat(10_050));
      else await page.keyboard.type("Lovely words");
      if (how === "cut off")
        await shelfFrame(page)
          .locator("iframe")
          .evaluate((view: HTMLIFrameElement) => (view.src = String(view.src)));
      else await page.keyboard.press("Enter");
    }
    const why =
      how === "too long" ? "over 10,000" : "What you typed: Lovely words";
    await expect(note).toContainText(why);
    await drawn(page);
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("Delete");
    await selectCard(page, "Ada Okafor", "Practical Type Systems");
    await expect(note).toContainText(why);
    expect(undone).toEqual([]);
    expect(source()).toBe(changed);
    await shelf(page).locator("body").press("ControlOrMeta+z");
    await expect.poll(source).toBe(SHELF_HTML);
  });

for (const press of ["the same page", "another page's title", "the background"])
  test(`an element a list names on a page still loading is not selected after a press on ${press}`, async ({
    page,
  }) => {
    const release = await reloadHeld(page);
    await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
    await chooseInList(page, "13:7");
    if (press === "another page's title")
      await page
        .getByTestId("studio-frame")
        .filter({ hasText: "about.html" })
        .getByTestId("studio-frame-title")
        .click();
    else {
      const canvas = (await page.getByTestId("studio-canvas").boundingBox())!;
      const frame = (await shelfFrame(page).boundingBox())!;
      if (press === "the same page")
        await page.mouse.click(frame.x + frame.width / 2, frame.y + 60);
      else await page.mouse.click(canvas.x + 8, canvas.y + canvas.height - 8);
    }
    // What was selected by the time the studio has had the page's answer.
    await page.evaluate(() => {
      const noted = window as unknown as { chosen: Promise<unknown> };
      let picked: unknown = null;
      document.addEventListener("studio:pick", (event) => {
        picked = (event as CustomEvent).detail;
      });
      noted.chosen = new Promise((done) =>
        addEventListener("message", (event) => {
          if (event.data?.type === "select") done(picked);
        }),
      );
    });
    release();
    expect(
      await page.evaluate(
        () => (window as unknown as { chosen: Promise<unknown> }).chosen,
      ),
    ).toBeNull();
  });

test("Undo by its key works again once another change is saved after words that were refused", async ({
  page,
}) => {
  await typeOver(page, linkIn(page), LINK);
  await page.route(
    "**/api/element",
    (route) => route.fulfill({ status: 409, json: { error: "Not saved." } }),
    { times: 1 },
  );
  await page.keyboard.type("Lovely words");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    "Not saved. What you typed: Lovely words",
  );
  await page.getByTestId("studio-inspector-text").fill("All about");
  await page.getByTestId("studio-inspector-heading").click();
  await expect.poll(source).toBe(withLink("All about"));
  await expect(page.locator("[data-unsaved]")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(source).toBe(SHELF_HTML);
});

/* ---- What the keys are for: asking to type, and what is not typing ---- */

test("a component's words drawn on every card are typed on the page once, in the component", async ({
  page,
}) => {
  const putBack = cardSaved((html) =>
    html.replace(
      "</article>",
      '  <p class="stock">In stock today</p>\n</article>',
    ),
  );
  try {
    const stock = shelf(page).getByText("In stock today");
    await expect(stock).toHaveCount(3);
    await drawn(page);
    const words = readFileSync(CARD_FILE, "utf8");
    await stock.first().dblclick();
    await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
      "In stock today",
    );
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Sold out");
    await page.keyboard.press("Enter");
    await expect
      .poll(() => readFileSync(CARD_FILE, "utf8"))
      .toBe(words.replace("In stock today", "Sold out"));
    await expect(shelf(page).getByText("Sold out")).toHaveCount(3);
    expect(source()).toBe(SHELF_HTML);
  } finally {
    putBack();
  }
});

test("Type on the page asked for while the page loads makes the keys text at once, and typing starts once it is drawn", async ({
  page,
}) => {
  await linkIn(page).click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(LINK);
  await linkIn(page).click({ button: "right" });
  const item = page.getByTestId("studio-context-edit-text");
  await expect(item).toBeVisible();
  const release = await reloadHeld(page);
  await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
  await item.click();
  await page.keyboard.press("Backspace");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    KEY_NOT_USED,
  );
  release();
  await expect(linkIn(page)).toHaveAttribute(
    "contenteditable",
    "plaintext-only",
  );
  expect(source()).toBe(SHELF_HTML);
  await linkIn(page).press("ControlOrMeta+a");
  await page.keyboard.type("All about");
  await page.keyboard.press("Enter");
  await expect.poll(source).toBe(withLink("All about"));
});

for (const keys of ["ControlOrMeta+a", "End", "Shift+Home"])
  test(`${keys}, pressed on a text that is not open for typing yet, leaves Backspace with nothing to delete`, async ({
    page,
  }) => {
    const release = await hold(page, "GET", "**/api/words?*");
    await page.goto("/");
    await drawn(page);
    await linkIn(page).click();
    await linkIn(page).click();
    await page.keyboard.press(keys);
    await page.keyboard.press("Backspace");
    await expect(page.getByTestId("studio-canvas-status")).toHaveText(OPENING);
    release();
    await onlyAdaGoes(page, SHELF_HTML);
  });

for (const on of ["a header menu", "a button of the panel"])
  test(`Space on ${on} presses it and leaves the keys on the element`, async ({
    page,
  }) => {
    await selectCard(page, "Grace Lin", "Refactoring the Monolith");
    let now = SHELF_HTML;
    if (on === "a header menu") {
      await page.getByTestId("studio-menu-edit").focus();
      await page.keyboard.press("Space");
      await expect(page.getByTestId("studio-menu-edit-list")).toBeVisible();
      await page.keyboard.press("End");
      await page.keyboard.press("Escape");
    } else {
      await page.getByTestId("studio-inspector-move-ahead").focus();
      await page.keyboard.press("Space");
      now = SHELF_HTML.replace(GRACE + ADA, ADA + GRACE);
      await expect.poll(source).toBe(now);
      await drawn(page);
    }
    await page.keyboard.press("Delete");
    await expect.poll(source).toBe(now.replace(GRACE, ""));
  });

/** Words typed over the link are refused, after an earlier change. */
const refusedWords = async (page: Page) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  await page.getByTestId("studio-inspector-title").fill("Our own");
  await page.keyboard.press("Enter");
  await expect
    .poll(source)
    .toBe(SHELF_HTML.replace("Refactoring the Monolith", "Our own"));
  await drawn(page);
  await typeOver(page, linkIn(page), LINK);
  await page.route(
    "**/api/element",
    (route) => route.fulfill({ status: 409, json: { error: "Not saved." } }),
    { times: 1 },
  );
  await page.keyboard.type("Lovely words");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    "Not saved. What you typed: Lovely words",
  );
  await drawn(page);
};

test("Undo by its key works again once a file is saved in the source editor after words that were refused", async ({
  page,
}) => {
  await refusedWords(page);
  const before = source();
  await page.evaluate(() =>
    document.dispatchEvent(
      new CustomEvent("studio:open-file", {
        detail: { file: "src/pages/shelf.html" },
      }),
    ),
  );
  const text = page.getByTestId("studio-source-text");
  await expect(text).toHaveValue(before);
  await text.fill(before.replace("<h1>Staff picks", "<h1>Staff choice"));
  await page.getByTestId("studio-source-save").click();
  await expect.poll(source).toContain("<h1>Staff choice");
  await expect(page.getByTestId("studio-source-note")).toContainText("Saved");
  await page.getByTestId("studio-source-close").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(source).toBe(before);
});

test("a frame moved after words that were refused takes neither their note nor the wait of Undo", async ({
  page,
}) => {
  await refusedWords(page);
  const before = source();
  const undone: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/undo")) undone.push(request.url());
  });
  await shelfFrame(page).getByTestId("studio-frame-title").focus();
  for (const key of ["ArrowRight", "ArrowLeft"]) {
    const moved = page.waitForResponse("**/api/frame");
    await page.keyboard.press(key);
    await (await moved).finished();
  }
  await page.keyboard.press("ControlOrMeta+z");
  // The canvas is read again after a move: by then its answer was heard.
  await page.waitForResponse("**/api/canvas");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    "Not saved. What you typed: Lovely words",
  );
  expect(undone).toEqual([]);
  expect(source()).toBe(before);
});

test("a save answered after newer words were not saved leaves their note, and Undo by its key waits", async ({
  page,
}) => {
  const heading = shelf(page).getByRole("heading", { level: 1 });
  await typeOver(page, heading, "Staff picks");
  const answer = await hold(page, "POST");
  await page.keyboard.type("Our picks");
  await typeOver(page, linkIn(page), LINK);
  await page.keyboard.insertText("y".repeat(10_050));
  await page.keyboard.press("Enter");
  const status = page.getByTestId("studio-canvas-status");
  await expect(status).toContainText("over 10,000 characters");
  const saved = SHELF_HTML.replace("<h1>Staff picks", "<h1>Our picks");
  answer();
  await expect.poll(source).toBe(saved);
  await drawn(page);
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("Delete");
  await expect(status).toContainText("over 10,000 characters");
  expect(source()).toBe(saved);
  await expect(status).toHaveAttribute("data-unsaved");
});

for (const press of ["the background", "a frame's title"])
  test(`in a narrow window, words of the panel refused after a press on ${press} are seen`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await page.goto("/");
    await drawn(page);
    await shelf(page).getByRole("heading", { level: 1 }).click();
    const text = page.getByTestId("studio-inspector-text");
    await expect(text).toHaveValue("Staff picks");
    await text.fill("Our very own picks");
    await page.route(
      "**/api/element",
      (route) => route.fulfill({ status: 409, json: { error: "Not saved." } }),
      { times: 1 },
    );
    if (press === "a frame's title")
      await shelfFrame(page).getByTestId("studio-frame-title").click();
    else {
      const canvas = (await page.getByTestId("studio-canvas").boundingBox())!;
      await page.mouse.click(canvas.x + 8, canvas.y + canvas.height - 8);
    }
    await expect(page.getByTestId("studio-inspector")).toBeHidden();
    const note = page.getByTestId("studio-inspector-note");
    await expect(note).toContainText("What you typed: Our very own picks");
    await expect(note).toBeInViewport();
  });

test("a value stepped in the panel is saved when the next press is on a frame that is still loading", async ({
  page,
}) => {
  const before = readFileSync(CARD_FILE, "utf8");
  try {
    await shelf(page).getByTestId("book-card").first().click();
    await page.getByTestId("studio-inspector-enter").click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<article>",
    );
    const padding = page.getByTestId("studio-inspector-padding");
    await padding.focus();
    await padding.press("ArrowUp");
    await expect(padding).toHaveValue("1.1rem");
    const release = await reloadHeld(page);
    await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
    const box = (await shelfFrame(page).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect
      .poll(() => readFileSync(CARD_FILE, "utf8"))
      .toBe(before.replace("padding: 1rem;", "padding: 1.1rem;"));
    release();
  } finally {
    writeFileSync(CARD_FILE, before);
  }
  await drawn(page);
});

test("a build error that takes the keyboard while words are typed keeps the words so far, and its keys are no command", async ({
  page,
}) => {
  await typeOver(page, linkIn(page), LINK);
  await page.keyboard.type("All about");
  const { putBack, opened, failedWith } = await breakBuild(page);
  try {
    await opened();
    await expect.poll(source).toBe(withLink("All about"));
    await failedWith("All about");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Delete");
  } finally {
    putBack();
  }
  await drawn(page);
  await selectCard(page, "Ada Okafor", "Practical Type Systems");
  expect(source()).toBe(withLink("All about"));
});

test("a drag goes on when someone else's save would load the page again", async ({
  page,
}) => {
  await selectCard(page, "Grace Lin", "Refactoring the Monolith");
  const cards = shelf(page).getByTestId("book-card");
  const from = (await cards.first().boundingBox())!;
  const to = (await cards.nth(1).boundingBox())!;
  const asked = await watchLoads(page);
  await page.mouse.move(from.x + 30, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 30, to.y + 4, { steps: 4 });
  const putBack = cardSaved(restyled);
  try {
    await asked();
    await page.mouse.move(to.x + 30, to.y + to.height - 4, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(source)
      .toBe(SHELF_HTML.replace(GRACE + ADA, ADA + GRACE));
    await drawn(page);
  } finally {
    putBack();
  }
});

test("a frame an agent closes while words are typed in it stays until they are saved", async ({
  page,
}) => {
  const kept = await frameIds(page);
  await choose(page, "view", "view-all");
  const frames = shelfFrame(page);
  await expect(frames).toHaveCount(3);
  await expect(frames.and(page.locator("[data-waiting]"))).toHaveCount(0);
  const added = (await frameIds(page)).filter((id) => !kept.includes(id));
  const frame = frames.nth(1);
  const id = (await frame.getAttribute("data-frame"))!;
  expect(added).toContain(id);
  const link = frame.frameLocator("iframe").locator("main > p > a");
  await link.click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(LINK);
  await link.click();
  await expect(frame).toHaveAttribute("data-typing", "");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("All about ");
  await removeFrames(page, [id]);
  // Two readings of the canvas: the first one's answer is used by the second.
  for (let read = 0; read < 2; read++)
    await page.waitForResponse(/\/api\/canvas$/);
  await page.keyboard.type("our shop");
  await page.keyboard.press("Enter");
  await expect.poll(source).toBe(withLink("All about our shop"));
  await expect(page.locator(`[data-frame="${id}"]`)).toHaveCount(0);
  // The frames the view added go again, for the specs after this one.
  await choose(page, "view", "view-desktop");
  await removeFrames(
    page,
    added.filter((each) => each !== id),
  );
});

for (const last of ["arrive", "are lost"])
  test(`typing cut off by a load that could not wait is said, and the keys that follow are no command, when the page's last words ${last}`, async ({
    page,
  }) => {
    if (last === "are lost") {
      // As with one address for every frame: which one spoke is not known.
      await page.addInitScript(() =>
        addEventListener("message", (event) => {
          if (["typing-interrupted", "leaving"].includes(event.data?.type))
            event.stopImmediatePropagation();
        }),
      );
      await page.reload();
      await drawn(page);
    }
    await typeOver(page, linkIn(page), LINK);
    await page.keyboard.type("All about ");
    const drawnAgain = page.waitForRequest(/\/shelf(\?|$)/);
    await shelfFrame(page)
      .locator("iframe")
      .evaluate((view: HTMLIFrameElement) => (view.src = String(view.src)));
    await drawnAgain;
    const interrupted =
      "The page was loaded again while you typed, so your words were not saved. Click the text to type again.";
    const status = page.getByTestId("studio-canvas-status");
    await expect(status).toHaveText(
      last === "arrive"
        ? `${interrupted} What you typed: All about`
        : interrupted,
    );
    await drawn(page);
    // Meant for the words: the element stays, and so do the words to copy.
    await shelf(page).locator("body").press("ControlOrMeta+z");
    await shelf(page).locator("body").press("Backspace");
    await shelf(page).locator("body").press("Delete");
    await expect(status).toContainText(interrupted);
    await selectCard(page, "Ada Okafor", "Practical Type Systems");
    expect(source()).toBe(SHELF_HTML);
    // Something is selected again: Delete is a command again.
    await shelf(page).locator("body").press("Delete");
    await expect.poll(source).toBe(without(ADA));
  });

/** The page's file with another heading where <h1> was drawn. */
const OTHER_HEADING = SHELF_HTML.replace(
  "<h1>Staff picks</h1>",
  "<h2>Opening hours</h2>\n      <h1>Staff picks</h1>",
);
const CHANGED = "src/pages/shelf.html changed since this was drawn.";

for (const how of ["a second click", "the right-click menu"])
  test(`words typed by ${how} on a page whose file changed are never saved over another element, and are shown to copy`, async ({
    page,
  }) => {
    await staysAsDrawn(page);
    const heading = shelf(page).getByRole("heading", { level: 1 });
    await heading.click();
    await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
      "Staff picks",
    );
    if (how === "a second click") {
      writeFileSync(SHELF, OTHER_HEADING);
      await heading.click();
    } else {
      // The panel reads the element once more, and an agent can say which it
      // is once it has: the file changes after that.
      const read = page.waitForRequest(
        (request) =>
          request.url().endsWith("/api/selection") &&
          Boolean(request.postDataJSON()?.at),
      );
      await heading.click({ button: "right" });
      const item = page.getByTestId("studio-context-edit-text");
      await expect(item).toBeVisible();
      await read;
      writeFileSync(SHELF, OTHER_HEADING);
      await item.click();
    }
    await expect(heading).toHaveAttribute("contenteditable", "plaintext-only");
    await heading.press("ControlOrMeta+a");
    await heading.pressSequentially("Our picks");
    await heading.press("Enter");
    const status = page.getByTestId("studio-canvas-status");
    await expect(status).toContainText(CHANGED);
    await expect(status).toContainText("What you typed: Our picks");
    expect(source()).toBe(OTHER_HEADING);
    // The page is loaded again: words that were not saved do not stay on it.
    await expect(heading).toHaveText("Staff picks");
  });

test("words typed after the panel read the element again are not saved over the one that has its place now", async ({
  page,
}) => {
  await staysAsDrawn(page);
  const heading = shelf(page).getByRole("heading", { level: 1 });
  const menu = page.getByTestId("studio-context-menu");
  writeFileSync(SHELF, OTHER_HEADING);
  // The file is read for the panel, then the menu is opened again.
  const read = page.waitForResponse(/\/api\/element\?/);
  await heading.click({ button: "right" });
  await read;
  await page.keyboard.press("Escape");
  await heading.click({ button: "right" });
  await menu.getByTestId("studio-context-edit-text").click();
  await expect(heading).toHaveAttribute("contenteditable", "plaintext-only");
  await page.keyboard.type(" for you");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("studio-canvas-status")).toHaveText(
    `${CHANGED} Select the element again. What you typed: Staff picks for you`,
  );
  expect(source()).toBe(OTHER_HEADING);
});

test("a page whose file changed selects nothing in its place, so no key deletes it", async ({
  page,
}) => {
  await staysAsDrawn(page);
  writeFileSync(SHELF, OTHER_HEADING);
  const heading = shelf(page).getByRole("heading", { level: 1 });
  const note = page.getByTestId("studio-inspector-note");
  // The <h2> is where the <h1> was drawn. The panel never shows it.
  await heading.click();
  await expect(note).toContainText(CHANGED);
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  await page.keyboard.press("Delete");
  await expect(note).toContainText("That was not done.");
  expect(source()).toBe(OTHER_HEADING);
});

test("an element a review or a comparison names is selected as the page shows it", async ({
  page,
}) => {
  await staysAsDrawn(page);
  await chooseInList(page, "9:7");
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  // The page still shows the <h1> there; the file has the <h2>.
  writeFileSync(SHELF, OTHER_HEADING);
  await chooseInList(page, "9:7");
  await expect(page.getByTestId("studio-inspector-note")).toContainText(
    CHANGED,
  );
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
});

test("a drag on a page whose file changed moves nothing, and says so", async ({
  page,
}) => {
  await staysAsDrawn(page);
  const swapped = SHELF_HTML.replace(GRACE + ADA, ADA + GRACE);
  writeFileSync(SHELF, swapped);
  const cards = shelf(page).getByTestId("book-card");
  // Selected and dragged on the page as it was drawn: Grace Lin is first.
  await cards.first().click();
  await expect(page.getByTestId("studio-inspector-note")).toContainText(
    CHANGED,
  );
  await cards.first().dragTo(cards.last());
  await expect(page.getByTestId("studio-canvas-status")).toContainText(CHANGED);
  expect(source()).toBe(swapped);
});

test("words typed in the panel over a file that changed are refused, and shown to copy", async ({
  page,
}) => {
  await staysAsDrawn(page);
  await shelf(page).getByRole("heading", { level: 1 }).click();
  const text = page.getByTestId("studio-inspector-text");
  await expect(text).toHaveValue("Staff picks");
  writeFileSync(SHELF, OTHER_HEADING);
  await text.fill("Our picks");
  await text.blur();
  const note = page.getByTestId("studio-inspector-note");
  await expect(note).toContainText(CHANGED);
  await expect(note).toContainText("What you typed: Our picks");
  expect(source()).toBe(OTHER_HEADING);
  // Another selection does not take the words away.
  await shelf(page).getByText("About the shop").click();
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  await expect(note).toContainText("What you typed: Our picks");
});

test("after the file changes, the page drawn again outlines and types into nothing that was not selected on it", async ({
  page,
}) => {
  const heading = shelf(page).getByRole("heading", { level: 1 });
  await heading.click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Staff picks",
  );
  writeFileSync(SHELF, OTHER_HEADING);
  await drawn(page);
  // The <h2> has the selected <h1>'s place now. One click selects it, as on
  // any element; it was not selected, so the click does not type into it.
  const other = shelf(page).getByText("Opening hours");
  await other.click();
  await expect(other).not.toHaveAttribute("contenteditable");
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h2>");
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Opening hours",
  );
});

test("a page that gave up loading and later loaded is not said to have failed when it loads again", async ({
  page,
}) => {
  const failed = /did not finish loading/;
  const status = page.getByTestId("studio-canvas-status");
  await page.clock.install();
  await page.route("**/in-frame.js*", (route) => route.abort());
  await page.reload();
  await showsFile(page);
  // Every try to load it again (ready.ts), each drawn, and then it is said.
  for (let tries = 0; tries < RELOAD_TRIES; tries++) {
    const again = page.waitForRequest(
      (request) =>
        request.url().endsWith("/in-frame.js") &&
        request.frame().url().endsWith("/shelf"),
    );
    await page.clock.runFor(reloadDelay(tries)!);
    await again;
    await showsFile(page);
  }
  await expect(status).toHaveText(failed);
  await page.unroute("**/in-frame.js*");
  await shelf(page)
    .locator("main")
    .evaluate(() => location.reload());
  await drawn(page);
  // Loading again, as after every save, while the canvas is read.
  const release = await reloadHeld(page);
  await expect(shelfFrame(page)).toHaveAttribute("data-waiting", "");
  const read = page.waitForResponse(/\/api\/canvas$/);
  await page.clock.runFor(2000);
  await read;
  await expect(status).not.toHaveText(/shelf\.html/);
  release();
});

test("a component's tag offers to go into the component: edit inside, its source, and its slots", async ({
  page,
}) => {
  await shelf(page).getByText("Grace Lin").click();
  const group = page.getByTestId("studio-inspector-component");
  await expect(group).toBeVisible();
  await expect(
    page.getByTestId("studio-inspector-component-where"),
  ).toContainText("src/components/book-card/book-card.html");
  // book-card has no <slot>: the panel says so rather than showing nothing.
  await expect(page.getByTestId("studio-inspector-slots")).toHaveText(
    "No slots: nothing goes between its tags.",
  );
  await page.getByTestId("studio-inspector-component-source").click();
  await expect(page.getByTestId("studio-source-file")).toContainText(
    "src/components/book-card/book-card.html",
  );
  await expect(page.getByTestId("studio-source-text")).toHaveValue(
    /<article class="card" data-testid="book-card">/,
  );
  await page.getByTestId("studio-source-close").click();
  await page.getByTestId("studio-inspector-enter").click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<article>",
  );
});

test("dragging a selected element drops it among its siblings", async ({
  page,
}) => {
  const last = shelf(page)
    .getByTestId("book-card")
    .filter({ hasText: "Sam Rivera" });
  await last.click();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Shipping Small Changes",
  );
  const from = (await last.boundingBox())!;
  const first = (await shelf(page)
    .getByTestId("book-card")
    .first()
    .boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    first.x + first.width / 2,
    first.y + first.height * 0.2,
    {
      steps: 8,
    },
  );
  await page.mouse.up();
  await expect
    .poll(titles)
    .toEqual([
      "Shipping Small Changes",
      "Refactoring the Monolith",
      "Practical Type Systems",
    ]);
  await expect(shelf(page).getByTestId("book-card").first()).toContainText(
    "Shipping Small Changes",
  );
  // A usage position can also move beside a native element's own position.
  await last.dragTo(shelf(page).getByRole("heading", { level: 1 }), {
    targetPosition: { x: 5, y: 1 },
  });
  await expect
    .poll(() => {
      const html = source();
      return (
        html.indexOf('data-bascik-prop-title="Shipping Small Changes"') <
        html.indexOf("<h1>")
      );
    })
    .toBe(true);
});

test("with Select on a link is selected, and with it off the link is followed", async ({
  page,
}) => {
  const link = shelf(page).getByRole("link", { name: "About the shop" });
  await link.click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<a>");
  await expect(shelf(page).getByRole("heading", { level: 1 })).toHaveText(
    "Staff picks",
  );
  await choose(page, "edit", "click-to-edit");
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  await link.click();
  await expect(shelf(page).getByRole("heading", { level: 1 })).toHaveText(
    /^About/,
  );
  await expect(page.getByTestId("studio-canvas-status")).toContainText(
    "This frame is showing another page",
  );
  await choose(page, "edit", "click-to-edit");
  await shelf(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector")).toBeHidden();
  const before = source();
  await shelf(page)
    .getByRole("heading", { level: 1 })
    .evaluate((heading) => {
      window.parent.postMessage(
        {
          studio: true,
          type: "move",
          at: heading.getAttribute("data-bascik-at"),
          target: "src/pages/shelf.html:9:7",
          where: "before",
        },
        "*",
      );
    });
  await expect(page.getByTestId("studio-canvas-status")).toContainText(
    "This frame is showing another page",
  );
  expect(source()).toBe(before);
  await page.reload();
  await drawn(page);
  await shelf(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Staff picks",
  );
});

test("an agent reads the selection over MCP", async ({ page }) => {
  const ask = () => {
    const done = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "..", "src", "cli.ts"), "mcp", PROJECT],
      {
        input:
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_selection", arguments: {} },
          }) + "\n",
        encoding: "utf8",
      },
    );
    return JSON.parse(JSON.parse(done.stdout).result.content[0].text);
  };
  await shelf(page).getByText("Ada Okafor").click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<book-card>",
  );
  await expect.poll(ask).toMatchObject({
    selected: "element",
    element: {
      tag: "book-card",
      file: "src/pages/shelf.html",
      line: 12,
      props: { title: "Practical Type Systems", author: "Ada Okafor" },
    },
  });
});

test("a change to a file that changed since it was drawn is refused", async ({
  page,
}) => {
  await shelf(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
    "Staff picks",
  );
  const selection = JSON.parse(
    readFileSync(join(PROJECT, ".bascik", "studio", "selection.json"), "utf8"),
  ) as { at: string; version: string };
  writeFileSync(
    SHELF,
    SHELF_HTML.replace("Staff picks</h1>", "Our picks</h1>"),
  );
  const response = await page.request.post("/api/element", {
    data: {
      at: selection.at,
      version: selection.version,
      op: "text",
      text: "Mine",
    },
  });
  expect(response.status()).toBe(400);
  expect((await response.json()).error).toMatch(/changed since this was drawn/);
  expect(source()).toContain("<h1>Our picks</h1>");
});

test("a link shows where it goes, and its settings change the file", async ({
  page,
}) => {
  await shelf(page).getByRole("link", { name: "About the shop" }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<a>");
  const goes = page.getByTestId("studio-inspector-setting-href");
  await expect(goes).toHaveValue("/about");
  // A heading has no settings: the group is the link's own.
  await expect(page.getByTestId("studio-inspector-settings")).toBeVisible();

  await goes.fill("/about?from=shelf&x=1");
  await goes.press("Enter");
  await expect
    .poll(source)
    .toContain('<a href="/about?from=shelf&amp;x=1">About the shop</a>');
  await drawn(page);

  // The panel follows the element: the next change is made to it as it is.
  const tab = page.getByTestId("studio-inspector-setting-target");
  await expect(tab).not.toBeChecked();
  await tab.check();
  await expect.poll(source).toContain('target="_blank"');
  await expect(tab).toBeChecked();
  await tab.uncheck();
  await expect.poll(source).not.toContain("target=");

  // "Opens in a new tab" is on only for target="_blank": another target
  // the author wrote is not shown as a new tab.
  writeFileSync(
    SHELF,
    source().replace('<a href="', () => '<a target="_self" href="'),
  );
  // The frame shows the file as written before the link is picked again.
  await expect(
    shelf(page).getByRole("link", { name: "About the shop" }),
  ).toHaveAttribute("target", "_self");
  await drawn(page);
  await shelf(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  await shelf(page).getByRole("link", { name: "About the shop" }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<a>");
  await expect(
    page.getByTestId("studio-inspector-setting-target"),
  ).not.toBeChecked();

  // An address that would run code is refused, said, and not written.
  const before = source();
  const again = page.getByTestId("studio-inspector-setting-href");
  await again.fill("javascript:alert(1)");
  await again.press("Enter");
  await expect(page.getByTestId("studio-inspector-note")).toContainText(
    "href cannot be a javascript: address",
  );
  expect(source()).toBe(before);

  await shelf(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  await expect(page.getByTestId("studio-inspector-settings")).toBeHidden();
});

test("the design settings offered first fit what is selected", async ({
  page,
}) => {
  // Inside the card: its title is text, so text settings come first.
  await shelf(page).getByText("Refactoring the Monolith").dblclick();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h2>");
  const add = page.getByTestId("studio-inspector-add-style");
  await expect(add).toHaveAttribute("data-kind", "text");
  const groups = add.locator("optgroup");
  await expect(groups).toHaveCount(2);
  await expect(groups.first()).toHaveAttribute("label", "Text");
  // font-size is set by the rule already, so it is a row, not an offer.
  await expect(groups.first().locator("option").first()).toHaveText("color");
  await expect(add.locator('option[value="font-size"]')).toHaveCount(0);
  await expect(groups.nth(1)).toHaveAttribute("label", "More");
  // Nothing is hidden: a setting that is not a text one can still be added.
  await expect(add.locator('option[value="box-shadow"]')).toHaveCount(1);
});

test("the arrow keys step a number, shown before it is saved; a spacing value opens into its four sides", async ({
  page,
}) => {
  const file = join(
    PROJECT,
    "src",
    "components",
    "book-card",
    "book-card.html",
  );
  const before = readFileSync(file, "utf8");
  const cards = shelf(page).getByTestId("book-card");
  try {
    await cards.first().click();
    await page.getByTestId("studio-inspector-enter").click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<article>",
    );
    const padding = page.getByTestId("studio-inspector-padding");
    await expect(padding).toHaveValue("1rem");

    // Up one step: every card shows it, and the file is not written yet.
    await padding.focus();
    await padding.press("ArrowUp");
    await expect(padding).toHaveValue("1.1rem");
    await expect(cards.nth(2)).toHaveCSS("padding-top", "17.6px");
    expect(readFileSync(file, "utf8")).toBe(before);
    // Escape puts back what was there, on the canvas too.
    await padding.press("Escape");
    await expect(padding).toHaveValue("1rem");
    await expect(cards.nth(2)).toHaveCSS("padding-top", "16px");
    expect(readFileSync(file, "utf8")).toBe(before);

    // Shift is a larger step; Enter saves it, once, in the component.
    await padding.press("Shift+ArrowUp");
    await expect(padding).toHaveValue("2rem");
    await padding.press("Enter");
    await expect
      .poll(() => readFileSync(file, "utf8"))
      .toBe(before.replace("padding: 1rem;", "padding: 2rem;"));
    await expect(cards.nth(2)).toHaveCSS("padding-top", "32px");

    // Each side: four fields, read from the one value.
    const each = page.getByTestId("studio-inspector-padding-each");
    await expect(each).toHaveAttribute("aria-expanded", "false");
    await each.click();
    for (const side of ["top", "right", "bottom", "left"]) {
      await expect(
        page.getByTestId(`studio-inspector-padding-${side}`),
      ).toHaveValue("2rem");
    }
    const left = page.getByTestId("studio-inspector-padding-left");
    await left.fill("8px");
    await left.press("Enter");
    await expect
      .poll(() => readFileSync(file, "utf8"))
      .toBe(before.replace("padding: 1rem;", "padding: 2rem 2rem 2rem 8px;"));
    // The panel is drawn again with the sides still open, and the one
    // field shows the whole value.
    await expect(
      page.getByTestId("studio-inspector-padding-each"),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("studio-inspector-padding")).toHaveValue(
      "2rem 2rem 2rem 8px",
    );
    await expect(page.getByTestId("studio-inspector-padding-left")).toHaveValue(
      "8px",
    );
    await expect(cards.nth(1)).toHaveCSS("padding-left", "8px");

    // Stepping one side, then leaving the field, saves the whole value in
    // its shortest form.
    const right = page.getByTestId("studio-inspector-padding-right");
    await right.focus();
    await right.press("Home");
    await right.press("ArrowDown");
    await expect(right).toHaveValue("1.9rem");
    await page.getByTestId("studio-inspector-heading").click();
    await expect
      .poll(() => readFileSync(file, "utf8"))
      .toBe(before.replace("padding: 1rem;", "padding: 2rem 1.9rem 2rem 8px;"));
    expect(readFileSync(file, "utf8")).not.toContain("style=");

    // The panel is drawn again from the saved file before the next step.
    await expect(page.getByTestId("studio-inspector-padding")).toHaveValue(
      "2rem 1.9rem 2rem 8px",
    );
    await drawn(page);

    // Two values in one side's field are refused, said, and not written.
    const written = readFileSync(file, "utf8");
    const top = page.getByTestId("studio-inspector-padding-top");
    await top.fill("1px 2px");
    await top.press("Enter");
    await expect(page.getByTestId("studio-inspector-note")).toContainText(
      'padding top takes one value, such as 8px or a token. "1px 2px" is more than one.',
    );
    expect(readFileSync(file, "utf8")).toBe(written);
    await top.fill("2rem");

    // Step one side, Tab to the next and step it before leaving: both
    // steps are kept, and the keyboard stays in the field it moved to.
    await top.focus();
    await top.press("ArrowUp");
    await expect(top).toHaveValue("2.1rem");
    await top.press("Tab");
    const next = page.getByTestId("studio-inspector-padding-right");
    await next.press("ArrowUp");
    await next.press("Tab");
    await expect
      .poll(() => readFileSync(file, "utf8"))
      .toContain("padding: 2.1rem 2rem 2rem 8px;");
    // A value that is not a spacing value has no sides to open.
    await expect(
      page.getByTestId("studio-inspector-border-radius-each"),
    ).toHaveCount(0);
  } finally {
    writeFileSync(file, before);
  }
});

test("the server says which words of a drawn page can be typed over, and writes new ones among a link's tags", async ({
  page,
}) => {
  const file = "src/pages/shelf.html";
  writeFileSync(
    SHELF,
    SHELF_HTML.replace(
      '<p><a href="/about">About the shop</a></p>',
      '<p>\n        Read &copy; <a href="/about">the <b>rules</b></a>,<br />\n        <img src="/x.png" alt="" /> then buy\n      </p>',
    ),
  );
  await showsFile(page);
  const response = await page.request.get(
    `/api/words?file=${file}&file=src/components/book-card/book-card.html&file=package.json`,
  );
  expect(response.status()).toBe(200);
  const { files } = await response.json();
  expect(files[file].version).toBe(textHash(source()));
  expect(files["package.json"]).toEqual({ error: expect.any(String) });

  // Each mark is one the page draws, with the same elements among its words.
  const marksIn = (of: Locator) =>
    of.evaluateAll((all) =>
      all.map((each) => each.getAttribute("data-bascik-at")),
    );
  const text = shelf(page).locator("main > p");
  const [at] = await marksIn(text);
  const among = await marksIn(text.locator("> *"));
  expect(among).toHaveLength(3);
  expect(files[file].words[at!]).toEqual({ kind: "words", children: among });
  const title = shelf(page).getByText("Practical Type Systems");
  const [prop] = await marksIn(title);
  expect(files[prop!.replace(/:\d+:\d+$/, "")].words[prop!]).toEqual({
    kind: "prop",
    name: "title",
  });

  const [link, line, picture] = among;
  const saved = await page.request.post("/api/element", {
    data: {
      op: "words",
      at,
      version: files[file].version,
      pieces: [
        "Read © ",
        { at: link, pieces: ["all <i>\nof it"] },
        ",",
        { at: line },
        { at: picture },
        " then buy",
      ],
    },
  });
  expect(saved.status()).toBe(200);
  expect(source()).toContain(
    '<p>\n        Read &copy; <a href="/about">all &lt;i&gt;<br />of it</a>,<br />\n        <img src="/x.png" alt="" /> then buy\n      </p>',
  );
  await expect(text).toHaveText("Read © all <i>of it, then buy");
  await expect(text.locator("i, b")).toHaveCount(0);

  expect((await page.request.get("/api/words")).status()).toBe(400);
});
