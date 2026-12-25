import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_PORT } from "../playwright.config.ts";

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const INDEX = join(PROJECT, "src", "pages", "index.html");
const CARD = join(PROJECT, "src", "components", "book-card", "book-card.html");
const STYLES = join(PROJECT, "src", "pages", "css", "styles.css");
const read = (file: string) => readFileSync(file, "utf8");
const INDEX_HTML = read(INDEX);
const CARD_HTML = read(CARD);

const home = (page: Page) =>
  page
    .getByTestId("studio-frame")
    .filter({ hasText: "index.html" })
    .frameLocator("iframe");
/** Its page said it is ready: until then the frame takes no pointer (the
 * canvas under it gets a click), so a click before it selects nothing. */
const takesClicks = (page: Page) =>
  expect(
    page.getByTestId("studio-frame").filter({ hasText: "index.html" }),
  ).not.toHaveAttribute("data-waiting");
const title = (page: Page, author: string) =>
  home(page).getByTestId("book-card").filter({ hasText: author }).locator("h2");

/** The fixture's --color-accent. */
const ACCENT = "rgb(42, 96, 0)";

/** Written back only when changed: a write with the same text still makes
 * the dev server build and the frame reload, and a click in the old page
 * just before that reload selects nothing ("That could not be selected"). */
const restore = (file: string, text: string) => {
  if (read(file) !== text) writeFileSync(file, text);
};

/**
 * The frame has drawn the component as it is now: it holds the variant's rule. Until then a click selects in a
 * page that is about to be replaced, and the selection goes with it.
 */
const drawnWithVariant = (page: Page, name: string) =>
  drawnWith(page, `data-variant="${name}"`);

test.beforeEach(async ({ page }) => {
  restore(INDEX, INDEX_HTML);
  restore(CARD, CARD_HTML);
  // The dev server has taken both in: its page has no variant from the test
  // before, so no reload of that is still to come under the first click.
  await expect
    .poll(async () => (await fetch(`http://localhost:${PROJECT_PORT}/`)).text())
    .not.toMatch(/data-variant="?\w/);
  await page.goto("/");
  await expect(home(page).getByTestId("book-card")).toHaveCount(2);
  await takesClicks(page);
});
test.afterAll(() => {
  writeFileSync(INDEX, INDEX_HTML);
  writeFileSync(CARD, CARD_HTML);
});

test("a new variant on one of two cards changes only that card, in the page and the component", async ({
  page,
}) => {
  await home(page).getByText("Ada Okafor").click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<book-card>",
  );
  const variant = page.getByTestId("studio-inspector-variant");
  await expect(variant.locator("option")).toHaveText(["None", "New variant…"]);
  await variant.selectOption("+new");
  await page.getByTestId("studio-inspector-new-variant-name").fill("featured");
  await page.getByTestId("studio-inspector-new-variant-make").click();

  await expect(page.getByTestId("studio-inspector-style-where")).toHaveText(
    "Variant featured of book-card: every instance that picks it changes.",
  );
  await expect(variant).toHaveValue("featured");
  // The page picks it on the second tag only; the component has its rule.
  expect(read(INDEX)).toBe(
    INDEX_HTML.replace(
      'data-bascik-prop-author="Ada Okafor"\n',
      'data-bascik-prop-author="Ada Okafor"\n        data-variant="featured"\n',
    ),
  );
  expect(read(CARD)).toBe(
    CARD_HTML.replace(
      "  }\n</style>",
      '  }\n  .card[data-variant="featured"] {\n  }\n</style>',
    ),
  );

  // A new variant's rule sets nothing: no style rows, only "Add a style".
  await expect(page.getByTestId("studio-inspector-style")).toHaveCount(0);
  // A token in the variant's color field writes var(--…) into its rule.
  await page.getByTestId("studio-inspector-add-style").selectOption("color");
  const token = page.getByTestId("studio-inspector-color-token");
  await expect(token.locator("optgroup").first()).toHaveAttribute(
    "label",
    "Colors",
  );
  await token.selectOption("--color-accent");
  await expect(page.getByTestId("studio-inspector-color")).toHaveValue(
    "var(--color-accent)",
  );
  await expect(title(page, "Ada Okafor")).toHaveCSS("color", ACCENT);
  await expect(title(page, "Grace Lin")).not.toHaveCSS("color", ACCENT);
  expect(read(CARD)).toContain(
    '  .card[data-variant="featured"] {\n    color: var(--color-accent);\n  }',
  );
  for (const file of [INDEX, CARD]) expect(read(file)).not.toContain("style=");
  // Once drawn again, the field shows the token it names.
  await expect(token).toHaveValue("--color-accent");

  // The other card picks the same variant from the list.
  await home(page).getByText("Grace Lin").click();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Refactoring the Monolith",
  );
  await expect(variant.locator("option")).toHaveText([
    "None",
    "featured",
    "New variant…",
  ]);
  await variant.selectOption("featured");
  await expect(title(page, "Grace Lin")).toHaveCSS("color", ACCENT);
  expect(read(INDEX).match(/data-variant="featured"/g)).toHaveLength(2);
  expect(read(CARD).match(/data-variant="featured"/g)).toHaveLength(1);

  // None takes it off that card, and the variant stays in the component.
  await variant.selectOption("");
  await expect(title(page, "Grace Lin")).not.toHaveCSS("color", ACCENT);
  expect(read(INDEX).match(/data-variant="featured"/g)).toHaveLength(1);
  expect(read(CARD)).toContain("color: var(--color-accent);");
});

test("a name that is taken is refused with a message, and nothing is written", async ({
  page,
}) => {
  writeFileSync(
    CARD,
    CARD_HTML.replace(
      "</style>",
      '  .card[data-variant="quiet"] {\n    color: gray;\n  }\n</style>',
    ),
  );
  await expect(home(page).getByTestId("book-card")).toHaveCount(2);
  const card = read(CARD);
  await drawnWithVariant(page, "quiet");
  await expect(title(page, "Grace Lin")).toHaveCSS("color", "rgb(0, 0, 0)");
  await home(page).getByText("Ada Okafor").click();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Practical Type Systems",
  );
  const variant = page.getByTestId("studio-inspector-variant");
  await expect(variant.locator("option")).toHaveText([
    "None",
    "quiet",
    "New variant…",
  ]);
  await variant.selectOption("+new");
  await page.getByTestId("studio-inspector-new-variant-name").fill("quiet");
  await page.getByTestId("studio-inspector-new-variant-make").click();
  await expect(page.getByTestId("studio-inspector-note")).toHaveText(
    '<book-card> already has the variant "quiet". Pick it from the list.',
  );
  expect(read(INDEX)).toBe(INDEX_HTML);
  expect(read(CARD)).toBe(card);
});

test("a component's style field offers tokens, and with none it says where it looked", async ({
  page,
}) => {
  // The files were just rewritten, so the frame may redraw under the first
  // click and drop it: click until the selection holds.
  await expect(async () => {
    await home(page).getByText("Grace Lin").dblclick();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<p>",
      { timeout: 2000 },
    );
  }).toPass();
  // The author's rule sets no padding: add its row to see its choices.
  await page.getByTestId("studio-inspector-add-style").selectOption("padding");
  const padding = page.getByTestId("studio-inspector-padding-token");
  await expect(padding.locator("optgroup").first()).toHaveAttribute(
    "label",
    "Lengths",
  );
  await expect(page.getByTestId("studio-inspector-tokens-note")).toBeHidden();

  renameSync(STYLES, `${STYLES}.off`);
  try {
    await home(page).getByText("Ada Okafor").click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<book-card>",
    );
    await home(page).getByText("Grace Lin").dblclick();
    await page
      .getByTestId("studio-inspector-add-style")
      .selectOption("padding");
    await expect(page.getByTestId("studio-inspector-tokens-note")).toHaveText(
      "No design tokens found. The studio looks for custom properties on :root and html in the stylesheets the pages and components link from src/pages: none are linked. /css/styles.css is not a file in src/pages.",
    );
    await expect(
      page.getByTestId("studio-inspector-padding-token"),
    ).toBeHidden();
    await expect(page.getByTestId("studio-inspector-padding")).toBeVisible();
  } finally {
    renameSync(`${STYLES}.off`, STYLES);
  }
});

test("a style set for one variant is not written to the one picked just before it", async ({
  page,
}) => {
  const two = CARD_HTML.replace(
    "</style>",
    '  .card[data-variant="featured"] {\n    color: gray;\n  }\n  .card[data-variant="quiet"] {\n    color: gray;\n  }\n</style>',
  );
  writeFileSync(CARD, two);
  const variant = page.getByTestId("studio-inspector-variant");
  await expect(async () => {
    await home(page).getByText("Ada Okafor").click();
    await expect(variant.locator("option")).toHaveCount(4, { timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await variant.selectOption("featured");
  await expect.poll(() => read(INDEX)).toContain('data-variant="featured"');
  const center = page
    .getByTestId("studio-inspector")
    .locator('button[data-align="center"]');
  await expect(center).toBeVisible();
  const release = await holdChange(page);
  // Picked, and then a style before the panel shows the new one: it waits
  // for that.
  await variant.selectOption("quiet");
  await expect(center).toBeDisabled();
  release();
  await center.click();
  await expect
    .poll(() => read(CARD))
    .toBe(
      two.replace(
        '"quiet"] {\n    color: gray;\n',
        '"quiet"] {\n    color: gray;\n    text-align: center;\n',
      ),
    );
  expect(read(INDEX)).toContain('data-variant="quiet"');
});

/**
 * Wait until a panel that was to be drawn again has been: what a drawing asks
 * the studio for (the element, the tokens, then the components) is asked for
 * and answered once more, after it.
 */
const drawingDone = (page: Page) =>
  page.evaluate(async () => {
    for (const path of ["element", "tokens", "components"])
      await (await fetch(`/api/${path}`)).text();
  });

/**
 * Holds every reload of a frame's page until the returned function is
 * called, which lets them go and waits until the canvas has heard from the
 * new page where the selection is, for which it has the panel drawn again.
 */
async function holdReloads(page: Page): Promise<() => Promise<void>> {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  let held = () => {};
  const reloading = new Promise<void>((done) => (held = done));
  await page.route(
    (url) => url.port === String(PROJECT_PORT) && url.pathname === "/",
    async (route) => {
      held();
      await released;
      await route.continue();
    },
  );
  return async () => {
    await reloading;
    await page.evaluate(() => {
      const heard = new Promise<void>((done) =>
        addEventListener("message", (event) => {
          if (event.data?.type === "path") done();
        }),
      );
      Object.assign(window, { heard });
    });
    release();
    await page.evaluate(() => (window as { heard?: Promise<void> }).heard);
    await drawingDone(page);
  };
}

/** Pick a new variant "featured" for Ada's card; its rule sets nothing. */
async function makeFeatured(page: Page): Promise<void> {
  await home(page).getByText("Ada Okafor").click();
  await page.getByTestId("studio-inspector-variant").selectOption("+new");
  await page.getByTestId("studio-inspector-new-variant-name").fill("featured");
  await page.getByTestId("studio-inspector-new-variant-make").click();
  await expect(page.getByTestId("studio-inspector-style-where")).toHaveText(
    "Variant featured of book-card: every instance that picks it changes.",
  );
}

test("a style just added stays, with what is typed in it, when the frame's reload draws the panel again", async ({
  page,
}) => {
  const reload = await holdReloads(page);
  await makeFeatured(page);
  const made = read(CARD);
  await page.getByTestId("studio-inspector-add-style").selectOption("color");
  const color = page.getByTestId("studio-inspector-color");
  await expect(color).toBeFocused();
  await page.keyboard.type("var(--color-accent");
  await page.keyboard.press("ArrowLeft");
  await reload();

  await expect(color).toHaveValue("var(--color-accent");
  await expect(color).toBeFocused();
  expect(read(CARD)).toBe(made);
  // The keyboard is where it was, and leaving the field saves what it holds.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(")");
  await page.keyboard.press("Tab");
  await expect(title(page, "Ada Okafor")).toHaveCSS("color", ACCENT);
  expect(read(CARD)).toBe(
    made.replace(
      '[data-variant="featured"] {\n',
      '[data-variant="featured"] {\n    color: var(--color-accent);\n',
    ),
  );
  await expect(page.getByTestId("studio-inspector-style")).toHaveCount(1);
});

test("a value typed in an added style is refused, with the reason, when someone else set it meanwhile", async ({
  page,
}) => {
  await makeFeatured(page);
  await page.getByTestId("studio-inspector-add-style").selectOption("color");
  await page.keyboard.type("red");
  await page.getByTestId("studio-inspector-add-style").selectOption("padding");
  await page.keyboard.type("4");
  // The commit of "red" is saved: a row for each, the unsaved one kept last.
  const names = page.getByTestId("studio-inspector-style-name");
  await expect.poll(() => read(CARD)).toContain("    color: red;\n");
  await expect(names).toHaveText(["color", "padding"]);
  await expect(page.getByTestId("studio-inspector-padding")).toHaveValue("4");
  await expect(page.getByTestId("studio-inspector-padding")).toBeFocused();

  // An agent sets the padding meanwhile. What is typed stays, and saving it
  // does not take the agent's value away.
  const set = read(CARD).replace(
    "    color: red;\n",
    "    color: red;\n    padding: 2rem;\n",
  );
  writeFileSync(CARD, set);
  await expect(ada(page)).toHaveCSS("padding-top", "32px");
  await drawingDone(page);
  const padding = page.getByTestId("studio-inspector-padding");
  await expect(padding).toHaveValue("4");
  await expect(padding).toBeFocused();
  await page.keyboard.type("px");
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("studio-inspector-note")).toContainText(
    "changed since this was drawn. Select the element again.",
  );
  await expect(padding).toHaveValue("4px");
  expect(read(CARD)).toBe(set);
  // Selected again, as it says: the panel shows the file.
  await home(page).getByText("Ada Okafor").click();
  await expect(padding).toHaveValue("2rem");
  await expect(names).toHaveText(["color", "padding"]);
  await alignCenter(page).click();
  await expect(names).toHaveText(["color", "padding", "text-align"]);
  expect(read(CARD)).toBe(
    set.replace("2rem;\n", "2rem;\n    text-align: center;\n"),
  );
});

test("a style just added is not carried to another variant or element", async ({
  page,
}) => {
  const made = CARD_HTML.replace(
    "</style>",
    '  .card[data-variant="featured"] {\n  }\n  .card[data-variant="quiet"] {\n    margin: 0;\n  }\n</style>',
  );
  writeFileSync(CARD, made);
  await drawnWithVariant(page, "quiet");
  await home(page).getByText("Ada Okafor").click();
  const variant = page.getByTestId("studio-inspector-variant");
  await variant.selectOption("featured");
  await expect(page.getByTestId("studio-inspector-style-where")).toContainText(
    "Variant featured",
  );
  const names = page.getByTestId("studio-inspector-style-name");
  const add = page.getByTestId("studio-inspector-add-style");
  await add.selectOption("color");
  await expect(names).toHaveText(["color"]);
  await variant.selectOption("quiet");
  await expect(names).toHaveText(["margin"]);

  await add.selectOption("color");
  await expect(names).toHaveText(["margin", "color"]);
  // The page of the variant's save is drawn: a click while it loads selects
  // nothing, and says so.
  await expect(
    home(page).getByTestId("book-card").filter({ hasText: "Ada Okafor" }),
  ).toHaveAttribute("data-variant", "quiet");
  await takesClicks(page);
  await home(page).getByText("Grace Lin").click();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Refactoring the Monolith",
  );
  await expect(names).toHaveCount(0);
  await home(page).getByText("Ada Okafor").click();
  await expect(names).toHaveText(["margin"]);
  expect(read(CARD)).toBe(made);
});

test("a style just added is not carried to another element that picks the same variant", async ({
  page,
}) => {
  const both = INDEX_HTML.replaceAll(
    "<book-card\n",
    '<book-card\n        data-variant="featured"\n',
  );
  const made = CARD_HTML.replace(
    "</style>",
    '  .card[data-variant="featured"] {\n  }\n</style>',
  );
  writeFileSync(CARD, made);
  writeFileSync(INDEX, both);
  await expect(
    home(page).locator('[data-testid="book-card"][data-variant="featured"]'),
  ).toHaveCount(2);
  await drawnWithVariant(page, "featured");
  await home(page).getByText("Grace Lin").click();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Refactoring the Monolith",
  );
  const names = page.getByTestId("studio-inspector-style-name");
  await page.getByTestId("studio-inspector-add-style").selectOption("padding");
  await expect(names).toHaveText(["padding"]);
  await home(page).getByText("Ada Okafor").click();
  await expect(page.getByTestId("studio-inspector-title")).toHaveValue(
    "Practical Type Systems",
  );
  await expect(page.getByTestId("studio-inspector-variant")).toHaveValue(
    "featured",
  );
  await expect(names).toHaveCount(0);
  expect(read(CARD)).toBe(made);
});

/** Hold the next change on its way to the server until the returned function is called. */
async function holdChange(page: Page): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route(
    "**/api/element",
    async (route) => {
      await released;
      await route.continue();
    },
    { times: 1 },
  );
  return release;
}

/** The inspector's Align center button. */
const alignCenter = (page: Page) =>
  page.getByTestId("studio-inspector").locator('button[data-align="center"]');

/**
 * A new variant "featured" on Ada's card, centered, with the frame's reload
 * for that save held: the returned function lets it land.
 */
async function centeredWithReloadHeld(page: Page) {
  await makeFeatured(page);
  await drawnWithVariant(page, "featured");
  const reload = await holdReloads(page);
  await alignCenter(page).click();
  await expect(page.getByTestId("studio-inspector-style-name")).toHaveText([
    "text-align",
  ]);
  return reload;
}

/** Ada's card, as the frame draws it. */
const ada = (page: Page) =>
  home(page).getByTestId("book-card").filter({ hasText: "Ada Okafor" });

/** Drag in a color picker: its `input` event, with no commit. */
const drag = (swatch: Locator, hex: string) =>
  swatch.evaluate((input: HTMLInputElement, value) => {
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, hex);

test("an added style whose save was refused goes when the panel is drawn again", async ({
  page,
}) => {
  await makeFeatured(page);
  const made = read(CARD);
  const names = page.getByTestId("studio-inspector-style-name");
  const note = page.getByTestId("studio-inspector-note");
  const add = page.getByTestId("studio-inspector-add-style");
  const color = page.getByTestId("studio-inspector-color");

  await add.selectOption("color");
  await page.keyboard.type("red; blue");
  await page.keyboard.press("Tab");
  await expect(note).toContainText("not one CSS value");
  await expect(color).toHaveValue("red; blue");
  // Another change is saved, which clears the note: the panel is the file.
  await alignCenter(page).click();
  await expect(names).toHaveText(["text-align"]);
  await expect(note).toHaveText("");
  const aligned = made.replace(
    '[data-variant="featured"] {\n',
    '[data-variant="featured"] {\n    text-align: center;\n',
  );
  expect(read(CARD)).toBe(aligned);
  // The frame has loaded again, so a click in it selects.
  await expect(ada(page)).toHaveCSS("text-align", "center");
  await expect(
    page.getByTestId("studio-frame").filter({ hasText: "index.html" }),
  ).not.toHaveAttribute("data-waiting");

  // However the value was given, selecting the element again (as a refusal
  // says to) shows the file.
  const ways: [property: string, give: () => Promise<void>][] = [
    [
      "color",
      async () => {
        await page.keyboard.type("red");
        await page.keyboard.press("Tab");
      },
    ],
    [
      "color",
      async () => {
        await page
          .getByTestId("studio-inspector-color-token")
          .selectOption("--color-accent");
      },
    ],
    [
      "padding",
      async () => {
        // Refused as typed, then stepped: the step is a save of its own.
        await page.keyboard.type("10px");
        await page.keyboard.press("Enter");
        await expect(note).toHaveText("Refused.");
        const answered = page.waitForResponse("**/api/element");
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("Enter");
        await answered;
      },
    ],
    [
      "color",
      async () => {
        const swatch = page.getByTestId("studio-inspector-color-pick");
        await drag(swatch, "#ff0000");
        await swatch.dispatchEvent("change");
      },
    ],
  ];
  for (const [property, give] of ways) {
    await page.route("**/api/element", (route) =>
      route.fulfill({ status: 409, json: { error: "Refused." } }),
    );
    await add.selectOption(property);
    await give();
    await expect(note).toHaveText("Refused.");
    await expect(names).toHaveText(["text-align", property]);
    await page.unroute("**/api/element");
    await home(page).getByText("Ada Okafor").click();
    await expect(names).toHaveText(["text-align"]);
  }
  expect(read(CARD)).toBe(aligned);

  // Changed after the refusal, it is being typed again: it stays when
  // another save, which clears the note, draws the panel; then it saves.
  await add.selectOption("color");
  await page.keyboard.type("red; blue");
  await page.keyboard.press("Tab");
  await expect(note).toContainText("not one CSS value");
  const release = await holdChange(page);
  await alignCenter(page).click();
  await color.fill("red");
  release();
  await expect.poll(() => read(CARD)).toBe(made);
  await expect(note).toHaveText("");
  await drawingDone(page);
  await expect(color).toHaveValue("red");
  await expect(color).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(names).toHaveText(["color"]);
  expect(read(CARD)).toBe(
    aligned.replace("text-align: center;", "color: red;"),
  );
});

test("a refused value stays in its added style while the note says why, also when a late reload draws the panel", async ({
  page,
}) => {
  const reload = await centeredWithReloadHeld(page);
  await page.getByTestId("studio-inspector-add-style").selectOption("color");
  await page.keyboard.type("red; blue");
  await page.keyboard.press("Tab");
  const note = page.getByTestId("studio-inspector-note");
  await expect(note).toContainText("not one CSS value");
  await reload();
  await expect(note).toContainText("not one CSS value");
  await expect(page.getByTestId("studio-inspector-color")).toHaveValue(
    "red; blue",
  );
});

test("a step in an added style stays on the canvas when a late reload draws the panel", async ({
  page,
}) => {
  const reload = await centeredWithReloadHeld(page);
  await page.getByTestId("studio-inspector-add-style").selectOption("padding");
  await page.keyboard.type("4px");
  await page.keyboard.press("ArrowUp");
  await expect(ada(page)).toHaveCSS("padding-top", "5px");
  await reload();
  const padding = page.getByTestId("studio-inspector-padding");
  await expect(padding).toHaveValue("5px");
  await expect(padding).toBeFocused();
  await expect(ada(page)).toHaveCSS("text-align", "center");
  await expect(ada(page)).toHaveCSS("padding-top", "5px");
  expect(read(CARD)).not.toContain("5px");
});

test("a color picked in an added style stays on the canvas when a late reload draws the panel", async ({
  page,
}) => {
  const reload = await centeredWithReloadHeld(page);
  await page.getByTestId("studio-inspector-add-style").selectOption("color");
  const swatch = page.getByTestId("studio-inspector-color-pick");
  await drag(swatch, "#ff0000");
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
  await reload();
  await expect(swatch).toHaveValue("#ff0000");
  await expect(ada(page)).toHaveCSS("text-align", "center");
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
  expect(read(CARD)).not.toContain("#ff0000");
});

test("a value typed over a step in an added style stays when a late reload draws the panel", async ({
  page,
}) => {
  const reload = await centeredWithReloadHeld(page);
  await page.getByTestId("studio-inspector-add-style").selectOption("padding");
  await page.keyboard.type("4px");
  await page.keyboard.press("ArrowUp");
  const padding = page.getByTestId("studio-inspector-padding");
  await padding.press("ControlOrMeta+a");
  await page.keyboard.type("7px");
  await reload();
  await expect(padding).toHaveValue("7px");
  await expect(padding).toBeFocused();
  await page.keyboard.press("Tab");
  await expect.poll(() => read(CARD)).toContain("    padding: 7px;\n");
});

test("a value not saved yet in an added style follows its element when another save moves it", async ({
  page,
}) => {
  await home(page).getByText("Ada Okafor").click();
  await page.getByTestId("studio-inspector-enter").click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "<article>",
  );
  const add = page.getByTestId("studio-inspector-add-style");
  const names = page.getByTestId("studio-inspector-style-name");
  const cards = home(page).getByTestId("book-card");
  const set = ["padding", "border", "border-radius"];
  // Each save adds a line above the element. It is held until the next
  // value is on the canvas.
  await add.selectOption("text-align");
  await page.keyboard.type("center");
  const margin = page.getByTestId("studio-inspector-margin");
  let release = await holdChange(page);
  await add.selectOption("margin");
  await page.keyboard.type("4px");
  await page.keyboard.press("ArrowUp");
  await expect(cards.first()).toHaveCSS("margin-top", "5px");
  release();
  await expect(names).toHaveText([...set, "text-align", "margin"]);
  // From the file: the frame has loaded again.
  await expect(cards.first()).toHaveCSS("text-align", "center");
  await expect(margin).toHaveValue("5px");
  await expect(margin).toBeFocused();
  await expect(cards.first()).toHaveCSS("margin-top", "5px");

  // A color picked is no different. Choosing it saves the margin.
  const pick = page.getByTestId("studio-inspector-color-pick");
  release = await holdChange(page);
  await add.selectOption("color");
  await drag(pick, "#ff0000");
  await expect(cards.first()).toHaveCSS("color", "rgb(255, 0, 0)");
  release();
  await expect(names).toHaveText([...set, "text-align", "margin", "color"]);
  await expect.poll(() => read(CARD)).toContain("    margin: 5px;\n");
  await expect(cards.first()).toHaveAttribute(
    "style",
    "color: rgb(255, 0, 0);",
  );
  await expect(pick).toHaveValue("#ff0000");
  expect(read(CARD)).not.toContain("#ff0000");
  await pick.dispatchEvent("change");
  await expect.poll(() => read(CARD)).toContain("    color: #ff0000;\n");
});

/** The home page's frame has loaded a stylesheet that says `css`. */
const drawnWith = async (page: Page, css: string) => {
  await expect
    .poll(() =>
      home(page)
        .locator("html")
        .evaluate(
          (_, value) =>
            [...document.styleSheets].some((sheet) =>
              [...sheet.cssRules].some((rule) => rule.cssText.includes(value)),
            ),
          css,
        )
        .catch(() => false),
    )
    .toBe(true);
  await takesClicks(page);
};

/**
 * Ada's card with the new variant "featured", and a style added to it: `text`
 * is typed, then `keys` are pressed, the last of which saves it. The save is
 * held until the returned function is called, which waits until the panel had
 * its chance to be drawn and the frame has loaded the saved value.
 */
async function addedWithSaveHeld(
  page: Page,
  property: string,
  text: string,
  keys: string[],
  saved: string,
  hold = holdChange,
) {
  await makeFeatured(page);
  await drawnWithVariant(page, "featured");
  const release = await hold(page);
  await page.getByTestId("studio-inspector-add-style").selectOption(property);
  await page.keyboard.type(text);
  const sent = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().endsWith("/api/element"),
  );
  for (const key of keys) await page.keyboard.press(key);
  await sent;
  return async () => {
    release();
    await expect.poll(() => read(CARD)).toContain(`    ${saved};\n`);
    await drawnWith(page, saved);
    await expect(
      page.getByTestId("studio-frame").filter({ hasText: "index.html" }),
    ).not.toHaveAttribute("data-waiting");
    await drawingDone(page);
  };
}

/** Let the next change through, and hold the server's answer to it: the file is written and the frame loads again
 * before the panel hears of it. */
async function holdAnswer(page: Page): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route(
    "**/api/element",
    async (route) => {
      const response = await route.fetch();
      await released;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  return release;
}

for (const [what, hold] of [
  ["save", holdChange],
  ["answer", holdAnswer],
] as const) {
  test(`a step made in an added style while its ${what} is on its way is kept, shown and saved`, async ({
    page,
  }) => {
    const land = await addedWithSaveHeld(
      page,
      "padding",
      "4px",
      ["ArrowUp", "Enter"],
      "padding: 5px",
      hold,
    );
    const padding = page.getByTestId("studio-inspector-padding");
    if (hold === holdAnswer) {
      // Written, and the frame shows it, before the panel hears of it.
      await expect.poll(() => read(CARD)).toContain("    padding: 5px;\n");
      await drawnWith(page, "padding: 5px");
      await drawingDone(page);
      await expect(padding).toBeFocused();
    }
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(padding).toHaveValue("7px");
    await land();
    await expect(padding).toHaveCount(1);
    await expect(padding).toHaveValue("7px");
    await expect(padding).toBeFocused();
    await expect(ada(page)).toHaveCSS("padding-top", "7px");
    expect(read(CARD)).toContain("    padding: 5px;\n");
    // Escape puts back what was saved, not the empty field it began as.
    await page.keyboard.press("Escape");
    await expect(padding).toHaveValue("5px");
    await expect(ada(page)).toHaveCSS("padding-top", "5px");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Tab");
    await expect.poll(() => read(CARD)).toContain("    padding: 6px;\n");
    await expect(ada(page)).toHaveCSS("padding-top", "6px");
    await expect(padding).toHaveCount(1);
    await expect(padding).toHaveValue("6px");
  });

  test(`text typed over an added style while its ${what} is on its way is kept until it is committed`, async ({
    page,
  }) => {
    const land = await addedWithSaveHeld(
      page,
      "color",
      "red",
      ["Enter"],
      "color: red",
      hold,
    );
    const color = page.getByTestId("studio-inspector-color");
    await color.press("ControlOrMeta+a");
    await page.keyboard.type("bl");
    await land();
    await expect(color).toHaveCount(1);
    await expect(color).toHaveValue("bl");
    await expect(color).toBeFocused();
    await page.keyboard.type("ue");
    // Half-typed, it was not written.
    expect(read(CARD)).toContain("    color: red;\n");
    await page.keyboard.press("Tab");
    await expect.poll(() => read(CARD)).toContain("    color: blue;\n");
    await expect(ada(page)).toHaveCSS("color", "rgb(0, 0, 255)");
    await expect(color).toHaveCount(1);
    await expect(color).toHaveValue("blue");
    await expect(page.getByTestId("studio-inspector-note")).toHaveText("");
  });
}

test("an added style changed after its save does not take away a value set by someone else", async ({
  page,
}) => {
  await makeFeatured(page);
  await drawnWithVariant(page, "featured");
  const reload = await holdReloads(page);
  const release = await holdChange(page);
  await page.getByTestId("studio-inspector-add-style").selectOption("color");
  await page.keyboard.type("red");
  await page.keyboard.press("Enter");
  const color = page.getByTestId("studio-inspector-color");
  await color.press("ControlOrMeta+a");
  await page.keyboard.type("bl");
  release();
  await expect.poll(() => read(CARD)).toContain("color: red;");
  await drawingDone(page);
  await expect(color).toHaveValue("bl");
  // An agent sets it before the frame's reload draws the panel again.
  const set = read(CARD).replace("color: red;", "color: green;");
  expect(set).toContain("color: green;");
  writeFileSync(CARD, set);
  await reload();
  await page.keyboard.type("ue");
  await expect(color).toHaveValue("blue");
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("studio-inspector-note")).toContainText(
    "changed since this was drawn. Select the element again.",
  );
  await home(page).getByText("Ada Okafor").click();
  await expect(color).toHaveValue("green");
  await expect(color).toHaveCount(1);
  expect(read(CARD)).toBe(set);
});

test("Remove takes a style out of the file when its added row was changed after its save", async ({
  page,
}) => {
  const land = await addedWithSaveHeld(
    page,
    "color",
    "red",
    ["Enter"],
    "color: red",
  );
  const color = page.getByTestId("studio-inspector-color");
  await color.press("ControlOrMeta+a");
  await page.keyboard.type("blue");
  await land();
  await page.getByTestId("studio-inspector-color-remove").click();
  await expect(color).toHaveCount(0);
  await expect.poll(() => read(CARD)).not.toMatch(/color: (red|blue);/);
});

test("Escape after a step never puts back a value that was refused", async ({
  page,
}) => {
  await makeFeatured(page);
  await drawnWithVariant(page, "featured");
  await page.route("**/api/element", (route) =>
    route.fulfill({ status: 409, json: { error: "Refused." } }),
  );
  await page.getByTestId("studio-inspector-add-style").selectOption("padding");
  await page.keyboard.type("10px");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("studio-inspector-note")).toHaveText(
    "Refused.",
  );
  const padding = page.getByTestId("studio-inspector-padding");
  await page.keyboard.press("ArrowUp");
  await expect(padding).toHaveValue("11px");
  await page.keyboard.press("Escape");
  await expect(padding).toHaveValue("");
});
