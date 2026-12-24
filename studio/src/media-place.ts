/**
 * Does a photo or a video say where it was taken? Nothing that does goes on
 * the web, so doubt counts as yes: a damaged block says where.
 *
 * - A JPG: every EXIF block in the file, those of a second picture inside it
 *   too, and XMP text.
 * - A PNG: its EXIF block, and every other block but the pixels, opened when
 *   it is compressed. A WebP the same.
 * - An MP4 or MOV: the boxes that hold a place, and any track that is not
 *   picture, sound or captions, since such a track can hold a whole route.
 *   Only small pieces are read (`ReadRange`), so a large video never has to
 *   be in memory, and the same code reads a file on disk or in a store.
 * - Anything else that is kept as it is (GIF, SVG, PDF): EXIF and XMP text
 *   anywhere in it. A HEIC is never kept, so it is not judged.
 *
 * Tried 24 December 2026 on 18 made-up files, all judged right: they are the
 * tests.
 */
import { inflateSync } from "node:zlib";
import type { MediaType } from "./media.ts";

/** The most of a compressed text block that is opened. */
const MAX_TEXT_BYTES = 1_000_000;
/** The most of one video box that is read; a larger one counts as doubt. */
const MAX_BOX_BYTES = 64 * 1024 * 1024;
const MAX_BOXES = 10_000;

/* ---- Pictures ---- */

interface Exif {
  place: boolean;
  /** 1 to 8; 1 is upright. */
  orientation: number;
}

/** GPS entries that name a place: where it was, where it pointed at, and the
    area's name. The others (the time, the height) do not. */
const PLACE_ENTRIES = new Set([1, 2, 3, 4, 19, 20, 21, 22, 28]);

/** An EXIF block, from its byte order mark. */
function readExif(tiff: Buffer): Exif {
  const found: Exif = { place: false, orientation: 1 };
  try {
    const order = tiff.toString("latin1", 0, 2);
    if (order !== "II" && order !== "MM") throw new Error("byte order");
    const little = order === "II";
    const u16 = (at: number) =>
      little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
    const u32 = (at: number) =>
      little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at);
    const folder = u32(4);
    for (let i = 0; i < u16(folder); i++) {
      const entry = folder + 2 + i * 12;
      if (u16(entry) === 0x0112) found.orientation = u16(entry + 8);
      if (u16(entry) !== 0x8825) continue;
      const gps = u32(entry + 8);
      for (let k = 0; k < u16(gps); k++) {
        if (PLACE_ENTRIES.has(u16(gps + 2 + k * 12))) found.place = true;
      }
    }
  } catch {
    found.place = true; // Damaged: a read past the end, or no EXIF at all.
  }
  return found;
}

/** Every EXIF block in `bytes`, by the six bytes each starts with. */
function* exifBlocks(bytes: Buffer): Generator<Exif> {
  const mark = Buffer.from("Exif\0\0");
  for (let i = bytes.indexOf(mark); i >= 0; i = bytes.indexOf(mark, i + 6)) {
    yield readExif(bytes.subarray(i + 6));
  }
}

/** The turn a JPG asks for (EXIF orientation 1 to 8), 1 when it asks none. */
export const orientationOf = (jpg: Buffer): number =>
  exifBlocks(jpg).next().value?.orientation ?? 1;

/** XMP may be UTF-16, so each letter may have a zero beside it. */
const XMP_PLACE = new RegExp(
  ["GPSLatitude", "GPSLongitude"]
    .map((name) => [...name].join("\\0?"))
    .join("|"),
);
const xmpPlace = (bytes: Buffer): boolean =>
  XMP_PLACE.test(bytes.toString("latin1"));

/** EXIF or XMP anywhere in the bytes. */
function anyPlace(bytes: Buffer): boolean {
  for (const exif of exifBlocks(bytes)) if (exif.place) return true;
  return xmpPlace(bytes);
}

/** A PNG text block's words, opened when they are compressed. */
function pngText(kind: string, data: Buffer): Buffer {
  const afterZero = (from: number) => data.indexOf(0, from) + 1;
  let at = afterZero(0);
  let packed = kind === "zTXt";
  if (kind === "zTXt") at += 1;
  if (kind === "iTXt") {
    packed = data[at] === 1;
    at = afterZero(afterZero(at + 2));
  }
  return packed
    ? inflateSync(data.subarray(at), { maxOutputLength: MAX_TEXT_BYTES })
    : data;
}

function pngPlace(bytes: Buffer): boolean {
  let at = 8;
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at);
    const kind = bytes.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (end > bytes.length) return true; // Cut short.
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (kind === "eXIf") {
      if (readExif(data).place) return true;
    } else if (/^[itz]TXt$/.test(kind)) {
      // ImageMagick writes a whole EXIF block as text, in hexadecimal.
      if (data.includes("Raw profile type")) return true;
      if (anyPlace(pngText(kind, data))) return true;
    } else if (kind === "IEND") {
      return anyPlace(bytes.subarray(end));
    } else if (kind !== "IDAT" && kind !== "fdAT" && anyPlace(data)) {
      return true;
    }
    at = end;
  }
  return false;
}

function webpPlace(bytes: Buffer): boolean {
  let at = 12;
  while (at + 8 <= bytes.length) {
    const kind = bytes.toString("latin1", at, at + 4);
    const length = bytes.readUInt32LE(at + 4);
    if (at + 8 + length > bytes.length) return true; // Cut short.
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (kind === "EXIF") {
      const marked = data.toString("latin1", 0, 4) === "Exif";
      if (readExif(marked ? data.subarray(6) : data).place) return true;
    } else if (!/^(VP8 |VP8L|ALPH|ANMF)$/.test(kind) && anyPlace(data)) {
      return true;
    }
    at += 8 + length + (length & 1);
  }
  return false;
}

/** Whether a picture, a drawing or a PDF says where it was taken. A HEIC, a
    font and a video are not judged here: null. */
export function saysWhere(bytes: Buffer, type: MediaType): boolean | null {
  try {
    if (type === "png") return pngPlace(bytes);
    if (type === "webp") return webpPlace(bytes);
  } catch {
    return true; // Damaged.
  }
  return /^(jpg|gif|svg|pdf)$/.test(type) ? anyPlace(bytes) : null;
}

/* ---- Videos ---- */

/** `length` bytes from `offset`; fewer only at the file's end. */
export type ReadRange = (offset: number, length: number) => Promise<Buffer>;

export interface VideoFacts {
  seconds: number;
  /** The picture's kind as the file names it: `avc1` is H.264. */
  codec: string;
  width: number;
  height: number;
  hdr: boolean;
  /** Whether it says where it was taken, or may. */
  place: boolean;
}

const PLACE_MARKS = [
  "\xa9xyz",
  "loci",
  "location.ISO6709",
  "quicktime.location",
].map((mark) => Buffer.from(mark, "latin1"));
const boxPlace = (body: Buffer): boolean =>
  PLACE_MARKS.some((mark) => body.includes(mark)) || anyPlace(body);

/** What a track may be: picture, sound or captions. */
const KNOWN_TRACK = /^(vide|auxv|pict|soun|text|sbtl|subt|clcp)$/;
/** Boxes that only hold other boxes. Every other one is searched whole, but
    `stbl`, whose tables of numbers could spell anything. */
const HOLDS_BOXES = /^(trak|mdia|minf|mvex)$/;

interface Track {
  handler: string;
  codec: string;
  width: number;
  height: number;
  hdr: boolean;
}

/** What is gathered while `moov` is walked. */
interface Movie {
  /** The movie's own length, its longest track's, and a fragmented file's. */
  seconds: { mvhd: number; mdhd: number; mehd: number };
  scale: number;
  place: boolean;
  tracks: Track[];
}

/** The boxes one after another in `bytes`. A length that does not fit throws. */
function* boxesIn(bytes: Buffer): Generator<{ type: string; body: Buffer }> {
  let at = 0;
  // QuickTime may end a list with four zero bytes.
  while (at + 8 <= bytes.length) {
    const size = bytes.readUInt32BE(at);
    if (size < 8 || at + size > bytes.length) throw new Error("box length");
    yield {
      type: bytes.toString("latin1", at + 4, at + 8),
      body: bytes.subarray(at + 8, at + size),
    };
    at += size;
  }
}

/** `mvhd` and `mdhd`: ticks a second, and how many ticks. */
function lengthOf(body: Buffer): { scale: number; seconds: number } {
  const wide = body[0] === 1;
  const scale = body.readUInt32BE(wide ? 20 : 12);
  const ticks = wide ? Number(body.readBigUInt64BE(24)) : body.readUInt32BE(16);
  return { scale, seconds: scale > 0 ? ticks / scale : 0 };
}

function walk(bytes: Buffer, movie: Movie, parent: string): void {
  for (const { type, body } of boxesIn(bytes)) {
    const track = movie.tracks.at(-1);
    if (type === "trak") {
      movie.tracks.push({
        handler: "",
        codec: "",
        width: 0,
        height: 0,
        hdr: false,
      });
    }
    if (HOLDS_BOXES.test(type)) {
      walk(body, movie, type);
      continue;
    }
    if (type === "stbl") {
      for (const table of boxesIn(body)) {
        if (table.type === "stsd" && track) readPicture(table.body, track);
      }
      continue;
    }
    if (type === "mvhd") {
      const length = lengthOf(body);
      movie.scale = length.scale;
      movie.seconds.mvhd = length.seconds;
    } else if (type === "mdhd") {
      movie.seconds.mdhd = Math.max(movie.seconds.mdhd, lengthOf(body).seconds);
    } else if (type === "mehd" && movie.scale > 0) {
      const ticks =
        body[0] === 1 ? Number(body.readBigUInt64BE(4)) : body.readUInt32BE(4);
      movie.seconds.mehd = ticks / movie.scale;
    } else if (type === "tkhd" && track) {
      // The matrix's first number is 0 when the picture is on its side.
      const matrix = body[0] === 1 ? 52 : 40;
      const sideways = body.readInt32BE(matrix) === 0;
      const across = body.readUInt32BE(matrix + 36) / 65536;
      const down = body.readUInt32BE(matrix + 40) / 65536;
      track.width = Math.round(sideways ? down : across);
      track.height = Math.round(sideways ? across : down);
    } else if (type === "hdlr" && parent === "mdia" && track) {
      track.handler = body.toString("latin1", 8, 12);
    }
    if (boxPlace(body)) movie.place = true;
  }
}

/** The kind of picture a track holds, and whether its colors are HDR. */
function readPicture(stsd: Buffer, track: Track): void {
  track.codec = stsd.toString("latin1", 12, 16);
  const color = stsd.indexOf("colr");
  if (color < 0) return;
  if (!/^ncl[xc]$/.test(stsd.toString("latin1", color + 4, color + 8))) return;
  // 16 is PQ (HDR10, Dolby Vision), 18 is HLG (an iPhone's own).
  const transfer = stsd.readUInt16BE(color + 10);
  track.hdr = transfer === 16 || transfer === 18;
}

/**
 * What a video says of itself, from its boxes, or null when it cannot be
 * read or holds no picture. The film itself (`mdat`) is stepped over. Reads
 * of the source that fail are thrown on: they are not the video's fault.
 */
export async function readVideo(
  read: ReadRange,
  size: number,
): Promise<VideoFacts | null> {
  const movie: Movie = {
    seconds: { mvhd: 0, mdhd: 0, mehd: 0 },
    scale: 0,
    place: false,
    tracks: [],
  };
  let at = 0;
  for (let boxes = 0; at < size; boxes++) {
    const head = await read(at, 16);
    let length = head.length >= 8 ? head.readUInt32BE(0) : -1;
    const type = head.toString("latin1", 4, 8);
    let start = 8;
    if (length === 1 && head.length === 16) {
      length = Number(head.readBigUInt64BE(8));
      start = 16;
    }
    if (length === 0) length = size - at; // To the end of the file.
    if (length < start || at + length > size || boxes >= MAX_BOXES) {
      movie.place = true; // Not a box: nobody knows what it holds.
      break;
    }
    if (type !== "mdat") {
      if (length > MAX_BOX_BYTES) {
        movie.place = true;
      } else {
        const body = await read(at + start, length - start);
        try {
          if (type === "moov") walk(body, movie, type);
          else if (boxPlace(body)) movie.place = true;
        } catch {
          return null; // Damaged where the film is described.
        }
      }
    }
    at += length;
  }
  const picture = movie.tracks.find((track) => track.handler === "vide");
  const { mvhd, mdhd, mehd } = movie.seconds;
  const seconds = mvhd || mdhd || mehd;
  if (!picture || !(seconds > 0)) return null;
  return {
    seconds,
    codec: picture.codec,
    width: picture.width,
    height: picture.height,
    hdr: picture.hdr,
    place:
      movie.place ||
      movie.tracks.some((track) => !KNOWN_TRACK.test(track.handler)),
  };
}
