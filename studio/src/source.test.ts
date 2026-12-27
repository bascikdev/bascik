import { expect, test } from "vitest";
import {
  declaredProps,
  duplicateElement,
  editableText,
  elementAt,
  extractComponent,
  moveElement,
  parseSource,
  parseStyle,
  readMark,
  removeElement,
  setAttribute,
  checkedDeclaration,
  setText,
  offsetOf,
  positionOf,
  walk,
  withoutComments,
  writeMark,
  type SourceElement,
} from "./source.ts";

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>Books < 3</title>
    <style>
      main > p { color: red; }
    </style>
  </head>
  <body>
    <main>
      <h1>Corner Bookshop</h1>
      <book-card
        data-bascik-prop-title="Refactoring the Monolith"
      />
      <book-card data-bascik-prop-title="Practical Type Systems" />
      <p class="note">Open <b>late</b> on Fridays.</p>
      <img src="/shop.jpg" alt="The shop" />
      <script>
        if (1 < 2) document.title = "<p>not an element</p>";
      </script>
    </main>
  </body>
</html>
`;

const find = (html: string, tag: string, nth = 0): SourceElement =>
  [...walk(parseSource(html))].filter((element) => element.tag === tag)[nth]!;

const textOf = (html: string, element: SourceElement) =>
  html.slice(element.start, element.end);

test("elements know their place, and a self-closed tag holds nothing", () => {
  const main = find(PAGE, "main");
  expect(main.children.map((child) => child.tag)).toEqual([
    "h1",
    "book-card",
    "book-card",
    "p",
    "img",
    "script",
  ]);
  expect(textOf(PAGE, find(PAGE, "h1"))).toBe("<h1>Corner Bookshop</h1>");
  expect(textOf(PAGE, find(PAGE, "book-card", 1))).toBe(
    '<book-card data-bascik-prop-title="Practical Type Systems" />',
  );
  expect(find(PAGE, "book-card").closed).toBe("self");
  expect(find(PAGE, "p").children.map((child) => child.tag)).toEqual(["b"]);
  // Markup inside a script or a title is text.
  expect(find(PAGE, "script").children).toEqual([]);
  expect(
    [...walk(parseSource(PAGE))].filter((e) => e.tag === "p"),
  ).toHaveLength(1);
});

test("an element left open ends where its parent does, and says so", () => {
  const html = "<ul><li>One<li>Two</ul><p>After";
  const [first, second] = [find(html, "li"), find(html, "li", 1)];
  expect(first.closed).toBe("open");
  expect(second.closed).toBe("open");
  expect(find(html, "ul").closed).toBe("tag");
  expect(find(html, "p").end).toBe(html.length);
  expect(() => removeElement(html, first)).toThrow(/has no end tag/);
  expect(() => setText(html, first, "x")).toThrow(/has no end tag/);
  // A change to its start tag alone is safe.
  expect(setAttribute(html, first, "title", "One")).toBe(
    '<ul><li title="One">One<li>Two</ul><p>After',
  );
});

test("positions count UTF-16 columns, LF lines, and exclude a leading BOM", () => {
  const html = "\uFEFF<p>A</p>\r\n\u{1F600}<h2>B</h2>\r<p>C</p>";
  expect(positionOf(html, "src/pages/index.html", 1)).toBe(
    "src/pages/index.html:1:1",
  );
  expect(positionOf(html, "src/pages/index.html", html.indexOf("<h2"))).toBe(
    "src/pages/index.html:2:3",
  );
  for (const element of walk(parseSource(html))) {
    const at = readMark(
      positionOf(html, "src/pages/index.html", element.start),
    );
    expect(offsetOf(html, at)).toBe(element.start);
  }
  expect(offsetOf(html, { file: "", line: 3, column: 1 })).toBe(-1);
  expect(offsetOf(html, { file: "", line: 1, column: 100 })).toBe(-1);
});

test("a mark is read back, and anything else is refused", () => {
  const made = { file: "src/pages/a:b.html", line: 2, column: 42 };
  expect(readMark(writeMark(made))).toEqual(made);
  for (const bad of [
    "",
    "x",
    "file:nothash:3",
    "file:0123456789:-1",
    "file:0123456789:",
    "file:0:1",
    "file:1:0",
    "file:1:9007199254740992",
  ]) {
    expect(() => readMark(bad)).toThrow(/not an element/);
  }
  expect(() => elementAt(PAGE, 3)).toThrow(/no longer there/);
});

test("text is replaced and escaped, only where an element holds just text", () => {
  expect(setText(PAGE, find(PAGE, "h1"), "Books & <more> $&")).toContain(
    "<h1>Books &amp; &lt;more&gt; $&amp;</h1>",
  );
  expect(() => setText(PAGE, find(PAGE, "p"), "x")).toThrow(
    /holds other elements/,
  );
  expect(() => setText(PAGE, find(PAGE, "img"), "x")).toThrow(
    /holds other elements/,
  );
  expect(() => setText(PAGE, find(PAGE, "script"), "x")).toThrow(
    /in the source/,
  );
});

test("a tag written one attribute to a line gets a new attribute on a line of its own", () => {
  const wrapped = `<main>
  <book-card
    data-bascik-prop-title="One"
    data-bascik-prop-author="Ada Okafor"
  />
  <book-card data-bascik-prop-title="Two"
    data-bascik-prop-author="Sam" />
</main>`;
  expect(
    setAttribute(
      wrapped,
      find(wrapped, "book-card"),
      "data-variant",
      "featured",
    ),
  ).toBe(
    wrapped.replace(
      'data-bascik-prop-author="Ada Okafor"\n',
      'data-bascik-prop-author="Ada Okafor"\n    data-variant="featured"\n',
    ),
  );
  // The first attribute shares the tag's line: the new one follows the name.
  expect(
    setAttribute(wrapped, find(wrapped, "book-card", 1), "data-variant", "x"),
  ).toContain('<book-card data-variant="x" data-bascik-prop-title="Two"');
});

test("an attribute is added, changed and removed in place", () => {
  const card = () => find(html, "book-card", 1);
  let html = setAttribute(
    PAGE,
    find(PAGE, "book-card", 1),
    "data-bascik-prop-title",
    'Say "hi" & go',
  );
  expect(textOf(html, card())).toBe(
    '<book-card data-bascik-prop-title="Say &quot;hi&quot; &amp; go" />',
  );
  html = setAttribute(html, card(), "data-bascik-prop-author", "Ada Okafor");
  expect(textOf(html, card())).toBe(
    '<book-card data-bascik-prop-author="Ada Okafor" data-bascik-prop-title="Say &quot;hi&quot; &amp; go" />',
  );
  // Never a tag to a reader of the whole text, as Bascik is for its scripts.
  expect(setAttribute("<p>x</p>", find("<p>x</p>", "p"), "title", "<b>")).toBe(
    '<p title="&lt;b>">x</p>',
  );
  html = setAttribute(html, card(), "data-bascik-prop-title", null);
  expect(textOf(html, card())).toBe(
    '<book-card data-bascik-prop-author="Ada Okafor" />',
  );
  expect(setAttribute(html, card(), "missing", null)).toBe(html);
  for (const name of [
    "onclick",
    "data-bascik-at",
    "data-bascik-used-at",
    "a b",
    "Title",
    "",
  ]) {
    expect(() => setAttribute(PAGE, find(PAGE, "h1"), name, "x")).toThrow(
      /not an attribute/,
    );
  }
});

test("a declaration is one property and one value", () => {
  const html =
    '<p style="color: red; background: url(a;b.png) ; margin:0">x</p>';
  expect(parseStyle(find(html, "p").attributes[0]!.value)).toEqual([
    ["color", "red"],
    ["background", "url(a;b.png)"],
    ["margin", "0"],
  ]);
  expect(checkedDeclaration("color", " blue ")).toBe("blue");
  expect(checkedDeclaration("color", null)).toBe("");
  expect(checkedDeclaration("font-family", '"A;B", serif')).toBe(
    '"A;B", serif',
  );
  for (const value of [
    "red; position: fixed",
    "red}",
    "</p><script>",
    "url(x",
  ]) {
    expect(() => checkedDeclaration("color", value)).toThrow(
      /not one CSS value/,
    );
  }
  expect(() => checkedDeclaration("Color:", "red")).toThrow(
    /not a CSS property/,
  );
});

test("removing an element on its own line takes the line", () => {
  const html = removeElement(PAGE, find(PAGE, "book-card"));
  expect(html).toContain(
    '      <h1>Corner Bookshop</h1>\n      <book-card data-bascik-prop-title="Practical Type Systems" />\n',
  );
  expect(removeElement(PAGE, find(PAGE, "b"))).toContain(
    '<p class="note">Open  on Fridays.</p>',
  );
});

test("a duplicate follows the element, indented the same", () => {
  const html = duplicateElement(PAGE, find(PAGE, "h1"));
  expect(html).toContain(
    "      <h1>Corner Bookshop</h1>\n      <h1>Corner Bookshop</h1>\n      <book-card\n",
  );
  // An element in the middle of a line is copied in place.
  const inline = "<p>See <a>x</a> now</p>";
  expect(duplicateElement(inline, find(inline, "a"))).toBe(
    "<p>See <a>x</a><a>x</a> now</p>",
  );
});

test("an element moves before or after another, in either direction", () => {
  const order = (html: string) =>
    find(html, "main").children.map((child) => child.tag);
  const down = moveElement(PAGE, find(PAGE, "h1"), find(PAGE, "p"), "after");
  expect(order(down)).toEqual([
    "book-card",
    "book-card",
    "p",
    "h1",
    "img",
    "script",
  ]);
  const up = moveElement(PAGE, find(PAGE, "p"), find(PAGE, "h1"), "before");
  expect(order(up)).toEqual([
    "p",
    "h1",
    "book-card",
    "book-card",
    "img",
    "script",
  ]);
  // Nothing but the moved lines changes.
  expect(up.split("\n").sort()).toEqual(PAGE.split("\n").sort());
  expect(down.split("\n").sort()).toEqual(PAGE.split("\n").sort());
  expect(() =>
    moveElement(PAGE, find(PAGE, "p"), find(PAGE, "b"), "after"),
  ).toThrow(/into itself/);
});

test.each([
  ["a", "after", "b", "<p><b>2</b> <a>1</a> <i>3</i></p>"],
  ["b", "before", "a", "<p><b>2</b> <a>1</a> <i>3</i></p>"],
  ["a", "after", "i", "<p><b>2</b> <i>3</i> <a>1</a></p>"],
  ["i", "before", "a", "<p><i>3</i> <a>1</a> <b>2</b></p>"],
  ["b", "before", "i", "<p><a>1</a> <b>2</b> <i>3</i></p>"],
] as const)(
  "elements on one line stay apart when <%s> moves to %s <%s>",
  (tag, where, target, wanted) => {
    const html = "<p><a>1</a> <b>2</b> <i>3</i></p>";
    const [from, to] = [tag, target].map((each) => find(html, each));
    expect(moveElement(html, from!, to!, where)).toBe(wanted);
    // And touch when they did.
    const joined = html.replaceAll("> <", "><");
    const [one, other] = [tag, target].map((each) => find(joined, each));
    expect(moveElement(joined, one!, other!, where)).toBe(
      wanted.replaceAll("> <", "><"),
    );
  },
);

test("one from a line of several takes no space along to a line of its own", () => {
  const html = "<div>\n  <p>one</p>\n  <a>1</a> <b>2</b>\n</div>\n";
  expect(moveElement(html, find(html, "b"), find(html, "p"), "after")).toMatch(
    /^<div>\n  <p>one<\/p>\n  <b>2<\/b>\n  <a>1<\/a> ?\n<\/div>\n$/,
  );
  expect(moveElement(html, find(html, "b"), find(html, "p"), "before")).toMatch(
    /^<div>\n  <b>2<\/b>\n  <p>one<\/p>\n  <a>1<\/a> ?\n<\/div>\n$/,
  );
});

test("text with a named character or a comment is not offered for editing", () => {
  const html = `<p>&copy; 2026 Tom&nbsp;Sawyer <!-- keep --></p><p>a &amp; b &lt;c&gt;</p><p>AT & T</p>`;
  expect(editableText(html, find(html, "p", 0))).toBeNull();
  expect(() => setText(html, find(html, "p", 0), "x")).toThrow(
    "Edit it in the source",
  );
  expect(editableText(html, find(html, "p", 1))).toBe("a & b <c>");
  expect(editableText(html, find(html, "p", 2))).toBe("AT & T");
  const raw = `<xmp>a</xmp><div><p>x</p></div>`;
  expect(editableText(raw, find(raw, "xmp"))).toBeNull();
  expect(editableText(raw, find(raw, "div"))).toBeNull();
});

test("an element moves out of its parent to after the parent", () => {
  const html = `<main>\n  <section>\n    <p>one</p>\n    <p>two</p>\n  </section>\n  <footer>foot</footer>\n</main>\n`;
  expect(
    moveElement(html, find(html, "p", 1), find(html, "section"), "after"),
  ).toBe(
    `<main>\n  <section>\n    <p>one</p>\n  </section>\n  <p>two</p>\n  <footer>foot</footer>\n</main>\n`,
  );
  expect(
    moveElement(html, find(html, "p", 1), find(html, "section"), "before"),
  ).toBe(
    `<main>\n  <p>two</p>\n  <section>\n    <p>one</p>\n  </section>\n  <footer>foot</footer>\n</main>\n`,
  );
});

test("a file with CRLF line endings keeps them", () => {
  const html = `<ul>\r\n  <li>a</li>\r\n  <li>b</li>\r\n</ul>\r\n`;
  expect(removeElement(html, find(html, "li", 0))).toBe(
    `<ul>\r\n  <li>b</li>\r\n</ul>\r\n`,
  );
  expect(duplicateElement(html, find(html, "li", 1))).toBe(
    `<ul>\r\n  <li>a</li>\r\n  <li>b</li>\r\n  <li>b</li>\r\n</ul>\r\n`,
  );
  expect(
    moveElement(html, find(html, "li", 1), find(html, "li", 0), "before"),
  ).toBe(`<ul>\r\n  <li>b</li>\r\n  <li>a</li>\r\n</ul>\r\n`);
});

test("a style value that would run into the next declaration is refused", () => {
  for (const bad of ["red\\", "x;", "a;b", "a)b;c"]) {
    expect(() => checkedDeclaration("color", bad)).toThrow(
      "is not one CSS value",
    );
  }
});

test("an element becomes a component's template and a tag with its text as props", () => {
  const html = `<main>
  <section class="hero wide">
    <h1 class="Hero_Title">Books &amp; more</h1>
    <p>Open daily</p>
    <p>Until <b>late</b></p>
    <a class="cta" href="/shelf">See the "shelf"</a>
    <book-card data-bascik-prop-title="One" />
  </section>
</main>
`;
  const { template, tag } = extractComponent(
    html,
    find(html, "section"),
    "home-hero",
  );
  expect(template).toBe(`<section class="hero wide" data-testid="home-hero">
  <h1 class="Hero_Title" data-bascik-prop-hero-title>Books &amp; more</h1>
  <p data-bascik-prop-text>Open daily</p>
  <p>Until <b data-bascik-prop-b>late</b></p>
  <a class="cta" href="/shelf" data-bascik-prop-cta>See the "shelf"</a>
  <book-card data-bascik-prop-title="One" />
</section>
`);
  expect(tag).toBe(
    `<home-hero
    data-bascik-prop-hero-title="Books &amp; more"
    data-bascik-prop-text="Open daily"
    data-bascik-prop-b="late"
    data-bascik-prop-cta="See the &quot;shelf&quot;"
  />`,
  );
});

test("what cannot become a component is refused with the reason", () => {
  const html = `<div><script>1</script></div><book-card /><ul><li>a</li><li>b</li></ul>`;
  expect(() => extractComponent(html, find(html, "div"), "x-y")).toThrow(
    "holds a <script>",
  );
  expect(() => extractComponent(html, find(html, "book-card"), "x-y")).toThrow(
    "is a component's tag already",
  );
  // Two texts under the same name get different props.
  expect(extractComponent(html, find(html, "ul"), "x-y").tag).toBe(
    `<x-y data-bascik-prop-item="a" data-bascik-prop-item-2="b" />`,
  );
});

test("text whose white space matters does not become a prop", () => {
  const html = `<div><pre>first\n  second</pre><p>x</p></div>`;
  const { template, tag } = extractComponent(html, find(html, "div"), "x-y");
  expect(template).toContain("<pre>first\n  second</pre>");
  expect(tag).toBe(`<x-y data-bascik-prop-text="x" />`);
});

test("text a formatter wrapped reads as its words, and keeps its own lines when edited", () => {
  const html = `<p>\n  Replace this copy\n  with yours.\n</p>`;
  expect(editableText(html, find(html, "p"))).toBe(
    "Replace this copy with yours.",
  );
  expect(setText(html, find(html, "p"), "Ours.")).toBe(`<p>\n  Ours.\n</p>`);
  const pre = `<pre>a\n  b</pre>`;
  expect(editableText(pre, find(pre, "pre"))).toBe("a\n  b");
});

test("only comments are left out of a file's text", () => {
  expect(withoutComments("<p>a</p>")).toBe("<p>a</p>");
  const script = `<script>if (a <!--b) x = "<!-- no -->";</script>`;
  expect(
    withoutComments(`<!-- 1 -->\r\n\u{1F600}<b>x</b><!---->${script}<!--2`),
  ).toBe(` \r\n\u{1F600}<b>x</b> ${script} `);
  // What stood on both sides of a comment does not become a tag.
  expect(withoutComments("<<!-- -->book-card>")).toBe("< book-card>");
});

test("a component's props are those its texts show and those its attributes are bound to", () => {
  expect(
    declaredProps(`<!-- <p data-bascik-attr-title="note"></p> -->
<article>
  <img alt="A book" data-bascik-attr-alt="title" data-bascik-attr-src="cover" />
  <h2 data-bascik-prop-title>Untitled</h2>
  <a href="/books" data-bascik-attr-href="bookLink">Read</a>
  <p data-bascik-attr-id="" data-bascik-attr-title="not a name"></p>
  <p data-bascik-attr-title=unquoted data-bascik-attr-="nothing"></p>
  <p data-bascik-attr-lang = 'short_name'></p>
</article>`),
  ).toEqual({
    // A prop that fills a text and an attribute has the text as default.
    title: "Untitled",
    cover: "",
    booklink: "/books",
    short_name: "",
  });
});

test("an attribute with an empty value is told from one without a value", () => {
  const read = (tag: string) =>
    parseSource(tag)[0]!.attributes.map(({ hasValue, start, end }) => [
      hasValue,
      tag.slice(start, end),
    ]);
  for (const bare of ["<a b>", "<a b >", "<a b/>", "<a B>"])
    expect(read(bare)).toEqual([[false, bare.slice(3, 4)]]);
  for (const valued of ['b=""', "b=''", 'b = ""', "b\n=''", "b=", "b=c"])
    expect(read(`<a ${valued}>`)).toEqual([[true, valued]]);
  expect(read('<a b c="=" d>').map(([hasValue]) => hasValue)).toEqual([
    false,
    true,
    false,
  ]);
  // The whole attribute is written over, its `=` too.
  const html = "<a b=>x</a>";
  expect(setAttribute(html, parseSource(html)[0]!, "b", "1")).toBe(
    '<a b="1">x</a>',
  );
});

test("a prop given to a component used in the template is not one the template declares", () => {
  expect(
    declaredProps(`<article>
  <h2 data-bascik-prop-title>Untitled</h2>
  <site-button data-bascik-prop-label="Go" />
  <site-button data-bascik-prop-size="">Go</site-button>
</article>`),
  ).toEqual({ title: "Untitled" });
});

test("elements nested to any depth are walked, in the order of the text", () => {
  const depth = 50_000;
  const tags = [...walk(parseSource(`${"<li>".repeat(depth)}<b></b><i></i>`))];
  expect(tags).toHaveLength(depth + 2);
  expect(tags.slice(-2).map((each) => each.tag)).toEqual(["b", "i"]);
});
