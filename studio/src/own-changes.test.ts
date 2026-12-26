import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import {
  changeElement,
  describeElement,
  type ElementChange,
} from "./element.ts";
import { rememberChange, rememberUndo } from "./own-changes.ts";
import { setSaveHook } from "./saves.ts";
import { describeSelection, saveSelection } from "./selection.ts";
import { parseSource, positionOf, textHash, UNMARKED, walk } from "./source.ts";
import { testProject } from "./test-project.ts";

const PAGE = "src/pages/index.html";
const CARD = "src/components/book-card/book-card.html";
const ME = "mara@example.com";
/** Two twins, a section to move out of, an element that ends up on another's
 * line, and a byte order mark before the first line. */
const HTML = `\uFEFF<main id="a">
  <style>h1 { color: red }</style>
  <h1 id="b">Books</h1> <em id="c">new</em>
  <section id="d">
    <p id="e">One <b id="f">two</b></p>
    <p id="g">Three</p>
  </section>
  <book-card /><book-card />
  <p id="h">Four</p>
</main>
`;
const COMPONENT = `<article id="r"><h2 data-bascik-prop-title>Untitled</h2></article>
<style>
  article { color: red }
</style>
`;
const project = () => testProject({ [PAGE]: HTML, [CARD]: COMPONENT });

const fileOf = (root: string, file = PAGE) =>
  readFileSync(join(root, file), "utf8");
const elements = (html: string) =>
  [...walk(parseSource(html))].filter(({ tag }) => !UNMARKED.has(tag));
const idOf = (html: string, start: number) =>
  /^<[^>]*?\sid="(\w+)"/.exec(html.slice(start))?.[1];
/** The mark of the element with an id. */
const mark = (html: string, id: string, file = PAGE) =>
  positionOf(
    html,
    file,
    elements(html).find(({ start }) => idOf(html, start) === id)!.start,
  );
const nth = (html: string, tag: string, n: number) =>
  positionOf(
    html,
    PAGE,
    elements(html).filter((each) => each.tag === tag)[n]!.start,
  );

const CHANGES: [string, (html: string) => [string, ElementChange]][] = [
  [
    "a text with more lines",
    (html) => [mark(html, "b"), { op: "text", text: "Old\nand new" }],
  ],
  [
    "a longer tag",
    (html) => [mark(html, "h"), { op: "prop", name: "x", value: "y" }],
  ],
  ["a delete", (html) => [mark(html, "d"), { op: "remove" }]],
  ["a copy", (html) => [mark(html, "d"), { op: "duplicate" }]],
  [
    "a block added",
    (html) => [mark(html, "b"), { op: "insert", name: "book-card" }],
  ],
  ["a step down", (html) => [mark(html, "b"), { op: "step", by: 1 }]],
  ["a step up", (html) => [mark(html, "h"), { op: "step", by: -1 }]],
  [
    "a move out of a section",
    (html) => [
      mark(html, "e"),
      { op: "move", target: mark(html, "d"), where: "after" },
    ],
  ],
  [
    "a move into a section",
    (html) => [
      mark(html, "h"),
      { op: "move", target: mark(html, "g"), where: "before" },
    ],
  ],
  [
    "a component made",
    (html) => [mark(html, "d"), { op: "extract", name: "two-lines" }],
  ],
  [
    "a new variant",
    (html) => [
      nth(html, "book-card", 0),
      {
        op: "new-variant",
        name: "wide",
        componentVersion: textHash(COMPONENT),
      },
    ],
  ],
];

for (const [name, change] of CHANGES)
  test(`every element seen before the person's own change is the same one after it: ${name}`, async () => {
    const made = project();
    await changeElement(made, ...at(change(HTML)), ME);
    const now = fileOf(made.root);
    expect(now).not.toBe(HTML);
    for (const { start } of elements(HTML)) {
      const id = idOf(HTML, start);
      if (!id) continue;
      const seen = describeElement(
        made,
        positionOf(HTML, PAGE, start),
        textHash(HTML),
        ME,
      );
      // Taken out of the page, by the delete or into the component's file.
      const gone = !now.includes(`id="${id}"`) && id !== "d";
      if (gone || (id === "d" && name === "a delete")) {
        await expect(seen).rejects.toThrow("changed since this was drawn");
        continue;
      }
      const { version, source, at } = await seen;
      expect(version).toBe(textHash(now));
      if (id === "d" && name === "a component made")
        expect(source).toMatch(/^<two-lines /);
      else expect(source).toContain(`id="${id}"`);
      // A copy reads the same: the element is the first of the two.
      if (id !== "d" || name !== "a component made")
        expect(at).toBe(mark(now, id));
    }
    // An agent, or another person, is not followed.
    for (const person of [undefined, "", "sam@example.com"])
      await expect(
        describeElement(made, mark(HTML, "a"), textHash(HTML), person),
      ).rejects.toThrow("changed since this was drawn");
  });

/** A change's element and the version of the page it was seen on. */
const at = ([place, change]: [string, ElementChange]) =>
  [place, textHash(HTML), change] as const;

test("twins side by side are told apart after one of them moves or goes", async () => {
  const made = project();
  const second = nth(HTML, "book-card", 1);
  await changeElement(
    made,
    ...at([nth(HTML, "book-card", 0), { op: "remove" }]),
    ME,
  );
  // The first is gone, and its place has the second, which reads the same.
  await expect(
    describeElement(made, nth(HTML, "book-card", 0), textHash(HTML), ME),
  ).rejects.toThrow("changed since this was drawn");
  const now = fileOf(made.root);
  expect((await describeElement(made, second, textHash(HTML), ME)).at).toBe(
    nth(now, "book-card", 0),
  );
});

test("a change made on a page drawn some of the person's changes ago is made to its element", async () => {
  const made = project();
  await changeElement(made, ...at([mark(HTML, "b"), { op: "duplicate" }]), ME);
  await changeElement(
    made,
    ...at([mark(HTML, "h"), { op: "step", by: -1 }]),
    ME,
  );
  const { at: place, version } = await changeElement(
    made,
    ...at([mark(HTML, "g"), { op: "text", text: "Seen" }]),
    ME,
  );
  const now = fileOf(made.root);
  expect(now).toContain('<p id="g">Seen</p>');
  expect([place, version]).toEqual([mark(now, "g"), textHash(now)]);
  // One that changes nothing still says where the element is now.
  expect(
    await changeElement(
      made,
      ...at([mark(HTML, "g"), { op: "text", text: "Seen" }]),
      ME,
    ),
  ).toEqual({ at: place, version });
});

test("anyone else's change in between is refused, also after the person's own", async () => {
  const made = project();
  await changeElement(made, ...at([mark(HTML, "b"), { op: "duplicate" }]), ME);
  const theirs = fileOf(made.root).replace("Four", "Five");
  writeFileSync(join(made.root, PAGE), theirs);
  // Their own change since does not hide it.
  await changeElement(
    made,
    mark(theirs, "g"),
    textHash(theirs),
    { op: "remove" },
    ME,
  );
  const now = fileOf(made.root);
  await expect(
    changeElement(made, ...at([mark(HTML, "h"), { op: "remove" }]), ME),
  ).rejects.toThrow("changed since this was drawn");
  // An agent's change is no one's own.
  await changeElement(made, mark(now, "h"), textHash(now), { op: "remove" });
  await expect(
    describeElement(made, mark(now, "a"), textHash(now), ME),
  ).rejects.toThrow("changed since this was drawn");
});

test("an undo is the person's own change too", async () => {
  const made = project();
  await changeElement(made, ...at([mark(HTML, "b"), { op: "duplicate" }]), ME);
  const two = fileOf(made.root);
  writeFileSync(join(made.root, PAGE), HTML);
  const seen = () => describeElement(made, mark(two, "h"), textHash(two), ME);
  rememberUndo(ME, join(made.root, PAGE), two, HTML);
  expect((await seen()).at).toBe(mark(HTML, "h"));
  // The copy it took back is gone.
  await expect(
    describeElement(made, nth(two, "h1", 1), textHash(two), ME),
  ).rejects.toThrow("changed since this was drawn");
  // A version neither of them leads from is refused, not looked for forever.
  writeFileSync(join(made.root, PAGE), HTML.replace("Four", "Five"));
  await expect(seen()).rejects.toThrow("changed since this was drawn");
});

test("a text put back by someone else is not the person's undo", async () => {
  const made = project();
  await changeElement(made, ...at([mark(HTML, "b"), { op: "duplicate" }]), ME);
  const two = fileOf(made.root);
  writeFileSync(join(made.root, PAGE), HTML);
  await expect(
    describeElement(made, mark(two, "h"), textHash(two), ME),
  ).rejects.toThrow("changed since this was drawn");
});

test("someone else's text is not followed because the person once made the same one", async () => {
  const made = project();
  const { at: down, version } = await changeElement(
    made,
    ...at([mark(HTML, "g"), { op: "step", by: -1 }]),
    ME,
  );
  const swapped = fileOf(made.root);
  await changeElement(made, down!, version, { op: "step", by: 1 }, ME);
  expect(fileOf(made.root)).toBe(HTML);
  const { version: last } = await changeElement(
    made,
    ...at([mark(HTML, "h"), { op: "remove" }]),
    ME,
  );
  const now = fileOf(made.root);
  await describeElement(made, mark(now, "a"), last, ME);
  // A page drawn from the swapped text again, which an editor then swaps back.
  writeFileSync(join(made.root, PAGE), HTML);
  await expect(
    describeElement(made, mark(swapped, "e"), textHash(swapped), ME),
  ).rejects.toThrow("changed since this was drawn");
});

test("a change that could not be written is not followed, and the next one is", async () => {
  const made = project();
  const path = join(made.root, PAGE);
  rememberChange(ME, path, HTML, HTML.replace("Four", "Never"), (old) => old);
  const { at: place } = await changeElement(
    made,
    ...at([mark(HTML, "b"), { op: "duplicate" }]),
    ME,
  );
  expect(place).toBe(mark(HTML, "b"));
  const seen = await describeElement(made, mark(HTML, "h"), textHash(HTML), ME);
  expect(seen.at).toBe(mark(fileOf(made.root), "h"));
});

test("a component's look is changed again on a tag read before the person's own change to it", async () => {
  const made = project();
  await changeElement(
    made,
    ...at([nth(HTML, "book-card", 0), { op: "new-variant", name: "wide" }]),
    ME,
  );
  const style = (was: string, value: string, person?: string) =>
    changeElement(
      made,
      nth(HTML, "book-card", 0),
      textHash(HTML),
      { op: "variant-style", property: "color", value, was },
      person,
    );
  // The tag is where the person's own change put it.
  const page = fileOf(made.root);
  const { at: place, version } = await style("", "blue", ME);
  expect([place, version]).toEqual([nth(page, "book-card", 0), textHash(page)]);
  expect(fileOf(made.root, CARD)).toContain("color: blue");
  // An agent gives the version it read.
  await expect(style("blue", "green")).rejects.toThrow(
    `${PAGE} changed since this was drawn`,
  );
  // Set over the value it had before the person's own change, or one of
  // theirs taken back (Undo): still no one else's.
  const path = join(made.root, CARD);
  const blue = fileOf(made.root, CARD);
  await style("", "green", ME);
  const green = fileOf(made.root, CARD);
  rememberUndo(ME, path, green, blue);
  writeFileSync(path, blue);
  await style("green", "blue", ME);
  await expect(style("green", "red", "someone@example.com")).rejects.toThrow(
    "changed since this was drawn",
  );
  // Another value of it is someone else's.
  const now = fileOf(made.root, CARD).replace("color: blue", "color: teal");
  writeFileSync(join(made.root, CARD), now);
  await expect(style("blue", "green", ME)).rejects.toThrow(
    `${CARD} changed since this was drawn`,
  );
  expect(fileOf(made.root, CARD)).toBe(now);
});

test("an element inside a component is changed on a page drawn before the person's own change of its look", async () => {
  const card = `<article class="r"><h2>Untitled</h2></article>
<style>
  .r { color: red }
  .r[data-variant="wide"] {
    color: gray;
  }
</style>
`;
  const page = HTML.replace(
    "<book-card />",
    '<book-card data-variant="wide" />',
  );
  const made = testProject({ [PAGE]: page, [CARD]: card });
  await changeElement(
    made,
    nth(page, "book-card", 0),
    textHash(page),
    { op: "variant-style", property: "color", value: "blue", was: "gray" },
    ME,
  );
  const heading = elements(card).find(({ tag }) => tag === "h2")!.start;
  await changeElement(
    made,
    positionOf(card, CARD, heading),
    textHash(card),
    { op: "text", text: "A book" },
    ME,
  );
  expect(fileOf(made.root, CARD)).toBe(
    card.replace("gray", "blue").replace("Untitled", "A book"),
  );
});

test("a change refused because a save hook wrote the file again says so; one refused for someone else's does not", async () => {
  const made = project();
  const file = join(made.root, PAGE);
  onTestFinished(() => setSaveHook(null, made.root));
  setSaveHook(({ after }) => {
    writeFileSync(file, after!.replace("Four", "\n    Four\n  "));
  }, made.root);
  const text = (words: string) =>
    changeElement(
      made,
      ...at([mark(HTML, "b"), { op: "text", text: words }]),
      ME,
    );
  const first = await text("Ours");
  // The selection cannot follow it, but the change is saved, and says so to
  // the person who made it only.
  await expect(
    describeElement(made, first.at!, first.version, ME),
  ).rejects.toThrow(
    `Your change was saved. ${PAGE} was then written again, by a save hook that formats files or by someone else. Select the element again.`,
  );
  const drawn = (version = first.version) =>
    [made, first.at!, version] as const;
  for (const refused of [
    () => describeElement(...drawn(), "ada@example.com"),
    () => describeElement(...drawn()),
    // Of a page drawn before that change, and of a change after it.
    () => describeElement(...drawn(textHash(HTML)), ME),
    () => changeElement(...drawn(), { op: "text", text: "More" }, ME),
  ])
    await expect(refused()).rejects.toThrow(`${PAGE} changed since`);
  await expect(text("Ours again")).rejects.toThrow(
    `${PAGE} changed since this was drawn: it was written again while your change was being saved, by a save hook that formats files or by someone else. Select the element again.`,
  );
  writeFileSync(file, HTML.replace("Three", "Theirs"));
  await expect(text("Ours again")).rejects.toThrow(
    `${PAGE} changed since this was drawn. Select the element again.`,
  );
});

test("the selection an agent reads is where the person's own change put it", async () => {
  const made = project();
  await changeElement(made, ...at([mark(HTML, "b"), { op: "duplicate" }]), ME);
  await saveSelection(
    made,
    { frame: "f1", at: mark(HTML, "h"), version: textHash(HTML) },
    ME,
  );
  expect(await describeSelection(made)).toMatchObject({
    selected: "element",
    element: { text: "Four" },
  });
});
