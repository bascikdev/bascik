/**
 * Photos, videos, drawings and files in a Bascik project: the words of each
 * refusal, what kind a file is (from its own bytes, never its name), what
 * things are called, and the record kept of each.
 *
 * | What                         | Where                                        |
 * | ---------------------------- | -------------------------------------------- |
 * | The files a page shows       | `src/pages/media/<name>-<width>-<hash>.webp` |
 * | One record for each          | `media/<name>.json` (MediaRecord)            |
 * | What the person gave         | `media-originals/`, which git ignores        |
 *
 * A file's name ends in the start of its own fingerprint, so a changed photo
 * has a new name and a browser may keep the old one.
 *
 * Which other file does what: media-place.ts says whether a file tells where
 * it was taken, media-convert.ts makes a file ready on this computer and adds
 * it, and media-host.ts asks a host's own module instead.
 */
import { createHash } from "node:crypto";
import { projectFile, readProjectFile, type Project } from "./project.ts";
import { orientationOf } from "./media-place.ts";

/* ---- Limits and words ---- */

const MB = 1_000_000;
export const MAX_PHOTO_BYTES = 50 * MB;
export const MAX_PHOTO_PIXELS = 100 * MB;
/** A PDF or a font. */
export const MAX_FILE_BYTES = 20 * MB;
export const MAX_MOVING_BYTES = 10 * MB;
export const MAX_VIDEO_BYTES = 2_000 * MB;
export const MAX_VIDEO_SECONDS = 600;
/** What one web copy of a photo aims for, and the most taken as it is. */
export const WEB_PHOTO_BYTES = 1.5 * MB;

/** Every refusal, by its fixed code: the code is for a log, the words are
    for the person. */
export const SAYS = {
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
  // On a laptop: what is missing on this computer.
  "no-heic":
    "This computer cannot read HEIC photos. Save it as a JPG, or install heif-dec.",
  "no-sharp":
    "This computer cannot make this photo smaller. Save a copy under 1.5 MB, or install sharp.",
  "no-ffmpeg":
    "This computer cannot get this video ready. Save it as an H.264 MP4, or install ffmpeg.",
  "no-hdr":
    "This computer cannot turn this video's HDR into ordinary color. Save it as an H.264 MP4, or install a newer ffmpeg.",
  "photo-says-where":
    "This photo says where it was taken. Install sharp to remove that, or save a copy without it.",
  "video-says-where":
    "This video says where it was taken. Install ffmpeg to remove that, or save a copy without it.",
  // Nothing installed here takes it out of a drawing or a PDF.
  "drawing-says-where":
    "This drawing says where it was taken. Save a copy without it.",
  "file-says-where":
    "This file says where it was taken. Save a copy without it.",
} as const;

export type RefusalCode = keyof typeof SAYS | "video-too-long";

/** A file that is not taken. `message` is for the person, `code` for a log. */
export class MediaRefusal extends Error {
  code: RefusalCode;
  constructor(code: keyof typeof SAYS);
  constructor(code: "video-too-long", words: string);
  constructor(code: RefusalCode, words?: string) {
    super(words ?? SAYS[code as keyof typeof SAYS]);
    this.code = code;
  }
}

/** The one refusal with a number in it. Rounded up, so a video just over
    ten minutes is never called "10 minutes long". */
export const videoTooLong = (seconds: number): MediaRefusal =>
  new MediaRefusal(
    "video-too-long",
    `That video is ${Math.ceil(seconds / 60)} minutes long. The longest we take is 10 minutes. On an iPhone: open it in Photos, tap Edit, drag the ends, and save it as a new clip.`,
  );

/* ---- What a file is, from its bytes ---- */

export type MediaType =
  | "jpg"
  | "png"
  | "webp"
  | "gif"
  | "heic"
  | "svg"
  | "pdf"
  | "woff2"
  | "mp4"
  | "mov";

export type MediaKind = "photo" | "drawing" | "video" | "file";

export const KIND_OF: Record<MediaType, MediaKind> = {
  jpg: "photo",
  png: "photo",
  webp: "photo",
  gif: "photo",
  heic: "photo",
  svg: "drawing",
  pdf: "file",
  woff2: "file",
  mp4: "video",
  mov: "video",
};

/** How much of a file's start `typeOf` needs. */
export const HEAD_BYTES = 64 * 1024;

const HEIC_BRANDS = /^(heic|heix|heim|heis|hevc|hevx|hevm|hevs)$/;
const MP4_BRANDS = /^(iso[m2-9]|mp4[12]|avc1|M4V |M4VH|M4VP|MSNV|dash|cmfc)$/;

/** The kind of an ISO media file, from its `ftyp` box: its main brand, then
    the ones it says it also follows. */
function brandType(head: Buffer): MediaType | null {
  const end = Math.min(head.readUInt32BE(0), head.length);
  const brands = [head.toString("latin1", 8, 12)];
  for (let i = 16; i + 4 <= end; i += 4) {
    brands.push(head.toString("latin1", i, i + 4));
  }
  const main = brands[0]!;
  if (main === "qt  ") return "mov";
  // AVIF pictures and files of sound alone share the box, and are not taken.
  if (/^(avif|avis|M4A |M4B )$/.test(main)) return null;
  if (brands.some((brand) => HEIC_BRANDS.test(brand))) return "heic";
  if (brands.some((brand) => MP4_BRANDS.test(brand))) return "mp4";
  return null;
}

/** What a file is, from the first HEAD_BYTES of it, or null for a kind that
    is not taken. */
export function typeOf(head: Buffer): MediaType | null {
  const starts = (text: string, at = 0) =>
    head.toString("latin1", at, at + text.length) === text;
  if (starts("\xff\xd8\xff")) return "jpg";
  if (starts("\x89PNG\r\n\x1a\n")) return "png";
  if (starts("GIF87a") || starts("GIF89a")) return "gif";
  if (starts("RIFF") && starts("WEBP", 8)) return "webp";
  if (starts("%PDF-")) return "pdf";
  if (starts("wOF2")) return "woff2";
  if (head.length >= 12) {
    const box = head.toString("latin1", 4, 8);
    if (box === "ftyp") return brandType(head);
    // An old QuickTime file has no `ftyp`.
    if (/^(moov|mdat|wide)$/.test(box)) return "mov";
  }
  const text = head.toString("utf8");
  return /^<(?:[\w-]+:)?svg[\s>/]/.test(text.slice(afterProlog(text)))
    ? "svg"
    : null;
}

export interface Size {
  width: number;
  height: number;
}

/**
 * A picture's size as it is seen (a photo marked "turn me" is turned), or
 * null when it cannot be read. For HEIC the largest picture in the file,
 * from the start of it, before anything opens it.
 */
export function pictureSize(bytes: Buffer, type: MediaType): Size | null {
  try {
    const size = storedSize(bytes, type);
    return size && size.width > 0 && size.height > 0 ? size : null;
  } catch {
    return null; // Cut short: a read past the end.
  }
}

function storedSize(b: Buffer, type: MediaType): Size | null {
  if (type === "png") {
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (type === "gif") {
    return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  }
  if (type === "webp") {
    const form = b.toString("latin1", 12, 16);
    if (form === "VP8X") {
      return {
        width: b.readUIntLE(24, 3) + 1,
        height: b.readUIntLE(27, 3) + 1,
      };
    }
    if (form === "VP8L") {
      const bits = b.readUInt32LE(21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    return {
      width: b.readUInt16LE(26) & 0x3fff,
      height: b.readUInt16LE(28) & 0x3fff,
    };
  }
  if (type === "jpg") {
    let i = 2;
    while (b[i] === 0xff) {
      const marker = b[i + 1]!;
      // SOF0 to SOF15, without the three in that range that are not frames.
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker)
      ) {
        const height = b.readUInt16BE(i + 5);
        const width = b.readUInt16BE(i + 7);
        return orientationOf(b) >= 5
          ? { width: height, height: width }
          : { width, height };
      }
      i += marker === 0xff ? 1 : 2 + b.readUInt16BE(i + 2);
    }
    return null;
  }
  if (type === "heic") {
    let largest: Size | null = null;
    for (let i = b.indexOf("ispe"); i >= 0; i = b.indexOf("ispe", i + 4)) {
      const size = {
        width: b.readUInt32BE(i + 8),
        height: b.readUInt32BE(i + 12),
      };
      if (
        !largest ||
        size.width * size.height > largest.width * largest.height
      ) {
        largest = size;
      }
    }
    return largest;
  }
  return null;
}

/* ---- Drawings ---- */

/** Where a drawing's first element starts: after spaces, comments, `<?…?>`
    and the doctype. */
function afterProlog(text: string): number {
  let at = 0;
  for (;;) {
    while (at < text.length && /[\s\ufeff]/.test(text[at]!)) at++;
    let close: string;
    if (text.startsWith("<!--", at)) close = "-->";
    else if (text.startsWith("<?", at)) close = "?>";
    else if (/^<!doctype\s+svg/i.test(text.slice(at, at + 20))) close = ">";
    else return at;
    let end = text.indexOf(close, at + 2);
    // A doctype with its own definitions ends after their bracket.
    if (close === ">" && end > 0 && text.slice(at, end).includes("[")) {
      const bracket = text.indexOf("]", at);
      end = bracket < 0 ? -1 : text.indexOf(">", bracket);
    }
    if (end < 0) return at; // Never closed.
    at = end + close.length;
  }
}

/** A tag, with at most 1,000 attributes: no drawing has more in one. */
const TAG =
  /<\/?([^\s<>/"'=]+)((?:\s+[^\s<>/"'=]+\s*=\s*(?:"[^"<]*"|'[^'<]*')){0,1000})\s*\/?>/y;
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const PROGRAM_TAGS =
  /^(script|foreignobject|iframe|object|embed|audio|video|handler|listener)$/;
/** A part of the drawing itself, or a picture or font inside the file. */
const INSIDE_THE_FILE =
  /^(?:#|$|data:(?:image\/(?:png|jpe?g|gif|webp)|font\/[\w+-]+|application\/(?:x-)?font[\w+-]*)[;,])/i;

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const fromXml = (text: string): string =>
  text.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi,
    (all, hex, dec, name) => {
      if (name) return NAMED[name] ?? all;
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );
const fromCss = (text: string): string =>
  text.replace(/\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi, (_, hex, plain) => {
    if (plain) return plain;
    const code = parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });

/** An `&` that is none of the above: only a doctype could say what it is. */
const UNKNOWN_REFERENCE = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i;
/** A doctype that only names the kind of file. */
const PLAIN_DOCTYPE = /<!doctype(?:[^<>"'[\]]|"[^"<>]*"|'[^'<>]*'){0,1000}>/iy;

/** What a drawing holds besides its own shapes. */
export interface Drawing {
  /** It holds a program, or loads something from elsewhere. */
  runs: boolean;
  /** The pictures and fonts inside the file, as `data:` addresses. */
  embedded: string[];
}

/** Take down an address the drawing shows something from. */
function address(value: string, drawing: Drawing): void {
  if (!INSIDE_THE_FILE.test(value)) drawing.runs = true;
  else if (/^data:/i.test(value)) drawing.embedded.push(value);
}

/** One whole style: a `style` element's, or an attribute's value. */
function readStyle(style: string, drawing: Drawing): void {
  const css = fromCss(style);
  if (/@import|image-set\(/i.test(css)) drawing.runs = true;
  for (const [, from] of css.matchAll(/url\(\s*["']?([^"')]*)/gi)) {
    address(from!.trim(), drawing);
  }
}

function readAttribute(
  tag: string,
  name: string,
  value: string,
  drawing: Drawing,
): void {
  // `xlink:href` is `href`, whatever the prefix is called.
  const local = name.slice(name.indexOf(":") + 1).toLowerCase();
  if (
    /^on/.test(local) ||
    /(?:java|vb)script:/i.test(value.replace(/[\s\0]/g, "")) ||
    name.toLowerCase() === "xml:base" ||
    // Elements of a web page, which load in ways of their own. Those of any
    // other kind (a drawing program's notes to itself) do nothing.
    (/^xmlns(:|$)/i.test(name) && /xhtml/i.test(value)) ||
    // An animation can put in an address or a program later.
    (local === "attributename" && /^on|href$|^src/i.test(value))
  ) {
    drawing.runs = true;
  }
  if (local === "href" || local === "src") {
    const link = tag === "a" && local === "href" && !/^\s*data:/i.test(value);
    if (!link) address(value.trim(), drawing);
  }
  readStyle(value, drawing);
}

/**
 * Read a drawing as a browser reads SVG (as XML), or null for what this
 * reader does not follow: a doctype with definitions of its own, an encoding
 * that hides letters, a tag that is not whole. One pass: O(length).
 */
export function readDrawing(text: string): Drawing | null {
  const drawing: Drawing = { runs: false, embedded: [] };
  // What the open `style` element holds. A browser joins its pieces, so it
  // is judged when it closes.
  let style: string | null = null;
  let at = 0;
  while (at < text.length) {
    const next = text.indexOf("<", at);
    const words = text.slice(at, next < 0 ? undefined : next);
    if (UNKNOWN_REFERENCE.test(words)) return null;
    if (style !== null) style += fromXml(words);
    if (next < 0) break;
    let end: number;
    if (text.startsWith("<!--", next)) {
      end = text.indexOf("-->", next + 4) + 3;
      if (end === 2) return null;
    } else if (text.startsWith("<![CDATA[", next)) {
      end = text.indexOf("]]>", next) + 3;
      if (end === 2) return null;
      if (style !== null) style += text.slice(next + 9, end - 3);
    } else if (text.startsWith("<?", next)) {
      end = text.indexOf("?>", next) + 2;
      if (end === 1) return null;
      const says = text.slice(next, end);
      const encoding = /encoding\s*=\s*["']([^"']*)/i.exec(says)?.[1];
      if (/^<\?xml-stylesheet/i.test(says)) drawing.runs = true;
      if (
        encoding &&
        !/^(utf-8|us-ascii|iso-8859-\d+|windows-125\d)$/i.test(encoding)
      ) {
        return null;
      }
    } else if (text.startsWith("<!", next)) {
      PLAIN_DOCTYPE.lastIndex = next;
      if (!PLAIN_DOCTYPE.test(text)) return null;
      end = PLAIN_DOCTYPE.lastIndex;
    } else {
      TAG.lastIndex = next;
      const found = TAG.exec(text);
      if (!found || UNKNOWN_REFERENCE.test(found[2]!)) return null;
      end = TAG.lastIndex;
      const tag = found[1]!.slice(found[1]!.indexOf(":") + 1).toLowerCase();
      if (PROGRAM_TAGS.test(tag)) drawing.runs = true;
      for (const [, name, double, single] of found[2]!.matchAll(ATTRIBUTE)) {
        const value = fromXml(double ?? single ?? "");
        readAttribute(tag, name!, value, drawing);
      }
      const closes = text[next + 1] === "/";
      if (style !== null) {
        // Only its own end belongs in a style.
        if (tag !== "style" || !closes) return null;
        readStyle(style, drawing);
        style = null;
      } else if (tag === "style" && !closes && text[end - 2] !== "/") {
        style = "";
      }
    }
    at = end;
  }
  return style === null ? drawing : null;
}

/** True when a drawing holds a program or loads something from elsewhere.
    One that cannot be followed counts as yes, so doubt never passes. */
export const holdsProgram = (text: string): boolean =>
  readDrawing(text)?.runs ?? true;

/** A drawing's size, from its own width and height or its view box. */
export function drawingSize(text: string): Size | null {
  TAG.lastIndex = afterProlog(text);
  const attributes = new Map(
    [...(TAG.exec(text)?.[2] ?? "").matchAll(ATTRIBUTE)].map((found) => [
      found[1]!,
      found[2] ?? found[3] ?? "",
    ]),
  );
  const pixels = (name: string) =>
    Number(/^\s*([\d.]+)(?:px)?\s*$/.exec(attributes.get(name) ?? "")?.[1]);
  const box = (attributes.get("viewBox") ?? "").trim().split(/[\s,]+/);
  const width = Math.round(pixels("width") || Number(box[2]));
  const height = Math.round(pixels("height") || Number(box[3]));
  return width > 0 && height > 0 ? { width, height } : null;
}

/* ---- Names ---- */

/** Where the files a page shows are, and the address they have on the site. */
export const MEDIA_FOLDER = "src/pages/media";
export const MEDIA_ADDRESS = "/media/";
export const ORIGINALS_FOLDER = "media-originals";

/** Names Windows keeps for itself: `con.json` cannot be a file there. */
const KEPT_BY_WINDOWS = /^(con|prn|aux|nul|com\d|lpt\d)$/;

/**
 * A name from what a person or a file calls it: `Shop Front (2)` is
 * `shop-front-2`. Lowercase letters, digits and single hyphens, about 60 at
 * most. Letters with marks lose the marks; a name with nothing left takes
 * `kind`, and one that Windows keeps for itself has it added.
 */
export function mediaName(called: string, kind: MediaKind): string {
  const name = called
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-|-$/g, "");
  return KEPT_BY_WINDOWS.test(name) ? `${name}-${kind}` : name || kind;
}

/** `name`, or `name-2`, `name-3` … when it is taken. Nothing that is there
    is ever written over. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${name}-${n}`;
  return free;
}

/** The names of several photos given at once, in the order chosen. */
export const numberedNames = (name: string, count: number): string[] =>
  count === 1
    ? [name]
    : Array.from({ length: count }, (_, i) => `${name}-${i + 1}`);

/** `shop-front-640-3fa9c21e.webp`. `part` is the width, or `poster`. */
export const fileName = (
  name: string,
  part: string | number | null,
  sha256: string,
  ending: string,
): string =>
  `${[name, ...(part === null ? [] : [part]), sha256.slice(0, 8)].join("-")}.${ending}`;

export const fingerprint = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

/* ---- Records ---- */

/** One file a page shows. `file` is its name in MEDIA_FOLDER. */
export interface MediaFile {
  file: string;
  bytes: number;
  width?: number;
  height?: number;
}

/** What `media/<name>.json` holds. */
export interface MediaRecord {
  kind: MediaKind;
  /** What it shows; `""` is decoration; null: nobody has said yet. */
  description: string | null;
  /** The web copies, the narrowest first. */
  files: MediaFile[];
  /** A video's still picture. A video taken as it is has none. */
  poster?: MediaFile;
  seconds?: number;
  /** A video's captions as WebVTT, or `no speech`. */
  captions?: string;
  original: {
    type: MediaType;
    bytes: number;
    /** Its name in ORIGINALS_FOLDER; null when the web copy is the original. */
    file: string | null;
  };
}

export const recordPath = (name: string): string => `media/${name}.json`;

export const recordText = (record: MediaRecord): string =>
  `${JSON.stringify(record, null, 2)}\n`;

const isCount = (value: unknown, least: number): boolean =>
  Number.isSafeInteger(value) && (value as number) >= least;
/** A name alone: it becomes an address on the page and a path on disk. */
const isFileName = (value: unknown): boolean =>
  typeof value === "string" && /^[a-z0-9][a-z0-9-]*\.[a-z0-9]+$/.test(value);
const isMediaFile = (value: unknown): boolean => {
  const each = value as Partial<MediaFile> | null | undefined;
  return (
    isFileName(each?.file) &&
    isCount(each?.bytes, 0) &&
    ((each?.width === undefined && each?.height === undefined) ||
      (isCount(each.width, 1) && isCount(each.height, 1)))
  );
};

/** Whether `value` is a record, in everything the studio uses of it. It may
    come from a file a person edited, or from a host. */
export function isRecord(value: unknown): value is MediaRecord {
  if (typeof value !== "object" || value === null) return false;
  const { kind, description, files, poster, seconds, captions, original } =
    value as Partial<MediaRecord>;
  return (
    Object.values(KIND_OF).includes(kind!) &&
    (description === null || typeof description === "string") &&
    Array.isArray(files) &&
    files.length > 0 &&
    files.every(isMediaFile) &&
    // A browser chooses between several by their widths.
    (files.length === 1 || files.every((each) => each.width !== undefined)) &&
    (poster === undefined || isMediaFile(poster)) &&
    (seconds === undefined || (Number.isFinite(seconds) && seconds > 0)) &&
    (captions === undefined || typeof captions === "string") &&
    typeof original === "object" &&
    original !== null &&
    Object.hasOwn(KIND_OF, original.type) &&
    isCount(original.bytes, 0) &&
    (original.file === null || isFileName(original.file))
  );
}

/**
 * A record from its text. A person can edit it by hand, so it is checked;
 * the error says which file to mend.
 */
export function parseRecord(name: string, text: string): MediaRecord {
  const broken = new Error(
    `${recordPath(name)} is not a record the studio can read. Put back what it held, or add the file again.`,
  );
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    throw broken;
  }
  if (!isRecord(record)) throw broken;
  return record;
}

export async function readRecord(
  project: Project,
  name: string,
): Promise<MediaRecord> {
  return parseRecord(name, await readProjectFile(project, recordPath(name)));
}

/** A folder of the project, by its path from it, refused when a link takes
    it outside (projectFile's rule, which is about a file in it). */
export const mediaFolder = (project: Project, folder: string): string =>
  projectFile(project, `${folder}/x.json`).file.slice(0, -"/x.json".length);

/* ---- What a page and a person get ---- */

const attribute = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");

/** The copy a phone gets: 390 CSS pixels at three to one wants 1170. */
const phoneCopy = (files: readonly MediaFile[]): MediaFile =>
  files.find((each) => (each.width ?? 0) >= 1170) ?? files.at(-1)!;

/**
 * The tag for a photo or a drawing. `main` is for the likely main picture of
 * the page, which must not wait to be scrolled to. With no description yet
 * there is no `alt`, so the review finds it; decoration has an empty one.
 */
export function photoTag(record: MediaRecord, main = false): string {
  const largest = record.files.at(-1)!;
  const address = (each: MediaFile) => MEDIA_ADDRESS + each.file;
  const parts = [`src="${address(phoneCopy(record.files))}"`];
  if (record.files.length > 1) {
    const set = record.files.map((each) => `${address(each)} ${each.width}w`);
    parts.push(`srcset="${set.join(", ")}"`, 'sizes="100vw"');
  }
  if (largest.width && largest.height) {
    parts.push(`width="${largest.width}"`, `height="${largest.height}"`);
  }
  if (record.description !== null) {
    parts.push(`alt="${attribute(record.description)}"`);
  }
  if (!main) parts.push('loading="lazy"');
  return `<img ${parts.join(" ")} />`;
}

/** `180 KB`, `6.1 MB`, as phones and computers count them. */
export const sizeText = (bytes: number): string =>
  bytes < MB
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / MB).toFixed(1).replace(/\.0$/, "")} MB`;

/** What a person reads when a photo is in, with that photo's real numbers. */
export const addedText = (record: MediaRecord): string =>
  `Added. It is ${sizeText(phoneCopy(record.files).bytes)} on a phone; the original was ${sizeText(record.original.bytes)}.`;
