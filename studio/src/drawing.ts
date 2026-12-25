/**
 * A drawing (SVG) written out again. A browser runs and fetches what an SVG
 * holds, so the file a person gives is never put on the web: it is read with
 * a strict XML parser, and a new one is written that holds only what is
 * listed here. The other answer is one reason why not.
 *
 * | In the file                                      | In ours            |
 * | ------------------------------------------------ | ------------------ |
 * | ELEMENTS and ATTRIBUTES, of the drawing's own    | written afresh     |
 * | A picture inside the file                        | the caller's clean copy of it |
 * | Comments, metadata, titles, a program's own notes, and any attribute not listed | left out: no browser draws them |
 * | The address of a link (`a`)                      | left out, and what the link holds is kept: a drawing is shown as a picture, where no link works |
 * | A script, an `on…` attribute, a `javascript:` link | refused          |
 * | A piece of a web page, any other address outside the drawing | refused |
 * | A style with a backslash, or a function or at-rule not listed | refused |
 * | A font inside the file, and anything else not known | refused         |
 * | Parts that are drawn again and again (MAX_DRAWN_AGAIN) | refused      |
 *
 * What would change the picture is refused, never left out, so a person
 * does not lose a part without knowing. One thing can still differ: a style
 * that chooses elements by their neighbors (`:nth-child(2)`, `a + b`) or by
 * an attribute that is not listed sees fewer of them.
 *
 * A part can be drawn in many places (`use`, a pattern, a mask, a marker),
 * and such parts can hold one another, so a file of 1,091 bytes froze the
 * page it was shown on and took 8 GB. What a browser would draw is therefore
 * added up before a drawing is taken ("How much is drawn").
 *
 * What is not added up: how long one element takes by itself, which grows
 * with the file and not faster. And an animation is drawn again for every
 * frame.
 *
 * This file runs by itself, with nothing but Node and `saxes`, because a
 * second program carries the same bytes. It is one pass: the time and the
 * memory grow with the size and not faster.
 */
import { SaxesParser, type SaxesAttributeNS } from "saxes";

/* ---- How much one drawing may ask ---- */

/** The most the Studio takes of any photo, and all of it is in memory. What
    is written keeps to it too: it can be larger than what was read. */
const MAX_BYTES = 50_000_000;
/** A detailed map has tens of thousands. With the next one, it keeps the
    time spent here to a few seconds. */
const MAX_ELEMENTS = 200_000;
/** Of the whole drawing. */
const MAX_ATTRIBUTES = 1_000_000;
/** The XML reader in browsers stops at 256, and each level is work for every
    prefix in it. */
const MAX_DEPTH = 200;
/** Each is opened and saved again by the caller, one after another. */
const MAX_PICTURES = 100;
/** Strings, comments, functions and addresses in all styles together. */
const MAX_STYLE_PARTS = 2_000_000;
/** Of all style sheets together. */
const MAX_SELECTORS = 200_000;
/** In one list. A longer one is taken to choose any element. */
const MAX_SELECTOR_LETTERS = 1_000_000;
/** Brackets and signs of styles, and classes, looked at to count what is
    drawn. A map of 200,000 shapes, each with ten values, has four million. */
const MAX_MARKS = 5_000_000;
/**
 * How much may be drawn beside what stands in the file once, in plain shapes
 * ("How much is drawn"). Measured in Chromium on a Mac, 24 December 2026, with
 * the largest drawing of 38 hostile kinds that is still taken: most were drawn
 * in under two seconds and the slowest, of filters as large as the drawing, in
 * six and a half, with less than 500 MB. The most that any of 998 drawings
 * found on that Mac asks for is 20,000; a page of 6,000 letters from a PDF
 * asks for 76,000, and a chart of 20,000 points for 82,000.
 */
const MAX_DRAWN_AGAIN = 250_000;
/** Illustrator's own has about 1,000 letters. */
const MAX_DOCTYPE = 20_000;
/** Each short name stands for up to 300 letters, so they could make a small
    file large. Illustrator's drawings use about ten. */
const MAX_SHORT_NAMES = 10_000;

/* ---- What is known ---- */

const words = (text: string) => new Set(text.trim().split(/\s+/));

const SVG = "http://www.w3.org/2000/svg";
const XLINK = "http://www.w3.org/1999/xlink";
const XML = "http://www.w3.org/XML/1998/namespace";
const XHTML = "http://www.w3.org/1999/xhtml";
const MATHML = "http://www.w3.org/1998/Math/MathML";

const ELEMENTS = words(`
  svg g defs symbol use switch a style
  path rect circle ellipse line polyline polygon image text tspan textPath
  linearGradient radialGradient stop pattern clipPath mask marker filter
  feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix
  feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood
  feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode
  feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile
  feTurbulence animate animateMotion animateTransform mpath set`);

/** The drawing's own elements that no browser draws: words about it, and
    what SVG once had or never got (Inkscape still writes some). */
const NOT_DRAWN = words(`
  title desc metadata view cursor color-profile
  font font-face font-face-src font-face-uri font-face-name font-face-format
  glyph missing-glyph hkern vkern altGlyph altGlyphDef altGlyphItem glyphRef
  tref flowRoot flowRegion flowRegionExclude flowPara flowSpan flowDiv
  flowLine solidColor solidcolor hatch hatchpath mesh meshgradient meshrow
  meshpatch animateColor`);

const PROGRAMS = words("script handler listener");

/** Written as they are: no browser reads a style in them. */
const PLAIN = words("id class d points systemLanguage");

const ATTRIBUTES = words(`
  style transform media x y width height cx cy r rx ry x1 y1 x2 y2 dx dy
  pathLength viewBox preserveAspectRatio rotate textLength lengthAdjust
  startOffset method spacing side path
  markerWidth markerHeight markerUnits refX refY orient
  gradientUnits gradientTransform spreadMethod fx fy fr offset
  patternUnits patternContentUnits patternTransform clipPathUnits maskUnits
  maskContentUnits
  filterUnits primitiveUnits in in2 result type values tableValues slope
  intercept amplitude exponent mode operator k1 k2 k3 k4 order kernelMatrix
  divisor bias targetX targetY edgeMode preserveAlpha kernelUnitLength
  surfaceScale diffuseConstant specularConstant specularExponent azimuth
  elevation z pointsAtX pointsAtY pointsAtZ limitingConeAngle scale
  xChannelSelector yChannelSelector stdDeviation radius baseFrequency
  numOctaves seed stitchTiles
  attributeName begin dur end min max restart repeatCount repeatDur calcMode
  keyTimes keySplines keyPoints from to by additive accumulate
  alignment-baseline baseline-shift clip clip-path clip-rule color
  color-interpolation color-interpolation-filters color-rendering cursor
  direction display dominant-baseline fill fill-opacity fill-rule filter
  flood-color flood-opacity font-family font-size font-size-adjust
  font-stretch font-style font-variant font-weight
  glyph-orientation-horizontal glyph-orientation-vertical image-rendering
  letter-spacing lighting-color marker-end marker-mid marker-start mask
  mask-type opacity overflow paint-order pointer-events shape-rendering
  stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset
  stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity
  stroke-width text-anchor text-decoration text-overflow text-rendering
  transform-origin
  unicode-bidi vector-effect visibility word-spacing writing-mode`);

const FUNCTIONS = words(`
  rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark
  calc min max clamp var
  matrix matrix3d translate translatex translatey translatez translate3d
  scale scalex scaley scalez scale3d rotate rotatex rotatey rotatez rotate3d
  skew skewx skewy perspective cubic-bezier steps linear
  blur brightness contrast drop-shadow grayscale hue-rotate invert opacity
  saturate sepia path polygon circle ellipse inset rect
  linear-gradient radial-gradient conic-gradient
  repeating-linear-gradient repeating-radial-gradient
  not is where lang nth-child nth-last-child nth-of-type nth-last-of-type
  format local`);
const AT_RULES = words(`
  @media @supports @layer @keyframes @-webkit-keyframes @font-face`);

/** Functions that load a picture. `url` is one whose address is not whole. */
const LOADS = /^(url|src|(.*-)?image(-set)?|(.*-)?cross-fade)$/;

/* ---- The answer ---- */

/** Why a drawing is not taken, as a fixed code. */
export type DrawingRefusal =
  | "drawing-has-program"
  | "drawing-loads-from-elsewhere"
  | "drawing-has-photo"
  | "drawing-has-font"
  | "photo-unreadable"
  | "photo-too-large";

export interface Refused {
  refused: DrawingRefusal;
}

export interface Drawing {
  svg: string;
  /** In pixels, from its own width and height or its view box. */
  width?: number;
  height?: number;
}

/** What was read. In `svg`, `\0` and a number and `\0` stand where a picture
    goes: XML has no such letter. */
export interface Reading extends Drawing {
  pictures: Buffer[];
}

/** A picture's bytes without anything hidden in them, or null when that
    cannot be done. */
export type CleanPicture = (
  picture: Buffer,
) => Buffer | null | Promise<Buffer | null>;

class Refusal extends Error {
  why: DrawingRefusal;
  constructor(why: DrawingRefusal) {
    super(why);
    this.why = why;
  }
}
const refuse = (why: DrawingRefusal): never => {
  throw new Refusal(why);
};

/**
 * Write a drawing out again. Without `clean`, or when it answers null, a
 * drawing with a picture inside is refused. What `clean` throws is thrown
 * on: a full disk is not the drawing's fault.
 */
export async function writeDrawing(
  bytes: Uint8Array,
  clean?: CleanPicture,
): Promise<Drawing | Refused> {
  const read = readDrawing(bytes);
  if ("refused" in read) return read;
  const { pictures, svg, ...size } = read;
  let left = MAX_BYTES - Buffer.byteLength(svg);
  const pieces = svg.split("\0");
  // One after another, so memory holds one opened picture.
  for (let at = 1; at < pieces.length; at += 2) {
    const cleaned = (await clean?.(pictures[Number(pieces[at])]!)) ?? null;
    const type = cleaned && pictureType(cleaned);
    if (!type) return { refused: "drawing-has-photo" };
    const start = `data:image/${type};base64,`;
    // Every three bytes are four letters. A photo saved afresh can be many
    // times larger, so it counts before the next one is opened.
    left -= start.length + Math.ceil(cleaned.length / 3) * 4;
    if (left < 0) return { refused: "photo-too-large" };
    pieces[at] = start + cleaned.toString("base64");
  }
  return { svg: pieces.join(""), ...size };
}

function pictureType(bytes: Buffer): string | null {
  const start = bytes.toString("latin1", 0, 12);
  if (start.startsWith("\xff\xd8\xff")) return "jpeg";
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (/^GIF8[79]a/.test(start)) return "gif";
  return /^RIFF[^]{4}WEBP$/.test(start) ? "webp" : null;
}

/* ---- Reading it ---- */

/** An element that is open. */
interface Open {
  /** Neither it nor what is in it is written. */
  leftOut: boolean;
  /** Inside a `text`, the one place where words are drawn. */
  text: boolean;
  /** A style's words so far; null for any other element. */
  css: string | null;
  /** What it adds to what is drawn; null when it is left out. */
  part: Part | null;
}

/**
 * The first half: everything but cleaning the pictures. `hear` is given all
 * the words in the file as they are meant, also those that are left out:
 * values, text, comments and the doctype.
 */
export function readDrawing(
  bytes: Uint8Array,
  hear?: (words: string) => void,
): Reading | Refused {
  if (bytes.length > MAX_BYTES) return { refused: "photo-too-large" };
  try {
    return read(bytes, hear);
  } catch (error) {
    // Anything else thrown here is the parser's word that it is not XML.
    return {
      refused: error instanceof Refusal ? error.why : "photo-unreadable",
    };
  }
}

function read(bytes: Uint8Array, hear?: (words: string) => void): Reading {
  const start = Buffer.from(bytes.subarray(0, 200)).toString("latin1");
  const encoding =
    /^<\?xml\s[^>]*?\bencoding\s*=\s*["']([\w.:-]+)/.exec(start)?.[1] ??
    "utf-8";
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);

  const pictures: Buffer[] = [];
  const out: string[] = [];
  const open: Open[] = [];
  const room: Room = { left: MAX_BYTES, styleParts: MAX_STYLE_PARTS };
  const drawn = new Drawn(text.includes("marker"));
  const size: Pick<Drawing, "width" | "height"> = {};
  let elements = 0;
  let attributes = 0;
  // Browsers read every XML as version 1.0, whatever it says.
  const parser = new SaxesParser({
    xmlns: true,
    position: false,
    defaultXMLVersion: "1.0",
    forceXMLVersion: true,
  });

  parser.on("xmldecl", (says) => {
    // One that `start` did not show: the letters may have been read wrongly.
    const said = says.encoding?.toLowerCase() ?? "utf-8";
    if (said !== encoding.toLowerCase() && said !== "utf-8") {
      refuse("photo-unreadable");
    }
  });
  if (hear) parser.on("comment", hear);
  parser.on("processinginstruction", ({ target, body }) => {
    hear?.(body);
    if (/^xml-stylesheet$/i.test(target)) {
      refuse("drawing-loads-from-elsewhere");
    }
  });
  parser.on("doctype", (doctype) => {
    hear?.(doctype);
    const names = shortNames(doctype);
    if (names.length === 0) return;
    let uses = 0;
    for (const _ of text.matchAll(/&[^#]/g)) {
      if (++uses > MAX_SHORT_NAMES) refuse("photo-too-large");
    }
    for (const [name, value] of names) parser.ENTITIES[name] ??= value;
  });
  parser.on("attribute", ({ value }) => {
    hear?.(value);
    if (++attributes > MAX_ATTRIBUTES) refuse("photo-too-large");
  });
  parser.on("opentag", (tag) => {
    const { uri, local } = tag;
    const parent = open.at(-1);
    if (++elements > MAX_ELEMENTS || open.length >= MAX_DEPTH) {
      refuse("photo-too-large");
    }
    if (!parent && (uri !== SVG || local !== "svg")) refuse("photo-unreadable");
    if (uri === XHTML || uri === MATHML) refuse("drawing-loads-from-elsewhere");
    const given = Object.values(tag.attributes);
    let leftOut = parent?.leftOut ?? false;
    let written = "";
    if (uri !== SVG) {
      leftOut = true; // A drawing program's notes to itself.
    } else {
      if (PROGRAMS.has(local)) refuse("drawing-has-program");
      if (NOT_DRAWN.has(local) || isForOneProgram(given)) leftOut = true;
      else if (local === "foreignObject") {
        refuse("drawing-loads-from-elsewhere");
      } else if (!ELEMENTS.has(local)) refuse("photo-unreadable");
      written = writeAttributes(local, given, pictures, room);
    }
    const isStyle = uri === SVG && local === "style";
    // A style counts wherever it is, and its words are only its own.
    if ((isStyle && leftOut) || (parent && parent.css !== null)) {
      refuse("photo-unreadable");
    }
    if (!parent) {
      if (leftOut) refuse("photo-unreadable");
      Object.assign(size, sizeOf(given));
    }
    open.push({
      leftOut,
      text: local === "text" || (parent?.text ?? false),
      css: isStyle ? "" : null,
      part: leftOut
        ? null
        : drawn.open(local, given, written, parent?.part ?? null),
    });
    if (leftOut) return;
    out.push(`<${local}${parent ? "" : ` xmlns="${SVG}"`}${written}`, ">");
  });
  const onWords = (words: string) => {
    hear?.(words);
    const inside = open.at(-1);
    if (!inside || inside.leftOut) return;
    if (inside.css !== null) inside.css += words;
    else if (inside.text) {
      out.push(escape(words, room));
      inside.part!.once += words.length / LETTERS;
    }
  };
  parser.on("text", onWords);
  parser.on("cdata", onWords);
  parser.on("closetag", ({ local }) => {
    const { leftOut, css } = open.pop()!;
    if (leftOut) return;
    if (css) {
      const style = writeStyle(css, pictures, room);
      drawn.sheet(style);
      out.push(escape(style, room));
    }
    if (out.at(-1) === ">") out[out.length - 1] = "/>";
    else out.push(`</${local}>`);
  });
  parser.write(text).close();

  const svg = `${out.join("")}\n`;
  // With the names of its parts, which `room` leaves out.
  if (Buffer.byteLength(svg) > MAX_BYTES) refuse("photo-too-large");
  // Every picture's address has become a number by now, so one that is left
  // is packed where nobody looks.
  if (/data:image|;base64,/i.test(svg)) refuse("drawing-has-photo");
  drawn.mustBeFew();
  return { svg, pictures, ...size };
}

/**
 * The names a drawing gives to words (`<!ENTITY ns_svg "http://…">`), as
 * Illustrator writes them. A doctype with anything else in it is refused: it
 * can load a file, or hold elements and attributes nobody sees.
 */
function shortNames(doctype: string): [string, string][] {
  if (doctype.length > MAX_DOCTYPE) refuse("photo-unreadable");
  const names: [string, string][] = [];
  const inside = /\[([^]*)\]\s*$/.exec(doctype)?.[1] ?? "";
  const rest = inside.replace(
    /<!--[^]*?-->|<!ENTITY\s+([\w.:-]+)\s+(?:"([^"&%<]{0,300})"|'([^'&%<]{0,300})')\s*>/g,
    (_, name?: string, double?: string, single?: string) => {
      if (name) names.push([name, double ?? single ?? ""]);
      return "";
    },
  );
  if (/\s(SYSTEM|PUBLIC)\s/.test(rest)) refuse("drawing-loads-from-elsewhere");
  if (rest.trim()) refuse("photo-unreadable");
  return names;
}

/**
 * Whether an element is only for a program with an extension of its own, as
 * Illustrator marks its copy of the drawing. Browsers have two extensions,
 * and draw nothing that asks for another.
 */
const isForOneProgram = (given: SaxesAttributeNS[]): boolean =>
  given.some(
    ({ name, value }) =>
      name === "requiredExtensions" &&
      !value.split(/\s+/).every((each) => each === XHTML || each === MATHML),
  );

function sizeOf(given: SaxesAttributeNS[]): Pick<Drawing, "width" | "height"> {
  const value = (called: string) =>
    given.find(({ name }) => name === called)?.value ?? "";
  const box = value("viewBox")
    .trim()
    .split(/[\s,]+/);
  const pixels = (name: string, inBox: string | undefined) =>
    Math.round(
      Number(/^\s*([\d.]+)(?:px)?\s*$/.exec(value(name))?.[1]) || Number(inBox),
    );
  const width = pixels("width", box[2]);
  const height = pixels("height", box[3]);
  // Any number can be written there, also one too large to count with.
  const isSize = (each: number) => Number.isSafeInteger(each) && each > 0;
  return isSize(width) && isSize(height) ? { width, height } : {};
}

/* ---- Writing it ---- */

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "\t": "&#9;",
  "\n": "&#10;",
  "\r": "&#13;",
};
/** What one drawing may still ask for. */
interface Room {
  /** Bytes of words and values it is written with. */
  left: number;
  styleParts: number;
}
const PIECE = 65_536;

/** Words of an element. Only an attribute needs its line ends spelled. One
    letter can become six, so a long text is written piece by piece and
    stopped where the room ends, not measured when it is in memory. */
function escape(text: string, room: Room, letters = /[&<>\r]/g): string {
  let written = "";
  for (let at = 0; at < text.length; at += PIECE) {
    const piece = text
      .slice(at, at + PIECE)
      .replace(letters, (letter) => ESCAPES[letter]!);
    room.left -= Buffer.byteLength(piece);
    if (room.left < 0) refuse("photo-too-large");
    written += piece;
  }
  return written;
}
const attribute = (name: string, value: string, room: Room): string =>
  ` ${name}="${escape(value, room, /[&<>"\t\n\r]/g)}"`;

function writeAttributes(
  element: string,
  given: SaxesAttributeNS[],
  pictures: Buffer[],
  room: Room,
): string {
  let written = "";
  let href: string | null = null;
  for (const { uri, local, value } of given) {
    if (uri === XML) {
      if (local === "space" || local === "lang") {
        written += attribute(`xml:${local}`, value, room);
      } else if (local === "base") writeAddress("", value, pictures);
    } else if (local === "href" && (uri === "" || uri === XLINK)) {
      // Browsers use the plain one when there are two.
      const address = writeAddress(element, value, pictures);
      if (uri === "" || href === null) href = address;
    } else if (uri !== "") {
      // A drawing program's own.
    } else if (/^on/i.test(local)) {
      refuse("drawing-has-program");
    } else if (PLAIN.has(local)) {
      written += attribute(local, value, room);
    } else if (ATTRIBUTES.has(local)) {
      if (local === "attributeName") checkAnimated(value);
      if (element === "style" && local === "type" && value !== "text/css") {
        if (value) refuse("photo-unreadable"); // No browser uses it.
      }
      written += attribute(local, writeStyle(value, pictures, room), room);
    }
  }
  return href ? written + attribute("href", href, room) : written;
}

/** An animation can put in an address or a program later. */
function checkAnimated(value: string): void {
  const name = value.trim();
  if (/^on/i.test(name)) refuse("drawing-has-program");
  if (/href$/i.test(name)) refuse("drawing-loads-from-elsewhere");
  // Any style could be for another class, and none is known to be.
  if (name === "class") refuse("photo-unreadable");
  if (!ATTRIBUTES.has(name) && !PLAIN.has(name)) refuse("photo-unreadable");
}

/** An address as ours: a part of this drawing, or a picture inside it. */
function writeAddress(
  element: string,
  value: string,
  pictures: Buffer[],
): string {
  const address = value.replace(/[\t\n\r]/g, "").trim();
  const shows = element === "image" || element === "feImage";
  if (/^(java|vb)script:/i.test(address)) refuse("drawing-has-program");
  // An `a` without one draws the same, and still has its style and place.
  if (address === "" || element === "a") return "";
  // An `image` of a part would load the whole drawing again.
  if (address.startsWith("#") && element !== "image") return address;
  if (/^data:/i.test(address) && shows) return writePicture(address, pictures);
  if (/^data:/i.test(address)) refuse("photo-unreadable");
  return refuse("drawing-loads-from-elsewhere");
}

/** Take the picture out of a `data:` address, and leave its number. */
function writePicture(address: string, pictures: Buffer[]): string {
  if (pictures.length >= MAX_PICTURES) refuse("photo-too-large");
  // Not a photo.
  if (/^data:(font|application)\//i.test(address)) refuse("photo-unreadable");
  const comma = address.indexOf(",");
  const [body = ""] = address.slice(comma + 1).split("#", 1);
  if (comma < 0 || /[^\0-\x7f]/.test(body)) refuse("drawing-has-photo");
  let picture = unescaped(body);
  if (/;\s*base64\s*$/i.test(address.slice(0, comma))) {
    const base64 = picture.toString("latin1").replace(/\s+/g, "");
    // Node skips a letter that is not base64; a browser shows no picture.
    if (/[^A-Za-z0-9+/=]/.test(base64)) refuse("drawing-has-photo");
    picture = Buffer.from(base64, "base64");
  }
  pictures.push(picture);
  return `\0${pictures.length - 1}\0`;
}

/** The bytes of an address, where `%41` is one. In place: a photo written
    like this has millions of them. */
function unescaped(body: string): Buffer {
  const bytes = Buffer.from(body, "latin1");
  let length = 0;
  for (let at = 0; at < bytes.length; at++) {
    const hex = bytes[at] === 0x25 ? body.slice(at + 1, at + 3) : "";
    const isByte = /^[\da-f]{2}$/i.test(hex);
    bytes[length++] = isByte ? parseInt(hex, 16) : bytes[at]!;
    if (isByte) at += 2;
  }
  return bytes.subarray(0, length);
}

/**
 * The parts of a style that matter, found from left to right as a browser
 * does: a comment, a string, an address, a word with what makes it a
 * function or an at-rule, and what is left when one of those does not end.
 * With no backslash in it, a style has no second way to spell any of them,
 * and a string ends at the first quote like its own.
 * An address may have at most 99 spaces around it, so that the time does not
 * grow faster than the length.
 */
const CSS =
  /\/\*[^]*?\*\/|"[^"\n\r\f]*"|'[^'\n\r\f]*'|url\(\s{0,99}(?:"([^"\n\r\f]*)"|'([^'\n\r\f]*)'|([^\s"'()]*))\s{0,99}\)|@[\w\u0080-\uffff-]+\(?|(?<![\w\u0080-\uffff-])[\w\u0080-\uffff-]+\(|\/\*|["'@]/gi;

/** A whole style: a `style` element's, or an attribute's value. */
function writeStyle(css: string, pictures: Buffer[], room: Room): string {
  // Most attributes are a number, a word or a color.
  if (!/[("'\\@]|\/\*/.test(css)) return css;
  if (css.includes("\\")) refuse("photo-unreadable");
  let written = "";
  let from = 0;
  // Not `replace`, which finds every part before it hands over the first: a
  // million comments that never end would each be looked for to the end.
  for (const found of css.matchAll(CSS)) {
    if (--room.styleParts < 0) refuse("photo-too-large");
    const part = writePart(found, pictures);
    // Nearly all stay as they are, and a copy of each would fill the memory.
    if (part === found[0]) continue;
    written += css.slice(from, found.index) + part;
    from = found.index + found[0].length;
  }
  return written + css.slice(from);
}

function writePart(
  [part, double, single, bare]: RegExpExecArray,
  pictures: Buffer[],
): string {
  const inside = double ?? single ?? bare;
  if (inside !== undefined) {
    const address = inside.trim();
    // Nothing here can write a font out again.
    if (/^data:(font|application)\//i.test(address)) refuse("drawing-has-font");
    if (/^data:/i.test(address)) {
      return `url(${writePicture(address, pictures)})`;
    }
    if (address && !address.startsWith("#")) {
      refuse("drawing-loads-from-elsewhere");
    }
    const quote = double !== undefined ? '"' : single !== undefined ? "'" : "";
    return `url(${quote}${address}${quote})`;
  }
  // A whole string, and a whole comment. The comment stays as an empty one:
  // `a/**/b` is two words.
  if (/^["'][^]/.test(part)) return part;
  if (/^\/\*[^]/.test(part)) return "/**/";
  const isFunction = part.endsWith("(");
  const name = part.toLowerCase().replace("(", "");
  if (name === "@import" || (isFunction && LOADS.test(name))) {
    refuse("drawing-loads-from-elsewhere");
  }
  // Not a string or a comment that does not end.
  let known = !/^["'/]/.test(name);
  if (name.startsWith("@")) known = AT_RULES.has(name);
  else if (isFunction) known = FUNCTIONS.has(name);
  return known ? part : refuse("photo-unreadable");
}

/* ---- How much is drawn ---- */

/*
 * Every element is counted, and each time a part is named (`href="#a"`,
 * `fill="url(#a)"`, also in a style), all that the part stands for is counted
 * there again. The unit is one plain shape. Each part is added up once and
 * its sum kept, so the work grows with the file and not with what it draws.
 *
 * It is meant to be no less than what a browser draws, and may be more:
 * every value a style could give counts, also where another one wins, and a
 * selector is known by the last thing it asks for (`.b` of `g > .b:hover`).
 * Parts that lead back to themselves have no end, and are refused.
 */

/** So many letters of a path or a text take as long as one plain shape. */
const LETTERS = 40;
/** So many selectors, tried on one element, do too. */
const SELECTORS = 200;
/** What takes longer than a plain shape, in plain shapes. */
const BLUR = 200;
const HEAVY = new Map([
  ["image", 20],
  ["feGaussianBlur", BLUR],
  ["feDropShadow", BLUR],
  ["feDiffuseLighting", 500],
  ["feSpecularLighting", 500],
  ["feDisplacementMap", 500],
  ["feConvolveMatrix", 25_000],
]);
/** The same for a property that names a part, beside the part itself. */
const HEAVY_NAMED = new Map([
  ["fill", 20],
  ["stroke", 20],
  ["mask", 50],
  ["filter", 50],
]);
/** And for a property by itself, unless its value does nothing. A line may
    have a million dashes, which take 14 ms: only one that is drawn again and
    again is refused for it, after 250 times. */
const HEAVY_ALONE = new Map<string, { cost: number; idle: string }>([
  ["opacity", { cost: 10, idle: "1" }],
  ["mix-blend-mode", { cost: 10, idle: "normal" }],
  ["stroke-dasharray", { cost: 1_000, idle: "none" }],
]);
/** Letters of one block of a style that count for nothing. A line of any
    length can be written in one, and is drawn for each element it is for. */
const SHORT_BLOCK = 1_000;
const SHAPES = words(
  "path rect circle ellipse line polyline polygon text tspan textPath",
);
/** They draw with what their `href` names. A `use` stands for it. */
const BORROWS = words("linearGradient radialGradient pattern filter feImage");
/** They only follow the line of what it names. */
const FOLLOWS = words("textPath mpath");
/** What they say is said of another element. */
const ANIMATES = words("animate animateMotion animateTransform set");

/** Sums stop here, so that none becomes too large to count with. */
const ENDLESS = 1e12;
const add = (a: number, b: number): number => Math.min(ENDLESS, a + b);

/** How often what a property asks for is drawn: once around the element, or
    for each shape in it, at the ends of each, or at each of their points.
    The shapes take these over. */
type Often = "once" | "shape" | "end" | "point";
const OFTEN: readonly Often[] = ["once", "shape", "end", "point"];
const oftenOf = (property: string): Often => {
  if (/^marker-(start|end)/.test(property)) return "end";
  if (property.startsWith("marker")) return "point";
  return /^(-webkit-)?(mask|clip-path|filter|backdrop-filter|opacity|mix-blend-mode)/.test(
    property,
  )
    ? "once"
    : "shape";
};

/** What an element's own values ask for, or one block of a style. */
interface Asks extends Record<Often, number> {
  /** What of it an element takes where it stands in the file. */
  own: Record<Often, number>;
  /** The letters of a block. */
  letters: number;
  /** Parts (`#a`) and a style's own names (`--a`). */
  names: { name: string; often: Often }[];
}
const nothing = (): Asks => ({
  ...{ once: 0, shape: 0, end: 0, point: 0 },
  own: { once: 0, shape: 0, end: 0, point: 0 },
  letters: 0,
  names: [],
});

/** One element that is written. */
interface Part {
  local: string;
  parent: Part | null;
  inside: Part[];
  id: string;
  classes: string;
  href: string;
  asks: Asks;
  /** What it takes by itself, in plain shapes. */
  once: number;
  /** The points of its line, where markers go. */
  points: number;
}

/** What is drawn for an element or a name, with everything in it. */
interface Total {
  cost: number;
  shapes: number;
  /** Those of the shapes that stand in it in the file. */
  standing: number;
  points: number;
  /** The shapes and those of their markers, which may take a line's color. */
  painted: number;
  /** How many are inside one another. */
  deep: number;
}
const nothingYet = (): Total => ({
  cost: 0,
  shapes: 0,
  standing: 0,
  points: 0,
  painted: 0,
  deep: 0,
});

/** What an element's values cost each time, by themselves and by what they
    name. */
interface Costs extends Record<Often, number> {
  /** What is painted in the markers. */
  paintedAtEnd: number;
  paintedAtPoint: number;
  /** What of it an element takes where it stands in the file. */
  own: number;
  deep: number;
}
const COSTS = [...OFTEN, "paintedAtEnd", "paintedAtPoint", "own"] as const;

/** All blocks of the styles that ask something of the same elements. */
interface Rules {
  selectors: number;
  blocks: Asks[];
}

/** A part's name in an address. Browsers leave out these letters, and read
    `%41` as one. */
const nameIn = (address: string): string => {
  const name = address.replace(/[\t\n\r]/g, "").trim();
  return name.includes("%")
    ? unescaped(Buffer.from(name).toString("latin1")).toString()
    : name;
};

/** At least the points of a line: each takes a number, or closes it. */
function pointsIn(line: string): number {
  let points = 0;
  for (const _ of line.matchAll(/z|\d*\.?\d+(?:e[+-]?\d+)?/gi)) points += 1;
  return points;
}

/** What matters in a style that is ours already: strings and comments, which
    may hold any letter; addresses; the two functions that blur; a name of the
    style's own; `inherit`; and what holds it together. */
const MARKS =
  /"[^"]*"|'[^']*'|\/\*\*\/|url\((?:"([^"]*)"|'([^']*)'|([^"')]*))\)|(?:blur|drop-shadow)\(|--[\w\u0080-\uffff-]+|\binherit\b|[()[\]{};:]/gi;

class Drawn {
  #hasMarkers: boolean;
  #root: Part | null = null;
  /** By `#` and its name. */
  #parts = new Map<string, Part>();
  #rules = new Map<string, Rules>();
  #selectors = 0;
  #marks = 0;
  /** Whether a mask or the like may be taken over from around, as a color
      always is. */
  #inherits = false;
  /** What the elements take where they stand in the file. */
  #inFile = 0;

  constructor(hasMarkers: boolean) {
    this.#hasMarkers = hasMarkers;
  }

  open(
    local: string,
    given: SaxesAttributeNS[],
    written: string,
    parent: Part | null,
  ): Part {
    const plain = new Map<string, string>();
    let href = "";
    for (const { uri, local: name, value } of given) {
      if (uri === "") plain.set(name, value);
      // Browsers use the plain one when there are two.
      if (name === "href" && (uri === "" || (uri === XLINK && !href))) {
        href = nameIn(value);
      }
    }
    const part: Part = {
      local,
      parent,
      inside: [],
      id: plain.get("id") ?? "",
      classes: plain.get("class") ?? "",
      href,
      asks: nothing(),
      once:
        1 +
        written.length / LETTERS +
        (HEAVY.get(local) ?? (local.startsWith("fe") ? 10 : 0)),
      points: local === "line" ? 2 : 0,
    };
    // Some browsers find it by `#a`, some by `#%61`.
    if (/%[\da-f]{2}/i.test(part.id)) refuse("photo-unreadable");
    this.#root ??= part;
    parent?.inside.push(part);
    // Browsers use the first of a name.
    if (part.id && !this.#parts.has(`#${part.id}`)) {
      this.#parts.set(`#${part.id}`, part);
    }
    const isAnimation = ANIMATES.has(local);
    let { asks } = part;
    if (isAnimation && href) this.#rulesOf(href).blocks.push(asks);
    else if (isAnimation && parent) asks = parent.asks;
    const animated = plain.get("attributeName")?.trim() ?? "";
    for (const [name, value] of plain) {
      if (name === "style") this.#read(value, "", asks);
      else if (name === "d" || name === "points") {
        if (this.#hasMarkers) part.points = pointsIn(value);
      } else if (isAnimation && /^(d|points)$/.test(animated)) {
        // Another line, of its parent: its points are in it as well.
        if (this.#hasMarkers && href) refuse("photo-unreadable");
        if (this.#hasMarkers) part.points += pointsIn(value);
      } else if (ATTRIBUTES.has(name)) {
        this.#read(value, isAnimation ? animated : name, asks);
      }
    }
    return part;
  }

  sheet(css: string): void {
    this.#read(css, "", null);
  }

  #rulesOf(chosen: string): Rules {
    let rules = this.#rules.get(chosen);
    if (!rules) this.#rules.set(chosen, (rules = { selectors: 0, blocks: [] }));
    return rules;
  }

  /** Add to `asks` what a value or a style asks for. Without `asks` it is a
      whole sheet, where each block has its own. */
  #read(css: string, property: string, asks: Asks | null): void {
    let now = asks ?? nothing();
    const blocks = [now];
    /** The brackets that are open, and which block each is in. */
    const open: { closes: string; block: Asks }[] = [];
    // Written so that a browser may see other blocks than are seen here.
    let odd = false;
    let words = "";
    let from = 0;
    const say = (often: Often, cost: number, name = "", own = cost) => {
      const to = property.startsWith("--")
        ? (this.#rulesOf(property).blocks[0] ??= nothing())
        : now;
      to[often] = add(to[often], cost);
      to.own[often] = add(to.own[often], own);
      if (name) to.names.push({ name, often });
    };
    const start = (name: string, at: number) => {
      property = name.startsWith("--") ? name : name.toLowerCase();
      // A line in a style would have points that nobody counts.
      if (property === "d") refuse("photo-unreadable");
      const heavy = HEAVY_ALONE.get(property);
      if (!heavy) return;
      const value = /^\s*([\w.]+)\s*([;}!]|$)/.exec(css.slice(at, at + 99));
      if (value?.[1] !== heavy.idle) say(oftenOf(property), heavy.cost);
    };
    if (property) start(property, 0);
    for (const found of css.matchAll(MARKS)) {
      if (++this.#marks > MAX_MARKS) refuse("photo-too-large");
      const [mark, double, single, bare] = found;
      const top = open.at(-1);
      const inside = top !== undefined && top.closes !== "}";
      if (!inside) words += css.slice(from, found.index);
      if (words.length > MAX_SELECTOR_LETTERS) {
        words = "";
        odd = true;
      }
      const end = found.index + mark.length;
      if (now !== blocks[0]) now.letters += end - from;
      from = end;
      const often = oftenOf(property);
      const address = double ?? single ?? bare;
      if (address !== undefined) {
        const cost = HEAVY_NAMED.get(property.replace("-webkit-", "")) ?? 1;
        if (address.startsWith("#")) say(often, cost, nameIn(address));
      } else if (/^["'/]/.test(mark)) {
        // A string or a comment says nothing.
      } else if (/^(--|inherit)/i.test(mark)) {
        if (!inside) words += mark;
        if (mark.startsWith("--")) {
          if (property) say(often, 0, mark);
        } else if (often === "once" || property === "all") {
          this.#inherits = true;
        }
      } else if (/[([]$/.test(mark)) {
        // A block is for many elements, so none has it as its own.
        if (mark.length > 1) say(often, BLUR, "", asks ? BLUR : 0);
        if (!inside) words += "*"; // Chosen by something else as well.
        open.push({ closes: mark.endsWith("(") ? ")" : "]", block: now });
      } else if (mark === "{") {
        odd ||= inside;
        open.push({ closes: "}", block: now });
        if (!asks && !words.trim().startsWith("@")) {
          now = nothing();
          blocks.push(now);
          for (const chosen of this.#chosenBy(words)) {
            this.#rulesOf(chosen).blocks.push(now);
          }
        }
        property = words = "";
      } else if (/[)\]}]/.test(mark)) {
        if (top?.closes !== mark) {
          odd = true;
          continue;
        }
        open.pop();
        if (mark === "}") {
          now = top.block;
          property = words = "";
        }
      } else if (inside) {
        odd ||= mark === ";";
      } else if (mark === ";") {
        property = words = "";
      } else {
        if (!property) start(words.trim(), end);
        words += mark;
      }
    }
    if (asks) return;
    // What is in no block is of no element, if it is read as it is here.
    if (odd) this.#inherits = true;
    const anywhere = this.#rulesOf("*").blocks;
    for (const block of odd ? blocks : [blocks[0]!]) anywhere.push(block);
  }

  /** What the elements that `selectors` choose have in common: `.a`, `#a`,
      `path`, or `*` when it may be any. */
  #chosenBy(selectors: string): string[] {
    const each = selectors.split(",", MAX_SELECTORS + 1);
    this.#selectors += each.length;
    if (this.#selectors > MAX_SELECTORS) refuse("photo-too-large");
    return each.map((selector) => {
      const last = selector
        .replace(/:root\b/gi, "svg")
        .replace(/::?[\w-]+/g, "*")
        .trim()
        .split(/[\s>+~|]+/)
        .at(-1)!;
      const local = last.split("*", 1)[0]!;
      // `50%` and `from` are steps of an animation, of any element.
      const chosen = last.includes("%")
        ? "*"
        : (/[.#][\w\u0080-\uffff-]+/.exec(last)?.[0] ??
          (ELEMENTS.has(local) ? local : "*"));
      this.#rulesOf(chosen).selectors += 1;
      return chosen;
    });
  }

  /** Refuse the drawing when far more is drawn than it holds. */
  mustBeFew(): void {
    const { cost, deep } = this.#total(this.#root!);
    const isFew = cost < ENDLESS && cost - this.#inFile <= MAX_DRAWN_AGAIN;
    if (!isFew || deep > MAX_DEPTH) {
      refuse("photo-too-large");
    }
  }

  /** Add up once for all who ask, and keep it in `known`. What needs itself
      has no end, so it takes too many steps inward. */
  #once<Key, Sum>(known: Map<Key, Sum>, key: Key, addUp: () => Sum): Sum {
    const before = known.get(key);
    if (before) return before;
    // Of every four steps, one at least goes to a part in a part.
    if (this.#steps > 4 * MAX_DEPTH) refuse("photo-too-large");
    this.#steps += 1;
    const sum = addUp();
    this.#steps -= 1;
    known.set(key, sum);
    return sum;
  }
  #steps = 0;
  #totals = new Map<Part, Total>();
  #named = new Map<string, Total>();
  /** Of an element's values, and of a style's blocks: what is drawn once
      around it, and what the shapes in it take over. */
  #around = new Map<Part | Rules, Costs>();
  #taken = new Map<Part | Rules, Costs>();

  /** An element with all in it, as far as it does not take over from the
      elements around it. */
  #total(part: Part): Total {
    return this.#once(this.#totals, part, () => {
      const isShape = SHAPES.has(part.local) || this.#inherits;
      const all = nothingYet();
      all.cost = part.once;
      all.shapes = all.standing = all.painted = isShape ? 1 : 0;
      all.points = part.points;
      for (const each of part.inside) {
        const total = this.#total(each);
        include(all, total);
        all.standing += total.standing;
      }
      const target = this.#parts.get(part.href);
      if (target && part.local === "use") include(all, this.#total(target));
      if (target && FOLLOWS.has(part.local)) all.cost += target.once;
      if (target && BORROWS.has(part.local)) {
        const { cost, deep } = this.#byName(part.href);
        include(all, { ...nothingYet(), cost, deep });
      }
      const around = this.#costs(part, false);
      const taken = this.#costs(part, true);
      all.cost = add(all.cost, around.once);
      takeOver(all, taken);
      all.deep = Math.max(all.deep, around.deep) + 1;
      this.#inFile += part.once + around.own + all.standing * taken.own;
      return all;
    });
  }

  /** What a value draws that names a part or a style's own name. */
  #byName(name: string): Total {
    return this.#once(this.#named, name, () => {
      const all = nothingYet();
      const part = this.#parts.get(name);
      const own = name.startsWith("--") ? this.#rules.get(name) : undefined;
      if (part) {
        include(all, this.#total(part));
        // It takes over from where it stands, not from where it is shown.
        let { parent } = part;
        for (; parent && all.shapes + all.points > 0; { parent } = parent) {
          takeOver(all, this.#costs(parent, true));
        }
      } else if (own) {
        for (const isTaken of [false, true]) {
          const costs = this.#asked(own, isTaken);
          for (const often of OFTEN) all.cost = add(all.cost, costs[often]);
          all.painted += costs.paintedAtEnd + costs.paintedAtPoint;
          all.deep = Math.max(all.deep, costs.deep);
        }
      }
      all.deep += 1;
      return all;
    });
  }

  /** What an element's values cost, with those that styles may give it:
      what its shapes take over, or what is drawn around it. */
  #costs(part: Part, isTaken: boolean): Costs {
    return this.#once(isTaken ? this.#taken : this.#around, part, () => {
      const all = this.#sum([part.asks], isTaken);
      const giveBy = (chosen: string) => {
        const rules = this.#rules.get(chosen);
        if (!rules) return;
        const costs = this.#asked(rules, isTaken);
        for (const each of COSTS) all[each] = add(all[each], costs[each]);
        all.deep = Math.max(all.deep, costs.deep);
        if (!isTaken) all.once += rules.selectors / SELECTORS;
      };
      for (const each of ["*", part.local, `#${part.id}`]) giveBy(each);
      // Not `split`: an element may have millions, and none is kept.
      for (const [name] of part.classes.matchAll(/\S+/g)) {
        if (++this.#marks > MAX_MARKS) refuse("photo-too-large");
        giveBy(`.${name}`);
      }
      return all;
    });
  }

  #asked(rules: Rules, isTaken: boolean): Costs {
    return this.#once(isTaken ? this.#taken : this.#around, rules, () =>
      this.#sum(rules.blocks, isTaken),
    );
  }

  #sum(blocks: Asks[], isTaken: boolean): Costs {
    const all: Costs = {
      once: 0,
      shape: 0,
      end: 0,
      point: 0,
      paintedAtEnd: 0,
      paintedAtPoint: 0,
      own: 0,
      deep: 0,
    };
    const isAsked = (often: Often) =>
      isTaken === (often !== "once" || this.#inherits);
    for (const asks of blocks) {
      if (!isTaken) {
        const long = Math.max(0, asks.letters - SHORT_BLOCK) / LETTERS;
        all.once = add(all.once, long);
      }
      for (const often of OFTEN.filter(isAsked)) {
        all[often] = add(all[often], asks[often]);
        all.own += asks.own[often];
      }
      for (const { name, often } of asks.names) {
        if (!isAsked(often)) continue;
        const { cost, painted, deep } = this.#byName(name);
        all[often] = add(all[often], cost);
        if (often === "end") {
          all.paintedAtEnd = add(all.paintedAtEnd, painted);
        } else if (often === "point") {
          all.paintedAtPoint = add(all.paintedAtPoint, painted);
        }
        all.deep = Math.max(all.deep, deep);
      }
    }
    return all;
  }
}

/** Draw `more` in it as well. */
function include(all: Total, more: Total): void {
  for (const each of ["cost", "shapes", "points", "painted"] as const) {
    all[each] = add(all[each], more[each]);
  }
  all.deep = Math.max(all.deep, more.deep);
}

/** Give everything in it what `costs` says. */
function takeOver(all: Total, costs: Costs): void {
  const markers =
    all.shapes * costs.paintedAtEnd + all.points * costs.paintedAtPoint;
  all.painted = add(all.painted, markers);
  const drawn =
    all.shapes * (costs.once + costs.end) +
    all.points * costs.point +
    all.painted * costs.shape;
  all.cost = add(all.cost, drawn);
  all.deep = Math.max(all.deep, costs.deep);
}
