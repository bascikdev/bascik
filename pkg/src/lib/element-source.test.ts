import { describe, expect, it } from "vitest";
import { stampDirectiveSources } from "./directive-source.ts";
import { stampElementSources, usageSource } from "./element-source.ts";

const stamp = (html: string) => stampElementSources(html, html, "src/a.html");

describe("stampElementSources", () => {
  it("records file, line and column on each element, after the tag name", () => {
    expect(stamp('<main class="m">\n  <h1>Books</h1>\n  <br />\n</main>')).toBe(
      '<main data-bascik-at="src/a.html:1:1" class="m">\n' +
        '  <h1 data-bascik-at="src/a.html:2:3">Books</h1>\n' +
        '  <br data-bascik-at="src/a.html:3:3" />\n</main>',
    );
  });

  it("ends a tag name at HTML whitespace only, so a position never makes a tag a script", () => {
    expect(stamp("<script\vdata-bascik-build></script>")).toBe(
      '<script\vdata-bascik-build data-bascik-at="src/a.html:1:1"></script>',
    );
  });

  it("keeps a self-closing component tag and an unquoted value as written", () => {
    expect(stamp("<book-card/><a href=/docs/>Docs</a>")).toBe(
      '<book-card data-bascik-at="src/a.html:1:1"/>' +
        '<a data-bascik-at="src/a.html:1:13" href=/docs/>Docs</a>',
    );
    expect(stamp("<book-card\n  title=x\n/>")).toBe(
      '<book-card data-bascik-at="src/a.html:1:1"\n  title=x\n/>',
    );
  });

  it("leaves the document frame, metadata, scripts and styles alone", () => {
    const html =
      '<!doctype html><html lang="en"><head><title>A <b></title><meta charset="utf-8" /><link rel="icon" href="/i" /><style>p > a {}</style></head><body><script>if (a < b) "<p>";</script><noscript><p>x</p></noscript></body></html>';
    // A `<noscript>` body is text to a browser that runs scripts.
    expect(stamp(html)).toBe(html);
  });

  it("does not read tags in comments or text areas", () => {
    const html = "<!-- <p> --><textarea><p></textarea>";
    expect(stamp(html)).toBe(
      html.replace("<textarea>", '<textarea data-bascik-at="src/a.html:1:13">'),
    );
  });

  it("measures in the file as written, not in the text the script stamps lengthened", () => {
    const raw = "<script data-bascik-build>1;</script><p>x</p>";
    const stamped = stampDirectiveSources(raw, "/abs/src/a.html");
    expect(stamped).not.toBe(raw);
    expect(stampElementSources(stamped, raw, "src/a.html")).toBe(
      stamped.replace("<p>", '<p data-bascik-at="src/a.html:1:38">'),
    );
    // The script's own recorded column is the one it had before.
    expect(stampElementSources(stamped, raw, "src/a.html")).toContain(
      'data-bascik-source-column="27"',
    );
  });

  it("counts lines with CRLF endings", () => {
    expect(stamp("<p>a</p>\r\n<p>b</p>")).toContain(
      '<p data-bascik-at="src/a.html:2:1">b',
    );
  });

  it("encodes a quote or ampersand in the file name", () => {
    expect(stampElementSources("<p>", "<p>", 'a"&b.html')).toBe(
      '<p data-bascik-at="a&quot;&amp;b.html:1:1">',
    );
  });

  it("records nothing when the two texts hold different tags", () => {
    expect(stampElementSources("<p><b>", "<p>", "a.html")).toBe("<p><b>");
  });
});

describe("usageSource", () => {
  it("is the usage tag's own position", () => {
    expect(
      usageSource(
        '<book-card data-bascik-at="src/p.html:3:5" title="a > b" />',
      ),
    ).toBe("src/p.html:3:5");
  });

  it("is the outer usage when the tag is the root of a component used further out", () => {
    expect(
      usageSource(
        '<inner-card data-bascik-at="c.html:1:1" data-bascik-used-at="p.html:3:5"></inner-card>',
      ),
    ).toBe("p.html:3:5");
  });

  it("is not read from an element inside the usage", () => {
    expect(
      usageSource(
        '<book-card><p data-bascik-at="p.html:2:1">x</p></book-card>',
      ),
    ).toBeUndefined();
    expect(usageSource("<book-card />")).toBeUndefined();
    expect(usageSource(undefined)).toBeUndefined();
  });
});
