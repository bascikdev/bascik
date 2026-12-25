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
 * | More than a browser draws soon (MAX_DRAWN)       | refused            |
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
 * A blur, a filter or a very short dash that stands in the file counts the
 * same as one that is shown again, and one that moves may take far less.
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
 * How much one drawing may take to draw ("How much is drawn"). Measured in
 * Chromium with software drawing on a busy Mac, 24 December 2026, with 126
 * kinds of hostile drawings, each with as many parts as are still taken.
 * Shown 1,280 pixels wide at two pixels to one, every one was drawn within
 * 8.1 seconds, 98 of them within five, with at most 1.5 GB; at three pixels
 * to one the slowest took 19 seconds, and on a phone 390 wide 2.3. Of 957
 * drawings found on that Mac the most that one asks for is 1,180,000 and the
 * next 464,000. A map of 33,000 shapes and signs asks for 1,210,000, and a
 * board of 500 cards with shadows for 1,325,000.
 */
const MAX_DRAWN = 1_500_000;
/** The same for one that moves, which is drawn again for every step: the
    slowest such step took 1.3 seconds. The most that one of those 957 asks
    for is 2,027. */
const MAX_DRAWN_MOVING = 100_000;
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
      drawn.words(inside.part!, words);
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
  for (const picture of pictures) drawn.picture(picture);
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
 * there again. Each part is added up once and its sum kept, so the work grows
 * with the file and not with what it draws.
 *
 * The unit is one small shape, about 18 millionths of a second of a
 * processor. What an element takes has two halves: a fixed one, and one that
 * grows with the pixels it covers. A blur as large as the drawing takes as
 * long as 35,000 small shapes and one behind a card in a corner as long as
 * 200, so the second half is a price for the whole drawing, times the share
 * that is covered. The share is worked out from the file's own numbers:
 *
 * - A shape covers the box around its line. Letters, line widths and dashes
 *   take the largest letter, the widest line and the shortest dash found
 *   anywhere in the drawing, because a style can give them to any element.
 * - What makes a part larger (`transform`) makes its share larger. What makes
 *   it smaller is not believed.
 * - What cannot be known covers all: a size in per cent, a group, a size that
 *   a style or an animation changes, a view box inside the drawing.
 *
 * It is meant to be no less than what a browser draws, and may be more:
 * every value a style could give counts, also where another one wins, and a
 * selector is known by the last thing it asks for (`.b` of `g > .b:hover`).
 * Parts that lead back to themselves have no end, and are refused.
 *
 * Every price was measured in Chromium with software drawing, 1,280 pixels
 * wide at two pixels to one, 24 December 2026. Properties that were tried and
 * cost no more than a plain shape have no price: `outline`, `will-change`,
 * `isolation`, `perspective`, `text-emphasis`, `-webkit-text-stroke`,
 * `-webkit-box-reflect`, `backdrop-filter`.
 */

/** So many letters of a path or a value take as long as one small shape. */
const LETTERS = 40;
/** One letter that is drawn, and one as large as the drawing: a letter, or a
    colored picture among the letters. */
const LETTER = { plain: 0.25, wide: 220, colored: 50_000 };
const COLORED = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/gu;
/** So many selectors, tried on one element, take as long as one shape. */
const SELECTORS = 200;
/** A shape as large as the drawing. */
const PAINT = 55;
/** A line as long as the drawing is wide, where it is no plain box. One that
    goes to and fro in a shape is all looked at, for its fill and its stroke. */
const LINE = 8;
/** What one dash takes more when the line is as wide as the drawing. */
const WIDE_DASH = 8;
/** A blur, for the share it covers with all that it reaches around it. */
const BLUR = 35_000;
/** A picture, and one as large as the drawing, made smaller from a large
    photo: each new size is made one after another. */
const PICTURE = { plain: 1_000, wide: 4_000 };
/** Growing or thinning a shape looks at every pixel in reach, for every
    pixel: this at least, and so much more for a reach as wide as the
    drawing, up to the most that was measured. */
const MORPH = { least: 30_000, reach: 20_000_000, most: 1_200_000 };
/** For each number of its matrix. */
const CONVOLVE = 9_000;
/** What each step of a filter takes, for the share the filter covers. */
const STEPS = new Map([
  ["feFlood", 700],
  ["feOffset", 4_500],
  ["feColorMatrix", 5_500],
  ["feComponentTransfer", 5_500],
  ["feMerge", 5_500],
  ["feMergeNode", 2_500],
  ["feTile", 5_500],
  ["feBlend", 7_500],
  ["feComposite", 14_000],
  ["feImage", 14_000],
  ["feDisplacementMap", 17_000],
  ["feDiffuseLighting", 40_000],
  ["feSpecularLighting", 40_000],
  ["feTurbulence", 50_000],
  ["feGaussianBlur", BLUR],
  ["feDropShadow", BLUR + 25_000],
]);
/** What a property that names a part takes, beside the part itself. */
const NAMES = new Map([
  ["fill", { plain: 10, wide: 2_000 }],
  ["stroke", { plain: 10, wide: 2_000 }],
  ["mask", { plain: 30, wide: 0 }],
  ["filter", { plain: 200, wide: 0 }],
]);
/** Of a small blur, beside its size. */
const SMALL_BLUR = 600;
/** A mask, for the share it covers. */
const MASK = 2_200;
/** A pattern keeps a picture of one tile. One as large as the drawing takes
    20 MB, and 224 of them took 3.7 GB, so this keeps the memory small. */
const TILE = 60_000;
/** And a property by itself, unless its value does nothing. */
const ALONE = new Map([
  ["opacity", { plain: 10, wide: 400, idle: "1" }],
  ["mix-blend-mode", { plain: 10, wide: 1_900, idle: "normal" }],
  ["text-decoration", { plain: 5, wide: 400, idle: "none" }],
  ["text-decoration-line", { plain: 5, wide: 400, idle: "none" }],
]);
/** Each shadow in the list is a blur. */
const SHADOWS = words("text-shadow box-shadow");
/** A function that changes colors, over all that it is for. */
const TINT = 5_000;
/** A gradient written in a style is a picture of its own. As a mask, 300 of
    them took 4 GB. */
const GRADIENT = 100_000;
/** A clip that is one plain box, that is shapes, for each more of them, and
    that is anything else. */
const CLIP = { box: 30, shapes: 350, each: 35, other: 650 };
/** A blur looks at three deviations on each side; what is larger than the
    drawing is cut off, here at four times its size. */
const REACH = 6;
const LARGEST = 4;
/** Letters of one block of a style that count for nothing. A line of any
    length can be written in one, and is drawn for each element it is for. */
const SHORT_BLOCK = 1_000;
const SHAPES = words(
  "path rect circle ellipse line polyline polygon text tspan textPath",
);
const WORDS = words("text tspan textPath");
/** They draw with what their `href` names. A `use` stands for it. */
const BORROWS = words("linearGradient radialGradient pattern filter feImage");
/** They only follow the line of what it names. */
const FOLLOWS = words("textPath mpath");
/** What they say is said of another element. */
const ANIMATES = words("animate animateMotion animateTransform set");
/** What can be animated and makes nothing larger. */
const KEEPS_SIZE = words(`
  x y cx cy dx dy opacity fill fill-opacity stroke stroke-opacity stroke-width
  stroke-dasharray stroke-dashoffset stop-color stop-opacity offset color
  visibility display mask clip-path filter marker-start marker-mid marker-end
  flood-color flood-opacity seed azimuth elevation`);
/** What a style can make larger, with a value that is a length. */
const SIZES =
  /^(width|height|r|rx|ry|zoom|perspective|font-size-adjust|scale)$/;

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
  return /^(-webkit-)?(mask|clip-path|filter|backdrop-filter|opacity|mix-blend-mode|box-shadow|background)/.test(
    property,
  )
    ? "once"
    : "shape";
};

/** What is asked for, in units. */
interface Cost {
  /** Whatever the size. */
  plain: number;
  /** For the share that is covered, where it is known. */
  pixels: number;
  /** The same if all were covered: `pixels` never becomes more. */
  whole: number;
  /** For all of the drawing, times the share of whoever asks. */
  wide: number;
  /** How far it reaches around whoever asks, and how many times larger. */
  reach: number;
  times: number;
}
const free = (): Cost => ({
  plain: 0,
  pixels: 0,
  whole: 0,
  wide: 0,
  reach: 0,
  times: 1,
});
function addCost(all: Cost, more: Partial<Cost>): void {
  all.plain = add(all.plain, more.plain ?? 0);
  all.pixels = add(all.pixels, more.pixels ?? 0);
  all.whole = add(all.whole, more.whole ?? 0);
  all.wide = add(all.wide, more.wide ?? 0);
  all.reach = Math.max(all.reach, more.reach ?? 0);
  all.times = Math.max(all.times, more.times ?? 1);
}
/** It covers all, wherever it is asked for. */
const everywhere = (cost: number): Partial<Cost> => ({
  pixels: cost,
  whole: cost,
});

/** What an element's own values ask for, or one block of a style. */
interface Asks extends Record<Often, Cost> {
  /** The letters of a block. */
  letters: number;
  /** Parts (`#a`) and a style's own names (`--a`), and the property. */
  names: { name: string; often: Often; property: string }[];
}
const nothing = (): Asks => ({
  once: free(),
  shape: free(),
  end: free(),
  point: free(),
  letters: 0,
  names: [],
});

/** The box around a line, how long it is, and whether it is a plain box. */
interface Line {
  width: number;
  height: number;
  length: number;
  /** How many pieces it has; none when it is a known shape. */
  pieces: number;
  square: boolean;
}

/** One element that is written. */
interface Part {
  local: string;
  parent: Part | null;
  inside: Part[];
  id: string;
  classes: string;
  href: string;
  asks: Asks;
  /** What it takes by itself, whatever its size. */
  once: number;
  /** The points of its line, where markers go. */
  points: number;
  /** Null when it is no shape, or not known. */
  line: Line | null;
  /** The length its dashes are measured in, when it says one. */
  dashed: string;
  /** Letters that stand in it. */
  letters: number;
  /** Those of them that are pictures. */
  colored: number;
  /** How many times longer it makes what is in it. */
  grows: number;
  /** Its view box, and the size that is fitted into. */
  view: Size | null;
  size: Size;
  /** Of a filter, a mask and a pattern. */
  area: Area | null;
  /** In a clip, whose colors are never drawn. */
  isClip: boolean;
}

type Size = [width: number, height: number];

/** Where a filter, a mask or a tile is drawn, and what it takes. */
interface Area {
  /** The longer side, when it is a number of its own. */
  side: number;
  /** When not, so many times whoever asks for it. */
  times: number;
  /** How far it looks around that. */
  reach: number;
  /** What it takes for all of the drawing, and that at most, when a style or
      an animation makes its reach larger. */
  wide: number;
  most: number;
}

/** What is drawn for an element or a name, with everything in it. */
interface Total {
  plain: number;
  pixels: number;
  whole: number;
  shapes: number;
  /** The shares of the shapes together, and what they are at most. */
  shares: number;
  most: number;
  points: number;
  /** The shapes of their markers, which may take a line's color. */
  marked: number;
  /** How many are inside one another. */
  deep: number;
}
const nothingYet = (): Total => ({
  plain: 0,
  pixels: 0,
  whole: 0,
  shapes: 0,
  shares: 0,
  most: 0,
  points: 0,
  marked: 0,
  deep: 0,
});
const SUMS = [
  ...["plain", "pixels", "whole", "shapes"],
  ...["shares", "most", "points", "marked"],
] as (keyof Total)[];

/** What an element's values cost each time, by themselves and by what they
    name. */
interface Costs extends Record<Often, Cost> {
  /** What is painted in the markers. */
  markedAtEnd: number;
  markedAtPoint: number;
  deep: number;
}

/** All blocks of the styles that ask something of the same elements. */
interface Rules {
  selectors: number;
  blocks: Asks[];
}

/** What a value draws that names a part or a style's own name. */
interface Named {
  cost: Cost;
  /** Its shapes, which are painted when they are a marker's. */
  marked: number;
  deep: number;
}

/** A part's name in an address. Browsers leave out these letters, and read
    `%41` as one. */
const nameIn = (address: string): string => {
  const name = address.replace(/[\t\n\r]/g, "").trim();
  return name.includes("%")
    ? unescaped(Buffer.from(name).toString("latin1")).toString()
    : name;
};

const NUMBER = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?";
const PIXELS = new RegExp(`^\\s*(${NUMBER})(?:px)?\\s*$`, "i");
/** A length, without its sign; endless when it is not in plain numbers. */
const lengthOf = (value: string | undefined): number =>
  value === undefined
    ? 0
    : Math.abs(Number(PIXELS.exec(value)?.[1] ?? Infinity));
const IS_NUMBER = new RegExp(`^${NUMBER}$`, "i");
/** The numbers in a list. */
const numbersIn = (value: string): number[] =>
  Array.from(value.matchAll(new RegExp(NUMBER, "gi")), Number);
/** The largest of them, without its sign. */
const largestIn = (value: string): number =>
  numbersIn(value).reduce((most, each) => Math.max(most, Math.abs(each)), 0);

/** How many times longer a `transform` makes a line, or 1: what it makes
    smaller is not believed, because a shape may be cut off before. */
function growthOf(transform: string): number {
  let longer = 1;
  for (const [, name = "", inside = ""] of transform.matchAll(
    /([\w-]+)\(([^()]*)\)/g,
  )) {
    const does = name.toLowerCase();
    if (/^(translate(3d|[xyz])?|rotate(3d|[xyz])?)$/.test(does)) continue;
    const [a = NaN, b = 0, c = 0, d = 1] = numbersIn(inside);
    if (/[a-df-z%]/i.test(inside.replace(/deg/gi, ""))) return Infinity;
    if (/^scale[xy]?$/.test(does)) longer *= Math.max(Math.abs(a), Math.abs(b));
    else if (/^skew[xy]?$/.test(does)) {
      const lean = (turn: number) => Math.abs(Math.tan((turn * Math.PI) / 180));
      longer *= 1 + lean(a) + lean(b);
    } else if (does === "matrix") {
      const sum = a * a + b * b + c * c + d * d;
      const apart = sum * sum - 4 * (a * d - b * c) ** 2;
      longer *= Math.sqrt((sum + Math.sqrt(Math.max(0, apart))) / 2);
    } else return Infinity;
  }
  return longer >= 0 ? Math.max(1, longer) : Infinity;
}

/** The size of a view box, or null when there is none. One that a browser may
    read otherwise is as small as nothing, so all in it is endlessly large. */
function viewOf(box: string): Size | null {
  if (!box) return null;
  const each = box.trim().split(/[\s,]+/, 5);
  const isBox = each.length === 4 && each.every((one) => IS_NUMBER.test(one));
  return isBox ? [Number(each[2]), Number(each[3])] : [0, 0];
}
/** The size an element is given; endless when it is not in plain numbers. */
const sizeIn = (local: string, value: (name: string) => string): Size =>
  local === "marker"
    ? [
        lengthOf(value("markerWidth") || "3"),
        lengthOf(value("markerHeight") || "3"),
      ]
    : local === "pattern" && value("patternUnits") !== "userSpaceOnUse"
      ? [Infinity, Infinity]
      : [lengthOf(value("width") || "x"), lengthOf(value("height") || "x")];
/** How many times longer a view box makes what is in it, in this size. */
const fitted = (view: Size, size: Size): number => {
  const longer = Math.max(size[0] / view[0], size[1] / view[1]);
  return longer >= 0 ? Math.max(1, longer) : Infinity;
};

/** Where a filter, a mask or a tile is drawn, from its own numbers. */
function areaOf(local: string, value: (name: string) => string): Area | null {
  const cost = { filter: 0, mask: MASK, pattern: TILE }[local];
  if (cost === undefined) return null;
  const sides = [value("width"), value("height")];
  const longer = growthOf(value("patternTransform"));
  const isOwn = value(`${local}Units`) === "userSpaceOnUse";
  const longest = Math.max(...sides.map((side) => lengthOf(side || "x")));
  const times = Math.max(
    ...sides.map((side) =>
      side.trim().endsWith("%")
        ? lengthOf(side.replace("%", "")) / 100
        : lengthOf(side || "1.2"),
    ),
  );
  // A tile is kept whole, also where it is larger than what it fills.
  const larger = Math.min(LARGEST, Math.max(1, times * longer) ** 2);
  const all = isOwn || local !== "pattern" ? cost : cost * larger;
  return {
    side: isOwn ? Math.min(Number.MAX_VALUE, longest * longer) : Infinity,
    times,
    // Its lengths may be shares of whoever asks for it.
    reach: value("primitiveUnits") === "objectBoundingBox" ? Infinity : 0,
    wide: all,
    most: all,
  };
}

/** What a clip takes, for the share of what it clips. */
function clipOf({ inside }: Part, shapes: number): number {
  const isShapes = inside.every(
    ({ local, line }) => line !== null && local !== "image",
  );
  if (!isShapes) return CLIP.other + CLIP.each * shapes;
  return inside.length < 2 && (inside[0]?.line?.square ?? true)
    ? CLIP.box
    : CLIP.shapes + CLIP.each * shapes;
}

/** How far the blurs in a value reach, from its lengths. */
function reachOf(value: string): number {
  // A quoted name may hold a `;`, where the value seems to end.
  if (/["']/.test(value)) return Infinity;
  if (!/(blur|shadow)\(/i.test(value)) return 0;
  if (/\b(var|calc|min|max|clamp)\(/i.test(value)) return Infinity;
  let most = 0;
  for (const [, number, unit = ""] of value
    .replace(/#\w+/g, "")
    .matchAll(new RegExp(`(${NUMBER})([a-z%]*)`, "gi"))) {
    if (/^px$/i.test(unit)) most = Math.max(most, Math.abs(Number(number)));
    else if (!/^(%|deg)?$/i.test(unit)) return Infinity;
  }
  return REACH * most;
}

const ONE = new RegExp(`[\\s,]*(${NUMBER})`, "iy");
/** The two signs of an arc may stand without a space: `a9 9 0 019 9`. */
const SIGN = /[\s,]*([01])/y;
const TAKES: Record<string, number> = {
  ...{ h: 1, v: 1, m: 2, l: 2, t: 2, s: 4, q: 4, c: 6, a: 7 },
};

/** The line of a path (`d`), read as a browser does. The box holds every
    point that steers a curve, so it holds the curve, and the length is that
    of the way from one to the next, which is no shorter. */
function lineOf(path: string): Line {
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  let [x, y, startX, startY, steerX, steerY, length] = [0, 0, 0, 0, 0, 0, 0];
  let square = true;
  let pieces = 0;
  const reach = (toX: number, toY: number, around = 0) => {
    left = Math.min(left, toX - around);
    right = Math.max(right, toX + around);
    top = Math.min(top, toY - around);
    bottom = Math.max(bottom, toY + around);
  };
  const go = (toX: number, toY: number) => {
    reach(x, y);
    reach(toX, toY);
    if (toX !== x && toY !== y) square = false;
    length += Math.abs(toX - x) + Math.abs(toY - y);
    pieces += 1;
    [x, y] = [toX, toY];
  };
  let before = "";
  for (const [, command = "", rest = ""] of path.matchAll(
    /([a-df-z])([^a-df-z]*)/gi,
  )) {
    const does = command.toLowerCase();
    const isFrom = command === does;
    if (does === "z") {
      go(startX, startY);
      before = does;
      continue;
    }
    const takes = TAKES[does];
    if (!takes) break; // Browsers draw as far as they can read.
    let given: number[] = [];
    let isFirst = true;
    for (let at = 0; ;) {
      const isSign = does === "a" && (given.length === 3 || given.length === 4);
      const next = isSign ? SIGN : ONE;
      next.lastIndex = at;
      const found = next.exec(rest);
      if (!found) break;
      at = next.lastIndex;
      if (given.push(Number(found[1])) < takes) continue;
      const [fromX, fromY] = isFrom ? [x, y] : [0, 0];
      const point = (first: number): [number, number] => [
        given[first]! + fromX,
        given[first + 1]! + fromY,
      ];
      const end = does === "h" || does === "v" ? null : point(takes - 2);
      if (does === "h") go(given[0]! + fromX, y);
      else if (does === "v") go(x, given[0]! + fromY);
      else if (does === "m" && isFirst) {
        [x, y] = [startX, startY] = end!;
        reach(x, y);
      } else if (does === "a") {
        const [rx, ry] = [Math.abs(given[0]!), Math.abs(given[1]!)];
        // One that is too small for its ends is made to fit.
        const chord = Math.hypot(end![0] - x, end![1] - y);
        const fits = Math.max(1, chord / 2 / Math.min(rx, ry));
        const radius = rx && ry ? Math.max(rx, ry) * fits : 0;
        const around = given[3] ? 2 * radius : radius;
        reach(x, y, around);
        reach(...end!, around);
        length += 2 * Math.PI * radius;
        pieces += 4;
        go(...end!);
        square &&= radius === 0;
      } else {
        const isSmooth = does === "s" || does === "t";
        if (isSmooth) {
          // It goes on from the point that steered the one before.
          const goesOn = (does === "s" ? "cs" : "qt").includes(before || "-");
          const [aheadX, aheadY] = goesOn
            ? [2 * x - steerX, 2 * y - steerY]
            : [x, y];
          go(aheadX, aheadY);
          [steerX, steerY] = [aheadX, aheadY];
        }
        for (let first = 0; first < takes - 2; first += 2) {
          const [nextX, nextY] = point(first);
          go(nextX, nextY);
          [steerX, steerY] = [nextX, nextY];
        }
        go(...end!);
        if (does !== "l" && does !== "m") square = false;
      }
      before = does;
      isFirst = false;
      given = [];
    }
    before = does;
  }
  const isDrawn = left <= right;
  return {
    width: isDrawn ? right - left : 0,
    height: isDrawn ? bottom - top : 0,
    length,
    pieces,
    square,
  };
}

/** The line of a shape, from its own numbers. */
function shapeOf(local: string, value: (name: string) => string): Line | null {
  const box = (width: number, height: number, square = false): Line => ({
    width,
    height,
    length: 2 * (width + height),
    pieces: 0,
    square,
  });
  const size = (name: string) => lengthOf(value(name) || "0");
  switch (local) {
    case "path":
      return lineOf(value("d"));
    case "polygon":
    case "polyline":
      return lineOf(`M${value("points")}z`);
    case "line": {
      const [x, y] = [size("x1") + size("x2"), size("y1") + size("y2")];
      const isNear = (a: string, b: string) => value(a) === value(b);
      // Two ends on one side are nearer than that.
      return box(isNear("x1", "x2") ? 0 : x, isNear("y1", "y2") ? 0 : y);
    }
    case "rect":
      return box(size("width"), size("height"), !value("rx") && !value("ry"));
    case "circle":
      return box(2 * size("r"), 2 * size("r"));
    case "ellipse":
      // One that is not given is as long as the other.
      return box(
        2 * (size("rx") || size("ry")),
        2 * (size("ry") || size("rx")),
      );
    case "image":
      return value("width") && value("height")
        ? box(size("width"), size("height"))
        : box(Infinity, Infinity);
    default:
      return null;
  }
}

/** At least the points of a line: each takes a number, or closes it. */
function pointsIn(line: string): number {
  let points = 0;
  for (const _ of line.matchAll(/z|\d*\.?\d+(?:e[+-]?\d+)?/gi)) points += 1;
  return points;
}

/** What matters in a style that is ours already: strings and comments, which
    may hold any letter; addresses; the functions that take long; a name of
    the style's own; `inherit`; and what holds it together. */
const MARKS =
  /"[^"]*"|'[^']*'|\/\*\*\/|url\((?:"([^"]*)"|'([^']*)'|([^"')]*))\)|(?:blur|drop-shadow|brightness|contrast|grayscale|hue-rotate|invert|opacity|saturate|sepia|gradient)\(|--[\w\u0080-\uffff-]+|\binherit\b|[()[\]{};:]/gi;

class Drawn {
  #hasMarkers: boolean;
  #root: Part | null = null;
  /** The size of the drawing in its own units; 0 when it is not known. */
  #width = 0;
  #height = 0;
  /** By `#` and its name. */
  #parts = new Map<string, Part>();
  #rules = new Map<string, Rules>();
  #selectors = 0;
  #marks = 0;
  /** Whether a mask or the like may be taken over from around, as a color
      always is. */
  #inherits = false;
  /** Whether it is drawn again and again. */
  #moves = false;
  /** Whether a style or an animation makes something larger. */
  #grows = false;
  /** The widest line and the largest letter anywhere. */
  #stroke = 1;
  #letter = 16;
  /** How many times larger letters may become, one in another. */
  #letterGrows = 1;
  /** The most dashes and gaps in one unit of a line. */
  #dashes = 0;
  /** Whether lines are as wide as on the screen, whatever the size. */
  #onScreen = false;

  constructor(hasMarkers: boolean) {
    this.#hasMarkers = hasMarkers;
  }

  /** A picture in it that may move is drawn again and again as well. */
  picture(bytes: Buffer): void {
    const type = pictureType(bytes);
    this.#moves ||=
      type === "gif" ||
      type === "webp" ||
      (type === "png" && bytes.includes("acTL"));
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
    const value = (name: string) => plain.get(name) ?? "";
    const part: Part = {
      local,
      parent,
      inside: [],
      id: value("id"),
      classes: value("class"),
      href,
      asks: nothing(),
      once:
        1 +
        written.length / LETTERS +
        (STEPS.get(local) === BLUR ? SMALL_BLUR : 0) +
        (local === "image" ? PICTURE.plain : local.startsWith("fe") ? 50 : 0),
      points: local === "line" ? 2 : 0,
      line: shapeOf(local, value),
      dashed: value("pathLength"),
      letters: 0,
      colored: 0,
      grows: this.#growsIn(value),
      view: parent && viewOf(value("viewBox")),
      size: sizeIn(local, value),
      // The steps of a filter count for the filter.
      area: local.startsWith("fe")
        ? (parent?.area ?? null)
        : areaOf(local, value),
      isClip: local === "clipPath" || (parent?.isClip ?? false),
    };
    if (!parent) this.#sizeOf(value);
    // Some browsers find it by `#a`, some by `#%61`.
    if (/%[\da-f]{2}/i.test(part.id)) refuse("photo-unreadable");
    this.#root ??= part;
    parent?.inside.push(part);
    // Browsers use the first of a name.
    if (part.id && !this.#parts.has(`#${part.id}`)) {
      this.#parts.set(`#${part.id}`, part);
    }
    if (part.area && local.startsWith("fe")) {
      this.#step(part.area, local, value);
    }
    const isAnimation = ANIMATES.has(local);
    let { asks } = part;
    if (isAnimation && href) this.#rulesOf(href).blocks.push(asks);
    else if (isAnimation && parent) asks = parent.asks;
    const animated = value("attributeName").trim();
    if (isAnimation) {
      this.#moves = true;
      this.#grows ||= local !== "animateMotion" && !KEEPS_SIZE.has(animated);
      // Added to what is there, a line can become as wide as any, and a dash
      // as short as nothing.
      const adds = plain.has("by") || value("additive") === "sum";
      if (/^stroke-(width|dasharray)$/.test(animated) && adds) {
        this.#stroke = this.#dashes = Infinity;
      }
    }
    for (const [name, value] of plain) {
      if (name === "style") this.#read(value, "", asks, part);
      else if (name === "d" || name === "points") {
        if (this.#hasMarkers) part.points = pointsIn(value);
      } else if (isAnimation && /^(d|points)$/.test(animated)) {
        // Another line, of its parent: its points are in it as well.
        if (this.#hasMarkers && href) refuse("photo-unreadable");
        if (this.#hasMarkers) part.points += pointsIn(value);
      } else if (isAnimation && !/^(values|from|to|by)$/.test(name)) {
        // When and how, not what.
      } else if (ATTRIBUTES.has(name)) {
        this.#read(value, isAnimation ? animated : name, asks, part);
      }
    }
    return part;
  }

  /** Words that stand in an element. */
  words(part: Part, words: string): void {
    part.letters += words.length;
    for (const _ of words.matchAll(COLORED)) part.colored += 1;
  }

  sheet(css: string): void {
    this.#read(css, "", null, null);
  }

  /** The numbers of the drawing's own view box, or its size. */
  #sizeOf(value: (name: string) => string): void {
    // `slice` shows a part of it, larger.
    if (/slice/i.test(value("preserveAspectRatio"))) return;
    const [width, height] = viewOf(value("viewBox")) ?? [
      lengthOf(value("width")),
      lengthOf(value("height")),
    ];
    if (width > 0 && height > 0 && width * height < Infinity) {
      [this.#width, this.#height] = [width, height];
    }
  }

  /** How many times longer an element makes what is in it, beside its
      `transform`. */
  #growsIn(value: (name: string) => string): number {
    const isShare = ["patternContentUnits", "maskContentUnits"].some(
      (name) => value(name) === "objectBoundingBox",
    );
    const isStretched = value("lengthAdjust") === "spacingAndGlyphs";
    if (isShare || isStretched) return Infinity;
    return growthOf(value("patternTransform"));
  }

  /** Add one step to what a filter takes. */
  #step(area: Area, local: string, value: (name: string) => string): void {
    let cost = STEPS.get(local) ?? 0;
    let most = cost;
    if (local === "feGaussianBlur" || local === "feDropShadow") {
      area.reach += REACH * largestIn(value("stdDeviation") || "2");
    } else if (local === "feConvolveMatrix") {
      cost = most = CONVOLVE * pointsIn(value("kernelMatrix"));
    } else if (local === "feMorphology") {
      const radius = largestIn(value("radius"));
      const share = radius / Math.min(area.side, this.#side());
      area.reach += 2 * radius;
      most = MORPH.most;
      cost =
        area.reach < Infinity && share < Infinity
          ? Math.min(most, MORPH.least + share * MORPH.reach)
          : most;
    }
    area.wide += cost;
    area.most += most;
  }

  /** The side of a square as large as the drawing, or as much of it as is
      seen at one time: a long one is shown in pieces about as high as wide,
      and a wide one may be cut to fit. */
  #side(): number {
    const [width, height] = [this.#width, this.#height];
    return Math.sqrt(Math.min(width, 2 * height) * Math.min(height, width));
  }

  /** How many times as long as that side; endless when it is not known. */
  #sides(length: number): number {
    return this.#grows || !(this.#side() > 0)
      ? Infinity
      : length / this.#side();
  }

  /** The share of the drawing that a box covers, at most `most`. */
  #share(width: number, height: number, most = 1): number {
    const all = this.#side() ** 2;
    if (width === 0 || height === 0) return 0;
    const share = (width * height) / all;
    return this.#grows || !(share < most) ? most : share;
  }

  #rulesOf(chosen: string): Rules {
    let rules = this.#rules.get(chosen);
    if (!rules) this.#rules.set(chosen, (rules = { selectors: 0, blocks: [] }));
    return rules;
  }

  /** What a value says of sizes: they count for all of the drawing. */
  #size(property: string, value: string, part: Part | null): void {
    // It adds no size of its own.
    if (/^\s*(none|inherit|initial|unset|revert|auto|normal)?\s*$/i.test(value))
      return;
    const each = value.split(";"); // Of an animation.
    if (property === "vector-effect") this.#onScreen = true;
    else if (property === "stroke-width") {
      for (const width of each) {
        this.#stroke = Math.max(this.#stroke, lengthOf(width));
      }
    } else if (property === "stroke-dasharray") {
      for (const dashes of each) {
        const list = dashes
          .trim()
          .split(/[\s,]+/)
          .map(lengthOf);
        const sum = list.reduce((a, b) => a + b, 0);
        // A list of nothing is a whole line.
        if (sum === 0) continue;
        const many = sum === Infinity ? Infinity : list.length / sum;
        this.#dashes = Math.max(this.#dashes, many);
      }
    } else if (property === "font-size" || property === "font") {
      this.#lettersIn(value, property === "font");
    } else if (/^(-webkit-)?transform$/.test(property)) {
      if (part) part.grows *= growthOf(value);
      else this.#grows ||= growthOf(value) > 1;
    }
  }

  /** How large letters may be. A size in em grows from the one around it. */
  #lettersIn(value: string, isFont: boolean): void {
    for (const [, number, unit = ""] of value.matchAll(
      new RegExp(`(${NUMBER})([a-z%]*)`, "gi"),
    )) {
      const size = Math.abs(Number(number));
      const counted = unit.toLowerCase();
      if (counted === "em" || counted === "%") {
        const times = counted === "%" ? size / 100 : size;
        this.#letterGrows *= Math.max(1, times);
      } else if (counted === "px" || counted === "pt" || counted === "") {
        // In `700 12px/1.2` two of them are no sizes.
        if (isFont && counted === "") continue;
        const pixels = counted === "pt" ? (size * 4) / 3 : size;
        this.#letter = Math.max(this.#letter, pixels);
      } else this.#letterGrows = Infinity;
    }
    if (/\blarge\b/i.test(value)) this.#letter = Math.max(this.#letter, 48);
    if (/\b(larger|calc|var|clamp|max|min)\b/i.test(value)) {
      this.#letterGrows = Infinity;
    }
  }

  /** Add to `asks` what a value or a style asks for. Without `asks` it is a
      whole sheet, where each block has its own. */
  #read(
    css: string,
    property: string,
    asks: Asks | null,
    part: Part | null,
  ): void {
    let now = asks ?? nothing();
    const blocks = [now];
    /** The brackets that are open, and which block each is in. */
    const open: { closes: string; block: Asks }[] = [];
    // Written so that a browser may see other blocks than are seen here.
    let odd = false;
    let words = "";
    let from = 0;
    /** How far the blurs in the value of now reach. */
    let reach = 0;
    const say = (often: Often, cost: Partial<Cost>, name = "") => {
      const to = property.startsWith("--")
        ? (this.#rulesOf(property).blocks[0] ??= nothing())
        : now;
      addCost(to[often], cost);
      if (name) to.names.push({ name, often, property });
    };
    const start = (name: string, at: number, isAlone = false) => {
      property = name.startsWith("--") ? name : name.toLowerCase();
      // A line in a style would have points that nobody counts.
      if (property === "d") refuse("photo-unreadable");
      const length = isAlone ? -1 : css.slice(at).search(/[;}]/);
      const value = css
        .slice(at, length < 0 ? css.length : at + length)
        .replace(/!\s*important\s*$/i, "");
      this.#size(property, value, part);
      reach = reachOf(value);
      // As attributes, the shape's own line and `transform` have them.
      if (!isAlone && SIZES.test(property)) {
        if (part) part.grows = Infinity;
        else this.#grows = true;
      }
      if (/^(-webkit-)?animation/.test(property)) this.#moves = true;
      // A clip that is drawn in the style itself.
      if (/\b(polygon|path|circle|ellipse|inset|rect)\(/i.test(value)) {
        const wide = CLIP.shapes + LINE * pointsIn(value);
        say(oftenOf(property), { plain: value.length / LETTERS, wide });
      }
      const heavy = ALONE.get(property);
      if (heavy && value.trim() !== heavy.idle) {
        say(oftenOf(property), heavy);
      }
      if (SHADOWS.has(property) && value.trim() !== "none") {
        // How many a name of the style's own holds is not known here.
        const many = /var\(/i.test(value) ? Infinity : value.split(",").length;
        say(oftenOf(property), everywhere(many * BLUR));
      }
    };
    if (property) start(property, 0, true);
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
        if (address.startsWith("#")) say(often, {}, nameIn(address));
      } else if (/^["'/]/.test(mark)) {
        // A string or a comment says nothing.
      } else if (/^(--|inherit)/i.test(mark)) {
        if (!inside) words += mark;
        if (mark.startsWith("--")) {
          if (property) say(often, {}, mark);
        } else if (often === "once" || property === "all") {
          this.#inherits = true;
        }
      } else if (/[([]$/.test(mark)) {
        if (mark.length > 1) say(often, this.#costOf(mark, reach));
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

  /** What a function in a style takes. */
  #costOf(mark: string, reach: number): Partial<Cost> {
    if (/^gradient/i.test(mark)) return everywhere(GRADIENT);
    if (/^(blur|drop)/i.test(mark))
      return { plain: SMALL_BLUR, wide: BLUR, reach };
    return { plain: 200, wide: TINT };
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

  /** Refuse the drawing when it takes too long to draw. */
  mustBeFew(): void {
    if (this.#onScreen) {
      // The drawing may be shown from 320 to 4,000 pixels wide.
      this.#stroke *= Math.max(1, this.#width / 320 || Infinity);
      this.#dashes *= Math.max(1, 4_000 / this.#width);
    }
    const { plain, pixels, deep } = this.#total(this.#root!);
    const most = this.#moves ? MAX_DRAWN_MOVING : MAX_DRAWN;
    if (!(plain + pixels <= most) || deep > MAX_DEPTH) {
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
  #named = new Map<string, Named>();
  /** Of an element's values, and of a style's blocks: what is drawn once
      around it, and what the shapes in it take over. */
  #around = new Map<Part | Rules, Costs>();
  #taken = new Map<Part | Rules, Costs>();

  /** An element with all in it, as far as it does not take over from the
      elements around it. */
  #total(part: Part): Total {
    return this.#once(this.#totals, part, () => {
      const all = this.#alone(part);
      for (const each of part.inside) include(all, this.#total(each));
      const target = this.#parts.get(part.href);
      if (target && part.local === "use") {
        const shown = { ...this.#total(target) };
        // It gives a symbol its size.
        if (target.view) grow(shown, fitted(target.view, part.size));
        include(all, shown);
      }
      if (target && FOLLOWS.has(part.local)) all.plain += target.once;
      if (target && BORROWS.has(part.local)) {
        const { cost, deep } = this.#byName(part.href);
        const { plain, pixels, whole } = cost;
        include(all, { ...nothingYet(), plain, pixels, whole, deep });
      }
      const around = this.#costs(part, false);
      const { once } = around;
      const { width, height } = part.line ?? { width: Infinity, height: 0 };
      // What is around a group covers all, for its shapes may be anywhere.
      const most = once.reach > 0 ? LARGEST : 1;
      const side =
        (Math.max(width, height) + this.#stroke) * once.times + once.reach;
      const share = this.#share(side, side, most);
      all.plain = add(all.plain, once.plain);
      all.pixels = add(all.pixels, once.pixels + once.wide * share);
      all.whole = add(all.whole, once.whole + once.wide * most);
      takeOver(all, this.#costs(part, true));
      // A marker is drawn as many times larger as the line is wide.
      grow(all, part.grows * (part.local === "marker" ? this.#stroke : 1));
      // A symbol has no size but the one that a `use` gives it.
      if (part.view && part.local !== "symbol") {
        grow(all, fitted(part.view, part.size));
      }
      all.deep = Math.max(all.deep, around.deep) + 1;
      return all;
    });
  }

  /** What an element takes by itself. */
  #alone(part: Part): Total {
    const all = nothingYet();
    const isWords = WORDS.has(part.local);
    const isShape = SHAPES.has(part.local);
    all.shapes = isShape || this.#inherits ? 1 : 0;
    all.points = part.points;
    if (isWords && part.letters > 0) {
      const size = this.#letter * this.#letterGrows + this.#stroke;
      all.most = part.letters;
      // Some letters are twice as wide as they are high.
      all.shares = part.letters * this.#share(2 * size, size);
    } else if (part.line) {
      const { width, height } = part.line;
      all.most = 1;
      all.shares = this.#share(width + this.#stroke, height + this.#stroke);
    } else if (this.#inherits) all.shares = all.most = 1;
    const isPicture = part.local === "image";
    const { letters, colored } = part;
    const price = part.isClip
      ? 0
      : isPicture
        ? PICTURE.wide
        : isWords && letters > 0
          ? LETTER.wide + (LETTER.colored * colored) / letters
          : PAINT;
    all.pixels = all.shares * price;
    all.whole = all.most * price;
    if (isPicture && !this.#inherits) all.shares = all.most = 0;
    if (part.line && part.line.pieces > 0 && !part.line.square) {
      const { length, pieces } = part.line;
      // No piece that is seen is longer than two sides.
      const most = 2 * LINE * pieces;
      all.pixels += Math.min(most, this.#sides(length) * LINE);
      all.whole += most;
    }
    // Around a letter it is about ten times its height.
    const own = isWords
      ? part.letters * 10 * this.#letter * this.#letterGrows
      : isShape
        ? (part.line?.length ?? 0)
        : 0;
    const length = part.dashed && own ? lengthOf(part.dashed) : own;
    const dashes = this.#dashes && length ? length * this.#dashes : 0;
    if (dashes > 0) {
      const wide = Math.min(1, this.#sides(this.#stroke));
      all.pixels = add(all.pixels, dashes * WIDE_DASH * wide);
      all.whole = add(all.whole, dashes * WIDE_DASH);
    }
    all.plain = add(part.once, part.letters * LETTER.plain + dashes);
    return all;
  }

  /** What a value draws that names a part or a style's own name. */
  #byName(name: string): Named {
    return this.#once(this.#named, name, () => {
      const cost = free();
      let [marked, deep] = [0, 0];
      const part = this.#parts.get(name);
      const own = name.startsWith("--") ? this.#rules.get(name) : undefined;
      if (part) {
        const all = nothingYet();
        include(all, this.#total(part));
        // It takes over from where it stands, not from where it is shown.
        let { parent } = part;
        for (; parent && all.shapes + all.points > 0; { parent } = parent) {
          takeOver(all, this.#costs(parent, true));
        }
        ({ deep } = all);
        marked = all.shapes + all.marked;
        const { plain, pixels, whole } = all;
        addCost(cost, { plain, pixels, whole });
        if (part.local === "clipPath")
          addCost(cost, { wide: clipOf(part, all.shapes) });
        addCost(cost, this.#ofArea(part));
      } else if (own) {
        for (const isTaken of [false, true]) {
          const costs = this.#asked(own, isTaken);
          for (const often of OFTEN) addCost(cost, costs[often]);
          marked += costs.markedAtEnd + costs.markedAtPoint;
          deep = Math.max(deep, costs.deep);
        }
      }
      return { cost, marked, deep: deep + 1 };
    });
  }

  /** What a filter, a mask or a tile takes for the area it is kept to. */
  #ofArea({ area }: Part): Partial<Cost> {
    if (!area) return {};
    const { side, times, reach } = area;
    const wide = this.#grows ? area.most : area.wide;
    if (side === Infinity) return { wide, times, reach };
    const all = side + reach;
    const most = reach > 0 ? LARGEST : 1;
    return {
      pixels: wide * this.#share(all, all, most),
      whole: area.most * most,
    };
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
        for (const often of OFTEN) addCost(all[often], costs[often]);
        all.markedAtEnd = add(all.markedAtEnd, costs.markedAtEnd);
        all.markedAtPoint = add(all.markedAtPoint, costs.markedAtPoint);
        all.deep = Math.max(all.deep, costs.deep);
        if (!isTaken) all.once.plain += rules.selectors / SELECTORS;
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
      once: free(),
      shape: free(),
      end: free(),
      point: free(),
      markedAtEnd: 0,
      markedAtPoint: 0,
      deep: 0,
    };
    const isAsked = (often: Often) =>
      isTaken === (often !== "once" || this.#inherits);
    for (const asks of blocks) {
      if (!isTaken) {
        const plain = Math.max(0, asks.letters - SHORT_BLOCK) / LETTERS;
        addCost(all.once, { plain });
      }
      for (const often of OFTEN.filter(isAsked)) {
        addCost(all[often], asks[often]);
      }
      for (const { name, often, property } of asks.names) {
        if (!isAsked(often)) continue;
        const { cost, marked, deep } = this.#byName(name);
        addCost(all[often], cost);
        addCost(all[often], NAMES.get(property.replace("-webkit-", "")) ?? {});
        if (often === "end") all.markedAtEnd = add(all.markedAtEnd, marked);
        else if (often === "point") {
          all.markedAtPoint = add(all.markedAtPoint, marked);
        }
        all.deep = Math.max(all.deep, deep);
      }
    }
    return all;
  }
}

/** Draw `more` in it as well. */
function include(all: Total, more: Total): void {
  for (const each of SUMS) all[each] = add(all[each], more[each]);
  all.deep = Math.max(all.deep, more.deep);
}

/** Draw all of it so many times longer. */
function grow(all: Total, longer: number): void {
  if (longer <= 1) return;
  const larger = (part: number, most: number, by: number) =>
    part === 0 ? 0 : Math.min(most, part * by);
  // The third power: the reach of a filter grows with it as well.
  all.pixels = larger(all.pixels, all.whole, longer ** 3);
  all.shares = larger(all.shares, all.most, longer ** 2);
}

/** Give everything in it what `costs` says. */
function takeOver(all: Total, costs: Costs): void {
  all.marked = add(
    all.marked,
    all.shapes * costs.markedAtEnd + all.points * costs.markedAtPoint,
  );
  /** So many times, for these shares and these shapes at most. */
  const draw = (cost: Cost, times: number, shares: number, most: number) => {
    all.plain = add(all.plain, times * cost.plain);
    all.pixels = add(all.pixels, times * cost.pixels + shares * cost.wide);
    all.whole = add(all.whole, times * cost.whole + most * cost.wide);
  };
  const { shapes, points, marked } = all;
  const painted = shapes + marked;
  draw(costs.shape, painted, all.shares + marked, all.most + marked);
  draw(costs.end, shapes, shapes, shapes);
  draw(costs.point, points, points, points);
  // Taken over from around, where nobody knows the size.
  const large = shapes * LARGEST;
  draw(costs.once, shapes, large, large);
  all.deep = Math.max(all.deep, costs.deep);
}
