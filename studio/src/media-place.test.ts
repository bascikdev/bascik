/**
 * The 18 made-up files the place check was tried on (24 December 2026), and
 * what a phone adds to them. The four videos are the ones ffmpeg made then.
 */
import { deflateSync } from "node:zlib";
import sharp, { type Sharp } from "sharp";
import { expect, test } from "vitest";
import { pictureSize } from "./media.ts";
import { orientationOf, readVideo, saysWhere } from "./media-place.ts";
import {
  box,
  exif,
  fixture,
  lasting,
  track,
  withInMovie,
} from "./test-media.ts";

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

test("jpg: a moving photo, with its video after it, is judged as videos are", async () => {
  const photo = await flat.clone().jpeg().toBuffer();
  const says = (video: Buffer) =>
    saysWhere(Buffer.concat([photo, video]), "jpg");
  expect(says(fixture("clean.mp4"))).toBe(false);
  expect(says(fixture("place-xyz.mp4"))).toBe(true);
  expect(says(fixture("place-phone-key.mp4"))).toBe(true);
  expect(says(withInMovie(track("camm")))).toBe(true);
  // The marks alone, with no description around them.
  expect(says(box("udta", box("\xa9xyz", "+10.3+020.4/")))).toBe(true);
  // The same four letters by chance, as a large photo has them.
  expect(says(Buffer.from("\xff\xff\xffloci moov gps ", "latin1"))).toBe(false);
});

test.each([
  'drone-dji:GpsLatitude="+10.34"',
  'drone-dji:GpsLongtitude="+20.34"',
  "<drone-dji:Longitude>20.34</drone-dji:Longitude>",
  'exif:GPSDestLatitude="10,20.5N"',
  'exif:GPSDestLongitude="10,20.5E"',
  "<exif:GPSAreaInformation>Paper Lane</exif:GPSAreaInformation>",
])("a place in a drone's or an editor's XMP: %s", async (words) => {
  const photo = await flat.clone().jpeg().toBuffer();
  const text = Buffer.from(words);
  expect(saysWhere(Buffer.concat([photo, text]), "jpg")).toBe(true);
  const wide = Buffer.from(words, "utf16le");
  expect(saysWhere(Buffer.concat([photo, wide]), "jpg")).toBe(true);
  expect(await judge(withInMovie(box("uuid", text)))).toBe(true);
});

test("svg: a photo inside a drawing is judged as that photo is", async () => {
  const photo = flat.clone().withExif(GPS);
  const drawing = (inside: string) =>
    saysWhere(Buffer.from(`<svg>${inside}</svg>`), "svg");
  const image = (address: string) => drawing(`<image href="${address}"/>`);
  for (const format of ["jpeg", "png", "webp"] as const) {
    const placed = await photo.clone().toFormat(format).toBuffer();
    const clean = await flat.clone().toFormat(format).toBuffer();
    // What it is, not what it is called, decides how it is read.
    const start = "data:image/gif;base64,";
    expect(image(start + clean.toString("base64"))).toBe(false);
    expect(image(start + placed.toString("base64"))).toBe(true);
  }
  const placed = (await photo.jpeg().toBuffer()).toString("base64");
  // Lines of 76 letters, as drawing programs write them.
  const lines = placed.replace(/.{76}/g, "$&&#10;\n");
  expect(image(`data:image/jpeg;base64,${lines}`)).toBe(true);
  const percent = Buffer.from(placed, "base64")
    .toString("hex")
    .replace(/../g, "%$&");
  expect(image(`data:image/jpeg,${percent}`)).toBe(true);
  // In a style, in two pieces.
  const [a, b] = [placed.slice(0, 40), placed.slice(40)];
  expect(
    drawing(
      `<style>a{fill:url(data:image/jpeg;base64,${a}<!-- -->${b})}</style>`,
    ),
  ).toBe(true);
  // A kind that is not read there, and a drawing that cannot be followed.
  const heic = fixture("sideways.heic").toString("base64");
  expect(image(`data:image/png;base64,${heic}`)).toBe(true);
  expect(drawing('<image href="data:image/png')).toBe(true);
  expect(
    drawing("<style>@font-face{src:url(data:font/woff2;base64,AA)}</style>"),
  ).toBe(false);
});

test("a file made to keep the Studio busy is doubt, and soon", async () => {
  const png = await flat.clone().png().toBuffer();
  // Each entry points at the same long list.
  const entries = Array<[number, number]>(65_535).fill([0x8825, 8]);
  // Many blocks, each a pointer to one long list at the end.
  const blocks = 200_000;
  const size = 26 + 6;
  const shared = Buffer.alloc(2 + 65_535 * 12);
  shared.writeUInt16LE(65_535);
  const many = Buffer.concat([
    ...Array.from({ length: blocks }, (_, i) =>
      exif([[0x8825, (blocks - i) * size - 6]]),
    ),
    shared,
  ]);
  const bomb = Buffer.concat([
    Buffer.from("Title\0\0"),
    deflateSync(Buffer.alloc(900_000, "a")),
  ]);
  const block = pngWith(png, "zTXt", bomb).subarray(33, 33 + 12 + bomb.length);
  const bombs = Buffer.concat([
    png.subarray(0, 33),
    ...Array<Buffer>(3000).fill(block),
    png.subarray(33),
  ]);
  const boxes = withInMovie(Buffer.concat(Array(500_000).fill(box("udta"))));
  const started = performance.now();
  expect(saysWhere(boxes, "pdf")).toBe(true);
  expect(await judge(boxes)).toBeUndefined();
  expect(saysWhere(exif(entries), "pdf")).toBe(true);
  expect(saysWhere(many, "pdf")).toBe(true);
  expect(await judge(withInMovie(box("uuid", many)))).toBe(true);
  expect(saysWhere(bombs, "png")).toBe(true);
  // Without a limit each of the three with EXIF takes tens of seconds or more.
  expect(performance.now() - started).toBeLessThan(5000);
  // Two pointers in one block are no camera's.
  expect(
    saysWhere(
      exif(
        [
          [0x8825, 38],
          [0x8825, 38],
        ],
        Buffer.alloc(2),
      ),
      "jpg",
    ),
  ).toBe(true);
  expect(saysWhere(exif([[0x8825, 26]], Buffer.alloc(2)), "jpg")).toBe(false);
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
    fragments: false,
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

test("a phone's video with a route track says where; captions and sound do not", async () => {
  for (const handler of ["meta", "camm", "tmcd"]) {
    expect(await judge(withInMovie(track(handler)))).toBe(true);
  }
  expect(await judge(withInMovie(box("trak")))).toBe(true);
  for (const handler of ["soun", "sbtl", "subt", "clcp"]) {
    expect(await judge(withInMovie(track(handler)))).toBe(false);
  }
  expect(await judge(withInMovie(box("udta", box("loci", "x"))))).toBe(true);
  expect(await judge(withInMovie(box("loci", "x")))).toBe(true);
  expect(await judge(withInMovie(box("uuid", XMP)))).toBe(true);
});

test("a dash camera's boxes say where; an ordinary free box does not", async () => {
  const video = fixture("clean.mp4");
  // As ExifTool reads them: `free` whose first letters are `GPS `, and a
  // list of them in `gps `.
  const block = box("free", "GPS ", "\x05\x01\0\0");
  expect(await judge(Buffer.concat([video, block]))).toBe(true);
  expect(await judge(withInMovie(block))).toBe(true);
  expect(await judge(withInMovie(box("gps ", "\0".repeat(8))))).toBe(true);
  const maker = box("free", "IsoMedia File Produced with GPAC 0.5.1");
  expect(await judge(Buffer.concat([video, maker]))).toBe(false);
});

test("a video's length is not its own word alone", async () => {
  const seconds = async (bytes: Buffer) =>
    (
      await readVideo(
        async (offset, length) => bytes.subarray(offset, offset + length),
        bytes.length,
      )
    )?.seconds;
  const whole = { mvhd: 840, elst: 840, mdhd: 840, stts: 840 };
  expect(await seconds(lasting(whole))).toBe(840);
  expect(await seconds(lasting({ ...whole, mvhd: 60 }))).toBe(840);
  // With no trim in it, the track's length and its pictures' both count.
  const plain = { mvhd: 60, elst: null, mdhd: 60, stts: 60 };
  expect(await seconds(lasting(plain))).toBe(60);
  expect(await seconds(lasting({ ...plain, mdhd: 840 }))).toBe(840);
  expect(await seconds(lasting({ ...plain, stts: 840 }))).toBe(840);
  // A piece without a length is all of it.
  expect(await seconds(lasting({ ...whole, mvhd: 60, elst: 0 }))).toBe(840);
  // A clip honestly trimmed on a phone keeps its longer track.
  expect(await seconds(lasting({ ...whole, mvhd: 60, elst: 60 }))).toBe(60);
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
