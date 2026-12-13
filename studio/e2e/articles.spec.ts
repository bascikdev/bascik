import { expect, test } from "@playwright/test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The articles panel: the project's Markdown articles (content/posts), read,
// written and started from the side panel; src/posts.ts states the rules.

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const POSTS = join(PROJECT, "content", "posts");
const LIST = join(POSTS, "staff-reading-list.md");
const original = readFileSync(LIST, "utf8");

test.afterEach(() => {
  writeFileSync(LIST, original);
  rmSync(join(POSTS, "a-quiet-month-of-mysteries.md"), { force: true });
});

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("studio-canvas-articles").click();
  await expect(page.getByTestId("studio-articles")).toBeVisible();
});

test("an article's fields and words are edited, and saved over the version it opened", async ({
  page,
}) => {
  await page.getByTestId("studio-articles-item-staff-reading-list").click();
  await expect(page.getByTestId("studio-articles-title")).toHaveValue(
    "The staff reading list",
  );
  await expect(page.getByTestId("studio-articles-tags")).toHaveValue("lists");
  // No page shows articles in this project: no preview offered.
  await expect(page.getByTestId("studio-articles-preview-button")).toBeHidden();

  await page
    .getByTestId("studio-articles-title")
    .fill("The staff reading list: spring");
  await page.getByTestId("studio-articles-tags").fill("lists, spring");
  // The bar writes Markdown around the selection.
  const body = page.getByTestId("studio-articles-body");
  await body.evaluate((field: HTMLTextAreaElement) => {
    const at = field.value.indexOf("each picked one");
    field.setSelectionRange(at, at + "each picked".length);
  });
  await page.getByTestId("studio-articles-bold").click();
  await expect(page.getByTestId("studio-articles-unsaved")).toBeVisible();
  expect(readFileSync(LIST, "utf8")).toBe(original);

  await body.press("ControlOrMeta+s");
  await expect(page.getByTestId("studio-articles-note")).toHaveText("Saved.");
  const saved = readFileSync(LIST, "utf8");
  expect(saved).toBe(
    original
      .replace(
        "title: The staff reading list",
        'title: "The staff reading list: spring"',
      )
      .replace("tags: [lists]", "tags: [lists, spring]")
      .replace("each picked one", "**each picked** one"),
  );
  // A field the panel does not show is kept as written.
  expect(saved).toContain("series: staff-picks");

  // Changed meanwhile by someone else: a save is refused, their words stay.
  const theirs = saved.replace("Our booksellers", "Our six booksellers");
  writeFileSync(LIST, theirs);
  await page.getByTestId("studio-articles-description").fill("Six books.");
  await page.getByTestId("studio-articles-save").click();
  await expect(page.getByTestId("studio-articles-note")).toContainText(
    "changed since you opened it",
  );
  expect(readFileSync(LIST, "utf8")).toBe(theirs);
});

test("a new article starts as a draft with today's date, and shows in the list", async ({
  page,
}) => {
  await page
    .getByTestId("studio-articles-new-title")
    .fill("A quiet month of mysteries");
  await page.getByTestId("studio-articles-start").click();
  await expect(page.getByTestId("studio-articles-title")).toHaveValue(
    "A quiet month of mysteries",
  );
  await expect(page.getByTestId("studio-articles-draft")).toBeChecked();
  const file = join(POSTS, "a-quiet-month-of-mysteries.md");
  expect(readFileSync(file, "utf8")).toContain("draft: true");

  // Leaving with unsaved words asks once.
  await page.getByTestId("studio-articles-body").fill("Three new finds.");
  await page.getByTestId("studio-articles-back").click();
  await expect(page.getByTestId("studio-articles-back")).toHaveText(
    "Leave without saving",
  );
  await page.getByTestId("studio-articles-back").click();
  await expect(
    page.getByTestId("studio-articles-item-a-quiet-month-of-mysteries"),
  ).toContainText("Draft");
  expect(readFileSync(file, "utf8")).not.toContain("Three new finds.");
});
