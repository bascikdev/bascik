/**
 * A photo written out without its notes, for a computer that has no `sharp`
 * to save it afresh. Nothing is looked for and taken out: what is listed
 * here is written into a new file, and the rest is not.
 *
 * | Kept                    | How                                            |
 * | ----------------------- | ---------------------------------------------- |
 * | The picture, all frames | its parts as they are, by the name each has    |
 * | Its color               | the numbers of its color profile, no words     |
 * | Its direction           | one number, in an EXIF block of our own        |
 *
 * So a place, a name, a date, a comment, a small picture of the picture, a
 * second one after it or a phone's short film with it are not in ours.
 *
 * Null when the file is damaged: a part that is missing, longer than the
 * file, or not where it belongs, and a file that stops before its end mark.
 * The pixels are not opened, so damage or words inside them are not seen.
 */
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { exifOrientation, orientationOf } from "./media-place.ts";
import type { MediaType } from "./media.ts";

const latin1 = (text: string): Buffer => Buffer.from(text, "latin1");
const nameAt = (bytes: Buffer, at: number): string =>
  bytes.toString("latin1", at, at + 4);

/** Thrown where a file is not whole, and never past `plainPhoto`. */
const damaged = (): never => {
  throw new Error("damaged");
};

/** `length` bytes from `at`, all of them. */
const take = (bytes: Buffer, at: number, length: number): Buffer =>
  length >= 0 && at + length <= bytes.length
    ? bytes.subarray(at, at + length)
    : damaged();

export function plainPhoto(bytes: Buffer, type: MediaType): Buffer | null {
  try {
    if (type === "jpg") return plainJpg(bytes);
    if (type === "png") return plainPng(bytes);
    if (type === "webp") return plainWebp(bytes);
    if (type === "gif") return plainGif(bytes);
    return null;
  } catch {
    return null; // `damaged`, or a read past the end.
  }
}

/** An EXIF block that says which way is up and nothing more. */
const direction = (orientation: number): Buffer =>
  latin1(
    `II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0${String.fromCharCode(orientation)}\0\0\0\0\0\0\0`,
  );

/** Whether a PNG moves. `sharp` opens such a one as a single still. */
export function pngMoves(png: Buffer): boolean {
  // How many frames it has stands before the picture. By the parts and not by
  // the letters, which a note may hold as well.
  for (let at = 8; at + 12 <= png.length; at += 12 + png.readUInt32BE(at)) {
    const kind = nameAt(png, at + 4);
    if (kind === "IDAT") return false;
    if (kind === "acTL") return png.readUInt32BE(at + 8) > 1;
  }
  return false;
}

/* ---- Color ---- */

/** What turns a file's numbers into colors, and the forms it is written in.
    A profile's other parts are words: its name, its maker, its copyright. */
const COLOR_PARTS = /^([rgb]XYZ|[wb]tpt|[rgbk]TRC|chad|cicp|A2B[012])$/;
const COLOR_FORMS = /^(XYZ |curv|para|sf32|cicp|mft[12]|mAB )$/;
/** The largest in use, for printing presses, have about 3 MB. */
const MAX_PROFILE_BYTES = 5_000_000;

/** A color profile with its numbers alone, or null when it is damaged:
    browsers show such a photo without it. */
function plainProfile(profile: Buffer): Buffer | null {
  try {
    if (nameAt(profile, 36) !== "acsp") return null;
    const kept: { name: string; at: number; part: Buffer }[] = [];
    const count = profile.readUInt32BE(128);
    // Real ones have about 20 parts.
    if (count > 200) return null;
    for (let i = 0; i < count; i++) {
      const entry = 132 + i * 12;
      const name = nameAt(profile, entry);
      const at = profile.readUInt32BE(entry + 4);
      const part = take(profile, at, profile.readUInt32BE(entry + 8));
      if (!COLOR_PARTS.test(name) || !COLOR_FORMS.test(nameAt(part, 0))) {
        continue;
      }
      if (!kept.some((each) => each.name === name)) {
        kept.push({ name, at, part });
      }
    }
    const head = Buffer.alloc(132 + kept.length * 12);
    // Version, use, color space; then its mark; then intent and white.
    for (const [from, to] of [
      [8, 24],
      [36, 40],
      [64, 80],
    ] as const) {
      profile.copy(head, from, from, to);
    }
    head.writeUInt32BE(kept.length, 128);
    const parts: Buffer[] = [head];
    let size = head.length;
    // Red, green and blue often share one curve; it stays one.
    const places = new Map<string, number>();
    for (const [i, { name, at, part }] of kept.entries()) {
      const which = `${at} ${part.length}`;
      let place = places.get(which);
      if (place === undefined) {
        place = size;
        places.set(which, place);
        parts.push(part, Buffer.alloc(-part.length & 3));
        size += part.length + (-part.length & 3);
        // Parts that lie over one another in a small file.
        if (size > MAX_PROFILE_BYTES) return null;
      }
      head.write(name, 132 + i * 12, "latin1");
      head.writeUInt32BE(place, 136 + i * 12);
      head.writeUInt32BE(part.length, 140 + i * 12);
    }
    head.writeUInt32BE(size, 0);
    return Buffer.concat(parts);
  } catch {
    return null;
  }
}

/* ---- JPG ---- */

const JFIF = latin1("JFIF\0\x01\x01\0\0\x01\0\x01\0\0");
const PROFILE = "ICC_PROFILE\0";
/** The most of a profile in one segment; a larger one goes on in the next. */
const PROFILE_PIECE = 65_519;

const segment = (marker: number, data: Buffer): Buffer => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};

/** Where a scan that starts at `at` ends: at the next mark that is not a
    part of it (a zero after 0xff, or one of its restarts). */
function scanEnd(bytes: Buffer, at: number): number {
  for (let i = bytes.indexOf(0xff, at); i >= 0; i = bytes.indexOf(0xff, i)) {
    const next = bytes[i + 1];
    if (next === undefined) break;
    if (next !== 0xff && next !== 0 && !(next >= 0xd0 && next <= 0xd7)) {
      return i;
    }
    i += next === 0xff ? 1 : 2;
  }
  return damaged();
}

function plainJpg(bytes: Buffer): Buffer {
  const head: Buffer[] = [];
  const picture: Buffer[] = [];
  const profile: Buffer[] = [];
  let orientation: number | null = null;
  let frames = 0;
  let scans = 0;
  let at = 2;
  for (;;) {
    if (bytes[at] !== 0xff) return damaged();
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1; // Marks may have more of these before them.
      continue;
    }
    if (marker === 0xd9) break; // The end; what comes after is not ours.
    if (marker === undefined) return damaged();
    const length = bytes.readUInt16BE(at + 2);
    const data = take(bytes, at + 4, length - 2);
    at += 2 + length;
    const starts = (words: string) =>
      data.toString("latin1", 0, words.length) === words;
    if (marker === 0xda) {
      const end = scanEnd(bytes, at);
      picture.push(segment(marker, data), bytes.subarray(at, end));
      if (frames !== 1) return damaged();
      scans += 1;
      at = end;
    } else if (/^(c[0-7]|c[9a-f]|d[bcd])$/.test(marker.toString(16))) {
      // The frame, its tables and its restarts.
      if (![0xc4, 0xcc, 0xdb, 0xdc, 0xdd].includes(marker)) frames += 1;
      picture.push(segment(marker, data));
    } else if (marker === 0xe0 && starts("JFIF\0")) {
      head[0] = segment(marker, JFIF);
    } else if (marker === 0xee && starts("Adobe")) {
      // Its last number says how the colors are packed.
      const packed = Buffer.from([data.readUInt8(11)]);
      head[1] = segment(
        marker,
        Buffer.concat([latin1("Adobe\0\x64\0\0\0\0"), packed]),
      );
    } else if (marker === 0xe1 && starts("Exif\0")) {
      orientation ??= orientationOf(data);
    } else if (marker === 0xe2 && starts(PROFILE)) {
      profile[data.readUInt8(PROFILE.length)] = data.subarray(
        PROFILE.length + 2,
      );
    }
  }
  if (scans === 0) return damaged();
  if (orientation !== null && orientation !== 1) {
    head[2] = segment(
      0xe1,
      Buffer.concat([latin1("Exif\0\0"), direction(orientation)]),
    );
  }
  const color = plainProfile(Buffer.concat(profile.filter(Boolean)));
  const pieces = Math.ceil((color?.length ?? 0) / PROFILE_PIECE);
  for (let i = 0; color && i < pieces; i++) {
    const piece = color.subarray(i * PROFILE_PIECE, (i + 1) * PROFILE_PIECE);
    const count = Buffer.from([i + 1, pieces]);
    head[3 + i] = segment(0xe2, Buffer.concat([latin1(PROFILE), count, piece]));
  }
  return Buffer.concat([
    latin1("\xff\xd8"),
    ...head.filter(Boolean),
    ...picture,
    latin1("\xff\xd9"),
  ]);
}

/* ---- PNG ---- */

/** The parts that are kept, and the lengths each may have: the picture, what
    is seen through it, its frames, and its color as numbers. */
const PNG_PARTS: Record<string, [least: number, most: number]> = {
  IHDR: [13, 13],
  PLTE: [3, 768],
  IDAT: [0, Infinity],
  IEND: [0, 0],
  tRNS: [1, 256],
  acTL: [8, 8],
  fcTL: [26, 26],
  fdAT: [4, Infinity],
  gAMA: [4, 4],
  cHRM: [32, 32],
  sRGB: [1, 1],
  cICP: [4, 4],
  mDCV: [24, 24],
  cLLI: [8, 8],
};

function pngPart(kind: string, data: Buffer): Buffer {
  const part = Buffer.alloc(12 + data.length);
  part.writeUInt32BE(data.length);
  part.write(kind, 4, "latin1");
  data.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, -4)), 8 + data.length);
  return part;
}

/** A PNG's color profile: its name, a zero for how it is packed, itself. */
function pngProfile(data: Buffer): Buffer[] {
  try {
    const open = inflateSync(data.subarray(data.indexOf(0) + 2), {
      maxOutputLength: MAX_PROFILE_BYTES,
    });
    const color = plainProfile(open);
    if (!color) return [];
    return [
      pngPart("iCCP", Buffer.concat([latin1("color\0\0"), deflateSync(color)])),
    ];
  } catch {
    return []; // Damaged: browsers show the photo without it.
  }
}

function plainPng(bytes: Buffer): Buffer {
  const parts: Buffer[] = [];
  let color: Buffer[] | null = null;
  let orientation: number | null = null;
  let pixels = false;
  for (let at = 8; ;) {
    const length = bytes.readUInt32BE(at);
    const kind = nameAt(bytes, at + 4);
    const data = take(bytes, at + 8, length);
    const sum = bytes.readUInt32BE(at + 8 + length);
    const whole = crc32(bytes.subarray(at + 4, at + 8 + length)) === sum;
    at += 12 + length;
    if ((parts.length === 0) !== (kind === "IHDR")) return damaged();
    const lengths = PNG_PARTS[kind];
    if (lengths) {
      if (!whole || length < lengths[0] || length > lengths[1]) {
        return damaged();
      }
      parts.push(pngPart(kind, data));
      if (kind === "IDAT") pixels = true;
      if (kind === "IEND") break; // What comes after is not ours.
    } else if (kind === "iCCP") {
      // Only one is allowed. To open every one could take without end.
      if (!color) parts.push(...(color = pngProfile(data)));
    } else if (kind === "eXIf") {
      orientation ??= exifOrientation(data);
    }
  }
  if (!pixels) return damaged();
  if (orientation !== null && orientation !== 1) {
    parts.splice(1, 0, pngPart("eXIf", direction(orientation)));
  }
  return Buffer.concat([bytes.subarray(0, 8), ...parts]);
}

/* ---- WebP ---- */

const webpPart = (kind: string, data: Buffer): Buffer => {
  const head = latin1(`${kind}\0\0\0\0`);
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
};

/** The parts one after another, in the file or in one of its frames. */
function* webpParts(bytes: Buffer): Generator<[string, Buffer]> {
  for (let at = 0; at < bytes.length;) {
    const length = bytes.readUInt32LE(at + 4);
    yield [nameAt(bytes, at), take(bytes, at + 8, length)];
    at += 8 + length + (length & 1);
  }
}

const WEBP_PICTURE = /^(VP8 |VP8L|ALPH)$/;
const HAS = { profile: 0x20, direction: 0x08, words: 0x04 };

function plainWebp(bytes: Buffer): Buffer {
  const parts: Buffer[] = [];
  let about: Buffer | null = null;
  let color: Buffer | null = null;
  let orientation: number | null = null;
  let pictures = 0;
  // What comes after the length the file gives itself is not ours.
  for (const [kind, data] of webpParts(
    take(bytes, 12, bytes.readUInt32LE(4) - 4),
  )) {
    if (WEBP_PICTURE.test(kind)) {
      parts.push(webpPart(kind, data));
      if (kind !== "ALPH") pictures += 1;
    } else if (kind === "ANIM") {
      parts.push(webpPart(kind, take(data, 0, 6)));
    } else if (kind === "ANMF") {
      const frame = [take(data, 0, 16)];
      for (const [inside, picture] of webpParts(data.subarray(16))) {
        if (WEBP_PICTURE.test(inside)) frame.push(webpPart(inside, picture));
      }
      parts.push(webpPart(kind, Buffer.concat(frame)));
      if (frame.length > 1) pictures += 1;
    } else if (kind === "VP8X") {
      about ??= Buffer.from(take(data, 0, 10));
    } else if (kind === "ICCP") {
      color ??= plainProfile(data);
    } else if (kind === "EXIF") {
      const marked = nameAt(data, 0) === "Exif";
      orientation ??= exifOrientation(marked ? data.subarray(6) : data);
    }
  }
  if (pictures === 0) return damaged();
  // Without this part a file has one picture and nothing else.
  if (about) {
    about[0]! &= ~(HAS.profile | HAS.direction | HAS.words);
    about.fill(0, 1, 4);
    if (color) {
      about[0]! |= HAS.profile;
      parts.unshift(webpPart("ICCP", color));
    }
    if (orientation !== null && orientation !== 1) {
      about[0]! |= HAS.direction;
      parts.push(webpPart("EXIF", direction(orientation)));
    }
    parts.unshift(webpPart("VP8X", about));
  }
  return webpPart("RIFF", Buffer.concat([latin1("WEBP"), ...parts]));
}

/* ---- GIF ---- */

function plainGif(bytes: Buffer): Buffer {
  /** The end of the small blocks from `at`: each its length, then as many
      bytes; a zero ends them. */
  const blocksEnd = (at: number): number => {
    while (bytes[at] !== 0) at += 1 + (bytes[at] ?? damaged());
    return at + 1;
  };
  /** How many bytes a list of colors has, by the byte that announces it. */
  const colors = (packed: number): number =>
    packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0;
  const parts = [take(bytes, 0, 13 + colors(bytes.readUInt8(10)))];
  let at = parts[0]!.length;
  /** How the next picture is shown: for how long, and what is clear. */
  let shown: Buffer | null = null;
  let pictures = 0;
  while (bytes[at] !== 0x3b) {
    const kind = bytes.readUInt16BE(at);
    if (kind >> 8 === 0x2c) {
      const start = at;
      at = blocksEnd(at + 11 + colors(bytes.readUInt8(at + 9)));
      if (shown) parts.push(shown);
      parts.push(take(bytes, start, at - start));
      shown = null;
      pictures += 1;
    } else if (kind >> 8 === 0x21) {
      const start = at;
      at = blocksEnd(at + 2);
      if (kind === 0x21f9) {
        if (at - start !== 8) return damaged();
        shown = take(bytes, start, 8);
      }
      // How often it plays again.
      if (
        bytes.toString("latin1", start + 2, start + 16) ===
        "\x0bNETSCAPE2.0\x03\x01"
      ) {
        parts.push(take(bytes, start, 18), Buffer.alloc(1));
      }
    } else return damaged();
  }
  if (pictures === 0) return damaged();
  return Buffer.concat([...parts, latin1(";")]);
}
