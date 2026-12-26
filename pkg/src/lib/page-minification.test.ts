import { describe, expect, it, vi } from "vitest";
import { parse } from "parse5";
import {
  minifyInlineStyles,
  minifyPageHtml,
  minifyScriptTagsInHtml,
  sameDirectiveScripts,
} from "./page-minification.ts";
import { minifyCss } from "./css-minifier.ts";
import { minifyHtml } from "./html-minifier.ts";
import { minifyJs } from "./js-minifier.ts";
import { scanRequestScripts } from "./html-patterns.ts";
import { removeOutputDirectives } from "./output-directives.ts";

/** The tag names of `<body>`'s children, and each `<script>`'s text, as a browser parses it. */
const bodyAsParsed = (html: string): string[] => {
  type Node = {
    nodeName: string;
    childNodes?: Node[];
    value?: string;
  };
  const document = parse(html) as unknown as Node;
  const htmlElement = document.childNodes?.find((n) => n.nodeName === "html");
  const body = htmlElement?.childNodes?.find((n) => n.nodeName === "body");
  return (body?.childNodes ?? []).map((n) =>
    n.nodeName === "script"
      ? `script:${(n.childNodes ?? []).map((t) => t.value ?? "").join("").length > 0}`
      : n.nodeName,
  );
};

describe("inline script minification keeps where the browser ends the script", () => {
  // Inside `<!--`, the HTML parser tracks `<script` and `-->` in the script text to find the
  // real `</script>`. A comment holding one of them must not be removed.
  it.each([
    [
      "a //--> line closing a <!-- wrapper",
      '<script><!--\ndocument.write("<script>x<\\/script>")\n//--></script><p>after</p>',
    ],
    [
      "a --> line closing a <!-- wrapper",
      '<script><!--\ndocument.write("<script>x<\\/script>")\n--></script><p>after</p>',
    ],
    [
      "a block comment holding -->",
      '<script><!--\nvar s = "<script>"\n/* --> */\n</script><p>after</p>',
    ],
    [
      "a line comment holding <script",
      '<script>var s = "<!--"\n// <script>\nvar t = "-->"\n</script><p>after</p>',
    ],
    [
      "a line comment holding <script, with no --> after it",
      '<script>var s = "<!--"\n// <script>\n</script><p>after</p>',
    ],
  ])("%s", async (_name, body) => {
    const html = `<!doctype html><html><body>${body}</body></html>`;
    const minified = await minifyScriptTagsInHtml(html, minifyJs);
    expect(bodyAsParsed(minified), minified).toEqual(bodyAsParsed(html));
  });

  it("still drops comments in a script that never writes <!--", async () => {
    const html = "<script>a()\n// --> <script> note\nb()</script>";
    expect(await minifyScriptTagsInHtml(html, minifyJs)).toBe(
      "<script>a();b()</script>",
    );
  });

  // Removing whitespace, a line break or a comment must not write a marker the source did
  // not have: `</script` ends any script, and `<script` and `-->` move the end of one that
  // holds `<!--`.
  it.each([
    [
      "a regex after <",
      "<script>var r = 1 < /script>/.test('x')</script><p>after</p>",
    ],
    [
      "a regex after < on the next line",
      "<script>var r = 1 <\n/script>/.test('x')</script><p>after</p>",
    ],
    [
      "a regex after < and a comment",
      "<script>var r = 1 < /* c */ /SCRIPT>/i.test('x')</script><p>after</p>",
    ],
    [
      "a name script after <",
      "<script>var m = '<!--', script = 1, a = 2\nvar r = a < script > 0</script><p>after</p>",
    ],
    [
      "a name script after << on the next line",
      "<script>var m = '<!--', script = 1, a = 2\nvar r = a <<\nscript > 0</script><p>after</p>",
    ],
    [
      "a name script after < and a comment",
      "<script>var m = '<!--', script = 1, a = 2\nvar r = a </* c */script > 0</script><p>after</p>",
    ],
    [
      "a decrement before >",
      "<script>var m = '<!--<script>', a = 3, b = 1\nvar r = a-- > b\nvar t = '<\/script>'</script><p>after</p>",
    ],
    [
      "a decrement before > on the next line",
      "<script>var m = '<!--<script>', a = 3, b = 1\nvar r = a--\n> b\nvar t = '<\/script>'</script><p>after</p>",
    ],
    [
      "a decrement before > and a comment",
      "<script>var m = '<!--<script>', a = 3, b = 1\nvar r = a--/* c */> b\nvar t = '<\/script>'</script><p>after</p>",
    ],
  ])("does not write a marker from %s", async (_name, body) => {
    const html = `<!doctype html><html><body>${body}</body></html>`;
    const minified = await minifyScriptTagsInHtml(html, minifyJs);
    expect(bodyAsParsed(minified), minified).toEqual(bodyAsParsed(html));
  });

  it("keeps a decrement before > joined in a script that never writes <!--", () => {
    expect(minifyJs("while (i-- > 0) f()")).toBe("while(i-->0)f()");
    expect(minifyJs("if (a < script) f()")).toBe("if(a<script)f()");
  });
});

describe("inline script minification uses original source spans", () => {
  it.each(
    [
      "<!--keep-->",
      "<textarea>keep</textarea>",
      "<title>keep</title>",
      "<noscript>keep</noscript>",
      "<xmp>keep</xmp>",
      "<!-- an unclosed comment",
    ].flatMap((literal) =>
      ["script", "SCRIPT", "ScRiPt"].map((tag) => ({ literal, tag })),
    ),
  )(
    "preserves literal markup inside <$tag> JavaScript strings: $literal",
    async ({ literal, tag }) => {
      const source = `const marker = ${JSON.stringify(literal)}; return marker;`;
      const html = `<${tag}>${source}</${tag}>`;
      const minifier = vi.fn(minifyJs);
      const output = await minifyScriptTagsInHtml(html, minifier);
      expect(minifier).toHaveBeenCalledExactlyOnceWith(source);
      const open = `<${tag}>`;
      const close = `</${tag}>`;
      expect(output.startsWith(open)).toBe(true);
      expect(output.endsWith(close)).toBe(true);
      const script = output.slice(open.length, -close.length);
      expect(new Function(script)()).toBe(literal);
    },
  );

  it.each(["</SCRIPT >", "</script/>", '</script data-note="</fake>">'])(
    "preserves the original script end-tag span: %s",
    async (close) => {
      const source = 'return "<!--keep-->";';
      const minifier = vi.fn((code: string) => code);
      const html = `<script>${source}${close}`;
      expect(await minifyScriptTagsInHtml(html, minifier)).toBe(html);
      expect(minifier).toHaveBeenCalledExactlyOnceWith(source);
    },
  );

  it("does not minify script-looking content inside a comment or raw-text wrapper", async () => {
    const minifier = vi.fn((code: string) => code.trim());
    const html =
      "<!-- <script>comment()</script> --><textarea><script>text()</script></textarea><script> real() </script>";
    expect(await minifyScriptTagsInHtml(html, minifier)).toBe(
      "<!-- <script>comment()</script> --><textarea><script>text()</script></textarea><script>real()</script>",
    );
    expect(minifier).toHaveBeenCalledExactlyOnceWith(" real() ");
  });
});

describe("minification never makes or changes a directive script", () => {
  const PAYLOAD = 'export default () => "PWNED"';
  const AUTHORED =
    '<script\n  type="module"\n  data-bascik-server\n>export default () => "ok"</script\n>';

  it("keeps the inline scripts unminified when minifying would join one into a server script", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const html = `<p>a</p><script>0 < script data-bascik-server > ${PAYLOAD}</script>`;
      // The built-in minifier drops the spaces around `<`.
      expect(minifyJs(`0 < script data-bascik-server > x`)).toBe(
        "0<script data-bascik-server>x",
      );
      expect(await minifyScriptTagsInHtml(html, minifyJs, "pages/a.html")).toBe(
        html,
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /minifying the inline scripts of "pages\/a\.html" would have turned text into a directive script/,
        ),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("minifies code that would join into a whole server script element, with its tags escaped", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const html = `<script>0 < script data-bascik-server > ${PAYLOAD} < /script></script>`;
      const minified = await minifyScriptTagsInHtml(html, minifyJs);
      expect(minified).toBe(
        `<script>0<\\u0073cript data-bascik-server>export default()=>"PWNED"</\\u0073cript></script>`,
      );
      expect(scanRequestScripts(minified, false)).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps the inline styles unminified when minifying would join one into a server script", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const html = `<style>a{color:red}</**/script data-bascik-server>${PAYLOAD}</**//script></style>`;
      expect(await minifyInlineStyles(html, minifyCss)).toBe(html);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps the HTML unminified when hoisting would move an authored server script's open tag onto printed text", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // A browser reads the unclosed `x="` as stretching over the authored
      // open tag up to its first `"`, so the minifier hoists the two.
      const html = `<main><script>x()</script x=">${AUTHORED}<script async>${PAYLOAD}</script></main>`;
      expect(sameDirectiveScripts(html, minifyHtml(html), true)).toBe(false);
      expect(minifyPageHtml(html)).toBe(html);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("still minifies a page whose authored directive scripts Prettier wrapped", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const html = `<main>\n  <p>a</p>\n  ${AUTHORED}\n  <script>\n    const a = 1;\n    console.log(a);\n  </script>\n  <style>\n    a { color: red; }\n  </style>\n</main>`;
      const minifiedHtml = minifyPageHtml(html);
      expect(minifiedHtml).not.toBe(html);
      expect(minifiedHtml).toContain(
        '<script type="module" data-bascik-server >export default () => "ok"</script >',
      );
      expect(await minifyScriptTagsInHtml(html, minifyJs)).toContain(
        "const a=1;",
      );
      expect(await minifyInlineStyles(html, minifyCss)).toContain(
        "<style>a{color:red;}</style>",
      );
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    [
      "a server script the author commented out",
      `<main><p>a</p><!-- Disabled for now: <script data-bascik-server>${PAYLOAD}</script> --><p>b</p></main>`,
      "<main><p>a</p><p>b</p></main>",
    ],
    [
      "a comment that mentions the tag before a server script",
      `<main><!-- The <script data-bascik-server> below prints the time -->\n${AUTHORED}</main>`,
      `<main><script type="module" data-bascik-server >export default () => "ok"</script ></main>`,
    ],
  ])(
    "minifies a page with %s: the comments it drops never count",
    (_case, html, expected) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        expect(minifyPageHtml(html, "pages/a.html")).toBe(expected);
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    },
  );

  it("compares with the comments dropped the way the minifier drops them, seams included", () => {
    // Dropping the comment would join `<` and `script …` into a server
    // script tag; the minifier writes a seam there, and so does the
    // baseline, so the page minifies with no warning.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const html = `<main><p>a</p><<!-- c -->script data-bascik-server>${PAYLOAD}</script></main>`;
      const minified = minifyPageHtml(html, "pages/a.html");
      expect(minified).not.toBe(html);
      expect(minified).not.toContain("<!-- c -->");
      expect(scanRequestScripts(minified, false)).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("compares with the comments dropped, so a tag whose quote a comment closes must reach it as text", () => {
    // The chain from `<script` reads `'b"><!--'` as one quoted value; without
    // the comment it reads `'b">'` and then the directive name. The guard
    // takes the page without that comment as its baseline, so it lets this
    // through: removal writes such a printed tag as text instead
    // (output-directives.ts), and the cleaned page minifies to no directive.
    const printed = `<p title="<script x=a'b"><!--'-->' data-bascik-server>${PAYLOAD}</script>`;
    const raw = minifyPageHtml(`<main>${printed}</main>`);
    expect(scanRequestScripts(raw, false)).toHaveLength(1);
    const cleaned = removeOutputDirectives(printed).html;
    const minified = minifyPageHtml(`<main>${cleaned}</main>`);
    expect(minified).toContain("&lt;script");
    expect(scanRequestScripts(minified, false)).toEqual([]);
  });

  it("compares open and end tags exactly, or with tag whitespace collapsed", () => {
    const wrapped = `<script\n  data-bascik-server\n>x</script\n>`;
    const collapsed = `<script data-bascik-server >x</script >`;
    expect(sameDirectiveScripts(wrapped, collapsed)).toBe(false);
    expect(sameDirectiveScripts(wrapped, collapsed, true)).toBe(true);
    // A body, an attribute or a new element is a change either way.
    expect(
      sameDirectiveScripts(
        wrapped,
        `<script data-bascik-server >y</script >`,
        true,
      ),
    ).toBe(false);
    expect(
      sameDirectiveScripts(
        wrapped,
        `<script src="data:," data-bascik-server >x</script >`,
        true,
      ),
    ).toBe(false);
    expect(
      sameDirectiveScripts(
        wrapped,
        `${collapsed}<script data-bascik-stream>z</script>`,
        true,
      ),
    ).toBe(false);
  });
});
