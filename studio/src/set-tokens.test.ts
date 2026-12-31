import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { lastChange } from "./changes.ts";
import { setRootCustomProperties, tokenDeclarations } from "./css.ts";
import { withSide } from "../app/src/components/studio-inspector/color.ts";
import { setToken, setTokens } from "./set-tokens.ts";
import { notChecked, testProject } from "./test-project.ts";
import { studioTools } from "./tools.ts";

const SHEET = `/* tokens */
:root {
  color-scheme: light dark;
  --color-accent: light-dark(#2457d6, #8ab0ff);
  --font-sans: system-ui, sans-serif;
}

a {
  color: var(--color-accent);
}
`;

test("declarations are read as --name: value; and anything else is said", () => {
  expect(
    tokenDeclarations(
      " --color-accent: light-dark(#b5541c, #f0a070); /* warm */ --font-sans: Georgia, serif ",
    ),
  ).toEqual([
    { name: "--color-accent", value: "light-dark(#b5541c, #f0a070)" },
    { name: "--font-sans", value: "Georgia, serif" },
  ]);
  expect(() => tokenDeclarations("color: red;")).toThrow(
    "color is not a custom property: a token's name starts with --.",
  );
  expect(() => tokenDeclarations("--a: 1; a { color: red }")).toThrow(
    "Write only declarations",
  );
  expect(() => tokenDeclarations("--a:;")).toThrow("--a has no value.");
  expect(() => tokenDeclarations("  ")).toThrow("No tokens given.");
  expect(() => tokenDeclarations("just words")).toThrow("Not a declaration");
});

test("a token is changed where it is written, and nothing else moves", () => {
  const { css, changes } = setRootCustomProperties(SHEET, [
    { name: "--color-accent", value: "light-dark(#b5541c, #f0a070)" },
  ]);
  expect(css).toBe(
    SHEET.replace(
      "light-dark(#2457d6, #8ab0ff)",
      "light-dark(#b5541c, #f0a070)",
    ),
  );
  expect(changes).toEqual([
    {
      name: "--color-accent",
      before: "light-dark(#2457d6, #8ab0ff)",
      after: "light-dark(#b5541c, #f0a070)",
    },
  ]);
});

test("a light-dark token takes both values again, or is refused with what to write", () => {
  expect(() =>
    setRootCustomProperties(SHEET, [
      { name: "--color-accent", value: "#b5541c" },
    ]),
  ).toThrow(
    "--color-accent is light-dark(#2457d6, #8ab0ff), a light and a dark value. Give both: --color-accent: light-dark(<light>, <dark>);",
  );
});

test("a new token goes at the end of the first :root rule, a missing semicolon mended", () => {
  const { css } = setRootCustomProperties(":root {\n  --a: 1\n}\n", [
    { name: "--a", value: "2" },
    { name: "--b", value: "3" },
  ]);
  expect(css).toBe(":root {\n  --a: 2;\n  --b: 3;\n}\n");
  expect(
    setRootCustomProperties("body { margin: 0 }\n", [
      { name: "--b", value: "3" },
    ]).css,
  ).toBe(":root {\n  --b: 3;\n}\n\nbody { margin: 0 }\n");
  expect(() =>
    setRootCustomProperties(SHEET, [
      { name: "--a", value: "1" },
      { name: "--a", value: "2" },
    ]),
  ).toThrow("--a is given twice.");
});

test("only top-level :root rules: a dark-theme rule's token is not the one changed", () => {
  const css = `:root { --x: 1; }\n:root[data-theme="dark"] { --x: 2; }\n@media (min-width: 1px) { :root { --x: 3; } }\n`;
  expect(setRootCustomProperties(css, [{ name: "--x", value: "9" }]).css).toBe(
    css.replace("--x: 1;", "--x: 9;"),
  );
});

function site() {
  return testProject({
    "src/components/site-head/site-head.html":
      '<head><link rel="stylesheet" href="/css/styles.css" /></head>',
    "src/pages/css/styles.css": SHEET,
    "src/pages/index.html": "<site-head></site-head><h1>Home</h1>",
    "src/pages/about.html": "<site-head></site-head><h1>About</h1>",
    "src/pages/plain.html": "<h1>No stylesheet</h1>",
  });
}

test("set_tokens writes the global stylesheet, says old and new values and the pages it styles, and marks them on the canvas", async () => {
  const project = site();
  const tool = studioTools(project).find((each) => each.name === "set_tokens")!;
  const answer = await tool.run({
    tokens:
      "--color-accent: light-dark(#b5541c, #f0a070); --color-surface: #fbf4ea;",
  });
  expect(answer).toBe(
    [
      "Set in src/pages/css/styles.css:",
      "--color-accent: light-dark(#2457d6, #8ab0ff) -> light-dark(#b5541c, #f0a070)",
      "--color-surface: added, #fbf4ea",
      "It styles 2 pages: about.html, index.html.",
    ].join("\n") + notChecked("about.html, index.html"),
  );
  const written = readFileSync(
    join(project.root, "src/pages/css/styles.css"),
    "utf8",
  );
  expect(written).toContain("--color-accent: light-dark(#b5541c, #f0a070);");
  expect(written).toContain(
    "  --font-sans: system-ui, sans-serif;\n  --color-surface: #fbf4ea;\n}",
  );
  expect((await lastChange(project))?.pages).toEqual([
    "about.html",
    "index.html",
  ]);
});

test("set_tokens refuses a stylesheet that is not global, and a site without one", async () => {
  await expect(
    setTokens(site(), "--a: 1;", "src/pages/other.css"),
  ).rejects.toThrow(
    "src/pages/other.css is not one of the site's global stylesheets: src/pages/css/styles.css.",
  );
  await expect(
    setTokens(
      testProject({ "src/pages/index.html": "<h1>Hi</h1>" }),
      "--a: 1;",
    ),
  ).rejects.toThrow("The site has no global stylesheet");
});

test("set_tokens does not write over a change made while it worked", async () => {
  const project = site();
  const path = join(project.root, "src/pages/css/styles.css");
  // Another writer saves the file between the read and the write: the
  // check reads it again just before the rename.
  const { writeIfUnchanged } = await import("./project.ts");
  writeFileSync(path, SHEET + "/* edited */\n");
  await expect(
    writeIfUnchanged(
      path,
      SHEET,
      SHEET + "x",
      "styles.css changed since it was read. Call set_tokens again.",
    ),
  ).rejects.toThrow(
    "styles.css changed since it was read. Call set_tokens again.",
  );
  expect(readFileSync(path, "utf8")).toBe(SHEET + "/* edited */\n");
});

test("a token set from a drawing of it is refused when the stylesheet now has another value", async () => {
  const project = site();
  const sheet = join(project.pagesDir, "css/styles.css");
  const was = "light-dark(#2457d6, #8ab0ff)";
  // A pick on the dark side keeps the light side as written.
  const next = withSide(was, "dark", "#f0a070");
  const done = await setToken(project, "--color-accent", next, was);
  expect(done.changes).toEqual([
    { name: "--color-accent", before: was, after: next },
  ]);
  expect(done.pages).toEqual(["about.html", "index.html"]);
  const now = SHEET.replace(was, "light-dark(#2457d6, #f0a070)");
  expect(readFileSync(sheet, "utf8")).toBe(now);
  // Drawn from the old value: the stylesheet changed since.
  await expect(
    setToken(project, "--color-accent", withSide(was, "light", "#b5541c"), was),
  ).rejects.toThrow(
    "--color-accent changed since it was drawn: it is light-dark(#2457d6, #f0a070) in src/pages/css/styles.css. Select the element again.",
  );
  // One token only: a value cannot carry a second declaration in.
  await expect(
    setToken(project, "--color-accent", "red; --font-sans: serif", next),
  ).rejects.toThrow("Give one token's name and its value.");
  await expect(
    setToken(project, "--color-accent", "red; } body {", next),
  ).rejects.toThrow("Write only declarations");
  // One value for a light-dark() token is refused, as set_tokens refuses it.
  await expect(
    setToken(project, "--color-accent", "#b5541c", next),
  ).rejects.toThrow("a light and a dark value");
  expect(readFileSync(sheet, "utf8")).toBe(now);
});
