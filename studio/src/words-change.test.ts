/**
 * The change "words", made to a file: which files it reads and writes, and
 * how the elements of a page drawn before it are found after it.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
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
import { wordsIn, type Piece } from "./words.ts";

const PAGE = "src/pages/index.html";
const CARD = "src/components/book-card/book-card.html";
const ME = "mara@example.com";
const HTML = `<main data-testid="a">
  <h1 data-testid="b">Books</h1>
  <p data-testid="c">
    Read <a data-testid="d" href="/x">the <b data-testid="e">rules</b></a> &copy;<br data-testid="f" />
    now <img data-testid="g" src="x.png" alt="" />
  </p>
  <p data-testid="h">Four <i data-testid="i">five</i></p>
  <book-card data-testid="j" data-bascik-prop-title="One">Good</book-card>
</main>
`;
const COMPONENT =
  "<article><h2 data-bascik-prop-title>Untitled</h2><p><span data-bascik-slot></span></p></article>\n";

const project = () => testProject({ [PAGE]: HTML, [CARD]: COMPONENT });
const fileOf = (root: string, file = PAGE) =>
  readFileSync(join(root, file), "utf8");

/** The mark of each element with a test id, by it. */
const marksOf = (html: string) =>
  Object.fromEntries(
    placed(html).flatMap(({ element, place }) => {
      const id = element.attributes.find(
        (each) => each.name === "data-testid",
      )?.value;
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
  ["a component's content emptied", "j", [""], []],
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
  expect(fileOf(made.root)).toBe(`<main data-testid="a">
  <h1 data-testid="b">Our<br />books</h1>
  <p data-testid="c">
    See <a data-testid="d" href="/x">the <b data-testid="e">law</b></a> &copy;<br data-testid="f" />
    then
  </p>
  <p data-testid="h">Six<br />and <i data-testid="i">seven</i></p>
  <book-card data-testid="j" data-bascik-prop-title="One">Good</book-card>
</main>
`);
});

test("a sentence that still names a link its person emptied is saved without it", async () => {
  const made = project();
  await type(made, "d", [""]);
  const sentence = (link: Piece[]): Piece[] => [
    "See ",
    { at: AT.d!, pieces: link },
    " ©",
    kept("f"),
    "then",
  ];
  await type(made, "c", sentence(["", { at: AT.e!, pieces: ["\n"] }]));
  expect(fileOf(made.root)).toContain(
    '<p data-testid="c">\n    See &copy;<br data-testid="f" />\n    then\n  </p>',
  );
  // With words, there is no link to put them in: refused, never guessed.
  await expect(type(made, "c", sentence(["the law"]))).rejects.toThrow(
    "not the ones that were there",
  );
  await expect(type(made, "c", ["See ", kept("d")])).rejects.toThrow(
    "not the ones that were there",
  );
  // The link round it went with a bold emptied: the same.
  const other = project();
  await type(other, "i", [""]);
  await type(other, "h", ["Five ", { at: AT.i!, pieces: [] }, " six"]);
  expect(fileOf(other.root)).toContain('<p data-testid="h">Five six</p>');
});

test("a sentence of the page drawn before keeps the space that an emptied bold left", async () => {
  const html = "<p>one<b> two </b>three<i>x</i></p>\n";
  const at = (column: number) => `${PAGE}:1:${column}`;
  const sentence = (bold: Piece[], first = "one"): Piece[] => [
    first,
    { at: at(7), pieces: bold },
    "three",
    { at: at(24), pieces: ["y"] },
  ];
  const start = async () => {
    const made = testProject({ [PAGE]: html });
    const save = (mark: string, pieces: Piece[]) =>
      changeElement(made, mark, textHash(html), { op: "words", pieces }, ME);
    await save(at(7), [""]);
    expect(fileOf(made.root)).toBe("<p>one three<i>x</i></p>\n");
    return { made, save };
  };
  for (const [bold, first] of [
    [[""], "one"],
    [[""], "1"],
    [[" "], "one"],
  ] as const) {
    const { made, save } = await start();
    await save(at(1), sentence([...bold], first));
    expect(fileOf(made.root)).toBe(`<p>${first} three<i>y</i></p>\n`);
  }
});

test("a menu item's link, emptied, takes new words from the page drawn before, and is still the same link", async () => {
  const html = '<ul><li><a href="/about">About</a></li></ul>\n';
  const [item, link] = [`${PAGE}:1:5`, `${PAGE}:1:9`];
  for (const [mark, pieces] of [
    [link, ["Us"]],
    [item, [{ at: link, pieces: ["Us"] }]],
    [item, ["Us"]],
  ] as [string, Piece[]][]) {
    const made = testProject({ [PAGE]: html });
    const save = (at: string, pieces: Piece[]) =>
      changeElement(made, at, textHash(html), { op: "words", pieces }, ME);
    expect((await save(link, [""])).at).toBe(link);
    expect(fileOf(made.root)).toBe(html.replace("About<", "<"));
    expect((await describeElement(made, link, textHash(html), ME)).at).toBe(
      link,
    );
    await save(mark, pieces);
    expect(fileOf(made.root)).toBe(html.replace("About<", "Us<"));
  }
});

test("the element typed in is told where it is now, also when a space before it went", async () => {
  const html = "<p>one <b>two</b></p>\n";
  const made = testProject({ [PAGE]: html });
  const change = { op: "words", pieces: ["\ntwo"] } as const;
  const { at } = await changeElement(
    made,
    `${PAGE}:1:8`,
    textHash(html),
    { ...change, pieces: [...change.pieces] },
    ME,
  );
  expect(fileOf(made.root)).toBe("<p>one<b><br />two</b></p>\n");
  expect(at).toBe(`${PAGE}:1:7`);
});

test("a place for the component's own prop is not typed over with a value", async () => {
  const card = "<article><x-label data-bascik-prop-title>x</x-label></article>";
  const made = testProject({ [CARD]: card });
  for (const change of [
    { op: "words", prop: "title", pieces: ["New"] } as const,
    { op: "prop", name: "title", value: "New" } as const,
  ])
    await expect(
      changeElement(
        made,
        `${CARD}:1:10`,
        textHash(card),
        readChange({ ...change }),
      ),
    ).rejects.toThrow('shows the "title" of the component it is in');
  expect(fileOf(made.root, CARD)).toBe(card);
  // Nor is it a prop given on that tag.
  const { props } = await describeElement(made, `${CARD}:1:10`, textHash(card));
  expect(props).toEqual({});
});

test("a page nested too deep to read is refused in plain words, when read and when typed in", async () => {
  const depth = 20_000;
  const html = `<h1>Books</h1>${"<b>".repeat(depth)}x${"</b>".repeat(depth)}\n`;
  const made = testProject({ [PAGE]: html, [CARD]: COMPONENT });
  const said = "more than 1000 elements one inside another";
  const files = await wordsOf(made, [PAGE, CARD]);
  expect(files[PAGE]).toEqual({ error: expect.stringContaining(said) });
  expect(files[CARD]).toHaveProperty("words");
  await expect(
    changeElement(made, `${PAGE}:1:1`, textHash(html), {
      op: "words",
      pieces: ["New"],
    }),
  ).rejects.toThrow(said);
  expect(fileOf(made.root)).toBe(html);
});

test("a heading whose words were taken out from beside its icon takes new ones from the same drawn page", async () => {
  const html = '<h2><img src="i.svg" alt="" /> Opening hours</h2>\n';
  const made = testProject({ [PAGE]: html });
  const save = (text: string) =>
    changeElement(
      made,
      `${PAGE}:1:1`,
      textHash(html),
      { op: "words", pieces: [{ at: `${PAGE}:1:5` }, text] },
      ME,
    );
  await save("");
  expect(fileOf(made.root)).toBe('<h2><img src="i.svg" alt="" /></h2>\n');
  await save(" Hours");
  expect(fileOf(made.root)).toBe(html.replace("Opening hours", "Hours"));
});

/** Typed by a person, each to be drawn as it is. */
const NASTY = [
  "<script data-bascik-build>export default () => `RAN ${6 * 7}`</script>",
  "<script data-bascik-build>1</script>",
  "<script type='text/bascik-server'>x</script>",
  "<b>One</b> &amp;lt; &copy; &copy",
  "</p></h2></text-card><text-card>",
  "<!-- a --> <slot></slot> <template data-bascik-slot>",
  "a < b > c $& $1 $$ $` $'",
  `say "hi" & 'yo' data-bascik-prop-title="x"`,
  "© \u00a0 😀 שלום",
];

test("whatever is typed, in a text or a prop, is drawn by a build as it was typed and never run", async () => {
  const one = `<p data-testid="text">One</p>
<text-card data-bascik-prop-title="One">One</text-card>
<text-card data-bascik-prop-title='One'>One</text-card>
<text-card>One</text-card>
`;
  const html = `<!doctype html>
<html lang="en">
<head><title>x</title></head>
<body>
${one.repeat(NASTY.length)}</body>
</html>
`;
  const made = testProject({
    [PAGE]: html,
    "package.json": '{ "type": "module" }',
    "src/components/text-card/text-card.html": `<article><h2 data-testid="title" data-bascik-prop-title>None</h2><div data-testid="content"><span data-bascik-slot></span></div><img src="data:," alt="" data-bascik-attr-alt="title" /></article>\n`,
  });
  const drawn = placed(html);
  const at = (tag: string, nth: number) =>
    `${PAGE}:${drawn.filter(({ element }) => element.tag === tag)[nth]!.place}`;
  const change = (mark: string, body: Record<string, unknown>) =>
    changeElement(made, mark, textHash(html), readChange(body), ME);
  for (const [nth, text] of NASTY.entries()) {
    const words = { op: "words", pieces: [text] };
    await change(at("p", nth), words);
    const [double, single, none] = [0, 1, 2].map((card) =>
      at("text-card", nth * 3 + card),
    );
    await change(double!, words);
    await change(double!, { ...words, prop: "title" });
    await change(single!, { ...words, prop: "title" });
    // The panel's and the assistant's change of a prop.
    await change(none!, { op: "prop", name: "title", value: text });
  }
  const bascik = join(import.meta.dirname, "../../pkg/bin/bascik.js");
  const build = spawnSync(
    process.execPath,
    [bascik, "--build", "--site-url", "https://example.com"],
    { cwd: made.root, encoding: "utf8" },
  );
  expect(build.status, build.stdout + build.stderr).toBe(0);
  const shown = (text: string) => text.replace(/[ \n]+/g, " ").trim();
  const seen: Record<string, string[]> = {
    text: [],
    title: [],
    content: [],
    alt: [],
  };
  const read = (node: Tree.Node): string => {
    if ("value" in node) return node.value;
    if (!("childNodes" in node)) return "";
    const text = node.childNodes.map(read).join("");
    for (const { name, value } of "attrs" in node ? node.attrs : []) {
      if (name === "data-testid") seen[value]!.push(shown(text));
      if (name === "alt") seen.alt!.push(shown(value));
    }
    return text;
  };
  read(parse(fileOf(made.root, "dist/index.html")));
  expect(seen.text).toEqual(NASTY);
  expect(seen.title).toEqual(NASTY.flatMap((text) => [text, text, text]));
  expect(seen.alt).toEqual(NASTY.flatMap((text) => [text, text, text]));
  expect(seen.content).toEqual(NASTY.flatMap((text) => [text, "One", "One"]));
}, 60_000);

test("the words said to be a component's own are the ones a build draws from its file", () => {
  const html = `<article>
<h2 data-testid="a" data-bascik-prop-title>own</h2>
<h2 data-testid="b" data-bascik-prop-title="">own</h2>
<h2 data-testid="c" data-bascik-prop-title=''>own</h2>
<h2 data-testid="d" data-bascik-prop-title=>own</h2>
<h2 data-testid="e" data-bascik-prop-title >own</h2>
<h2 data-testid="f" data-bascik-prop-title="x">own</h2>
<div data-testid="g"><b data-bascik-slot="">own</b></div>
<div data-testid="h"><b data-bascik-slot>own</b></div>
</article>
`;
  const made = testProject({
    [PAGE]: `<!doctype html>
<html lang="en"><head><title>x</title></head><body>
<book-card data-bascik-prop-title="given">given</book-card>
</body></html>
`,
    [CARD]: html,
    "package.json": '{ "type": "module" }',
  });
  const bascik = join(import.meta.dirname, "../../pkg/bin/bascik.js");
  const build = spawnSync(
    process.execPath,
    [bascik, "--build", "--site-url", "https://example.com"],
    { cwd: made.root, encoding: "utf8" },
  );
  expect(build.status, build.stdout + build.stderr).toBe(0);
  const drawn = fileOf(made.root, "dist/index.html");
  const words = wordsIn(html, CARD, "component");
  for (const { element, place } of placed(html)) {
    const id = element.attributes.find((each) => each.name === "data-testid");
    if (!id) continue;
    const [text] = new RegExp(`data-testid="?${id.value}\\b[^]*?(own|given)`)
      .exec(drawn)!
      .slice(1);
    const inner = element.children[0];
    const at = inner
      ? `${CARD}:${placed(html).find((each) => each.element.start === inner.start)!.place}`
      : `${CARD}:${place}`;
    expect(words[at]?.kind === "words", id.value).toBe(text === "own");
  }
}, 60_000);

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

test("words made from ones a page still showed after its person changed them are refused, and those that change stands on are not", async () => {
  const made = project();
  /** Typed on the page of the first text, over what it showed then. */
  const typed = (id: string, was: string, pieces: Piece[], prop?: string) =>
    changeElement(
      made,
      AT[id]!,
      textHash(HTML),
      readChange({ op: "words", pieces, was: [was], prop }),
      ME,
    );
  await type(made, "b", ["More books"]);
  await typed("j", "One", ["Two"], "title");
  const now = fileOf(made.root);
  const refused = "These words had changed since the page was drawn";
  for (const old of [
    typed("b", "Books", ["Books here"]),
    typed("j", "One", ["One more"], "title"),
  ])
    await expect(old).rejects.toThrow(refused);
  expect(fileOf(made.root)).toBe(now);
  // The page not drawn again yet, with the first change still on it.
  await typed("b", "More  books ", ["More books here"]);
  await typed("j", "Two", ["Two more"], "title");
  // Undone since: the file has the words the page was drawn with.
  await changeElement(
    made,
    AT.e!,
    textHash(HTML),
    readChange({ op: "words", pieces: ["laws"], was: ["rules", "Undone"] }),
    ME,
  );
  // Its links, bold, images and `&copy;` are not a difference.
  await typed("c", "Read the laws ©\nnow ", ["Read on"]);
  for (const words of ["More books here", 'title="Two more"', "Read on"])
    expect(fileOf(made.root)).toContain(words);
});

test("words typed on a page drawn before the person's own last change to the same text are put beside that change, and refused where the two touch", async () => {
  const made = project();
  const d = (text: string): Piece => ({
    at: AT.d!,
    pieces: [text, { at: AT.e!, pieces: ["rules"] }],
  });
  const drawn = ["Read ", d("the "), " \u00a9", kept("f"), "now ", kept("g")];
  const typed = (pieces: Piece[], from = drawn, person = ME) =>
    changeElement(
      made,
      AT.c!,
      textHash(HTML),
      readChange({
        op: "words",
        pieces,
        was: ["Read the rules \u00a9now "],
        from,
      }),
      person,
    );
  await typed(["See ", ...drawn.slice(1)]);
  // The same page still: it says "Read".
  await typed([...drawn.slice(0, 4), "later ", kept("g")]);
  await typed(["Read ", d("all "), ...drawn.slice(2)]);
  expect(fileOf(made.root)).toBe(
    HTML.replace("Read ", "See ")
      .replace(">the ", ">all ")
      .replace("now ", "later "),
  );
  const now = fileOf(made.root);
  const refused = "These words had changed since the page was drawn";
  await expect(typed(["Reads ", ...drawn.slice(1)])).rejects.toThrow(refused);
  await expect(typed(["", ...drawn.slice(1)])).rejects.toThrow(refused);
  // Another person's page is not this one's own earlier one.
  await expect(
    typed([...drawn.slice(0, 5)], drawn, "other@example.com"),
  ).rejects.toThrow("changed since this was drawn");
  expect(fileOf(made.root)).toBe(now);

  // A link taken out first, then a word after it; and a prop.
  const other = project();
  const send = (at: string, body: object) =>
    changeElement(
      other,
      at,
      textHash(HTML),
      readChange({ op: "words", ...body }),
      ME,
    );
  const was = ["Read the rules \u00a9now "];
  const without = ["Read \u00a9", kept("f"), "now ", kept("g")];
  await send(AT.c!, { was, from: drawn, pieces: without });
  await send(AT.c!, {
    was,
    from: drawn,
    pieces: [...drawn.slice(0, 4), "then ", kept("g")],
  });
  await send(AT.j!, {
    prop: "title",
    was: ["One"],
    from: ["One"],
    pieces: ["One two"],
  });
  await send(AT.j!, {
    prop: "title",
    was: ["One"],
    from: ["One"],
    pieces: ["No One"],
  });
  const after = fileOf(other.root);
  expect(after).toContain('Read &copy;<br data-testid="f" />\n    then <img');
  expect(after).toContain('title="No One two"');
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
    HTML.replace('"One"', '"The &quot;One&quot; &amp; &lt;b>"'),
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

test("a page drawn before the person's own changes is told its words as it was drawn; one drawn before someone else's is not", async () => {
  const made = project();
  const drawn = { [PAGE]: textHash(HTML) };
  await type(made, "b", ["More books"]);
  expect(await wordsOf(made, [PAGE], drawn, ME)).toEqual(
    await wordsOf(project(), [PAGE]),
  );
  // For anyone else the file is another one now, and so it is after them.
  const stale = { [PAGE]: { error: expect.any(String), stale: true } };
  expect(await wordsOf(made, [PAGE], drawn, "other@example.com")).toEqual(
    stale,
  );
  writeFileSync(join(made.root, PAGE), `${fileOf(made.root)}<p>Theirs</p>\n`);
  expect(await wordsOf(made, [PAGE], drawn, ME)).toEqual(stale);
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
