/**
 * The 18 made-up files the place check was tried on (24 December 2026), and
 * what a phone adds to them. The four videos are the ones ffmpeg made then.
 */
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import sharp, { type Sharp } from "sharp";
import { expect, test } from "vitest";
import { pictureSize } from "./media.ts";
import { orientationOf, readVideo, saysWhere } from "./media-place.ts";

const fixture = (name: string): Buffer =>
  readFileSync(new URL(`./media-fixtures/${name}`, import.meta.url));

const flat = sharp({
  create: { width: 320, height: 240, channels: 3, background: "#8a4" },
});
const GPS = {
  IFD0: { Artist: "Made Up" },
  IFD3: {
    GPSLatitudeRef: "N",
    GPSLatitude: "10/1 20/1 30/1",
    GPSLongitudeRef: "E",
    GPSLongitude: "10/1 20/1 30/1",
  },
};
const XMP =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="10,20.5N" exif:GPSLongitude="10,20.5E"/></rdf:RDF></x:xmpmeta>';

const judge = async (bytes: Buffer, reads: number[] = []) =>
  (
    await readVideo(async (offset, length) => {
      reads.push(length);
      return bytes.subarray(offset, offset + length);
    }, bytes.length)
  )?.place;

for (const [format, type] of [
  ["jpeg", "jpg"],
  ["png", "png"],
  ["webp", "webp"],
] as const) {
  test(`${type}: clean, EXIF without a place, EXIF with one, XMP with one`, async () => {
    const make = (photo: Sharp) => photo.toFormat(format).toBuffer();
    const clean = await make(flat.clone());
    expect(saysWhere(clean, type)).toBe(false);
    expect(
      saysWhere(await make(flat.clone().withExif({ IFD0: GPS.IFD0 })), type),
    ).toBe(false);
    const placed = await make(flat.clone().withExif(GPS));
    expect(saysWhere(placed, type)).toBe(true);
    expect(saysWhere(await make(flat.clone().withXmp(XMP)), type)).toBe(true);
    expect(pictureSize(clean, type)).toEqual({ width: 320, height: 240 });
  });
}

test("jpg: a place in a second picture inside the file, and a damaged block", async () => {
  const clean = await flat.clone().jpeg().toBuffer();
  const placed = await flat.clone().withExif(GPS).jpeg().toBuffer();
  expect(saysWhere(Buffer.concat([clean, placed]), "jpg")).toBe(true);
  for (const damage of [
    "Exif\0\0",
    "Exif\0\0II*\0\xff\xff\xff\x7f",
    "Exif\0\0??",
  ]) {
    expect(
      saysWhere(Buffer.concat([clean, Buffer.from(damage, "latin1")]), "jpg"),
    ).toBe(true);
  }
});

test("jpg: turned as its mark says", async () => {
  const side = await flat
    .clone()
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  expect(orientationOf(side)).toBe(6);
  expect(pictureSize(side, "jpg")).toEqual({ width: 240, height: 320 });
});

/** A PNG with one more block after its header. */
function pngWith(png: Buffer, kind: string, data: Buffer): Buffer {
  const block = Buffer.alloc(12 + data.length);
  block.writeUInt32BE(data.length);
  block.write(kind, 4, "latin1");
  data.copy(block, 8);
  return Buffer.concat([png.subarray(0, 33), block, png.subarray(33)]);
}

test("png: a place in compressed text, in text cut short, as hexadecimal, after the end", async () => {
  const png = await flat.clone().png().toBuffer();
  const packed = (text: string) => deflateSync(Buffer.from(text));
  const words = (key: string, body: Buffer) =>
    Buffer.concat([Buffer.from(key, "latin1"), body]);
  const itxt = "XML:com.adobe.xmp\0\x01\0\0\0";
  for (const [kind, data] of [
    ["iTXt", words(itxt, packed(XMP))],
    ["zTXt", words("XMP\0\0", packed(XMP))],
    ["tEXt", words("XMP\0", Buffer.from(XMP))],
    ["iTXt", words(itxt, packed(XMP).subarray(0, 20))],
    ["zTXt", words("Raw profile type exif\0\0", packed("00"))],
    ["zTXt", words("Bomb\0\0", packed("a".repeat(2_000_000)))],
    ["caBX", Buffer.from('{"exif:GPSLatitude":"10,20.5N"}')],
  ] as const) {
    expect(saysWhere(pngWith(png, kind, data), "png")).toBe(true);
  }
  expect(
    saysWhere(pngWith(png, "zTXt", words("Title\0\0", packed("Books"))), "png"),
  ).toBe(false);
  expect(saysWhere(Buffer.concat([png, Buffer.from(XMP)]), "png")).toBe(true);
  expect(saysWhere(png.subarray(0, png.length - 20), "png")).toBe(true);
});

test("xmp in UTF-16, a GIF, a drawing and a PDF are read; HEIC and fonts are not judged", () => {
  expect(saysWhere(Buffer.from(XMP, "utf16le"), "jpg")).toBe(true);
  for (const type of ["gif", "svg", "pdf"] as const) {
    expect(saysWhere(Buffer.from(XMP), type)).toBe(true);
    expect(saysWhere(Buffer.from("books"), type)).toBe(false);
  }
  expect(saysWhere(Buffer.alloc(0), "heic")).toBeNull();
  expect(saysWhere(Buffer.from(XMP), "woff2")).toBeNull();
});

test.each([
  ["clean.mp4", false],
  ["clean-faststart.mp4", false],
  ["place-xyz.mp4", true],
  ["place-phone-key.mp4", true],
  ["phone-hdr-sideways.mov", true],
])("%s: says where %s", async (name, says) => {
  expect(await judge(fixture(name))).toBe(says);
});

test("what a video says of itself", async () => {
  const facts = async (name: string) => {
    const bytes = fixture(name);
    return readVideo(
      async (offset, length) => bytes.subarray(offset, offset + length),
      bytes.length,
    );
  };
  expect(await facts("clean.mp4")).toEqual({
    seconds: 1,
    codec: "avc1",
    width: 160,
    height: 120,
    hdr: false,
    place: false,
  });
  // Stored on its side, 320 by 180.
  expect(await facts("phone-hdr-sideways.mov")).toMatchObject({
    codec: "hvc1",
    width: 180,
    height: 320,
    hdr: true,
  });
});

const box = (type: string, ...inside: (Buffer | string)[]): Buffer => {
  const body = Buffer.concat(
    inside.map((each) =>
      typeof each === "string" ? Buffer.from(each, "latin1") : each,
    ),
  );
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
};
/** The clean video with one more box at the end of its description. */
function withInMovie(extra: Buffer): Buffer {
  const video = fixture("clean.mp4");
  const at = video.indexOf("moov") - 4;
  const size = video.readUInt32BE(at);
  const moov = Buffer.concat([video.subarray(at, at + size), extra]);
  moov.writeUInt32BE(moov.length);
  return Buffer.concat([
    video.subarray(0, at),
    moov,
    video.subarray(at + size),
  ]);
}
const track = (handler: string): Buffer =>
  box(
    "trak",
    box("mdia", box("hdlr", "\0".repeat(8), handler, "\0".repeat(12))),
  );

test("a phone's video with a route track says where; captions and sound do not", async () => {
  for (const handler of ["meta", "camm", "tmcd"]) {
    expect(await judge(withInMovie(track(handler)))).toBe(true);
  }
  expect(await judge(withInMovie(box("trak")))).toBe(true);
  for (const handler of ["soun", "sbtl", "subt", "clcp"]) {
    expect(await judge(withInMovie(track(handler)))).toBe(false);
  }
  expect(await judge(withInMovie(box("udta", box("loci", "x"))))).toBe(true);
  expect(await judge(withInMovie(box("uuid", XMP)))).toBe(true);
});

test("what is not a box, or is too large to look into, is doubt", async () => {
  const video = fixture("clean.mp4");
  expect(
    await judge(Buffer.concat([video, Buffer.from("a trailer of its own")])),
  ).toBe(true);
  expect(await judge(Buffer.concat([video, box("uuid", XMP)]))).toBe(true);
  expect(await judge(Buffer.concat([video, box("free", "\0\0\0")]))).toBe(
    false,
  );
});

test("a video with no description, a damaged one, or no picture cannot be read", async () => {
  const video = fixture("clean.mp4");
  const at = video.indexOf("moov");
  const damaged = Buffer.from(video);
  damaged.writeUInt32BE(0xffff, at + 4); // Its first box is too long.
  const silent = Buffer.from(video);
  silent.write("soun", silent.indexOf("vide", at), "latin1");
  for (const bytes of [
    video.subarray(0, at - 4),
    damaged,
    silent,
    Buffer.alloc(0),
  ]) {
    expect(await judge(bytes)).toBeUndefined();
  }
});

test("the film itself is never read: a 2 GB video needs a few small reads", async () => {
  const video = fixture("clean-faststart.mp4");
  const film = video.indexOf("mdat") - 4;
  const size = 2_000_000_000;
  const head = Buffer.from(video.subarray(0, film + 8));
  head.writeUInt32BE(size - film, film);
  const reads: number[] = [];
  const facts = await readVideo(async (offset, length) => {
    reads.push(length);
    return head.subarray(offset, offset + length);
  }, size);
  expect(facts?.place).toBe(false);
  expect(reads.reduce((sum, each) => sum + each)).toBeLessThan(10_000);
  // A description too large to hold is doubt, never memory.
  head.write("uuid", film + 4, "latin1");
  reads.length = 0;
  expect(
    (
      await readVideo(async (offset, length) => {
        reads.push(length);
        return head.subarray(offset, offset + length);
      }, size)
    )?.place,
  ).toBe(true);
  expect(Math.max(...reads)).toBeLessThan(10_000);
});

test("a store that fails while a video is read is not called a bad video", async () => {
  await expect(
    readVideo(() => Promise.reject(new Error("store")), 100),
  ).rejects.toThrow("store");
});
