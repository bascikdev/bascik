import { expect, test, vi } from "vitest";
import { readDrawing, writeDrawing, type CleanPicture } from "./drawing.ts";
import { HOSTILE, ordinary, packedAway, svg } from "./test-drawings.ts";

const PNG = Buffer.from("\x89PNG\r\n\x1a\nbooks", "latin1");
const JPG = Buffer.from("\xff\xd8\xff books", "latin1");
const asItIs: CleanPicture = (picture) => picture;
const write = (
  text: string | Buffer,
  clean: CleanPicture | undefined = asItIs,
) => writeDrawing(Buffer.from(text as string), clean);
const written = async (text: string | Buffer): Promise<string> => {
  const drawing = await write(text);
  if ("refused" in drawing) throw new Error(drawing.refused);
  return drawing.svg;
};
const picture = (bytes: Buffer) =>
  `data:image/x;base64,${bytes.toString("base64")}`;

test.each(HOSTILE)("a hostile drawing is refused: %s", async (text, why) => {
  expect(await write(text)).toEqual({ refused: why });
});

test("a drawing comes out as ours: known names, no prefixes, nothing else", async () => {
  const drawing = await write(
    [
      `\ufeff<?xml version="1.1"?><!-- a --><!DOCTYPE q:svg [<!ENTITY n "a >">]>`,
      `<q:svg xmlns:q="http://www.w3.org/2000/svg" xmlns:l="http://www.w3.org/1999/xlink" xmlns:i="urn:i" width="12px" height="9" viewBox="0 0 1 1">`,
      `<q:title>t</q:title>stray<i:note><q:path d="M0 0"/></i:note><q:use l:href=" #a " i:x="1" data-y="2" HREF="z"/>`,
      `<q:text id='&#x00000022;' xml:lang="en">&n; &#38;<![CDATA[<b>]]>\r\n<q:tspan x="1&#10;2"/></q:text>`,
      `<q:style media="print">a/* url(b) // */b{fill:URL( '#a' );content:"/* url(b)"}</q:style></q:svg>`,
    ].join(""),
  );
  expect(drawing).toEqual({
    width: 12,
    height: 9,
    svg:
      '<svg xmlns="http://www.w3.org/2000/svg" width="12px" height="9" viewBox="0 0 1 1"><use href="#a"/>' +
      '<text id="&quot;" xml:lang="en">a &gt; &amp;&lt;b&gt;\n<tspan x="1&#10;2"/></text>' +
      '<style media="print">a/**/b{fill:url(\'#a\');content:"/* url(b)"}</style></svg>\n',
  });
});

test("ordinary drawings are taken but for the ones named, and ours reads back the same", async () => {
  for (const { name, text, refused } of ordinary(
    PNG.toString("base64"),
    JPG.toString("base64"),
  )) {
    const drawing = await write(text);
    if (refused) {
      expect(drawing, name).toEqual({ refused });
      continue;
    }
    if ("refused" in drawing) throw new Error(`${name}: ${drawing.refused}`);
    expect([drawing.width, drawing.height], name).toEqual([200, 150]);
    expect(await write(drawing.svg), name).toEqual(drawing);
    expect(drawing.svg, name).not.toMatch(/inkscape:|sodipodi|adobe|mxfile/);
  }
});

test("each picture inside goes through the caller, and is written afresh", async () => {
  const href = `data:image/gif ; base64 ,${JPG.toString("base64").replace(/.{4}/g, "$&&#10;%20")}#x`;
  const percent = `data:,${JPG.toString("hex").replace(/../g, "%$&")}`;
  // A picture in a part that is left out is not counted among the others.
  const text = svg(
    `<metadata><image xmlns="http://www.w3.org/2000/svg" href="${percent}"/></metadata><image xlink:href="${percent}" href="${href}"/><path style="fill:url(${picture(JPG)})"/><style>a{fill:url( "${percent}")}</style>`,
  );
  const seen: Buffer[] = [];
  const drawing = await write(text, (bytes) => {
    seen.push(bytes);
    return PNG;
  });
  expect(seen).toEqual([JPG, JPG, JPG]);
  const ours = `data:image/png;base64,${PNG.toString("base64")}`;
  expect(drawing).toMatchObject({
    svg: expect.stringContaining(
      `<image href="${ours}"/><path style="fill:url(${ours})"/><style>a{fill:url(${ours})}</style>`,
    ),
  });
});

test("a picture in a style after a font by name is still a picture", async () => {
  const text = `<style>@font-face{font-family:b;src:local(c)}a{fill:url(${picture(PNG)})}</style>`;
  expect(await written(svg(text))).toContain("a{fill:url(data:image/png;");
});

test("a picture that cannot be cleaned refuses the drawing", async () => {
  const text = svg(`<image href="${picture(JPG)}"/>`);
  const refused = { refused: "drawing-has-photo" };
  expect(await writeDrawing(Buffer.from(text))).toEqual(refused);
  expect(await write(text, () => null)).toEqual(refused);
  expect(await write(text, () => Buffer.from("<svg/>"))).toEqual(refused);
  // Not the drawing's fault, so not called that.
  await expect(
    write(text, () => Promise.reject(new Error("disk"))),
  ).rejects.toThrow("disk");
});

test("a photo packed where nothing shows it is not in ours", async () => {
  const base64 = Buffer.from(
    "\xff\xd8\xff GPSLatitude books",
    "latin1",
  ).toString("base64");
  for (const text of packedAway(base64)) {
    expect(await written(text)).not.toContain(base64);
  }
});

test("letters of another encoding are read as the drawing says", async () => {
  const text = `<?xml version='1.0' encoding='windows-1252'?>${svg("<text>Café</text>")}`;
  expect(await written(Buffer.from(text, "latin1"))).toContain("<text>Café<");
  expect(await write(Buffer.from(svg("<text>Café</text>"), "latin1"))).toEqual({
    refused: "photo-unreadable",
  });
});

test("a drawing's size is its own, its view box's, or not known", async () => {
  const size = async (root: string) => {
    const drawing = await write(
      `<svg xmlns="http://www.w3.org/2000/svg" ${root}/>`,
    );
    return "refused" in drawing ? drawing : [drawing.width, drawing.height];
  };
  expect(await size('viewBox="0,0 30000 30000"')).toEqual([30000, 30000]);
  expect(await size('width="100%" viewBox="0 0 40 30"')).toEqual([40, 30]);
  expect(await size("")).toEqual([undefined, undefined]);
  expect(await size('width="9"')).toEqual([undefined, undefined]);
  // Numbers nobody can count with.
  for (const root of [
    'viewBox="0 0 1e20 1e20"',
    'viewBox="0 0 1e300 1e300"',
    `width="${"9".repeat(400)}" height="9"`,
  ]) {
    expect(await size(root)).toEqual([undefined, undefined]);
  }
});

test("one drawing may ask only so much", async () => {
  const large = "photo-too-large";
  const many = 1_000_000;
  for (const [text, why] of [
    [svg("<g/>".repeat(200_000)), large],
    [svg("<g>".repeat(200) + "</g>".repeat(200)), large],
    // Also where nothing is written.
    [svg("<a:b>".repeat(200) + "</a:b>".repeat(200), ' xmlns:a="a"'), large],
    [
      svg(
        `<g id="a" x="1" y="2" rx="3"/>`.repeat(199_000) +
          `<g ${Array.from({ length: 300_000 }, (_, i) => `a${i}=""`).join(" ")}/>`,
      ),
      large,
    ],
    [svg(`<image href="${picture(PNG)}"/>`.repeat(101)), large],
    [
      `<!DOCTYPE svg [<!ENTITY a "${"b".repeat(300)}">]>${svg(`<text>${"&a;".repeat(10_001)}</text>`)}`,
      large,
    ],
    [
      `<!DOCTYPE svg [${'<!ENTITY a "b">'.repeat(1_400)}]>${svg("")}`,
      "photo-unreadable",
    ],
    [svg(`<style>${"''".repeat(2 * many + 1)}</style>`), large],
    [svg(`<style>${"/* ".repeat(many)}</style>`), "photo-unreadable"],
  ] as const) {
    expect(readDrawing(Buffer.from(text)), text.slice(0, 200)).toEqual({
      refused: why,
    });
  }
  expect(readDrawing(Buffer.alloc(50_000_001))).toEqual({ refused: large });
  // Well under the limits: short names, a large picture and a deep drawing.
  const names = `<!DOCTYPE svg [${'<!ENTITY a "b">'.repeat(1_300)}]>`;
  expect(await write(names + svg(""))).toHaveProperty("svg");
  const photo = Buffer.concat([PNG, Buffer.alloc(12_000_000)]);
  expect(await write(svg(`<image href="${picture(photo)}"/>`))).toHaveProperty(
    "svg",
  );
  expect(
    await write(svg("<g>".repeat(150) + "</g>".repeat(150))),
  ).toHaveProperty("svg");
}, 60_000);

test("what is written is no larger than what may be read", async () => {
  // Not the whole answer: a drawing of 50 MB is a long message.
  const refused = (text: string | Buffer) => {
    const drawing = readDrawing(Buffer.from(text as string));
    return "refused" in drawing ? drawing.refused : null;
  };
  // Letters that become five and six, in one place or in many.
  for (const text of [
    svg(`<text>${">".repeat(13_000_000)}</text>`),
    svg(`<g id='${'"'.repeat(9_000_000)}'/>`),
    svg(`<g class='${'"'.repeat(30_000)}'/>`.repeat(300)),
    svg(`<style>a{content:'${">".repeat(13_000_000)}'}</style>`),
  ]) {
    // It stops where the room ends, and never holds all of it.
    const counted = vi.spyOn(Buffer, "byteLength");
    expect(refused(text), text.slice(0, 200)).toBe("photo-too-large");
    const bytes = counted.mock.results.reduce(
      (sum, { value }) => sum + value,
      0,
    );
    counted.mockRestore();
    expect(bytes).toBeLessThan(50_500_000);
  }
  // The names of the parts count as well. Each letter is one byte in the
  // file and two in ours.
  const words = svg(`<text>${"é".repeat(24_999_990)}</text>`);
  const text = `<?xml version='1.0' encoding='windows-1252'?>${words}`;
  expect(refused(Buffer.from(text, "latin1"))).toBe("photo-too-large");
  // Just under it, a long text is whole, over the ends of its pieces too.
  const long = `${"a>😀".repeat(100_000)}é`;
  expect(await written(svg(`<text>${long}</text>`))).toContain(
    `<text>${long.replaceAll(">", "&gt;")}</text>`,
  );
}, 60_000);

test("pictures that grow when they are cleaned are counted before the next", async () => {
  const text = svg(`<image href="${picture(PNG)}"/>`.repeat(5));
  let cleaned = 0;
  // Each is 20 MB as letters, so the third is one too many.
  const grown = Buffer.concat([PNG, Buffer.alloc(15_000_000)]);
  const clean = () => {
    cleaned += 1;
    return grown;
  };
  expect(await write(text, clean)).toEqual({ refused: "photo-too-large" });
  expect(cleaned).toBe(3);
  const two = svg(`<image href="${picture(PNG)}"/>`.repeat(2));
  expect(await write(two, clean)).toHaveProperty("svg");
});

/** What a drawing is refused for, or null. */
const refusal = (inside: string) => {
  const drawing = readDrawing(Buffer.from(svg(inside)));
  return "refused" in drawing ? drawing.refused : null;
};
const thousand = "<g/>".repeat(999);

test("a drawing may stand for 500,000 elements, every repeat written out", () => {
  // The drawing, the thousand, and 498 times one that is the thousand again.
  const most = `<g id="a">${thousand}</g>${'<use href="#a"/>'.repeat(498)}${"<g/>".repeat(501)}`;
  expect(refusal(most)).toBeNull();
  expect(refusal(`${most}<g/>`)).toBe("photo-too-large");
});

test.each([
  ["a use", "g", '<use href="#a"/>'],
  ["a use as it was once written", "g", '<use xlink:href="#a"/>'],
  ["a name spelled another way", "g", '<use href=" #%6&#10;1"/>'],
  ["a gradient of another", "linearGradient", '<radialGradient href="#a"/>'],
  ["a gradient of another", "radialGradient", '<linearGradient href="#a"/>'],
  ["a pattern of another", "pattern", '<pattern href="#a"/>'],
  ["a filter of another", "filter", '<filter href="#a"/>'],
  ["a filter's picture", "g", '<feImage href="#a"/>'],
  ["a pattern", "pattern", '<path fill="url(#a)"/>'],
  ["a marker", "marker", `<path marker-end="url('#a')"/>`],
  ["a mask, in a style", "mask", '<path style="x:y;mask:url( #a )"/>'],
  ["a clip path", "clipPath", '<g clip-path="url(&quot;#a&quot;)"/>'],
  ["a filter", "filter", '<g filter="blur(1px) url(#a)"/>'],
  ["an animation", "mask", '<set attributeName="mask" to="url(#a)"/>'],
  ["a style sheet", "mask", "<style>.b{mask:url(#a)}</style>"],
])("a part counts again where it is named: %s", (_, kind, names) => {
  const part = `<${kind} id="a">${thousand}</${kind}>`;
  expect(refusal(part + names.repeat(400))).toBeNull();
  expect(refusal(part + names.repeat(600))).toBe("photo-too-large");
});

test.each([
  ["in two attributes", '<path fill="url(#a)" stroke="url(#a)"/>'],
  ["in one style", '<path style="fill:url(#a);stroke:url(#a)"/>'],
])("a part counts each time one element names it: %s", (_, names) => {
  const part = `<pattern id="a">${thousand}</pattern>`;
  expect(refusal(part + names.repeat(200))).toBeNull();
  expect(refusal(part + names.repeat(300))).toBe("photo-too-large");
});

test("parts that repeat one another are counted to the end", () => {
  const doubled = (levels: number) =>
    '<g id="a0"/>' +
    Array.from(
      { length: levels },
      (_, i) => `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(2)}</g>`,
    ).join("");
  expect(refusal(doubled(10))).toBeNull();
  expect(refusal(doubled(40))).toBe("photo-too-large");
  // Each shows the next, so all of them are in one another.
  const chain = (many: number) =>
    Array.from(
      { length: many },
      (_, i) => `<use id="a${i}" href="#a${i + 1}"/>`,
    ).join("");
  expect(refusal(chain(199))).toBeNull();
  expect(refusal(chain(200))).toBe("photo-too-large");
  expect(refusal(chain(100_000))).toBe("photo-too-large");
});

test("parts that lead back to themselves are refused", () => {
  for (const text of [
    '<g id="a"><use href="#a"/></g>',
    '<mask id="a"><path mask="url(#a)"/></mask>',
    '<pattern id="a"><path fill="url(#b)"/></pattern><pattern id="b"><path fill="url(#a)"/></pattern>',
  ]) {
    expect(refusal(text), text).toBe("photo-too-large");
  }
});

test("what looks like a repeat and is none is taken", () => {
  for (const text of [
    // An element that moves another, or itself, and words along a line.
    '<path id="a"><set href="#a" attributeName="x" to="1"/><animateMotion><mpath href="#a"/></animateMotion></path>',
    '<text id="a"><textPath href="#a">Books</textPath></text>',
    // The mask is in the group it is for.
    '<g mask="url(#m)"><mask id="m"><path/></mask><path/></g>',
    // A name that is not there, no name, and the second of one name.
    '<use href="#b"/><use href="#"/><path fill="url(#b)" stroke="url()"/>',
    '<g id="a"/><g id="a"><use href="#a"/></g>',
    // As programs write a name they do not have.
    '<path fill="url(#undefined)"/>',
    '<g id=""><use href="#"/></g>',
    // A part that is left out has no name in ours.
    '<metadata><g xmlns="http://www.w3.org/2000/svg" id="a"><use href="#a"/></g></metadata><use href="#a"/>',
  ]) {
    expect(refusal(text), text).toBeNull();
  }
  // A map: 30,000 shapes in a pattern, and 3,000 signs.
  expect(
    refusal(
      `<pattern id="p"><path/><path/></pattern><g id="s"><path/><circle/></g>${'<path fill="url(#p)"/>'.repeat(30_000)}${'<use href="#s"/>'.repeat(3_000)}`,
    ),
  ).toBeNull();
});

test("a link is left out, and what it holds is kept", async () => {
  const link = (address: string) =>
    written(
      svg(
        `<a ${address} target="_blank" class="b" transform="scale(2)"><text>Books</text></a>`,
      ),
    );
  for (const address of [
    'href="http://example.com/books"',
    'xlink:href="books.html"',
    'href="#a"',
    'href="mailto:books@example.com"',
    `href="${picture(PNG)}"`,
  ]) {
    const ours = await link(address);
    expect(ours).toContain(
      '<a class="b" transform="scale(2)"><text>Books</text></a>',
    );
    expect(ours).not.toMatch(/href|example/);
  }
});

test("ordinary selectors are taken", async () => {
  const style =
    "path:nth-child(2n+1),g>:nth-last-child(1),path:nth-of-type(2),path:nth-last-of-type(2){fill:red}";
  expect(await written(svg(`<style>${style}</style>`))).toContain(
    style.replaceAll(">", "&gt;"),
  );
});
