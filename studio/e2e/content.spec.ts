import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SETTLE_MS } from "../app/src/lib/asked-once.ts";
import { choose } from "./menu.ts";

// The content panel: the project's collections (folders of Markdown entries
// in content/, other than the articles), read, written and started from the
// side panel; src/collections.ts states the rules.

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const AUTHORS = join(PROJECT, "content", "authors");
const MARA = join(AUTHORS, "mara-ellison.md");
const original = readFileSync(MARA, "utf8");
const THEO = join(AUTHORS, "theo-marsh.md");
const theo = readFileSync(THEO, "utf8");

test.afterEach(() => {
  writeFileSync(MARA, original);
  writeFileSync(THEO, theo);
  rmSync(join(AUTHORS, "ines-okoye.md"), { force: true });
  rmSync(join(AUTHORS, "ines-okoye-2.md"), { force: true });
});

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await choose(page, "site", "content");
  await expect(page.getByTestId("studio-content")).toBeVisible();
});

test("the collections are listed, without the articles, then one's entries", async ({
  page,
}) => {
  const collections = page.getByTestId("studio-content-collections");
  await expect(collections.getByRole("button")).toHaveText([
    /^Authors\s*2 entries$/,
    /^Events\s*1 entry$/,
  ]);
  await page.getByTestId("studio-content-collection-authors").click();
  await expect(page.getByTestId("studio-content-list-title")).toHaveText(
    "Authors",
  );
  await expect(
    page.getByTestId("studio-content-list").getByRole("button"),
  ).toHaveText([/^Mara Ellison/, /^Theo Marsh/]);
  await page.getByTestId("studio-content-up").click();
  await expect(collections).toBeVisible();
  await page.getByTestId("studio-content-close").click();
  await expect(page.getByTestId("studio-content")).toBeHidden();
});

test("an entry's own fields are edited by kind, and only the changed lines are written", async ({
  page,
}) => {
  await page.getByTestId("studio-content-collection-authors").click();
  await page.getByTestId("studio-content-item-mara-ellison").click();
  await expect(page.getByTestId("studio-content-entry-title")).toHaveText(
    "Mara Ellison",
  );
  const field = (key: string) =>
    page.getByTestId(`studio-content-field-${key}`);
  await expect(field("name")).toHaveValue("Mara Ellison");
  await expect(field("order")).toHaveAttribute("type", "number");
  await expect(field("since")).toHaveAttribute("type", "date");
  await expect(field("since")).toHaveValue("2019-04-12");
  await expect(field("featured")).toBeChecked();
  await expect(field("genres")).toHaveValue("mystery, essays");
  // A switch is a small box right beside its name, not a field's width.
  const box = (await field("featured").boundingBox())!;
  const name = (await page
    .getByTestId("studio-content-fields")
    .getByText("Featured", { exact: true })
    .boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(24);
  expect(name.x - (box.x + box.width)).toBeLessThanOrEqual(16);
  await expect(page.getByTestId("studio-content-save")).toBeDisabled();

  await field("role").fill("Novelist: mysteries");
  await field("order").fill("3");
  await field("featured").uncheck();
  await field("genres").fill("mystery, essays, memoir");
  const body = page.getByTestId("studio-content-body");
  await body.fill("Mara Ellison writes quiet mysteries.");
  await body.evaluate((box: HTMLTextAreaElement) =>
    box.setSelectionRange(20, 25),
  );
  await page.getByTestId("studio-content-bold").click();
  await expect(page.getByTestId("studio-content-unsaved")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("studio-content-note")).toHaveText("Saved.");
  await expect(page.getByTestId("studio-content-unsaved")).toBeHidden();
  // The comment, the order of the lines and the untouched lines stay.
  expect(readFileSync(MARA, "utf8")).toBe(
    original
      .replace("role: Novelist", 'role: "Novelist: mysteries"')
      .replace("order: 1", "order: 3")
      .replace("featured: true", "featured: false")
      .replace("[mystery, essays]", "[mystery, essays, memoir]")
      .replace(/\n\nMara[^]*$/, "\n\nMara Ellison writes **quiet** mysteries."),
  );

  // A date that is emptied is refused in words, and nothing is written.
  const saved = readFileSync(MARA, "utf8");
  await field("since").fill("");
  await page.getByTestId("studio-content-save").click();
  await expect(page.getByTestId("studio-content-note")).toHaveText(
    "since is a real date written YYYY-MM-DD.",
  );
  expect(readFileSync(MARA, "utf8")).toBe(saved);
  await expect(page.getByTestId("studio-content-unsaved")).toBeVisible();
});

test("a file changed since it was opened is not written over; leaving unsaved words asks once", async ({
  page,
}) => {
  await page.getByTestId("studio-content-collection-authors").click();
  await page.getByTestId("studio-content-item-mara-ellison").click();
  await page.getByTestId("studio-content-field-role").fill("Essayist");
  writeFileSync(MARA, original.replace("order: 1", "order: 9"));
  await page.getByTestId("studio-content-save").click();
  await expect(page.getByTestId("studio-content-note")).toContainText(
    "This entry changed since you opened it.",
  );
  expect(readFileSync(MARA, "utf8")).toContain("role: Novelist");
  const back = page.getByTestId("studio-content-back");
  // The double click's second press is not the answer.
  await back.dblclick();
  await expect(back).toHaveText("Leave without saving");
  await expect(page.getByTestId("studio-content-edit")).toBeVisible();
  await page.waitForTimeout(SETTLE_MS);
  await back.click();
  await expect(page.getByTestId("studio-content-list")).toBeVisible();
});

test("an entry is saved when Save is pressed while the one left before it is still being saved, twice too", async ({
  page,
}) => {
  await page.getByTestId("studio-content-collection-authors").click();
  await page.getByTestId("studio-content-item-mara-ellison").click();
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  let posts = 0;
  await page.route("**/api/content", async (route) => {
    if (route.request().method() === "POST" && ++posts === 1) await held;
    await route.fallback();
  });
  const note = page.getByTestId("studio-content-note");
  const role = page.getByTestId("studio-content-field-role");
  const save = page.getByTestId("studio-content-save");
  const back = page.getByTestId("studio-content-back");
  await role.fill("Essayist");
  await save.click();
  await expect(note).toHaveText("Saving…");
  await back.click();
  await page.waitForTimeout(SETTLE_MS);
  await back.click();
  await page.getByTestId("studio-content-item-theo-marsh").click();
  await expect(page.getByTestId("studio-content-entry-title")).toHaveText(
    "Theo Marsh",
  );
  await role.fill("Novelist");
  await save.click();
  await role.fill("Novelist and editor");
  await save.click();
  expect(posts).toBe(1);
  release();
  await expect.poll(() => posts).toBe(3);
  await expect(note).toHaveText("Saved.");
  await expect(page.getByTestId("studio-content-unsaved")).toBeHidden();
  expect(readFileSync(THEO, "utf8")).toContain("role: Novelist and editor");
  expect(readFileSync(MARA, "utf8")).toContain("role: Essayist");
});

test("a new entry starts with the collection's own fields", async ({
  page,
}) => {
  await page.getByTestId("studio-content-collection-authors").click();
  await page.getByTestId("studio-content-new-title").fill("Ines Okoye");
  // Enter twice before the answer makes one entry, not two.
  const title = page.getByTestId("studio-content-new-title");
  await title.press("Enter");
  await title.press("Enter");
  await expect(page.getByTestId("studio-content-field-name")).toHaveValue(
    "Ines Okoye",
  );
  await expect(page.getByTestId("studio-content-field-role")).toHaveValue("");
  await expect(
    page.getByTestId("studio-content-field-featured"),
  ).not.toBeChecked();
  expect(existsSync(join(AUTHORS, "ines-okoye.md"))).toBe(true);
  expect(existsSync(join(AUTHORS, "ines-okoye-2.md"))).toBe(false);
  expect(readFileSync(join(AUTHORS, "ines-okoye.md"), "utf8")).toMatch(
    /^---\nname: Ines Okoye\nrole: ""\norder: 0\nsince: \d{4}-\d\d-\d\d\nfeatured: false\ngenres: \[\]\n---\n\n$/,
  );
});

test("a new entry taken away by Undo, or brought back, is what the panel shows", async ({
  page,
}) => {
  const part = (name: string) => page.getByTestId(`studio-content-${name}`);
  await part("collection-authors").click();
  await part("new-title").fill("Ines Okoye");
  await part("new-title").press("Enter");
  await expect(part("field-name")).toHaveValue("Ines Okoye");
  await choose(page, "edit", "undo");
  await expect(part("list-note")).toContainText("“Ines Okoye” was taken away.");
  await expect(part("item-theo-marsh")).toBeVisible();
  await expect(part("item-ines-okoye")).toHaveCount(0);
  await expect(part("up")).toBeFocused();
  // The list is drawn again, and the collections with how many each has.
  await choose(page, "edit", "redo");
  await expect(part("item-ines-okoye")).toBeVisible();
  await expect(part("new-title")).not.toBeFocused();
  await part("up").click();
  await expect(part("collection-authors")).toContainText("3 entries");
  await choose(page, "edit", "undo");
  await expect(part("collection-authors")).toContainText("2 entries");

  // Words typed in it are kept.
  await choose(page, "edit", "redo");
  await part("collection-authors").click();
  await part("item-ines-okoye").click();
  await part("field-role").fill("Poet");
  await choose(page, "edit", "undo");
  await expect(part("note")).toContainText("This entry's file is gone.");
  await expect(part("field-role")).toHaveValue("Poet");
  await choose(page, "edit", "redo");
  await expect(part("note")).toBeEmpty();
  await part("save").click();
  await expect(part("note")).toHaveText("Saved.");
  // Undo of that save, from a field that has no undo of its own.
  await part("field-featured").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(part("field-role")).toHaveValue("");
  await expect(part("field-featured")).toBeFocused();
});

test("Ctrl or Cmd with S on an entry with nothing changed saves nothing", async ({
  page,
}) => {
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/content"))
      saves++;
  });
  const note = page.getByTestId("studio-content-note");
  await page.getByTestId("studio-content-collection-authors").click();
  await page.getByTestId("studio-content-item-mara-ellison").click();
  const role = page.getByTestId("studio-content-field-role");
  await role.press("ControlOrMeta+s");
  await expect(note).toBeEmpty();
  await role.fill("Essayist");
  await role.press("ControlOrMeta+s");
  await expect(note).toHaveText("Saved.");
  expect(saves).toBe(1);
});

test("a slow answer never draws over the view the person moved to", async ({
  page,
}) => {
  // The authors' entries are held back until Events has been opened.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/content?collection=authors", async (route) => {
    await held;
    await route.continue();
  });
  await page.getByTestId("studio-content-collection-authors").click();
  await page.getByTestId("studio-content-up").click();
  await page.getByTestId("studio-content-collection-events").click();
  await expect(
    page.getByTestId("studio-content-item-winter-reading-night"),
  ).toBeVisible();
  const answered = page.waitForResponse("**/api/content?collection=authors");
  release();
  await answered;
  await expect(page.getByTestId("studio-content-list-title")).toHaveText(
    "Events",
  );
  await expect(
    page.getByTestId("studio-content-list").getByRole("button"),
  ).toHaveText([/^Winter reading night/]);
});
