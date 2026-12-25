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
 * | More than the limits below                       | refused            |
 *
 * What would change the picture is refused, never left out, so a person
 * does not lose a part without knowing. One thing can still differ: a style
 * that chooses elements by their neighbors (`:nth-child(2)`, `a + b`) or by
 * an attribute that is not listed sees fewer of them.
 *
 * A few lines can stand for millions of elements: a part can be shown in many
 * places (`use`, a pattern, a mask), and such parts can hold one another. So
 * the elements are counted as if every repeat were written out, one time for
 * each time the file names a part, and there is one limit. How long a browser
 * takes to draw them is not judged. A file made to be slow can be slow on the
 * page of the person who added it, who sees it and takes it out.
 *
 * This file runs by itself, with nothing but Node and `saxes`, because a
 * second program carries the same bytes. The work grows with the size of the
 * file and not faster.
 */
import { SaxesParser, type SaxesAttributeNS } from "saxes";

/* ---- How much one drawing may ask ---- */

/** The most the Studio takes of any photo. What is written keeps to it too:
    it can be larger than what was read. */
const MAX_BYTES = 50_000_000;
/** That stand in the file. A detailed map has tens of thousands. */
const MAX_ELEMENTS = 200_000;
/** With every repeat written out: a map of 60,000 shapes, each in a color of
    seven elements, stays under it. */
const MAX_WRITTEN_OUT = 500_000;
/** Of the whole drawing. */
const MAX_ATTRIBUTES = 1_000_000;
/** The XML reader in browsers stops at 256, and each level is work for every
    prefix in it. The same with every repeat written out. */
const MAX_DEPTH = 200;
/** Each is opened and saved again by the caller, one after another. */
const MAX_PICTURES = 100;
/** Strings, comments, functions and addresses in all styles together. */
const MAX_STYLE_PARTS = 2_000_000;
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
    what SVG once had or never got (Inkscape still writes some). Safari still
    draws `tref` and `altGlyph`, so those two are not here. */
const NOT_DRAWN = words(`
  title desc metadata view cursor color-profile
  flowRoot flowRegion flowRegionExclude flowPara flowSpan flowDiv
  flowLine solidColor solidcolor hatch hatchpath mesh meshgradient meshrow
  meshpatch animateColor`);

const PROGRAMS = words("script handler listener");

/** Letters drawn in the file, or another name for a font. Safari uses both. */
const FONTS = words("font font-face");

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
  // One after another, so only one is open at a time.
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
  part: Part;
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
  /** What is written, the drawing itself first. */
  const parts: Part[] = [];
  const named = new Map<string, Part>();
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
    const part: Part = { holds: [], names: [] };
    let written = "";
    if (uri !== SVG) {
      leftOut = true; // A drawing program's notes to itself.
    } else {
      if (PROGRAMS.has(local)) refuse("drawing-has-program");
      if (FONTS.has(local)) refuse("drawing-has-font");
      if (NOT_DRAWN.has(local) || isForOneProgram(given)) leftOut = true;
      else if (local === "foreignObject") {
        refuse("drawing-loads-from-elsewhere");
      } else if (!ELEMENTS.has(local)) refuse("photo-unreadable");
      written = writeAttributes(local, given, pictures, room, part.names);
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
      part,
    });
    if (leftOut) return;
    parts.push(part);
    parent?.part.holds.push(part);
    // Browsers use the first of a name.
    const id = tag.attributes.id?.value;
    if (id && !named.has(`#${id}`)) named.set(`#${id}`, part);
    out.push(`<${local}${parent ? "" : ` xmlns="${SVG}"`}${written}`, ">");
  });
  const onWords = (words: string) => {
    hear?.(words);
    const inside = open.at(-1);
    if (!inside || inside.leftOut) return;
    if (inside.css !== null) inside.css += words;
    else if (inside.text) out.push(escape(words, room));
  };
  parser.on("text", onWords);
  parser.on("cdata", onWords);
  parser.on("closetag", ({ local }) => {
    const { leftOut, css, part } = open.pop()!;
    if (leftOut) return;
    if (css)
      out.push(escape(writeStyle(css, pictures, room, part.names), room));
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
  mustBeFew(parts, named);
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
    stopped where the room ends. */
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
  names: string[],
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
      written += attribute(
        local,
        writeStyle(value, pictures, room, names),
        room,
      );
    }
  }
  if (!href) return written;
  if (REPEATS.has(element)) names.push(nameIn(href));
  return written + attribute("href", href, room);
}

/** An animation can put in an address or a program later. */
function checkAnimated(value: string): void {
  const name = value.trim();
  if (/^on/i.test(name)) refuse("drawing-has-program");
  if (/href$/i.test(name)) refuse("drawing-loads-from-elsewhere");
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

/** A whole style: a `style` element's, or an attribute's value. `names` is
    given the parts of the drawing that it names. */
function writeStyle(
  css: string,
  pictures: Buffer[],
  room: Room,
  names: string[],
): string {
  // Most attributes are a number, a word or a color.
  if (!/[("'\\@]|\/\*/.test(css)) return css;
  if (css.includes("\\")) refuse("photo-unreadable");
  let written = "";
  let from = 0;
  let inFontFace = false;
  // Not `replace`, which finds every part before it hands over the first: a
  // million comments that never end would each be looked for to the end.
  for (const found of css.matchAll(CSS)) {
    if (--room.styleParts < 0) refuse("photo-too-large");
    const between = css.slice(from, found.index);
    if (between.includes("}")) inFontFace = false;
    if (/^@font-face$/i.test(found[0])) inFontFace = true;
    written += between + writePart(found, pictures, names, inFontFace);
    from = found.index + found[0].length;
  }
  return written + css.slice(from);
}

function writePart(
  [part, double, single, bare]: RegExpExecArray,
  pictures: Buffer[],
  names: string[],
  inFontFace: boolean,
): string {
  const inside = double ?? single ?? bare;
  if (inside !== undefined) {
    const address = inside.trim();
    if (/^data:/i.test(address)) {
      // Whatever it is called. Nothing here can write a font out again.
      if (inFontFace) refuse("drawing-has-font");
      return `url(${writePicture(address, pictures)})`;
    }
    if (address && !address.startsWith("#")) {
      refuse("drawing-loads-from-elsewhere");
    }
    names.push(nameIn(address));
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

/* ---- How many elements it stands for ---- */

/** One element that is written. */
interface Part {
  /** The elements in it. */
  holds: Part[];
  /** The parts it names (`#a`): by its `href` when it is one of REPEATS, and
      by each `url(#a)` in its values, or in its words when it is a style. */
  names: string[];
}

/** They draw what their `href` names. A line of words and an animation only
    follow it. */
const REPEATS = words(
  "use linearGradient radialGradient pattern filter feImage",
);

/** A part's name in an address. Browsers leave out these letters, and read
    `%41` as one. */
const nameIn = (address: string): string =>
  unescaped(
    Buffer.from(address.replace(/[\t\n\r]/g, "")).toString("latin1"),
  ).toString();

/**
 * Write every repeat out, in thought: walk through the drawing, and through
 * each named part again wherever it is named, one step for each element. The
 * walk ends at the limit, so a part that leads back to itself ends it too.
 */
function mustBeFew(parts: Part[], named: Map<string, Part>): void {
  // First, so that a name of nothing is looked up once and not at each step.
  for (const part of parts) {
    for (const name of part.names) {
      const target = named.get(name);
      if (target) part.holds.push(target);
    }
  }
  let elements = 0;
  const walk = (part: Part, depth: number): void => {
    if (++elements > MAX_WRITTEN_OUT || depth > MAX_DEPTH) {
      refuse("photo-too-large");
    }
    for (const each of part.holds) walk(each, depth + 1);
  };
  walk(parts[0]!, 1);
}
