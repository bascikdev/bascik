import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { choose } from "./menu.ts";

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
  await choose(page, "site", "articles");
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

test("an article with Windows line endings opens unchanged and keeps them; a quick second save waits for the first", async ({
  page,
}) => {
  const crlf = original.replace(/\r?\n/g, "\r\n");
  writeFileSync(LIST, crlf);
  await page.getByTestId("studio-articles-item-staff-reading-list").click();
  await expect(page.getByTestId("studio-articles-title")).toHaveValue(
    "The staff reading list",
  );
  // Nothing typed yet: nothing to save, whatever the file's line endings.
  await expect(page.getByTestId("studio-articles-unsaved")).toBeHidden();
  await expect(page.getByTestId("studio-articles-save")).toBeDisabled();
  // The text box starts at the words, not at the file's blank line.
  expect(await page.getByTestId("studio-articles-body").inputValue()).toMatch(
    /^Our booksellers/,
  );

  await page.getByTestId("studio-articles-description").fill("Six books.");
  const body = page.getByTestId("studio-articles-body");
  await body.press("ControlOrMeta+s");
  await body.press("ControlOrMeta+s");
  await expect(page.getByTestId("studio-articles-note")).toHaveText("Saved.");
  const saved = readFileSync(LIST, "utf8");
  // The words and their line endings are as they were.
  expect(saved.slice(saved.indexOf("\r\n---\r\n"))).toBe(
    crlf.slice(crlf.indexOf("\r\n---\r\n")),
  );
  expect(saved).toContain("description: Six books.");
});

test("words typed while a save is on its way are saved right after it, and leaving with unsaved words asks first", async ({
  page,
}) => {
  await page.getByTestId("studio-articles-item-staff-reading-list").click();
  // The first save is held until the second words are typed.
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  let posts = 0;
  await page.route("**/api/posts", async (route) => {
    if (route.request().method() === "POST" && ++posts === 1) await held;
    await route.fallback();
  });
  const body = page.getByTestId("studio-articles-body");
  await page.getByTestId("studio-articles-description").fill("Six books.");
  await body.press("ControlOrMeta+s");
  await expect(page.getByTestId("studio-articles-note")).toHaveText("Saving…");
  await body.press("End");
  await body.pressSequentially(" And one more.");
  await body.press("ControlOrMeta+s");
  release();
  await expect
    .poll(() => readFileSync(LIST, "utf8"))
    .toContain("And one more.");
  expect(readFileSync(LIST, "utf8")).toContain("description: Six books.");
  await expect(page.getByTestId("studio-articles-note")).toHaveText("Saved.");
  await expect(page.getByTestId("studio-articles-unsaved")).toBeHidden();
  expect(posts).toBe(2);

  // Unsaved words: closing the studio asks first.
  await body.pressSequentially(" Unsaved.");
  const asked = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  expect((await asked).type()).toBe("beforeunload");
  await (await asked).dismiss();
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

test("an article is deleted, and Edit, Undo brings it back byte for byte", async ({
  page,
}) => {
  const text = original.replace(/\r?\n/g, "\r\n") + "No final newline";
  writeFileSync(LIST, text);
  const item = page.getByTestId("studio-articles-item-staff-reading-list");
  await item.click();
  const remove = page.getByTestId("studio-articles-delete");
  await expect(remove).toHaveText("Delete article");
  await remove.click();
  const said = page.getByTestId("studio-articles-list-note");
  await expect(said).toHaveText(
    /^Deleted “The staff reading list”\. To bring it back, choose Edit, Undo\./,
  );
  await expect(item).toHaveCount(0);
  expect(existsSync(LIST)).toBe(false);

  // The keyboard keeps a place in the panel, and not in a text field, whose
  // own undo would take the keys.
  await expect(page.getByTestId("studio-articles-close")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(item).toBeVisible();
  await expect(said).toBeEmpty();
  expect(readFileSync(LIST).equals(Buffer.from(text))).toBe(true);

  // Redo deletes it again, and the menu names what it takes back.
  await choose(page, "edit", "redo");
  await expect(item).toHaveCount(0);
  expect(existsSync(LIST)).toBe(false);
  await page.getByTestId("studio-menu-edit").click();
  await expect(page.getByTestId("studio-menu-item-undo")).toContainText(
    "Undo delete of an article",
  );
  await page.getByTestId("studio-menu-item-undo").click();
  await expect(item).toBeVisible();
  expect(readFileSync(LIST).equals(Buffer.from(text))).toBe(true);
});

test("an article changed since it was opened is not deleted, and unsaved words are asked about once", async ({
  page,
}) => {
  await page.getByTestId("studio-articles-item-staff-reading-list").click();
  const remove = page.getByTestId("studio-articles-delete");
  const note = page.getByTestId("studio-articles-note");
  // Changed only once the panel has read it.
  await expect(remove).toBeVisible();
  const theirs = original.replace("Our booksellers", "Our six booksellers");
  writeFileSync(LIST, theirs);
  await remove.click();
  await expect(note).toContainText("so it was not deleted");
  expect(readFileSync(LIST, "utf8")).toBe(theirs);
  await expect(page.getByTestId("studio-articles-title")).toBeEditable();

  await page.getByTestId("studio-articles-back").click();
  await page.getByTestId("studio-articles-item-staff-reading-list").click();
  await page.getByTestId("studio-articles-description").fill("Six books.");
  await remove.click();
  await expect(note).toContainText("Undo cannot bring them back");
  await expect(remove).toHaveText("Delete without saving");
  // Its question does not push it out of sight.
  await expect(remove).toBeInViewport({ ratio: 1 });
  // Typing on takes the question back.
  await page.getByTestId("studio-articles-description").fill("Seven books.");
  await expect(remove).toHaveText("Delete article");
  await remove.click();
  expect(existsSync(LIST)).toBe(true);
  await remove.click();
  await expect(page.getByTestId("studio-articles-list-note")).toContainText(
    "Deleted",
  );
  expect(existsSync(LIST)).toBe(false);
});

test("a delete with no answer says so, and keeps the article and its words on screen", async ({
  page,
}) => {
  await page.getByTestId("studio-articles-item-staff-reading-list").click();
  await page.route("**/api/posts", (route) => route.abort());
  await page.getByTestId("studio-articles-delete").click();
  await expect(page.getByTestId("studio-articles-note")).toContainText(
    "is not answering, so the article may not be deleted",
  );
  await expect(page.getByTestId("studio-articles-body")).toHaveValue(
    /Our booksellers/,
  );
  await expect(page.getByTestId("studio-articles-body")).toBeEditable();
  expect(readFileSync(LIST, "utf8")).toBe(original);
});
