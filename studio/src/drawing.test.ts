import { expect, test } from "vitest";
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
});

test("one drawing may ask only so much, and is answered soon", async () => {
  const large = "photo-too-large";
  const many = 1_000_000;
  const started = performance.now();
  for (const [text, why] of [
    [svg("<g/>".repeat(200_000)), large],
    [svg("<g>".repeat(200) + "</g>".repeat(200)), large],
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
      `<!DOCTYPE svg [${"<!ENTITY aaa".repeat(many)}]>${svg("")}`,
      "photo-unreadable",
    ],
    // Each would be looked for to the end, again and again.
    [svg(`<style>${"/* ".repeat(many)}</style>`), "photo-unreadable"],
    [
      svg(`<style>url(${" ".repeat(many)}</style>`),
      "drawing-loads-from-elsewhere",
    ],
    [svg(`<style>${"a".repeat(many)}\\</style>`), "photo-unreadable"],
  ] as const) {
    expect(readDrawing(Buffer.from(text)), text.slice(0, 200)).toEqual({
      refused: why,
    });
  }
  expect(readDrawing(Buffer.alloc(50_000_001))).toEqual({ refused: large });
  expect(performance.now() - started).toBeLessThan(20_000);
  // Well under the limits: a large picture inside, and a deep drawing.
  const photo = Buffer.concat([PNG, Buffer.alloc(12_000_000)]);
  expect(await write(svg(`<image href="${picture(photo)}"/>`))).toHaveProperty(
    "svg",
  );
  expect(
    await write(svg("<g>".repeat(150) + "</g>".repeat(150))),
  ).toHaveProperty("svg");
}, 60_000);
