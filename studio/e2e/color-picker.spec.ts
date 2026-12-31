import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PROJECT_PORT } from "../playwright.config.ts";
import { choose, openPages } from "./menu.ts";

// The inspector's color picker: a swatch on a color row is the browser's own
// color input. While a color is picked (the input's `input` events) every
// frame shows it and no file changes; the commit (`change`) saves it where a
// typed value is saved, the component's scoped CSS or the site token, never
// a style attribute; a pick that is dismissed, left for another element, or
// refused by the server is taken off the frames again.

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const SRC = join(PROJECT, "src");
const PALETTE = join(SRC, "pages", "palette.html");
const CARD = join(SRC, "components", "book-card", "book-card.html");
const STYLES = join(SRC, "pages", "css", "styles.css");
const read = (file: string) => readFileSync(file, "utf8");
const CARD_BEFORE = read(CARD);
const STYLES_BEFORE = read(STYLES);

/** The fixture with a light-dark() token, a rule that uses it, and a variant. */
const INK = "light-dark(#1a1a1a, #f0f0f0)";
const STYLES_CSS = STYLES_BEFORE.replace(
  "  --color-surface:",
  `  --color-ink: ${INK};\n  --color-surface:`,
);
const CARD_HTML = CARD_BEFORE.replace(
  "    font-size: 1.125rem;\n",
  "    font-size: 1.125rem;\n    color: var(--color-ink);\n",
).replace(
  "  }\n</style>",
  '  }\n  .card[data-variant="featured"] {\n    border-color: #336699;\n  }\n</style>',
);
const PALETTE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Staff picks</title>
    <link rel="stylesheet" href="/css/styles.css" />
  </head>
  <body>
    <main>
      <h1>Staff picks</h1>
      <book-card
        data-bascik-prop-title="Refactoring the Monolith"
        data-bascik-prop-author="Grace Lin"
      />
      <book-card
        data-bascik-prop-title="Practical Type Systems"
        data-bascik-prop-author="Ada Okafor"
        data-variant="featured"
      />
    </main>
  </body>
</html>
`;

const GRAY = "rgb(107, 104, 98)";
const INK_LIGHT = "rgb(26, 26, 26)";
const RED = "rgb(255, 0, 0)";

const frame = (page: Page, name: string) =>
  page
    .getByTestId("studio-frame")
    .filter({ hasText: name })
    .frameLocator("iframe");
const palette = (page: Page) => frame(page, "palette.html");
const card = (page: Page, name: string, author: string) =>
  frame(page, name).getByTestId("book-card").filter({ hasText: author });

/** Drag in the picker: the color input's `input` event, with no commit. */
const drag = (swatch: Locator, hex: string) =>
  swatch.evaluate((input: HTMLInputElement, value) => {
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, hex);
/** The picker commits: the color input's `change` event. */
const commit = (swatch: Locator) =>
  swatch.evaluate((input) =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );

/** Every `style` attribute written in the project's source: there are none. */
function styleAttributes(folder = SRC): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return styleAttributes(path);
    return /\.html$/.test(entry.name) && /\sstyle\s*=/.test(read(path))
      ? [path]
      : [];
  });
}

/** Write a fixture file only when it differs, so nothing reloads for nothing. */
const put = (file: string, text: string) => {
  if (!existsSync(file) || read(file) !== text) writeFileSync(file, text);
};

/**
 * The token as each frame's root element carries it (a preview), or "".
 * A frame that is reloading at that moment has no document to ask: the
 * answer is then "reloading", which no test expects, so a poll asks again.
 */
const rootInk = (page: Page, name: string) =>
  frame(page, name)
    .locator("html")
    .evaluate((root: HTMLElement) => root.style.getPropertyValue("--color-ink"))
    .catch((error: unknown) => {
      if (/Execution context was destroyed|Frame was detached/.test(`${error}`))
        return "reloading";
      throw error;
    });

test.beforeEach(async ({ page }) => {
  put(STYLES, STYLES_CSS);
  put(CARD, CARD_HTML);
  put(PALETTE, PALETTE_HTML);
  // A frame that loads while the dev server is still taking in a changed
  // stylesheet gets the old one and no reload after it (its live-reload
  // connection opens after the reload went out), so wait until the server
  // serves the stylesheet as written before the canvas is opened.
  await expect
    .poll(async () =>
      (await fetch(`http://localhost:${PROJECT_PORT}/css/styles.css`)).text(),
    )
    .toBe(STYLES_CSS);
  // The page this spec writes is opened, as the navigator opens it.
  await openPages(page, "palette.html");
  await page.goto("/");
  // The frames show the files as they are now, not as a test before left them.
  for (const name of ["palette.html", "index.html"]) {
    await expect(card(page, name, "Grace Lin").locator("h2")).toHaveCSS(
      "color",
      INK_LIGHT,
      { timeout: 15_000 },
    );
    await expect(card(page, name, "Grace Lin").locator("p")).toHaveCSS(
      "color",
      GRAY,
    );
  }
  await expect(card(page, "palette.html", "Ada Okafor")).toHaveCSS(
    "border-top-color",
    "rgb(51, 102, 153)",
  );
  await choose(page, "view", "zoom-fit");
});
test.afterAll(() => {
  rmSync(PALETTE, { force: true });
  writeFileSync(CARD, CARD_BEFORE);
  writeFileSync(STYLES, STYLES_BEFORE);
});

test("dragging in the picker shows the color in every frame, and no file changes", async ({
  page,
}) => {
  await palette(page).getByText("Grace Lin").dblclick();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<p>");
  const swatch = page.getByTestId("studio-inspector-color-pick");
  // The swatch shows the rule's color, and is a labeled color input.
  await expect(swatch).toHaveValue("#6b6862");
  await expect(swatch).toHaveAttribute("type", "color");
  await expect(swatch).toHaveAccessibleName("Pick a color for color");
  const box = (await swatch.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);

  await drag(swatch, "#ff0000");
  // Every element the rule styles, in every frame that draws the component.
  for (const name of ["palette.html", "index.html"]) {
    for (const author of ["Grace Lin", "Ada Okafor"]) {
      await expect(card(page, name, author).locator("p")).toHaveCSS(
        "color",
        RED,
      );
    }
    // Only the rule's elements: the title keeps its own color.
    await expect(card(page, name, "Grace Lin").locator("h2")).toHaveCSS(
      "color",
      INK_LIGHT,
    );
  }
  await drag(swatch, "#0000ff");
  await expect(card(page, "index.html", "Ada Okafor").locator("p")).toHaveCSS(
    "color",
    "rgb(0, 0, 255)",
  );
  // Nothing is written while the color is picked.
  expect(read(CARD)).toBe(CARD_HTML);
  expect(read(PALETTE)).toBe(PALETTE_HTML);
  expect(styleAttributes()).toEqual([]);
  // The typed value is still the file's.
  await expect(page.getByTestId("studio-inspector-color")).toHaveValue(
    "#6b6862",
  );
});

test("the commit saves the color in the component's CSS, never a style attribute", async ({
  page,
}) => {
  await palette(page).getByText("Grace Lin").dblclick();
  const swatch = page.getByTestId("studio-inspector-color-pick");
  await expect(swatch).toHaveValue("#6b6862");
  await drag(swatch, "#ff0000");
  await expect(card(page, "palette.html", "Grace Lin").locator("p")).toHaveCSS(
    "color",
    RED,
  );
  await commit(swatch);

  await expect
    .poll(() => read(CARD))
    .toBe(CARD_HTML.replace("color: #6b6862;", "color: #ff0000;"));
  expect(read(PALETTE)).toBe(PALETTE_HTML);
  expect(styleAttributes()).toEqual([]);
  // The frames are drawn again from the file: red from the component's CSS,
  // with no style of the element's own left from the preview.
  for (const name of ["palette.html", "index.html"]) {
    const author = card(page, name, "Ada Okafor").locator("p");
    await expect(author).not.toHaveAttribute("style", /.*/, {
      timeout: 15_000,
    });
    await expect(author).toHaveCSS("color", RED);
  }
  // The row is drawn again from the file, and the swatch keeps the keyboard.
  await expect(page.getByTestId("studio-inspector-color")).toHaveValue(
    "#ff0000",
  );
  await expect(swatch).toHaveValue("#ff0000");
  await expect(swatch).toBeFocused();
  await expect(page.getByTestId("studio-inspector-note")).toHaveText("");
});

test("a frame that loads again while a color is picked shows it again; once saved, it draws from the file", async ({
  page,
}) => {
  // A reload from an earlier save can land after the next drag began (CI
  // saw it on a slow runner): the frame comes back from the file.
  await palette(page).getByText("Grace Lin").dblclick();
  const swatch = page.getByTestId("studio-inspector-color-pick");
  await expect(swatch).toHaveValue("#6b6862");
  await drag(swatch, "#ff0000");
  const author = card(page, "index.html", "Ada Okafor").locator("p");
  await expect(author).toHaveCSS("color", RED);
  // The frame loads again, as a late reload would.
  await author
    .evaluate(() => {
      (window as { before?: boolean }).before = true;
      location.reload();
    })
    .catch(() => {});
  await expect
    .poll(() =>
      author
        .evaluate(() => (window as { before?: boolean }).before ?? false)
        .catch(() => true),
    )
    .toBe(false);
  await expect(author).toHaveCSS("color", RED);
  expect(read(CARD)).toBe(CARD_HTML);
  // Saved: the frames draw it from the file, and no element keeps a style.
  await commit(swatch);
  await expect
    .poll(() => read(CARD))
    .toBe(CARD_HTML.replace("color: #6b6862;", "color: #ff0000;"));
  await expect(author).not.toHaveAttribute("style", /.*/, { timeout: 15_000 });
  await expect(author).toHaveCSS("color", RED);
  expect(styleAttributes()).toEqual([]);
});

test("a variant's color is previewed only on the elements that pick the variant", async ({
  page,
}) => {
  await palette(page).getByText("Ada Okafor").click();
  await expect(page.getByTestId("studio-inspector-style-where")).toHaveText(
    /^Variant featured of book-card/,
  );
  const swatch = page.getByTestId("studio-inspector-border-color-pick");
  await expect(swatch).toHaveValue("#336699");
  await expect(swatch).toHaveAccessibleName("Pick a color for border-color");
  await drag(swatch, "#ff0000");
  await expect(card(page, "palette.html", "Ada Okafor")).toHaveCSS(
    "border-top-color",
    RED,
  );
  // The other card of the page, and the home page's cards, do not pick it.
  for (const [name, author] of [
    ["palette.html", "Grace Lin"],
    ["index.html", "Grace Lin"],
    ["index.html", "Ada Okafor"],
  ] as const) {
    await expect(card(page, name, author)).toHaveCSS(
      "border-top-color",
      "rgb(216, 212, 204)",
    );
    await expect(card(page, name, author)).not.toHaveAttribute("style", /.*/);
  }
  expect(read(CARD)).toBe(CARD_HTML);

  await commit(swatch);
  await expect
    .poll(() => read(CARD))
    .toBe(
      CARD_HTML.replace("border-color: #336699;", "border-color: #ff0000;"),
    );
  expect(read(PALETTE)).toBe(PALETTE_HTML);
  expect(styleAttributes()).toEqual([]);
});

test("a token's swatches edit the token: each side of light-dark(), previewed in every frame", async ({
  page,
}) => {
  await palette(page).getByText("Refactoring the Monolith").dblclick();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h2>");
  await expect(page.getByTestId("studio-inspector-color")).toHaveValue(
    "var(--color-ink)",
  );
  const light = page.getByTestId("studio-inspector-color-pick-light");
  const dark = page.getByTestId("studio-inspector-color-pick-dark");
  await expect(light).toHaveValue("#1a1a1a");
  await expect(dark).toHaveValue("#f0f0f0");
  await expect(light).toHaveAccessibleName("Pick a color for color (light)");
  await expect(dark).toHaveAccessibleName("Pick a color for color (dark)");
  // Their words are shown, and the row says what a pick changes.
  await expect(page.getByText("Light", { exact: true })).toBeVisible();
  await expect(page.getByText("Dark", { exact: true })).toBeVisible();
  await expect(
    page.getByTestId("studio-inspector-color-token-note"),
  ).toHaveText(
    "A pick changes the token --color-ink in src/pages/css/styles.css: every use of it changes.",
  );
  // One swatch per side, none inside the field.
  await expect(page.getByTestId("studio-inspector-color-pick")).toHaveCount(0);

  // The dark side, dragged: every frame's root carries the picked color, so
  // it shows in whichever scheme the frame is in (these are light).
  await drag(dark, "#00ff00");
  for (const name of ["palette.html", "index.html", "about.html"]) {
    await expect.poll(() => rootInk(page, name)).toBe("#00ff00");
  }
  for (const name of ["palette.html", "index.html"]) {
    await expect(card(page, name, "Ada Okafor").locator("h2")).toHaveCSS(
      "color",
      "rgb(0, 255, 0)",
    );
  }
  expect(read(STYLES)).toBe(STYLES_CSS);
  expect(read(CARD)).toBe(CARD_HTML);

  // Committed: the token's dark side changes in the global stylesheet, and
  // its light side stays as written. The rule still says var(--color-ink).
  await commit(dark);
  const darkSet = STYLES_CSS.replace(INK, "light-dark(#1a1a1a, #00ff00)");
  await expect.poll(() => read(STYLES)).toBe(darkSet);
  expect(read(CARD)).toBe(CARD_HTML);
  expect(styleAttributes()).toEqual([]);
  // Drawn again from the stylesheet: no preview left, the light side shows.
  for (const name of ["palette.html", "index.html"]) {
    await expect.poll(() => rootInk(page, name), { timeout: 15_000 }).toBe("");
    await expect(card(page, name, "Grace Lin").locator("h2")).toHaveCSS(
      "color",
      INK_LIGHT,
    );
  }
  await expect(dark).toHaveValue("#00ff00");
  await expect(light).toHaveValue("#1a1a1a");

  // The light side next, from the token as it is now: the dark side is kept.
  await drag(light, "#0000ff");
  await commit(light);
  await expect
    .poll(() => read(STYLES))
    .toBe(STYLES_CSS.replace(INK, "light-dark(#0000ff, #00ff00)"));
  for (const name of ["palette.html", "index.html"]) {
    await expect(card(page, name, "Grace Lin").locator("h2")).toHaveCSS(
      "color",
      "rgb(0, 0, 255)",
      { timeout: 15_000 },
    );
  }
  await expect(light).toHaveValue("#0000ff");
  await expect(page.getByTestId("studio-inspector-note")).toHaveText("");
});

test("both sides of light-dark() picked before the first is answered are both saved", async ({
  page,
}) => {
  await palette(page).getByText("Refactoring the Monolith").dblclick();
  const light = page.getByTestId("studio-inspector-color-pick-light");
  const dark = page.getByTestId("studio-inspector-color-pick-dark");
  await expect(light).toHaveValue("#1a1a1a");
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route("**/api/tokens", async (route) => {
    const response = await route.fetch();
    if (route.request().method() === "POST") await released;
    await route.fulfill({ response });
  });
  await drag(light, "#0000ff");
  await commit(light);
  await expect
    .poll(() => read(STYLES))
    .toBe(STYLES_CSS.replace(INK, "light-dark(#0000ff, #f0f0f0)"));
  await drag(dark, "#00ff00");
  await commit(dark);
  release();
  await expect
    .poll(() => read(STYLES))
    .toBe(STYLES_CSS.replace(INK, "light-dark(#0000ff, #00ff00)"));
  await expect(light).toHaveValue("#0000ff");
  await expect(dark).toHaveValue("#00ff00");
  await expect(page.getByTestId("studio-inspector-note")).toHaveText("");
});

test("a pick that is dismissed, or left for another element, is taken off the frames", async ({
  page,
}) => {
  await palette(page).getByText("Grace Lin").dblclick();
  const swatch = page.getByTestId("studio-inspector-color-pick");
  await expect(swatch).toHaveValue("#6b6862");
  const authors = ["palette.html", "index.html"].map((name) =>
    card(page, name, "Grace Lin").locator("p"),
  );
  const cleared = async () => {
    for (const author of authors) {
      await expect(author).toHaveCSS("color", GRAY);
      await expect(author).not.toHaveAttribute("style", /.*/);
    }
  };

  // Dismissed: the swatch loses the keyboard with nothing committed.
  await drag(swatch, "#ff0000");
  for (const author of authors) await expect(author).toHaveCSS("color", RED);
  await swatch.blur();
  await cleared();
  await expect(swatch).toHaveValue("#6b6862");

  // Back on the color it had: nothing to save, and nothing left showing.
  await drag(swatch, "#ff0000");
  await drag(swatch, "#6b6862");
  await commit(swatch);
  await cleared();

  // Another element is selected while a color is picked.
  await drag(swatch, "#ff0000");
  for (const author of authors) await expect(author).toHaveCSS("color", RED);
  await palette(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  await cleared();

  // A token's preview goes the same way.
  await palette(page).getByText("Refactoring the Monolith").dblclick();
  const light = page.getByTestId("studio-inspector-color-pick-light");
  await drag(light, "#ff0000");
  await expect.poll(() => rootInk(page, "index.html")).toBe("#ff0000");
  await light.blur();
  for (const name of ["palette.html", "index.html", "about.html"]) {
    await expect.poll(() => rootInk(page, name)).toBe("");
  }
  await expect(palette(page).locator("html")).not.toHaveAttribute(
    "style",
    /.*/,
  );
  expect(read(CARD)).toBe(CARD_HTML);
  expect(read(STYLES)).toBe(STYLES_CSS);
});

test("a refused save says why and takes the preview off the frames", async ({
  page,
}) => {
  // The component changes on disk after the element was drawn.
  await palette(page).getByText("Grace Lin").dblclick();
  const swatch = page.getByTestId("studio-inspector-color-pick");
  await expect(swatch).toHaveValue("#6b6862");
  // The words the double click opened are left: the page is drawn again.
  await page.keyboard.press("Escape");
  const changed = CARD_HTML.replace(
    "margin: 0.25rem 0 0;",
    "margin: 0.5rem 0 0;",
  );
  writeFileSync(CARD, changed);
  const author = card(page, "palette.html", "Grace Lin").locator("p");
  await expect(author).toHaveCSS("margin-top", "8px", { timeout: 15_000 });

  await drag(swatch, "#ff0000");
  await expect(author).toHaveCSS("color", RED);
  await commit(swatch);
  await expect(page.getByTestId("studio-inspector-note")).toHaveText(
    /changed since this was drawn\. Select the element again\.$/,
  );
  for (const name of ["palette.html", "index.html"]) {
    const each = card(page, name, "Grace Lin").locator("p");
    await expect(each).toHaveCSS("color", GRAY);
    await expect(each).not.toHaveAttribute("style", /.*/);
  }
  await expect(swatch).toHaveValue("#6b6862");
  expect(read(CARD)).toBe(changed);

  // The token changes on disk after its swatches were drawn.
  await palette(page).getByText("Refactoring the Monolith").dblclick();
  const light = page.getByTestId("studio-inspector-color-pick-light");
  await expect(light).toHaveValue("#1a1a1a");
  await page.keyboard.press("Escape");
  const moved = STYLES_CSS.replace(INK, "light-dark(#222222, #f0f0f0)");
  writeFileSync(STYLES, moved);
  const title = card(page, "palette.html", "Grace Lin").locator("h2");
  await expect(title).toHaveCSS("color", "rgb(34, 34, 34)", {
    timeout: 15_000,
  });
  await drag(light, "#ff0000");
  await expect(title).toHaveCSS("color", RED);
  await commit(light);
  await expect(page.getByTestId("studio-inspector-note")).toHaveText(
    "--color-ink changed since it was drawn: it is light-dark(#222222, #f0f0f0) in src/pages/css/styles.css. Select the element again.",
  );
  for (const name of ["palette.html", "index.html", "about.html"]) {
    await expect.poll(() => rootInk(page, name)).toBe("");
  }
  await expect(title).toHaveCSS("color", "rgb(34, 34, 34)");
  await expect(light).toHaveValue("#1a1a1a");
  expect(read(STYLES)).toBe(moved);
  expect(styleAttributes()).toEqual([]);
});

test("a color no picker can hold has no swatch and says why; typed values work as before", async ({
  page,
}) => {
  await palette(page).getByText("Grace Lin").dblclick();
  const field = page.getByTestId("studio-inspector-color");
  await expect(field).toHaveValue("#6b6862");
  // Typed, with alpha: saved as typed, and no swatch that would drop it.
  await field.fill("rgb(0 0 0 / 0.5)");
  await field.press("Enter");
  await expect
    .poll(() => read(CARD))
    .toBe(CARD_HTML.replace("color: #6b6862;", "color: rgb(0 0 0 / 0.5);"));
  const none = page.getByTestId("studio-inspector-color-no-pick");
  await expect(none).toHaveAttribute(
    "title",
    "No color picker for color: it has transparency, which the picker would drop. Type the value.",
  );
  await expect(page.getByTestId("studio-inspector-color-pick")).toHaveCount(0);
  // A named color typed in gets its swatch.
  await expect(field).toHaveValue("rgb(0 0 0 / 0.5)");
  await field.fill("rebeccapurple");
  await field.press("Enter");
  await expect(page.getByTestId("studio-inspector-color-pick")).toHaveValue(
    "#663399",
  );
  // A property that is not a color has neither.
  await expect(page.getByTestId("studio-inspector-margin")).toBeVisible();
  await expect(page.getByTestId("studio-inspector-margin-pick")).toHaveCount(0);
  await expect(page.getByTestId("studio-inspector-margin-no-pick")).toHaveCount(
    0,
  );
  // A color row just added shows no color, and can be picked.
  await page
    .getByTestId("studio-inspector-add-style")
    .selectOption("background");
  const added = page.getByTestId("studio-inspector-background-pick");
  await expect(added).toHaveAttribute("data-unset", "");
  await drag(added, "#ffff00");
  const author = card(page, "index.html", "Ada Okafor").locator("p");
  await expect(author).toHaveCSS("background-color", "rgb(255, 255, 0)");
  expect(read(CARD)).not.toContain("#ffff00");
  await commit(added);
  await expect.poll(() => read(CARD)).toContain("background: #ffff00;");
  await expect(author).not.toHaveAttribute("style", /.*/, { timeout: 15_000 });
  await expect(author).toHaveCSS("background-color", "rgb(255, 255, 0)");
  expect(styleAttributes()).toEqual([]);
});
