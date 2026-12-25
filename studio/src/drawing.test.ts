import { Worker } from "node:worker_threads";
import { expect, test, vi } from "vitest";
import { readDrawing, writeDrawing, type CleanPicture } from "./drawing.ts";
import {
  COSTLY,
  ENDLESS,
  HOSTILE,
  ordinary,
  packedAway,
  REPEATING,
  svg,
} from "./test-drawings.ts";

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
  // Numbers nobody can count with.
  for (const root of [
    'viewBox="0 0 1e20 1e20"',
    'viewBox="0 0 1e300 1e300"',
    `width="${"9".repeat(400)}" height="9"`,
  ]) {
    expect(await size(root)).toEqual([undefined, undefined]);
  }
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
  const page = (inside: string) =>
    svg(inside).replace("0 0 40 30", "0 0 4000 3000");
  expect(await written(page(`<text>${long}</text>`))).toContain(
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

test.each(ENDLESS)(
  "a drawing that is drawn too many times over is refused: %s",
  (_, text) => {
    // Answered at once.
    const started = performance.now();
    expect(readDrawing(Buffer.from(text))).toEqual({
      refused: "photo-too-large",
    });
    expect(performance.now() - started).toBeLessThan(2_000);
  },
);

const isTaken = (text: string): boolean => {
  const drawing = readDrawing(Buffer.from(text));
  if (!("refused" in drawing)) return true;
  expect(drawing.refused).toBe("photo-too-large");
  return false;
};

test.each(COSTLY)(
  "what covers many pixels is refused when it is too many: %s",
  (_, many, make) => {
    expect(isTaken(make(many))).toBe(false);
    expect(isTaken(make(0))).toBe(true);
  },
);

/** So many of `part`, each at its own place: a small one may be shown, and
    one as large as the drawing may not. */
const often = (part: string, root = "") =>
  svg(part + '<use href="#a"/>'.repeat(30_000), root);

test("a shape counts for the share of the drawing it covers", () => {
  for (const [small, large] of [
    ["M0 0L.2 0 .2 .2z", "M0 0L40 0 40 30z"],
    ["m9 9 .2 0v.2h-.2z", "m0 0 40 0v30h-40z"],
    ["M9 9q.1 0 .2.1", "M0 0q40 0 40 30"],
    ["M9 9c.1.1.2 0 .2.1", "M0 0c0 30 40 30 9 9"],
    // It goes on from the point before, far away.
    ["M9 9q0 .1.1.1t.1 0", "M9 9Q40 30 9 9T9 9T9 9T9 9"],
    ["M9 9c0 0 .1.1.1.1s.1 0 .1.1", "M9 9C9 9 40 30 9 9S9 9 9 9"],
    // The signs of an arc without a space, and one that is made to fit.
    ["M9 9a.1.1 0 01.1.1", "M9 9a15 15 0 1129 9"],
    ["M9 9a.1.1 0 0 1 .1.1", "M9 9a.001 20 0 0 1 .5 0"],
  ]) {
    expect(isTaken(often(`<path id="a" d="${small}"/>`)), small).toBe(true);
    expect(isTaken(often(`<path id="a" d="${large}"/>`)), large).toBe(false);
  }
  for (const [small, large] of [
    [
      '<rect id="a" width=".2" height=".2"/>',
      '<rect id="a" width="100%" height="9"/>',
    ],
    ['<circle id="a" r=".1"/>', '<circle id="a" r="20"/>'],
    ['<ellipse id="a" rx=".1"/>', '<ellipse id="a" rx="20" ry="15"/>'],
    ['<line id="a" x2=".2" y2=".1"/>', '<line id="a" x2="40" y2="30"/>'],
    [
      '<polygon id="a" points="0 0 .1 0 0 .1"/>',
      '<polygon id="a" points="0 0 40 0 0 30"/>',
    ],
    [
      '<path id="a" d="M9 9h.2"/>',
      '<path id="a" d="M9 9h.2" stroke-width="40"/>',
    ],
    [
      '<text id="a" font-size="1"/>',
      '<text id="a" font-size="30">Books</text>',
    ],
  ]) {
    expect(isTaken(often(small!)), small).toBe(true);
    expect(isTaken(often(large!)), large).toBe(false);
  }
}, 60_000);

test("what makes a small part large counts", () => {
  const dot = '<path id="a" d="M0 0h.2v.2z"/>';
  const inside = (open: string) =>
    often(`<defs/><g id="a" ${open}>${dot.replace(' id="a"', "")}</g>`);
  expect(isTaken(inside(""))).toBe(true);
  // A turn, a move and a smaller size change nothing.
  for (const same of [
    'transform="translate(900 9) rotate(45) scale(.5)"',
    'transform="matrix(.7071 .7071 -.7071 .7071 9 9)"',
    'style="transform:translate(9px,50%) rotate(1rad)"',
  ]) {
    expect(isTaken(inside(same)), same).toBe(true);
  }
  for (const large of [
    'transform="scale(200)"',
    'transform="matrix(200 0 0 200 0 0)"',
    'transform="skewX(89.9)"',
    'style="transform:scale(200)"',
    'style="transform:scale(20000%)"',
    'style="scale:200"',
  ]) {
    expect(isTaken(inside(large)), large).toBe(false);
  }
  for (const [part, root] of [
    // By a style, or a view box inside the drawing.
    [`<style>path{transform:scale(200)}</style>${dot}`],
    [`<style>path{r:200px}</style>${dot}`],
    [
      '<symbol id="s" viewBox="0 0 .2 .2"><path d="M0 0h.2v.2z"/></symbol><g id="a"><use href="#s" width="40" height="30"/></g>',
    ],
    [
      '<svg id="a" width="40" height="30" viewBox="0 0 .2 .2"><path d="M0 0h.2v.2z"/></svg>',
    ],
    // Shown with its middle only.
    [dot, ' preserveAspectRatio="xMidYMid slice"'],
  ] as [string, string?][]) {
    expect(isTaken(often(part, root)), part).toBe(false);
  }
  // A symbol in a small size is small.
  const symbol =
    '<symbol id="s" viewBox="0 0 9 9"><path d="M0 0h9v9z"/></symbol><g id="a"><use href="#s" width=".2" height=".2"/></g>';
  expect(isTaken(often(symbol))).toBe(true);
}, 60_000);

test("a drawing whose size is not known counts as covered", () => {
  const dots = often('<path id="a" d="M0 0h.2v.2z"/>');
  expect(isTaken(dots)).toBe(true);
  for (const box of ["", "0 0 1e6 1e6px", "0 0 40", "0 0 0x99 0x99"]) {
    const text = dots
      .replace("0 0 40 30", box)
      .replace('width="40" height="30"', "");
    expect(isTaken(text), box).toBe(false);
  }
});

test.each(REPEATING)("a large drawing that repeats is taken: %s", (_, text) => {
  expect(readDrawing(Buffer.from(text))).toHaveProperty("svg");
});

test("what looks like too much and is not is taken", () => {
  for (const text of [
    // The mask is in the group it is for, and does not take it over.
    '<g mask="url(#m)"><mask id="m"><path/></mask><path/></g>',
    // An element that moves another, or itself, by its name.
    '<path id="a"><set href="#a" attributeName="x" to="1"/><animateMotion><mpath href="#a"/></animateMotion></path>',
    // Values that do nothing, and one that many take over once.
    `<g style="stroke-dasharray:none;opacity:1;mix-blend-mode: normal " id="b"><path stroke-dasharray="none"/></g>${'<use href="#b"/>'.repeat(9_000)}`,
    `<g stroke-dasharray="4 2">${"<path/>".repeat(9_000)}</g>`,
    // A name that is not there, and no name.
    '<use href="#b"/><use href="#"/><path fill="url(#b)"/>',
    // Another class of the same elements.
    '<style>.a{clip-path:url(#c)}</style><clipPath id="c"><path class="b"/></clipPath><path class="a"/>',
    '<style>:root{--a:url(#g)}path{fill:var(--a)}</style><linearGradient id="g"><stop/></linearGradient><path/>',
  ]) {
    expect(readDrawing(Buffer.from(svg(text))), text).toHaveProperty("svg");
  }
});

test("the count grows with the file and not faster", () => {
  // Each names all: a mark, a class and a block for every element.
  const n = 40_000;
  const many = (make: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => make(i)).join("");
  const text = svg(
    `<style>.a{fill:${"url(#g) ".repeat(n)}}${many((i) => `.b${i}{fill:url(#g)}`)}</style><linearGradient id="g"/><g class="a">${many((i) => `<g id="g${i}" class="b${i}"/>`)}</g>`,
  );
  const started = performance.now();
  expect(readDrawing(Buffer.from(text))).toHaveProperty("svg");
  expect(performance.now() - started).toBeLessThan(5_000);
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

test("a style of millions of parts is read in little memory", async () => {
  /** What the drawing is refused for, in a thread that may keep no more than
      `most` MB of our own objects; each word copied would take 100 MB. */
  const inside = (piece: string, many: number, most: number) =>
    new Promise((done) => {
      const worker = new Worker(
        `const { workerData: { file, piece, many }, parentPort } = require("node:worker_threads");
        import(file).then(({ readDrawing }) => {
          const style = "<style>" + piece.repeat(many) + "(</style>";
          const text = '<svg xmlns="http://www.w3.org/2000/svg">' + style + "</svg>";
          parentPort.postMessage(readDrawing(Buffer.from(text)).refused ?? "taken");
        });`,
        {
          eval: true,
          workerData: {
            file: new URL("./drawing.ts", import.meta.url).href,
            piece,
            many,
          },
          resourceLimits: { maxOldGenerationSizeMb: most },
        },
      );
      worker.once("message", done);
      worker.once("error", (error) => done(error.message));
    });
  expect(await inside("a ", 5_000_000, 72)).toBe("taken");
  expect(await inside("'' ", 2_000_000, 72)).toBe("taken");
  expect(await inside("'' ", 2_000_001, 72)).toBe("photo-too-large");
}, 60_000);
