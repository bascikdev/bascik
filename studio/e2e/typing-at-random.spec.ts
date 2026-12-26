import { expect, test, type Frame, type Page } from "@playwright/test";
import { PORT } from "../playwright.config.ts";
import { bookshop, ready, status, view } from "./bookshop.ts";

// Sentences drawn at random (links, bold, components, icons, spaces) and
// highlights drawn at random in them: what goes is exactly what was
// highlighted, or nothing changes and a line says why. A run that fails names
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
const { files, original, drawnNow, show } = bookshop(PORT + 100, {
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

/** The text typed in, and what of it is highlighted; null when none is. */
const typedIn = (frame: Frame) =>
  frame.evaluate(() => {
    const element = document.querySelector(
      '[contenteditable="plaintext-only"]',
    );
    if (!element) return null;
    const range = getSelection()!.getRangeAt(0);
    const before = document.createRange();
    before.selectNodeContents(element);
    before.setEnd(range.startContainer, range.startOffset);
    return {
      text: element.textContent!,
      from: before.toString().length,
      shown: range.toString(),
    };
  });

test("any highlight in any sentence: only that goes, a letter comes in its place, and Undo brings it back", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const frame = await frameOf(page);
  let changed = 0;
  for (const [index, source] of SENTENCES.entries()) {
    // Its first word, which is its own.
    const text = view(page).locator("main > p").nth(index);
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
      expect(asked.replace(/\s/g, ""), said).toContain(
        was.shown.replace(/\s/g, ""),
      );
      // With nothing left to highlight, the key takes a letter: not asked here.
      if (was.shown === "") continue;
      await page.keyboard.press(key);
      const now = (await typedIn(frame))!;
      // (A component's own space at its edge goes with it, or not at all.)
      expect(now.text.replace(/\s/g, ""), said).toBe(
        (
          was.text.slice(0, was.from) +
          (key === "q" ? "q" : "") +
          was.text.slice(was.from + was.shown.length)
        ).replace(/\s/g, ""),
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

/** The words the site's files draw on the page, without spaces. */
function drawn() {
  const all = files();
  return all[PAGE]!.replace(/[^]*<main>|<\/main>[^]*/g, "")
    .replace(
      /<(piece-\w)><\/\1>/g,
      (_, name) => all[`src/components/${name}/${name}.html`]!,
    )
    .replace(/<[^>]*>|\s/g, "")
    .replaceAll("&amp;", "&");
}

test("any drag over the page: only what it highlights goes from the files, or nothing does and a line says why", async ({
  page,
}) => {
  test.setTimeout(120_000);
  for (let turn = 0; turn < 24; turn++) {
    const drags = `TYPING_SEED=${SEED}, drag ${turn}`;
    const frame = await frameOf(page);
    // From a letter of a sentence to another one of it, or into the next one.
    const ends = await frame.evaluate(
      (where) => {
        const texts = [...document.querySelectorAll("main > p")];
        const at = Math.floor(where[0]! * texts.length);
        const placeIn = (element: Element, share: number) => {
          const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          const boxes: DOMRect[] = [];
          for (let node = walk.nextNode(); node; node = walk.nextNode())
            for (let at = 0; at < node.textContent!.length; at++) {
              const range = document.createRange();
              range.setStart(node, at);
              range.setEnd(node, at + 1);
              const box = range.getBoundingClientRect();
              if (box.width > 0) boxes.push(box);
            }
          const box = boxes[Math.floor(share * boxes.length)];
          return box && [box.x + box.width / 2, box.y + box.height / 2];
        };
        const next = where[3]! < 0.2 ? at + 1 : at;
        const from = placeIn(texts[at]!, where[1]!);
        const to = placeIn(texts[next] ?? texts[at]!, where[2]!);
        return from && to && { from, to, width: innerWidth };
      },
      [random(), random(), random(), random()],
    );
    const key = oneOf(["Delete", "q"]);
    if (!ends) continue;
    const { from, to, width } = ends;
    if (Math.hypot(from[0]! - to[0]!, from[1]! - to[1]!) < 24) continue;
    const outer = (await page
      .getByTestId("studio-frame")
      .locator("iframe")
      .boundingBox())!;
    const scale = outer.width / width;
    const onScreen = ([x, y]: number[]) =>
      [outer.x + x! * scale, outer.y + y! * scale] as const;
    const before = drawn();
    await page.mouse.move(...onScreen(from));
    await page.mouse.down();
    await page.mouse.move(...onScreen(to), { steps: 6 });
    await page.mouse.up();
    let was: Awaited<ReturnType<typeof typedIn>> = null;
    await expect
      .poll(
        async () => {
          was = await typedIn(frame);
          return (
            was !== null || (await status(page).textContent()) === NOT_TYPED
          );
        },
        `${drags}: ${JSON.stringify(ends)}`,
      )
      .toBe(true);
    // A moment later the highlight is what the next key takes.
    await page.waitForTimeout(50);
    was = await typedIn(frame);
    await page.keyboard.press(key);
    await page.keyboard.press("Enter");
    const { shown = "" } = (was as { shown: string } | null) ?? {};
    const letters = shown.replace(/\s/g, "");
    const said = JSON.stringify({ seed: SEED, turn, shown, key, before });
    if (was) expect(letters, said).not.toBe("");
    // Every word is its own, so few letters stand in more than one place.
    const wanted: string[] = [];
    for (let at = before.indexOf(letters); at >= 0 && was;) {
      const rest = before.slice(at + letters.length);
      wanted.push(before.slice(0, at) + (key === "q" ? "q" : "") + rest);
      at = before.indexOf(letters, at + 1);
    }
    if (was) await expect.poll(() => wanted.includes(drawn()), said).toBe(true);
    await page.waitForTimeout(100);
    expect(was ? wanted : [before], said).toContain(drawn());
    await drawnNow(page);
    await ready(page);
    // A chosen block is moved by a drag that leaves it: none is chosen.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("studio-inspector")).toBeHidden();
  }
});
