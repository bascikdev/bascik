/**
 * The change "words", made to a file: which files it reads and writes, and
 * how the elements of a page drawn before it are found after it.
 */
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  changeElement,
  describeElement,
  readChange,
  wordsOf,
} from "./element.ts";
import { placed } from "./own-changes.ts";
import { textHash } from "./source.ts";
import { testProject } from "./test-project.ts";
import type { Piece } from "./words.ts";

const PAGE = "src/pages/index.html";
const CARD = "src/components/book-card/book-card.html";
const ME = "mara@example.com";
const HTML = `<main id="a">
  <h1 id="b">Books</h1>
  <p id="c">
    Read <a id="d" href="/x">the <b id="e">rules</b></a> &copy;<br id="f" />
    now <img id="g" src="x.png" alt="" />
  </p>
  <p id="h">Four <i id="i">five</i></p>
  <book-card id="j" data-bascik-prop-title="One">Good</book-card>
</main>
`;
const COMPONENT =
  "<article><h2 data-bascik-prop-title>Untitled</h2><p><span data-bascik-slot></span></p></article>\n";

const project = () => testProject({ [PAGE]: HTML, [CARD]: COMPONENT });
const fileOf = (root: string, file = PAGE) =>
  readFileSync(join(root, file), "utf8");

/** The mark of each element with an id, by the id. */
const marksOf = (html: string) =>
  Object.fromEntries(
    placed(html).flatMap(({ element, place }) => {
      const id = element.attributes.find((each) => each.name === "id")?.value;
      return id === undefined ? [] : [[id, `${PAGE}:${place}`]];
    }),
  ) as Record<string, string>;
const AT = marksOf(HTML);

/** New words for an element, as the page drawn from the first text sends
 * them. */
const type = (
  made: ReturnType<typeof project>,
  id: string,
  pieces: Piece[],
  person = ME,
) =>
  changeElement(made, AT[id]!, textHash(HTML), { op: "words", pieces }, person);

const kept = (id: string): Piece => ({ at: AT[id]! });

test.each<[string, string, Piece[], string[]]>([
  ["plain", "b", ["Shelf"], []],
  ["with a line break typed", "b", ["Our\nbooks\nhere"], []],
  [
    "with a link inside, and a line break before it",
    "c",
    ["Do\nread ", { at: AT.d!, pieces: ["all ", kept("e")] }, " ©"],
    ["f", "g"],
  ],
  [
    "with a link taken out",
    "c",
    ["Read ©", kept("f"), "now ", kept("g")],
    ["d", "e"],
  ],
  ["all of them taken out", "c", [""], ["d", "e", "f", "g"]],
  ["a link emptied by itself", "d", [""], ["d", "e"]],
  ["a bold emptied by itself", "i", [""], ["i"]],
  ["between a component's tags", "j", ["Bad\none"], []],
])(
  "every element seen before the person's own words is the same one after them: %s",
  async (_, id, pieces, gone) => {
    const made = project();
    const { at, version } = await type(made, id, pieces);
    const now = fileOf(made.root);
    expect(now).not.toBe(HTML);
    expect(version).toBe(textHash(now));
    const marks = marksOf(now);
    // Its own new place, or none when its tag went too.
    expect(at).toBe(marks[id] ?? null);
    for (const [each, mark] of Object.entries(AT)) {
      const seen = describeElement(made, mark, textHash(HTML), ME);
      if (gone.includes(each)) {
        expect(marks[each]).toBeUndefined();
        await expect(seen).rejects.toThrow("changed since this was drawn");
      } else {
        expect((await seen).at).toBe(marks[each]);
      }
    }
  },
);

test("three texts of one drawn page saved one after another are all in the file", async () => {
  const made = project();
  await Promise.all([
    type(made, "b", ["Our\nbooks"]),
    type(made, "c", [
      "See ",
      { at: AT.d!, pieces: ["the ", { at: AT.e!, pieces: ["law"] }] },
      " ©",
      kept("f"),
      "now ",
      kept("g"),
    ]),
    type(made, "h", ["Six\nand ", { at: AT.i!, pieces: ["seven"] }]),
  ]);
  // The second again, with the elements among the words named as first drawn.
  await type(made, "c", ["See ", kept("d"), " ©", kept("f"), "then"]);
  expect(fileOf(made.root)).toBe(`<main id="a">
  <h1 id="b">Our<br />books</h1>
  <p id="c">
    See <a id="d" href="/x">the <b id="e">law</b></a> &copy;<br id="f" />
    then
  </p>
  <p id="h">Six<br />and <i id="i">seven</i></p>
  <book-card id="j" data-bascik-prop-title="One">Good</book-card>
</main>
`);
});

test("words are refused, and the file kept, when anyone else changed it meanwhile", async () => {
  const made = project();
  const theirs = HTML.replace("Books", "Theirs");
  writeFileSync(join(made.root, PAGE), theirs);
  await expect(type(made, "h", ["Mine"])).rejects.toThrow(
    `${PAGE} changed since this was drawn`,
  );
  expect(fileOf(made.root)).toBe(theirs);
  // Another person's words since are not one's own either.
  const other = project();
  await type(other, "b", ["Sam's"], "sam@example.com");
  await expect(type(other, "h", ["Mine"])).rejects.toThrow(
    "changed since this was drawn",
  );
});

test("an element of another file is not one among the words", async () => {
  const made = project();
  await expect(
    type(made, "c", [{ at: AT.d!.replace("index", "about") }]),
  ).rejects.toThrow("not the ones that were there");
  expect(fileOf(made.root)).toBe(HTML);
});

test("a prop typed over changes that tag only, in the page", async () => {
  const made = project();
  const change = readChange({
    op: "words",
    prop: "title",
    pieces: ['The "One" & <b>'],
  });
  await changeElement(made, AT.j!, textHash(HTML), change, ME);
  expect(fileOf(made.root)).toBe(
    HTML.replace('"One"', '"The &quot;One&quot; &amp; <b>"'),
  );
  expect(fileOf(made.root, CARD)).toBe(COMPONENT);
  const { props, text } = await describeElement(
    made,
    AT.j!,
    textHash(HTML),
    ME,
  );
  expect({ props, text }).toEqual({
    props: { title: 'The "One" & <b>' },
    text: "Good",
  });
});

test("words that are the same leave the file, and its version, as they are", async () => {
  const made = project();
  expect(await type(made, "b", ["Books"])).toEqual({
    at: AT.b,
    version: textHash(HTML),
  });
});

test("words sent by the canvas are checked", () => {
  expect(
    readChange({ op: "words", pieces: ["a", { at: "x", pieces: [] }], x: 1 }),
  ).toEqual({
    op: "words",
    pieces: ["a", { at: "x", pieces: [] }],
    asWritten: false,
  });
  expect(readChange({ op: "words", pieces: [], asWritten: true })).toEqual({
    op: "words",
    pieces: [],
    asWritten: true,
  });
  for (const prop of [1, "", 'a b="', null])
    expect(() => readChange({ op: "words", pieces: [], prop })).toThrow(
      "not a change the studio makes",
    );
  expect(() => readChange({ op: "words" })).toThrow("Those are not words");
});

test("the words of the files a page is drawn from are read with each file's version", async () => {
  const made = project();
  const files = await wordsOf(made, [PAGE, CARD, PAGE]);
  expect(Object.keys(files)).toEqual([PAGE, CARD]);
  expect(files[PAGE]).toMatchObject({
    version: textHash(HTML),
    words: {
      [AT.d!]: { kind: "words", children: [AT.e] },
      [AT.j!]: { kind: "tag", props: ["title"], children: [] },
    },
  });
  expect(files[CARD]).toMatchObject({
    version: textHash(COMPONENT),
    words: {
      [`${CARD}:1:10`]: { kind: "prop", name: "title" },
      [`${CARD}:1:${COMPONENT.indexOf("<p>") + 1}`]: { kind: "slot" },
    },
  });
});

test("a file outside the site is not read, by name or through a link, and the others are", async () => {
  const secret = "<p>Secret</p>\n";
  const made = testProject({
    [PAGE]: HTML,
    "../secret.html": secret,
    "notes/private.html": secret,
    "src/pages/notes.txt": secret,
  });
  symlinkSync(
    join(made.root, "notes/private.html"),
    join(made.root, "src/pages/link.html"),
  );
  const asked = [
    "../secret.html",
    "src/pages/../../notes/private.html",
    "notes/private.html",
    join(made.root, "notes/private.html"),
    "src/pages/link.html",
    "src/pages/notes.txt",
    "src/pages/none.html",
    "",
  ];
  const { [PAGE]: page, ...others } = await wordsOf(made, [...asked, PAGE]);
  expect(page).toMatchObject({ version: textHash(HTML) });
  expect(Object.keys(others)).toEqual(asked);
  for (const each of Object.values(others)) {
    expect(Object.keys(each)).toEqual(["error"]);
  }
  await expect(
    changeElement(made, "src/pages/link.html:1:1", textHash(secret), {
      op: "words",
      pieces: ["x"],
    }),
  ).rejects.toThrow("not an element of this project");
  expect(fileOf(made.root, "notes/private.html")).toBe(secret);
});
