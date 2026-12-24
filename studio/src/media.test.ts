import { expect, test } from "vitest";
import {
  addedText,
  drawingSize,
  fileName,
  freeName,
  holdsProgram,
  mediaName,
  numberedNames,
  parseRecord,
  photoTag,
  pictureSize,
  recordText,
  SAYS,
  sizeText,
  typeOf,
  videoTooLong,
  type MediaRecord,
} from "./media.ts";

const ftyp = (...brands: string[]): Buffer => {
  const box = Buffer.from(
    `\0\0\0\0ftyp${brands[0]}\0\0\0\0${brands.slice(1).join("")}`,
    "latin1",
  );
  box.writeUInt32BE(box.length);
  return box;
};

test("every refusal is the design's own sentence", () => {
  expect(SAYS).toEqual({
    "not-a-kind":
      "That file is not a photo or video we can use. Use a JPG, PNG, WebP, GIF, HEIC or SVG photo, or an MP4 or MOV video.",
    "photo-too-large":
      "That photo is too large for us to open. Take a screenshot of it, and add that.",
    "photo-unreadable":
      "We could not read this photo. Open it on your phone, take a screenshot of it, and add that.",
    "drawing-has-program":
      "This drawing has a program inside it, so we cannot use it. Save it as a plain SVG or a PNG.",
    "file-too-large": "That file is larger than 20 MB, the most we take.",
    "moving-too-large":
      "This moving picture is very large. Add it as a video instead.",
    "video-too-large":
      "That video is larger than 2 GB. Make it shorter: on an iPhone, open it in Photos, tap Edit and drag the ends.",
    "video-unreadable":
      "We could not read this video. Play it on your phone to check it, then save it again and add the new copy.",
    "video-took-too-long":
      "This video is taking too long to get ready, so we stopped. Try a shorter piece of it.",
    "video-failed":
      "We could not get your video ready. That is our fault, not your video's. We have kept it. Try again.",
    "store-down":
      "We cannot take photos or videos right now. The rest of your site can still be changed. Try again soon.",
    "no-heic":
      "This computer cannot read HEIC photos. Save it as a JPG, or install heif-dec.",
    "photo-says-where":
      "This photo says where it was taken. Install sharp to remove that, or save a copy without it.",
    "video-says-where":
      "This video says where it was taken. Install ffmpeg to remove that, or save a copy without it.",
    // The design asks for these ("without a tool it says which") and gives no
    // words, so they follow the ones above.
    "no-sharp":
      "This computer cannot make this photo smaller. Save a copy under 1.5 MB, or install sharp.",
    "no-ffmpeg":
      "This computer cannot get this video ready. Save it as an H.264 MP4, or install ffmpeg.",
    "no-hdr":
      "This computer cannot turn this video's HDR into ordinary color. Save it as an H.264 MP4, or install a newer ffmpeg.",
    "drawing-says-where":
      "This drawing says where it was taken. Save a copy without it.",
    "file-says-where":
      "This file says where it was taken. Save a copy without it.",
  });
  const long = videoTooLong(14 * 60);
  expect(long.code).toBe("video-too-long");
  expect(long.message).toBe(
    "That video is 14 minutes long. The longest we take is 10 minutes. On an iPhone: open it in Photos, tap Edit, drag the ends, and save it as a new clip.",
  );
  // Never "10 minutes long. The longest we take is 10 minutes."
  expect(videoTooLong(620).message).toContain("is 11 minutes long");
});

test.each([
  ["jpg", Buffer.from("\xff\xd8\xff\xe0", "latin1")],
  ["png", Buffer.from("\x89PNG\r\n\x1a\n", "latin1")],
  ["gif", Buffer.from("GIF89a")],
  ["webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 ")],
  ["pdf", Buffer.from("%PDF-1.7")],
  ["woff2", Buffer.from("wOF2\0\x01\0\0")],
  ["heic", ftyp("heic", "mif1", "heic")],
  ["heic", ftyp("mif1", "mif1", "heix")],
  ["mp4", ftyp("isom", "isom", "avc1")],
  ["mp4", ftyp("XAVC", "XAVC", "mp42")],
  ["mov", ftyp("qt  ", "qt  ")],
  ["mov", Buffer.from("\0\0\0\x08wide\0\0\0\x10mdat")],
  ["svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
  [
    "svg",
    Buffer.from(
      '\ufeff<?xml version="1.0"?>\n<!-- <html> -->\n<!DOCTYPE svg PUBLIC "a" "b" [ <!ENTITY x "y"> ]>\n<svg:svg\n/>',
    ),
  ],
  // Not taken.
  [null, ftyp("avif", "avif", "mif1")],
  [null, ftyp("M4A ", "M4A ", "mp42")],
  [null, ftyp("zzzz", "yyyy")],
  [null, Buffer.from("<!doctype html><svg></svg>")],
  [null, Buffer.from("<!-- never closed <svg>")],
  [null, Buffer.from('<?xml version="1.0"?><!DOCTYPE svg [ ><svg/>')],
  [null, Buffer.from("<!DOCTYPE svg [ > ] <svg/")],
  [null, Buffer.from("MZ\x90\0 a program")],
  [null, Buffer.alloc(0)],
])("a file's kind is read from its bytes: %s", (type, bytes) => {
  expect(typeOf(bytes)).toBe(type);
});

test("a picture cut short has no size", () => {
  for (const type of ["jpg", "png", "gif", "webp", "heic"] as const) {
    expect(pictureSize(Buffer.from("\xff\xd8\xff", "latin1"), type)).toBeNull();
  }
});

const svg = (inside: string, root = ""): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 40 30"${root}>${inside}</svg>`;

test.each([
  svg('<path d="M0 0h9" fill="url(#g)"/><use xlink:href="#a"/>'),
  svg('<image href="data:image/png;base64,AAAA"/>'),
  svg('<a href="https://example.com/books"><text>Books &amp; more</text></a>'),
  svg(
    "<style>.a{fill:url( '#g' )}@font-face{src:url(data:font/woff2;base64,AA)}</style>",
  ),
  // A drawing program's notes to itself, and a style in pieces.
  svg(
    '<metadata xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:RDF rdf:about=""/></metadata>',
  ),
  svg("<style/><style>.a{fill:<!-- -->red}<![CDATA[ .b{} ]]></style>"),
  svg("<text>An @import, and url(a.png), in words</text>"),
  svg("<!-- <script>no</script> --><title>src(1) image(2) 1 &gt; 0</title>"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n${svg("")}`,
])("a plain drawing is taken: %s", (text) => {
  expect(holdsProgram(text)).toBe(false);
});

test.each([
  svg("<script>alert(1)</script>"),
  svg("<svg:script/>"),
  svg("<SCRIPT/>"),
  svg("", ' onload="x()"'),
  svg("<path\n  onclick\n=\n'x()'/>"),
  svg('<a href="java&#115;cript:x()">a</a>'),
  svg('<a xlink:href=" java\nscript:x()">a</a>'),
  svg("<foreignObject><p>a</p></foreignObject>"),
  svg('<set attributeName="onclick" to="x()"/>'),
  svg('<image><animate attributeName="xlink:href" to="b.png"/></image>'),
  // Loads from elsewhere.
  svg('<image href="https://example.com/a.png"/>'),
  svg('<image xlink:href="a.png"/>'),
  svg('<use href="other.svg#a"/>'),
  svg('<g xml:base="https://example.com/"><use href="#a"/></g>'),
  svg('<path fill="url(https://example.com/a.svg#g)"/>'),
  svg('<path style="fill:u\\72l(//example.com/a)"/>'),
  svg("<style>@import 'a.css';</style>"),
  svg("<style><![CDATA[ a{background:url(a.png)} ]]></style>"),
  svg("<style>a{background:image-set('a.png' 1x)}</style>"),
  // In pieces, which a browser joins.
  svg('<style>@im<!-- -->port "http://example.com/a.css";</style>'),
  svg('<style>@im<![CDATA[port "http://example.com/a.css"]]>;</style>'),
  svg("<style>a{fill:u<?x?>rl(http://example.com/a.svg#g)}</style>"),
  svg("<style>@im<g/>port 'a.css';</style>"),
  svg("<style>a{}"),
  // Elements of a web page.
  svg(
    '<h:img xmlns:h="http://www.w3.org/1999/xhtml" srcset="http://example.com/a.png"/>',
  ),
  svg('<img xmlns="http://www.w3.org/1999/&#120;html" srcset="a.png"/>'),
  // Words only a doctype explains, and one that hides what follows it.
  `<!DOCTYPE svg PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "a">${svg("<style>&commat;import 'a.css';</style>")}`,
  svg('<path style="fill:u&rpar;"/>'),
  `<!DOCTYPE svg SYSTEM "a><!--"><svg onload="x()"><!-- --><svg/></svg>`,
  `<?xml-stylesheet href="a.css"?>${svg("")}`,
  // What the reader does not follow counts as yes.
  `<!DOCTYPE svg [ <!ENTITY x "<script/>"> ]>${svg("&x;")}`,
  `<?xml version="1.0" encoding="utf-7"?>${svg("")}`,
  svg("<path d='"),
  svg("<!-- never closed"),
])("a drawing with a program, or that loads something, is not: %s", (text) => {
  expect(holdsProgram(text)).toBe(true);
});

test("a tag with a million attributes counts as yes, and does not throw", () => {
  expect(holdsProgram(svg(`<g ${"a='b' ".repeat(1_000_000)}/>`))).toBe(true);
});

test("a drawing's size is its own, or its view box", () => {
  expect(
    drawingSize('<svg width="12px" height="9" viewBox="0 0 1 1"/>'),
  ).toEqual({ width: 12, height: 9 });
  expect(drawingSize(svg("", ' width="100%"'))).toEqual({
    width: 40,
    height: 30,
  });
  expect(drawingSize("<svg/>")).toBeNull();
});

test("names: plain letters, one that is free, and several at once", () => {
  expect(mediaName("Shop Front (2)", "photo")).toBe("shop-front-2");
  expect(mediaName("Café Zoë.final", "photo")).toBe("cafe-zoe-final");
  expect(mediaName("../../etc/passwd", "photo")).toBe("etc-passwd");
  expect(mediaName("写真", "video")).toBe("video");
  // Windows has no file `con.json`.
  expect(mediaName("CON", "photo")).toBe("con-photo");
  expect(mediaName("com1", "file")).toBe("com1-file");
  expect(mediaName("console", "photo")).toBe("console");
  expect(mediaName(`${"a".repeat(59)} b`, "photo")).toBe("a".repeat(59));
  expect(freeName("shop", new Set())).toBe("shop");
  expect(freeName("shop", new Set(["shop", "shop-2"]))).toBe("shop-3");
  expect(numberedNames("shop", 1)).toEqual(["shop"]);
  expect(numberedNames("shop", 3)).toEqual(["shop-1", "shop-2", "shop-3"]);
  expect(fileName("shop-front", 640, "3fa9c21e77", "webp")).toBe(
    "shop-front-640-3fa9c21e.webp",
  );
  expect(fileName("menu", null, "3fa9c21e77", "pdf")).toBe("menu-3fa9c21e.pdf");
});

const record: MediaRecord = {
  kind: "photo",
  description: 'The "Paper" Lantern & <b>',
  files: [
    { file: "shop-640-aaaaaaaa.webp", bytes: 60_400, width: 640, height: 480 },
    {
      file: "shop-1280-bbbbbbbb.webp",
      bytes: 180_000,
      width: 1280,
      height: 960,
    },
    {
      file: "shop-2000-cccccccc.webp",
      bytes: 410_000,
      width: 2000,
      height: 1500,
    },
  ],
  original: { type: "heic", bytes: 6_100_000, file: "shop-dddddddd.heic" },
};

test("a photo's tag has every size, its place on the page, and its words", () => {
  expect(photoTag(record)).toBe(
    '<img src="/media/shop-1280-bbbbbbbb.webp" srcset="/media/shop-640-aaaaaaaa.webp 640w, /media/shop-1280-bbbbbbbb.webp 1280w, /media/shop-2000-cccccccc.webp 2000w" sizes="100vw" width="2000" height="1500" alt="The &quot;Paper&quot; Lantern &amp; &lt;b>" loading="lazy" />',
  );
  // The main picture does not wait; decoration has an empty alt; with no
  // description yet there is none, for the review to find.
  expect(photoTag(record, true)).not.toContain("loading");
  expect(photoTag({ ...record, description: "" })).toContain(' alt="" ');
  expect(photoTag({ ...record, description: null })).not.toContain("alt=");
  expect(photoTag({ ...record, files: [record.files[0]!] })).not.toContain(
    "srcset",
  );
});

test("what a person reads has that photo's real numbers", () => {
  expect(addedText(record)).toBe(
    "Added. It is 180 KB on a phone; the original was 6.1 MB.",
  );
  expect(sizeText(12)).toBe("1 KB");
  expect(sizeText(2_000_000)).toBe("2 MB");
});

test("a record reads back as it was; one edited wrongly names itself", () => {
  expect(parseRecord("shop", recordText(record))).toEqual(record);
  const video: MediaRecord = {
    kind: "video",
    description: null,
    files: [{ file: "tour-aaaaaaaa.mp4", bytes: 9 }],
    poster: { file: "tour-poster-bbbbbbbb.jpg", bytes: 1 },
    seconds: 1.5,
    captions: "no speech",
    original: { type: "mp4", bytes: 9, file: null },
  };
  expect(parseRecord("tour", recordText(video))).toEqual(video);
  for (const text of [
    "{",
    "null",
    "[]",
    JSON.stringify({ ...record, files: [] }),
    JSON.stringify({ ...record, files: [{ file: "../x.webp", bytes: 1 }] }),
    JSON.stringify({ ...record, description: 3 }),
    JSON.stringify({ ...record, original: undefined }),
    ...[
      { width: '1"><script>x</script>', height: 1 },
      { width: 640, height: undefined },
      { width: 0, height: 0 },
      { width: undefined, height: undefined },
      { bytes: -1 },
    ].map((wrong) =>
      JSON.stringify({
        ...record,
        files: [{ ...record.files[0], ...wrong }, record.files[1]],
      }),
    ),
    ...["../../../x", "a/b.jpg", 3, undefined].map((file) =>
      JSON.stringify({ ...record, original: { ...record.original, file } }),
    ),
    JSON.stringify({
      ...record,
      original: { ...record.original, type: "toString" },
    }),
    JSON.stringify({ ...record, seconds: "1" }),
    JSON.stringify({ ...record, seconds: 0 }),
    JSON.stringify({ ...record, captions: ["a"] }),
    JSON.stringify({ ...record, poster: { file: "a.jpg", bytes: "1" } }),
  ]) {
    expect(() => parseRecord("shop", text)).toThrow(
      "media/shop.json is not a record the studio can read.",
    );
  }
});
