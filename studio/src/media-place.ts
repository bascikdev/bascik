/**
 * Does a photo or a video say where it was taken? Asked of files that are
 * used as they came: one pushed with git, a PDF, a video on a computer
 * without ffmpeg. What the Studio writes itself holds nothing to ask about
 * (drawing.ts, media-plain.ts, media-convert.ts). Nothing that says where
 * goes on the web, so doubt counts as yes: a damaged block says where.
 *
 * - A JPG: every EXIF block in the file, those of a second picture inside it
 *   too, with all the folders each has; the words for a place in XMP and in
 *   the older IPTC block; and a video after it (a phone's moving photo),
 *   judged as videos are.
 * - A PNG: its EXIF block, and every other block but the pixels, opened when
 *   it is compressed. A WebP the same.
 * - An MP4 or MOV: the boxes that hold a place, and any track that is not
 *   picture, sound or captions, since such a track can hold a whole route.
 *   Only small pieces are read (`ReadRange`), so a large video never has to
 *   be in memory, and the same code reads a file on disk or in a store.
 * - An SVG that came by a push (one that is added is written out again,
 *   drawing.ts): the same, each picture inside it by that picture's own kind,
 *   and doubt when drawing.ts would refuse it or finds fewer pictures than it
 *   names, however their addresses are spelled.
 * - Anything else that is kept as it is (GIF, PDF): the same as a JPG. A HEIC
 *   is never kept, so it is not judged.
 *
 * What it does not see, because none of it is opened or understood:
 * - A photo or metadata inside a compressed part of a PDF, and a photo packed
 *   in a drawing's notes under no name of its own.
 * - A place written only into a video's film (`mdat`). A track of words may be
 *   a drone's route and not captions: `VideoFacts.words` says there is one.
 * - A place in a camera maker's own notes, in words of a person's own (a
 *   title, a keyword), or in a word cut in two by the end of a JPG segment.
 *
 * It runs in the Studio's own process, so each file has a fixed amount of
 * work (`Work`). One that asks for more counts as doubt.
 *
 * Tried 24 December 2026 on 18 made-up files, all judged right: they are the
 * tests.
 */
import { inflateSync } from "node:zlib";
import { readDrawing } from "./drawing.ts";
import { HEAD_BYTES, typeOf, type MediaType } from "./media.ts";

/** The most of a compressed text block that is opened. */
const MAX_TEXT_BYTES = 1_000_000;
/** The most that is read of a video beside its film; more is doubt. */
const MAX_BOX_BYTES = 64 * 1024 * 1024;

/** What is left of one file's work. A real photo has tens of EXIF entries. */
interface Work {
  /** EXIF blocks and entries, and those of IPTC. */
  entries: number;
  /** Bytes of compressed text, opened. */
  opened: number;
  /** Boxes of a video. */
  boxes: number;
}
const freshWork = (): Work => ({
  entries: 1_000_000,
  opened: 10_000_000,
  boxes: 10_000,
});

/* ---- Pictures ---- */

interface Exif {
  place: boolean;
  /** 1 to 8; 1 is upright. */
  orientation: number;
}

/** GPS entries that name a place: where it was, where it pointed at, and the
    area's name. The others (the time, the height) do not. */
const PLACE_ENTRIES = new Set([1, 2, 3, 4, 19, 20, 21, 22, 28]);

/** Folders inside a folder: the photo's own, one for other programs, and
    those of further pictures. */
const FOLDER_ENTRIES = new Set([0x8769, 0xa005, 0x014a]);

/** An EXIF block, from its byte order mark. */
function readExif(tiff: Buffer, work: Work): Exif {
  const found: Exif = { place: false, orientation: 1 };
  try {
    const order = tiff.toString("latin1", 0, 2);
    if (order !== "II" && order !== "MM") throw new Error("byte order");
    const little = order === "II";
    const u16 = (at: number) =>
      little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
    const u32 = (at: number) =>
      little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at);
    const entriesOf = (folder: number): number => {
      const count = u16(folder);
      work.entries -= count + 1;
      if (work.entries < 0) throw new Error("too much to read");
      return count;
    };
    let gps: number | null = null;
    // One after another; those inside them are added at the end, and none is
    // read twice.
    const first = u32(4);
    const folders = new Set([first]);
    const chain = new Set(folders);
    for (const folder of folders) {
      const count = entriesOf(folder);
      for (let i = 0; i < count; i++) {
        const entry = folder + 2 + i * 12;
        const kind = u16(entry);
        const many = u32(entry + 4);
        const value = u32(entry + 8);
        // Which way is up is said in the first; the next is a small copy's.
        if (kind === 0x0112 && folder === first) {
          const turn = u16(entry + 8);
          if (turn >= 1 && turn <= 8) found.orientation = turn;
        } else if (kind === 0x8825) {
          if (gps !== null) throw new Error("two places");
          gps = value;
        } else if (kind === 0x83bb) {
          // IPTC on its own, counted in bytes or in fours.
          const bytes = many * (u16(entry + 2) === 4 ? 4 : 1);
          const at = bytes > 4 ? value : entry + 8;
          if (iptcPlace(tiff, at, at + bytes, work)) found.place = true;
        } else if (FOLDER_ENTRIES.has(kind)) {
          work.entries -= many;
          if (work.entries < 0) throw new Error("too much to read");
          if (many === 1) folders.add(value);
          else for (let k = 0; k < many; k++) folders.add(u32(value + k * 4));
        }
      }
      if (!chain.has(folder)) continue;
      const next = u32(folder + 2 + count * 12);
      if (next !== 0) {
        folders.add(next);
        chain.add(next);
      }
    }
    if (gps === null) return found;
    for (let i = 0, count = entriesOf(gps); i < count; i++) {
      if (PLACE_ENTRIES.has(u16(gps + 2 + i * 12))) found.place = true;
    }
  } catch {
    found.place = true; // Damaged: a read past the end, or no EXIF at all.
  }
  return found;
}

/** The turn an EXIF block asks for, from its byte order mark. */
export const exifOrientation = (tiff: Buffer): number =>
  readExif(tiff, freshWork()).orientation;

/** Every EXIF block in `bytes`, by the six bytes each starts with. The last
    is a filler: a zero by the standard, and browsers take any. */
function* exifBlocks(bytes: Buffer, work: Work): Generator<Exif> {
  const mark = Buffer.from("Exif\0");
  for (let i = bytes.indexOf(mark); i >= 0; i = bytes.indexOf(mark, i + 6)) {
    yield readExif(bytes.subarray(i + 6), work);
  }
}

/** The turn a JPG asks for (EXIF orientation 1 to 8), 1 when it asks none. */
export const orientationOf = (jpg: Buffer): number =>
  exifBlocks(jpg, freshWork()).next().value?.orientation ?? 1;

/** A name's letters. XMP may be UTF-16 or UTF-32, so each may have zeros
    beside it. */
const spelled = (name: string): string => [...name].join("\\0{0,3}");

/** XMP's words for a place, in any capitals. First the places PLACE_ENTRIES
    names, and a drone's own, one of them misspelled (`GpsLatitude`,
    `GpsLongtitude`, `drone-dji:Latitude`): so their starts. Then the places
    in words that photo programs write (`photoshop:City`,
    `Iptc4xmpCore:Location`, `Iptc4xmpExt:LocationCreated`,
    `xmpDM:shotLocation`, `dc:coverage`): a whole name's start, so that a
    photographer's own address (`CiAdrCity`) is not one. */
const XMP_PLACE = new RegExp(
  [
    ...["GPSLat", "GPSLon", "GPSDestLat", "GPSDestLon", "GPSAreaInformation"],
    ...[
      ...["Latitude", "Longitude", "Location", "Sublocation", "shotLocation"],
      ...[
        "City",
        "State",
        "ProvinceState",
        "Country",
        "WorldRegion",
        "coverage",
      ],
    ].map((name) => `:${name}`),
  ]
    .map(spelled)
    .join("|"),
  "i",
);

/** IPTC's words for a place: where the picture is of (26, 27), then city,
    part of the city, state, and the country's code and name. */
const IPTC_PLACE = new Set([26, 27, 90, 92, 95, 100, 101]);

/** An IPTC block's entries, each a mark, two numbers that name it, and a
    length. An empty one says nothing. */
function iptcPlace(
  bytes: Buffer,
  at: number,
  end: number,
  work: Work,
): boolean {
  if (end > bytes.length) return true; // Damaged.
  // Zeros fill it up to an even length.
  while (at < end && bytes[at] !== 0) {
    if (--work.entries < 0 || bytes[at] !== 0x1c || at + 5 > end) return true;
    const length = bytes.readUInt16BE(at + 3);
    if (at + 5 + length > end) return true;
    if (bytes[at + 1] === 2 && IPTC_PLACE.has(bytes[at + 2]!) && length > 0) {
      return true;
    }
    at += 5 + length;
  }
  return false;
}

/** The IPTC blocks as Photoshop keeps them in a JPG: a mark, a name filled
    up to an even length, a length, then the block. */
function photoshopPlace(bytes: Buffer, work: Work): boolean {
  const mark = Buffer.from("8BIM\x04\x04", "latin1");
  for (let i = bytes.indexOf(mark); i >= 0; i = bytes.indexOf(mark, i + 6)) {
    const at = i + 6 + (((bytes[i + 6] ?? 0) + 2) & ~1);
    if (at + 4 > bytes.length) return true; // Cut short.
    const end = at + 4 + bytes.readUInt32BE(at);
    if (iptcPlace(bytes, at + 4, end, work)) return true;
  }
  return false;
}

/** A phone's words for a place in a video, and a dash camera's block of it. */
const PLACE_WORDS = ["location.ISO6709", "quicktime.location", "freeGPS"];
/** Video boxes that hold a place: a phone's, 3GPP's, and dash cameras'. */
const PLACE_BOXES = ["\xa9xyz", "loci", "gps ", "GPS ", "gps0"];
const MAX_PLACE_BOX = 65_536;

/** A box of this kind somewhere in `bytes`: four letters turn up by chance,
    so the length before them must fit too. */
function hasBox(bytes: Buffer, type: string): boolean {
  const mark = Buffer.from(type, "latin1");
  for (let i = bytes.indexOf(mark, 4); i >= 0; i = bytes.indexOf(mark, i + 4)) {
    const size = bytes.readUInt32BE(i - 4);
    if (size >= 8 && size <= MAX_PLACE_BOX && i - 4 + size <= bytes.length) {
      return true;
    }
  }
  return false;
}

/** EXIF, IPTC, XMP, or a mark of a video's place anywhere in the bytes. */
function marksPlace(bytes: Buffer, work: Work): boolean {
  for (const exif of exifBlocks(bytes, work)) if (exif.place) return true;
  return (
    photoshopPlace(bytes, work) ||
    XMP_PLACE.test(bytes.toString("latin1")) ||
    PLACE_WORDS.some((words) => bytes.includes(words)) ||
    PLACE_BOXES.some((type) => hasBox(bytes, type))
  );
}

/** The same, and whatever a video inside the bytes says. */
const anyPlace = (bytes: Buffer, work: Work): boolean =>
  marksPlace(bytes, work) || videoInside(bytes, work);

/** A PNG text block's words, opened when they are compressed. */
function pngText(kind: string, data: Buffer, work: Work): Buffer {
  const afterZero = (from: number) => data.indexOf(0, from) + 1;
  let at = afterZero(0);
  let packed = kind === "zTXt";
  if (kind === "zTXt") at += 1;
  if (kind === "iTXt") {
    packed = data[at] === 1;
    at = afterZero(afterZero(at + 2));
  }
  if (!packed) return data;
  const text = inflateSync(data.subarray(at), {
    maxOutputLength: MAX_TEXT_BYTES,
  });
  work.opened -= text.length;
  if (work.opened < 0) throw new Error("too much to open");
  return text;
}

function pngPlace(bytes: Buffer, work: Work): boolean {
  let at = 8;
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at);
    const kind = bytes.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (end > bytes.length) return true; // Cut short.
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (kind === "eXIf" && readExif(data, work).place) return true;
    if (/^[itz]TXt$/.test(kind)) {
      // ImageMagick writes a whole EXIF block as text, in hexadecimal.
      if (data.includes("Raw profile type")) return true;
      if (anyPlace(pngText(kind, data, work), work)) return true;
    } else if (kind === "IEND") {
      return anyPlace(bytes.subarray(end), work);
    } else if (kind !== "IDAT" && kind !== "fdAT" && anyPlace(data, work)) {
      return true;
    }
    at = end;
  }
  return false;
}

function webpPlace(bytes: Buffer, work: Work): boolean {
  let at = 12;
  while (at + 8 <= bytes.length) {
    const kind = bytes.toString("latin1", at, at + 4);
    const length = bytes.readUInt32LE(at + 4);
    if (at + 8 + length > bytes.length) return true; // Cut short.
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (kind === "EXIF") {
      const marked = data.toString("latin1", 0, 4) === "Exif";
      if (readExif(marked ? data.subarray(6) : data, work).place) return true;
    }
    if (!/^(VP8 |VP8L|ALPH|ANMF)$/.test(kind) && anyPlace(data, work)) {
      return true;
    }
    at += 8 + length + (length & 1);
  }
  return false;
}

/** The start of an address that holds a file, up to its comma: a picture, or
    any other kind that is written without spaces. */
const PACKED =
  /data:(?:\s*image\/[^,]{0,200}|[\w/+.;=-]{0,200}),|;\s*base64\s*,/gi;

function drawingPlace(bytes: Buffer, work: Work): boolean {
  if (anyPlace(bytes, work)) return true;
  let named = 0;
  const drawing = readDrawing(bytes, (words) => {
    // Browsers leave the ends of lines out of an address.
    for (const _ of words.replace(/[\t\n\r]/g, "").matchAll(PACKED)) named++;
  });
  if ("refused" in drawing) return true;
  // One in a place that nothing shows it from is in the file all the same.
  if (named > drawing.pictures.length) return true;
  return drawing.pictures.some((picture) => {
    const type = typeOf(picture.subarray(0, HEAD_BYTES));
    // A picture of a kind that is not taken by itself is doubt.
    return !type || !/^(jpg|png|gif|webp)$/.test(type)
      ? true
      : placeIn(picture, type, work);
  });
}

function placeIn(bytes: Buffer, type: MediaType, work: Work): boolean {
  if (type === "png") return pngPlace(bytes, work);
  if (type === "webp") return webpPlace(bytes, work);
  if (type === "svg") return drawingPlace(bytes, work);
  return anyPlace(bytes, work);
}

/** Whether a picture, a drawing or a PDF says where it was taken. A HEIC, a
    font and a video are not judged here: null. */
export function saysWhere(bytes: Buffer, type: MediaType): boolean | null {
  if (!/^(jpg|png|webp|gif|svg|pdf)$/.test(type)) return null;
  try {
    return placeIn(bytes, type, freshWork());
  } catch {
    return true; // Damaged, or more work than one file may ask.
  }
}

/* ---- Videos ---- */

/** `length` bytes from `offset`; fewer only at the file's end. */
export type ReadRange = (offset: number, length: number) => Promise<Buffer>;

export interface VideoFacts {
  /** The longest of what the video, its picture and its sound say they are,
      with what a trim cut off left out. */
  seconds: number;
  /** True for a film in fragments, whose length only reading all of it would
      tell: `seconds` is then no more than what it says, and 0 when it says
      nothing, as when it was written while it was recorded. */
  fragments: boolean;
  /** The picture's kind as the file names it: `avc1` is H.264. */
  codec: string;
  width: number;
  height: number;
  hdr: boolean;
  /** True when the file ends before its film does, as after a download that
      broke. Two things hide that: a film that names no length of its own, and
      a film in fragments that ends exactly between two of them. */
  cut: boolean;
  /** Whether it says where it was taken, or may. */
  place: boolean;
  /** Whether it has a track of words. Most are captions, but a drone writes
      its route in one, and which it is stands in the film, which is not
      read. Whoever cannot leave the track out decides: the Studio without
      ffmpeg takes it as doubt. */
  words: boolean;
}

/** Whether one box says where. In a video's description these letters are
    never there by chance, so the length before them is not asked. */
const boxPlace = (type: string, body: Buffer, work: Work): boolean =>
  PLACE_BOXES.includes(type) ||
  (/^(free|skip)$/.test(type) && body.toString("latin1", 0, 4) === "GPS ") ||
  ["\xa9xyz", "loci"].some((mark) => body.includes(mark, 0, "latin1")) ||
  marksPlace(body, work);

/** What a track may be: picture and sound, or words such as captions. */
const KNOWN_TRACK = /^(vide|auxv|pict|soun|text|sbtl|subt|clcp)$/;
const WORDS_TRACK = /^(text|sbtl|subt|clcp)$/;
/** Boxes that only hold other boxes. Every other one is searched whole, but
    `stbl`, whose tables of numbers could spell anything. */
const HOLDS_BOXES = /^(trak|edts|mdia|minf|mvex)$/;

interface Track {
  handler: string;
  codec: string;
  width: number;
  height: number;
  hdr: boolean;
  /** Its own ticks a second, and how many ticks of it there are. */
  scale: number;
  ticks: number;
  /** How much of it is shown, in the movie's ticks; 0: all of it. */
  shown: number;
}

/** What is gathered while `moov` is walked. */
interface Movie {
  /** The movie's ticks a second, and the longest it says it is. */
  scale: number;
  ticks: number;
  fragments: boolean;
  place: boolean;
  tracks: Track[];
  work: Work;
}
const newMovie = (work: Work): Movie => ({
  scale: 0,
  ticks: 0,
  fragments: false,
  place: false,
  tracks: [],
  work,
});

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

const u64 = (body: Buffer, at: number): number =>
  Number(body.readBigUInt64BE(at));

/** `mvhd` and `mdhd`: ticks a second, and how many ticks. */
function lengthOf(body: Buffer): { scale: number; ticks: number } {
  return body[0] === 1
    ? { scale: body.readUInt32BE(20), ticks: u64(body, 24) }
    : { scale: body.readUInt32BE(12), ticks: body.readUInt32BE(16) };
}

/** `elst`: how much of a track is shown, after a trim. 0 is all of it, which
    is also what a piece without a length means. */
function shownOf(body: Buffer): number {
  const wide = body[0] === 1;
  let shown = 0;
  for (let i = 0, count = body.readUInt32BE(4); i < count; i++) {
    const ticks = wide ? u64(body, 8 + i * 20) : body.readUInt32BE(8 + i * 12);
    if (ticks === 0) return 0;
    shown += ticks;
  }
  return shown;
}

/** `stts`: how long all of a track's pictures or sounds take together. */
function ticksOf(body: Buffer): number {
  let ticks = 0;
  for (let i = 0, count = body.readUInt32BE(4); i < count; i++) {
    ticks += body.readUInt32BE(8 + i * 8) * body.readUInt32BE(12 + i * 8);
  }
  return ticks;
}

/** A movie's length by everything that says one. Its own word alone is not
    believed: a file may say one minute and play fourteen. */
function secondsOf({ scale, ticks, tracks }: Movie): number {
  const lengths = [scale > 0 ? ticks / scale : 0];
  for (const track of tracks) {
    if (!/^(vide|soun)$/.test(track.handler)) continue;
    if (track.shown > 0 && scale > 0) lengths.push(track.shown / scale);
    else if (track.scale > 0) lengths.push(track.ticks / track.scale);
  }
  return Math.max(...lengths);
}

function walk(bytes: Buffer, movie: Movie, parent: string): void {
  for (const { type, body } of boxesIn(bytes)) {
    if (--movie.work.boxes < 0) throw new Error("too many boxes");
    if (type === "trak") {
      movie.tracks.push({
        handler: "",
        codec: "",
        width: 0,
        height: 0,
        hdr: false,
        scale: 0,
        ticks: 0,
        shown: 0,
      });
    }
    if (type === "mvex") movie.fragments = true;
    if (HOLDS_BOXES.test(type)) {
      walk(body, movie, type);
      continue;
    }
    const track = movie.tracks.at(-1);
    if (type === "stbl") {
      for (const table of boxesIn(body)) {
        if (!track) continue;
        if (table.type === "stsd") readPicture(table.body, track);
        if (table.type === "stts") {
          track.ticks = Math.max(track.ticks, ticksOf(table.body));
        }
      }
      continue;
    }
    if (type === "mvhd") {
      const length = lengthOf(body);
      movie.scale = length.scale;
      movie.ticks = Math.max(movie.ticks, length.ticks);
    } else if (type === "mehd") {
      const ticks = body[0] === 1 ? u64(body, 4) : body.readUInt32BE(4);
      movie.ticks = Math.max(movie.ticks, ticks);
    } else if (type === "mdhd" && track) {
      const length = lengthOf(body);
      track.scale = length.scale;
      track.ticks = Math.max(track.ticks, length.ticks);
    } else if (type === "elst" && track) {
      track.shown = shownOf(body);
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
    if (boxPlace(type, body, movie.work)) movie.place = true;
  }
}

/** Whether a movie says where, or has a track that may. */
const moviePlace = (movie: Movie): boolean =>
  movie.place || movie.tracks.some(({ handler }) => !KNOWN_TRACK.test(handler));

/** Whether a video inside other bytes says where: each `moov` whose length
    fits is read, and the search goes on after it. */
function videoInside(bytes: Buffer, work: Work): boolean {
  let i = bytes.indexOf("moov", 4);
  while (i >= 0) {
    const end = i - 4 + bytes.readUInt32BE(i - 4);
    let from = i + 4;
    if (end >= from && end <= bytes.length) {
      const movie = newMovie(work);
      walk(bytes.subarray(from, end), movie, "moov"); // Damaged: it throws.
      if (moviePlace(movie)) return true;
      from = end;
    }
    i = bytes.indexOf("moov", from);
  }
  return false;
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
  const movie = newMovie(freshWork());
  let toRead = MAX_BOX_BYTES;
  let film = false;
  let cut = false;
  let at = 0;
  while (at < size) {
    const head = await read(at, 16);
    let length = head.length >= 8 ? head.readUInt32BE(0) : -1;
    const type = head.toString("latin1", 4, 8);
    let start = 8;
    if (length === 1) {
      // Longer than the file when even that number is cut.
      length = head.length === 16 ? Number(head.readBigUInt64BE(8)) : Infinity;
      start = 16;
    }
    if (length === 0) length = size - at; // To the end of the file.
    if (length < start || at + length > size || --movie.work.boxes < 0) {
      movie.place = true; // Not a box: nobody knows what it holds.
      cut = /^(mdat|moof)$/.test(type) && at + length > size;
      break;
    }
    if (type === "mdat") {
      film = true;
    } else {
      toRead -= length;
      if (toRead < 0) {
        movie.place = true;
      } else {
        const body = await read(at + start, length - start);
        try {
          if (type === "moov") walk(body, movie, type);
          else if (boxPlace(type, body, movie.work)) movie.place = true;
        } catch {
          return null; // Damaged where the film is described.
        }
      }
    }
    at += length;
  }
  const picture = movie.tracks.find((track) => track.handler === "vide");
  const seconds = secondsOf(movie);
  if (!picture || !(seconds > 0 || movie.fragments)) return null;
  return {
    seconds,
    fragments: movie.fragments,
    codec: picture.codec,
    width: picture.width,
    height: picture.height,
    hdr: picture.hdr,
    cut: cut || !film,
    place: moviePlace(movie),
    words: movie.tracks.some(({ handler }) => WORDS_TRACK.test(handler)),
  };
}
