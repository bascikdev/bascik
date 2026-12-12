import { expect, test } from "vitest";
import {
  addRule,
  readRule,
  readScoped,
  rootCustomProperties,
  scopedSelector,
  setRule,
  setScoped,
  variantBase,
  variantSelector,
  variantsOf,
} from "./css.ts";
import { parseSource, walk } from "./source.ts";

const CARD = `<style>
  /* The card. */
  .card {
    padding: 1rem;
    border: 1px solid #d8d4cc;
  }
  .card:hover {
    color: blue;
  }
  @media (width < 40rem) {
    .title {
      font-size: 1rem;
    }
  }
  .title {
    margin: 0;
    font-size: 1.125rem;
  }
</style>
<article class="card wide">
  <h2 class="title">Untitled</h2>
  <p>By</p>
  <footer><p>Shelf</p></footer>
</article>
`;

const find = (html: string, tag: string, nth = 0) =>
  [...walk(parseSource(html))].filter((each) => each.tag === tag)[nth]!;

test("an element's rule is its first class, or its tag when it is the only one", () => {
  expect(scopedSelector(CARD, find(CARD, "article"))).toBe(".card");
  expect(scopedSelector(CARD, find(CARD, "footer"))).toBe("footer");
  expect(() => scopedSelector(CARD, find(CARD, "p"))).toThrow(
    "has no class, and the component has 2 of them",
  );
});

test("only the rule with exactly that selector is read", () => {
  expect(readScoped(CARD, find(CARD, "article"))).toEqual({
    padding: "1rem",
    border: "1px solid #d8d4cc",
  });
  // Not the one inside @media.
  expect(readScoped(CARD, find(CARD, "h2"))).toEqual({
    margin: "0",
    "font-size": "1.125rem",
  });
  expect(readScoped(CARD, find(CARD, "footer"))).toEqual({});
});

test("a value is replaced in place, and nothing else changes", () => {
  const out = setScoped(CARD, find(CARD, "h2"), "font-size", "2rem");
  expect(out).toBe(CARD.replace("font-size: 1.125rem", "font-size: 2rem"));
});

test("a new property is added to the rule, and removed again exactly", () => {
  const added = setScoped(CARD, find(CARD, "article"), "color", "#b4512c");
  expect(added).toBe(
    CARD.replace(
      "    border: 1px solid #d8d4cc;\n",
      "    border: 1px solid #d8d4cc;\n    color: #b4512c;\n",
    ),
  );
  expect(setScoped(added, find(added, "article"), "color", "")).toBe(CARD);
  expect(setScoped(CARD, find(CARD, "article"), "color", null)).toBe(CARD);
});

test("a rule is made when there is none, and a style block when there is none", () => {
  const out = setScoped(CARD, find(CARD, "footer"), "margin", "1rem 0 0");
  expect(out).toBe(
    CARD.replace(
      "  }\n</style>",
      "  }\n  footer {\n    margin: 1rem 0 0;\n  }\n</style>",
    ),
  );
  expect(readScoped(out, find(out, "footer"))).toEqual({ margin: "1rem 0 0" });

  const bare = `<section class="hero"><h1>Hi</h1></section>\n`;
  const styled = setScoped(bare, find(bare, "h1"), "color", "red");
  expect(styled).toBe(
    `<style>\n  h1 {\n    color: red;\n  }\n</style>\n${bare}`,
  );
});

test("one-line rules, a missing last semicolon and strings with braces", () => {
  const html = `<style>\n  .a { color: red }\n  .b { content: "}"; }\n</style>\n<p class="a">x</p><p class="b">y</p>\n`;
  const out = setScoped(html, find(html, "p", 0), "margin", "0");
  expect(readScoped(out, find(out, "p", 0))).toEqual({
    color: "red",
    margin: "0",
  });
  expect(readScoped(out, find(out, "p", 1))).toEqual({ content: '"}"' });
  const again = setScoped(out, find(out, "p", 1), "color", "blue");
  expect(readScoped(again, find(again, "p", 1))).toEqual({
    content: '"}"',
    color: "blue",
  });
});

test("a value that is not one value is refused", () => {
  for (const bad of [
    "red; } .x { color: blue",
    "red /* x",
    "a;b",
    "red\\",
    "x;",
  ]) {
    expect(() => setScoped(CARD, find(CARD, "h2"), "color", bad)).toThrow(
      "is not one CSS value",
    );
  }
  expect(() => setScoped(CARD, find(CARD, "h2"), "co lor", "red")).toThrow(
    "is not a CSS property name",
  );
});

test("a property written twice in the rule is not guessed at", () => {
  const html = `<style>\n  .card {\n    color: red !important;\n    color: blue;\n  }\n</style>\n<p class="card">x</p>\n`;
  expect(() => setScoped(html, find(html, "p"), "color", "green")).toThrow(
    "sets color 2 times",
  );
});

const VARIANTS = `<style>
  .card {
    padding: 1rem;
  }
  .card[data-variant="featured"] {
    border-color: gold;
  }
  .card[data-variant='quoted'] {
    color: red;
  }
  .card[data-variant="featured"] .title {
    color: gold;
  }
  @media (width < 40rem) {
    .card[data-variant="narrow"] {
      padding: 0;
    }
  }
  .card[data-variant="on-sale"] {
  }
  .card[data-variant="featured"] {
    border-width: 2px;
  }
  .featured {
    color: blue;
  }
</style>
<article class="card">
  <h2 class="title">Untitled</h2>
</article>
`;

test('a variant is a top-level rule written exactly as the root\'s rule with [data-variant="name"]', () => {
  const base = variantBase(VARIANTS, "book-card");
  expect(base).toBe(".card");
  // Single quotes, a longer selector, a rule inside @media and a class of
  // the same name are not variants; a name written twice is one variant.
  expect(variantsOf(VARIANTS, base)).toEqual(["featured", "on-sale"]);
  // The last rule of the selector is the one read, as in CSS.
  expect(readRule(VARIANTS, variantSelector(base, "featured"))).toEqual({
    "border-width": "2px",
  });
  expect(variantsOf("<article></article>", "article")).toEqual([]);
});

test("a variant is written under the root's class, or its tag when it is the only one", () => {
  expect(
    variantBase("<style></style>\n<aside><p>Note</p></aside>", "x-note"),
  ).toBe("aside");
  // Bascik forwards to the first element that is not a <style>, <script>,
  // <link> or <meta>.
  expect(
    variantBase(
      '<link rel="preload" href="/a.css" />\n<nav class="bar"></nav>',
      "x-bar",
    ),
  ).toBe(".bar");
});

test.each([
  ["Just text", "<x-a> has no root element to put a variant on."],
  [
    "<book-card></book-card>",
    "The root of <x-a> is the component <book-card>.",
  ],
  [
    '<article data-variant="fixed"></article>',
    "The root of <x-a> sets data-variant itself, and a root's own value wins",
  ],
  [
    "<div><div></div></div>",
    "A variant is written under the root's rule, and This <div> has no class, and the component has 2 of them",
  ],
])("a component that cannot take a variant says why: %s", (html, message) => {
  expect(() => variantBase(html, "x-a")).toThrow(message);
});

test("a new variant is an empty rule at the end of the style block, or a new style block", () => {
  const added = addRule(CARD, '.card[data-variant="featured"]');
  expect(added).toBe(
    CARD.replace(
      "  }\n</style>",
      '  }\n  .card[data-variant="featured"] {\n  }\n</style>',
    ),
  );
  expect(() => addRule(added, '.card[data-variant="featured"]')).toThrow(
    "already has a rule",
  );
  const bare = '<article class="card"></article>\n';
  expect(addRule(bare, '.card[data-variant="x"]')).toBe(
    `<style>\n  .card[data-variant="x"] {\n  }\n</style>\n${bare}`,
  );
  // Its properties are then set like any rule's, and only its own.
  const filled = setRule(
    added,
    '.card[data-variant="featured"]',
    "color",
    "var(--color-accent)",
  );
  expect(filled).toContain(
    '  .card[data-variant="featured"] {\n    color: var(--color-accent);\n  }\n</style>',
  );
  expect(readRule(filled, ".card")).toEqual(readRule(CARD, ".card"));
});

test("tokens are the custom properties of :root and html, and at-rules are counted, not read", () => {
  const { declarations, skipped } = rootCustomProperties(`@import "x.css";
/* :root { --in-comment: 1px; } */
:root {
  color-scheme: light dark;
  --color-bg: light-dark(#fff, #000);
  --space-1: 0.25rem;
  --empty: ;
}
html, :root { --font-sans: system-ui, sans-serif; }
:root[data-theme="dark"] { --color-bg: #000; }
.card { --card-pad: 1rem; }
@media (prefers-color-scheme: dark) {
  :root { --color-bg: #111; }
}
@supports (color: oklch(0 0 0)) { .a { color: red; } }
@layer base { :root { --layered: 1px; } }
`);
  expect(declarations).toEqual([
    { name: "--color-bg", value: "light-dark(#fff, #000)" },
    { name: "--space-1", value: "0.25rem" },
    { name: "--font-sans", value: "system-ui, sans-serif" },
  ]);
  expect(skipped).toBe(2);
});
