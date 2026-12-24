import { parseFragment, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { expect, test } from "vitest";
import { placed } from "./own-changes.ts";
import { parseSource, positionOf, walk } from "./source.ts";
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
  expect(words[mark(html, "h1")]).toEqual({ kind: "words", children: [] });
  expect(words[mark(html, "p")]).toEqual({
    kind: "words",
    children: ["a", "br", "img", "site-icon"].map((tag) => mark(html, tag)),
  });
  expect(words[mark(html, "a")]).toEqual({
    kind: "words",
    children: [mark(html, "b")],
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
    for (const inside of ["", "\n  ", "<!-- soon -->"]) {
      const html = `<${tag}>${inside}</${tag}>`;
      expect(wordsIn(html, FILE, "page")).toEqual({
        [`${FILE}:1:1`]: { kind: "words", children: [] },
      });
    }
  },
);

test.each([
  ["an empty box", "<div></div>"],
  ["a menu of links", '<nav><a href="/">Home</a> <a href="/x">X</a></nav>'],
  ["a paragraph never closed", "<p>One"],
  ["a stray end tag", "<p>One</b> two</p>"],
  ["a bold never closed", "<p>One <b>two</p>"],
  ["a script among the words", "<p>One <script>1</script></p>"],
  ["a build script's place", "<p>One <template>x</template></p>"],
  ["a list in the words", "<li>One <ul><li></li></ul></li>"],
  ["a form's text", "<textarea>One</textarea>"],
  ["a drawing's text", "<svg><text>One</text></svg>"],
  ["a choice", "<select><option>One</option></select>"],
])("%s is not a text", (_, html) => {
  const tag = /^<([a-z]+)/.exec(html)![1]!;
  expect(wordsIn(html, FILE, "page")[mark(html, tag)]).toBeUndefined();
  expect(() => write(html, tag, ["New"])).toThrow("holds more than words");
});

test("an icon with no text among the words is kept whole; a link that holds only a picture can be given words", () => {
  const html =
    '<p>Go <i class="icon"></i> <a href="/"><img src="x.png" /></a></p>';
  const words = wordsIn(html, FILE, "page");
  expect(words[mark(html, "p")]).toMatchObject({
    children: [mark(html, "i"), mark(html, "a")],
  });
  expect(words[mark(html, "i")]).toBeUndefined();
  const [i, a, img] = ["i", "a", "img"].map((tag) => mark(html, tag));
  expect(words[a!]).toEqual({ kind: "words", children: [img] });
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
    [mark(html, "p")]: { kind: "words", children: [mark(html, "picture")] },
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
  });
  expect(at("div")).toEqual({ kind: "slot" });
  expect(at("div", 1)).toBeUndefined();
  expect(at("small")).toEqual({ kind: "words", children: [] });
  // The root stays, and shows the content itself.
  expect(
    wordsIn("<button data-bascik-slot>Go</button>", "x.html", "component"),
  ).toEqual({ "x.html:1:1": { kind: "slot" } });
  // On a page the attribute means nothing: the words are the page's.
  expect(wordsIn(html, FILE, "page")[mark(html, "h2")]).toEqual({
    kind: "words",
    children: [],
  });
});

test("a component's tag says its props, and whether there are words between its tags", () => {
  const tag = (content: string, props = "") => {
    const html = `<book-card${props}>${content}</book-card>`;
    return wordsIn(html, FILE, "page")[mark(html, "book-card")];
  };
  expect(tag("A <b>good</b> one", ' data-bascik-prop-title="x"')).toEqual({
    kind: "tag",
    props: ["title"],
    children: [`${FILE}:1:41`],
  });
  expect(tag("")).toEqual({ kind: "tag", props: [], children: [] });
  expect(tag("<p>One</p>")).toMatchObject({ children: null });
  expect(tag('One <b data-bascik-slot="x">two</b>')).toMatchObject({
    children: null,
  });
  expect(wordsIn("<book-card />", FILE, "page")).toEqual({
    [`${FILE}:1:1`]: { kind: "tag", props: [], children: null },
  });
});

/* ---- What is written ---- */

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
    const { html: after, gone: isGone, starts } = write(html, tag, [""]);
    expect(after).toBe(gone);
    expect(isGone).toBe(true);
    expect(starts).toEqual([]);
  }
  // The end of a sentence has no space left over.
  expect(write("<p>Read <a>this</a></p>", "a", [""]).html).toBe("<p>Read</p>");
  // All the words of its text: that is empty, and can be typed in again.
  const item = '<li><!-- x --><a href="/"><b>Home</b></a></li>';
  for (const tag of ["a", "b"]) {
    const { html: empty, element } = write(item, tag, [""]);
    expect(empty).toBe("<li><!-- x --></li>");
    expect(element.tag).toBe("li");
    expect(write(empty, "li", ["New"]).html).toBe("<li><!-- x -->New</li>");
  }
  // In no text: the link stays.
  const menu = '<nav><a href="/">Home</a></nav>';
  expect(write(menu, "a", [""]).html).toBe('<nav><a href="/"></a></nav>');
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
    const { html: empty, gone } = write(html, "star-rating", [""]);
    expect(empty).toBe(before + card("") + after);
    expect(gone).toBe(false);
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
    const { html, gone } = write("<main><p>\n  One\n</p></main>", "p", left);
    expect(html).toBe("<main><p></p></main>");
    expect(gone).toBe(false);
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
type Drawn = (string | { id: string; inside: Drawn })[];

/** A paragraph's content as a browser reads it (parse5's tree builder, which
 * the studio's own reading does not use). */
function drawnIn(html: string, tag: string, asWritten: boolean): Drawn {
  const read = (node: Tree.ParentNode): Drawn => {
    const drawn: Drawn = [""];
    for (const child of node.childNodes) {
      if ("value" in child) {
        drawn.push((drawn.pop() as string) + child.value);
      } else if ("tagName" in child) {
        const id = child.attrs.find((each) => each.name === "id")?.value ?? "";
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
 * text; a typed line break is one that is drawn. */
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
      if (isWords(inside)) out.push({ id: each.id, inside }, "");
    }
  }
  return out;
}
const isWords = (drawn: Drawn): boolean =>
  drawn.some((each) =>
    typeof each === "string"
      ? /\S/.test(each)
      : each.id.startsWith("img") || isWords(each.inside),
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
            ? `<img id="img${id}" src=x.png>`
            : `<${kind} id="${id}" title='a > b'>${content(depth + 1)}w${some(SOURCE, 3)}</${kind}>`;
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
            html.lastIndexOf("<", html.indexOf(` id="${id}"`)),
          );
    const read = (
      of: Drawn,
      isGone: boolean,
    ): { pieces: Piece[]; now: Drawn } => {
      const pieces: Piece[] = [];
      const now: Drawn = [];
      for (const each of of) {
        if (typeof each === "string") {
          const text = edit(each);
          pieces.push(text);
          now.push(text);
          continue;
        }
        const at = markOf(each.id);
        const picked = isGone ? "gone" : choose();
        const inner = read(each.inside, picked === "gone");
        if (picked === "gone") continue;
        const whole =
          picked === "whole" || each.id === "br" || each.id.startsWith("img");
        pieces.push(whole ? { at } : { at, pieces: inner.pieces });
        now.push(whole ? each : { id: each.id, inside: inner.now });
      }
      return { pieces, now };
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
      let wanted = settled(drawn, !asWritten);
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
  const depth = 1500;
  const html = `<p>a ${"<b>".repeat(depth)}x${"</b>".repeat(depth)}</p>`;
  const started = performance.now();
  expect(write(html, "b", [""], { nth: depth - 1 }).html).toBe("<p>a</p>");
  // Reading each one's content again, at every step out, took 40 s.
  expect(performance.now() - started).toBeLessThan(5000);
});

test("many elements on one line are each placed without reading the line again", () => {
  const html = `<h1>${'<a href="/x">one</a> and '.repeat(200_000)}</h1>`;
  const words = wordsIn(html, FILE, "page");
  expect(Object.keys(words)).toHaveLength(200_001);
});
