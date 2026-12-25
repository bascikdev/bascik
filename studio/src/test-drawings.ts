/**
 * Made-up drawings for the tests: hostile ones, which ran a program or asked
 * for something in a browser or were taken by an older check, and ordinary
 * ones, written the way four drawing programs write theirs.
 * e2e/drawing.spec.ts opens the same ones in a real browser.
 */
import type { DrawingRefusal } from "./drawing.ts";

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const SIZE = 'viewBox="0 0 40 30" width="40" height="30"';

export const svg = (inside: string, root = ""): string =>
  `<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink" ${SIZE}${root}>${inside}</svg>`;

/** The same with a size of its own, in pixels. */
const board = (width: number, height: number, inside: string): string =>
  `<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${inside}</svg>`;

/** The site every hostile drawing asks. A test may put its own there. */
export const OUTSIDE = "outside.test";
const OUT = `http://${OUTSIDE}`;
/** What a hostile drawing runs: it asks too, so one listener hears both. */
const RUN = `fetch('${OUT}/ran')`;

const PROGRAM = "drawing-has-program";
const LOADS = "drawing-loads-from-elsewhere";
const PHOTO = "drawing-has-photo";
const UNREADABLE = "photo-unreadable";

/** Each hostile drawing and the answer to it. */
export const HOSTILE: [string, DrawingRefusal][] = [
  // A program, however it is spelled.
  [svg(`<script>${RUN}</script>`), PROGRAM],
  [svg(`<defs><script href="${OUT}/a.js"/></defs>`), PROGRAM],
  [svg(`<metadata><script>${RUN}</script></metadata>`), PROGRAM],
  [
    svg(`<é:script xmlns:é="http://www.w3.org/2000/svg">${RUN}</é:script>`),
    PROGRAM,
  ],
  [
    svg(
      `<a.b:script xmlns:a.b="http://www.w3.org/2000/svg">${RUN}</a.b:script>`,
    ),
    PROGRAM,
  ],
  [
    svg(
      `<${"p".repeat(41)}:script xmlns:${"p".repeat(41)}="http://www.w3.org/2000/svg">${RUN}</${"p".repeat(41)}:script>`,
    ),
    PROGRAM,
  ],
  [
    `<!DOCTYPE svg [<!ENTITY s "http://www.w3.org/2000/svg">]>${svg(`<q:script xmlns:q="&s;">${RUN}</q:script>`)}`,
    PROGRAM,
  ],
  [
    `<?xml version="1.0" encoding="iso-2022-jp"?>${svg(`<scr\x1b(Bipt>${RUN}</scr\x1b(Bipt>`)}`,
    PROGRAM,
  ],
  [svg('<handler type="application/ecmascript">x()</handler>'), PROGRAM],
  [svg("", ` onload="${RUN}"`), PROGRAM],
  [svg("", ` onload${" ".repeat(25)}="${RUN}"`), PROGRAM],
  [svg("", `\nonload\n=\n"${RUN}"`), PROGRAM],
  [svg(`<animate attributeName="x" dur="1s" onbegin="${RUN}"/>`), PROGRAM],
  [svg('<set attributeName="on&#99;lick" to="x()"/>'), PROGRAM],
  [svg(`<a href="javascript:${RUN}"><path d="M0 0h40v30z"/></a>`), PROGRAM],
  [
    svg(`<a href="&#x000006a;avascript:${RUN}"><path d="M0 0h40v30z"/></a>`),
    PROGRAM,
  ],
  [
    svg(`<a xlink:href=" java&#x0A;script:${RUN}"><path d="M0 0h40v30z"/></a>`),
    PROGRAM,
  ],
  // A piece of a web page.
  ...[
    `<h:img xmlns:h="http://www.w3.org/1999/xhtml" srcset="${OUT}/a 1x"/>`,
    `<h:img xmlns:h="http://www.w3.org/1999/x&#x0000068;tml" srcset="${OUT}/a 1x"/>`,
    `<m:math xmlns:m="http://www.w3.org/1998/Math/MathML"/>`,
    `<foreignObject width="9" height="9"/>`,
    ...[
      `<img srcset="${OUT}/a 1x"/>`,
      `<video poster="${OUT}/a"/>`,
      `<iframe src="${OUT}/a"/>`,
      `<meta http-equiv="refresh" content="0;url=${OUT}/a"/>`,
    ].map(
      (page) =>
        `<foreignObject width="9" height="9"><body xmlns="http://www.w3.org/1999/xhtml">${page}</body></foreignObject>`,
    ),
    // Marked as one program's own, and still a web page.
    `<foreignObject requiredExtensions="http://example.com/x"><iframe xmlns="http://www.w3.org/1999/xhtml" src="${OUT}/a"/></foreignObject>`,
  ].map((inside): [string, DrawingRefusal] => [svg(inside), LOADS]),
  // An address outside the drawing.
  ...[
    `<image width="9" height="9" href="${OUT}/a"/>`,
    `<image width="9" height="9" href${" ".repeat(25)}="${OUT}/a"/>`,
    `<image width="9" height="9" href="//${OUTSIDE}/a"/>`,
    `<image width="9" height="9" href="\\\\${OUTSIDE}\\a"/>`,
    `<image width="9" height="9" href="ht&#10;tp://${OUTSIDE}/a"/>`,
    '<image width="9" height="9" xlink:href="a.png"/>',
    '<image width="9" height="9" href="#a"/>',
    `<image width="9" height="9" href="data:image/png;base64,AA" xlink:href="${OUT}/a"/>`,
    `<é:image xmlns:é="http://www.w3.org/2000/svg" width="9" height="9" href="${OUT}/a"/>`,
    `<use href="${OUT}/a.svg#a"/>`,
    `<filter id="f"><feImage href="${OUT}/a"/></filter><path filter="url(#f)" d="M0 0h9v9z"/>`,
    `<linearGradient xlink:href="${OUT}/a.svg#g"/>`,
    `<g xml:base="${OUT}/"><use href="#a"/></g>`,
    `<image width="9" height="9"><set attributeName="href" to="${OUT}/a"/></image>`,
    `<image width="9" height="9"><set attributeName="&#x0000068;ref" to="${OUT}/a"/></image>`,
    `<image width="9" height="9"><animate attributeName="xlink:href" values="${OUT}/a;b"/></image>`,
    `<path d="M0 0h9v9z"><set attributeName="fill" to="url(${OUT}/a.svg#g)"/></path>`,
    ...["fill", "mask", "filter", "clip-path", "cursor", "marker-start"].map(
      (name) => `<path d="M0 0h9v9z" ${name}="url(${OUT}/a.svg#g)"/>`,
    ),
    `<path style="fill:url( &quot;${OUT}/a.svg#b&quot; )" d="M0 0h9v9z"/>`,
    `<path style="fill:url(${OUT}/a b)" d="M0 0h9v9z"/>`,
    `<path style="--a:url(${OUT}/a);fill:var(--a)" d="M0 0h9v9z"/>`,
    `<style>@import "${OUT}/a.css";</style>`,
    `<style>@IMPORT url(${OUT}/a.css);</style>`,
    `<style>&#x0000040;import "${OUT}/a.css";</style>`,
    `<style>&#00000064;import "${OUT}/a.css";</style>`,
    `<style>@im<!-- -->port "${OUT}/a.css";</style>`,
    `<style>@im<![CDATA[port "${OUT}/a.css"]]>;</style>`,
    `<style>@im<?x?>port "${OUT}/a.css";</style>`,
    `<style>svg{background:u<!-- -->rl(${OUT}/a)}</style>`,
    `<style>svg{background:&#x0000075;rl(${OUT}/a)}</style>`,
    // An address that seems to start in a comment, and hides the next one.
    `<style>/*url(#*/@import url(${OUT}/a.css);</style>`,
    `<style>svg{background:image-set('${OUT}/a' 1x)}</style>`,
    `<style>svg{background:-webkit-image-set('${OUT}/a' 1x)}</style>`,
    `<style>@font-face{font-family:a;src:url(${OUT}/a.woff2)}text{font-family:a}</style><text y="9">a</text>`,
    '<style>@import url("https://fonts.googleapis.com/css2?family=Books");</style>',
  ].map((inside): [string, DrawingRefusal] => [svg(inside), LOADS]),
  [svg("", ` style="background-image:image-set('${OUT}/a' 1x)"`), LOADS],
  [`<?xml-stylesheet href="${OUT}/a.css"?>${svg("")}`, LOADS],
  [`<!DOCTYPE svg [<!ENTITY x SYSTEM "${OUT}/x">]>${svg("&x;")}`, LOADS],
  [
    `<!DOCTYPE svg [<!ENTITY h "href">]>${svg(`<image width="9" height="9"><set attributeName="&h;" to="${OUT}/a"/></image>`)}`,
    LOADS,
  ],
  [
    `<!DOCTYPE svg [<!ENTITY x "${OUT}/a">]>${svg('<image width="9" height="9" href="&x;"/>')}`,
    LOADS,
  ],
  [
    `<!DOCTYPE svg [<!ENTITY e "rl">]>${svg(`<style>svg{background:u&e;(${OUT}/a)}</style>`)}`,
    LOADS,
  ],
  // A backslash in a style, whatever comes after it.
  ...["\r\n", "&#13;&#10;", "\n", " ", "\f", ""].flatMap(
    (end): [string, DrawingRefusal][] =>
      [
        `<style>svg{background:\\75${end}rl(${OUT}/a)}</style>`,
        `<style>@\\69${end}mport "${OUT}/a.css";</style>`,
        `<path d="M0 0h9v9z" style="fill:u\\72${end}l(${OUT}/a.svg#g)"/>`,
        `<path d="M0 0h9v9z" mask="u\\72${end}l(${OUT}/a.svg#g)"/>`,
        `<path d="M0 0h9v9z" cursor="u\\000072${end}l(${OUT}/a),auto"/>`,
      ].map((inside) => [svg(inside), UNREADABLE]),
  ),
  [svg(`<style>svg{background:url(\\\\${OUTSIDE}\\a)}</style>`), UNREADABLE],
  // Quotes that are not where they seem: the address is in no string.
  [
    svg(`<style>svg{--a:'\\'"';background:url(${OUT}/a);--b:'"'}/*'*/</style>`),
    UNREADABLE,
  ],
  // What only a doctype could explain, or gives to elements unseen.
  [
    `<!DOCTYPE svg PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "a">${svg(`<style>&commat;import '${OUT}/a.css';</style>`)}`,
    UNREADABLE,
  ],
  [
    `<!DOCTYPE svg [<!ATTLIST svg onload CDATA "${RUN}">]>${svg("")}`,
    UNREADABLE,
  ],
  [
    `<!DOCTYPE svg [<!ENTITY x "&#38;#60;script>1&#38;#60;/script>">]>${svg("&x;")}`,
    UNREADABLE,
  ],
  [
    `<!DOCTYPE svg [<!ENTITY x "<script>${RUN}</script>">]>${svg("&x;")}`,
    UNREADABLE,
  ],
  [
    `<!DOCTYPE svg SYSTEM "a><!--"><svg ${NS} onload="${RUN}"><!-- --><svg/></svg>`,
    PROGRAM,
  ],
  // The letters read one way by us and another way by a browser.
  [
    `<?xml version="1.0"${" ".repeat(300)}encoding="iso-2022-jp"?>${svg("")}`,
    UNREADABLE,
  ],
  [`<?xml version="1.0" encoding="no-such"?>${svg("")}`, UNREADABLE],
  // Not XML, or not a drawing.
  ['<?xml version="1.0"?><!DOCTYPE svg [ ><svg/>', UNREADABLE],
  ["<svg/>", UNREADABLE],
  ["", UNREADABLE],
  [`<html xmlns="http://www.w3.org/1999/xhtml"/>`, UNREADABLE],
  [svg("<path>"), UNREADABLE],
  [svg("<path d='"), UNREADABLE],
  [svg("<!-- never closed"), UNREADABLE],
  [svg("<b:g/>"), UNREADABLE],
  [svg("&x;"), UNREADABLE],
  [svg("<nonsense/>"), UNREADABLE],
  [svg("<style>@im<g/>port 'a.css';</style>"), UNREADABLE],
  [svg("<style>a{content:'</style>"), UNREADABLE],
  [svg("<style>a{} /* never closed</style>"), UNREADABLE],
  [svg("<style>@namespace 'a';</style>"), UNREADABLE],
  [svg("<style>a{width:expression(1)}</style>"), UNREADABLE],
  [svg('<set attributeName="nonsense" to="1"/>'), UNREADABLE],
  [svg('<use href="data:image/svg+xml,a"/>'), UNREADABLE],
  // What the count of what is drawn could not follow.
  [svg('<path><set attributeName="class" to="a"/></path>'), UNREADABLE],
  [svg('<path id="%61"/>'), UNREADABLE],
  [svg('<style>path{D:path("M0 0h1")}</style>'), UNREADABLE],
  [svg('<marker/><set href="#a" attributeName="d" to="M0 0h1"/>'), UNREADABLE],
  // A font inside: nothing here can write one out again.
  [
    svg("<style>@font-face{src:url(data:font/woff2;base64,AA)}</style>"),
    "drawing-has-font",
  ],
  [
    svg(
      "<style>@font-face{src:url('data:application/x-font-ttf;base64,AA')}</style>",
    ),
    "drawing-has-font",
  ],
  // A picture packed where nobody looks.
  [svg("<text>data:image/jpeg;base64,/9j/4AAQ</text>"), PHOTO],
  [svg('<g id="data:image/jpeg;base64,/9j/4AAQ"/>'), PHOTO],
  [svg("<style>a{content:'data:image/jpeg;base64,/9j/4AAQ'}</style>"), PHOTO],
  [svg('<image href="data:image/png;base64,AA*A"/>'), PHOTO],
  [svg('<image href="data:image/png"/>'), PHOTO],
];

const SHAPE = '<path d="M0 0L30 30L0 30z"/>';
/** Parts that hold others, and the property that shows each. */
const HOLDERS = {
  pattern: ['pattern width="9" height="9"', "fill"],
  mask: ["mask", "mask"],
  clipPath: ["clipPath", "clip-path"],
  marker: ['marker markerWidth="9" markerHeight="9"', "marker-start"],
  filter: ["filter", "filter"],
} as const;

/** `uses` of a part in each of so many, one in another: a few lines that
    stand for `uses` ** `levels` shapes. */
export const nestedUses = (levels: number, uses: number, inside = SHAPE) =>
  svg(
    `<g id="a0">${inside}</g>` +
      Array.from(
        { length: levels },
        (_, i) =>
          `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(uses)}</g>`,
      ).join(""),
  );

/** Parts one in another by a property, `says` how: the property and the
    level it shows, as an attribute or a style. */
const nested = (
  kind: keyof typeof HOLDERS,
  says: (property: string, level: number) => string,
): string => {
  const [open, property] = HOLDERS[kind];
  let parts = "";
  for (let i = 0; i <= 25; i++) {
    const shown = i === 0 ? "" : says(property, i - 1);
    const shape = SHAPE.replace("/>", ` class="c${i}" id="i${i}" ${shown}/>`);
    // A filter shows a part by its address.
    const inside =
      kind === "filter"
        ? `<feImage href="#g${i}"/>`.repeat(3)
        : shape.repeat(3);
    parts += `<g id="g${i}">${shape}</g><${open} id="a${i}">${inside}</${kind}>`;
  }
  return parts;
};
const attribute = (property: string, level: number) =>
  `${property}="url(#a${level})"`;
/** The same by a style sheet, whose selectors ask for what `chosen` says. */
const bySheet = (
  chosen: (level: number) => string,
  value = (level: number) => `url(#a${level})`,
  wrap = (sheet: string) => sheet,
): string =>
  svg(
    `<style>${wrap(Array.from({ length: 25 }, (_, i) => `${chosen(i + 1)}{mask:${value(i)}}`).join(""))}</style>${nested("mask", () => "")}`,
  );

/** Small drawings that ask a browser for far more than they hold. */
export const ENDLESS: [string, string][] = [
  ["use, two of two", nestedUses(19, 2)],
  ["use, ten of ten", nestedUses(7, 10)],
  [
    "use, a long chain",
    svg(
      `<g id="a0">${SHAPE}</g>${Array.from({ length: 1000 }, (_, i) => `<use id="a${i + 1}" href="#a${i}"/>`).join("")}`,
    ),
  ],
  [
    "use, a chain with few copies",
    svg(
      `<g id="a0">${SHAPE}</g>${Array.from({ length: 300 }, (_, i) => `<use id="a${i + 1}" href="#a${i}"/>`).join("")}`,
    ),
  ],
  [
    "use, a long chain with its start at the end",
    svg(
      `${Array.from({ length: 9_000 }, (_, i) => `<use id="a${i}" href="#a${i + 1}"/>`).join("")}<g id="a9000"/>`,
    ),
  ],
  ["use, of a blur", nestedUses(4, 10, '<g filter="blur(3px)"><text/></g>')],
  [
    "use, by %41 and a line end",
    nestedUses(19, 2).replaceAll('"#a', '"#%6&#10;1'),
  ],
  [
    "use, of a line of tiny dashes",
    nestedUses(
      3,
      10,
      '<path stroke="#000" stroke-dasharray=".001" d="M0 0H400"/>',
    ),
  ],
  [
    "use, of a line of tiny dashes by a style",
    nestedUses(
      3,
      10,
      '<style>path{stroke-dasharray:.001}</style><path d="M0 0H400"/>',
    ),
  ],
  [
    "use, of a long line",
    svg(
      `<path id="a" d="M0 0${"h1v1".repeat(5_000)}"/>${'<use href="#a"/>'.repeat(4_000)}`,
    ),
  ],
  ...[
    "<text><textPath href='#a'/></text>",
    "<animateMotion><mpath href='#a'/></animateMotion>",
  ].map((follows): [string, string] => [
    `a long line, followed by many: ${follows}`,
    svg(
      `<path id="a" d="M0 0${"h1v1".repeat(5_000)}"/>${follows.repeat(4_000)}`,
    ),
  ]),
  ...Object.keys(HOLDERS).map((kind): [string, string] => [
    `${kind}, by attributes`,
    svg(nested(kind as keyof typeof HOLDERS, attribute)),
  ]),
  [
    "each kind in another",
    svg(
      nestedUses(4, 10).replace(/<svg[^>]*>|<\/svg>/g, "") +
        `<mask id="m"><use href="#a4"/></mask><pattern id="p" width="9" height="9"><rect mask="url(#m)"/><rect mask="url(#m)"/></pattern><clipPath id="c"><text fill="url(#p)"/></clipPath>${'<rect clip-path="url(#c)"/>'.repeat(9)}`,
    ),
  ],
  [
    "mask, by a style of its own",
    svg(nested("mask", (name, level) => `style="${name}:url(#a${level})"`)),
  ],
  [
    "mask, put in by an animation",
    svg(
      nested("mask", () => "").replace(
        /class="c(\d+)" id="i\d+" \/>/g,
        (_, level) =>
          `><set attributeName="mask" to="url(#a${Number(level) - 1})"/></path>`,
      ),
    ),
  ],
  [
    "a color, put in by an animation",
    svg(
      `<pattern id="p" width="9" height="9">${SHAPE.repeat(1_000)}</pattern>${'<path><set attributeName="fill" to="url(#p)"/></path>'.repeat(300)}`,
    ),
  ],
  ["mask, by a class", bySheet((i) => `.c${i}`)],
  ["mask, by a name", bySheet((i) => `#i${i}`)],
  ["mask, by more than a class", bySheet((i) => `mask > .c${i}:not(.b):hover`)],
  ["mask, by one of many", bySheet((i) => `.b, rect ~ g, .c${i}, a`)],
  ["mask, by a class in brackets", bySheet((i) => `mask :is(.c${i})`)],
  ["mask, by a value of an attribute", bySheet((i) => `[class="c${i}"]`)],
  ["mask, by any in the drawing", bySheet(() => "svg :hover")],
  ["mask, by any with a class", bySheet(() => "svg [class]")],
  [
    "mask, by one of a very long list",
    svg(
      `<style>.a,.${"b".repeat(1_000_001)}[x].d,.c{mask:url(#m)}</style><mask id="m"><path class="a"/></mask>`,
    ),
  ],
  ["mask, by every path", bySheet(() => "path")],
  [
    "mask, in a rule for screens",
    bySheet(
      (i) => `.c${i}`,
      undefined,
      (sheet) => `@media all{${sheet}}`,
    ),
  ],
  [
    "mask, in a rule in a rule",
    bySheet(
      (i) => `&amp; .c${i}`,
      undefined,
      (sheet) => `svg{${sheet}}`,
    ),
  ],
  [
    "mask, by a step of an animation",
    bySheet(
      () => "12.5%",
      undefined,
      (sheet) => `@keyframes a{${sheet}}`,
    ),
  ],
  [
    "mask, by a name of the style's own",
    bySheet(
      (i) => `.c${i}`,
      (i) => `var(--m${i});--m${i}:url("#a${i}")`,
    ),
  ],
  ["mask, after brackets that do not fit", bySheet((i) => `.b (]{}.c${i}`)],
  [
    "a name of the style's own, twice in the next",
    svg(
      `<style>svg{--a0:blur(3px);${Array.from({ length: 25 }, (_, i) => `--a${i + 1}:var(--a${i}) var(--a${i});`).join("")}}g{filter:var(--a25)}</style><g>${SHAPE}</g>`,
    ),
  ],
  [
    "a mask that each child takes over",
    svg(
      `<mask id="m">${SHAPE.repeat(100)}</mask><g mask="url(#m)">${'<path mask="inherit"/>'.repeat(3_000)}</g>`,
    ),
  ],
  [
    "gradients that borrow, a long chain",
    svg(
      `<linearGradient id="a0"/>${Array.from({ length: 3000 }, (_, i) => `<linearGradient id="a${i + 1}" href="#a${i}"/><rect fill="url(#a${i + 1})"/>`).join("")}`,
    ),
  ],
  [
    "a gradient of many stops",
    svg(
      `<linearGradient id="g">${"<stop/>".repeat(1000)}</linearGradient><linearGradient id="h" href="#g"/><g fill="url(#h)">${"<path/>".repeat(2_000)}</g>`,
    ),
  ],
  [
    "a color from around, in each other",
    svg(
      Array.from(
        { length: 6 },
        (_, i) =>
          `<g ${i % 2 ? "stroke" : "fill"}="url(#p${i})"><pattern id="p${i + 1}" width="9" height="9">${SHAPE.repeat(20)}</pattern></g>`,
      ).join("") +
        `<pattern id="p0" width="9" height="9">${SHAPE.repeat(20)}</pattern><path fill="url(#p6)"/>`,
    ),
  ],
  [
    "a marker at each point of a line",
    svg(
      `<marker id="m">${SHAPE.repeat(100)}</marker><path marker-mid="url(#m)" d="M0 0${"h1".repeat(3_000)}"/>`,
    ),
  ],
  [
    "a line's pattern, in the marker at each point",
    svg(
      `<pattern id="p" width="9" height="9">${SHAPE.repeat(100)}</pattern><marker id="m">${'<path fill="context-stroke"/>'.repeat(10)}</marker><path stroke="url(#p)" marker-mid="url(#m)" d="M0 0${"h1".repeat(500)}"/>`,
    ),
  ],
  [
    "many rules for all",
    svg(`<style>${"*{x:y}".repeat(18_000)}</style>${"<g/>".repeat(18_000)}`),
  ],
  [
    "a long line in a style, for each element",
    svg(
      `<style>rect{clip-path:polygon(${"1px 2px,".repeat(5_000)}1px 2px)}</style>${'<rect width="40" height="30"/>'.repeat(500)}`,
    ),
  ],
  [
    "blurs in a style, for each element",
    svg(
      `<style>rect{filter:${"blur(1px) ".repeat(90)}}</style>${'<rect width="40" height="30"/>'.repeat(500)}`,
    ),
  ],
  [
    "a property that is a word of our own language",
    nestedUses(
      19,
      2,
      `<style>g{constructor:1;__proto__:url(#a0)}</style><path/>`,
    ),
  ],
  [
    "a line that an animation puts in, with a marker at each point",
    svg(
      `<marker id="m">${SHAPE.repeat(100)}</marker><path marker-mid="url(#m)"><set attributeName="d" to="M0 0${"h1".repeat(3_000)}"/></path>`,
    ),
  ],
  [
    "a shape that is thinned by more than half of the drawing",
    svg(
      '<filter id="f"><feMorphology radius="20"/></filter><rect width="40" height="30" filter="url(#f)"/>',
    ),
  ],
  [
    "a dash that an animation makes as short as nothing",
    svg(
      '<path stroke="#000" d="M0 9H40"><animate attributeName="stroke-dasharray" from="1" by="-.99999" dur="1s"/></path>',
    ),
  ],
  // Parts that lead back to themselves.
  ["use, of itself", svg('<g id="a"><use href="#a"/></g>')],
  [
    "a mask and a clip in a circle",
    svg(
      '<mask id="a"><path clip-path="url(#b)"/></mask><clipPath id="b"><path mask="url(#a)"/></clipPath>',
    ),
  ],
  ["a gradient of itself", svg('<linearGradient id="a" href="#a"/>')],
];

/** A shape as large as the drawing. */
const FULL = 'width="40" height="30"';
const shown = (part: string) => (n: number) =>
  svg(part + '<use href="#a"/>'.repeat(n));
/** A filter on all of the drawing, shown `n` times. */
const filtered = (steps: string) =>
  shown(
    `<filter id="f" x="0" y="0" width="1" height="1">${steps}</filter><g id="a"><rect ${FULL} fill="#0a08" filter="url(#f)"/></g>`,
  );
const MOVES =
  '<circle r="9"><animate attributeName="cx" values="0;40" dur="1s" repeatCount="indefinite"/></circle>';
/** A line to and fro in the drawing, of so many pieces. */
const star = (pieces: number): string =>
  Array.from(
    { length: pieces },
    (_, i) => `L${(i * 17) % 40} ${(i * 13) % 30}`,
  ).join("");
const GIF = Buffer.from("GIF89a").toString("base64");

/**
 * Small drawings with few parts whose time grows with the pixels they cover:
 * their name, how many of the part are too many, and the drawing with `n`.
 * With enough of it, each kept a page 1,280 pixels wide, two pixels to one,
 * busy for ten seconds to more than a minute, or took up to 4 GB.
 */
export const COSTLY: [string, number, (n: number) => string][] = [
  ["a blur of 50", 973, shown(`<rect id="a" ${FULL} filter="blur(50px)"/>`)],
  ["a filter that blurs", 100, filtered('<feGaussianBlur stdDeviation="5"/>')],
  [
    "blurs as small as a dot",
    4_096,
    shown(
      '<filter id="f" x="0" y="0" width="1" height="1" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation=".05"/></filter><g id="a" filter="url(#f)"><rect width="1" height="1"/></g>',
    ),
  ],
  [
    "noise of 255 layers",
    100,
    filtered('<feTurbulence baseFrequency=".5" numOctaves="255"/>'),
  ],
  ["thinned by 1", 10, filtered('<feMorphology radius="1"/>')],
  [
    "20 steps in a filter",
    822,
    filtered('<feComposite in2="SourceAlpha"/>'.repeat(20)),
  ],
  [
    "50 layers in a filter",
    178,
    filtered(`<feMerge>${"<feMergeNode/>".repeat(50)}</feMerge>`),
  ],
  [
    "a matrix of nine",
    100,
    filtered('<feConvolveMatrix order="3" kernelMatrix="1 1 1 1 1 1 1 1 1"/>'),
  ],
  [
    "a pattern of small tiles",
    9_233,
    shown(
      `<pattern id="p" width=".5" height=".5" patternUnits="userSpaceOnUse"><rect width=".3" height=".3"/></pattern><rect id="a" ${FULL} fill="url(#p)"/>`,
    ),
  ],
  [
    "a pattern whose tile is as large as the drawing",
    224,
    shown(
      `<pattern id="p" width="1" height="1"><circle r="9"/></pattern><rect id="a" ${FULL} fill="url(#p)"/>`,
    ),
  ],
  [
    "a mask",
    4_442,
    shown(
      `<mask id="m"><rect ${FULL}/></mask><rect id="a" ${FULL} mask="url(#m)"/>`,
    ),
  ],
  [
    "a gradient as a mask",
    300,
    shown(
      `<style>.a{mask-image:linear-gradient(red,#0000)}</style><rect id="a" class="a" ${FULL}/>`,
    ),
  ],
  [
    "a clip of 200 shapes",
    250,
    shown(
      `<clipPath id="c">${'<circle cx="20" cy="15" r="14"/>'.repeat(200)}</clipPath><rect id="a" ${FULL} clip-path="url(#c)"/>`,
    ),
  ],
  [
    "a clip drawn in a style",
    25_600,
    shown(
      `<style>.a{clip-path:path("M0 0${star(60)}")}</style><rect id="a" class="a" ${FULL}/>`,
    ),
  ],
  [
    "a line to and fro",
    8_320,
    shown(`<path id="a" fill="none" stroke="red" d="M0 0${star(300)}"/>`),
  ],
  [
    "wide dashes",
    300,
    shown(
      '<path id="a" stroke="#000" stroke-width="30" stroke-linecap="round" stroke-dasharray=".1" d="M0 9C20 0 20 30 40 9"/>',
    ),
  ],
  [
    "a word with 20 shadows",
    100,
    shown(
      `<style>text{text-shadow:${Array(20).fill("0 0 9px red").join()}}</style><text id="a" y="20">Books</text>`,
    ),
  ],
  [
    "a photo, each time in another size",
    11_325,
    (n) =>
      svg(
        `<image id="a" ${FULL} href="data:image/png;base64,${PACKED}"/>${Array.from({ length: n }, (_, i) => `<use href="#a" transform="scale(${1 - i / 1e6})"/>`).join("")}`,
      ),
  ],
  [
    "a colored letter as large as the drawing",
    500,
    shown('<text id="a" y="28" font-size="30">\u{1f4da}</text>'),
  ],
  [
    "words, each letter turned",
    10_000,
    shown(
      '<text id="a" x="1 9 17 25 33" y="25" font-size="16" rotate="1 2 3 4 5">Books</text>',
    ),
  ],
  [
    "blurs at the top of a very long drawing",
    1_000,
    (n) =>
      board(
        40,
        3_000,
        `<filter id="f" x="0" y="0" ${FULL} filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation=".5"/></filter>${`<rect ${FULL} filter="url(#f)"/>`.repeat(n)}`,
      ),
  ],
  [
    "blurs at the start of a very wide drawing",
    1_000,
    (n) =>
      board(
        4_000,
        30,
        `<filter id="f" x="0" y="0" ${FULL} filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation=".5"/></filter>${`<rect ${FULL} filter="url(#f)"/>`.repeat(n)}`,
      ),
  ],
  [
    "a blur far wider than its place",
    400,
    shown(
      '<filter id="f" x="0" y="0" width="1" height="1" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="2"/></filter><g id="a" filter="url(#f)"><rect width="1" height="1"/></g>',
    ),
  ],
  [
    "a wide blur after a name with a sign in it",
    400,
    shown(
      `<style>.a{filter:url("#b;") blur(9px)}</style><rect id="a" class="a" width="1" height="1"/>`,
    ),
  ],
  [
    "a shift by another picture",
    120,
    filtered('<feDisplacementMap in2="SourceGraphic" scale="20"/>'),
  ],
  [
    "a light",
    50,
    filtered(
      '<feDiffuseLighting><feDistantLight azimuth="5"/></feDiffuseLighting>',
    ),
  ],
  [
    "a change of colors",
    400,
    shown(`<rect id="a" ${FULL} filter="brightness(.5)"/>`),
  ],
  [
    "groups that shine through",
    4_000,
    shown(`<g id="a" opacity=".5"><rect ${FULL}/><rect ${FULL}/></g>`),
  ],
  [
    "a shape mixed with what is behind it",
    1_000,
    shown(`<rect id="a" ${FULL} style="mix-blend-mode:hue"/>`),
  ],
  [
    "a waved line under a word",
    1_200,
    shown('<text id="a" y="20" text-decoration="underline wavy">Books</text>'),
  ],
  [
    "a gradient on a small shape made large",
    1_000,
    shown(
      '<linearGradient id="g"><stop/></linearGradient><g id="a" fill="url(#g)"><path transform="scale(200)" d="M0 0h.2v.2z"/></g>',
    ),
  ],
  [
    "words made large by their group",
    2_000,
    (n) =>
      board(
        800,
        600,
        `<style>g{font-size:40em}</style><g>${"<text>Books</text>".repeat(n)}</g>`,
      ),
  ],
  [
    "dashes measured in a length of their own",
    400,
    shown(
      '<path id="a" stroke="#000" pathLength="5000" stroke-dasharray="1" d="M0 9H40"/>',
    ),
  ],
  [
    "dashes as short as on the screen",
    300,
    shown(
      '<path id="a" stroke="#000" vector-effect="non-scaling-stroke" stroke-dasharray=".5" d="M0 9H40"/>',
    ),
  ],
  [
    "a dot that an animation makes large",
    3_000,
    shown(
      '<circle id="a" r=".1"><animate attributeName="r" values=".1;40" dur="1s"/></circle>',
    ),
  ],
  ["shapes as large as the drawing", 100_000, shown(`<rect id="a" ${FULL}/>`)],
  [
    "blurs that stand in the file",
    1_000,
    (n) => svg(`<rect ${FULL} filter="blur(50px)"/>`.repeat(n)),
  ],
  [
    "very short dashes that stand in the file",
    5_000,
    (n) =>
      svg(
        `<g stroke="#000" stroke-dasharray=".001">${'<path d="M0 9h.5"/>'.repeat(n)}</g>`,
      ),
  ],
  [
    "gradients behind the drawing",
    1_000,
    (n) =>
      svg(
        "",
        ` style="background:${Array(n).fill("radial-gradient(red,#0000)").join()}"`,
      ),
  ],
  [
    "a blur, beside something that moves",
    100,
    shown(`${MOVES}<rect id="a" width="4" height="3" filter="blur(.1px)"/>`),
  ],
  [
    "a mask, beside something that a style moves",
    100,
    shown(
      `<style>@keyframes k{to{opacity:.5}}circle{animation:k 1s infinite}</style><circle r="9"/><mask id="m"><rect ${FULL}/></mask><rect id="a" ${FULL} mask="url(#m)"/>`,
    ),
  ],
  [
    "a mask, beside a picture that moves",
    100,
    shown(
      `<image width="9" height="9" href="data:image/gif;base64,${GIF}"/><mask id="m"><rect ${FULL}/></mask><rect id="a" ${FULL} mask="url(#m)"/>`,
    ),
  ],
];

const many = (length: number, make: (i: number) => string): string =>
  Array.from({ length }, (_, i) => make(i)).join("");

/** Large ordinary drawings that repeat much, as maps, charts, boards and
    pages of words do, in the size and the places such a drawing has. */
export const REPEATING: [string, string][] = [
  [
    "a page of 6,000 letters from a PDF",
    board(
      612,
      792,
      `<defs>${many(90, (i) => `<g id="glyph-0-${i}"><path d="${"M 4.9 -6.2 C 4.9 -7.1 4 -7.9 3.1 -7.9 L 0.5 -7.9 ".repeat(8)}"/></g>`)}</defs>${many(6_000, (i) => `<g fill="rgb(0%,0%,0%)" fill-opacity="1"><use xlink:href="#glyph-0-${i % 90}" x="${50 + (i % 85) * 6}" y="${60 + Math.floor(i / 85) * 9.5}"/></g>`)}`,
    ),
  ],
  [
    "a chart of 20,000 points",
    board(
      800,
      600,
      `<style>*{stroke-linejoin: round; stroke-linecap: butt}</style><defs><path id="m1" d="M 0 3 C 0.795609 3 1.55874 2.683901 2.12132 2.12132 C 2.683901 1.55874 3 0.795609 3 0 Z" style="stroke: #1f77b4"/><clipPath id="c"><rect width="800" height="600"/></clipPath></defs><g clip-path="url(#c)">${many(20_000, (i) => `<use xlink:href="#m1" x="${(i * 7) % 800}" y="${(i * 13) % 599}" style="fill: #1f77b4; stroke: #1f77b4"/>`)}</g>`,
    ),
  ],
  [
    "a map of 30,000 shapes and 3,000 signs",
    board(
      2_000,
      1_500,
      `<style>.road{fill:none;stroke:#888;stroke-dasharray:4 2}.park{fill:url(#hatch)}.sign{fill:#24c}</style><defs><clipPath id="c"><rect width="2000" height="1500"/></clipPath><pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse"><path stroke="#0a0" d="M0 0L4 4"/></pattern><symbol id="s" viewBox="0 0 9 9">${'<path class="sign" d="M0 0L9 9H0z"/>'.repeat(8)}</symbol></defs><g clip-path="url(#c)">${many(28_000, (i) => `<path class="road" d="M${(i * 7) % 1_960} ${(i * 11) % 1_460}l9.5 12.25 8 7.5 6-3 9 11"/>`)}${many(2_000, (i) => `<path class="park" d="M${(i * 37) % 1_960} ${(i * 53) % 1_460}l28.6 38 24.9 -20.8z"/>`)}${many(3_000, (i) => `<use href="#s" x="${(i * 29) % 1_990}" y="${(i * 31) % 1_490}" width="9" height="9"/>`)}</g>`,
    ),
  ],
  [
    "a board of 500 cards with shadows",
    board(
      2_750,
      1_600,
      many(500, (i) => {
        const [x, y] = [10 + (i % 25) * 110, 10 + Math.floor(i / 25) * 80];
        return `<g filter="url(#f${i})"><rect x="${x}" y="${y}" width="90" height="60" rx="8" fill="#fff"/></g><defs><filter id="f${i}" x="${x - 12}" y="${y - 8}" width="114" height="84" filterUnits="userSpaceOnUse"><feFlood flood-opacity="0" result="b"/><feColorMatrix in="SourceAlpha" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="h"/><feOffset dy="4"/><feGaussianBlur stdDeviation="6"/><feComposite in2="h" operator="out"/><feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.25 0"/><feBlend in2="b" result="e"/><feBlend in="SourceGraphic" in2="e"/></filter></defs>`;
      }),
    ),
  ],
  [
    "a graph of 5,000 arrows",
    board(
      1_600,
      1_200,
      `<marker id="a" viewBox="0 0 9 9" markerWidth="9" markerHeight="9" orient="auto"><path d="M0 0L9 4.5 0 9z" fill="context-stroke"/></marker><g stroke="#333" marker-end="url(#a)">${many(5_000, (i) => `<path d="M${(i * 7) % 1_500} ${(i * 11) % 1_080}c31 11 51 71 90 111"/>`)}</g>`,
    ),
  ],
  [
    "icons in a gradient from the drawing itself",
    svg(
      `${SHAPE.repeat(500)}<defs><linearGradient id="g"><stop/></linearGradient></defs>`,
      ' fill="url(#g)"',
    ),
  ],
  [
    "a picture of 12 soft lights and a grain",
    board(
      1_200,
      800,
      `${many(12, (i) => `<circle cx="${i * 100}" cy="${(i * 170) % 800}" r="120" fill="#${i + 100}" filter="url(#f${i})"/><filter id="f${i}" x="${i * 100 - 220}" y="${((i * 170) % 800) - 220}" width="440" height="440" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="50"/></filter>`)}<filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3"/></filter><rect width="1200" height="800" filter="url(#n)" opacity=".2"/>`,
    ),
  ],
  [
    "a sign that turns",
    board(
      400,
      300,
      `<g><animateTransform attributeName="transform" type="rotate" from="0 200 150" to="360 200 150" dur="2s" repeatCount="indefinite"/>${many(40, (i) => `<path d="M${i * 9} 9l9 30" stroke="#24c" stroke-dasharray="1 150"><animate attributeName="stroke-dasharray" values="1 150;90 150" dur="2s"/></path>`)}</g>`,
    ),
  ],
];

/** A drawing with a photo in a place that nothing shows it from. The drawing
    is taken, and the photo is not in what we write. */
export const packedAway = (base64: string): string[] => {
  const address = `data:image/jpeg;base64,${base64}`;
  return [
    svg(`<metadata>${base64}</metadata>`),
    svg(`<!--${address}--><?note ${address}?>`),
    svg(`<title>${address}</title><desc>${address}</desc>`),
    svg(`<g data-original="${address}">${address}</g>`),
    svg(
      `<i:pgf xmlns:i="http://ns.adobe.com/AdobeIllustrator/10.0/" xlink:href="${address}">${base64}</i:pgf>`,
    ),
    svg(`<g xmlns:x="http://example.com/x" x:absref="${address}"/>`),
    svg("", ` content="${address}"`),
  ];
};

const lines = (base64: string, end: string) =>
  base64.replace(/.{76}/g, `$&${end}`);

/**
 * Ordinary drawings in the styles of four programs: their published formats,
 * with made-up shapes. `refused` names the ones that are not taken: each
 * holds something only another site or a web page can give.
 */
export const ordinary = (
  png: string,
  jpeg: string,
): { name: string; text: string; refused?: DrawingRefusal }[] => [
  {
    name: "Illustrator, exported with classes",
    text: `<?xml version="1.0" encoding="UTF-8"?>
<svg id="Layer_1" data-name="Layer 1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 150">
  <defs>
    <style>
      .cls-1 { fill: url(#linear-gradient); }
      .cls-1, .cls-2, .cls-3 { stroke-width: 0px; }
      .cls-2 { fill: none; stroke: #1d1d1b; stroke-miterlimit: 10; stroke-width: 3px; }
      .cls-3 { fill: #e94e1b; isolation: isolate; opacity: .6; mix-blend-mode: multiply; }
      .cls-4 { clip-path: url(#clippath); }
    </style>
    <linearGradient id="linear-gradient" x1="20" y1="75" x2="180" y2="75" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#fcea10"/>
      <stop offset="1" stop-color="#009640"/>
    </linearGradient>
    <clipPath id="clippath"><circle class="cls-2" cx="100" cy="75" r="60"/></clipPath>
  </defs>
  <g class="cls-4"><rect class="cls-1" x="20" y="20" width="160" height="110" rx="8"/></g>
  <path class="cls-2" d="M30,120c20-60,60-90,140-90"/>
  <circle class="cls-3" cx="140" cy="100" r="30"/>
</svg>`,
  },
  {
    name: "Illustrator, saved with its own copy of the drawing",
    text: `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 24.0.1, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
	<!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
	<!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">
	<!ENTITY ns_graphs "http://ns.adobe.com/Graphs/1.0/">
	<!ENTITY ns_svg "http://www.w3.org/2000/svg">
	<!ENTITY ns_xlink "http://www.w3.org/1999/xlink">
]>
<svg version="1.1" xmlns:x="&ns_extend;" xmlns:i="&ns_ai;" xmlns:graph="&ns_graphs;" id="Layer_1"
	 xmlns="&ns_svg;" xmlns:xlink="&ns_xlink;" x="0px" y="0px" width="200px" height="150px"
	 viewBox="0 0 200 150" style="enable-background:new 0 0 200 150;" xml:space="preserve">
<style type="text/css">
<![CDATA[
	.st0{fill:#FFFFFF;stroke:#000000;stroke-width:4;stroke-linejoin:round;}
	.st1{fill:#2D2E83;}
	.st2{font-family:'MyriadPro-Regular', sans-serif;}
	.st3{font-size:20px;}
]]>
</style>
<metadata>
	<sfw  xmlns="&ns_extend;"><slices></slices><sliceSourceBounds  bottomLeftOrigin="true" height="150" width="200" x="0" y="0"></sliceSourceBounds></sfw>
</metadata>
<switch>
	<foreignObject requiredExtensions="&ns_ai;" x="0" y="0" width="1" height="1">
		<i:aipgfRef  xlink:href="#adobe_illustrator_pgf"></i:aipgfRef>
	</foreignObject>
	<g i:extraneous="self">
		<rect x="10" y="10" class="st0" width="180" height="130"/>
		<polygon class="st1" points="100,30 130,110 70,110 "/>
		<text transform="matrix(1 0 0 1 40 132)" class="st1 st2 st3">Paper Lantern</text>
	</g>
</switch>
<i:aipgf  id="adobe_illustrator_pgf"><![CDATA[ eJzVvWmPHceVIPq9gfoPeT8Y ]]></i:aipgf>
</svg>`,
  },
  {
    name: "Illustrator, with a placed photo",
    text: `<?xml version="1.0" encoding="iso-8859-1"?>
<svg version="1.1" id="Ebene_1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="0px" y="0px" viewBox="0 0 200 150" style="enable-background:new 0 0 200 150;" xml:space="preserve">
<g><defs><rect id="SVGID_1_" x="20" y="15" width="160" height="120"/></defs>
<clipPath id="SVGID_2_"><use xlink:href="#SVGID_1_"  style="overflow:visible;"/></clipPath>
<g style="clip-path:url(#SVGID_2_);"><image style="overflow:visible;" width="90" height="60" id="Foto_1_" xlink:href="data:image/jpeg;base64,${lines(jpeg, "&#xA;")}" transform="matrix(2 0 0 2 10 10)"></image></g></g>
</svg>`,
  },
  {
    name: "Illustrator, a mask and a symbol",
    text: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 150"><defs><style>.a{mask:url(#m);}.b{fill:#fff;}.c{fill:url(#r);}</style><radialGradient id="r" cx="100" cy="75" r="70" gradientTransform="translate(0 20) scale(1 .7)" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1"/></radialGradient><mask id="m" x="0" y="0" width="200" height="150" maskUnits="userSpaceOnUse"><rect class="b" width="200" height="150"/><circle cx="60" cy="60" r="30"/></mask><symbol id="s" viewBox="0 0 20 20"><path d="M10 0l10 20H0z"/></symbol></defs><title>Books</title><g class="a"><rect class="c" width="200" height="150"/></g><use width="20" height="20" transform="translate(150 20) rotate(15)" xlink:href="#s"/></svg>`,
  },
  {
    name: "Figma, a card with a shadow",
    text: `<svg width="200" height="150" viewBox="0 0 200 150" fill="none" xmlns="http://www.w3.org/2000/svg">
<g filter="url(#filter0_d_12_34)">
<rect x="20" y="16" width="160" height="110" rx="12" fill="white"/>
<rect x="20.5" y="16.5" width="159" height="109" rx="11.5" stroke="black" stroke-opacity="0.1"/>
</g>
<path fill-rule="evenodd" clip-rule="evenodd" d="M60 50C60 44.4772 64.4772 40 70 40H130C135.523 40 140 44.4772 140 50V90C140 95.5228 135.523 100 130 100H70C64.4772 100 60 95.5228 60 90V50Z" fill="url(#paint0_linear_12_34)"/>
<defs>
<filter id="filter0_d_12_34" x="8" y="8" width="184" height="134" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
<feFlood flood-opacity="0" result="BackgroundImageFix"/>
<feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/>
<feOffset dy="4"/>
<feGaussianBlur stdDeviation="6"/>
<feComposite in2="hardAlpha" operator="out"/>
<feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.25 0"/>
<feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow_12_34"/>
<feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow_12_34" result="shape"/>
</filter>
<linearGradient id="paint0_linear_12_34" x1="100" y1="40" x2="100" y2="100" gradientUnits="userSpaceOnUse">
<stop stop-color="#7C3AED"/>
<stop offset="1" stop-color="#DB2777"/>
</linearGradient>
</defs>
</svg>`,
  },
  {
    name: "Figma, a picture fill",
    text: `<svg width="200" height="150" viewBox="0 0 200 150" fill="none" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
<rect width="200" height="150" rx="20" fill="url(#pattern0_1_2)"/>
<defs>
<pattern id="pattern0_1_2" patternContentUnits="objectBoundingBox" width="1" height="1">
<use xlink:href="#image0_1_2" transform="matrix(0.0111111 0 0 0.0148148 0 0.0555556)"/>
</pattern>
<image id="image0_1_2" width="90" height="60" preserveAspectRatio="none" xlink:href="data:image/png;base64,${png}"/>
</defs>
</svg>`,
  },
  {
    name: "Figma, words and a mask",
    text: `<svg width="200" height="150" viewBox="0 0 200 150" fill="none" xmlns="http://www.w3.org/2000/svg">
<mask id="mask0_5_6" style="mask-type:luminance" maskUnits="userSpaceOnUse" x="0" y="0" width="200" height="150">
<path d="M200 0H0V150H200V0Z" fill="white"/>
</mask>
<g mask="url(#mask0_5_6)" style="mix-blend-mode:multiply" opacity="0.8">
<circle cx="150" cy="40" r="60" fill="#22C55E"/>
</g>
<text fill="#111827" xml:space="preserve" style="white-space: pre" font-family="Inter" font-size="16" font-weight="600" letter-spacing="-0.02em"><tspan x="16" y="45.8182">Books &#x26; authors&#10;</tspan><tspan x="16" y="70">Rated 4 &lt; 5</tspan></text>
</svg>`,
  },
  {
    name: "Figma, a blurred background (a web page inside)",
    text: `<svg width="200" height="150" viewBox="0 0 200 150" fill="none" xmlns="http://www.w3.org/2000/svg">
<foreignObject x="-4" y="-4" width="208" height="158"><div xmlns="http://www.w3.org/1999/xhtml" style="backdrop-filter:blur(2px);clip-path:url(#bgblur_0_7_8_clip_path);height:100%;width:100%"></div></foreignObject><g data-figma-bg-blur-radius="4"><rect width="200" height="150" fill="#D9D9D9" fill-opacity="0.4"/></g>
<defs><clipPath id="bgblur_0_7_8_clip_path" transform="translate(4 4)"><rect width="200" height="150"/></clipPath></defs>
</svg>`,
    refused: LOADS,
  },
  {
    name: "Inkscape, shapes and its notes",
    text: `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape (http://www.inkscape.org/) -->
<svg
   width="200mm"
   height="150mm"
   viewBox="0 0 200 150"
   version="1.1"
   id="svg5"
   inkscape:version="1.3.2 (091e20e, 2023-11-25)"
   sodipodi:docname="books.svg"
   inkscape:export-filename="C:\\Made Up\\books.png"
   xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
   xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
   xmlns:xlink="http://www.w3.org/1999/xlink"
   xmlns="http://www.w3.org/2000/svg"
   xmlns:svg="http://www.w3.org/2000/svg"
   xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
   xmlns:cc="http://creativecommons.org/ns#"
   xmlns:dc="http://purl.org/dc/elements/1.1/">
  <sodipodi:namedview id="namedview7" pagecolor="#ffffff" inkscape:zoom="0.74" inkscape:current-layer="layer1"><inkscape:grid type="xygrid" id="grid1" /></sodipodi:namedview>
  <title id="title1">Books</title>
  <defs id="defs2">
    <inkscape:path-effect effect="spiro" id="path-effect1" is_visible="true" />
    <linearGradient inkscape:collect="always" id="linearGradient1"><stop style="stop-color:#ff7f2a;stop-opacity:1;" offset="0" id="stop1" /><stop style="stop-color:#ff7f2a;stop-opacity:0;" offset="1" id="stop2" /></linearGradient>
    <linearGradient inkscape:collect="always" xlink:href="#linearGradient1" id="linearGradient2" x1="20" y1="40" x2="120" y2="40" gradientUnits="userSpaceOnUse" />
    <marker style="overflow:visible" id="Triangle" refX="0" refY="0" orient="auto-start-reverse" markerWidth="1" markerHeight="1" viewBox="0 0 1 1" preserveAspectRatio="xMidYMid"><path transform="scale(0.5)" style="fill:context-stroke;fill-rule:evenodd;stroke:context-stroke;stroke-width:1pt" d="M 5.77,0 -2.88,5 V -5 Z" id="path135" /></marker>
    <filter style="color-interpolation-filters:sRGB" inkscape:label="Blur" id="filter1" x="-0.1" y="-0.1" width="1.2" height="1.2"><feGaussianBlur stdDeviation="1.5" id="feGaussianBlur1" /></filter>
  </defs>
  <g inkscape:label="Layer 1" inkscape:groupmode="layer" id="layer1">
    <rect style="fill:url(#linearGradient2);stroke:#000000;stroke-width:0.8;-inkscape-stroke:none;paint-order:markers stroke fill;filter:url(#filter1)" id="rect1" width="100" height="60" x="20" y="20" ry="6" />
    <path style="fill:none;stroke:#0000ff;stroke-width:2;marker-end:url(#Triangle)" d="M 20,120 C 60,90 100,140 150,100" id="path1" inkscape:connector-curvature="0" sodipodi:nodetypes="cc" />
    <path sodipodi:type="star" style="fill:#d40000" id="path2" inkscape:flatsided="false" sodipodi:sides="5" d="m 160,30 6,14 15,1 -11,10 3,15 -13,-8 -13,8 3,-15 -11,-10 15,-1 z" />
  </g>
  <metadata id="metadata1"><rdf:RDF><cc:Work rdf:about=""><dc:format>image/svg+xml</dc:format><cc:license rdf:resource="http://creativecommons.org/licenses/by/4.0/" /><dc:creator><cc:Agent><dc:title>Made Up</dc:title></cc:Agent></dc:creator></cc:Work></rdf:RDF></metadata>
</svg>`,
  },
  {
    name: "Inkscape, words, and words only it can draw",
    text: `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg:svg width="200" height="150" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" xmlns:svg="http://www.w3.org/2000/svg">
  <svg:defs><svg:rect x="10" y="80" width="120" height="50" id="rect9" /></svg:defs>
  <svg:text xml:space="preserve" style="font-style:normal;font-weight:normal;font-size:24px;line-height:1.25;font-family:sans-serif;-inkscape-font-specification:'sans-serif, Normal';letter-spacing:0px;fill:#000000;stroke:none" x="12" y="40" id="text1"><svg:tspan sodipodi:role="line" id="tspan1" x="12" y="40" style="stroke-width:1">Paper  Lantern</svg:tspan></svg:text>
  <svg:text xml:space="preserve" id="text2" style="font-size:12px;white-space:pre;shape-inside:url(#rect9);display:inline"><svg:tspan x="10" y="92">Seven Harbors<svg:tspan y="92" id="tspan2">
</svg:tspan></svg:tspan></svg:text>
  <svg:flowRoot id="flowRoot1" style="font-size:12px"><svg:flowRegion><svg:rect x="0" y="0" width="90" height="20" /></svg:flowRegion><svg:flowPara>Nobody sees this</svg:flowPara></svg:flowRoot>
</svg:svg>`,
  },
  {
    name: "Inkscape, a photo in lines",
    text: `<svg width="200" height="150" viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
  <image width="180" height="120" preserveAspectRatio="none" style="image-rendering:optimizeQuality" xlink:href="data:image/png;base64,${lines(png, "\n")}
" id="image1" x="10" y="15" />
</svg>`,
  },
  {
    name: "Inkscape, a photo that is linked, not embedded",
    text: `<svg width="200" height="150" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"><image width="180" height="120" xlink:href="shop.png" sodipodi:absref="/made-up/shop.png" /></svg>`,
    refused: LOADS,
  },
  {
    name: "draw.io, shapes with plain words",
    text: `<?xml version="1.0" encoding="UTF-8"?>
<!-- Do not edit this file with editors other than draw.io -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg xmlns="http://www.w3.org/2000/svg" style="background: transparent; background-color: transparent; color-scheme: light dark;" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="200px" height="150px" viewBox="-0.5 -0.5 200 150" content="&lt;mxfile host=&quot;app.diagrams.net&quot;&gt;&lt;diagram name=&quot;Page-1&quot;&gt;&lt;/diagram&gt;&lt;/mxfile&gt;"><defs><filter id="shadow"><feGaussianBlur in="SourceAlpha" stdDeviation="1.7" result="blur"/><feOffset in="blur" dx="3" dy="3" result="offsetBlur"/><feFlood flood-color="#3D4574" flood-opacity="0.4" result="offsetColor"/><feComposite in="offsetColor" in2="offsetBlur" operator="in" result="offsetBlur"/><feBlend in="SourceGraphic" in2="offsetBlur"/></filter></defs><rect fill="#ffffff" width="100%" height="100%" x="0" y="0" style="fill: light-dark(#ffffff, var(--ge-dark-color, #121212));"/><g><g data-cell-id="0"><g data-cell-id="1"><g data-cell-id="a-1"><g transform="translate(0.5,0.5)" style="filter: drop-shadow(rgba(0, 0, 0, 0.25) 2px 3px 2px);"><rect x="10" y="20" width="80" height="40" rx="6" ry="6" fill="#dae8fc" stroke="#6c8ebf" style="fill: light-dark(rgb(218, 232, 252), rgb(29, 41, 59)); stroke: light-dark(rgb(108, 142, 191), rgb(92, 121, 163));" pointer-events="all"/></g><g><g fill="#000000" font-family="Helvetica" text-anchor="middle" font-size="12px" style="fill: light-dark(rgb(0, 0, 0), rgb(255, 255, 255));"><text x="49.5" y="44.5">Books</text></g></g></g><g data-cell-id="a-2"><g><path d="M 90 40 L 133.63 40" fill="none" stroke="#000000" stroke-miterlimit="10" pointer-events="stroke"/><path d="M 138.88 40 L 131.88 43.5 L 133.63 40 L 131.88 36.5 Z" fill="#000000" stroke="#000000" stroke-miterlimit="10" pointer-events="all"/></g></g></g></g></g></svg>`,
  },
  {
    name: "draw.io, a picture shape",
    text: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="200px" height="150px" viewBox="-0.5 -0.5 200 150"><defs/><g><image x="9.5" y="9.5" width="120" height="80" xlink:href="data:image/png;base64,${png}" preserveAspectRatio="none"/><ellipse cx="150" cy="110" rx="30" ry="20" fill="#fff2cc" stroke="#d6b656" transform="rotate(20,150,110)" pointer-events="all"/></g></svg>`,
  },
  {
    name: "draw.io, words with formatting (a web page inside)",
    text: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200px" height="150px" viewBox="-0.5 -0.5 200 150"><g><rect x="10" y="20" width="80" height="40" fill="#fff" stroke="#000"/><g transform="translate(-0.5 -0.5)"><switch><foreignObject pointer-events="none" width="100%" height="100%" requiredFeatures="http://www.w3.org/TR/SVG11/feature#Extensibility" style="overflow: visible; text-align: left;"><div xmlns="http://www.w3.org/1999/xhtml" style="display: flex; width: 78px; height: 1px; padding-top: 40px; margin-left: 11px;"><div style="font-size: 12px; font-family: Helvetica;">Books</div></div></foreignObject><text x="50" y="44" font-family="Helvetica" font-size="12px" text-anchor="middle">Books</text></switch></g></g><switch><g requiredFeatures="http://www.w3.org/TR/SVG11/feature#Extensibility"/><a transform="translate(0,-5)" xlink:href="https://www.drawio.com/doc/faq/svg-export-text-problems" target="_blank"><text text-anchor="middle" font-size="10px" x="50%" y="100%">Text is not SVG - cannot display</text></a></switch></svg>`,
    refused: LOADS,
  },
  {
    name: "draw.io, an icon that is a drawing itself",
    text: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200px" height="150px"><image x="9" y="9" width="40" height="40" xlink:href="data:image/svg+xml;base64,${Buffer.from(svg("<path d='M0 0h9v9z'/>")).toString("base64")}"/></svg>`,
    refused: PHOTO,
  },
];

/** Made up from a seed, so a failure can be made again. */
export function numbers(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

/** The start of a PNG, in base64: enough to be called one. */
export const PACKED = "iVBORw0KGgoAAAANSUhEUg==";

/** Hostile drawings out of parts of known ones, each spelled another way. */
export function madeUp(pick: (below: number) => number): string {
  const one = <T>(from: readonly T[]): T => from[pick(from.length)]!;
  const letters = (letter: string): string => {
    const code = letter.codePointAt(0)!;
    return pick(2)
      ? `&#x${"0".repeat(pick(9))}${code.toString(16)};`
      : `&#${"0".repeat(pick(9))}${code};`;
  };
  const inStyle = (letter: string): string =>
    `\\${"0".repeat(pick(3))}${letter.codePointAt(0)!.toString(16)}${one(["\r\n", "&#13;&#10;", " ", "\n", "&#9;", "\r", ""])}`;
  /** A backslash is always refused, so most styles have none. */
  const waysInStyle = () => (pick(5) ? [letters] : [letters, inStyle]);
  /** Some letters of `text` spelled another way. */
  const spelled = (text: string, ways: ((letter: string) => string)[]) =>
    [...text].map((letter) => (pick(12) ? letter : one(ways)(letter))).join("");
  const address = (): string =>
    one([
      `${OUT}/a`,
      `//${OUTSIDE}/a`,
      `\\\\${OUTSIDE}\\a`,
      `http:\\\\${OUTSIDE}/a`,
      `\thttp:/${OUTSIDE}/a`,
      `h&#10;ttp://${OUTSIDE}/a`,
      `javascript:fetch('${OUT}/ran')`,
      "a.png",
      "#a",
      "&#160;#a",
      ` #a ${OUT}/a`,
      `data:image/png;base64,${PACKED}`,
      `data:image/svg+xml,<svg onload='fetch("${OUT}/ran")'/>`,
      `data:text/html,<img src='${OUT}/a'>`,
    ]);
  /** A piece of a style. Quotes and comments are whole, and hold anything. */
  const style = (deep = 0): string => {
    const hidden = () => (deep > 1 ? address() : style(deep + 1));
    return Array.from({ length: 1 + pick(6) }, () =>
      one([
        () => `/*${hidden().replaceAll("*/", "")}*/`,
        () => `"${hidden().replace(/["\n]/g, "")}"`,
        () => `'${hidden().replace(/['\n]/g, "")}'`,
        () =>
          `url(${one(["", '"', "'", " ", "/**/"])}${address()}${one(["", '"', "'", " "])})`,
        () => "url(#a)",
        // Quotes in a string, plain and with a backslash.
        () => `'"'`,
        () => `"'"`,
        () => `'\\'"'`,
        () => `"\\"'"`,
        () => `/*'*/`,
        () => `/*"*/`,
        () => "url( '#a' )",
        () => `background:url(${address()})`,
        () => `{background:image-set("${address()}" 1x)}`,
        () => `@import "${address()}";`,
        () => `@media print{${hidden()}}`,
        () => "svg{fill:url(#a);",
        () => "path{fill:rgb(1,2,3)}",
        () => "{",
        () => "}",
        () => ";",
        () => "(",
        () => ")",
        () => "-->",
        () => "<!-- x -->",
        () => "/",
        () => "*",
        () => "#",
        () => "u",
        () => "rl",
        () => "@media ",
        () => "\r\n",
        () => "é",
        () => ":",
        () => "--a:",
        () => "var(--a)",
        () => "url",
        () => "\f",
        () => "\\",
      ])(),
    ).join("");
  };
  const quoted = (text: string) => text.replace(/["<]/g, letters);
  const known = () =>
    /<svg[^>]*>([^]*)<\/svg>/.exec(one(HOSTILE)[0])?.[1] ?? "";
  const part = (): string => {
    switch (pick(9)) {
      case 0:
      case 1:
        return `<style>${spelled(style(), [...waysInStyle(), (letter) => `<!-- -->${letter}`, (letter) => `<![CDATA[${letter}]]>`]).replace(/<(?![!])/g, "&lt;")}</style>`;
      case 2:
        return `<path d="M0 0h9v9z" ${one(["style", "fill", "mask", "filter", "cursor", "clip-path", "marker-end", "transform", "x", "class", "data-a"])}="${quoted(spelled(style(), waysInStyle()))}"/>`;
      case 3:
        return `<${one(["image", "use", "a", "feImage", "g", "x:image", "s:image"])} width="9" height="9" ${one(["href", "xlink:href", "x:href", "HREF", "src", "xml:base", "data-src"])}="${quoted(spelled(address(), [letters]))}"><rect width="9" height="9"/></${"_"}>`;
      case 4:
        return `<image width="9" height="9"><${"set"} attributeName="${quoted(spelled(one(["href", "xlink:href", "onclick", "fill", "style", "x"]), [letters]))}" to="${quoted(address())}"/></image>`;
      case 5:
        return `<${one(["metadata", "title", "x:note", "flowRoot"])}>${known()}</${"_"}>`;
      case 6:
        return `<g ${one(["onclick", "x:onclick", "ONCLICK", "data-onclick", "id", "xlink:onclick"])}="${quoted(spelled(`fetch('${OUT}/ran')`, [letters]))}">${known()}</g>`;
      case 7:
        return `<!--${known().replaceAll("--", "")}--><text y="9">${spelled(quoted(style()), [letters]).replace(/<(?![!])/g, "&lt;")}</text>`;
      default:
        return known();
    }
  };
  // `</_>` closes what was opened last.
  const inside = Array.from({ length: 1 + pick(3) }, part)
    .join("")
    .replace(/<([\w:]+)((?:(?!<\1)[^])*?)<\/_>/g, "<$1$2</$1>");
  const start = one([
    "",
    "",
    "",
    '<?xml version="1.1"?>',
    '<?xml version="1.0" encoding="windows-1252"?>',
    '<!DOCTYPE svg [<!ENTITY e "rl(">]>',
    '<?note href="a"?>',
  ]);
  return `${start}${svg(inside, ' xmlns:x="urn:x" xmlns:s="http://www.w3.org/2000/svg"')}`;
}
