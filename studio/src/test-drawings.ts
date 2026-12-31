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

/** The site every hostile drawing asks. A test may put its own there. */
export const OUTSIDE = "outside.test";
const OUT = `http://${OUTSIDE}`;
/** What a hostile drawing runs: it asks too, so one listener hears both. */
const RUN = `fetch('${OUT}/ran')`;

const PROGRAM = "drawing-has-program";
const LOADS = "drawing-loads-from-elsewhere";
const PHOTO = "drawing-has-photo";
const FONT = "drawing-has-font";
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
  // A font inside: nothing here can write one out again. Whatever its address
  // is called, a browser reads a font there.
  ...[
    "font/woff2;base64,AA",
    "application/x-font-ttf;base64,AA",
    "x-font/woff;base64,AA",
    "binary/octet-stream;base64,AA",
    ";base64,AA",
    "image/svg+xml,a",
  ].map((font): [string, DrawingRefusal] => [
    svg(
      `<style>a{x:y}@FONT-FACE{font-family:"}";src:local(a),url('data:${font}')}</style>`,
    ),
    FONT,
  ]),
  // Letters drawn in the file, and another name for a font.
  [
    svg(
      '<font><font-face font-family="a"/><glyph unicode="A" d="M0 0h9v9z"/></font><text font-family="a">A</text>',
    ),
    FONT,
  ],
  [
    svg(
      '<font-face font-family="a"><font-face-src><font-face-name name="Courier"/></font-face-src></font-face><text font-family="a">A</text>',
    ),
    FONT,
  ],
  [
    svg(
      '<font-face><font-face-src><font-face-uri href="data:font/woff;base64,AA"/></font-face-src></font-face>',
    ),
    FONT,
  ],
  // Safari uses the letters in a part that is left out as well.
  ...[
    ["<metadata>", "</metadata>"],
    ['<x:note xmlns:x="urn:x">', "</x:note>"],
    ['<g requiredExtensions="http://example.com/x">', "</g>"],
  ].map(([start, end]): [string, DrawingRefusal] => [
    svg(
      `${start}<font><font-face font-family="a"/><glyph unicode="A" d="M0 0h9v9z"/></font>${end}<text font-family="a">A</text>`,
    ),
    FONT,
  ]),
  // Words that only Safari still draws.
  [svg('<text id="a">A</text><text><tref href="#a"/></text>'), UNREADABLE],
  [svg('<text><altGlyph href="#a">A</altGlyph></text>'), UNREADABLE],
  // A picture packed where nobody looks.
  [svg("<text>data:image/jpeg;base64,/9j/4AAQ</text>"), PHOTO],
  [svg('<g id="data:image/jpeg;base64,/9j/4AAQ"/>'), PHOTO],
  [svg("<style>a{content:'data:image/jpeg;base64,/9j/4AAQ'}</style>"), PHOTO],
  [svg('<image href="data:image/png;base64,AA*A"/>'), PHOTO],
  [svg('<image href="data:image/png"/>'), PHOTO],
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
