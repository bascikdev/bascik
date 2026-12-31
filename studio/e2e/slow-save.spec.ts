import {
  expect,
  test,
  type Locator,
  type Page,
  type Request,
  type Route,
} from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTLE_MS } from "../app/src/lib/asked-once.ts";
import { existingCanvas, PORT } from "../playwright.config.ts";
import { readPost, savePost } from "../src/posts.ts";
import { editComponent, editPage, openProject } from "../src/project.ts";
import { choose } from "./menu.ts";

// The design panel while a save hook (--save-hook) holds the server's answer:
// the file is written and the frames load again before the panel hears that
// its change was saved. Nothing typed, stepped or picked meanwhile is lost,
// and the keyboard stays in the panel. The hook here waits for as long as the
// file `hold` is there, so each test says when the answer comes, and, while the
// file `format` is there, rewrites the component as a formatter would (its
// lines, a hex color's case, the spaces and zeros in a value).

const HERE = import.meta.dirname;
const STUDIO_PORT = PORT + 60;

let base = "";
let studio: ChildProcess | undefined;
const file = (name: string) => join(base, "fixture", "src", name);
const INDEX = "pages/index.html";
const ABOUT = "pages/about.html";
const CARD = "components/book-card/book-card.html";
const read = (name: string) => readFileSync(file(name), "utf8");
let INDEX_HTML = "";
let CARD_HTML = "";
let ABOUT_HTML = "";

const holdAnswers = () => writeFileSync(join(base, "hold"), "");
const letAnswersGo = () => rmSync(join(base, "hold"), { force: true });
const formatSaves = () => writeFileSync(join(base, "format"), "");
const stopFormatting = () => rmSync(join(base, "format"), { force: true });

test.use({ baseURL: `http://localhost:${STUDIO_PORT}` });

test.beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "bascik-studio-slow-save-"));
  for (const folder of ["fixture", "shared-components"]) {
    cpSync(join(HERE, folder), join(base, folder), { recursive: true });
  }
  existingCanvas(join(base, "fixture"));
  // Ada's card picks the variant "featured".
  INDEX_HTML = read(INDEX).replace(
    'data-bascik-prop-author="Ada Okafor"\n',
    'data-bascik-prop-author="Ada Okafor"\n        data-variant="featured"\n',
  );
  CARD_HTML = read(CARD).replace(
    "  }\n</style>",
    '  }\n  .card[data-variant="featured"] {\n    margin: 0;\n  }\n  .card[data-variant="calm"] {\n    opacity: 0.9;\n  }\n</style>',
  );
  ABOUT_HTML = read(ABOUT);
  writeFileSync(
    join(base, "hook.mjs"),
    `import { existsSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
export default async ({ file, after }) => {
  if (file.endsWith("book-card.html") && existsSync(${JSON.stringify(join(base, "format"))}))
    writeFileSync(${JSON.stringify(file("components/book-card/book-card.html"))}, after
      .replace(/\\n+  }/g, "\\n\\n  }")
      .replace(/#[0-9A-F]{3,6}\\b/gi, (hex) => hex.toLowerCase())
      .replace(/(rgba\\(|var\\(|font-family: )([^;]*);/g, (_, name, rest) =>
        name + rest.replace(/,\\s*/g, ", ").replace(/ \\./g, " 0.") + ";"));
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

/** What the panel asks the studio for to be drawn, not answered yet. */
const asked = new Set<Request>();
/** A drawing of the panel that was asked for has been made: nothing it asked
    for is still on its way, and the page has had a turn since. */
const drawingDone = async (page: Page) => {
  const turn = () =>
    page.evaluate(async () => {
      await (await fetch("/api/tokens")).text();
    });
  await turn();
  await expect.poll(() => asked.size).toBe(0);
  await turn();
};

/** Do this, and wait until the page has been loaded again after it: what a
    style looks like does not tell, since it is previewed before it is saved. */
async function loadedAgainAfter(page: Page, act: () => Promise<void>) {
  await ada(page).evaluate((card) => card.setAttribute("data-old", ""));
  await act();
  await expect(ada(page)).not.toHaveAttribute("data-old");
}

/** Let the held answers go, and wait until the first is in the panel, with the
    drawing it asks for made. */
async function takeAnswer(page: Page): Promise<void> {
  const answer = page.waitForResponse(
    (response) => response.request().method() === "POST",
  );
  letAnswersGo();
  await (await answer).finished();
  await drawingDone(page);
}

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

/** Both files are as they were, and Ada's card is selected. */
test.beforeEach(async ({ page }) => {
  letAnswersGo();
  stopFormatting();
  if (read(INDEX) !== INDEX_HTML) writeFileSync(file(INDEX), INDEX_HTML);
  if (read(CARD) !== CARD_HTML) writeFileSync(file(CARD), CARD_HTML);
  // The dev server hears of files in the order they were written. Once it
  // gives another page as written after these two, it has heard of every write
  // to them, and none loads the page again under the click.
  const mark = `Written ${Date.now()}`;
  writeFileSync(
    file(ABOUT),
    ABOUT_HTML.replace("<h1>About</h1>", `<h1>${mark}</h1>`),
  );
  await expect
    .poll(async () =>
      (await fetch(`http://localhost:${STUDIO_PORT + 1}/about`)).text(),
    )
    .toContain(mark);
  asked.clear();
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      /\/api\/element\?|\/api\/tokens$/.test(request.url())
    )
      asked.add(request);
  });
  page.on("requestfinished", (request) => void asked.delete(request));
  page.on("requestfailed", (request) => void asked.delete(request));
  await page.goto("/");
  await expect(ada(page)).toHaveCSS("margin-top", "0px");
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  await frame(page).frameLocator("iframe").getByText("Ada Okafor").click();
  await expect(part(page, "style-where")).toContainText("Variant featured");
});
test.afterEach(() => {
  letAnswersGo();
  stopFormatting();
});

/** Give each field a value, leaving it with Tab, which sends it. */
async function typeInto(page: Page, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) {
    if ((await part(page, name).count()) === 0) await add(page, name);
    await part(page, name).press("ControlOrMeta+a");
    await page.keyboard.type(value);
    await page.keyboard.press("Tab");
  }
}
/** The fields hold these values. */
async function holds(page: Page, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values))
    await expect(part(page, name)).toHaveValue(value);
}
const STYLES = {
  color: "red",
  padding: "9px",
  background: "white",
  "font-size": "20px",
};
/** The rule of the variant "featured" in the file, on one line; undefined
    while the hook is writing the file, which is then empty. */
const featured = () =>
  /"featured"\] \{([^}]*)\}/.exec(read(CARD))?.[1]!.replace(/\s+/g, " ").trim();
const ALL_SAVED =
  "margin: 0; color: red; padding: 9px; background: white; font-size: 20px;";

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
  await takeAnswer(page);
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
  await takeAnswer(page);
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
  await takeAnswer(page);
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
  await loadedAgainAfter(page, () => page.mouse.down());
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
    "The change to the element selected before was not made. src/pages/index.html changed since this was drawn. Select the element again. What you typed: XPractical Type Systems",
  );
  expect(read(INDEX)).toBe(theirs);
});

const NO_ANSWER =
  "The studio's server did not answer, so the change may not be saved. Select the element again to see what the file has.";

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
  await expect(part(page, "note")).toHaveText(NO_ANSWER);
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

test("every style typed one after the other is saved when someone else changes another part of the component meanwhile", async ({
  page,
}) => {
  holdAnswers();
  await typeInto(page, { color: "red" });
  await expect.poll(featured).toBe("margin: 0; color: red;");
  writeFileSync(file(CARD), read(CARD).replace("opacity: 0.9", "opacity: 0.5"));
  await typeInto(page, STYLES);
  letAnswersGo();
  await expect.poll(featured).toBe(ALL_SAVED);
  await expect(ada(page)).toHaveCSS("font-size", "20px");
  expect(read(CARD)).toContain("opacity: 0.5");
  await drawingDone(page);
  await holds(page, STYLES);
  await expect(part(page, "note")).toHaveText("");
});

test("every style typed one after the other is saved when the save hook rewrites the component", async ({
  page,
}) => {
  formatSaves();
  await typeInto(page, STYLES);
  await expect.poll(featured).toBe(ALL_SAVED);
  await expect(ada(page)).toHaveCSS("font-size", "20px");
  await drawingDone(page);
  await holds(page, STYLES);
  await expect(part(page, "note")).toHaveText("");
});

test("a save hook that never ends is said, and that change and those after it are saved", async ({
  page,
}) => {
  holdAnswers();
  const answered = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith("/api/element"),
  );
  const typed = { title: "A New Title", author: "Ada Okafor Jr", color: "red" };
  await typeInto(page, typed);
  // Given up on after its 10 s (src/saves.ts), and answered.
  expect((await answered).status()).toBe(200);
  letAnswersGo();
  await expect.poll(featured).toBe("margin: 0; color: red;");
  expect(read(INDEX)).toContain('data-bascik-prop-title="A New Title"');
  expect(read(INDEX)).toContain('data-bascik-prop-author="Ada Okafor Jr"');
  await expect(part(page, "note")).toHaveText(
    "The save hook failed for src/pages/index.html (it did not finish within 10000 ms). The file was written; the hook's own record of it may be missing.",
  );
  await holds(page, typed);
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
});

test("a change whose answer is lost is never said to be unsaved, nor shown as saved", async ({
  page,
}) => {
  await page.route(
    "**/api/element",
    async (route) => {
      await route.fetch();
      await route.fulfill({ status: 504, body: "Gateway Timeout" });
    },
    { times: 1 },
  );
  await typeInto(page, { title: "A New Title" });
  const note = `${NO_ANSWER} What you typed: A New Title`;
  await expect(part(page, "note")).toHaveText(note);
  const title = part(page, "title");
  await expect(title).toHaveValue("A New Title");
  await expect(title).toHaveAttribute("aria-invalid", "true");
  // Selected again, as it says: the panel shows what the file has.
  await expect(ada(page)).toContainText("A New Title");
  await ada(page).click();
  await expect(title).not.toHaveAttribute("aria-invalid");
  await expect(title).toHaveValue("A New Title");
  // The words can be copied from the note until something is saved.
  await expect(part(page, "note")).toHaveText(note);
  await part(page, "align-center").click();
  await expect(part(page, "note")).toHaveText("");
});

const status = (page: Page) => page.getByTestId("studio-canvas-status");

test("a change that was saved is said to be, when its element is lost to someone else's; the note goes with the next selection", async ({
  page,
}) => {
  holdAnswers();
  await typeInto(page, { title: "A New Title" });
  await expect.poll(() => read(INDEX)).toContain("A New Title");
  const theirs = read(INDEX).replace("Grace Lin", "Grace Q. Lin");
  writeFileSync(file(INDEX), theirs);
  letAnswersGo();
  const saved =
    "Your change was saved. src/pages/index.html was then written again, by a save hook that formats files or by someone else. Select the element again.";
  await expect(part(page, "note")).toHaveText(saved);
  await expect(status(page)).toHaveText(saved);
  expect(read(INDEX)).toBe(theirs);
  await expect(card(page, "Grace Q. Lin")).toHaveCount(1);
  await ada(page).click();
  await holds(page, { title: "A New Title" });
  await expect(part(page, "note")).toHaveText("");
  await expect(status(page)).toHaveText("");
});

test("words typed on the page that were refused stay in the note when the selection is lost too", async ({
  page,
}) => {
  // Why the selection cannot be remembered comes after the refusal.
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route("**/api/selection", async (route) => {
    await released;
    await route.continue();
  });
  const heading = frame(page)
    .frameLocator("iframe")
    .getByRole("heading", { level: 1 });
  await heading.click();
  await expect(part(page, "heading")).toContainText("h1");
  await heading.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Lost words");
  writeFileSync(file(INDEX), read(INDEX).replace("Grace Lin", "Grace Q. Lin"));
  await page.keyboard.press("Enter");
  const note = /changed since this was drawn.* What you typed: Lost words$/;
  await expect(status(page)).toHaveText(note);
  const answers = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/selection") && response.status() === 400,
  );
  release();
  await (await answers).finished();
  await drawingDone(page);
  await expect(status(page)).toHaveText(note);
});

test("why an earlier selection was not remembered is not said once another is", async ({
  page,
}) => {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route(
    "**/api/selection",
    async (route) => {
      await released;
      await route.fulfill({ status: 400, json: { error: "Too late" } });
    },
    { times: 1 },
  );
  const refusal = page.waitForResponse((response) => response.status() === 400);
  for (const author of ["Grace Lin", "Ada Okafor"]) {
    const remembered = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/selection") &&
        response.request().postDataJSON().at,
    );
    await card(page, author).click();
    expect((await remembered).status()).toBe(200);
  }
  release();
  await (await refusal).finished();
  await drawingDone(page);
  await expect(status(page)).toHaveText("");
});

test("every refused text stays, marked, with the reason, until a later change is saved or the element is selected again", async ({
  page,
}) => {
  holdAnswers();
  await typeInto(page, { title: "A New Title" });
  await expect.poll(() => read(INDEX)).toContain("A New Title");
  // Someone else changes the page: what waits was typed for another version.
  const theirs = read(INDEX).replace("Grace Lin", "Grace Q. Lin");
  writeFileSync(file(INDEX), theirs);
  const refused = { author: "Ada O.", color: "red", padding: "9px" };
  await typeInto(page, refused);
  letAnswersGo();
  for (const name of Object.keys(refused))
    await expect(part(page, name)).toHaveAttribute("aria-invalid", "true");
  await drawingDone(page);
  await holds(page, { title: "A New Title", ...refused });
  await expect(part(page, "title")).not.toHaveAttribute("aria-invalid");
  await expect(part(page, "note")).toHaveText(
    "src/pages/index.html changed since this was drawn: it was written again while your change was being saved, by a save hook that formats files or by someone else. Select the element again. What you typed: Ada O.",
  );
  expect(read(INDEX)).toBe(theirs);
  expect(read(CARD)).toBe(CARD_HTML);
  await expect(card(page, "Grace Q. Lin")).toHaveCount(1);
  await ada(page).click();
  await expect(part(page, "color")).toHaveCount(0);
  await holds(page, { title: "A New Title", author: "Ada Okafor" });

  // Two refused one after the other, each for its own reason: both stay.
  await typeInto(page, { color: "red; blue" });
  await expect(part(page, "color")).toHaveAttribute("aria-invalid", "true");
  await typeInto(page, { padding: "1px; 2px" });
  const note = part(page, "note");
  await expect(note).toHaveText(/"red; blue" is not.*"1px; 2px" is not/);
  await holds(page, { color: "red; blue", padding: "1px; 2px" });
  // Sent again, only the other one is still refused.
  await typeInto(page, { padding: "9px" });
  await expect(ada(page)).toHaveCSS("padding-top", "9px");
  expect(featured()).toBe("margin: 0; padding: 9px;");
  await expect(note).toHaveText("");
  await expect(part(page, "color")).toHaveCount(0);
});

test("a press let go over the page ends, and the next element selected is the one Delete takes", async ({
  page,
}) => {
  await part(page, "duplicate").hover();
  await page.mouse.down();
  await card(page, "Grace Lin").hover();
  await page.mouse.up();
  await card(page, "Grace Lin").click();
  await expect(part(page, "title")).toHaveValue("Refactoring the Monolith");
  await part(page, "remove").click();
  await expect(card(page, "Grace Lin")).toHaveCount(0);
  await expect(ada(page)).toHaveCount(1);
  expect(read(INDEX)).toContain("Ada Okafor");
});

/** Select a card and hold its reading, until the returned function is called
    and the panel had its chance to be drawn. */
async function selectReadLater(card: Locator): Promise<() => Promise<void>> {
  const page = card.page();
  const readings = (url: URL) =>
    url.pathname === "/api/element" && url.search !== "";
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  let asked = () => {};
  const reading = new Promise<void>((done) => (asked = done));
  await page.route(readings, async (route) => {
    asked();
    await released;
    await route.continue();
  });
  await card.click();
  await reading;
  return async () => {
    release();
    await drawingDone(page);
  };
}

test("what is typed or pressed in the panel while another element is read is for the element it shows", async ({
  page,
}) => {
  const title = part(page, "title");
  let land = await selectReadLater(card(page, "Grace Lin"));
  await title.press("ControlOrMeta+a");
  await page.keyboard.type("A New");
  await land();
  await expect(title).toHaveValue("A New");
  await expect(title).toBeFocused();
  await page.keyboard.type(" Title");
  await page.keyboard.press("Tab");
  await expect(title).toHaveValue("Refactoring the Monolith");
  await expect(ada(page)).toContainText("A New Title");
  await expect(card(page, "Grace Lin")).toContainText(
    "Refactoring the Monolith",
  );

  await ada(page).click();
  await expect(title).toHaveValue("A New Title");
  land = await selectReadLater(card(page, "Grace Lin"));
  await part(page, "remove").hover();
  await page.mouse.down();
  await land();
  await page.mouse.up();
  await expect(ada(page)).toHaveCount(0);
  await expect(title).toHaveValue("Refactoring the Monolith");
  expect(read(INDEX)).toContain("Grace Lin");
});

test("selecting the same element again while it is saved keeps what was typed", async ({
  page,
}) => {
  holdAnswers();
  await typeInto(page, { color: "red" });
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
  await add(page, "padding");
  await page.keyboard.type("9px");
  await part(page, "title").fill("A New Title");
  await ada(page).click();
  await drawingDone(page);
  const typed = { color: "red", padding: "9px", title: "A New Title" };
  await holds(page, typed);
  letAnswersGo();
  await expect(ada(page)).toContainText("A New Title");
  await drawingDone(page);
  await holds(page, typed);
  await expect(ada(page)).toHaveCSS("padding-top", "9px");
  expect(featured()).toBe("margin: 0; color: red; padding: 9px;");
});

test("Backspace never deletes the element after the control in use is turned off or taken away", async ({
  page,
}) => {
  const cards = frame(page).frameLocator("iframe").getByTestId("book-card");
  // The last one cannot move down: the button goes off with the keyboard on it.
  const down = part(page, "move-ahead");
  await part(page, "move-back").click();
  await expect(down).toBeEnabled();
  await down.focus();
  await page.keyboard.press("Enter");
  await expect(down).toBeDisabled();
  await expect(part(page, "add-style")).toBeFocused();
  await page.keyboard.press("Backspace");
  // An added style not sent yet, taken off with its own button.
  await add(page, "color");
  await part(page, "color-remove").click();
  await expect(part(page, "color")).toHaveCount(0);
  await expect(part(page, "add-style")).toBeFocused();
  await page.keyboard.press("Backspace");
  // A deletion would be the change before this one.
  await part(page, "align-center").click();
  await expect(ada(page)).toHaveCSS("text-align", "center");
  await expect(cards).toHaveCount(2);
  expect(read(INDEX)).toContain("Ada Okafor");
});

/* ---- The keyboard stays in the panel, and its keys never reach the page ---- */

test("the list of styles to add keeps the keyboard when the save before it is answered", async ({
  page,
}) => {
  const add = part(page, "add-style");
  holdAnswers();
  await part(page, "margin").fill("3px");
  // Reached with the keyboard, from a field whose text this sends.
  await add.focus();
  await expect(ada(page)).toHaveCSS("margin-top", "3px");
  // Drawn again: the row is a new one.
  await part(page, "margin").evaluate((row) =>
    row.setAttribute("data-old", ""),
  );
  letAnswersGo();
  await expect(part(page, "margin")).not.toHaveAttribute("data-old");
  await drawingDone(page);
  await expect(add).toBeFocused();
  await page.keyboard.press("Backspace");
  await expect(ada(page)).toHaveCount(1);
  // An element of a page has no styles of its own, so no list of them.
  await frame(page).frameLocator("iframe").getByRole("heading").first().click();
  await expect(part(page, "style-where")).toContainText("Styles live in");
  await expect(add).toBeHidden();
});

test("a value typed right after one the save hook formats is saved over it", async ({
  page,
}) => {
  formatSaves();
  for (const [property, first, second, saved] of [
    ["color", "#FFF", "#ABC", "#abc"],
    ["background", "rgba(0,0,0,.5)", "rgba(0,0,0,.6)", "rgba(0, 0, 0, 0.6)"],
    ["font-family", "Arial,serif", "Georgia,serif", "Georgia, serif"],
    ["background", "var(--x,#FFF)", "var(--x,#ABC)", "var(--x, #abc)"],
  ] as const) {
    holdAnswers();
    await typeInto(page, { [property]: first });
    await typeInto(page, { [property]: second });
    letAnswersGo();
    await expect.poll(featured).toContain(`${property}: ${saved};`);
    await expect(part(page, property)).toHaveValue(saved);
    await expect(part(page, "note")).toHaveText("");
  }
});

test("a value someone else gave a style while its save hook ran is never set over", async ({
  page,
}) => {
  holdAnswers();
  await typeInto(page, { color: "red" });
  await expect.poll(featured).toContain("color: red;");
  const theirs = read(CARD).replace("color: red;", "color: teal;");
  writeFileSync(file(CARD), theirs);
  await typeInto(page, { color: "blue" });
  letAnswersGo();
  await expect(part(page, "note")).toHaveText(
    "src/components/book-card/book-card.html changed since this was drawn. Select the element again.",
  );
  await expect(part(page, "color")).toHaveValue("blue");
  expect(read(CARD)).toBe(theirs);
});

test("a half-typed text is not saved when the window is left, and is when its field is", async ({
  page,
}) => {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") sent.push(request.postData() ?? "");
  });
  const title = part(page, "title");
  await title.press("ControlOrMeta+a");
  await page.keyboard.type("Half");
  // As a browser tells the page: the field loses the keyboard, and is still
  // the page's own active element.
  const leaveWindow = (field: Locator) =>
    field.evaluate((element) => {
      element.dispatchEvent(new FocusEvent("blur"));
      element.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
  await leaveWindow(title);
  await page.keyboard.type(" of it");
  await page.keyboard.press("Tab");
  await expect(ada(page)).toContainText("Half of it");
  expect(sent.filter((body) => body.includes('"Half"'))).toEqual([]);

  // A color not picked yet stays on the canvas, and in its swatch.
  await add(page, "color");
  const swatch = part(page, "color-pick");
  await swatch.evaluate((input: HTMLInputElement) => {
    input.focus();
    input.value = "#0000ff";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await leaveWindow(swatch);
  await expect(swatch).toHaveValue("#0000ff");
  await expect(ada(page)).toHaveCSS("color", "rgb(0, 0, 255)");
});

test("the person's own saves still on their way do not refuse what they type on another element", async ({
  page,
}) => {
  holdAnswers();
  await typeInto(page, { title: "A New Title" });
  await expect.poll(() => read(INDEX)).toContain("A New Title");
  await typeInto(page, { author: "Ada O." });
  // Grace's card is read between the two writes.
  await card(page, "Grace Lin").click();
  const title = part(page, "title");
  await expect(title).toHaveValue("Refactoring the Monolith");
  letAnswersGo();
  await expect.poll(() => read(INDEX)).toContain("Ada O.");
  await expect(card(page, "Ada O.")).toHaveCount(1);
  await drawingDone(page);
  await typeInto(page, { title: "The Next One" });
  await expect(card(page, "Grace Lin")).toContainText("The Next One");
  await expect(part(page, "note")).toHaveText("");
  for (const text of ["A New Title", "Ada O.", "The Next One"])
    expect(read(INDEX)).toContain(text);
});

test("the rows of a variant are off once another is picked, until the panel shows the new one's", async ({
  page,
}) => {
  const variant = part(page, "variant");
  const align = part(page, "align-center");
  const margin = part(page, "margin");
  const release = await holdRequest(page);
  await variant.selectOption("calm");
  for (const control of [margin, part(page, "add-style"), align])
    await expect(control).toBeDisabled();
  release();
  await expect(part(page, "style-name")).toHaveText(["opacity"]);
  await expect(part(page, "style-where")).toContainText("Variant calm");
  for (const control of [part(page, "opacity"), align])
    await expect(control).toBeEnabled();
  await align.click();
  await expect(ada(page)).toHaveCSS("text-align", "center");
  expect(featured()).toBe("margin: 0;");

  // Refused, the panel goes back to the one the file has, also while a text
  // that was refused is kept from being drawn over.
  await typeInto(page, { opacity: "1; 2" });
  await expect(part(page, "opacity")).toHaveAttribute("aria-invalid", "true");
  const fail = await holdRequest(page, false);
  await variant.selectOption("featured");
  await expect(align).toBeDisabled();
  fail();
  await expect(align).toBeEnabled();
  await expect(variant).toHaveValue("calm");
  await expect(part(page, "opacity")).toHaveValue("1; 2");
});

test("a press let go over the page is no press: the panel is drawn when its save is answered", async ({
  page,
}) => {
  holdAnswers();
  await add(page, "color");
  await page.keyboard.type("red");
  await part(page, "duplicate").hover();
  await page.mouse.down();
  await expect(ada(page)).toHaveCSS("color", "rgb(255, 0, 0)");
  await card(page, "Grace Lin").hover();
  await page.mouse.up();
  letAnswersGo();
  // A row drawn again shows the color its swatch had none of.
  await expect(part(page, "color-pick")).toHaveValue("#ff0000");
  await expect(ada(page)).toHaveCount(1);
});

test("a button held down with the Space key gets its click when the panel hears of a save", async ({
  page,
}) => {
  holdAnswers();
  await add(page, "color");
  await page.keyboard.type("red");
  await loadedAgainAfter(page, async () => {
    await part(page, "color-remove").focus();
    await page.keyboard.down(" ");
  });
  await takeAnswer(page);
  await page.keyboard.up(" ");
  await expect.poll(() => read(CARD)).toBe(CARD_HTML);
  await expect(part(page, "color")).toHaveCount(0);
  await expect(part(page, "add-style")).toBeFocused();
});

for (const when of ["before the step", "after the step", "after it is left"])
  test(`one side stepped right after another is saved when the first is answered ${when}`, async ({
    page,
  }) => {
    // The component's own padding, in its own style.
    await part(page, "enter").click();
    await expect(part(page, "heading")).toHaveText("<article>");
    await part(page, "padding-each").click();
    await part(page, "padding-top").focus();
    holdAnswers();
    const answered = async (now: string) => {
      if (now !== when) return;
      // Written, and its answer held until now.
      await expect
        .poll(() => read(CARD))
        .toContain("    padding: 1.1rem 1rem 1rem;\n");
      const right = part(page, "padding-right");
      await right.evaluate((field) => field.setAttribute("data-old", ""));
      await takeAnswer(page);
      // With nothing in use the panel is drawn again: the field is a new one.
      if (when === "before the step")
        await expect(right).not.toHaveAttribute("data-old");
    };
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Tab");
    await answered("before the step");
    await page.keyboard.press("ArrowUp");
    await answered("after the step");
    await page.keyboard.press("Tab");
    await answered("after it is left");
    await expect
      .poll(() => read(CARD))
      .toContain("    padding: 1.1rem 1.1rem 1rem 1rem;\n");
    await expect(part(page, "padding-bottom")).toBeFocused();
  });

/* ---- A list has no undo of its own ---- */

/** The page before the last move. */
let beforeLast = "";
for (const [what, act, undone, on] of [
  [
    "a style is taken off",
    async (page: Page) => {
      await part(page, "margin-remove").click();
      await expect.poll(featured).toBe("");
    },
    () => featured() === "margin: 0;",
    "add-style",
  ],
  [
    "a token is picked",
    async (page: Page) => {
      await part(page, "margin-token").focus();
      await part(page, "margin-token").selectOption({ index: 1 });
      await expect.poll(featured).toContain("margin: var(--");
    },
    () => featured() === "margin: 0;",
    "margin-token",
  ],
  [
    "a look is picked",
    async (page: Page) => {
      await part(page, "variant").focus();
      await part(page, "variant").selectOption("calm");
      await expect.poll(() => read(INDEX)).toContain('data-variant="calm"');
    },
    () => read(INDEX) === INDEX_HTML,
    "variant",
  ],
  [
    "the element is moved up to the end",
    async (page: Page) => {
      // Up past the other card, then past the heading.
      for (let moves = 0; moves < 2; moves++) {
        beforeLast = read(INDEX);
        await part(page, "move-back").click();
        await expect.poll(() => read(INDEX)).not.toBe(beforeLast);
      }
      await expect(part(page, "move-back")).toBeDisabled();
    },
    () => read(INDEX) === beforeLast,
    "add-style",
  ],
] as const)
  test(`Undo by its key takes it back after ${what}, and Delete there is not used and says why`, async ({
    page,
  }) => {
    await act(page);
    await drawingDone(page);
    // The panel keeps the keyboard, on a list.
    await expect(part(page, on)).toBeFocused();
    await page.keyboard.press("Delete");
    await page.keyboard.press("ControlOrMeta+d");
    await expect(page.getByTestId("studio-canvas-status")).toHaveText(
      "Click the element first, then press the key again.",
    );
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(undone).toBe(true);
    expect(read(CARD)).toBe(CARD_HTML);
  });

test("Undo waits for the changes asked for before it, and takes back the last of them", async ({
  page,
}) => {
  holdAnswers();
  await typeInto(page, { color: "red", padding: "9px" });
  await expect.poll(featured).toBe("margin: 0; color: red;");
  await part(page, "heading").click();
  await page.keyboard.press("ControlOrMeta+z");
  const undone = page.waitForResponse("**/api/undo");
  letAnswersGo();
  expect((await undone).status()).toBe(200);
  expect(featured()).toBe("margin: 0; color: red;");
});

/* ---- Undo keeps its place among the changes asked for around it ---- */

const heading = (page: Page) =>
  frame(page).frameLocator("iframe").getByRole("heading", { level: 1 });
const pressUndo = {
  menu: (page: Page) => choose(page, "edit", "undo"),
  key: async (page: Page) => {
    // Off the text fields, whose own undo it is there.
    await part(page, "variant").focus();
    await page.keyboard.press("ControlOrMeta+z");
  },
};
const UNDO_WAITS = "Undoing as soon as your changes are saved…";

/** Whether closing the studio asks first. */
const asksToLeave = (page: Page) =>
  page.evaluate(
    () => !dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );

/** Type over the page's heading, or its paragraph, and leave it with Enter,
    which sends it. */
async function typeOnPage(
  page: Page,
  words: string,
  times = 1,
  tag: "h1" | "p" = "h1",
) {
  const element =
    tag === "h1"
      ? heading(page)
      : frame(page).frameLocator("iframe").locator("main > p");
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  await element.click();
  await expect(part(page, "heading")).toHaveText(`<${tag}>`);
  await drawingDone(page);
  await element.click();
  await expect(element).toHaveJSProperty("isContentEditable", true);
  await page.keyboard.press("ControlOrMeta+a");
  if (times > 1) await page.keyboard.insertText(words.repeat(times));
  else await page.keyboard.type(words);
  await page.keyboard.press("Enter");
  await expect(frame(page)).not.toHaveAttribute("data-typing");
}

/** What the studio is asked to change, in order: "undo", or the new value, or
    what is done when there is none ("duplicate"). */
function changesAsked(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (!/\/api\/(undo|element)$/.test(request.url())) return;
    const { action, value, text, pieces, op } = request.postDataJSON();
    sent.push(action ?? value ?? text ?? pieces?.join("") ?? op);
  });
  return sent;
}

for (const [by, press] of Object.entries(pressUndo))
  for (const [where, next, last] of [
    [
      "in the panel, on the same element",
      (page: Page) => typeInto(page, { author: "Next" }),
      'author="Next"',
    ],
    [
      "in the panel, on another element",
      async (page: Page) => {
        await card(page, "Grace Lin").click();
        await expect(part(page, "author")).toHaveValue("Grace Lin");
        await typeInto(page, { title: "Next" });
      },
      'title="Next"',
    ],
    ["on the page", (page: Page) => typeOnPage(page, "Next"), "<h1>Next</h1>"],
  ] as const)
    test(`a change ${where}, after Undo by the ${by} and before its answer, is made after it, and is not what it takes back`, async ({
      page,
    }) => {
      const sent = changesAsked(page);
      holdAnswers();
      await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
      await typeInto(page, { title: "Meant" });
      await press(page);
      await expect(status(page)).toHaveText(UNDO_WAITS);
      await next(page);
      expect(sent).toEqual(["red"]);
      letAnswersGo();
      await expect.poll(() => read(INDEX)).toContain(last);
      expect(sent).toEqual(["red", "Meant", "undo", "Next"]);
      expect(read(INDEX)).toContain('title="Practical Type Systems"');
      expect(featured()).toBe("margin: 0; color: red;");
      await expect(status(page)).toHaveText("");
      await expect(part(page, "note")).toHaveText("");
    });

test("a change asked for while Undo itself is not answered waits for it, and what is being typed then stays", async ({
  page,
}) => {
  const sent = changesAsked(page);
  await typeInto(page, { title: "Meant" });
  await expect(ada(page)).toContainText("Meant");
  await drawingDone(page);
  holdAnswers();
  await pressUndo.key(page);
  await expect.poll(() => read(INDEX)).toBe(INDEX_HTML);
  await typeInto(page, { author: "Next" });
  await add(page, "padding");
  await page.keyboard.type("9p");
  await drawingDone(page);
  expect(sent).toEqual(["Meant", "undo"]);
  expect(read(INDEX)).toBe(INDEX_HTML);
  letAnswersGo();
  await expect.poll(() => read(INDEX)).toContain('author="Next"');
  expect(read(INDEX)).toContain('title="Practical Type Systems"');
  await drawingDone(page);
  await expect(part(page, "padding")).toBeFocused();
  await page.keyboard.type("x");
  await page.keyboard.press("Tab");
  await expect.poll(featured).toBe("margin: 0; padding: 9px;");
  await expect(part(page, "title")).toHaveValue("Practical Type Systems");
  await expect(part(page, "note")).toHaveText("");
});

test("Undo takes back the last change asked for, whether it was made on the page or in the panel", async ({
  page,
}) => {
  const sent = changesAsked(page);
  holdAnswers();
  await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
  await typeOnPage(page, "From The Page");
  await pressUndo.menu(page);
  await typeOnPage(page, "Kept");
  await ada(page).click();
  await expect(part(page, "style-where")).toContainText("Variant featured");
  await typeInto(page, { title: "From The Panel" });
  await pressUndo.menu(page);
  expect(sent).toEqual(["red"]);
  letAnswersGo();
  await expect.poll(() => sent.length).toBe(6);
  await expect(status(page)).toHaveText("");
  expect(sent).toEqual([
    "red",
    "From The Page",
    "undo",
    "Kept",
    "From The Panel",
    "undo",
  ]);
  expect(featured()).toBe("margin: 0; color: red;");
  expect(read(INDEX)).toBe(
    INDEX_HTML.replace("<h1>Corner Bookshop</h1>", "<h1>Kept</h1>"),
  );
});

test("Undo pressed twice, then Redo, then a change: each is done in its turn", async ({
  page,
}) => {
  const sent = changesAsked(page);
  holdAnswers();
  await typeInto(page, { color: "red", padding: "9px", title: "Third" });
  await expect.poll(featured).toBe("margin: 0; color: red;");
  await pressUndo.key(page);
  await pressUndo.key(page);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await typeInto(page, { author: "Fourth" });
  expect(sent).toEqual(["red"]);
  // Closing the studio now would lose what is not sent: it asks first.
  expect(await asksToLeave(page)).toBe(true);
  letAnswersGo();
  await expect.poll(() => read(INDEX)).toContain('author="Fourth"');
  expect(sent).toEqual([
    "red",
    "9px",
    "Third",
    "undo",
    "undo",
    "redo",
    "Fourth",
  ]);
  expect(featured()).toBe("margin: 0; color: red; padding: 9px;");
  expect(read(INDEX)).toContain('title="Practical Type Systems"');
  await expect(status(page)).toHaveText("");
  await expect.poll(() => asksToLeave(page)).toBe(false);
  // Made after the redo, so it is the last one, and the redone one before it.
  await drawingDone(page);
  await pressUndo.menu(page);
  await expect.poll(() => read(INDEX)).toBe(INDEX_HTML);
  await pressUndo.menu(page);
  await expect.poll(featured).toBe("margin: 0; color: red;");
});

test("an Undo that is refused, or not answered, says so and stops nothing asked for after it", async ({
  page,
}) => {
  await typeInto(page, { title: "Meant" });
  await expect(ada(page)).toContainText("Meant");
  await drawingDone(page);
  const theirs = read(INDEX).replace("Grace Lin", "Grace Q. Lin");
  writeFileSync(file(INDEX), theirs);
  await expect(card(page, "Grace Q. Lin")).toHaveCount(1);
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  await ada(page).click();
  await drawingDone(page);
  await pressUndo.menu(page);
  await typeInto(page, { color: "red" });
  await expect.poll(featured).toBe("margin: 0; color: red;");
  await expect(status(page)).toContainText("Nothing was undone: Home has been");
  expect(read(INDEX)).toBe(theirs);
  await page.route("**/api/undo", (route) => route.abort());
  await pressUndo.menu(page);
  await typeInto(page, { color: "blue" });
  await expect.poll(featured).toBe("margin: 0; color: blue;");
  await expect(status(page)).toHaveText(
    "The studio's server did not answer, so the last change may not be undone.",
  );
});

test("a change made to what Undo takes away is refused, with its words and the reason", async ({
  page,
}) => {
  await part(page, "duplicate").click();
  await expect(ada(page)).toHaveCount(2);
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  await ada(page).last().click();
  await drawingDone(page);
  await part(page, "title").fill("Words In The Copy");
  holdAnswers();
  await page.keyboard.press("Tab");
  await expect.poll(() => read(INDEX)).toContain("Words In The Copy");
  await pressUndo.menu(page);
  await pressUndo.menu(page);
  await typeInto(page, { author: "Lost?" });
  letAnswersGo();
  await expect(part(page, "note")).toContainText("What you typed: Lost?");
  await expect(part(page, "note")).toContainText("changed since");
  expect(read(INDEX)).toBe(INDEX_HTML);
});

test("a style set again after Undo, over the value it took back, is saved, also when its element was left", async ({
  page,
}) => {
  await typeInto(page, { color: "red" });
  await expect.poll(featured).toBe("margin: 0; color: red;");
  await drawingDone(page);
  holdAnswers();
  await typeInto(page, { color: "blue" });
  await expect.poll(featured).toBe("margin: 0; color: blue;");
  await pressUndo.menu(page);
  await typeInto(page, { color: "green" });
  letAnswersGo();
  await expect.poll(featured).toBe("margin: 0; color: green;");
  await expect(part(page, "color")).toHaveValue("green");
  await drawingDone(page);
  holdAnswers();
  await typeInto(page, { padding: "9px" });
  await pressUndo.menu(page);
  await typeInto(page, { padding: "5px" });
  await card(page, "Grace Lin").click();
  letAnswersGo();
  await expect.poll(featured).toBe("margin: 0; color: green; padding: 5px;");
  await expect(part(page, "author")).toHaveValue("Grace Lin");
  await expect(part(page, "note")).toHaveText("");
});

test("Undo by its key takes back a change that waited while words asked for before it were refused", async ({
  page,
}) => {
  const sent = changesAsked(page);
  holdAnswers();
  await loadedAgainAfter(page, () => typeInto(page, { padding: "9px" }));
  await typeInto(page, { margin: "6px}" });
  await card(page, "Grace Lin").click();
  await expect(part(page, "author")).toHaveValue("Grace Lin");
  await typeInto(page, { title: "Meant" });
  await pressUndo.key(page);
  await expect(status(page)).toHaveText(UNDO_WAITS);
  expect(sent).toEqual(["9px"]);
  letAnswersGo();
  await expect.poll(() => sent).toEqual(["9px", "6px}", "Meant", "undo"]);
  await expect.poll(() => read(INDEX)).toBe(INDEX_HTML);
  expect(featured()).toBe("margin: 0; padding: 9px;");
  await expect(status(page)).toHaveText("");
  // The refused words are kept, and said.
  await expect(part(page, "note")).toContainText("What you typed: 6px}");
});

/** The words "Refused", typed on the page, are not saved. */
const refuseOnPage = (page: Page) =>
  page.route("**/api/element", (route) =>
    route.request().postDataJSON()?.pieces?.join("") === "Refused"
      ? route.fulfill({ status: 409, json: { error: "Not saved." } })
      : route.fallback(),
  );
const HELD =
  "Nothing was undone: what you typed before was not saved. Click an element, then press the key again.";

/** A style typed in the panel is refused once Grace's card is selected, so the
    panel's note has what was typed, and Undo's key is held back. */
async function refuseInPanel(page: Page): Promise<void> {
  const release = await holdRequest(page);
  await typeInto(page, { margin: "6px}" });
  await card(page, "Grace Lin").click();
  await expect(part(page, "author")).toHaveValue("Grace Lin");
  release();
  await expect(part(page, "note")).toContainText("What you typed: 6px}");
  await expect(part(page, "note")).toHaveAttribute("data-unsaved");
  await drawingDone(page);
}

test("Undo by its key takes back a change still being saved, asked for once words before it were known to be refused", async ({
  page,
}) => {
  await refuseInPanel(page);
  const sent = changesAsked(page);
  holdAnswers();
  await typeInto(page, { title: "Meant" });
  await expect.poll(() => read(INDEX)).toContain('title="Meant"');
  await pressUndo.key(page);
  await expect(status(page)).toHaveText(UNDO_WAITS);
  letAnswersGo();
  await expect.poll(() => sent).toEqual(["Meant", "undo"]);
  await expect.poll(() => read(INDEX)).toBe(INDEX_HTML);
  await expect(status(page)).toHaveText("");
});

test("Undo by its key held back says so at once when nothing is being saved, until an element is clicked, and never over what an Undo came to", async ({
  page,
}) => {
  await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
  await expect.poll(featured).toBe("margin: 0; color: red;");
  await drawingDone(page);
  await refuseInPanel(page);
  const sent = changesAsked(page);
  await pressUndo.key(page);
  await expect(status(page)).toHaveText(HELD);
  expect(sent).toEqual([]);
  await page.route("**/api/undo", (route) =>
    route.fulfill({ status: 409, json: { error: "Refused." } }),
  );
  await pressUndo.menu(page);
  await expect(status(page)).toHaveText("Refused.");
  await pressUndo.key(page);
  await drawingDone(page);
  await expect(status(page)).toHaveText("Refused.");
  await page.unroute("**/api/undo");
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  await ada(page).click();
  await expect(part(page, "author")).toHaveValue("Ada Okafor");
  await pressUndo.key(page);
  await expect.poll(featured).toBe("margin: 0;");
  await expect(status(page)).toHaveText("");
});

test("Undo by its key takes back a change that waited while words typed on the page before it were refused", async ({
  page,
}) => {
  const sent = changesAsked(page);
  await refuseOnPage(page);
  holdAnswers();
  await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
  await typeOnPage(page, "Refused");
  await ada(page).click();
  await expect(part(page, "style-where")).toContainText("Variant featured");
  await typeInto(page, { title: "Meant" });
  await pressUndo.key(page);
  letAnswersGo();
  await expect.poll(() => sent).toEqual(["red", "Refused", "Meant", "undo"]);
  await expect.poll(() => read(INDEX)).toBe(INDEX_HTML);
  await expect(status(page)).toHaveText("Not saved. What you typed: Refused");
});

test("Undo by its key that waited, and is held back by words typed on the page, says so", async ({
  page,
}) => {
  const sent = changesAsked(page);
  await refuseOnPage(page);
  holdAnswers();
  await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
  await typeOnPage(page, "Refused");
  await pressUndo.key(page);
  await pressUndo.key(page);
  await expect(status(page)).toHaveText(UNDO_WAITS);
  letAnswersGo();
  await expect(status(page)).toHaveText(
    `${HELD} Not saved. What you typed: Refused`,
  );
  expect(sent).toEqual(["red", "Refused"]);
});

test("Undo by its key that waited, and is held back by words typed in the panel, says so, and works once an element is clicked", async ({
  page,
}) => {
  const sent = changesAsked(page);
  holdAnswers();
  await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
  await part(page, "margin").fill("6px}");
  await card(page, "Grace Lin").click();
  await expect(part(page, "author")).toHaveValue("Grace Lin");
  await pressUndo.key(page);
  await expect(status(page)).toHaveText(UNDO_WAITS);
  letAnswersGo();
  await expect(part(page, "note")).toContainText("What you typed: 6px}");
  await expect(status(page)).toHaveText(HELD);
  expect(sent).toEqual(["red", "6px}"]);
  await drawingDone(page);
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  await card(page, "Grace Lin").click();
  await expect(status(page)).toHaveText("");
  await pressUndo.key(page);
  await expect.poll(featured).toBe("margin: 0;");
});

test("the newest words not saved hold Undo by its key back, though a change asked for before them is refused later and another is saved", async ({
  page,
}) => {
  const sent = changesAsked(page);
  await refuseOnPage(page);
  holdAnswers();
  await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
  await typeOnPage(page, "Refused");
  await ada(page).click();
  await expect(part(page, "style-where")).toContainText("Variant featured");
  await typeInto(page, { title: "Before Them" });
  await typeOnPage(page, "x", 10_050);
  await expect(status(page)).toContainText("over 10,000 characters");
  await pressUndo.key(page);
  letAnswersGo();
  await expect.poll(() => read(INDEX)).toContain("Before Them");
  await drawingDone(page);
  await pressUndo.key(page);
  await expect(status(page)).toHaveAttribute("data-unsaved");
  expect(sent).toEqual(["red", "Refused", "Before Them"]);
});

for (const [what, goOn, stays] of [
  [
    "chooses another element",
    async (page: Page) => {
      await card(page, "Grace Lin").click();
      await expect(part(page, "author")).toHaveValue("Grace Lin");
    },
    async (page: Page) => expect(part(page, "author")).toHaveValue("Grace Lin"),
  ],
  [
    "types in a field",
    async (page: Page) => {
      await part(page, "author").focus();
      await page.keyboard.type("x");
    },
    async (page: Page) => {
      await expect(part(page, "author")).toBeFocused();
      await expect(part(page, "author")).toHaveValue(/x/);
    },
  ],
  [
    "clicks into a field",
    (page: Page) => part(page, "author").click(),
    async (page: Page) => {
      await expect(part(page, "author")).toBeFocused();
      await page.keyboard.press("End");
      await page.keyboard.type(" II");
      await expect(part(page, "author")).toHaveValue("Ada Okafor II");
    },
  ],
  [
    "goes to a field with the Tab key",
    async (page: Page) => {
      await part(page, "title").focus();
      await page.keyboard.press("Tab");
      await expect(part(page, "author")).toBeFocused();
    },
    async (page: Page) => expect(part(page, "author")).toBeFocused(),
  ],
  [
    "makes a copy from the menu",
    (page: Page) => choose(page, "edit", "duplicate"),
    async (page: Page) => {
      await expect(ada(page)).toHaveCount(2);
      await expect(part(page, "author")).toHaveValue("Ada Okafor");
    },
  ],
] as const)
  test(`the panel stays when the person ${what} before Undo is answered`, async ({
    page,
  }) => {
    holdAnswers();
    await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
    await pressUndo.menu(page);
    await expect(status(page)).toHaveText(UNDO_WAITS);
    await goOn(page);
    letAnswersGo();
    await expect.poll(featured).toBe("margin: 0;");
    await expect(status(page)).toHaveText("");
    await drawingDone(page);
    await expect(part(page, "heading")).toBeVisible();
    await stays(page);
  });

test("the panel goes when Undo is answered and the person did nothing else", async ({
  page,
}) => {
  holdAnswers();
  await typeInto(page, { color: "red" });
  await pressUndo.menu(page);
  letAnswersGo();
  await expect.poll(featured).toBe("margin: 0;");
  await expect(part(page, "heading")).toBeHidden();
});

test("a menu action waiting for its element to be read keeps its place before Undo, and closing the studio then asks first", async ({
  page,
}) => {
  const sent = changesAsked(page);
  await typeInto(page, { title: "Kept" });
  await expect(ada(page)).toContainText("Kept");
  await drawingDone(page);
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  const land = await selectReadLater(card(page, "Grace Lin"));
  await choose(page, "edit", "duplicate");
  expect(await asksToLeave(page)).toBe(true);
  await pressUndo.menu(page);
  await expect(status(page)).toHaveText(UNDO_WAITS);
  expect(sent).toEqual(["Kept"]);
  await land();
  await expect.poll(() => sent).toEqual(["Kept", "duplicate", "undo"]);
  await expect(status(page)).toHaveText("");
  expect(read(INDEX)).toBe(
    INDEX_HTML.replace("Practical Type Systems", "Kept"),
  );
  await expect.poll(() => asksToLeave(page)).toBe(false);
});

test("an Undo that is never answered is given up on after a minute, and what waits for it is saved", async ({
  page,
}) => {
  await typeInto(page, { title: "Meant" });
  await expect(ada(page)).toContainText("Meant");
  await drawingDone(page);
  await page.route("**/api/undo", () => {});
  // The minute is up when the test says so.
  await page.evaluate(() => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => {
      if (ms !== 60_000) return real(ms);
      const minute = new AbortController();
      document.addEventListener("minute-up", () => minute.abort(), {
        once: true,
      });
      return minute.signal;
    };
  });
  const undo = page.waitForRequest("**/api/undo");
  await pressUndo.menu(page);
  await undo;
  await typeInto(page, { author: "Next" });
  expect(read(INDEX)).not.toContain("Next");
  await page.evaluate(() => document.dispatchEvent(new Event("minute-up")));
  await expect(status(page)).toHaveText(
    "The studio's server did not answer, so the last change may not be undone.",
  );
  await expect.poll(() => read(INDEX)).toContain('author="Next"');
});

/* ---- The three views that save with Save: articles, content and source ---- */

const inContent = (name: string) => join(base, "fixture", "content", name);
/** Open a file in the source editor, as the navigator does (line 0), or a
    menu that names a line. */
const openFile = (page: Page, file: string, line = 0) =>
  page.evaluate(
    (detail) =>
      document.dispatchEvent(new CustomEvent("studio:open-file", { detail })),
    { file, line },
  );

/** Hold the next reading of an article, an entry or a source file, or its next
    save, until `answer` is called, which waits for the view to have it. */
const holdNextOf = async (
  page: Page,
  api: "posts" | "content" | "file",
  method: "GET" | "POST",
) => {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  let taken = () => {};
  const asked = new Promise<void>((done) => (taken = done));
  let held = true;
  await page.route(
    (url) =>
      url.pathname === `/api/${api}` &&
      (method === "POST" || /slug=|file=/.test(url.search)),
    async (route) => {
      if (!held || route.request().method() !== method) return route.fallback();
      held = false;
      // Read now, and answered later.
      const response = method === "GET" ? await route.fetch() : undefined;
      taken();
      await released;
      await (response ? route.fulfill({ response }) : route.continue());
    },
  );
  return {
    asked,
    answer: async () => {
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === method &&
          new URL(response.url()).pathname === `/api/${api}`,
      );
      release();
      await (await answered).finished();
      // The view has read the answer by the time this is drawn.
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => setTimeout(done, 50)),
          ),
      );
    },
  };
};

for (const {
  what,
  view,
  api,
  path,
  line,
  field,
  back,
  leaveNow,
  typed,
  openIt,
  openOther,
} of [
  {
    what: "an article",
    view: "articles",
    api: "posts",
    path: "posts/staff-reading-list.md",
    line: "description:",
    field: "description",
    back: "back",
    leaveNow: "Leave now",
    /** What the field holds when the line has these words. */
    typed: (words: string, _original: string) => words,
    openIt: (page: Page) =>
      page.getByTestId("studio-articles-item-staff-reading-list").click(),
    openOther: (page: Page) =>
      page.getByTestId("studio-articles-item-another-article").click(),
  },
  {
    what: "an entry",
    view: "content",
    api: "content",
    path: "authors/mara-ellison.md",
    line: "role:",
    field: "field-role",
    back: "back",
    leaveNow: "Leave now",
    typed: (words: string, _original: string) => words,
    openIt: (page: Page) =>
      page.getByTestId("studio-content-item-mara-ellison").click(),
    openOther: (page: Page) =>
      page.getByTestId("studio-content-item-another-entry").click(),
  },
  {
    what: "a source file",
    view: "source",
    api: "file",
    path: "authors/mara-ellison.md",
    line: "role:",
    field: "text",
    back: "close",
    leaveNow: "Close now",
    typed: (words: string, original: string) =>
      original.replace(/^role:.*$/m, `role: ${words}`),
    openIt: (page: Page) => openFile(page, "content/authors/mara-ellison.md"),
    openOther: (page: Page) =>
      openFile(page, "content/authors/another-entry.md"),
  },
] as const) {
  const thing = what.split(" ").at(-1)!;
  const part = (page: Page, name: string) =>
    page.getByTestId(`studio-${view}-${name}`);
  const file = () => inContent(path);
  const now = () => readFileSync(file(), "utf8");
  const saved =
    view === "source" ? "Saved content/authors/mara-ellison.md." : "Saved.";
  const CHANGED = `This ${thing}${view === "source" ? "" : "'s file"} changed. What you typed is still here, and is not saved.`;

  test.describe(() => {
    let original = "";
    let other = "";
    test.beforeEach(() => {
      original = now();
      other = join(
        inContent(path),
        "..",
        view === "articles" ? "another-article.md" : "another-entry.md",
      );
    });
    test.afterEach(() => {
      letAnswersGo();
      writeFileSync(file(), original);
      rmSync(other, { force: true });
    });
    const type = (page: Page, words: string) =>
      part(page, field).fill(typed(words, original));
    const holdsWords = (page: Page, words: string) =>
      expect(part(page, field)).toHaveValue(typed(words, original));
    const saveIt = async (page: Page, words: string) => {
      await type(page, words);
      await part(page, "save").click();
    };
    const fileHas = (words: string) =>
      expect.poll(now).toContain(`${line} ${words}\n`);
    /** Opened; and what is sent for it and for Undo, in order. */
    const opened = async (page: Page): Promise<string[]> => {
      const sent: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "GET") return;
        const name = /\/api\/(undo|posts|content|file|element)$/.exec(
          request.url(),
        );
        if (name) sent.push(name[1]!);
      });
      if (view !== "source") await choose(page, "site", view);
      if (view === "content") await part(page, "collection-authors").click();
      await openIt(page);
      await expect(part(page, field)).toBeVisible();
      await expect(part(page, "save")).toBeDisabled();
      return sent;
    };
    const holdNext = (page: Page, method: "GET" | "POST") =>
      holdNextOf(page, api, method);
    /** Leave it; `asks` is the question, which the second press answers. */
    const leaveIt = async (page: Page, asks: string) => {
      await part(page, back).click();
      await expect(part(page, "note")).toContainText(asks);
      await page.waitForTimeout(SETTLE_MS);
      await part(page, back).click();
      await expect(part(page, field)).toBeHidden();
    };
    const STILL =
      "Your changes are still being saved. Wait for that, or go again to leave now.";

    for (const [when, first] of [
      ["", []],
      [", all waiting for a change before them", ["element"]],
    ] as const)
      test(`Save, Save, Undo of ${what} leaves the first save's words${when}`, async ({
        page,
      }) => {
        if (first.length > 0) {
          holdAnswers();
          await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
        } else {
          // So that Undo is on.
          await typeInto(page, { color: "red" });
          await drawingDone(page);
          holdAnswers();
        }
        const sent = await opened(page);
        for (const words of ["First words", "Second words"]) {
          await saveIt(page, words);
          await expect(part(page, "note")).toHaveText("Saving…");
        }
        await pressUndo.menu(page);
        await expect(status(page)).toHaveText(UNDO_WAITS);
        letAnswersGo();
        await expect.poll(() => sent).toEqual([api, api, "undo"]);
        await expect(status(page)).toHaveText("");
        expect(now()).toContain(`${line} First words\n`);
        await holdsWords(page, "First words");
        await expect(part(page, "note")).toHaveText("");
        await expect(part(page, "save")).toBeDisabled();
      });

    test(`${what} left while it is saved is saved all the same, and when that fails the canvas says so`, async ({
      page,
    }) => {
      holdAnswers();
      await opened(page);
      await saveIt(page, "First words");
      await type(page, "Second words");
      await part(page, back).click();
      await expect(part(page, "note")).toContainText("are not saved.");
      await type(page, "First words");
      await leaveIt(page, STILL);
      letAnswersGo();
      await fileHas("First words");
      await expect(status(page)).toHaveText("");

      // The save waits for another change, and someone else is first.
      await choose(page, "edit", "undo");
      await expect.poll(now).toBe(original);
      await openIt(page);
      const save = await holdNext(page, "POST");
      await saveIt(page, "Mine");
      const theirs = original.replace(/\n$/, " Theirs.\n");
      writeFileSync(file(), theirs);
      await leaveIt(page, STILL);
      await save.answer();
      await expect(status(page)).toHaveText(
        /^You left “[^”]+” while it was being saved, and that failed\. [^.]+(\.md)? changed since you opened it\. Open it again to see what it has\.$/,
      );
      expect(now()).toBe(theirs);
    });

    test(`of the saves of ${what} still in line once it was left, only the last says that it failed`, async ({
      page,
    }) => {
      await opened(page);
      const refuse = (route: Route) =>
        route.fulfill({ status: 409, json: { error: "Refused." } });
      for (const [last, words, said] of [
        ["continue", "Second words", ""],
        [
          "abort",
          "Third words",
          /^You left “[^”]+” while it was being saved\. .* may not be saved\. Open it again to see what it has\.$/,
        ],
      ] as const) {
        const held: Route[] = [];
        await page.route(`**/api/${api}`, (route) =>
          route.request().method() === "POST"
            ? void held.push(route)
            : route.fallback(),
        );
        await saveIt(page, "First words");
        await expect.poll(() => held.length).toBe(1);
        await saveIt(page, words);
        await leaveIt(page, STILL);
        await refuse(held[0]!);
        // The second is sent once the first is answered, and heard of.
        await expect.poll(() => held.length).toBe(2);
        await expect(status(page)).toHaveText("");
        await held[1]![last]();
        await expect(status(page)).toHaveText(said);
        await page.unroute(`**/api/${api}`);
        if (last === "abort") break;
        await fileHas("Second words");
        await openIt(page);
        await holdsWords(page, "Second words");
      }
    });

    test(`the question about leaving ${what} still being saved is asked again once that save is refused`, async ({
      page,
    }) => {
      await opened(page);
      let release = () => {};
      const released = new Promise<void>((done) => (release = done));
      await page.route(
        `**/api/${api}`,
        async (route) => {
          await released;
          await route.fulfill({ status: 409, json: { error: "Refused." } });
        },
        { times: 1 },
      );
      await saveIt(page, "Mine");
      await part(page, back).click();
      await expect(part(page, back)).toHaveText(leaveNow);
      release();
      await expect(part(page, "note")).toHaveText("Refused.");
      await page.waitForTimeout(SETTLE_MS);
      await part(page, back).click();
      await expect(part(page, "note")).toContainText("are not saved.");
      await holdsWords(page, "Mine");
    });

    test(`${what} is saved again after an Undo that took back its own save, and not once someone else changed it`, async ({
      page,
    }) => {
      await typeInto(page, { color: "red" });
      await drawingDone(page);
      await opened(page);
      holdAnswers();
      await saveIt(page, "First words");
      await fileHas("First words");
      const later = await holdNext(page, "POST");
      await pressUndo.menu(page);
      await saveIt(page, "Later words");
      letAnswersGo();
      // Sent once the first save and the Undo are answered: not saved yet.
      await later.asked;
      await expect(part(page, "note")).toHaveText("Saving…");
      await later.answer();
      await expect(part(page, "note")).toHaveText(saved);
      expect(now()).toContain(`${line} Later words\n`);

      // Typed and not saved yet when Undo is answered: kept, and saved too.
      await type(page, "Typed words");
      await pressUndo.menu(page);
      await expect(part(page, "note")).toHaveText(CHANGED);
      expect(now()).toBe(original);
      await part(page, "save").click();
      await expect(part(page, "note")).toHaveText(saved);
      expect(now()).toContain(`${line} Typed words\n`);

      holdAnswers();
      await saveIt(page, "More words");
      await fileHas("More words");
      await pressUndo.menu(page);
      letAnswersGo();
      await holdsWords(page, "Typed words");
      const theirs = original.replace(line, `${line} Their`);
      writeFileSync(file(), theirs);
      await saveIt(page, "Mine");
      await expect(part(page, "note")).toContainText(
        "changed since you opened it",
      );
      await holdsWords(page, "Mine");
      expect(now()).toBe(theirs);
    });

    test(`${what} read again after Undo is not drawn over another opened meanwhile`, async ({
      page,
    }) => {
      const words = typed("Another's words", original);
      writeFileSync(
        other,
        original.replace(
          new RegExp(`^${line}.*$`, "m"),
          `${line} Another's words`,
        ),
      );
      await opened(page);
      await saveIt(page, "First words");
      await expect(part(page, "note")).toHaveText(saved);
      const read = await holdNext(page, "GET");
      await pressUndo.menu(page);
      await read.asked;
      await part(page, back).click();
      await openOther(page);
      await expect(part(page, field)).toHaveValue(words);
      await read.answer();
      await expect(part(page, field)).toHaveValue(words);
      await expect(part(page, "note")).toHaveText("");
      await saveIt(page, "Mine");
      await expect(part(page, "note")).toContainText("Saved");
      expect(readFileSync(other, "utf8")).toContain(`${line} Mine\n`);
      expect(now()).toBe(original);
    });

    test(`${what} read again after Undo is not drawn over a save pressed meanwhile`, async ({
      page,
    }) => {
      await opened(page);
      // Answered while that save is on its way, and once it is saved.
      for (const during of [true, false]) {
        const words = `Later words ${during}`;
        await saveIt(page, "First words");
        await expect(part(page, "note")).toHaveText(saved);
        const read = await holdNext(page, "GET");
        await pressUndo.menu(page);
        await read.asked;
        const save = await holdNext(page, "POST");
        await saveIt(page, words);
        await save.asked;
        if (during) {
          await read.answer();
          await expect(part(page, "note")).toHaveText("Saving…");
          await save.answer();
        } else {
          await save.answer();
          await expect(part(page, "note")).toHaveText(saved);
          await read.answer();
        }
        await expect(part(page, "note")).toHaveText(saved);
        await holdsWords(page, words);
        await expect(part(page, "save")).toBeDisabled();
        expect(now()).toContain(`${line} ${words}\n`);
      }
    });

    test(`${what} read again after Undo and then Redo shows what Redo left, whichever is answered last`, async ({
      page,
    }) => {
      await opened(page);
      await saveIt(page, "First words");
      await expect(part(page, "note")).toHaveText(saved);
      const read = await holdNext(page, "GET");
      await pressUndo.menu(page);
      await read.asked;
      await choose(page, "edit", "redo");
      // Said by the second reading, which is answered first.
      await expect(part(page, "note")).toHaveText("");
      await read.answer();
      await holdsWords(page, "First words");
      await fileHas("First words");
    });

    test(`why ${what} was not saved stays said when Undo before it was answered meanwhile`, async ({
      page,
    }) => {
      await opened(page);
      holdAnswers();
      await saveIt(page, "First words");
      await fileHas("First words");
      await page.route(`**/api/${api}`, (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status: 409, json: { error: "Refused." } })
          : route.fallback(),
      );
      const read = await holdNext(page, "GET");
      const reads: string[] = [];
      page.on("request", (request) => {
        if (/[?&](slug|file)=/.test(request.url())) reads.push(request.url());
      });
      await pressUndo.menu(page);
      await saveIt(page, "Later words");
      letAnswersGo();
      await expect(part(page, "note")).toHaveText("Refused.");
      // A reading that the Undo asked for says nothing over it.
      if (reads.length > 0) {
        await read.asked;
        await read.answer();
      }
      await expect(part(page, "note")).toHaveText("Refused.");
      await holdsWords(page, "Later words");
    });

    for (const width of [360, 768])
      test(`why ${what} is not left at once is in view beside the button that leaves it at ${width}px`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 780 });
        await opened(page);
        await type(page, "Mine");
        await part(page, back).click();
        await expect(part(page, "note")).toContainText("are not saved.");
        await expect(part(page, "note")).toBeInViewport({ ratio: 1 });
        await expect(part(page, back)).toBeInViewport({ ratio: 1 });
        if (view === "source") return;
        // Nor does it cover what the keyboard goes to at the lower edge.
        const button = part(page, "heading");
        await button.evaluate((button) => {
          const panel = button.closest('[data-testid="studio-panel"]')!;
          panel.scrollTop +=
            button.getBoundingClientRect().bottom -
            panel.getBoundingClientRect().bottom;
        });
        await button.focus();
        const at = (await button.boundingBox())!;
        const note = (await part(page, "note").boundingBox())!;
        expect(at.y + at.height).toBeLessThanOrEqual(note.y);
      });
  });
}

test.describe("the source editor", () => {
  const MARA = "content/authors/mara-ellison.md";
  const path = () => inContent("authors/mara-ellison.md");
  const source = (page: Page, name: string) =>
    page.getByTestId(`studio-source-${name}`);
  const anArticle = (page: Page) =>
    page.getByTestId("studio-articles-item-staff-reading-list");
  let original = "";
  test.beforeEach(() => {
    original = readFileSync(path(), "utf8");
  });
  test.afterEach(() => {
    letAnswersGo();
    writeFileSync(path(), original);
  });
  const openMara = async (page: Page) => {
    await openFile(page, MARA);
    await expect(source(page, "text")).toHaveValue(original);
  };

  test("a file that is slow to read does not replace the one chosen after it", async ({
    page,
  }) => {
    const read = await holdNextOf(page, "file", "GET");
    await openFile(page, MARA);
    await read.asked;
    await openFile(page, `src/${CARD}`);
    await expect(source(page, "text")).toHaveValue(CARD_HTML);
    await read.answer();
    await expect(source(page, "file")).toHaveText(`src/${CARD}`);
    await expect(source(page, "text")).toHaveValue(CARD_HTML);
  });

  test("a file that is slow to read does not open the editor again once it was closed", async ({
    page,
  }) => {
    await openFile(page, `src/${CARD}`);
    await expect(source(page, "text")).toHaveValue(CARD_HTML);
    const read = await holdNextOf(page, "file", "GET");
    await openFile(page, MARA);
    await read.asked;
    await source(page, "close").click();
    await read.answer();
    await expect(source(page, "text")).toBeHidden();
  });

  test("a file that is slow to read does not open over the articles", async ({
    page,
  }) => {
    const read = await holdNextOf(page, "file", "GET");
    await openFile(page, MARA);
    await read.asked;
    await choose(page, "site", "articles");
    await expect(anArticle(page)).toBeVisible();
    await read.answer();
    await expect(source(page, "text")).toBeHidden();
    await expect(anArticle(page)).toBeVisible();
  });

  test("text typed and saved while its file is read again is not replaced by the text from before", async ({
    page,
  }) => {
    await openMara(page);
    const read = await holdNextOf(page, "file", "GET");
    await openFile(page, MARA);
    await read.asked;
    const mine = `${original}More.\n`;
    await source(page, "text").fill(mine);
    await source(page, "save").click();
    await expect(source(page, "note")).toHaveText(`Saved ${MARA}.`);
    await read.answer();
    await expect(source(page, "text")).toHaveValue(mine);
    await expect(source(page, "unsaved")).toBeHidden();
  });

  test("Redo of a file that was gone does not bring the editor back over the articles", async ({
    page,
  }) => {
    const iris = inContent("authors/iris-vale.md");
    const content = (name: string) =>
      page.getByTestId(`studio-content-${name}`);
    try {
      await choose(page, "site", "content");
      await content("collection-authors").click();
      await content("new-title").fill("Iris Vale");
      await content("start").click();
      await expect(content("edit")).toBeVisible();
      await openFile(page, "content/authors/iris-vale.md");
      await expect(source(page, "text")).toHaveValue(/Iris Vale/);
      await pressUndo.menu(page);
      await expect(source(page, "note")).toContainText("There is no file");
      await choose(page, "site", "articles");
      await expect(anArticle(page)).toBeVisible();
      const reads: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes("/api/file?")) reads.push(request.url());
      });
      const redone = page.waitForResponse((response) =>
        response.url().endsWith("/api/undo"),
      );
      await choose(page, "edit", "redo");
      await (await redone).finished();
      await drawingDone(page);
      expect(existsSync(iris)).toBe(true);
      expect(reads).toEqual([]);
      await expect(source(page, "text")).toBeHidden();
      await expect(anArticle(page)).toBeVisible();
    } finally {
      rmSync(iris, { force: true });
    }
  });

  test("the note that the file changed goes when Redo makes it as it was", async ({
    page,
  }) => {
    await openMara(page);
    await source(page, "text").fill("First words\n");
    await source(page, "save").click();
    await expect(source(page, "note")).toHaveText(`Saved ${MARA}.`);
    await source(page, "text").fill("Typed words\n");
    await pressUndo.menu(page);
    await expect(source(page, "note")).toHaveText(
      "This file changed. What you typed is still here, and is not saved.",
    );
    await choose(page, "edit", "redo");
    await expect(source(page, "note")).toHaveText("");
    await expect(source(page, "text")).toHaveValue("Typed words\n");
  });

  test("Ctrl or Cmd with S saves words typed back while a save waits", async ({
    page,
  }) => {
    await openMara(page);
    holdAnswers();
    await source(page, "text").fill("First words\n");
    await source(page, "save").click();
    await expect.poll(() => readFileSync(path(), "utf8")).toBe("First words\n");
    await source(page, "text").fill(original);
    await page.keyboard.press("ControlOrMeta+s");
    letAnswersGo();
    await expect(source(page, "note")).toHaveText(`Saved ${MARA}.`);
    await expect.poll(() => readFileSync(path(), "utf8")).toBe(original);
    await expect(source(page, "unsaved")).toBeHidden();
  });

  test("a file chosen again from the list, with text not saved, stays where it was scrolled", async ({
    page,
  }) => {
    await openMara(page);
    await source(page, "text").fill("A line of words.\n".repeat(200));
    const where = () =>
      source(page, "text").evaluate((box) => {
        const { selectionStart, scrollTop } = box as HTMLTextAreaElement;
        return { selectionStart, scrollTop };
      });
    await source(page, "text").evaluate((box) => {
      (box as HTMLTextAreaElement).setSelectionRange(100, 100);
      box.scrollTop = 900;
    });
    const before = await where();
    expect(before.scrollTop).toBeGreaterThan(0);
    // Text not saved is kept without a reading, so this is all there is.
    await openFile(page, MARA);
    expect(await where()).toEqual(before);
  });

  test("closing the tab asks first while text is not saved, and only then", async ({
    page,
  }) => {
    await openMara(page);
    expect(await asksToLeave(page)).toBe(false);
    await source(page, "text").fill("Mine");
    expect(await asksToLeave(page)).toBe(true);
    await source(page, "save").click();
    await expect(source(page, "note")).toHaveText(`Saved ${MARA}.`);
    expect(await asksToLeave(page)).toBe(false);
  });
});

test("a file chosen again in the navigator keeps the text typed in the source editor, and goes to the line asked for", async ({
  page,
}) => {
  const path = inContent("authors/mara-ellison.md");
  const original = readFileSync(path, "utf8");
  const source = (name: string) => page.getByTestId(`studio-source-${name}`);
  const again = "content/authors/mara-ellison.md";
  const text = source("text");
  try {
    await openFile(page, again);
    await expect(text).toHaveValue(original);
    const mine = `${original}More.\n`;
    await text.fill(mine);
    await openFile(page, again);
    await expect(source("unsaved")).toBeVisible();
    await expect(text).toHaveValue(mine);
    await openFile(page, again, 2);
    await expect(text).toHaveValue(mine);
    expect(
      await text.evaluate((box) => {
        const { value, selectionStart, selectionEnd } =
          box as HTMLTextAreaElement;
        return value.slice(selectionStart, selectionEnd);
      }),
    ).toBe(original.split("\n")[1]);

    // Typed while the file chosen is still being read: no less kept.
    await text.fill(original);
    let release = () => {};
    const released = new Promise<void>((done) => (release = done));
    await page.route("**/api/file?*", async (route) => {
      const response = await route.fetch();
      await released;
      await route.fulfill({ response });
    });
    const answers = [again, `src/${ABOUT}`].map((file) =>
      page.waitForResponse((response) =>
        response.url().includes(new URLSearchParams({ file }).toString()),
      ),
    );
    await openFile(page, again);
    await openFile(page, `src/${ABOUT}`);
    await text.fill(mine);
    release();
    for (const answer of answers) await (await answer).finished();
    await expect(source("note")).toHaveText(
      `${again} has changes that are not saved. Save or close it before opening another file.`,
    );
    await expect(text).toHaveValue(mine);
    await source("save").click();
    await expect(source("note")).toHaveText(`Saved ${again}.`);
    expect(readFileSync(path, "utf8")).toBe(mine);
  } finally {
    writeFileSync(path, original);
  }
});

test("a file whose lines end in CRLF is not said to be changed when it is opened in the source editor, and keeps them when it is saved", async ({
  page,
}) => {
  const path = inContent("authors/mara-ellison.md");
  const original = readFileSync(path, "utf8");
  const source = (name: string) => page.getByTestId(`studio-source-${name}`);
  const crlf = original.replace(/\n/g, "\r\n");
  try {
    writeFileSync(path, crlf);
    await openFile(page, "content/authors/mara-ellison.md");
    await expect(source("text")).toHaveValue(original);
    await expect(source("unsaved")).toBeHidden();
    await source("text").fill(`${original}More.\n`);
    await source("save").click();
    await expect(source("note")).toContainText("Saved");
    expect(readFileSync(path, "utf8")).toBe(`${crlf}More.\r\n`);
  } finally {
    writeFileSync(path, original);
  }
});

test("a file that Undo took away is said to be gone in the source editor, Redo shows it again, and typed text stays", async ({
  page,
}) => {
  await choose(page, "site", "content");
  const content = (name: string) => page.getByTestId(`studio-content-${name}`);
  const source = (name: string) => page.getByTestId(`studio-source-${name}`);
  const path = inContent("authors/iris-vale.md");
  try {
    await content("collection-authors").click();
    await content("new-title").fill("Iris Vale");
    await content("start").click();
    await expect(content("edit")).toBeVisible();
    await openFile(page, "content/authors/iris-vale.md");
    await expect(source("text")).toHaveValue(/Iris Vale/);
    await pressUndo.menu(page);
    const gone = "There is no file content/authors/iris-vale.md.";
    await expect(source("note")).toHaveText(gone);
    await expect(source("text")).toHaveValue("");
    await choose(page, "edit", "redo");
    await expect(source("text")).toHaveValue(/Iris Vale/);
    await expect(source("note")).toHaveText("");
    await source("text").fill("Mine");
    await pressUndo.menu(page);
    await expect(source("note")).toHaveText(
      `${gone} Copy anything you want to keep, then close it.`,
    );
    await expect(source("text")).toHaveValue("Mine");
  } finally {
    rmSync(path, { force: true });
  }
});

test("Delete of an article, pressed while Undo of its own save is not answered, deletes it", async ({
  page,
}) => {
  const path = inContent("posts/staff-reading-list.md");
  const original = readFileSync(path, "utf8");
  const part = (name: string) => page.getByTestId(`studio-articles-${name}`);
  try {
    await choose(page, "site", "articles");
    await part("item-staff-reading-list").click();
    await part("description").fill("First words");
    await part("save").click();
    await expect(part("note")).toHaveText("Saved.");
    holdAnswers();
    await pressUndo.menu(page);
    await part("delete").click();
    letAnswersGo();
    await expect(part("list-note")).toContainText("Deleted");
    expect(existsSync(path)).toBe(false);
    await pressUndo.menu(page);
    await expect.poll(() => existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(original);
  } finally {
    letAnswersGo();
    writeFileSync(path, original);
  }
});

test("an entry saved after an Undo of its last save has all that the panel shows, not only what changed since", async ({
  page,
}) => {
  const file = inContent("authors/mara-ellison.md");
  const original = readFileSync(file, "utf8");
  const part = (name: string) => page.getByTestId(`studio-content-${name}`);
  try {
    await typeInto(page, { color: "red" });
    await drawingDone(page);
    await choose(page, "site", "content");
    await part("collection-authors").click();
    await part("item-mara-ellison").click();
    holdAnswers();
    await part("field-role").fill("Essayist");
    await part("save").click();
    await pressUndo.menu(page);
    await part("body").fill("More.");
    await part("save").click();
    letAnswersGo();
    await expect(part("note")).toHaveText("Saved.");
    await expect(part("field-role")).toHaveValue("Essayist");
    expect(readFileSync(file, "utf8")).toBe(
      original
        .replace("role: Novelist", "role: Essayist")
        .replace(/Mara Ellison writes[^]*/, "More."),
    );
  } finally {
    letAnswersGo();
    writeFileSync(file, original);
  }
});

test("an Undo from the menu that is refused keeps the words typed on the page that were not saved, each said once", async ({
  page,
}) => {
  await refuseOnPage(page);
  await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
  await drawingDone(page);
  await typeOnPage(page, "Refused");
  const lost = "Not saved. What you typed: Refused";
  await expect(status(page)).toHaveText(lost);
  await page.route("**/api/undo", (route) =>
    route.fulfill({ status: 409, json: { error: "Nothing was undone." } }),
  );
  for (let twice = 0; twice < 2; twice++) {
    const answer = page.waitForResponse("**/api/undo");
    await pressUndo.menu(page);
    await answer;
    await expect(status(page)).toHaveText(`Nothing was undone. ${lost}`);
  }
  // One that is done takes back its own words only.
  await page.unroute("**/api/undo");
  await pressUndo.menu(page);
  await expect.poll(featured).toBe("margin: 0;");
  await expect(status(page)).toHaveText(lost);
});

/* ---- An assistant's edits among the person's changes and Undo ----
 * Made as its tools make them (src/tools.ts), in another process than the
 * studio's: this one. */

const project = () => openProject(join(base, "fixture"));
const SAID_CHANGED =
  "Home has been changed since (by a newer change, your assistant or an editor), so it was left as it is.";

test("Undo of a change an assistant wrote over is refused, and stays said when why the selection is lost comes later; the next Undo takes both notes away", async ({
  page,
}) => {
  await typeInto(page, { color: "red" });
  await expect.poll(featured).toBe("margin: 0; color: red;");
  await drawingDone(page);
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route("**/api/selection", async (route) => {
    await released;
    await route.continue();
  });
  holdAnswers();
  await typeInto(page, { title: "Meant" });
  await expect.poll(() => read(INDEX)).toContain("Meant");
  await editPage(project(), "index.html", {
    find: "Grace Lin",
    replace: "Grace Q. Lin",
  });
  const both = read(INDEX);
  expect(both).toContain('title="Meant"');
  await pressUndo.menu(page);
  await expect(status(page)).toHaveText(UNDO_WAITS);
  letAnswersGo();
  const refused = `Nothing was undone: ${SAID_CHANGED}`;
  await expect(status(page)).toHaveText(refused);
  const lost = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/selection") && response.status() === 400,
  );
  release();
  await (await lost).finished();
  await drawingDone(page);
  await expect(status(page)).toHaveText(refused);
  // The panel says what became of the change itself.
  await expect(part(page, "note")).toContainText("Your change was saved.");
  expect(read(INDEX)).toBe(both);
  await pressUndo.menu(page);
  await expect.poll(featured).toBe("margin: 0;");
  await expect(status(page)).toHaveText("");
  expect(read(INDEX)).toBe(both);
});

test("words typed on the page, refused because an assistant wrote the page while they waited, are said once Undo no longer waits", async ({
  page,
}) => {
  // So that Undo is on at the end; its load is over before the next one's.
  await loadedAgainAfter(page, () => typeInto(page, { padding: "9px" }));
  await drawingDone(page);
  const sent = changesAsked(page);
  holdAnswers();
  await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
  await typeOnPage(page, "Mine");
  await pressUndo.menu(page);
  await editPage(project(), "index.html", {
    find: "<h1>Corner Bookshop</h1>",
    replace: "<h1>Theirs</h1>",
  });
  const theirs = read(INDEX);
  await expect(status(page)).toHaveText(UNDO_WAITS);
  letAnswersGo();
  const lost =
    "src/pages/index.html changed since this was drawn. Select the element again. What you typed: Mine";
  await expect(status(page)).toHaveText(lost);
  expect(sent).toEqual(["red", "Mine", "undo"]);
  expect(featured()).toBe("margin: 0; padding: 9px;");
  expect(read(INDEX)).toBe(theirs);
  // A key that does nothing says nothing beside them: they say why.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(status(page)).toHaveText(lost);
  expect(sent).toEqual(["red", "Mine", "undo"]);
  await expect(heading(page)).toHaveText("Theirs");
  await typeOnPage(page, "Mine again");
  await expect.poll(() => read(INDEX)).toContain("<h1>Mine again</h1>");
  await expect(status(page)).toHaveText("");
});

test("two texts typed on the page and both refused are both said, with the reason once", async ({
  page,
}) => {
  writeFileSync(
    file(INDEX),
    INDEX_HTML.replace("</h1>", "</h1>\n      <p>Open late.</p>"),
  );
  await expect(
    frame(page).frameLocator("iframe").getByText("Open late."),
  ).toBeVisible();
  // The element is chosen again, since its place in the file is another now.
  await page.reload();
  await expect(ada(page)).toHaveCSS("margin-top", "0px");
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  await ada(page).getByText("Ada Okafor").click();
  await expect(part(page, "style-where")).toContainText("Variant featured");
  await drawingDone(page);
  const said = await status(page).evaluateHandle((note) => {
    const all: string[] = [];
    new MutationObserver(() => all.push(note.textContent)).observe(note, {
      childList: true,
    });
    return all;
  });
  holdAnswers();
  await loadedAgainAfter(page, () => typeInto(page, { color: "red" }));
  await typeOnPage(page, "First words");
  await typeOnPage(page, "Second words", 1, "p");
  await editPage(project(), "index.html", {
    find: "Grace Lin",
    replace: "Grace Q. Lin",
  });
  letAnswersGo();
  const both =
    "src/pages/index.html changed since this was drawn. Select the element again. What you typed: First words\nWhat you typed: Second words";
  await expect.poll(() => status(page).textContent()).toBe(both);
  for (const each of await said.jsonValue())
    expect(each.split("changed since").length).toBeLessThan(3);
  // The next change takes them away. The page is loaded again for each of
  // them, and for the assistant's edit: it takes no click meanwhile.
  await expect(async () => {
    await ada(page).click();
    await expect(part(page, "style-where")).toContainText("Variant featured", {
      timeout: 1000,
    });
  }).toPass();
  await loadedAgainAfter(page, () => typeInto(page, { padding: "9px" }));
  await expect(status(page)).toHaveText("");
  await drawingDone(page);
  // And they are not said again with the next ones.
  await refuseOnPage(page);
  await typeOnPage(page, "Refused");
  await expect(status(page)).toHaveText("Not saved. What you typed: Refused");
});

test("a second style set while an assistant writes the same component is saved beside its edit, and Undo takes back only that style", async ({
  page,
}) => {
  holdAnswers();
  await typeInto(page, { color: "red" });
  await expect.poll(featured).toBe("margin: 0; color: red;");
  await typeInto(page, { color: "blue" });
  await editComponent(project(), "book-card", {
    find: "opacity: 0.9",
    replace: "opacity: 0.5",
  });
  letAnswersGo();
  await expect.poll(featured).toBe("margin: 0; color: blue;");
  expect(read(CARD)).toContain("opacity: 0.5");
  await drawingDone(page);
  await expect(part(page, "color")).toHaveValue("blue");
  await pressUndo.menu(page);
  await expect.poll(featured).toBe("margin: 0; color: red;");
  expect(read(CARD)).toContain("opacity: 0.5");
  // The first one's file is the assistant's too now: left as it is.
  await expect(status(page)).toHaveText("");
  await pressUndo.menu(page);
  await expect(status(page)).toContainText("Nothing was undone: ");
  expect(featured()).toBe("margin: 0; color: red;");
  expect(read(CARD)).toContain("opacity: 0.5");
});

test("a second Save of an article an assistant saved after the first is refused with its words kept, and so is Undo", async ({
  page,
}) => {
  const path = inContent("posts/staff-reading-list.md");
  const original = readFileSync(path, "utf8");
  const part = (name: string) => page.getByTestId(`studio-articles-${name}`);
  const save = async (text: string) => {
    await part("description").fill(text);
    await part("save").click();
  };
  try {
    await choose(page, "site", "articles");
    await part("item-staff-reading-list").click();
    holdAnswers();
    await save("First words");
    await expect
      .poll(() => readFileSync(path, "utf8"))
      .toContain("First words");
    await save("Second words");
    const { slug, version, ...post } = await readPost(
      project(),
      "staff-reading-list",
    );
    await savePost(project(), slug, { ...post, title: "Theirs" }, version);
    const theirs = readFileSync(path, "utf8");
    letAnswersGo();
    await expect(part("note")).toContainText("changed since you opened it");
    await expect(part("description")).toHaveValue("Second words");
    expect(readFileSync(path, "utf8")).toBe(theirs);
    await pressUndo.menu(page);
    await expect(status(page)).toContainText("Nothing was undone: ");
    await expect(part("description")).toHaveValue("Second words");
    expect(readFileSync(path, "utf8")).toBe(theirs);
    expect(theirs).toContain("First words");
  } finally {
    letAnswersGo();
    writeFileSync(path, original);
  }
});

test("a source file's save answered once another file is open is not that file's", async ({
  page,
}) => {
  const open = (name: string) => openFile(page, `src/${name}`);
  await open(INDEX);
  const text = page.getByTestId("studio-source-text");
  await expect(text).toHaveValue(INDEX_HTML);
  await text.fill(INDEX_HTML.replace("Corner Bookshop</h1>", "Ours</h1>"));
  holdAnswers();
  await page.getByTestId("studio-source-save").click();
  await expect.poll(() => read(INDEX)).toContain("Ours</h1>");
  await page.getByTestId("studio-source-close").click();
  await page.waitForTimeout(SETTLE_MS);
  await page.getByTestId("studio-source-close").click();
  await open(CARD);
  await expect(text).toHaveValue(CARD_HTML);
  await text.fill(CARD_HTML.replace("opacity: 0.9", "opacity: 0.8"));
  await takeAnswer(page);
  await expect(page.getByTestId("studio-source-note")).toHaveText("");
  await expect(page.getByTestId("studio-source-unsaved")).toBeVisible();
  await page.getByTestId("studio-source-save").click();
  await expect(page.getByTestId("studio-source-note")).toHaveText(
    `Saved src/${CARD}.`,
  );
  expect(read(CARD)).toContain("opacity: 0.8");
});

test("in a panel longer than its window, what was refused is in view, and does not cover the field in use", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 420 });
  const title = part(page, "title");
  // Words enough to fill the window, which scroll in the note.
  await title.fill(`Practical Type Systems${" and me".repeat(200)}`);
  writeFileSync(file(INDEX), read(INDEX).replace("Grace Lin", "Grace Q. Lin"));
  await page.keyboard.press("Tab");
  const note = part(page, "note");
  await expect(note).toContainText("What you typed: Practical Type Systems");
  await expect(note).toBeInViewport({ ratio: 1 });
  // Another element is drawn, in a longer panel: still in view.
  await expect(card(page, "Grace Q. Lin")).toHaveCount(1);
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  await card(page, "Grace Q. Lin").click();
  await expect(title).toHaveValue("Refactoring the Monolith");
  await expect(note).toBeInViewport({ ratio: 1 });
  const above = async () => {
    const said = (await note.boundingBox())!;
    for (const name of ["author", "add-style", "extract-name"]) {
      const field = part(page, name);
      if (!(await field.isVisible())) continue;
      // Where the note would cover it: at the panel's lower edge.
      await field.evaluate((field) => {
        const panel = field.closest('[data-testid="studio-panel"]')!;
        panel.scrollTop +=
          field.getBoundingClientRect().bottom -
          panel.getBoundingClientRect().bottom;
      });
      await field.focus();
      const at = (await field.boundingBox())!;
      const top = (await note.boundingBox())!.y;
      expect(at.y + at.height, name).toBeLessThanOrEqual(top);
    }
    return said.height;
  };
  expect(await above()).toBeLessThanOrEqual(128);
});

/* ---- A refusal that comes after the element was selected again ---- */

test("an element selected again while its change is on its way to be refused is read again, and changed", async ({
  page,
}) => {
  const title = part(page, "title");
  await title.fill("Practical Type Systems and me");
  writeFileSync(file(INDEX), read(INDEX).replace("Grace Lin", "Grace Q. Lin"));
  await expect(card(page, "Grace Q. Lin")).toHaveCount(1);
  await drawingDone(page);
  await expect(frame(page)).not.toHaveAttribute("data-waiting");
  const send = await holdRequest(page);
  // The press leaves the field, which sends it, and selects the element.
  await ada(page).click();
  await drawingDone(page);
  send();
  await expect(part(page, "note")).toHaveText(
    /What you typed: Practical Type Systems and me$/,
  );
  await expect(title).toHaveValue("Practical Type Systems");
  await expect(title).not.toHaveAttribute("aria-invalid");
  await drawingDone(page);
  await typeInto(page, { title: "Again" });
  await expect(ada(page)).toContainText("Again");
  expect(read(INDEX)).toContain("Grace Q. Lin");
  await expect(part(page, "note")).toHaveText("");
});

test("a refused style that does not stay in its field is in the note, and each thing said is a line of its own", async ({
  page,
}) => {
  await typeInto(page, { color: "red; blue" });
  await expect(part(page, "color")).toHaveAttribute("aria-invalid", "true");
  await part(page, "title").fill("Practical Type Systems and me");
  const fail = await holdRequest(page, false);
  await page.keyboard.press("Tab");
  fail();
  const lines = part(page, "note").locator("p");
  await expect(lines).toHaveText([
    /What you typed: Practical Type Systems and me$/,
    '"red; blue" is not one CSS value.',
  ]);
  const [first, second] = await lines.all();
  expect((await second!.boundingBox())!.y).toBeGreaterThan(
    (await first!.boundingBox())!.y + (await first!.boundingBox())!.height,
  );
  // Sent by the press that selects another element: its field is gone.
  await ada(page).click();
  await add(page, "padding");
  await page.keyboard.type("1px; 2px");
  await card(page, "Grace Lin").click();
  await expect(lines.last()).toHaveText(/What you typed: 1px; 2px$/);
});
