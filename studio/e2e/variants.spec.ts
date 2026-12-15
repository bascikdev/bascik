import { expect, test, type Page } from "@playwright/test";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

test.beforeEach(async ({ page }) => {
  restore(INDEX, INDEX_HTML);
  restore(CARD, CARD_HTML);
  await page.goto("/");
  await expect(home(page).getByTestId("book-card")).toHaveCount(2);
  // Its page said it is ready: until then the frame takes no pointer (the
  // canvas under it gets a click), so a click before it selects nothing.
  await expect(
    page.getByTestId("studio-frame").filter({ hasText: "index.html" }),
  ).not.toHaveAttribute("data-waiting");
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
  // The frame has drawn the component as it is now: it holds the new rule. Until then a click selects in a
  // page that is about to be replaced, and the selection goes with it.
  await expect
    .poll(() =>
      home(page)
        .locator("html")
        .evaluate(() =>
          [...document.styleSheets].some((sheet) =>
            [...sheet.cssRules].some((rule) =>
              rule.cssText.includes('data-variant="quiet"'),
            ),
          ),
        )
        .catch(() => false),
    )
    .toBe(true);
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
  await page.route("**/api/element*", async (route) => {
    await new Promise((done) => setTimeout(done, 400));
    await route.continue();
  });
  // Picked, and then a style before the panel shows the new one.
  await variant.selectOption("quiet");
  await center.click();
  await expect(page.getByTestId("studio-inspector-note")).toContainText(
    'now picks the variant "quiet", not "featured"',
  );
  expect(read(INDEX)).toContain('data-variant="quiet"');
  expect(read(CARD)).toBe(two);
});
