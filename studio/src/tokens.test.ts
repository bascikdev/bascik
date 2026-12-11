import { expect, test } from "vitest";
import { testProject } from "./test-project.ts";
import { FITS, readTokens, tokenKind } from "./tokens.ts";

test.each([
  // By value first: a color, then a length.
  ["--brand", "#d3ff8d", "color"],
  ["--x", "light-dark(#fff, #121316)", "color"],
  ["--x", "oklch(70% 0.1 120)", "color"],
  ["--x", "transparent", "color"],
  ["--gutter", "1.5rem", "length"],
  ["--x", "0", "length"],
  ["--x", "clamp(1rem, 2vw, 2rem)", "length"],
  ["--x", "-0.5px", "length"],
  // A length is a length, though `text` is a color word.
  ["--text-sm", "0.8125rem", "length"],
  // Then by name: font, color words, length words.
  ["--font-sans", "system-ui, sans-serif", "font"],
  ["--font-weight-bold", "700", "font"],
  ["--color-accent", "var(--blue)", "color"],
  ["--surface", "Canvas", "color"],
  ["--content-width", "var(--wide)", "length"],
  ["--measure", "65ch", "length"],
  ["--ease", "cubic-bezier(0.2, 0, 0, 1)", "other"],
])("%s: %s is a %s token", (name, value, kind) => {
  expect(tokenKind(name, value)).toBe(kind);
});

test("each style field offers the tokens that fit it first", () => {
  expect(FITS.color).toEqual(["color"]);
  expect(FITS.background).toEqual(["color"]);
  for (const property of [
    "padding",
    "margin",
    "gap",
    "border-radius",
    "width",
    "font-size",
  ]) {
    expect(FITS[property]).toEqual(["length"]);
  }
  expect(FITS["font-family"]).toEqual(["font"]);
  expect(FITS["font-weight"]).toEqual(["font"]);
  expect(FITS["text-align"]).toBeUndefined();
});

const STYLES = `:root {
  --color-accent: #2457d6;
  --space-3: 1rem;
}
@media (prefers-color-scheme: dark) {
  :root { --color-accent: #8ab0ff; }
}
`;

test("a stylesheet a component links from src/pages, as the starter site does, is global", async () => {
  const project = testProject({
    "src/pages/index.html": "<site-head /><h1>Home</h1>",
    "src/pages/css/styles.css": STYLES,
    "src/components/site-head/site-head.html":
      '<link rel="stylesheet" href="/css/styles.css?v=2" />',
  });
  expect(await readTokens(project)).toEqual({
    tokens: [
      {
        name: "--color-accent",
        value: "#2457d6",
        file: "src/pages/css/styles.css",
        kind: "color",
      },
      {
        name: "--space-3",
        value: "1rem",
        file: "src/pages/css/styles.css",
        kind: "length",
      },
    ],
    stylesheets: ["src/pages/css/styles.css"],
    skipped: [
      "src/pages/css/styles.css: custom properties inside 1 at-rule block (@media, @supports, @layer) hold only when their condition does, so they are not offered.",
    ],
  });
});

test("a page's relative link is followed from its folder, and the last declaration of a name wins", async () => {
  const project = testProject({
    "src/pages/blog/index.html":
      '<link rel="stylesheet" href="../css/base.css" /><link rel="preload stylesheet" href="theme.css" />',
    "src/pages/css/base.css": ":root { --radius: 4px; --gap: 1rem; }",
    "src/pages/blog/theme.css": "html { --radius: 8px; }",
  });
  const { tokens, stylesheets } = await readTokens(project);
  expect(stylesheets).toEqual([
    "src/pages/css/base.css",
    "src/pages/blog/theme.css",
  ]);
  expect(tokens.map(({ name, value, file }) => [name, value, file])).toEqual([
    ["--radius", "8px", "src/pages/blog/theme.css"],
    ["--gap", "1rem", "src/pages/css/base.css"],
  ]);
});

test("links that cannot be followed are said, and a project without any has no tokens", async () => {
  expect(
    await readTokens(testProject({ "src/pages/index.html": "<h1>Home</h1>" })),
  ).toEqual({ tokens: [], stylesheets: [], skipped: [] });
  const project = testProject({
    "src/pages/index.html": [
      '<link rel="stylesheet" href="https://fonts.example.com/a.css" />',
      '<link rel="stylesheet" href="//cdn.example.com/b.css" />',
      '<link rel="stylesheet" href="/missing.css" />',
      '<link rel="stylesheet" href="/feed.xml" />',
      '<link rel="icon" href="/favicon.svg" />',
    ].join("\n"),
    "src/components/site-head/site-head.html":
      '<link rel="stylesheet" href="css/styles.css" />',
  });
  expect(await readTokens(project)).toEqual({
    tokens: [],
    stylesheets: [],
    skipped: [
      "https://fonts.example.com/a.css is on another site.",
      "//cdn.example.com/b.css is on another site.",
      "/missing.css is not a file in src/pages.",
      "/feed.xml is not a .css file.",
      "css/styles.css in src/components/site-head/site-head.html is relative, and a component's page is not known.",
    ],
  });
});

test("a link that climbs out of src/pages is not read", async () => {
  const project = testProject({
    "src/pages/index.html": '<link rel="stylesheet" href="../secret.css" />',
    "src/secret.css": ":root { --x: 1px; }",
  });
  expect(await readTokens(project)).toMatchObject({
    tokens: [],
    skipped: ["../secret.css leads outside src/pages."],
  });
});
