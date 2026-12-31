/**
 * The text of a `<style>` or `<script>` Bascik writes, read back with parse5 (a spec-compliant
 * HTML parser), the CSS escape rules, and JavaScript itself.
 */
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import {
  minifyInlineStyles,
  minifyScriptTagsInHtml,
} from "./page-minification.ts";
import { scriptText, styleText } from "./raw-text.ts";
import { transformTypeScriptScriptTags } from "./typescript.ts";

/** The text of the one element `html` parses to; throws when it parses to anything else. */
const onlyText = (html: string): string => {
  const { childNodes } = parseFragment(html);
  expect(childNodes, html).toHaveLength(1);
  const [element] = childNodes as DefaultTreeAdapterTypes.Element[];
  return element.childNodes
    .map((node) => ("value" in node ? node.value : ""))
    .join("");
};

/** `css` with its hex escapes of a letter read as CSS reads them. */
const readCssEscapes = (css: string): string =>
  css.replace(/\\(73|53)(?![0-9a-fA-F])\s?/g, (_match, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );

const pieces = (name: string) =>
  fc
    .array(
      fc.constantFrom(
        "<",
        "/",
        "</",
        `</${name}`,
        `</${name.toUpperCase()}`,
        `<${name}`,
        name,
        ">",
        " ",
        "\n",
        "\t",
        "\f",
        "<!--",
        "-->",
        "--",
        "!",
        "s",
        "x",
        '"',
        "é",
      ),
      { maxLength: 14 },
    )
    .map((parts) => parts.join(""));

describe("styleText", () => {
  it.each([
    [
      "a string",
      `.t::before{content:"</style>"}`,
      `.t::before{content:"</\\73tyle>"}`,
    ],
    ["a comment", `/* </style > */a{}`, `/* </\\73tyle > */a{}`],
    [
      "an unquoted url()",
      `a{b:url(data:,</style>)}`,
      `a{b:url(data:,</\\73tyle>)}`,
    ],
    ["outside a string", `a{--x:</style/>}`, `a{--x:</\\73tyle/>}`],
    ["capital letters", `"</STYLE\t"`, `"</\\53TYLE\t"`],
    ["the end, where more CSS may follow", `/* </style`, `/* </\\73tyle`],
  ])("escapes the end tag in %s", (_where, css, expected) => {
    expect(styleText(css)).toBe(expected);
  });

  it.each([
    "",
    `a > b { content: "<style>" }`,
    `"<\\/style>"`,
    `"</styles> </ style>"`,
  ])("leaves %j as it is", (css) => expect(styleText(css)).toBe(css));

  it("is one <style> with the same CSS, whatever the text", () => {
    fc.assert(
      fc.property(pieces("style"), (css) => {
        const text = styleText(css);
        const read = onlyText(`<style>${text}</style>`);
        expect(read).toBe(text);
        expect(readCssEscapes(text)).toBe(css);
        expect(styleText(text)).toBe(text);
      }),
      { numRuns: 1000 },
    );
  });
});

describe("scriptText", () => {
  // Each program returns true when its text still means what was written.
  it.each([
    ["a string", `return "</script>".length === 9`],
    ["a template", "return `</SCRIPT >`.length === 10"],
    ["a comment", `/* </script> */ return true`],
    ["a regular expression", `return /[</script>]/u.test("<")`],
    [
      "a regular expression after <",
      `return 1 </script/.exec("a script").index`,
    ],
    [
      "a name after <, with <!-- before it",
      `let script = 2, s = "<!--"; return 1 <script`,
    ],
    [
      "a group name",
      `return /<!--(?<script>x)/.exec("<!--x").groups.script === "x"`,
    ],
    ["<!-- and then <script", `return "<!-- <script>".length === 13`],
    [
      "a nested script element",
      `return "<!--<script></script>-->".length === 24`,
    ],
  ])("keeps the meaning of %s", (_where, js) => {
    const text = scriptText(js);
    expect(text).not.toBe(js);
    expect(onlyText(`<script>${text}\n</script>`)).toBe(`${text}\n`);
    expect(new Function(text)()).toBe(true);
  });

  it.each([
    "",
    `"<\\/script>"`,
    `document.write("<script>x<\\/script>")`,
    `"<!--"`,
    `"<!-- --> <script>"`,
    `"</scripts>"`,
  ])("leaves %j as it is", (js) => expect(scriptText(js)).toBe(js));

  it("stays valid JSON", () => {
    const value = { title: "</script><!-- <script>" };
    const text = scriptText(JSON.stringify(value));
    expect(
      JSON.parse(onlyText(`<script type="application/json">${text}</script>`)),
    ).toEqual(value);
  });

  // In `</script</script>` the first is no end tag, so unescaped the second
  // would close the inner script and leave the element open.
  it("ends at its own end tag when that follows a last </script at once", () => {
    const text = scriptText("// <!--<script></script");
    expect(onlyText(`<script>${text}</script>`)).toBe(text);
  });

  it("is one <script> with the same code, whatever the text", () => {
    fc.assert(
      fc.property(pieces("script"), (js) => {
        const text = scriptText(js);
        expect(onlyText(`<script>${text}</script>`)).toBe(text);
        expect(onlyText(`<script>${text}\n</script>`)).toBe(`${text}\n`);
        expect(text.replaceAll("\\u0073", "s").replaceAll("\\u0053", "S")).toBe(
          js,
        );
        expect(scriptText(text)).toBe(text);
      }),
      { numRuns: 1000 },
    );
  });
});

describe("where Bascik writes a <style> or <script>", () => {
  // Stands for a minifier that prints a string in its shortest form.
  const plainest = (code: string) => code.replaceAll("<\\/", "</");

  it("a page's <style> after minify.css", async () => {
    const html = `<style>a::before{content:"<\\/style>"}</style>`;
    expect(await minifyInlineStyles(html, plainest)).toBe(
      `<style>a::before{content:"</\\73tyle>"}</style>`,
    );
  });

  it("a page's <script> after minify.js", async () => {
    const html = `<script>a("<\\/script>")</script>`;
    expect(await minifyScriptTagsInHtml(html, plainest)).toBe(
      `<script>a("</\\u0073cript>")</script>`,
    );
  });

  it("a TypeScript block that bundles a file", async () => {
    const html = `<script type="text/typescript">run();</script>`;
    const out = await transformTypeScriptScriptTags(
      html,
      "src/pages/books.html",
      {
        afterCompile: async (code) => `const end = "</script>"; ${code}`,
      },
    );
    expect(onlyText(out)).toContain(`const end = "</\\u0073cript>"; run();`);
  });
});
