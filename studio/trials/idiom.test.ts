import { describe, expect, test } from "vitest";
import {
  checkIdiom,
  classesOnComponentTags,
  countStyleAttributes,
  hardCodedValues,
  rawColors,
  repeatedMarkup,
  styleCount,
  tokenReferences,
  variantNames,
} from "./idiom.ts";

const TOKENS = [
  { name: "--space-3", value: "1rem" },
  { name: "--color-accent", value: "light-dark(#2457d6, #8ab0ff)" },
  { name: "--radius", value: "0.5rem" },
];

describe("style attributes", () => {
  test("counts each start tag with a style attribute, in any case or quoting", () => {
    expect(
      countStyleAttributes(
        `<p style="color: red">a</p><div STYLE='x'><span style=y>b</span></div>`,
      ),
    ).toBe(3);
  });
  test("a <style> element and the word style in text are not attributes", () => {
    expect(
      countStyleAttributes(
        `<style>.a { color: red; }</style><p data-style="x">style="no"</p>`,
      ),
    ).toBe(0);
  });
});

describe("repeated markup", () => {
  const card = (title: string) =>
    `<article class="card"><h2>${title}</h2><p>$7</p><a href="/order">Order</a></article>`;

  test("the same shape three times is found once, at its outermost element", () => {
    const found = repeatedMarkup(
      `<main>${card("Sourdough")}${card("Rye")}${card("Knot")}</main>`,
    );
    expect(found).toEqual([{ signature: "article.card(h2,p,a)", count: 3 }]);
  });
  test("twice is not repeated, and text differences do not matter", () => {
    expect(repeatedMarkup(`<main>${card("A")}${card("B")}</main>`)).toEqual([]);
  });
  test("component tags are the idiom and never count", () => {
    const tag = `<book-card data-bascik-prop-title="A"><b>a</b><i>b</i><u>c</u></book-card>`;
    expect(repeatedMarkup(`<main>${tag}${tag}${tag}</main>`)).toEqual([]);
  });
  test("a shape with fewer than three elements inside is too small to count", () => {
    const item = `<li><a href="/">Home</a></li>`;
    expect(repeatedMarkup(`<ul>${item}${item}${item}${item}</ul>`)).toEqual([]);
  });
});

describe("hard-coded values", () => {
  test("a length or color in a component's style equal to a token is found", () => {
    const html = `<style>
  .card { padding: 1rem; border-radius: 0.5rem; color: #2457D6; }
</style><article class="card"></article>`;
    expect(hardCodedValues(html, TOKENS)).toEqual([
      { value: "1rem", token: "--space-3" },
      { value: "0.5rem", token: "--radius" },
      { value: "#2457D6", token: "--color-accent" },
    ]);
  });
  test("values no token has, var() references and custom property lines pass", () => {
    const html = `<style>
  .card { padding: var(--space-3); margin: 3px; color: #123456; gap: var(--space-3, 1rem); }
  .card { --local: 1rem; }
</style>`;
    expect(hardCodedValues(html, TOKENS)).toEqual([]);
  });
  test("markup outside <style> is not read", () => {
    expect(hardCodedValues(`<p>1rem</p>`, TOKENS)).toEqual([]);
  });
});

test("raw colors are every literal color, token or not, outside var() fallbacks", () => {
  expect(
    rawColors(
      `<style>.a { color: #f8f6f0; background: rgb(0 0 0 / 0.5); border-color: var(--x, #fff); --y: #000; }</style>`,
    ),
  ).toEqual(["#f8f6f0", "rgb(0 0 0 / 0.5)"]);
});

test("variant names come from [data-variant] selectors, once each", () => {
  expect(
    variantNames(
      `.card[data-variant="featured"] {} .card[data-variant='featured'] .t {} .x[data-variant=quiet] {}`,
    ),
  ).toEqual(["featured", "quiet"]);
});

test("token references are the names inside var()", () => {
  expect(tokenReferences("a: var(--space-3); b: var( --x, var(--y))")).toEqual([
    "--space-3",
    "--x",
    "--y",
  ]);
});

test("a class on a component tag is found; a class on plain markup is not", () => {
  expect(
    classesOnComponentTags(
      `<book-card class="featured" /><p class="lead">a</p>`,
    ),
  ).toEqual([{ tag: "book-card", value: "featured" }]);
});

describe("checkIdiom", () => {
  const before = {
    "src/pages/index.html": `<main><book-card /></main>`,
    "src/components/book-card/book-card.html": `<style>.card{}</style><article class="card"></article>`,
    "../components/site-header/site-header.html": `<header></header>`,
  };

  test("reports what was created against the start, and the tokens used", () => {
    const after = {
      ...before,
      "src/pages/index.html": `<main><book-card data-variant="featured" /><p style="color: red">x</p></main>`,
      "src/components/book-card/book-card.html": `<style>.card{padding: var(--space-3)} .card[data-variant="featured"]{color: var(--color-accent)}</style><article class="card"></article>`,
      "src/components/book-card-featured/book-card-featured.html": `<article></article>`,
      "src/lib/links.ts": "export const links = [];",
      "src/pages/css/styles.css":
        ".x [data-testid=site-header] { display: grid; }",
    };
    const idiom = checkIdiom(before, after, TOKENS);
    expect(styleCount(idiom)).toBe(1);
    expect(idiom.styleAttributes).toEqual([
      { file: "src/pages/index.html", count: 1 },
    ]);
    expect(idiom.components.all).toEqual([
      "book-card",
      "book-card-featured",
      "site-header",
    ]);
    expect(idiom.components.created).toEqual(["book-card-featured"]);
    expect(idiom.copiedComponents).toEqual(["book-card-featured"]);
    expect(idiom.variants).toEqual({
      all: ["book-card:featured"],
      created: ["book-card:featured"],
    });
    expect(idiom.tokensUsed).toEqual(["--color-accent", "--space-3"]);
    expect(idiom.globalCssChanged).toEqual(["src/pages/css/styles.css"]);
  });

  test("nothing changed is nothing created", () => {
    const idiom = checkIdiom(before, before, TOKENS);
    expect(idiom.components.created).toEqual([]);
    expect(idiom.variants.created).toEqual([]);
    expect(styleCount(idiom)).toBe(0);
  });
});
