/**
 * The 18 made-up files the place check was tried on (24 December 2026), and
 * what a phone adds to them. The four videos are the ones ffmpeg made then.
 */
import { deflateSync } from "node:zlib";
import sharp, { type Sharp } from "sharp";
import { expect, test } from "vitest";
import { pictureSize } from "./media.ts";
import { orientationOf, readVideo, saysWhere } from "./media-place.ts";
import { svg } from "./test-drawings.ts";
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

const FORMATS = [
  ["jpeg", "jpg"],
  ["png", "png"],
  ["webp", "webp"],
] as const;

for (const [format, type] of FORMATS) {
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
    "Exif\0\xff??",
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

test.each([
  'photoshop:City="Paper Lane"',
  "<photoshop:State>Paper</photoshop:State>",
  'photoshop:Country="Paper"',
  "<Iptc4xmpCore:Location>Paper Lane</Iptc4xmpCore:Location>",
  'Iptc4xmpCore:CountryCode="PP"',
  "<Iptc4xmpExt:LocationCreated><rdf:Bag/></Iptc4xmpExt:LocationCreated>",
  "<Iptc4xmpExt:LocationShown><rdf:Bag/></Iptc4xmpExt:LocationShown>",
  'Iptc4xmpExt:Sublocation="Paper Lane"',
  'Iptc4xmpExt:ProvinceState="Paper"',
  'Iptc4xmpExt:WorldRegion="Paper"',
  'xmpDM:shotLocation="Paper Lane"',
  "<dc:coverage>Paper Lane</dc:coverage>",
])("a place in words, as photo programs write it: %s", async (words) => {
  for (const [format, type] of FORMATS) {
    const xmp = XMP.replace(/exif:GPSLat[^/]*/, "");
    const photo = (text: string) =>
      flat
        .clone()
        .withXmp(xmp.replace("</rdf:RDF>", `${text}</rdf:RDF>`))
        .toFormat(format)
        .toBuffer();
    expect(saysWhere(await photo(`<a ${words} />`), type)).toBe(true);
    // A photographer's own address is not where the photo was taken.
    const own = '<a Iptc4xmpCore:CiAdrCity="Paper" dc:title="City Location"/>';
    expect(saysWhere(await photo(own), type)).toBe(false);
  }
  const jpg = await flat.clone().jpeg().toBuffer();
  for (const code of ["utf16le", "utf32"] as const) {
    const wide = Buffer.concat(
      [...words].map((letter) =>
        Buffer.from(code === "utf32" ? `${letter}\0\0\0` : `${letter}\0`),
      ),
    );
    expect(saysWhere(Buffer.concat([jpg, wide]), "jpg")).toBe(true);
  }
});

/** One entry of an IPTC block. */
const iptc = (record: number, kind: number, text: string): Buffer =>
  Buffer.concat([
    Buffer.from([0x1c, record, kind, 0, text.length]),
    Buffer.from(text),
  ]);

test("a place in the older IPTC block", async () => {
  const jpg = await flat.clone().jpeg().toBuffer();
  const photoshop = (block: Buffer, name = "", length = block.length) => {
    const head = Buffer.from(
      `8BIM\x04\x04${String.fromCharCode(name.length)}${name}${name.length % 2 ? "" : "\0"}....`,
      "latin1",
    );
    head.writeUInt32BE(length, head.length - 4);
    return saysWhere(Buffer.concat([jpg, head, block]), "jpg");
  };
  const title = Buffer.concat([iptc(1, 90, "\x1b%G"), iptc(2, 5, "Books")]);
  for (const kind of [26, 27, 90, 92, 95, 100, 101]) {
    const block = Buffer.concat([title, iptc(2, kind, "Paper")]);
    expect(photoshop(block)).toBe(true);
    expect(photoshop(block, "abc")).toBe(true);
    expect(photoshop(Buffer.concat([title, iptc(2, kind, "")]))).toBe(false);
  }
  expect(photoshop(title)).toBe(false);
  expect(photoshop(Buffer.concat([title, Buffer.alloc(1)]))).toBe(false);
  // Damaged: longer than the file, or not made of entries.
  expect(photoshop(title, "", 5000)).toBe(true);
  expect(photoshop(Buffer.from("books"))).toBe(true);
  // By itself in an EXIF block, counted in bytes.
  const inExif = (block: Buffer) => {
    const bytes = exif([[0x83bb, 26]], block);
    bytes.writeUInt32LE(block.length, 6 + 14);
    return saysWhere(bytes, "jpg");
  };
  expect(inExif(iptc(2, 90, "Paper"))).toBe(true);
  expect(inExif(title)).toBe(false);
});

test("a place in any folder of an EXIF block", () => {
  // A folder of one GPS entry (its latitude), and one that points to it.
  const gps = Buffer.from([
    1, 0, 2, 0, 5, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ]);
  const folder = (tag: number, value: number) =>
    exif([[tag, value]]).subarray(6 + 8);
  const start = 26;
  const says = (...blocks: Buffer[]) => saysWhere(Buffer.concat(blocks), "jpg");
  // The next one after the first, where a small copy is described.
  const chained = exif([[0x0112, 1]]);
  chained.writeUInt32LE(start, chained.length - 4);
  expect(says(chained, folder(0x8825, start + 18), gps)).toBe(true);
  expect(says(chained, folder(0x0112, 6))).toBe(false);
  // One inside: the photo's own, other programs', a further picture's.
  for (const tag of [0x8769, 0xa005, 0x014a]) {
    const inside = exif([[tag, start]]);
    inside.writeUInt32LE(1, 6 + 14);
    expect(says(inside, folder(0x8825, start + 18), gps)).toBe(true);
    expect(says(inside, folder(0x0112, 1))).toBe(false);
  }
  // Two further pictures, the place in the second.
  const list = exif([[0x014a, start]]);
  list.writeUInt32LE(2, 6 + 14);
  const at = Buffer.alloc(8);
  at.writeUInt32LE(start + 8, 0);
  at.writeUInt32LE(start + 26, 4);
  const two = [folder(0x0112, 1), folder(0x8825, start + 44), gps];
  expect(says(list, at, ...two)).toBe(true);
  // One that leads back to itself ends.
  const round = exif([[0x0112, 1]]);
  round.writeUInt32LE(8, round.length - 4);
  expect(says(round)).toBe(false);
  // The small copy's direction is not the photo's.
  expect(orientationOf(Buffer.concat([chained, folder(0x0112, 6)]))).toBe(1);
});

test("svg: a pushed drawing is judged with every photo inside it", async () => {
  const photo = flat.clone().withExif(GPS);
  const drawing = (text: string) => saysWhere(Buffer.from(text), "svg");
  const image = (address: string) => drawing(svg(`<image href="${address}"/>`));
  for (const format of ["jpeg", "png", "webp"] as const) {
    const placed = await photo.clone().toFormat(format).toBuffer();
    const clean = await flat.clone().toFormat(format).toBuffer();
    // What it is, not what it is called, decides how it is read.
    const start = "data:image/gif;base64,";
    expect(image(start + clean.toString("base64"))).toBe(false);
    expect(image(start + placed.toString("base64"))).toBe(true);
  }
  const placed = (await photo.jpeg().toBuffer()).toString("base64");
  // Spelled in the ways an older check read past.
  const address = `data:image/jpeg;base64,${placed}`;
  for (const style of [
    `&#x0000075;rl(${address})`,
    `\\75\r\nrl(${address})`,
    `u<!-- -->rl(${address})`,
    `url(data:font/jpeg;base64,${placed})`,
  ]) {
    expect(drawing(svg(`<style>rect{background:${style}}</style>`))).toBe(true);
  }
  // Where nothing shows it, it is in the file all the same.
  expect(drawing(svg(`<g data-original="${address}"/>`))).toBe(true);
  // However its address is spelled, and wherever it is.
  const bytes = Buffer.from(placed, "base64").toString("hex");
  const percent = bytes.replace(/../g, "%$&");
  for (const spelled of [
    `data:image/jpeg,${percent}`,
    `data:,${percent}`,
    `data:image/jpeg;base6&#52;,${placed}`,
    `&#100;ata:im&#10;age/jpeg,${percent}`,
    `DATA: image/jpeg ;base64 ,${placed}`,
  ]) {
    for (const inside of [
      `<image data-original="${spelled}"/>`,
      `<a href="${spelled}"/>`,
      `<metadata>${spelled}</metadata>`,
      `<x:note xmlns:x="urn:x" x:from="${spelled}"/>`,
    ]) {
      expect(drawing(svg(inside)), inside.slice(0, 99)).toBe(true);
    }
  }
  for (const spelled of [
    `data:image/jpeg,${percent}`,
    `data:image/jpeg;base64,${placed}`,
  ]) {
    expect(drawing(svg(`<!--${spelled}--><?a ${spelled}?>`))).toBe(true);
  }
  // Words about data are no address.
  expect(drawing(svg("<text>Our data: books, authors</text>"))).toBe(false);
  // A kind that is not read there, and drawings that would be refused.
  const heic = fixture("sideways.heic").toString("base64");
  expect(image(`data:image/png;base64,${heic}`)).toBe(true);
  expect(drawing(svg("<path"))).toBe(true);
  expect(drawing(svg("<script/>"))).toBe(true);
  expect(drawing(svg("<metadata>exif:GPSLatitude</metadata>"))).toBe(true);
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
  // IPTC blocks inside one another: each runs to the end of the file.
  const nested = 20_000;
  const lists = Buffer.concat(
    Array.from({ length: nested }, (_, i) => {
      const entry = iptc(2, 5, `8BIM\x04\x04\0\0....`);
      entry.writeUInt32BE((nested - 1 - i) * entry.length, entry.length - 4);
      return entry;
    }),
  );
  const started = performance.now();
  expect(saysWhere(lists, "pdf")).toBe(true);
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
    expect(saysWhere(Buffer.from(svg("books")), type)).toBe(false);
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
    cut: false,
    place: false,
    words: false,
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
    const video = withInMovie(track(handler));
    expect(await judge(video)).toBe(false);
    // Which may be a route in words: whoever keeps the track is told.
    const facts = await readVideo(
      async (offset, length) => video.subarray(offset, offset + length),
      video.length,
    );
    expect(facts?.words).toBe(handler !== "soun");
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

test("a film in fragments may not say how long it is", async () => {
  const video = lasting({ mvhd: 0, elst: null, mdhd: 0, stts: 0 });
  expect(await judge(video)).toBeUndefined();
  // Its description says there are fragments, and nothing more.
  const at = video.indexOf("moov") - 4;
  const size = video.readUInt32BE(at);
  const moov = Buffer.concat([video.subarray(at, at + size), box("mvex")]);
  moov.writeUInt32BE(moov.length);
  const open = Buffer.concat([
    video.subarray(0, at),
    moov,
    video.subarray(at + size),
  ]);
  const facts = await readVideo(
    async (offset, length) => open.subarray(offset, offset + length),
    open.length,
  );
  expect(facts).toMatchObject({ seconds: 0, fragments: true, cut: false });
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

test("a film that ends too soon is cut, and doubt in a pushed file", async () => {
  const video = fixture("clean-faststart.mp4");
  const facts = async (bytes: Buffer) =>
    readVideo(
      async (offset, length) => bytes.subarray(offset, offset + length),
      bytes.length,
    );
  const film = video.indexOf("mdat") - 4;
  // In its last byte, in its middle, and in its first numbers.
  for (const end of [video.length - 1, film + 100, film + 8]) {
    const cut = await facts(video.subarray(0, end));
    expect(cut, `${end}`).toMatchObject({ cut: true, place: true });
  }
  // A length in eight bytes, of which some are missing; and no film at all.
  const wide = Buffer.concat([
    video.subarray(0, film),
    Buffer.from("\0\0\0\x01mdat\0\0", "latin1"),
  ]);
  expect(await facts(wide)).toMatchObject({ cut: true, place: true });
  const second = Buffer.concat([video, wide.subarray(film)]);
  expect(await facts(second)).toMatchObject({ cut: true, place: true });
  expect(await facts(video.subarray(0, film))).toMatchObject({ cut: true });
  // In fragments, the description of the next piece is film too.
  const piece = Buffer.concat([video, box("moof", "\0".repeat(99))]);
  expect(await facts(piece)).toMatchObject({ cut: false, place: false });
  expect(await facts(piece.subarray(0, -1))).toMatchObject({ cut: true });
  // Something else after a whole film is not the film.
  const trailer = Buffer.concat([video, Buffer.from("a trailer of its own")]);
  expect(await facts(trailer)).toMatchObject({ cut: false, place: true });
});

test("an EXIF block is found by any filler byte", async () => {
  const placed = await flat.clone().withExif(GPS).jpeg().toBuffer();
  placed[placed.indexOf("Exif\0\0") + 5] = 0xff;
  expect(saysWhere(placed, "jpg")).toBe(true);
});
