import { expect, test, type Frame, type Page } from "@playwright/test";
import { PORT } from "../playwright.config.ts";
import { bookshop, ready, status, view } from "./bookshop.ts";

// Sentences drawn at random (links, bold, components, icons, spaces) and
// highlights drawn at random in them: what goes is exactly what was
// painted as highlighted, icons too, or nothing changes and a line says why. The
// sentence may have been chosen first. A run that fails names
// its seed: TYPING_SEED=<seed> draws the same page and the same highlights.

const SEED = Number(process.env.TYPING_SEED ?? Date.now() % 1_000_000);
const NOT_TYPED =
  "These words can't be typed here. Ask your assistant to change them.";

/** Numbers from 0 up to 1, the same ones for a seed (mulberry32). */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}
const random = randomFrom(SEED);
const upTo = (count: number) => Math.floor(random() * count);
const oneOf = <T>(all: readonly T[]) => all[upTo(all.length)]!;

/* ---- The page ---- */

const seen = new Set<string>();
/** A word that is nowhere else on the page. */
function word(): string {
  const syllable = () => oneOf([..."bcdfglmnprstvz"]) + oneOf([..."aeiou"]);
  const made = Array.from({ length: 2 + upTo(2) }, syllable).join("");
  if (seen.has(made)) return word();
  seen.add(made);
  return made;
}
const words = (most: number) =>
  Array.from({ length: 1 + upTo(most) }, word).join(" ");

const components: Record<string, string> = {};
/** A new component, used once: an element, plain text, or text beside one. */
function component() {
  const letter = String.fromCharCode(97 + Object.keys(components).length);
  const name = `piece-${letter}`;
  components[`src/components/${name}/${name}.html`] =
    oneOf([
      () => `<strong>${words(2)}</strong>`,
      () => word(),
      () => `${word()} <b>${word()}</b>`,
    ])() + "\n";
  return `<${name}></${name}>`;
}
const ICON = '<svg width="9" height="9"></svg>';
const COMPONENTS = 24;
function part(isInLink = false): string {
  const kinds = [
    () => words(3),
    () => words(3),
    () => `<em>${words(2)}</em>`,
    () => (Object.keys(components).length < COMPONENTS ? component() : ICON),
  ];
  if (!isInLink)
    kinds.push(
      () => `<a href="/x">${part(true)}</a>`,
      () => `<a href="/x">${part(true)} ${part(true)}</a>`,
      () => `<b>${words(2)}</b>`,
      () => "&amp;",
      () => ICON,
    );
  return oneOf(kinds)();
}
function sentence() {
  let text = word();
  for (let left = 2 + upTo(4); left > 0; left--)
    text += oneOf([" ", " ", " ", ", ", "\n        ", ""]) + part();
  return `<p>${text}${oneOf(["", "."])}</p>`;
}
const PAGE = "src/pages/random.html";
const SENTENCES = Array.from({ length: 12 }, sentence);
const { files, original, drawnNow, show } = bookshop(PORT + 94, {
  [PAGE]: `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Random</title></head>
  <body>
    <main>
      ${SENTENCES.join("\n      ")}
    </main>
  </body>
</html>
`,
  ...components,
});

test.beforeEach(({ page }) => {
  console.log(`TYPING_SEED=${SEED}`);
  return show(page, "random.html");
});

/** What stands in the frame, for reading and highlighting by script. */
const frameOf = async (page: Page) =>
  (await (await page
    .getByTestId("studio-frame")
    .locator("iframe")
    .elementHandle())!.contentFrame()) as Frame;

/** Stands for an icon among the letters. */
const DRAWING = "\u25c6";
/** The text typed in, and what of it is painted as highlighted, icons too; null
 * when none is typed in. */
const typedIn = (frame: Frame) =>
  frame.evaluate(async (drawing) => {
    // Icons are painted when the browser says that the highlight changed: a
    // task of its own, which can come after the next frame.
    for (let frames = 0; frames < 2; frames++) {
      await new Promise(requestAnimationFrame);
      await new Promise((resolve) => setTimeout(resolve));
    }
    const element = document.querySelector(
      '[contenteditable="plaintext-only"]',
    );
    if (!element) return null;
    const range = getSelection()!.getRangeAt(0);
    const letters: { letter: string; isOn: boolean }[] = [];
    const walk = document.createTreeWalker(
      element,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    );
    for (let node = walk.nextNode(); node; node = walk.nextNode())
      if (node instanceof SVGSVGElement)
        letters.push({
          letter: drawing,
          isOn: getComputedStyle(node).outlineStyle === "solid",
        });
      else if (node instanceof Text)
        for (let at = 0; at < node.length; at++)
          letters.push({
            letter: node.data[at]!,
            isOn:
              range.comparePoint(node, at) === 0 &&
              range.comparePoint(node, at + 1) === 0,
          });
    const textOf = (some: typeof letters) =>
      some.map(({ letter }) => letter).join("");
    const from = letters.findIndex(({ isOn }) => isOn);
    return {
      text: textOf(letters),
      shown: textOf(letters.filter(({ isOn }) => isOn)),
      before: textOf(letters.slice(0, Math.max(0, from))),
      after: textOf(letters.slice(from).filter(({ isOn }) => !isOn)),
    };
  }, DRAWING);
const lettersOf = (text: string) => text.replace(/\s/g, "");

test("any highlight in any sentence: only that goes, a letter comes in its place, and Undo brings it back", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const frame = await frameOf(page);
  let changed = 0;
  for (const [index, source] of SENTENCES.entries()) {
    // Its first word, which is its own.
    const text = view(page).locator("main > p").nth(index);
    if (random() < 0.5) {
      await text.click({ position: { x: 4, y: 8 } });
      await page.waitForTimeout(600);
    }
    await text.dblclick({ position: { x: 4, y: 8 } });
    const opens = view(page).locator('[contenteditable="plaintext-only"]');
    await expect
      .poll(
        async () =>
          (await opens.count()) > 0 ||
          (await status(page).textContent()) === NOT_TYPED,
        source,
      )
      .toBe(true);
    if ((await opens.count()) === 0) continue;
    // The press is finished first: what its release does comes in a timer of
    // no delay, and those run in the order they were set.
    await frame.evaluate(() => new Promise((done) => setTimeout(done)));
    for (let turn = 0; turn < 20; turn++) {
      // From one letter to another, forwards or back.
      const asked = await frame.evaluate(
        (ends) => {
          const element = document.querySelector(
            '[contenteditable="plaintext-only"]',
          )!;
          const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          const places: [Node, number][] = [];
          for (let node = walk.nextNode(); node; node = walk.nextNode())
            for (let at = 0; at <= node.textContent!.length; at++)
              places.push([node, at]);
          const [from, to] = ends.map(
            (end) => places[Math.floor(end * places.length)]!,
          );
          getSelection()!.setBaseAndExtent(...from!, ...to!);
          // (The highlight leaves out the end of a piece that it ends in.)
          return getSelection()!.getRangeAt(0).toString();
        },
        [random(), random()],
      );
      const key = oneOf(["Delete", "Backspace", "q"]);
      await page.keyboard.press("Shift");
      const was = (await typedIn(frame))!;
      const said = JSON.stringify({ seed: SEED, source, asked, was, key });
      expect(lettersOf(asked), said).toContain(
        lettersOf(was.shown).replaceAll(DRAWING, ""),
      );
      // With nothing left to highlight, the key takes a letter: not asked here.
      if (was.shown === "") continue;
      await page.keyboard.press(key);
      const now = (await typedIn(frame))!;
      // (A component's own space at its edge goes with it, or not at all.)
      expect(lettersOf(now.text), said).toBe(
        lettersOf(was.before + (key === "q" ? "q" : "") + was.after),
      );
      await page.keyboard.press("ControlOrMeta+z");
      expect((await typedIn(frame))!.text, said).toBe(was.text);
      changed++;
    }
    await page.keyboard.press("Escape");
  }
  expect(changed).toBeGreaterThan(60);
  // All of it was taken back, so nothing is saved.
  await page.waitForTimeout(500);
  expect(files()).toEqual(original());
});

/** What the site's files draw on the page, with the files' own spaces. */
function drawn() {
  const all = files();
  return all[PAGE]!.replace(/[^]*<main>|<\/main>[^]*/g, "")
    .replace(/<(piece-\w)><\/\1>/g, (_, name) =>
      all[`src/components/${name}/${name}.html`]!.trimEnd(),
    )
    .replaceAll(ICON, DRAWING)
    .replace(/<[^>]*>/g, "")
    .replaceAll("&amp;", "&");
}

/** Whether `now` is `before` without these letters, somewhere, with `typed` in
 * their place: every space that is not beside them is as it was. */
function isWithout(
  now: string,
  before: string,
  letters: string,
  typed: string,
): boolean {
  const places = [...before.matchAll(/\S/g)].map(({ index }) => index);
  const all = lettersOf(before);
  for (let at = all.indexOf(letters); at >= 0;) {
    const start = before.slice(0, places[at]).trimEnd();
    const end = before.slice(places[at + letters.length - 1]! + 1).trimStart();
    if (
      now.length >= start.length + end.length &&
      now.startsWith(start) &&
      now.endsWith(end) &&
      now.slice(start.length, now.length - end.length).trim() === typed
    )
      return true;
    at = all.indexOf(letters, at + 1);
  }
  return false;
}

/** After a gesture: a key, then Enter. What was painted as highlighted goes from
 * the files and nothing else, or nothing was opened, and a line says why.
 * `isOutside`: a drag that highlighted nothing, let go outside the text it began
 * in, did nothing, and no line says so. */
async function onlyThatGoes(
  page: Page,
  frame: Frame,
  before: string,
  gesture: string,
  isOutside = false,
) {
  const key = oneOf(["Delete", "q"]);
  await expect
    .poll(
      async () =>
        isOutside ||
        (await typedIn(frame)) !== null ||
        (await status(page).textContent()) === NOT_TYPED,
      gesture,
    )
    .toBe(true);
  // A moment later the highlight is what the next key takes.
  await page.waitForTimeout(50);
  const was = await typedIn(frame);
  await page.keyboard.press(key);
  await page.keyboard.press("Enter");
  const letters = lettersOf(was?.shown ?? "");
  const said = JSON.stringify({ gesture, letters, key, before });
  const isRight = () =>
    was
      ? isWithout(drawn(), before, letters, key === "q" ? "q" : "")
      : drawn() === before;
  if (was) expect(letters, said).not.toBe("");
  await expect.poll(isRight, said).toBe(true);
  await page.waitForTimeout(100);
  expect(isRight(), `${said}\nnow: ${drawn()}`).toBe(true);
  await drawnNow(page);
  await ready(page);
  // A chosen block is moved by a drag that leaves it: none is chosen. (A page
  // that is being drawn again does not hear the key.)
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("studio-inspector")).toBeHidden({
      timeout: 500,
    });
  }).toPass();
}

/** Where a place in the page is on the screen. */
async function onScreen(page: Page, frame: Frame) {
  const outer = (await page
    .getByTestId("studio-frame")
    .locator("iframe")
    .boundingBox())!;
  const scale = outer.width / (await frame.evaluate(() => innerWidth));
  return ([x, y]: number[]) =>
    [outer.x + x! * scale, outer.y + y! * scale] as const;
}

/** The middle of a letter of a sentence, by its share of them all, or null. */
const letterAt = (frame: Frame, sentence: number, share: number) =>
  frame.evaluate(
    ([sentence, share]) => {
      const element = document.querySelectorAll("main > p")[sentence!];
      if (!element) return null;
      const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const boxes: DOMRect[] = [];
      for (let node = walk.nextNode(); node; node = walk.nextNode())
        for (let at = 0; at < node.textContent!.length; at++) {
          if (/\s/.test(node.textContent![at]!)) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + 1);
          const box = range.getBoundingClientRect();
          if (box.width > 0) boxes.push(box);
        }
      const box = boxes[Math.floor(share! * boxes.length)];
      return box ? [box.x + box.width / 2, box.y + box.height / 2] : null;
    },
    [sentence, share],
  );

test("any drag over the page: only what it highlights goes from the files, or nothing does and a line says why", async ({
  page,
}) => {
  test.setTimeout(180_000);
  for (let turn = 0; turn < 24; turn++) {
    const frame = await frameOf(page);
    // From a letter of a sentence to another one of it, or into the next one.
    const at = upTo(SENTENCES.length);
    const from = await letterAt(frame, at, random());
    const to = await letterAt(frame, random() < 0.2 ? at + 1 : at, random());
    if (!from || !to) continue;
    if (Math.hypot(from[0]! - to[0]!, from[1]! - to[1]!) < 24) continue;
    const place = await onScreen(page, frame);
    const before = drawn();
    await page.mouse.move(...place(from));
    await page.mouse.down();
    await page.mouse.move(...place(to), { steps: 6 });
    // From the near half of a component's first letter and away from it, in a
    // sentence that is not typed in as a whole, there is nothing to highlight.
    const isOutside = await frame.evaluate(([x, y]) => {
      const text = document.querySelector("[data-bascik-studio-open]");
      return (
        text !== null &&
        !text.contains(document.elementFromPoint(x!, y!)) &&
        getSelection()!.toString().trim() === ""
      );
    }, to);
    await page.mouse.up();
    await onlyThatGoes(
      page,
      frame,
      before,
      `TYPING_SEED=${SEED}, drag ${turn} in ${at}, ${from} to ${to}`,
      isOutside,
    );
  }
});

test("any word double clicked, its sentence chosen first or not: only what is painted goes from the files, or nothing does and a line says why", async ({
  page,
}) => {
  test.setTimeout(180_000);
  for (let turn = 0; turn < 24; turn++) {
    const frame = await frameOf(page);
    const at = upTo(SENTENCES.length);
    const letter = await letterAt(frame, at, random());
    const first = await letterAt(frame, at, 0);
    if (!letter || !first) continue;
    const place = await onScreen(page, frame);
    const before = drawn();
    const isChosen = random() < 0.7;
    if (isChosen) {
      await page.mouse.click(...place(first));
      await expect(page.getByTestId("studio-inspector")).toBeVisible();
      await page.waitForTimeout(600);
    }
    const pace = oneOf([30, 90, 220]);
    const clicks = random() < 0.8 ? 2 : 3;
    await page.mouse.move(...place(letter));
    for (let clickCount = 1; clickCount <= clicks; clickCount++) {
      await page.mouse.down({ clickCount });
      await page.mouse.up({ clickCount });
      if (clickCount < clicks) await page.waitForTimeout(pace);
    }
    await onlyThatGoes(
      page,
      frame,
      before,
      `TYPING_SEED=${SEED}, ${clicks} clicks ${pace} ms apart, turn ${turn} in ${at}, at ${letter}, ${isChosen ? "chosen" : "not chosen"}`,
    );
  }
});
