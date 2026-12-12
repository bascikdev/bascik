import { expect, test } from "vitest";
import {
  MAX_LITERAL_COLORS,
  styleWarnings,
  withWarnings,
} from "./style-warnings.ts";

const TOKENS = [
  {
    name: "--color-accent",
    value: "light-dark(#b4512c, #e8875f)",
    kind: "color",
  },
  { name: "--color-text", value: "#1d1b19", kind: "color" },
  { name: "--space-3", value: "1rem", kind: "length" },
];

test("a literal the site has a token for is named, with its line and the token", () => {
  const html = [
    "<style>",
    "  .card {",
    "    color: #B4512C;",
    "    padding: 1rem 2rem;",
    "    --local: #1d1b19;",
    "    margin: var(--space-3, 1rem);",
    "  }",
    "</style>",
    '<article class="card">Book</article>',
  ].join("\n");
  expect(styleWarnings(html, TOKENS)).toEqual([
    "token-value: line 3: #B4512C is the site's token --color-accent. Write var(--color-accent).",
    "token-value: line 4: 1rem is the site's token --space-3. Write var(--space-3).",
  ]);
});

test("a component's own palette is a warning only when the site has color tokens", () => {
  const colors = Array.from(
    { length: MAX_LITERAL_COLORS + 1 },
    (_, i) => `  .c${i} { color: #00000${i}; }`,
  );
  const html = ["<style>", ...colors, "</style>", "<div>Hi</div>"].join("\n");
  const warnings = styleWarnings(html, TOKENS);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatch(
    /^many-colors: 7 literal colors \(more than 6\) while the site has 2 color tokens: #000000 \(line 2\), #000001 \(line 3\),/,
  );
  // Six is allowed; and a site with no color tokens gets no such warning.
  expect(
    styleWarnings(
      ["<style>", ...colors.slice(1), "</style>", "<div>Hi</div>"].join("\n"),
      TOKENS,
    ),
  ).toEqual([]);
  expect(styleWarnings(html, [TOKENS[2]!])).toEqual([]);
});

test("page-sized markup is a warning; a site header alone is not", () => {
  const page =
    "<div><header>Bakery</header><main><section>A</section></main><footer>©</footer></div>";
  expect(styleWarnings(page, [])).toEqual([
    "page-sized: the markup has a <main> and a <header> and a <footer>, so it is a page, not a component. Keep the site's own header and footer components in the page, and split the rest into one component per section that the page lists.",
  ]);
  expect(
    styleWarnings("<div>" + "<section>x</section>".repeat(4) + "</div>", [])[0],
  ).toContain("4 <section> elements (more than 3)");
  expect(
    styleWarnings(
      '<!-- Every page needs <main id="main"> --><header><nav>Home</nav></header>',
      [],
    ),
  ).toEqual([]);
  expect(
    styleWarnings("<div>" + "<section>x</section>".repeat(3) + "</div>", []),
  ).toEqual([]);
});

test("CSS that mentions <main> in a comment or a selector is not markup", () => {
  expect(
    styleWarnings(
      "<style>/* <main> */ main { padding: 0; }</style><section>x</section>",
      [],
    ),
  ).toEqual([]);
});

test("warnings follow the answer, and no warnings leave it as it was", () => {
  expect(withWarnings("Wrote the component <x>.", [])).toBe(
    "Wrote the component <x>.",
  );
  expect(withWarnings("Wrote the component <x>.", ["a", "b"])).toBe(
    "Wrote the component <x>.\nWarnings (written anyway; fix these):\n- a\n- b",
  );
});
