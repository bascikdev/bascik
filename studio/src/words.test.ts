import { parseFragment, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { expect, test } from "vitest";
import { placed } from "./own-changes.ts";
import { offsetOf, parseSource, positionOf, walk } from "./source.ts";
import {
  readPieces,
  setWords,
  wordsIn,
  type NewWords,
  type Piece,
} from "./words.ts";

const FILE = "src/pages/index.html";
const COMPONENT = "src/components/book-card/book-card.html";
type Kind = "page" | "component";

/** The nth element with a tag. */
const find = (html: string, tag: string, nth = 0) =>
  [...walk(parseSource(html))].filter((each) => each.tag === tag)[nth]!;
const mark = (html: string, tag: string, nth = 0, file = FILE) =>
  positionOf(html, file, find(html, tag, nth).start);

/** The file with new words in its nth element with a tag. */
function write(
  html: string,
  tag: string,
  pieces: Piece[],
  more: Omit<NewWords, "pieces"> & { nth?: number; kind?: Kind } = {},
) {
  const { nth = 0, kind = "page", ...how } = more;
  const starts = new Map(
    placed(html).map(({ element, place }) => [
      `${FILE}:${place}`,
      element.start,
    ]),
  );
  return setWords(
    html,
    kind,
    find(html, tag, nth).start,
    { pieces, ...how },
    (at) => starts.get(at) ?? -1,
  );
}

/* ---- Which elements have words ---- */

test("a text has words, with the marks of what is among them; a box round texts has none", () => {
  const html = `<main>
  <h1>Books</h1>
  <p>Read <a href="/x">the <b>rules</b></a>,<br />now <img src="x.png" alt="" /> <site-icon /></p>
  <div><p>One</p></div>
</main>
`;
  const words = wordsIn(html, FILE, "page");
  expect(words[mark(html, "h1")]).toEqual({
    kind: "words",
    children: [],
    runs: ["Books"],
  });
  expect(words[mark(html, "p")]).toEqual({
    kind: "words",
    children: ["a", "br", "img", "site-icon"].map((tag) => mark(html, tag)),
    runs: ["Read ", ",", "now ", " ", ""],
  });
  expect(words[mark(html, "a")]).toEqual({
    kind: "words",
    children: [mark(html, "b")],
    runs: ["the ", ""],
  });
  expect(words[mark(html, "main")]).toBeUndefined();
  expect(words[mark(html, "div")]).toBeUndefined();
  // Kept whole among the words: no words of their own.
  for (const tag of ["br", "img"])
    expect(words[mark(html, tag)]).toBeUndefined();
});

test.each(["h1", "h6", "p", "li", "blockquote", "figcaption"])(
  "an empty <%s> is still a text",
  (tag) => {
    for (const [inside, run] of [
      ["", ""],
      ["\n  ", "\n  "],
      ["<!-- soon -->", ""],
    ] as const) {
      const html = `<${tag}>${inside}</${tag}>`;
      expect(wordsIn(html, FILE, "page")).toEqual({
        [`${FILE}:1:1`]: { kind: "words", children: [], runs: [run] },
      });
    }
  },
);

test.each<[string, string, string?]>([
  ["a menu of links", '<nav><a href="/">Home</a> <a href="/x">X</a></nav>'],
  ["a stray end tag", "<p>One</b> two</p>"],
  ["a bold never closed", "<p>One <b>two</p>"],
  ["a script among the words", "<p>One <script>1</script></p>"],
  [
    "what a build script alone fills",
    "<p><b><script data-bascik-build>1</script></b></p>",
    "no words in this <p>",
  ],
  ["a build script's place", "<p>One <template>x</template></p>"],
  ["a list in the words", "<li>One <ul><li></li></ul></li>"],
  ["an empty box", "<div></div>", "no words in this <div>"],
  ["an emptied pre", "<pre></pre>", "no words in this <pre>"],
  ["an emptied button", "<button> </button>", "no words in this <button>"],
  ["a link in no text", '<a href="/"></a>', "no words in this <a>"],
  ["a box with a picture", "<div><img /></div>", "no words in this <div>"],
  ["a picture", "<img />", "no words in this <img>"],
  ["a paragraph never closed", "<p>One", "no end tag"],
  ["a form's text", "<textarea>One</textarea>", "is changed in the source"],
  ["a drawing's text", "<svg><text>One</text></svg>", "changed in the source"],
  ["a choice", "<select><option>One</option></select>", "in the source"],
])("%s is not a text, and why is said", (_, html, why = "more than words") => {
  const tag = /^<([a-z]+)/.exec(html)![1]!;
  const said = wordsIn(html, FILE, "page")[mark(html, tag)];
  expect(said ?? { kind: "empty" }).toEqual({ kind: "empty" });
  expect(() => write(html, tag, ["New"])).toThrow(why);
});

test.each(["data-bascik-build", "data-bascik-build-once"])(
  "a build script (%s) among the words is kept whole, and followed",
  (name) => {
    const script = `<script ${name}>\n  export default () => "<b>2</b>";\n</script>`;
    const html = `<p>\u00a9 ${script} Fern <b>Quill</b></p>`;
    const words = wordsIn(html, FILE, "page");
    const [at, b] = ["script", "b"].map((tag) => mark(html, tag));
    expect(words[mark(html, "p")]).toMatchObject({
      children: [at, `${FILE}:3:${"</script> Fern ".length + 1}`],
    });
    expect(words[at!]).toEqual({ kind: "script" });
    expect(b).toBeDefined();
  },
);

test("an icon with no text among the words is kept whole; a link that holds only a picture can be given words", () => {
  const html =
    '<p>Go <i class="icon"></i> <a href="/"><img src="x.png" /></a></p>';
  const words = wordsIn(html, FILE, "page");
  expect(words[mark(html, "p")]).toMatchObject({
    children: [mark(html, "i"), mark(html, "a")],
  });
  expect(words[mark(html, "i")]).toEqual({ kind: "empty" });
  const [i, a, img] = ["i", "a", "img"].map((tag) => mark(html, tag));
  expect(words[a!]).toEqual({ kind: "words", children: [img], runs: ["", ""] });
  expect(() => write(html, "p", ["Go ", { at: i!, pieces: ["x"] }])).toThrow(
    "not the ones that were there",
  );
  // Its words taken out and typed again, one save after the other.
  const link = (text: string) => [
    "Go ",
    { at: i! },
    " ",
    { at: a!, pieces: [{ at: img! }, text] },
  ];
  const named = write(html, "p", link(" home")).html;
  expect(named).toBe(html.replace("</a>", " home</a>"));
  expect(write(named, "p", link("")).html).toBe(html);
});

test("a picture or drawing among the words is kept whole; one never closed is not told from them", () => {
  const picture =
    '<picture><source srcset="x.webp" /><img src="x.png" /></picture>';
  const html = `<p>One ${picture} two</p>`;
  expect(wordsIn(html, FILE, "page")).toEqual({
    [mark(html, "p")]: {
      kind: "words",
      children: [mark(html, "picture")],
      runs: ["One ", " two"],
    },
  });
  expect(
    write(html, "p", ["1 ", { at: mark(html, "picture") }, " two"]).html,
  ).toBe(`<p>1 ${picture} two</p>`);
  for (const open of ["<svg>", "<picture>", "<site-icon>"])
    expect(wordsIn(`<p>One ${open} two</p>`, FILE, "page")).not.toHaveProperty([
      `${FILE}:1:1`,
    ]);
});

test("a link round bold words is a part of its sentence, though none of the words is its own", () => {
  const html = '<p>Go <a href="/"><b>home</b></a></p>';
  expect(wordsIn(html, FILE, "page")[mark(html, "a")]).toEqual({
    kind: "words",
    children: [mark(html, "b")],
    runs: ["", ""],
  });
});

test("the text round the elements in a sentence is said as it is drawn, with the file's white space and without comments", () => {
  const html =
    "<p>\n  R&amp;D &copy; <!-- x -->now\r\n  <b>and</b>&nbsp;then</p>";
  expect(wordsIn(html, FILE, "page")[mark(html, "p")]).toMatchObject({
    runs: ["\n  R&D © now\n  ", "\u00a0then"],
  });
});

test("in a component, words that show a prop or the tag's content are the tag's", () => {
  const html = `<article>
  <h2 data-bascik-prop-title>Untitled</h2>
  <p>By <span data-bascik-prop-author>someone</span></p>
  <div class="text">
    <div data-bascik-slot></div>
  </div>
  <footer><small>Signed</small></footer>
</article>
`;
  const words = wordsIn(html, COMPONENT, "component");
  const at = (tag: string, nth = 0) => words[mark(html, tag, nth, COMPONENT)];
  expect(at("h2")).toEqual({ kind: "prop", name: "title" });
  expect(at("span")).toEqual({ kind: "prop", name: "author" });
  // Its own words, with the author's kept whole.
  expect(at("p")).toEqual({
    kind: "words",
    children: [mark(html, "span", 0, COMPONENT)],
    runs: ["By ", ""],
  });
  expect(at("div")).toEqual({ kind: "slot" });
  expect(at("div", 1)).toBeUndefined();
  expect(at("small")).toEqual({
    kind: "words",
    children: [],
    runs: ["Signed"],
  });
  // The root stays, and shows the content itself.
  expect(
    wordsIn("<button data-bascik-slot>Go</button>", "x.html", "component"),
  ).toEqual({ "x.html:1:1": { kind: "slot" } });
  // On a page the attribute means nothing: the words are the page's.
  expect(wordsIn(html, FILE, "page")[mark(html, "h2")]).toEqual({
    kind: "words",
    children: [],
    runs: ["Untitled"],
  });
});

test("a component's tag says its props, and whether there are words between its tags", () => {
  const tag = (content: string, props = "") => {
    const html = `<book-card${props}>${content}</book-card>`;
    return wordsIn(html, FILE, "page")[mark(html, "book-card")];
  };
  expect(tag("A <b>good</b> one", ' data-bascik-prop-title="x"')).toEqual({
    kind: "tag",
    name: "book-card",
    props: ["title"],
    passes: [],
    children: [`${FILE}:1:41`],
    runs: ["A ", " one"],
  });
  expect(tag("")).toMatchObject({ props: [], children: [] });
  expect(tag("<p>One</p>")).toMatchObject({ children: null });
  expect(tag('One <b data-bascik-slot="x">two</b>')).toMatchObject({
    children: null,
  });
  expect(wordsIn("<book-card />", FILE, "page")).toMatchObject({
    [`${FILE}:1:1`]: { kind: "tag", props: [], children: null },
  });
});

test("a named slot's words are in the element that fills it, on the tag's page", () => {
  const card = `<article>
  <header><div data-bascik-slot="Label"></div></header>
  <div>Shown: <i data-bascik-slot="label"></i></div>
</article>`;
  const words = wordsIn(card, COMPONENT, "component");
  expect(words[mark(card, "header", 0, COMPONENT)]).toEqual({
    kind: "slot",
    name: "label",
  });
  // A place to fill has no words of its own.
  expect(words[mark(card, "div", 0, COMPONENT)]).toBeUndefined();
  for (const content of ["New", ""]) {
    const page = `<tab-card><b data-bascik-slot="label">Old</b><div data-bascik-slot="Label">${content}</div><p>One</p></tab-card>`;
    const used = wordsIn(page, FILE, "page");
    // The last one counts. Emptied, it can be given new words.
    const fill = mark(page, "div");
    expect(used[mark(page, "tab-card")]).toMatchObject({
      children: null,
      slots: { label: fill },
    });
    expect(used[fill]).toEqual({
      kind: "words",
      children: [],
      runs: [content],
    });
  }
});

/* ---- What is written ---- */

test("with no words left and a line left there: where the link stands, the space a bold leaves, and a prop", () => {
  const how = { asWritten: true };
  // What stood before the link went too: the link first, then the line.
  const heading = '<h2><img src="1" />\n<a href="/">One</a></h2>';
  expect(write(heading, "h2", ["\n"], how).html).toBe(
    '<h2><a href="/"></a>\n</h2>',
  );
  // The line left in a bold that goes is a space where it was.
  expect(write("<p>One<b>two\nthree</b>four</p>", "b", ["\n"], how).html).toBe(
    "<p>One four</p>",
  );
  // As many lines as the file had, in a link and in a prop.
  expect(write("<h2><a>One\ntwo</a></h2>", "a", ["\n"], how).html).toBe(
    "<h2><a>\n</a></h2>",
  );
  const card = '<book-card data-bascik-prop-title="One\ntwo" />';
  expect(write(card, "book-card", ["\n"], { prop: "title", ...how }).html).toBe(
    card.replace("One\ntwo", "\n"),
  );
});

/** A page's paragraph with one content, then with new words. */
const paragraph = (
  content: string,
  pieces: (html: string) => Piece[],
  more: Omit<NewWords, "pieces"> = {},
) => {
  const html = `<main>\n  <p>${content}</p>\n</main>\n`;
  const after = write(html, "p", pieces(html), more).html;
  expect(after.startsWith("<main>\n  <p>")).toBe(true);
  expect(after.endsWith("</p>\n</main>\n")).toBe(true);
  return after.slice("<main>\n  <p>".length, -"</p>\n</main>\n".length);
};

test.each([
  ["a word", "One two three", "One 2 three", "One 2 three"],
  ["a word, the rest by name", "&copy; Books", "© Shelf", "&copy; Shelf"],
  ["after a name", "One &copy;", "One © 2026", "One &copy; 2026"],
  ["a name itself", "One &copy; two", "One c two", "One c two"],
  ["a name with no ;", "One &copy two", "One © 2", "One &copy 2"],
  ["a number", "&#169;&#xA9; a", "©© b", "&#169;&#xA9; b"],
  [
    "a formatter's lines",
    "\n    One\n    two\n  ",
    "One\u0020two three",
    "\n    One\n    two three\n  ",
  ],
  ["all of it, on its line", "\n    One\n  ", "Two", "\n    Two\n  "],
  ["a word from the middle", "One big shelf", "One  shelf", "One shelf"],
  ["the first word", "One two", " two", "two"],
  ["the last word", "One two", "One ", "One"],
  ["spaces at the ends", "One", "  One  two ", "One two"],
  [
    "markup typed",
    "One",
    "<b>One</b> &amp;",
    "&lt;b&gt;One&lt;/b&gt; &amp;amp;",
  ],
  ["a script typed", "x", "</p><script>1", "&lt;/p&gt;&lt;script&gt;1"],
  ["replacement tokens", "a $& b", "a $& $1 $$ $` $' b", "a $& $1 $$ $` $' b"],
  ["a line break", "One two", "One\ntwo", "One<br />two"],
  ["a character no file can hold", "One", "O\0ne two", "One two"],
  ["Windows' line break", "One", "One\r\ntwo", "One<br />two"],
  ["a space that does not break", "One", "One\u00a0two", "One&nbsp;two"],
  ["emoji that share a half", "Hi 😀", "Hi 😁", "Hi 😁"],
  ["a joined emoji", "Hi 👩‍👩‍👧 x", "Hi 👩‍👧 x", "Hi 👩‍👧 x"],
  ["right to left", "שלום &amp; עולם", "שלום & ספר", "שלום &amp; ספר"],
  ["after a comment", "One <!-- a --> two", "One 2", "One <!-- a -->2"],
  ["across a comment", "One<!-- a --> two", "Three", "Three<!-- a -->"],
  // Kept, the `&` would name a character and the `<` open a tag.
  ["joined to an &", "R & copy;", "R &copy;", "R &amp;copy;"],
  ["typed after an &", "R &", "R &lt;", "R &amp;lt;"],
  ["typed after a half name", "&cop", "&copy;", "&amp;copy;"],
  ["typed after &#", "a &#", "a &#169;", "a &amp;#169;"],
  ["joined to a <", "1 < b", "1 <b", "1 &lt;b"],
])("%s: only what changed is written", (_, before, typed, after) => {
  expect(paragraph(before, () => [typed])).toBe(after);
});

test("words that did not change leave the file as it is", () => {
  const html =
    "<p>\n  &copy; One\n  <a href='/x' >two  &amp;\n three</a>, R & D <!-- x --><br>\n four\n</p>";
  const at = (tag: string) => mark(html, tag);
  expect(
    write(html, "p", [
      "© One ",
      { at: at("a"), pieces: ["two & three"] },
      ", R & D",
      { at: at("br") },
      "four",
    ]).html,
  ).toBe(html);
});

test("a link among the words keeps its tag, with new words or as it is", () => {
  const content =
    "Read <a class=\"x\"  href='/a?b&amp;c'>the &mdash; rules</a> now";
  const link = (html: string) => mark(html, "a");
  expect(
    paragraph(content, (html) => ["See ", { at: link(html) }, " today"]),
  ).toBe("See <a class=\"x\"  href='/a?b&amp;c'>the &mdash; rules</a> today");
  expect(
    paragraph(content, (html) => [
      "Read ",
      { at: link(html), pieces: ["the — law"] },
      " now",
    ]),
  ).toBe("Read <a class=\"x\"  href='/a?b&amp;c'>the &mdash; law</a> now");
});

test.each([
  ["an id", '<span id="count">0</span>', true],
  ["a data- attribute", "<b data-count>0</b>", true],
  ["a link with an id", '<a id="cart" href="/cart">0</a>', true],
  ["a time", "<time>0</time>", true],
  ["a value", '<data value="0">0</data>', true],
  ["a class", '<span class="soft">0</span>', false],
  ["a test's hook", '<span data-testid="count">0</span>', false],
  [
    "one that Bascik takes out",
    '<a href="/" data-bascik-attr-href="to">0</a>',
    false,
  ],
])(
  "%s: whether the element stays in a sentence that is typed over",
  (_, element, isWhole) => {
    const html = `<p>Cart ${element}</p>`;
    const [tag] = /\w+/.exec(element)!;
    const at = mark(html, tag!);
    const words = wordsIn(html, FILE, "page")[at]!;
    expect("whole" in words && words.whole === true).toBe(isWhole);
    // Emptied by itself: only plain formatting goes.
    const emptied = element.replace(">0<", "><");
    expect(write(html, tag!, []).html).toBe(
      isWhole ? `<p>Cart ${emptied}</p>` : "<p>Cart</p>",
    );
    // Whatever goes round it, also when it is all that is left.
    if (!isWhole) return;
    expect(write(html, "p", [{ at }]).html).toBe(`<p>${element}</p>`);
    const alone = `<p>${element}</p>`;
    expect(write(alone, tag!, []).html).toBe(`<p>${emptied}</p>`);
  },
);

test("words typed beside one the page keeps whole are saved over the ones it was drawn with, and beside a quick change", () => {
  const drawn = '<p>Cart <span class="count">0</span> of books</p>';
  const at = mark(drawn, "span");
  const typed = (words: string): Piece[] => [`${words} `, { at }, " of books"];
  const how = { from: typed("Cart"), was: ["Cart  of books"] };
  expect(write(drawn, "p", typed("Basket"), how).html).toBe(
    drawn.replace("Cart", "Basket"),
  );
  // A change before it, at the other end, is in the file already.
  const now = drawn.replace("of books", "of maps");
  expect(write(now, "p", typed("Basket"), how).html).toBe(
    now.replace("Cart", "Basket"),
  );
});

test.each([
  ["an id", '<strong id="total"></strong>', true],
  ["an id, and a space in it", '<strong id="kg"> </strong>', true],
  ["an id, and a comment in it", '<b id="kg"><!-- filled --></b>', true],
  ["a data- attribute", "<b data-count></b>", true],
  ["a time", "<time></time>", true],
  ["an icon's class", '<i class="icon-star"></i>', false],
  ["a test's hook", '<i data-testid="star"></i>', false],
])(
  "%s: whether an element with nothing in it stays is said to the page",
  (_, element, isWhole) => {
    const [tag] = /\w+/.exec(element)!;
    // By itself, and in a bold or the like of its own.
    for (const html of [
      `<p>Total ${element} books</p>`,
      `<p>Total <span class="x">${element}</span> books</p>`,
    ])
      expect(wordsIn(html, FILE, "page")[mark(html, tag!)]).toEqual({
        kind: "empty",
        ...(isWhole && { whole: true }),
      });
  },
);

test("an empty element that shows a prop is said to be the prop's", () => {
  const html = '<p>By <b id="who" data-bascik-prop-author></b></p>';
  expect(wordsIn(html, FILE, "component")[mark(html, "b")]).toEqual({
    kind: "prop",
    name: "author",
  });
});

test("words right beside one the page keeps whole are saved beside a quick change after it", () => {
  const drawn = '<p>Cart<span class="count">0</span> of books</p>';
  const at = mark(drawn, "span");
  const typed = (words: string): Piece[] => [words, { at }, " of books"];
  const how = { from: typed("Cart"), was: ["Cart of books"] };
  const now = drawn.replace("of books", "of maps");
  expect(write(now, "p", typed("Shop"), how).html).toBe(
    now.replace("Cart", "Shop"),
  );
});

test("a link with no words left goes with its tag, whichever way it was emptied", () => {
  const html = '<p>Read <a href="/x"><b>this</b></a> now</p>';
  const gone = "<p>Read now</p>";
  const a = mark(html, "a");
  // Left out, emptied in its sentence, and with the line a browser leaves.
  expect(write(html, "p", ["Read  now"]).html).toBe(gone);
  for (const left of ["", " ", "\n"])
    expect(
      write(html, "p", ["Read ", { at: a, pieces: [left] }, " now"]).html,
    ).toBe(gone);
  // Typed in on its own: the link round the bold is empty then too.
  for (const tag of ["a", "b"]) {
    const { html: after, start, starts } = write(html, tag, [""]);
    expect(after).toBe(gone);
    expect(start).toBeNull();
    expect(starts).toEqual([]);
  }
  // The end of a sentence has no space left over.
  expect(write("<p>Read <a>this</a></p>", "a", [""]).html).toBe("<p>Read</p>");
  // A bold with all the words of its text: that is empty, and typed in again.
  const { html: empty } = write("<h2><!-- x --><b>Hours</b></h2>", "b", [""]);
  expect(empty).toBe("<h2><!-- x --></h2>");
  expect(write(empty, "h2", ["New"]).html).toBe("<h2><!-- x -->New</h2>");
  // In no text: the link stays.
  const menu = '<nav><a href="/">Home</a></nav>';
  expect(write(menu, "a", [""]).html).toBe('<nav><a href="/"></a></nav>');
});

const drawnEnds = [
  ["both ends", "one<b> two </b>three"],
  ["its start", "one<b> two</b>three"],
  ["its end", "one<b>two </b>three"],
  ["its end, in the file twice", "one<b>two </b>\n  three"],
  ["a line break", "one<b><br />two</b>three"],
  ["a bold in it", "one<b><i> two </i></b>three"],
  ["both ends, as &nbsp;", "one<b>&nbsp;two&nbsp;</b>three"],
  ["its start, as &nbsp;", "one<b>&nbsp;two</b>three"],
];
test.each(drawnEnds)(
  "emptying a bold that held the space at %s keeps one space",
  (_, content) => {
    const html = `<p>${content}</p>`;
    const at = mark(html, "b");
    // By itself, and in its sentence.
    for (const after of [
      write(html, "b", [""]).html,
      write(html, "p", ["one", { at, pieces: [""] }, "three"]).html,
    ])
      expect(after.replace(/\s+/g, " ")).toBe("<p>one three</p>");
  },
);

test("a space is left only where it keeps two words apart, and only one", () => {
  for (const [content, after] of [
    ["one<b>two</b>three", "onethree"],
    ["one <b>two </b>three", "one three"],
    ["one<b> two</b> three", "one three"],
    ["one&nbsp;<b>&nbsp;two</b>three", "one&nbsp;three"],
    ["<b>two </b>three", "three"],
    ["one<b> two</b>", "one"],
    ["one<b> two </b><br>three", "one<br>three"],
  ])
    expect(write(`<p>${content}</p>`, "b", [""]).html).toBe(`<p>${after}</p>`);
  expect(
    write("<p>one<b> two </b><i> three </i>four</p>", "p", [
      "one",
      { at: `${FILE}:1:7`, pieces: [] },
      { at: `${FILE}:1:19`, pieces: [] },
      "four",
    ]).html,
  ).toBe("<p>one four</p>");
  // In a pre too, where a line it held is a line.
  expect(write("<pre>a<b> b </b>c</pre>", "b", [""]).html).toBe(
    "<pre>a c</pre>",
  );
  expect(write("<pre>a <b> b </b>c</pre>", "b", [""]).html).toBe(
    "<pre>a c</pre>",
  );
  expect(write("<pre>a<b>\nb </b>c</pre>", "b", [""]).html).toBe(
    "<pre>a\nc</pre>",
  );
});

test("a bold typed in by itself keeps a space typed at its end, as its sentence draws it", () => {
  const typed = (content: string, text: string) =>
    write(`<p>${content}</p>`, "b", [text]).html.slice(3, -4);
  expect(typed("one <b>two</b>three", "two ")).toBe("one <b>two </b>three");
  expect(typed("one<b>two</b> three", " two")).toBe("one<b> two</b> three");
  // Not one that no one would see: at the end of the text, or after another.
  expect(typed("one <b>two</b>", "2 ")).toBe("one <b>2</b>");
  expect(typed("one <b>two</b>", " 2")).toBe("one <b>2</b>");
  // One in the file beside it, not drawn until now, stays as it is written.
  expect(typed("one <b>two </b>\n  three", "2")).toBe("one <b>2</b>\n  three");
  // What is round it keeps its exact source.
  const round = "&copy; one <!-- x -->\n  <b>two</b>  and\n three";
  expect(typed(round, "2")).toBe(round.replace("two", "2"));
});

test("where a part starts is told when what is before it changed too", () => {
  const { html, start } = write("<p>one <b>two</b></p>", "b", ["\ntwo"]);
  expect(html).toBe("<p>one<b><br />two</b></p>");
  expect(start).toBe(html.indexOf("<b>"));
});

test.each([
  ["a menu item", '<li><a href="/about">', "About", "</a></li>"],
  ["a heading", '<h2>\n  <a href="/about">', "About", "</a>\n</h2>"],
  [
    "a heading with an icon",
    '<h2><img src="i.svg" alt="" /> <a href="/about">',
    "About",
    "</a></h2>",
  ],
  ["a bold link", '<li><b><a href="/about">', "About", "</a></b></li>"],
  ["a button's tag", '<buy-button><a href="/x">', "Buy", "</a></buy-button>"],
])(
  "the only link of %s stays with its address when emptied, and takes the next words",
  (_, before, words, after) => {
    const html = before + words + after;
    const text = /^<([\w-]+)/.exec(html)![1]!;
    const empty = before + after;
    const icon = html.includes("<img") ? [{ at: mark(html, "img") }, " "] : [];
    const link = { at: mark(html, "a") };
    const bold = html.includes("<b>");
    const inLink = (pieces: Piece[]) =>
      bold
        ? { at: mark(html, "b"), pieces: [{ ...link, pieces }] }
        : { ...link, pieces };
    // Emptied by itself, in its text, or with the link left out of that.
    expect(write(html, "a", [""]).html).toBe(empty);
    expect(write(html, "a", ["\n"]).start).toBe(html.indexOf("<a"));
    for (const left of [[inLink([""])], [""], ["\n"], []])
      expect(write(html, text, [...icon, ...left]).html).toBe(empty);
    // The page may type there again, in the link or in the text round it.
    const read = wordsIn(empty, FILE, "page");
    expect(read[mark(empty, "a")]).toEqual({
      kind: "words",
      children: [],
      runs: [""],
    });
    expect(write(empty, "a", ["New"]).html).toBe(before + "New" + after);
    for (const typed of [
      [inLink(["New"])],
      ["New"],
      ["New", inLink([""])],
      ["Ne", inLink([""]), "w"],
      [inLink([]), " New"],
      // With the line a browser leaves in the emptied link.
      [inLink(["\n"]), "New"],
      ["New", inLink(["\n"])],
    ])
      expect(write(empty, text, [...icon, ...typed]).html).toBe(
        before + "New" + after,
      );
  },
);

test("the spaces round an only link stay when it is emptied", () => {
  const html = '<h2><img src="1" /> <a href="/">Read</a> <img src="2" /></h2>';
  expect(write(html, "a", [""]).html).toBe(html.replace("Read", ""));
});

test.each([
  ["a picture", '<img src="2" />', "img"],
  ["a component", "<x-icon></x-icon>", "x-icon"],
])(
  "words typed over an only link keep the space to %s after it",
  (_, icon, tag) => {
    for (const [open, close] of [
      ['<a href="/x">', "</a>"],
      ['<b><a href="/x">', "</a></b>"],
    ]) {
      for (const words of ["Read more", ""]) {
        const html = `<h2>${open}${words}${close} ${icon}</h2>`;
        const at = { at: mark(html, tag) };
        const link = open!.startsWith("<b>")
          ? {
              at: mark(html, "b"),
              pieces: [{ at: mark(html, "a"), pieces: [] }],
            }
          : { at: mark(html, "a"), pieces: [] };
        const h2 = (pieces: Piece[]) => write(html, "h2", pieces).html;
        const after = (text: string) =>
          `<h2>${open}${text}${close} ${icon}</h2>`;
        expect(h2(["Read all ", at])).toBe(after("Read all"));
        expect(h2(["Read all ", link, at])).toBe(after("Read all"));
        expect(h2([link, "Read all ", at])).toBe(after("Read all"));
        expect(h2([" ", at])).toBe(after(""));
        // Typed after it: the words go to the link, which stays where it is.
        expect(h2([link, " ", at, " New"])).toBe(after("New"));
        expect(h2(["Read ", at, " all"])).toBe(after("Read all"));
      }
    }
  },
);

test("words typed over an only link between two pictures keep both spaces", () => {
  const html = '<h2><img src="1" /> <a href="/">Read</a> <img src="2" /></h2>';
  const [one, two] = [0, 1].map((nth) => ({ at: mark(html, "img", nth) }));
  expect(write(html, "h2", [one!, " New ", two!]).html).toBe(
    html.replace("Read", "New"),
  );
});

test("where spaces are drawn as written, each round an only link stays as typed", () => {
  const html = '<h2>  <a href="/">b</a></h2>';
  const link = { at: mark(html, "a"), pieces: [""] };
  const how = { asWritten: true };
  expect(write(html, "h2", ["  ", link, "New \n  "], how).html).toBe(
    '<h2>  <a href="/">New</a> \n  </h2>',
  );
  // With no words left, spaces stay and a line the file had not goes.
  expect(write(html, "h2", ["  \n", link, ""], how).html).toBe(
    '<h2>  <a href="/"></a></h2>',
  );
});

/** The marks of a file's link, picture and bold. */
const parts = (html: string) => {
  const at = (tag: string, nth = 0) =>
    find(html, tag, nth) ? mark(html, tag, nth) : "";
  return {
    a: at("a"),
    b: at("b"),
    img: at("img"),
    img2: at("img", 1),
    card: at("book-card"),
  };
};
type Parts = ReturnType<typeof parts>;
const ITEM = '<li><a href="/x">About</a></li>';
const ICON = '<h2><a href="/x">About</a> <img></h2>';
const BADGE = '<li><a href="/x">About <book-card>new</book-card></a></li>';
const BADGE_FIRST =
  '<li><a href="/x"><book-card>new</book-card> About</a></li>';
const LINE = ["\n"];
/** Each by name: the file, the element asked for, the new words, and the file
 * then. `BR` is a line break somebody typed. */
const LEFT_LINES: [string, string, string, (at: Parts) => Piece[], string][] = [
  [
    "in a link, words typed after it",
    ITEM,
    "li",
    ({ a }) => [{ at: a, pieces: LINE }, "New"],
    '<li><a href="/x">New</a></li>',
  ],
  [
    "in a link, words typed before it",
    ITEM,
    "li",
    ({ a }) => ["New", { at: a, pieces: LINE }],
    '<li><a href="/x">New</a></li>',
  ],
  ["in a link by itself", ITEM, "a", () => LINE, '<li><a href="/x"></a></li>'],
  [
    "in a link beside a picture",
    ICON,
    "a",
    () => LINE,
    '<h2><a href="/x"></a> <img></h2>',
  ],
  [
    "in a link in its text, beside a picture",
    ICON,
    "h2",
    ({ a, img }) => [{ at: a, pieces: LINE }, " ", { at: img }],
    '<h2><a href="/x"></a> <img></h2>',
  ],
  ["in the whole text", ITEM, "li", () => LINE, '<li><a href="/x"></a></li>'],
  [
    "twice in the whole text",
    ITEM,
    "li",
    () => ["\n", "\n"],
    '<li><a href="/x"></a></li>',
  ],
  [
    "in the text and in its link",
    ITEM,
    "li",
    ({ a }) => ["\n", { at: a, pieces: LINE }, "\n"],
    '<li><a href="/x"></a></li>',
  ],
  ["in a text with no link", "<p>One</p>", "p", () => LINE, "<p></p>"],
  [
    "after a picture",
    "<h2><img> About</h2>",
    "h2",
    ({ img }) => [{ at: img }, "\n"],
    "<h2><img></h2>",
  ],
  [
    "between two pictures",
    "<p><img> <img></p>",
    "p",
    ({ img, img2 }) => [{ at: img }, "\n", { at: img2 }],
    "<p><img><img></p>",
  ],
  [
    "in a bold of a sentence",
    "<p>One <b>two</b> three</p>",
    "p",
    ({ b }) => ["One", { at: b, pieces: LINE }, "three"],
    "<p>Onethree</p>",
  ],
  [
    "in a bold by itself",
    "<p>One <b>two</b>.</p>",
    "b",
    () => LINE,
    "<p>One .</p>",
  ],
  [
    "none: a line typed after words",
    ITEM,
    "a",
    () => ["New\none"],
    '<li><a href="/x">NewBRone</a></li>',
  ],
  [
    "none: a line typed between a word and a bold",
    "<p>One <b>two</b></p>",
    "p",
    ({ b }) => ["One", "\n", { at: b }],
    "<p>OneBR<b>two</b></p>",
  ],
  [
    "before a card, whose words are its own",
    "<p>By <book-card>Ada</book-card></p>",
    "p",
    ({ card }) => ["\n", { at: card }],
    "<p><book-card>Ada</book-card></p>",
  ],
  [
    "before a card in a bold",
    "<p>By <b><book-card>Ada</book-card></b></p>",
    "p",
    ({ b, card }) => ["\n", { at: b, pieces: [{ at: card }] }],
    "<p><b><book-card>Ada</book-card></b></p>",
  ],
  [
    "none: a line typed between a link and a picture",
    ICON,
    "h2",
    ({ a, img }) => ["New", { at: a, pieces: [] }, "\n", { at: img }],
    '<h2><a href="/x">New</a>BR<img></h2>',
  ],
];
for (const asWritten of [false, true]) {
  test.each(LEFT_LINES)(
    `the line a browser leaves is not written (asWritten: ${asWritten}): %s`,
    (_, html, tag, pieces, after) => {
      expect(write(html, tag, pieces(parts(html)), { asWritten }).html).toBe(
        after.replace("BR", asWritten ? "\n" : "<br />"),
      );
    },
  );
}

for (const asWritten of [false, true]) {
  test.each<[string, string, (at: Parts) => Piece[], string]>([
    [
      "typed before it",
      BADGE,
      ({ a, card }) => ["Team", { at: a, pieces: [{ at: card }] }],
      '<li><a href="/x">Team<book-card>new</book-card></a></li>',
    ],
    [
      "typed after it",
      BADGE_FIRST,
      ({ a, card }) => [{ at: a, pieces: [{ at: card }] }, "Team"],
      '<li><a href="/x"><book-card>new</book-card>Team</a></li>',
    ],
  ])(
    `words typed over those beside a component in an only link stay in the link (asWritten: ${asWritten}): %s`,
    (_, html, pieces, after) => {
      expect(write(html, "li", pieces(parts(html)), { asWritten }).html).toBe(
        after,
      );
    },
  );
}

test("a prop drawn as written does not keep the line a browser leaves", () => {
  const html = '<book-card data-bascik-prop-title="One" />';
  const typed = (text: string) =>
    write(html, "book-card", [text], { prop: "title", asWritten: true }).html;
  expect(typed("\n")).toBe(html.replace("One", ""));
  expect(typed("One\ntwo")).toBe(html.replace("One", "One\ntwo"));
  // One that was only a line, sent back as it was.
  const line = html.replace("One", "\n");
  expect(
    write(line, "book-card", ["\n"], { prop: "title", asWritten: true }).html,
  ).toBe(line);
});

test("a line the file had stays where the words round it are taken out", () => {
  const html = '<h2>\n  <a href="/x">About</a>\n</h2>';
  const link = { at: mark(html, "a"), pieces: ["\n"] };
  expect(
    write(html, "h2", ["\n  ", link, "\n"], { asWritten: true }).html,
  ).toBe(html.replace("About", ""));
  const pre = "<pre><img>\n<img> Books</pre>";
  const [one, two] = [0, 1].map((nth) => ({ at: mark(pre, "img", nth) }));
  expect(write(pre, "pre", [one!, "\n", two!, "\n"]).html).toBe(
    "<pre><img>\n<img></pre>",
  );
  // The lines on both sides of a bold that went, on the page before.
  const bold = "<p><img>\n<b>x</b>\n<img></p>";
  const [first, second] = [0, 1].map((nth) => ({ at: mark(bold, "img", nth) }));
  expect(
    write(bold, "p", [first!, "\n\n", second!], { asWritten: true }).html,
  ).toBe("<p><img>\n\n<img></p>");
  // And after the last picture.
  const end = "<p><img>\n<b>x</b>\n</p>";
  expect(
    write(end, "p", [{ at: mark(end, "img") }, "\n\n"], { asWritten: true })
      .html,
  ).toBe("<p><img>\n\n</p>");
  // One in a bold with no words left keeps the words round it apart.
  const inner = "<pre>a<b><i>x</i>\n<i>y</i></b>c</pre>";
  const [x, y] = [0, 1].map((nth) => ({
    at: mark(inner, "i", nth),
    pieces: [],
  }));
  expect(write(inner, "b", [x!, "\n", y!]).html).toBe("<pre>a c</pre>");
});

test("with no words left, each stretch keeps as many lines as it had in the file", () => {
  const typed = (html: string, pieces: (at: Parts) => Piece[]) =>
    write(html, html.startsWith("<h2") ? "h2" : "p", pieces(parts(html)), {
      asWritten: true,
    }).html;
  expect(
    typed("<p><img>\nBooks\n<img></p>", ({ img, img2 }) => [
      { at: img },
      "\n\n",
      { at: img2 },
    ]),
  ).toBe("<p><img>\n\n<img></p>");
  expect(
    typed("<p>\n  <img>\n  Our books\n  <img>\n</p>", ({ img, img2 }) => [
      "\n  ",
      { at: img },
      "\n  \n  ",
      { at: img2 },
      "\n",
    ]),
  ).toBe("<p>\n  <img>\n  \n  <img>\n</p>");
  const before = "<p>Books\n<img></p>";
  expect(typed(before, ({ img }) => ["\n", { at: img }])).toBe(
    "<p>\n<img></p>",
  );
  // One more is the browser's.
  expect(typed(before, ({ img }) => ["\n\n", { at: img }])).toBe(
    "<p>\n<img></p>",
  );
});

test.each([
  ["before it", "<h2>\n<a>One</a></h2>", ["\n"]],
  ["after it", "<h2><a>One</a>\n</h2>", ["\n"]],
  ["on both sides", "<h2>\n <a>One</a>\n</h2>", ["\n \n"]],
  ["in a bold", "<h2><b>\n<a>One</a></b></h2>", ["\n"]],
])(
  "the lines beside an only link that was taken out stay where they were: %s",
  (_, html, pieces) => {
    const isInBold = html.includes("<b>");
    expect(
      write(html, isInBold ? "b" : "h2", pieces, { asWritten: true }).html,
    ).toBe(html.replace("One", ""));
  },
);

test("an only link taken out with the picture before it keeps its space from the next", () => {
  const html = "<h2><img> <a>One</a> <img></h2>";
  expect(write(html, "h2", [" ", { at: mark(html, "img", 1) }]).html).toBe(
    "<h2><a></a> <img></h2>",
  );
  expect(write(html, "h2", [{ at: mark(html, "img") }, " "]).html).toBe(
    "<h2><img> <a></a></h2>",
  );
});

test("the line a browser leaves in a bold that already went is not a space", () => {
  const html = "<p>onethree</p>";
  const pieces = (left: string) => [
    "one",
    { at: "gone", pieces: [left] },
    "three",
  ];
  for (const asWritten of [false, true])
    for (const [left, after] of [
      ["\n", html],
      [" ", "<p>one three</p>"],
    ])
      expect(
        setWords(
          html,
          "page",
          0,
          { pieces: pieces(left!), asWritten },
          () => null,
        ).html,
      ).toBe(after);
});

test("words typed beside an only link go to that side of the picture in it", () => {
  const html = '<li><a href="/">Read <img src="1" /></a></li>';
  const link = {
    at: mark(html, "a"),
    pieces: [{ at: mark(html, "img") }],
  };
  expect(write(html, "li", ["New ", link]).html).toBe(
    html.replace("Read", "New"),
  );
  expect(write(html, "li", [link, " New"]).html).toBe(
    '<li><a href="/"><img src="1" /> New</a></li>',
  );
});

test("words typed beside a link with only a picture stay beside it", () => {
  const html = '<li><a href="/"><img src="x.png" /></a></li>';
  const link = { at: mark(html, "a") };
  expect(write(html, "li", [link, " Home"]).html).toBe(
    html.replace("</li>", " Home</li>"),
  );
});

test("a bold in an only link goes, and the link stays", () => {
  const html = '<li><!-- x --><a href="/"><b>Home</b></a></li>';
  const { html: empty, start } = write(html, "b", [""]);
  expect(empty).toBe('<li><!-- x --><a href="/"></a></li>');
  expect(start).toBeNull();
});

test("a link emptied beside other words goes; one that never had words stays", () => {
  // The other words can be another link's, or a prop's.
  expect(
    write('<li><a href="/1">One</a>, <a href="/2">Two</a></li>', "a", [""])
      .html,
  ).toBe('<li>, <a href="/2">Two</a></li>');
  expect(
    write(
      '<p><b data-bascik-prop-by>x</b> <a href="/1">One</a></p>',
      "a",
      [""],
      { kind: "component" },
    ).html,
  ).toBe("<p><b data-bascik-prop-by>x</b></p>");
  expect(
    write(
      '<p><a href="/1">One</a> <b data-bascik-prop-by>x</b></p>',
      "a",
      [""],
      { kind: "component" },
    ).html,
  ).toBe("<p><b data-bascik-prop-by>x</b></p>");
  const two = '<li><a href="/1"></a><a href="/2"></a></li>';
  expect(write(two, "a", ["One"]).html).toBe(two.replace('1">', '1">One'));
  const html = '<h2>Hours <a class="anchor" href="#hours"></a></h2>';
  expect(wordsIn(html, FILE, "page")[mark(html, "a")]).toEqual({
    kind: "empty",
  });
  expect(write(html, "h2", ["Times ", { at: mark(html, "a") }]).html).toBe(
    html.replace("Hours", "Times"),
  );
});

test("a card among the words that holds more than words is kept whole", () => {
  const html = "<p>By <book-card>x <div>Ada</div></book-card></p>";
  const words = wordsIn(html, FILE, "page");
  expect(words[mark(html, "book-card")]).toMatchObject({ children: null });
  expect(() => write(html, "book-card", ["y"])).toThrow("more than words");
});

test("a component's tag left without words stays, with its props, and takes new ones", () => {
  const card = (words: string) =>
    `<star-rating data-bascik-prop-stars="4">${words}</star-rating>`;
  for (const [before, after] of [
    ["<p>Rated ", " by readers</p>"],
    ["<li>", "</li>"],
    ["<h2>", " <b>x</b></h2>"],
  ]) {
    const html = before + card("four stars") + after;
    const { html: empty } = write(html, "star-rating", [""]);
    expect(empty).toBe(before + card("") + after);
    expect(write(empty, "star-rating", ["five"]).html).toBe(
      before + card("five") + after,
    );
  }
  // Nor does emptying a bold in one take it.
  const html = `<p>Rated ${card("<b>four</b>")}</p>`;
  expect(write(html, "b", [""]).html).toBe(`<p>Rated ${card("")}</p>`);
});

test.each([
  ["a picture", "h2", "Read", '<img src="x.png" />', "img"],
  ["a link", "li", "Read", '<a href="/">this</a>', "a"],
  ["a bold", "blockquote", "Read", "<b>this</b>", "b"],
  ["a picture", "buy-button", "Buy", '<img src="x.png" />', "img"],
  ["a component", "figcaption", "Read", "<site-icon />", "site-icon"],
  ["a prop's words", "p", "By", "<span data-bascik-prop-x>it</span>", "span"],
])(
  "a text left with only %s among its words takes words again",
  (_, tag, words, part, inner) => {
    const kind = "component";
    const html = `<${tag}>${words} ${part}</${tag}>`;
    const kept = { at: mark(html, inner) };
    const bare = write(html, tag, [kept], { kind }).html;
    expect(bare).toBe(`<${tag}>${part}</${tag}>`);
    expect(wordsIn(bare, FILE, kind)[mark(bare, tag)]).toMatchObject({
      children: [mark(bare, inner)],
    });
    const typed = ["See ", { at: mark(bare, inner) }];
    expect(write(bare, tag, typed, { kind }).html).toBe(
      `<${tag}>See ${part}</${tag}>`,
    );
  },
);

test("a text with no words left is empty, and takes new ones", () => {
  for (const left of [[], [""], ["\n"], [" \u00a0"]]) {
    const { html } = write("<main><p>\n  One\n</p></main>", "p", left);
    expect(html).toBe("<main><p></p></main>");
    expect(write(html, "p", ["Two"]).html).toBe("<main><p>Two</p></main>");
  }
  // A picture among them is not words, and stays.
  const html = '<p>One <img src="x.png" /></p>';
  expect(write(html, "p", ["", { at: mark(html, "img") }]).html).toBe(
    '<p><img src="x.png" /></p>',
  );
});

test("a pre keeps every space and line as typed, and its other lines as they are", () => {
  const html = "<pre>\n  a &copy;\n\n    b\n</pre>";
  expect(write(html, "pre", ["  a ©\n\n    b  c\n"]).html).toBe(
    "<pre>\n  a &copy;\n\n    b  c\n</pre>",
  );
  // The first line break after <pre> is not drawn, so a typed one needs it.
  expect(write("<pre>a</pre>", "pre", ["\na"]).html).toBe("<pre>\n\na</pre>");
  // Bold in it, and in a file with Windows' line breaks.
  const crlf = "<pre>a\r\n<b>b</b></pre>\r\n";
  expect(write(crlf, "b", ["b \nc"]).html).toBe(
    "<pre>a\r\n<b>b \r\nc</b></pre>\r\n",
  );
  // A style can draw any text as written; the page says so.
  expect(
    write("<p>a  b</p>", "p", ["a  c\nd "], { asWritten: true }).html,
  ).toBe("<p>a  c\nd </p>");
});

test("a space a browser did not draw is not drawn by a change beside it", () => {
  // The bold ends with the one drawn; without it the next would be.
  const html = "<p><b>a </b> c</p>";
  const b = mark(html, "b");
  expect(write(html, "p", [{ at: b, pieces: ["a"] }, "c"]).html).toBe(
    "<p><b>a</b>c</p>",
  );
});

test("words between a component's tags are written there, and its props stay", () => {
  const html =
    '<book-card data-bascik-prop-title="One">\n  Good\n</book-card>\n';
  expect(write(html, "book-card", ["Bad & <new>"]).html).toBe(
    '<book-card data-bascik-prop-title="One">\n  Bad &amp; &lt;new&gt;\n</book-card>\n',
  );
});

test.each([
  ['"One &mdash; two"', "One — 2", '"One &mdash; 2"'],
  ['"One"', 'The "One" & <b>', '"The &quot;One&quot; &amp; &lt;b>"'],
  ["'a < b'", "a < b <i", "'a < b &lt;i'"],
  // Not one letter changed: not one is written.
  ["Plain", "Plain", "Plain"],
  ["R&amp;D", "R&D", "R&amp;D"],
  ['" One  two "', "One two", '" One  two "'],
  [`'It&#39;s "so"'`, `It's "so" 'now'`, `'It&#39;s "so" &#39;now&#39;'`],
  ["Plain", 'Two "words"', '"Two &quot;words&quot;"'],
  ['"One"', "One\ntwo", '"One two"'],
  ['"One"', "", '""'],
  ['"One"', "One\u00a0two", '"One&nbsp;two"'],
  // Without its `;` Bascik draws a reference as it is written.
  ['"a &copy b"', "a &copy c", '"a &copy c"'],
  ['"a &cop"', "a &copy;", '"a &amp;copy;"'],
  ['"a $& b"', "a $& $1", '"a $& $1"'],
])("a prop %s is typed over: %s", (before, typed, after) => {
  const tag = (value: string) =>
    `<main>\n  <book-card class="x" data-bascik-prop-title=${value} />\n</main>`;
  const written = write(tag(before), "book-card", [typed], { prop: "title" });
  expect(written.html).toBe(tag(after));
});

test("a prop the tag does not have yet is written on it, and only on a component's tag", () => {
  expect(
    write("<book-card />", "book-card", ['A "b"'], { prop: "title" }).html,
  ).toBe('<book-card data-bascik-prop-title="A &quot;b&quot;" />');
  expect(() => write("<p>x</p>", "p", ["y"], { prop: "title" })).toThrow(
    "on a component's tag",
  );
  const html = "<book-card><b>x</b></book-card>";
  expect(() =>
    write(html, "book-card", [{ at: mark(html, "b") }], { prop: "title" }),
  ).toThrow("text only");
});

test("an empty prop or slot name is a value, not a place to fill, however it is written", () => {
  for (const value of ['=""', "=''", ' = ""', "= "]) {
    const kind = "component";
    const html = `<article>
  <site-button data-bascik-prop-label${value}>Go</site-button>
  <h2 data-bascik-prop-title${value}>Books</h2>
  <p>By <b data-bascik-slot${value}>Ada</b></p>
</article>`;
    const words = wordsIn(html, COMPONENT, kind);
    const at = (tag: string) => mark(html, tag, 0, COMPONENT);
    expect(words[at("site-button")]).toMatchObject({
      kind: "tag",
      props: ["label"],
      passes: [],
      children: [],
    });
    expect(words[at("h2")]).toEqual({
      kind: "words",
      children: [],
      runs: ["Books"],
    });
    expect(words[at("p")]).toEqual({
      kind: "words",
      children: [at("b")],
      runs: ["By ", ""],
    });
    expect(words[at("b")]).toEqual({
      kind: "words",
      children: [],
      runs: ["Ada"],
    });
    for (const [tag, old] of [
      ["site-button", "Go"],
      ["h2", "Books"],
      ["b", "Ada"],
    ])
      expect(write(html, tag!, ["New"], { kind }).html).toBe(
        html.replace(`>${old}<`, ">New<"),
      );
    expect(
      write(html, "site-button", ["New"], { kind, prop: "label" }).html,
    ).toMatch(/data-bascik-prop-label ?= ?["']New["']/);
  }
  // Without a value it is a place to fill, and gives the tag nothing.
  for (const bare of ["", " ", "\n"]) {
    const html = `<site-button data-bascik-prop-label${bare}>Go</site-button>`;
    expect(wordsIn(html, "x.html", "component")).toMatchObject({
      "x.html:1:1": { props: [], passes: ["label"], children: null },
    });
    expect(() =>
      write(html, "site-button", ["New"], { kind: "component" }),
    ).toThrow("written somewhere else");
  }
});

test("in a component, words that show a prop are not written over there", () => {
  const html = "<h2 data-bascik-prop-title>Untitled</h2>";
  expect(() => write(html, "h2", ["x"], { kind: "component" })).toThrow(
    "written somewhere else",
  );
});

test("pieces that are not the text's own are refused", () => {
  const html = "<p>a <b>b</b> <i>c</i></p><p>d <u>e</u></p>";
  const [b, i, u] = ["b", "i", "u"].map((tag) => ({ at: mark(html, tag) }));
  for (const pieces of [[i!, b!], [b!, b!], [u!], [{ at: "x:1:1" }]])
    expect(() => write(html, "p", pieces)).toThrow("not the ones");
  for (const bad of [
    undefined,
    "a",
    [1],
    [null],
    [{}],
    [{ at: "a", pieces: 1 }],
  ])
    expect(() => readPieces(bad)).toThrow("Those are not words");
});

/* ---- Any text at all ---- */

/** Numbers from 0 up to 1, the same ones for the same seed (mulberry32). */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

const SOURCE = [
  ..."ab;#",
  ..."      ",
  "\n    ",
  "\t",
  "Books",
  "copy;",
  "&copy;",
  "&copy",
  "&amp;",
  "&lt;",
  "&nbsp;",
  "&#10;",
  "&#x1F600;",
  "& ",
  "&",
  "< ",
  "&#",
  "<!-- a > b -->",
  "$&",
  "$1",
  '"',
  "'",
  "😀",
  "👩‍👧",
  "é",
  "שלום",
  "العربية",
];
const TYPED = [
  ..."ab;#1",
  ..."    ",
  "\n",
  "\u00a0",
  "&",
  "<",
  ">",
  "<b>",
  "</p>",
  "<!--",
  "&amp;",
  "copy;",
  "$&",
  "$1",
  "$`",
  '"',
  "😁",
  "👧",
  "ספר",
];

/** A text as a browser holds it: an element by its id. */
type Drawn = (
  | string
  /** `held`: what it began or ended with, when that is a space or a line. */
  | { id: string; inside: Drawn; held?: string }
)[];

/** A paragraph's content as a browser reads it (parse5's tree builder, which
 * the studio's own reading does not use). */
function drawnIn(html: string, tag: string, asWritten: boolean): Drawn {
  const read = (node: Tree.ParentNode): Drawn => {
    const drawn: Drawn = [""];
    for (const child of node.childNodes) {
      if ("value" in child) {
        drawn.push((drawn.pop() as string) + child.value);
      } else if ("tagName" in child) {
        const id =
          child.attrs.find((each) => each.name === "data-testid")?.value ?? "";
        // A line break is new or not: it reads the same.
        drawn.push(
          { id: child.tagName === "br" ? "br" : id, inside: read(child) },
          "",
        );
      }
    }
    return drawn;
  };
  const [root] = parseFragment(html).childNodes as Tree.Element[];
  expect(root!.tagName).toBe(tag);
  expect(parseFragment(html).childNodes).toHaveLength(1);
  return asWritten ? read(root!) : tidy(read(root!));
}

/** One space for many, none at the ends of a line: worked out on one string,
 * with each tag as `{id}`. */
function tidy(drawn: Drawn): Drawn {
  const text = (of: Drawn): string =>
    of
      .map((each) =>
        typeof each === "string"
          ? each.replace(/[ \t\n\f\r]+/g, " ")
          : each.id === "br"
            ? "\n"
            : `\uE001${each.id}\uE002${each.id.startsWith("img") ? OBJECT : text(each.inside)}\uE003`,
      )
      .join("");
  const OBJECT = "\uE004";
  const tags = "((?:\uE001[^\uE002]*\uE002|\uE003)*)";
  let line = text(drawn);
  for (let before = ""; before !== line;) {
    before = line;
    line = line
      .replace(new RegExp(` ${tags} `, "g"), " $1")
      .replace(new RegExp(`(^|\n)${tags} `, "g"), "$1$2")
      .replace(new RegExp(` ${tags}($|\n)`, "g"), "$1$2");
  }
  let at = 0;
  const read = (): Drawn => {
    const found: Drawn = [""];
    while (at < line.length) {
      const char = line[at++]!;
      if (char === "\uE003") break;
      if (char === "\n") found.push({ id: "br", inside: [""] }, "");
      else if (char === "\uE001") {
        const end = line.indexOf("\uE002", at);
        const id = line.slice(at, end);
        at = end + 1;
        found.push({ id, inside: read() }, "");
      } else if (char !== OBJECT) found.push((found.pop() as string) + char);
    }
    return found;
  };
  return read();
}

/** Without the links and bolds that have no words, and what is round them one
 * text, with the space such a one held marked; a typed line break is one that
 * is drawn. */
const LEFT = { " ": "\uE005", "\n": "\uE006" } as Record<string, string>;
function settled(drawn: Drawn, breaks: boolean): Drawn {
  const out: Drawn = [""];
  const add = (text: string) => out.push((out.pop() as string) + text);
  for (const each of drawn) {
    if (typeof each === "string") {
      const [first, ...lines] = breaks ? each.split("\n") : [each];
      add(first!);
      for (const line of lines) out.push({ id: "br", inside: [""] }, line);
    } else if (each.id === "br" || each.id.startsWith("img")) {
      out.push(each, "");
    } else {
      const inside = settled(each.inside, breaks);
      const isSpace = inside.some(
        (part) => typeof part === "string" && /[\s\uE005\uE006]/.test(part),
      );
      if (isWords(inside)) out.push({ id: each.id, inside }, "");
      else if (each.held === "\n" && !breaks) add(LEFT["\n"]!);
      else if (each.held || isSpace) add(LEFT[" "]!);
    }
  }
  return out;
}

/** A marked space is drawn when it is all that keeps two words apart. */
function apart(drawn: Drawn): Drawn {
  const text = (of: Drawn): string =>
    of
      .map((each) =>
        typeof each === "string"
          ? each
          : each.id === "br"
            ? "\n"
            : each.id.startsWith("img")
              ? "x"
              : text(each.inside),
      )
      .join("");
  const line = text(drawn);
  const marks = [...line.matchAll(/[\uE005\uE006]/g)].map(
    ({ 0: found, index }) => {
      const before = line.slice(0, index).replace(/[\uE005\uE006]+$/, "");
      const isKept =
        /\S$/.test(before) && /^[^\s\uE005\uE006]/.test(line.slice(index + 1));
      return isKept ? (found === LEFT["\n"] ? "\n" : " ") : "";
    },
  );
  const read = (of: Drawn): Drawn =>
    of.map((each) =>
      typeof each === "string"
        ? each.replace(/[\uE005\uE006]/g, () => marks.shift()!)
        : { id: each.id, inside: read(each.inside) },
    );
  return read(drawn);
}
/** What a link or bold begins or ends with, when that is a space or a line. */
function heldBy(inside: Drawn): string {
  const end = (of: Drawn, isLast: boolean): string => {
    for (const each of isLast ? of.toReversed() : of) {
      const text =
        typeof each === "string"
          ? each
          : each.id === "br"
            ? "\n"
            : each.id.startsWith("img")
              ? "x"
              : end(each.inside, isLast);
      if (text !== "") return text.at(isLast ? -1 : 0)!;
    }
    return "";
  };
  const ends = [end(inside, false), end(inside, true)];
  if (ends.includes("\n")) return "\n";
  return ends.some((each) => /\s/.test(each)) ? " " : "";
}
const isWords = (drawn: Drawn): boolean =>
  drawn.some((each) =>
    typeof each === "string"
      ? /[^\s\uE005\uE006]/.test(each)
      : each.id.startsWith("img") || isWords(each.inside),
  );

const hasLetters = (drawn: Drawn): boolean =>
  drawn.some((each) =>
    typeof each === "string" ? /\S/.test(each) : hasLetters(each.inside),
  );

const ROUNDS = 3000;

/** A paragraph (or a pre) of random source. */
function sentence(random: () => number, tag: string) {
  const below = (count: number) => Math.floor(random() * count);
  const some = (from: string[], most: number) =>
    Array.from({ length: below(most) }, () => from[below(from.length)]!).join(
      "",
    );
  let ids = 0;
  const content = (depth: number): string => {
    let out = some(SOURCE, 6);
    for (let left = below([4, 2, 2][depth] ?? 1); left > 0; left--) {
      const id = ids++;
      // (A link is never in a link: a browser would end the first.)
      const kind = ["br", "img", "b", "a"][below(depth === 0 ? 4 : 3)]!;
      out +=
        kind === "br"
          ? "<br>"
          : kind === "img"
            ? `<img data-testid="img${id}" src=x.png>`
            : `<${kind} data-testid="${id}" title='a > b'>${content(depth + 1)}w${some(SOURCE, 3)}</${kind}>`;
      out += some(SOURCE, 6);
    }
    return out;
  };
  return { html: `<${tag}>${content(0)}w</${tag}>`, below, some };
}

for (const tag of ["p", "pre"]) {
  const asWritten = tag === "pre";

  /** The words to send for what is drawn: `edit` types in a text. */
  function piecesOf(
    html: string,
    drawn: Drawn,
    edit: (text: string) => string,
    choose: () => "whole" | "words" | "gone",
  ): { pieces: Piece[]; drawn: Drawn } {
    let breaks = 0;
    const markOf = (id: string) =>
      id === "br"
        ? mark(html, "br", breaks++)
        : positionOf(
            html,
            FILE,
            html.lastIndexOf("<", html.indexOf(` data-testid="${id}"`)),
          );
    const read = (
      of: Drawn,
      isGone: boolean,
    ): { pieces: Piece[]; now: Drawn } => {
      const pieces: Piece[] = [];
      const now: Drawn = [""];
      /** The text there before, beside each one of `now`. */
      const was: Drawn = [""];
      for (const each of of) {
        if (typeof each === "string") {
          const text = edit(each);
          pieces.push(text);
          now.push((now.pop() as string) + text);
          was.push((was.pop() as string) + each);
          continue;
        }
        const at = markOf(each.id);
        const picked = isGone ? "gone" : choose();
        const inner = read(each.inside, picked === "gone");
        if (picked === "gone") continue;
        const whole =
          picked === "whole" || each.id === "br" || each.id.startsWith("img");
        pieces.push(whole ? { at } : { at, pieces: inner.pieces });
        now.push(
          whole
            ? each
            : { id: each.id, inside: inner.now, held: heldBy(each.inside) },
          "",
        );
        was.push(each, "");
      }
      if (hasLetters(now)) return { pieces, now };
      // No words: more lines than were there are what a browser leaves.
      return {
        pieces,
        now: now.map((each, at) => {
          if (typeof each !== "string") return each;
          const lines = each.split("\n");
          const kept = (was[at] as string).split("\n").length;
          return lines.slice(0, kept).join("\n") + lines.slice(kept).join("");
        }),
      };
    };
    const { pieces, now } = read(drawn, false);
    return { pieces, drawn: now };
  }

  test(`<${tag}>: reading back gives what was typed, whatever the text`, () => {
    for (let seed = 1; seed <= ROUNDS; seed++) {
      const random = randomFrom(seed);
      const { html, below, some } = sentence(random, tag);
      const before = drawnIn(html, tag, asWritten);
      const { pieces, drawn } = piecesOf(
        html,
        before,
        (text) => {
          if (random() < 0.5) return text;
          // Emptied, with the line a browser leaves.
          if (random() < 0.3) return "\n";
          // Between characters, as a caret is.
          const letters = Array.from(text);
          const from = below(letters.length + 1);
          letters.splice(
            from,
            below(letters.length + 1 - from),
            some(TYPED, 4),
          );
          return letters.join("");
        },
        () => (["whole", "words", "words", "gone"] as const)[below(4)]!,
      );
      let wanted = apart(settled(drawn, !asWritten));
      if (!isWords(wanted)) wanted = [""];
      const { html: after } = write(html, tag, pieces);
      const seen = `seed ${seed}: ${JSON.stringify({ html, pieces, after })}`;
      expect(drawnIn(after, tag, asWritten), seen).toEqual(
        asWritten ? wanted : tidy(wanted),
      );
    }
  });

  test(`<${tag}>: what is not touched keeps its exact source, whatever the text`, () => {
    for (let seed = 1; seed <= ROUNDS; seed++) {
      const random = randomFrom(seed);
      const { html, below } = sentence(random, tag);
      const before = drawnIn(html, tag, asWritten);
      const same = piecesOf(
        html,
        before,
        (text) => text,
        () => "words",
      );
      const seen = `seed ${seed}: ${JSON.stringify(html)}`;
      expect(write(html, tag, same.pieces).html, seen).toBe(html);
      // Nor does a link or bold typed in by itself, with the same words.
      const parts = (pieces: Piece[]): void => {
        for (const each of pieces) {
          if (typeof each === "string" || !each.pieces) continue;
          const [column, line] = each.at.split(":").reverse().map(Number);
          const start = offsetOf(html, {
            file: FILE,
            line: line!,
            column: column!,
          });
          const nth = [...walk(parseSource(html))]
            .filter(({ tag: name }) => name === (html[start + 1] ?? ""))
            .findIndex((found) => found.start === start);
          expect(
            write(html, html[start + 1]!, each.pieces, { nth }).html,
            seen,
          ).toBe(html);
          parts(each.pieces);
        }
      };
      parts(same.pieces);

      // One letter typed anywhere: the file is as it was but for the letter,
      // and for a `<`, an `&`, a `&copy` or a space beside it that now could be
      // read as something else.
      let place = below(8);
      const one = piecesOf(
        html,
        before,
        (text) => {
          if (place-- !== 0) return text;
          const letters = Array.from(text);
          letters.splice(below(letters.length + 1), 0, "Ω");
          return letters.join("");
        },
        () => "words",
      );
      const after = write(html, tag, one.pieces).html;
      const plain = (text: string) =>
        text
          .replace("Ω", "")
          .replace(/&copy(?!;)/g, "©")
          .replace(/&amp;(?=#?)|&(?![a-z#])/g, "&")
          .replace(/&lt;|< /g, "<")
          .replace(/\s|&#10;/g, "");
      expect(plain(after), seen).toBe(plain(html));
    }
  });
}

for (const asWritten of [false, true]) {
  test(`typing round an emptied only link draws what was typed, with all the words in the link (asWritten: ${asWritten})`, () => {
    const IMG = "\uE004";
    const drawn = (html: string) => {
      const text = html
        .replace(/<img[^>]*>/g, IMG)
        .replace(/<br[^>]*>/g, "\n")
        .replace(/<[^>]*>/g, "");
      return asWritten
        ? text
        : text
            .replace(/ +/g, " ")
            .replace(/ ?\n ?/g, "\n")
            .trim();
    };
    let inPlace = 0;
    for (let seed = 1; seed <= ROUNDS; seed++) {
      const random = randomFrom(seed);
      const pick = <T>(from: T[]): T =>
        from[Math.floor(random() * from.length)]!;
      const isBold = random() < 0.4;
      const old = pick(["About", ""]);
      const [before, after] = [random() < 0.5, random() < 0.5];
      const open = `${isBold ? "<b>" : ""}<a href="/x">`;
      const close = `</a>${isBold ? "</b>" : ""}`;
      const html = `<h2>${before ? `<img src="1">${pick(["", " "])}` : ""}${open}${old}${close}${after ? `${pick(["", " "])}<img src="2">` : ""}</h2>`;
      const typed = () =>
        pick(["", "", " ", "\n", "New", " New", "New ", " a b ", "\nNew"]);
      const pieces: Piece[] = [];
      // What was typed, in the stretches between the pictures.
      let stretches = [""];
      const type = (text: string) => {
        pieces.push(text);
        stretches.push(stretches.pop()! + text);
      };
      const picture = (nth: number) => {
        pieces.push({ at: mark(html, "img", nth) });
        stretches.push("");
      };
      if (before) {
        type(typed());
        picture(0);
      }
      type(typed());
      if (random() < 0.7) {
        // No words in the link: a line there is the browser's.
        const inside = pick(["", " ", "\n"]);
        const link = { at: mark(html, "a"), pieces: [inside] };
        pieces.push(isBold ? { at: mark(html, "b"), pieces: [link] } : link);
        stretches.push(stretches.pop()! + inside.replace("\n", ""));
        type(typed());
      }
      if (after) {
        picture(before ? 1 : 0);
        type(typed());
      }
      // And so is every line of a text with no words at all.
      if (!/\S/.test(stretches.join("")))
        stretches = stretches.map((each) => each.replaceAll("\n", ""));
      const { html: now } = write(html, "h2", pieces, { asWritten });
      const seen = `seed ${seed}: ${JSON.stringify({ html, pieces, now })}`;
      const words = stretches.map((each) => each.trim()).filter(Boolean);
      const link = /<a href="\/x">(.*)<\/a>/s.exec(now);
      expect(drawn(link?.[1] ?? "none").trim(), seen).toBe(
        drawn(words.join(" ")),
      );
      expect(drawn(now.replace(link![0], "")).replace(/\s/g, ""), seen).toBe(
        IMG.repeat(stretches.length - 1),
      );
      const isInPlace = stretches.every(
        (each, at) => at === (before ? 1 : 0) || each.trim() === "",
      );
      if (!isInPlace) continue;
      inPlace++;
      expect(drawn(now), seen).toBe(drawn(stretches.join("<img>")));
    }
    expect(inPlace).toBeGreaterThan(ROUNDS / 4);
  });
}

test("a file of the largest size, with a text of ten thousand links, is read and written at once", () => {
  const link = '<a href="/x">one &amp; two</a> and\n';
  const html = `<main>\n${"<p>One <b>two</b></p>\n".repeat(20_000)}<h1>${link.repeat(10_000)}</h1></main>`;
  expect(html.length).toBeGreaterThan(700_000);
  const words = wordsIn(html, FILE, "page");
  const { children } = words[mark(html, "h1")] as { children: string[] };
  expect(children).toHaveLength(10_000);
  const pieces = children.flatMap((at): Piece[] => [
    { at, pieces: ["one & two"] },
    " and ",
  ]);
  expect(write(html, "h1", pieces).html).toBe(html);
  // Three hundred thousand letters in one text.
  const long = "word ".repeat(60_000).trim();
  expect(write("<p>x</p>", "p", [long]).html).toBe(`<p>${long}</p>`);
});

test("what is left empty is found once, however deep the bold in bold", () => {
  const depth = 990;
  const html = `<p>a ${"<b>".repeat(depth)}x${"</b>".repeat(depth)}</p>`;
  const started = performance.now();
  expect(write(html, "b", [""], { nth: depth - 1 }).html).toBe("<p>a</p>");
  // Reading each one's content again at every step out is what made it slow.
  expect(performance.now() - started).toBeLessThan(5000);
});

test("elements nested past what is read are refused in plain words, at any depth", () => {
  for (const depth of [1100, 50_000]) {
    const html = `<p>a ${"<b>".repeat(depth)}x${"</b>".repeat(depth)}</p>`;
    const said = "more than 1000 elements one inside another";
    expect(() => wordsIn(html, FILE, "page")).toThrow(said);
    expect(() =>
      setWords(html, "page", 0, { pieces: ["x"] }, () => -1),
    ).toThrow(said);
  }
  let pieces: unknown = [];
  for (let depth = 0; depth < 50_000; depth++) pieces = [{ at: "x", pieces }];
  expect(() => readPieces(pieces)).toThrow("Those are not words");
  // As many side by side are nothing special.
  const wide = `<p>${"<b>x</b>".repeat(5000)}</p>`;
  expect(Object.keys(wordsIn(wide, FILE, "page"))).toHaveLength(5001);
});

test("many elements on one line are each placed without reading the line again", () => {
  const html = `<h1>${'<a href="/x">one</a> and '.repeat(200_000)}</h1>`;
  const words = wordsIn(html, FILE, "page");
  expect(Object.keys(words)).toHaveLength(200_001);
});
