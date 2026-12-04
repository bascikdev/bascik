import { describe, expect, it } from "vitest";
import { scriptOpenerPrefixStart } from "./element-content-scan.ts";
import {
  directiveScriptParts,
  removeOutputDirectives,
} from "./output-directives.ts";

describe("removeOutputDirectives", () => {
  it("leaves output without directive scripts unchanged", () => {
    const html =
      '<p>Hi</p><script>window.x = 1</script><post-card data-bascik-prop-title="A"></post-card>';
    expect(removeOutputDirectives(html)).toEqual({ html, removed: [] });
  });

  it.each([
    [
      "data-bascik-build",
      '<script data-bascik-build>import "node:fs"</script>',
    ],
    ["data-bascik-build", "<script data-bascik-build>x()</script>"],
    [
      "data-bascik-server",
      "<script data-bascik-server>export default () => 1</script>",
    ],
    [
      "data-bascik-server",
      '<script type="module" data-bascik-server data-bascik-stream>x</script>',
    ],
    [
      "data-bascik-stream",
      "<script data-bascik-stream>export default async function* () {}</script>",
    ],
    [
      "data-bascik-routes",
      "<script data-bascik-routes>export default () => []</script>",
    ],
    ["data-bascik-build", '<SCRIPT DATA-BASCIK-BUILD src="./x.ts"></SCRIPT >'],
    ["data-bascik-build", "<script data-bascik-build>x()</script\t\n foo>"],
    ["data-bascik-server", "<script data-bascik-server>x()</script/>"],
  ])("removes a printed %s script", (directive, tag) => {
    const result = removeOutputDirectives(`<p>a</p>${tag}<p>b</p>`);
    expect(result.html).toBe("<p>a</p><p>b</p>");
    expect(result.removed).toEqual([directive]);
  });

  it("removes an unclosed directive open tag so no later pass can pair it with a closing tag", () => {
    const result = removeOutputDirectives(
      "<p>a</p><script data-bascik-build>x()",
    );
    expect(result.html).not.toMatch(/data-bascik-build/i);
    expect(result.removed).toEqual(["data-bascik-build"]);
  });

  it("does not treat lookalike attributes or escaped text as directives", () => {
    const html =
      '<script data-bascik-server-id="abc"></script><p data-note="data-bascik-build">&lt;script data-bascik-build&gt;</p>' +
      "<script data-bascik-builder>1</script>";
    expect(removeOutputDirectives(html)).toEqual({ html, removed: [] });
  });

  it("is safe with replacement tokens in surrounding text", () => {
    const result = removeOutputDirectives(
      "<p>$1 $& $`</p><script data-bascik-build>x</script><p>$'</p>",
    );
    expect(result.html).toBe("<p>$1 $& $`</p><p>$'</p>");
  });

  it.each([
    [
      "a directive nested in another tag (F1)",
      "<scr<script data-bascik-build></script>ipt data-bascik-build>x()</script>",
      "&lt;script data-bascik-build>x()</script>",
    ],
    [
      "a directive after `/` (F3)",
      "<script/ data-bascik-server>x</script>",
      "",
    ],
    [
      "a directive with an empty value (F3)",
      "<script data-bascik-server=>x</script>",
      "",
    ],
    [
      "a directive after an attribute with no name (F3)",
      "<script =x data-bascik-stream>x</script>",
      "",
    ],
    [
      "a directive after `/` and another attribute",
      '<script/type="module" data-bascik-stream>x</script>',
      "",
    ],
    [
      "a value of only a no-break space (F4)",
      "<script data-bascik-build=\u00a0>x</script>",
      "",
    ],
    [
      "a vertical tab as another attribute's value (F4)",
      "<script x=\v data-bascik-build>x</script>",
      "",
    ],
  ])("removes %s whole", (_case, printed, expected) => {
    expect(removeOutputDirectives(`<p>a</p>${printed}`).html).toBe(
      `<p>a</p>${expected}`,
    );
  });

  it.each([
    ["a trailing <", "<p>1 <", "<p>1 &lt;"],
    ["a trailing <scr", "<p>x</p><scr", "<p>x</p>&lt;scr"],
    ["a trailing <SCRIPT", "<p>x</p><SCRIPT", "<p>x</p>&lt;SCRIPT"],
    [
      "an open tag the output does not finish",
      '<p>x</p><script type="module" src="',
      '<p>x</p>&lt;script type="module" src="',
    ],
  ])(
    "writes %s as text, so a neighbor's output cannot finish the tag (F2)",
    (_case, printed, expected) => {
      expect(removeOutputDirectives(printed).html).toBe(expected);
    },
  );

  it("guards the text kept before a removed directive the same way", () => {
    expect(
      removeOutputDirectives(
        "<p>a</p><<script data-bascik-build>x</script>script data-bascik-server>y</script>",
      ),
    ).toEqual({
      html: "<p>a</p>&lt;script data-bascik-server>y</script>",
      removed: ["data-bascik-build"],
    });
  });

  it("writes a kept script tag that runs across other markup as text", () => {
    // A browser reads `<script x=a'b>` and an empty script; the recognizers'
    // chain reads `'b></script>…'` as a quoted value. A component rendered
    // between them could close the quote early.
    const printed =
      "<script x=a'b></script><x-apos></x-apos> data-bascik-server>x</script>'></script>";
    expect(removeOutputDirectives(printed)).toEqual({
      html: `&lt;${printed.slice(1)}`,
      removed: [],
      escaped: 1,
    });
  });

  it.each([
    [
      "a sidecar placeholder",
      '<script type="text/bascik-server" data-bascik-server-id="server_script_00"></script>',
    ],
    [
      "an unquoted placeholder",
      "<script data-bascik-server-id=s1 type=text/bascik-server></script>",
    ],
  ])("removes %s (F6)", (_case, printed) => {
    expect(removeOutputDirectives(`<p>a</p>${printed}<p>b</p>`)).toEqual({
      html: "<p>a</p><p>b</p>",
      removed: [],
      placeholders: 1,
    });
  });

  it("keeps a placeholder spelling only the adapter's attribute reader took, which nothing runs", () => {
    // The planner reads `type` after tag whitespace only, and an adapter's
    // site graph serves only what the planner reads (site-graph-paths.ts).
    const html =
      "<p>a</p><script x=\u00a0type=text/bascik-server data-bascik-server-id=s1></script>";
    expect(removeOutputDirectives(html)).toEqual({ html, removed: [] });
  });

  it("removes the rest of the output after a directive tag with no `>`", () => {
    expect(
      removeOutputDirectives('<p>a</p><script data-bascik-build x="> <p>b</p>'),
    ).toEqual({ html: "<p>a</p>", removed: ["data-bascik-build"] });
  });

  it.each([
    ["a plain client script", '<script type="module" async>run()</script>'],
    [
      "a client script as Prettier wraps it",
      '<script\n  type="module"\n  src="/x.js"\n></script\n>',
    ],
    [
      "a script tag printed by a script",
      `<script>document.write('<script src="a.js"><\\/script>')</script>`,
    ],
    ["escaped directive text", "<p>&lt;script data-bascik-build&gt;</p>"],
    ["a less-than sign in text", "<p>a < b</p>"],
  ])("keeps %s as written", (_case, html) => {
    expect(removeOutputDirectives(html)).toEqual({ html, removed: [] });
  });

  it.each([
    [
      "a `<` that starts no markup in an attribute value",
      '<script src="/w.js" onload="if (a < b) init()"></script>',
    ],
    [
      "script tag text in a client script's code",
      '<script>s.replace(/<script /g, "")</script>',
    ],
    [
      "a bogus comment in a script tag's chain, which no pass edits",
      "<script x=a'b><?'?>' data-bascik-server>x</script>",
    ],
  ])("keeps %s, which no later pass edits", (_case, html) => {
    expect(removeOutputDirectives(html)).toEqual({ html, removed: [] });
  });

  it.each([
    [
      "a regular expression before a template literal",
      "<script>const re = /<script/gi; el.innerHTML = `<div>${x}</div>`;</script>",
    ],
    [
      "a string before a string holding markup",
      "<script>if (html.indexOf('<script ') !== -1) warn('<b>unsafe</b>')</script>",
    ],
    [
      "an array of tag names",
      "<script>var tags = ['<script ', '<iframe '];</script>",
    ],
    [
      "a sanitizer",
      '<script type="module">s.replace(/<script/gi, "x"); el.innerHTML = "<b>hi</b>"</script>',
    ],
    [
      "a JSON string",
      '<script type="application/ld+json">{"a":"<script x","b":"<b>"}</script>',
    ],
    [
      "an import map, which holds JSON",
      `<script type="importmap">{"imports":{"<script x'":"/a.js"}}</script>`,
    ],
  ])(
    "writes script tag text in a printed script's code (%s) as <\\u0073cript, which keeps its meaning",
    (_case, printed) => {
      const lt = printed.indexOf("<script", 1);
      expect(removeOutputDirectives(printed)).toEqual({
        html: `${printed.slice(0, lt)}<\\u0073${printed.slice(lt + 2)}`,
        removed: [],
        escapedInCode: 1,
      });
    },
  );

  // A `<script` in code position is `<` and the identifier `script`, which
  // `\u0073cript` also spells; `\u003cscript` there is a SyntaxError.
  it.each([
    [
      "a comparison with a variable named script",
      "var script = 5, a = 1; if (a <script && a) { window.r = 1 } // don't\n",
    ],
    [
      "the same in upper case, a string after it",
      'var SCRIPT = 5, a = 1; window.r = a <SCRIPT/2 ? "<script x\'" : 0;',
    ],
    [
      "a string, a regular expression and a template literal",
      'window.r = ["<script " + \'it\\\'s\', /<script /.test("<script "), `<script ${1}`];',
    ],
  ])(
    "keeps a printed script's code running the same when it holds script tag text (%s)",
    (_case, code) => {
      const printed = `<script>${code}</script><p>a</p>`;
      const { html, escapedInCode } = removeOutputDirectives(printed);
      expect(html).not.toBe(printed);
      expect(escapedInCode).toBeGreaterThan(0);
      const body = html.slice("<script>".length, html.indexOf("</script>"));
      const run = (source: string) => {
        const window: { r?: unknown } = {};
        new Function("window", source)(window);
        return window.r;
      };
      expect(run(body)).toEqual(run(code));
    },
  );

  it("writes script tag text in a printed stylesheet as <\\73 cript, which keeps its meaning in CSS", () => {
    expect(
      removeOutputDirectives(
        '<style>.a::before{content:"<script x"}</style><p>"</p>',
      ),
    ).toEqual({
      html: '<style>.a::before{content:"<\\73 cript x"}</style><p>"</p>',
      removed: [],
      escapedInCode: 1,
    });
    // Upper case, and a stylesheet with attributes.
    expect(
      removeOutputDirectives(
        "<STYLE media=\"print\">a{content:'<SCRIPT x'}</STYLE>",
      ).html,
    ).toBe("<STYLE media=\"print\">a{content:'<\\53 CRIPT x'}</STYLE>");
  });

  it.each([
    [
      "in an <xmp>, whose text has no escape",
      '<xmp><script x"</xmp>',
      '<xmp>&lt;script x"</xmp>',
    ],
    [
      "in a stylesheet the output does not close",
      '<style>a{content:"<script x"}',
      '<style>a{content:"&lt;script x"}',
    ],
    [
      "after a stylesheet, in text",
      '<style>a{}</style><p>"<script x</p>',
      '<style>a{}</style><p>"&lt;script x</p>',
    ],
    [
      "in a script inside a stylesheet's text, which is no script",
      '<style>a{content:"<script>"}b{content:"<script x\'"}</style>',
      '<style>a{content:"<script>"}b{content:"<\\73 cript x\'"}</style>',
    ],
  ])("writes script tag text %s", (_case, printed, html) => {
    expect(removeOutputDirectives(printed).html).toBe(html);
  });

  it.each([
    [
      "in a template script, which holds HTML",
      "<script type=\"text/x-template\"><p><script x=a'b></p>'></script>",
    ],
    [
      "in a script the output does not close",
      "<script>var tags = ['<script ', '<iframe '];",
    ],
  ])(
    "writes script tag text that runs across markup %s as &lt;script",
    (_case, printed) => {
      const lt = printed.indexOf("<script", 1);
      expect(removeOutputDirectives(printed)).toEqual({
        html: `${printed.slice(0, lt)}&lt;${printed.slice(lt + 1)}`,
        removed: [],
        escaped: 1,
      });
    },
  );

  it.each([
    [
      "markup in an attribute value",
      '<script type="application/ld+json" data-note="a<b">{"a":1}</script>',
    ],
    [
      "a `<` and a letter in a quoted handler, which counts as markup",
      '<script src="/w.js" onload="if(a<b)init()"></script>',
    ],
    [
      "an apostrophe in an unquoted value, which opens a quote no `'` closes",
      "<script async src=/a.js data-author=O'Brien></script>",
    ],
    [
      "a comment, which the HTML minifier drops, holding the quote that closes the chain",
      `<p title="<script x=a'b"><!--'-->' data-bascik-server>x</script>`,
    ],
  ])("writes a kept script tag with %s as text", (_case, printed) => {
    const lt = printed.indexOf("<script");
    expect(removeOutputDirectives(printed)).toEqual({
      html: `${printed.slice(0, lt)}&lt;${printed.slice(lt + 1)}`,
      removed: [],
      escaped: 1,
    });
  });

  it("removes nothing more when run on its own output", () => {
    for (const printed of [
      "<scr<script data-bascik-build></script>ipt data-bascik-build>x()</script><p>1 <",
      "<script x=a'b></script> data-bascik-server>x</script>'><script",
      "<script>if (a <script && b) {} // don't\n</script>",
      '<style>a{content:"<SCRIPT x"}</style>',
    ]) {
      const once = removeOutputDirectives(printed).html;
      expect(removeOutputDirectives(once)).toEqual({ html: once, removed: [] });
    }
  });
});

describe("directiveScriptParts", () => {
  it("lists each directive script removal takes out, split into open tag, body and end tag", () => {
    expect(
      directiveScriptParts(
        '<p>a</p><script data-bascik-server>x</script ><script>y</script><script data-bascik-build x="',
      ),
    ).toEqual([
      {
        open: "<script data-bascik-server>",
        body: "x",
        close: "</script >",
        start: 8,
        end: 46,
      },
      {
        open: '<script data-bascik-build x="',
        body: "",
        close: "",
        start: 64,
        end: 93,
      },
    ]);
  });
});

describe("scriptOpenerPrefixStart", () => {
  it.each([
    ["<p>1 <", 5],
    ["<p>x</p><SCR", 8],
    ["<p>x</p><script", 8],
    ["<p>x</p><scripts", -1],
    ["<p>x</p><p", -1],
    ["a < b", -1],
    ["<p>x</p><scr ", -1],
  ])("finds where %j ends in < and the start of script", (html, at) => {
    expect(scriptOpenerPrefixStart(html, 0, html.length)).toBe(at);
  });

  it("looks only inside the range it is given", () => {
    expect(scriptOpenerPrefixStart("<scr", 1, 4)).toBe(-1);
    expect(scriptOpenerPrefixStart("<p>x</p><s>", 0, 10)).toBe(8);
  });
});
