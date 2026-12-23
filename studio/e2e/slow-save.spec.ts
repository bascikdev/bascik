import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existingCanvas, PORT } from "../playwright.config.ts";

// The design panel while a save hook (--save-hook) holds the server's answer:
// the file is written and the frames load again before the panel hears that
// its change was saved. Nothing typed, stepped or picked meanwhile is lost,
// and the keyboard stays in the panel. The hook here waits for as long as the
// file `hold` is there, so each test says when the answer comes.

const HERE = import.meta.dirname;
const STUDIO_PORT = PORT + 60;

let base = "";
let studio: ChildProcess | undefined;
const file = (name: string) => join(base, "fixture", "src", name);
const INDEX = "pages/index.html";
const CARD = "components/book-card/book-card.html";
const read = (name: string) => readFileSync(file(name), "utf8");
let INDEX_HTML = "";
let CARD_HTML = "";

const holdAnswers = () => writeFileSync(join(base, "hold"), "");
const letAnswersGo = () => rmSync(join(base, "hold"), { force: true });

test.use({ baseURL: `http://localhost:${STUDIO_PORT}` });

test.beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "bascik-studio-slow-save-"));
  for (const folder of ["fixture", "shared-components"]) {
    cpSync(join(HERE, folder), join(base, folder), { recursive: true });
  }
  existingCanvas(join(base, "fixture"));
  INDEX_HTML = read(INDEX);
  CARD_HTML = read(CARD).replace(
    "  }\n</style>",
    '  }\n  .card[data-variant="featured"] {\n    margin: 0;\n  }\n</style>',
  );
  writeFileSync(
    join(base, "hook.mjs"),
    `import { existsSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
export default async () => {
  while (existsSync(${JSON.stringify(join(base, "hold"))})) await setTimeout(20);
};
`,
  );
  studio = spawn(
    process.execPath,
    [
      join(HERE, "..", "src", "cli.ts"),
      join(base, "fixture"),
      "--port",
      String(STUDIO_PORT),
      "--project-port",
      String(STUDIO_PORT + 1),
      "--save-hook",
      join(base, "hook.mjs"),
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  await expect
    .poll(
      () =>
        fetch(`http://localhost:${STUDIO_PORT}/api/canvas`).then(
          (response) => response.status,
          () => 0,
        ),
      { timeout: 25_000 },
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

const frame = (page: Page) =>
  page.getByTestId("studio-frame").filter({ hasText: "index.html" });
const card = (page: Page, author: string) =>
  frame(page)
    .frameLocator("iframe")
    .getByTestId("book-card")
    .filter({ hasText: author });
const ada = (page: Page) => card(page, "Ada Okafor");
const part = (page: Page, name: string) =>
  page.getByTestId(`studio-inspector-${name}`);
const add = (page: Page, property: string) =>
  part(page, "add-style").selectOption(property);

/** A drawing of the panel that was asked for has been made: what it asks the
    studio for is asked for and answered once more, after it. */
const drawingDone = (page: Page) =>
  page.evaluate(async () => {
    for (const path of ["element", "tokens", "components"])
      await (await fetch(`/api/${path}`)).text();
  });

/** Hold the next change before it reaches the server, until the returned
    function is called: then it goes on, or (`answered` false) fails. */
async function holdRequest(page: Page, answered = true): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route(
    "**/api/element",
    async (route) => {
      await released;
      await (answered ? route.continue() : route.abort());
    },
    { times: 1 },
  );
  return release;
}

/** Ada's card picks the variant "featured", and is selected. */
test.beforeEach(async ({ page }) => {
  letAnswersGo();
  const index = INDEX_HTML.replace(
    'data-bascik-prop-author="Ada Okafor"\n',
    'data-bascik-prop-author="Ada Okafor"\n        data-variant="featured"\n',
  );
  if (read(INDEX) !== index) writeFileSync(file(INDEX), index);
  if (read(CARD) !== CARD_HTML) writeFileSync(file(CARD), CARD_HTML);
  // The dev server has taken both in, so no reload is to come under the click.
  await expect
    .poll(async () =>
      (await fetch(`http://localhost:${STUDIO_PORT + 1}/`)).text(),
    )
    .toMatch(
      /="?featured"?\]\s*\{\s*margin:\s*0;?\s*\}[^]*Grace Lin[^]*Practical Type Systems/,
    );
  await page.goto("/");
  await expect(ada(page)).toHaveCSS("margin-top", "0px");
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  await frame(page).frameLocator("iframe").getByText("Ada Okafor").click();
  await expect(part(page, "style-where")).toContainText("Variant featured");
});
test.afterEach(letAnswersGo);

test("text typed over a value while the save hook runs is kept, and saved when it is left", async ({
  page,
}) => {
  holdAnswers();
  await add(page, "color");
  await page.keyboard.type("red");
  await page.keyboard.press("Enter");
  // Written and drawn in the frame; the answer is still to come.
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
  await drawingDone(page);
  const color = part(page, "color");
  await expect(color).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("bl");
  letAnswersGo();
  await drawingDone(page);
  await expect(color).toHaveValue("bl");
  await expect(color).toBeFocused();
  await page.keyboard.type("ue");
  expect(read(CARD)).toContain("    color: red;\n");
  await page.keyboard.press("Tab");
  await expect(ada(page)).toHaveCSS("color", "rgb(0, 0, 255)");
  expect(read(CARD)).toContain("    color: blue;\n");
  await expect(part(page, "note")).toHaveText("");
});

test("steps made while the save hook runs stay in the field and are saved", async ({
  page,
}) => {
  holdAnswers();
  await add(page, "padding");
  await page.keyboard.type("4px");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect.poll(() => read(CARD)).toContain("    padding: 5px;\n");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(ada(page)).toHaveCSS("padding-top", "7px");
  await drawingDone(page);
  letAnswersGo();
  await drawingDone(page);
  const padding = part(page, "padding");
  await expect(padding).toHaveValue("7px");
  await expect(padding).toBeFocused();
  await page.keyboard.press("Tab");
  await expect.poll(() => read(CARD)).toContain("    padding: 7px;\n");
  await expect(padding).toHaveValue("7px");
});

test("two sides changed one after the other are both saved", async ({
  page,
}) => {
  await part(page, "margin-each").click();
  holdAnswers();
  await part(page, "margin-top").fill("3px");
  await page.keyboard.press("Tab");
  await part(page, "margin-right").fill("4px");
  await page.keyboard.press("Tab");
  letAnswersGo();
  await expect.poll(() => read(CARD)).toContain("    margin: 3px 4px 0 0;\n");
  await expect(part(page, "margin")).toHaveValue("3px 4px 0 0");
  await expect(part(page, "margin-bottom")).toBeFocused();
});

test("a color picked stays the row's color when the field is typed in and put back while it is saved", async ({
  page,
}) => {
  await add(page, "color");
  const send = await holdRequest(page);
  await part(page, "color-pick").fill("#ff0000");
  const color = part(page, "color");
  await color.press("End");
  await page.keyboard.type("b");
  send();
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
  await drawingDone(page);
  await expect(color).toHaveValue("#ff0000b");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Tab");
  await expect(color).toHaveValue("#ff0000");
  await expect(part(page, "color-pick")).toHaveValue("#ff0000");
  expect(read(CARD)).toContain("    color: #ff0000;\n");
});

test("a second color being picked while the first is saved stays on the swatch and the canvas", async ({
  page,
}) => {
  await add(page, "color");
  holdAnswers();
  const swatch = part(page, "color-pick");
  await swatch.fill("#ff0000");
  await expect(ada(page)).not.toHaveAttribute("style", /./);
  // Dragged on, with no commit.
  await swatch.evaluate((input: HTMLInputElement) => {
    input.focus();
    input.value = "#0000ff";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  letAnswersGo();
  await drawingDone(page);
  await expect(swatch).toHaveValue("#0000ff");
  await expect(ada(page)).toHaveCSS("color", "rgb(0, 0, 255)");
  await swatch.dispatchEvent("change");
  await expect.poll(() => read(CARD)).toContain("    color: #0000ff;\n");
});

test("Remove takes an added style off also when the click on it is what saves it", async ({
  page,
}) => {
  holdAnswers();
  await add(page, "color");
  await page.keyboard.type("red");
  await part(page, "color-remove").click();
  await expect.poll(() => read(CARD)).toContain("    color: red;\n");
  letAnswersGo();
  await expect(part(page, "color")).toHaveCount(0);
  await expect.poll(() => read(CARD)).toBe(CARD_HTML);
});

test("a button held down while the panel hears of a save still gets its click", async ({
  page,
}) => {
  await add(page, "color");
  await page.keyboard.type("red");
  await part(page, "color-remove").hover();
  // Pressing the button leaves the field, which saves it.
  await page.mouse.down();
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
  await drawingDone(page);
  await page.mouse.up();
  await expect.poll(() => read(CARD)).toBe(CARD_HTML);
  await expect(part(page, "color")).toHaveCount(0);
});

test("what is typed is saved to its own element when another one is selected, without waiting for the answer", async ({
  page,
}) => {
  holdAnswers();
  await part(page, "title").fill("A New Title");
  await card(page, "Grace Lin").click();
  await expect(part(page, "title")).toHaveValue("Refactoring the Monolith");
  await expect
    .poll(() => read(INDEX))
    .toContain('data-bascik-prop-title="A New Title"');
  letAnswersGo();
  await expect(ada(page)).toContainText("A New Title");
  await drawingDone(page);
  expect(read(INDEX)).toContain(
    'data-bascik-prop-title="Refactoring the Monolith"',
  );
});

test("what is typed is refused with a sentence when its element's file changed and another one is selected", async ({
  page,
}) => {
  await part(page, "title").pressSequentially("X");
  const theirs = read(INDEX).replace("Grace Lin", "Grace Q. Lin");
  writeFileSync(file(INDEX), theirs);
  await expect(card(page, "Grace Q. Lin")).toHaveCount(1);
  await drawingDone(page);
  // The panel did not go with the change: the field is still being typed in.
  await expect(part(page, "title")).toBeFocused();
  await card(page, "Grace Q. Lin").click();
  await expect(part(page, "author")).toHaveValue("Grace Q. Lin");
  await expect(part(page, "note")).toHaveText(
    "The change to the element selected before was not made. src/pages/index.html changed since this was drawn. Select the element again.",
  );
  expect(read(INDEX)).toBe(theirs);
});

test("a save that is never answered leaves the text and says so, also when the file changed meanwhile", async ({
  page,
}) => {
  const fail = await holdRequest(page, false);
  await add(page, "color");
  await page.keyboard.type("red");
  await page.keyboard.press("Enter");
  const theirs = CARD_HTML.replace(
    '"featured"] {\n',
    '"featured"] {\n    padding: 2rem;\n',
  );
  writeFileSync(file(CARD), theirs);
  await expect(ada(page)).toHaveCSS("padding-top", "32px");
  await drawingDone(page);
  const color = part(page, "color");
  await expect(color).toHaveValue("red");
  await expect(color).toBeFocused();
  fail();
  await expect(part(page, "note")).toHaveText(
    "The studio's server is not answering. The change was not saved.",
  );
  await drawingDone(page);
  await expect(color).toHaveValue("red");
  // The person selects it again: the panel shows the file.
  await ada(page).click();
  await expect(part(page, "style-name")).toHaveText(["padding", "margin"]);
  await expect(part(page, "note")).toHaveText("");
  expect(read(CARD)).toBe(theirs);
});

test("a new variant's name being typed stays when the panel would be drawn again", async ({
  page,
}) => {
  await part(page, "variant").selectOption("+new");
  await page.keyboard.type("qui");
  writeFileSync(
    file(CARD),
    CARD_HTML.replace('"featured"] {\n', '"featured"] {\n    color: red;\n'),
  );
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
  await drawingDone(page);
  await expect(part(page, "new-variant-name")).toBeFocused();
  await page.keyboard.type("et");
  // Left for another control, it still stays.
  await part(page, "title").focus();
  await drawingDone(page);
  await expect(part(page, "color")).toHaveValue("red");
  await expect(part(page, "new-variant-name")).toHaveValue("quiet");
});

test("Backspace never deletes the element after the panel is drawn again", async ({
  page,
}) => {
  const cards = frame(page).frameLocator("iframe").getByTestId("book-card");
  const index = read(INDEX);
  // Saved from the keyboard: the new field has it, at the same place.
  await add(page, "color");
  await page.keyboard.type("red");
  await page.keyboard.press("Enter");
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
  await drawingDone(page);
  await page.keyboard.press("Backspace");
  await expect(part(page, "color")).toHaveValue("re");
  // Emptied and saved, its row goes: the keyboard stays in the panel.
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await expect(part(page, "color")).toHaveCount(0);
  await expect(part(page, "add-style")).toBeFocused();
  await page.keyboard.press("Backspace");
  // A variant is named and made, and its form goes.
  await part(page, "variant").selectOption("+new");
  await page.keyboard.type("quiet");
  await page.keyboard.press("Enter");
  await expect(part(page, "new-variant")).toBeHidden();
  await expect(part(page, "variant")).toHaveValue("quiet");
  await drawingDone(page);
  await page.keyboard.press("Backspace");
  // A deletion would be the change before this one, and in the file too.
  await part(page, "align-center").click();
  await expect(ada(page)).toHaveCSS("text-align", "center");
  await expect(cards).toHaveCount(2);
  expect(read(INDEX)).toBe(
    index.replace('data-variant="featured"', 'data-variant="quiet"'),
  );
});
