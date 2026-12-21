import { expect, test } from "vitest";
import { changedMarks, MAX_MARKS } from "./changed-marks.ts";

const FILE = "src/pages/index.html";
const page = (body: string) => `<!doctype html>
<html lang="en">
  <head>
    <title>Staff picks</title>
  </head>
  <body>
    <main>
${body}
    </main>
  </body>
</html>
`;
const BASE = page(`      <h1>Staff picks</h1>
      <book-card data-bascik-prop-title="Dune" />
      <section class="more">
        <p>Open <strong>every</strong> day.</p>
        <a href="/about">About</a>
      </section>`);
const marks = (after: string, before = BASE) =>
  changedMarks(before, after, FILE);

test("the same but for white space marks nothing", () => {
  expect(marks(BASE.replace(/\n {6}/g, "\n    "))).toEqual([]);
});

test("the mark lands on the smallest element that changed", () => {
  // Its own text: the heading.
  expect(marks(BASE.replace("Staff picks</h1>", "Our picks</h1>"))).toEqual([
    `${FILE}:8:7`,
  ]);
  // A prop: the component's tag.
  expect(marks(BASE.replace('title="Dune"', 'title="Emma"'))).toEqual([
    `${FILE}:9:7`,
  ]);
  // Deep inside: the <strong>, not the section or the paragraph.
  expect(marks(BASE.replace("every", "each"))).toEqual([`${FILE}:11:17`]);
  // An attribute of a nested element: that element.
  expect(marks(BASE.replace('href="/about"', 'href="/us"'))).toEqual([
    `${FILE}:12:9`,
  ]);
});

test("added is marked; removed marks the parent; two changes give two marks", () => {
  expect(
    marks(
      BASE.replace(
        "<h1>Staff picks</h1>",
        "<h1>Staff picks</h1>\n      <p>New this week.</p>",
      ),
    ),
  ).toEqual([`${FILE}:9:7`]);
  // The link is gone: the section it was in.
  expect(
    marks(BASE.replace('        <a href="/about">About</a>\n', "")),
  ).toEqual([`${FILE}:10:7`]);
  expect(
    marks(
      BASE.replace("Staff picks</h1>", "Picks</h1>").replace("every", "each"),
    ),
  ).toEqual([`${FILE}:8:7`, `${FILE}:11:17`]);
});

test("a script or style draws nothing, so it is not marked", () => {
  const withScript = BASE.replace("</main>", "</main><script>one()</script>");
  // A page's script: the dev server marks neither <html> nor <body>, so
  // the page's top blocks stand for it.
  expect(marks(withScript.replace("one()", "two()"), withScript)).toEqual([
    `${FILE}:7:5`,
  ]);
  // A block taken from the body: the blocks that are left.
  expect(
    changedMarks(
      "<body>\n<p>a</p>\n<p>b</p>\n</body>",
      "<body>\n<p>a</p>\n</body>",
      FILE,
    ),
  ).toEqual([`${FILE}:2:1`]);
  // A class on <body> and a block changed: the block, once.
  expect(
    changedMarks(
      "<body>\n<p>a</p>\n</body>",
      '<body class="dark">\n<p>b</p>\n</body>',
      FILE,
    ),
  ).toEqual([`${FILE}:2:1`]);
  // A component: its style changed, so its root stands for the change.
  const card = `<style>\n  .card { color: red; }\n</style>\n<article class="card"><h2>Title</h2></article>\n`;
  expect(
    changedMarks(card, card.replace("red", "blue"), "src/components/c/c.html"),
  ).toEqual(["src/components/c/c.html:4:1"]);
  expect(
    changedMarks(
      card,
      card.replace("Title", "Name"),
      "src/components/c/c.html",
    ),
  ).toEqual(["src/components/c/c.html:4:23"]);
});

test("a whole rewrite marks at most MAX_MARKS elements, in order", () => {
  const many = (word: string) =>
    page(
      Array.from({ length: 40 }, (_, i) => `      <p>${word} ${i}</p>`).join(
        "\n",
      ),
    );
  const found = changedMarks(many("old"), many("new"), FILE);
  expect(found).toHaveLength(MAX_MARKS);
  expect(found[0]).toBe(`${FILE}:8:7`);
  expect(found[1]).toBe(`${FILE}:9:7`);
});

test("values with $ tokens and unclosed markup do not throw", () => {
  expect(() =>
    marks(
      BASE.replace("Dune", () => "$1 $& <b>"),
      BASE,
    ),
  ).not.toThrow();
  expect(() => changedMarks("<div><p>a", "<div><p>b</div", FILE)).not.toThrow();
  expect(changedMarks("", "<p>a</p>", FILE)).toEqual([`${FILE}:1:1`]);
  expect(changedMarks("<p>a</p>", "", FILE)).toEqual([]);
});

test("looking stops at MAX_MARKS, and deep or wide markup is not looked into", () => {
  // 5,000 nested elements: no stack overflow, one mark.
  const deep = (word: string) =>
    "<div>".repeat(5000) + word + "</div>".repeat(5000);
  expect(changedMarks(deep("a"), deep("b"), FILE)).toHaveLength(1);
  // A wide rewrite costs no more than its first marks.
  const wide = (word: string) =>
    Array.from(
      { length: 300 },
      (_, i) =>
        `<section>${Array.from({ length: 300 }, (_, j) => `<p>${word} ${i} ${j}</p>`).join("")}</section>`,
    ).join("\n");
  expect(changedMarks(wide("old"), wide("new"), FILE)).toHaveLength(MAX_MARKS);
});
