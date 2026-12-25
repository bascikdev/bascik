/**
 * A photo without its notes: the same pixels in the same color and the same
 * way up, none of the words, and nothing at all of a file that is cut short.
 */
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { expect, test } from "vitest";
import { pictureSize, type MediaType } from "./media.ts";
import { plainPhoto, pngMoves } from "./media-plain.ts";
import { saysWhere } from "./media-place.ts";
import { fixture } from "./test-media.ts";

/** Hidden in every place below, and looked for in what comes out. */
const NOTE = "Paper Lane";
const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:City="${NOTE}"/></rdf:RDF></x:xmpmeta>`;

/** Colors that a lost profile or a wrong turn would change. */
const SIZE = { width: 60, height: 40 };
const pixels = Buffer.from(
  Array.from({ length: SIZE.width * SIZE.height }, (_, i) => [
    (i % SIZE.width) * 4,
    Math.floor(i / SIZE.width) * 6,
    200,
  ]).flat(),
);
const colorful = () =>
  sharp(pixels, { raw: { ...SIZE, channels: 3 } })
    .withIccProfile("p3")
    .withExif({ IFD0: { Artist: NOTE }, IFD3: { GPSLatitudeRef: "N" } })
    .withXmp(XMP);
const FORMATS = [
  ["jpeg", "jpg"],
  ["png", "png"],
  ["webp", "webp"],
] as const;

/** As it is seen: upright, in the web's colors. */
const seen = (bytes: Buffer) =>
  sharp(bytes, { animated: true, failOn: "warning" })
    .autoOrient()
    .toColourspace("srgb")
    .raw()
    .toBuffer();

const plain = (bytes: Buffer, type: MediaType): Buffer => {
  const ours = plainPhoto(bytes, type);
  expect(ours).not.toBeNull();
  expect(ours!.includes(NOTE)).toBe(false);
  expect(saysWhere(ours!, type)).toBe(false);
  // What is plain already stays as it is.
  expect(plainPhoto(ours!, type)).toEqual(ours);
  return ours!;
};

/** Nothing of it is taken, wherever it stops. */
const cutIsNull = (bytes: Buffer, type: MediaType): void => {
  for (let end = 0; end < bytes.length; end++) {
    expect(plainPhoto(bytes.subarray(0, end), type), `${end}`).toBeNull();
  }
};

/** A profile whose name for itself is a note. */
async function namedProfile(): Promise<Buffer> {
  const { icc } = await sharp(await colorful().png().toBuffer()).metadata();
  for (let entry = 132; ; entry += 12) {
    if (icc!.toString("latin1", entry, entry + 4) !== "desc") continue;
    icc!.write(NOTE, icc!.readUInt32BE(entry + 4) + 12, "latin1");
    return icc!;
  }
}

for (const [format, type] of FORMATS) {
  test(`${type}: the picture, its color and its direction, and no more`, async () => {
    const photo = await colorful()
      .withMetadata({ orientation: 6, icc: "p3" })
      .withXmp(XMP)
      .toFormat(format)
      .toBuffer();
    expect((await sharp(photo).metadata()).orientation).toBe(6);
    expect(photo.includes(NOTE)).toBe(true);
    const ours = plain(photo, type);
    const about = await sharp(ours).metadata();
    expect([about.xmp, about.orientation, about.hasProfile]).toEqual([
      undefined,
      6,
      true,
    ]);
    expect(await seen(ours)).toEqual(await seen(photo));
    // The profile does something: without it the colors are others.
    const without = sharp(photo, { ignoreIcc: true }).autoOrient();
    expect(await seen(photo)).not.toEqual(await without.raw().toBuffer());
    // Browsers turn a JPG and a PNG by their mark, and Chromium no WebP.
    expect(pictureSize(ours, type)).toEqual(
      type === "webp" ? SIZE : { width: SIZE.height, height: SIZE.width },
    );
    // One that asks for no turn has no EXIF at all.
    const upright = plain(await colorful().toFormat(format).toBuffer(), type);
    expect((await sharp(upright).metadata()).exif).toBeUndefined();
    cutIsNull(photo, type);
  });
}

const segment = (marker: number, data: Buffer): Buffer => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};
const pngPart = (kind: string, data: Buffer): Buffer => {
  const named = Buffer.concat([Buffer.from(kind), data]);
  const part = Buffer.alloc(4);
  part.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(named));
  return Buffer.concat([part, named, sum]);
};

test("jpg: notes in every segment, a second picture and a film after it", async () => {
  for (const options of [{}, { progressive: true }]) {
    const photo = await colorful().jpeg(options).toBuffer();
    const profile = await namedProfile();
    const jfif = Buffer.concat([
      Buffer.from("JFIF\0\x01\x02\0\0\x01\0\x01\x02\x02", "latin1"),
      Buffer.from(`${NOTE}..`), // A small picture of the picture: 2 by 2.
    ]);
    const extra = [
      segment(0xe0, jfif),
      segment(0xe0, Buffer.from(`JFXX\0${NOTE}`)),
      segment(0xe2, Buffer.from(`MPF\0${NOTE}`)),
      segment(0xed, Buffer.from(`Photoshop 3.0\0${NOTE}`)),
      segment(0xfe, Buffer.from(NOTE)),
      Buffer.from([0xff, 0xff]), // Marks may have more of these before them.
    ];
    const full = Buffer.concat([
      photo.subarray(0, 2),
      ...extra,
      photo.subarray(2),
      photo,
      fixture("place-xyz.mp4"),
    ]);
    const ours = plain(full, "jpg");
    expect(await seen(ours)).toEqual(await seen(photo));
    expect(ours.length).toBeLessThan(photo.length + 50);
    // The profile's own words, in a profile of two pieces.
    const pieces = [profile.subarray(0, 300), profile.subarray(300)].map(
      (piece, i) =>
        segment(
          0xe2,
          Buffer.concat([
            Buffer.from(`ICC_PROFILE\0${String.fromCharCode(i + 1)}\x02`),
            piece,
          ]),
        ),
    );
    const bare = await sharp(pixels, { raw: { ...SIZE, channels: 3 } })
      .jpeg(options)
      .toBuffer();
    const named = Buffer.concat([
      bare.subarray(0, 2),
      pieces[1]!, // In any order.
      pieces[0]!,
      bare.subarray(2),
    ]);
    expect(named.includes(NOTE)).toBe(true);
    const still = await sharp(plain(named, "jpg")).metadata();
    expect(still.hasProfile).toBe(true);
    expect(await seen(plain(named, "jpg"))).toEqual(await seen(named));
  }
});

test("jpg: ink colors, which only Adobe's mark and the profile explain", async () => {
  const photo = await sharp(pixels, { raw: { ...SIZE, channels: 3 } })
    .toColourspace("cmyk")
    .withIccProfile("cmyk")
    .jpeg()
    .toBuffer();
  const ours = plain(photo, "jpg");
  expect((await sharp(ours).metadata()).space).toBe("cmyk");
  expect(await seen(ours)).toEqual(await seen(photo));
});

test("jpg: a restart in the picture is a part of it", async () => {
  const photo = await colorful().jpeg().toBuffer();
  const end = photo.length - 2;
  const restarts = Buffer.concat([
    photo.subarray(0, end),
    Buffer.from([0xff, 0xd0, 0xff, 0x00, 0x12, 0xff, 0xd7, 0x34]),
    photo.subarray(end),
  ]);
  const ours = plain(restarts, "jpg");
  expect(ours.subarray(-10)).toEqual(restarts.subarray(-10));
});

test("png: words in every form, after the end, and in a part of its own", async () => {
  const photo = await colorful().png({ palette: true }).toBuffer();
  const icc = Buffer.concat([
    Buffer.from(`${NOTE}\0\0`),
    deflateSync(await namedProfile()),
  ]);
  const extra = [
    pngPart("tEXt", Buffer.from(`City\0${NOTE}`)),
    pngPart("tIME", Buffer.alloc(7)),
    pngPart("caBX", Buffer.from(NOTE)),
    pngPart("zTXt", Buffer.from(NOTE)),
  ];
  const at = photo.indexOf("iCCP") - 4;
  const after = at + 12 + photo.readUInt32BE(at);
  const ours = plain(
    Buffer.concat([
      photo.subarray(0, at),
      pngPart("iCCP", icc),
      ...extra,
      photo.subarray(after),
      Buffer.from(NOTE),
    ]),
    "png",
  );
  expect((await sharp(ours).metadata()).hasProfile).toBe(true);
  expect(await seen(ours)).toEqual(await seen(photo));
  // Words where only numbers belong, a changed byte, and no picture.
  const wrong = [
    [pngPart("gAMA", Buffer.from(NOTE))],
    [pngPart("tRNS", Buffer.alloc(257))],
    [pngPart("IHDR", photo.subarray(16, 29))],
  ];
  for (const parts of wrong) {
    const bytes = Buffer.concat([
      photo.subarray(0, 33),
      ...parts,
      photo.subarray(33),
    ]);
    expect(plainPhoto(bytes, "png")).toBeNull();
  }
  const changed = Buffer.from(photo);
  changed[photo.indexOf("IDAT") + 10]! ^= 1;
  expect(plainPhoto(changed, "png")).toBeNull();
  const none = Buffer.concat([
    photo.subarray(0, 33),
    pngPart("IEND", Buffer.alloc(0)),
  ]);
  expect(plainPhoto(none, "png")).toBeNull();
});

test("a profile that is damaged, or opens to far too much, is left out", async () => {
  const photo = await sharp(pixels, { raw: { ...SIZE, channels: 3 } })
    .png()
    .toBuffer();
  for (const profile of [
    Buffer.alloc(200),
    (await namedProfile()).subarray(0, 300),
    Buffer.alloc(50_000_000),
  ]) {
    const data = Buffer.concat([Buffer.from("x\0\0"), deflateSync(profile)]);
    const bytes = Buffer.concat([
      photo.subarray(0, 33),
      pngPart("iCCP", data),
      photo.subarray(33),
    ]);
    expect(plain(bytes, "png")).toEqual(plain(photo, "png"));
  }
});

test("a profile whose colors share a place but not a length stays whole", async () => {
  const profile = await namedProfile();
  const at = profile.indexOf("rTRC") + 8;
  profile.writeUInt32BE(profile.readUInt32BE(at) - 8, at);
  const photo = await sharp(pixels, { raw: { ...SIZE, channels: 3 } })
    .png()
    .toBuffer();
  const data = Buffer.concat([Buffer.from("x\0\0"), deflateSync(profile)]);
  const bytes = Buffer.concat([
    photo.subarray(0, 33),
    pngPart("iCCP", data),
    photo.subarray(33),
  ]);
  // `plain` reads ours again: a part past the profile's end would lose it.
  expect(plain(bytes, "png").includes("iCCP")).toBe(true);
});

/** Three frames that differ, each with its own time. */
const moving = (format: "gif" | "webp") => {
  const frames = Buffer.alloc(40 * 30 * 3 * 3);
  for (let i = 0; i < 3; i++)
    frames.fill(40 + i * 60, i * 3600, (i + 1) * 3600);
  return sharp(frames, {
    raw: { width: 40, height: 90, channels: 3, pageHeight: 30 },
  })
    .toFormat(format, { delay: [100, 200, 300], loop: 2 })
    .toBuffer();
};

test.each(["gif", "webp"] as const)(
  "%s: a moving picture keeps its frames, its times and how often it plays",
  async (type) => {
    const photo = await moving(type);
    const ours = plain(photo, type);
    const { pages, delay, loop } = await sharp(ours, {
      animated: true,
    }).metadata();
    expect({ pages, delay, loop }).toEqual({
      pages: 3,
      delay: [100, 200, 300],
      loop: 2,
    });
    expect(await seen(ours)).toEqual(await seen(photo));
    cutIsNull(photo, type);
  },
);

test("gif: comments, words and a program's own parts are left out", async () => {
  const photo = await moving("gif");
  const first = photo.indexOf(Buffer.from([0x21, 0xf9]));
  const block = (kind: number, ...parts: string[]) =>
    Buffer.concat([
      Buffer.from([0x21, kind]),
      ...parts.map((part) =>
        Buffer.concat([Buffer.from([part.length]), Buffer.from(part)]),
      ),
      Buffer.from([0]),
    ]);
  const ours = plain(
    Buffer.concat([
      photo.subarray(0, first),
      block(0xfe, NOTE),
      block(0xff, "XMP DataXMP", XMP.slice(0, 200), NOTE),
      block(0x01, "............", NOTE),
      photo.subarray(first),
      Buffer.from(NOTE),
    ]),
    "gif",
  );
  expect(ours).toEqual(plain(photo, "gif"));
});

test("webp: words in a frame, in a part of its own, and after the end", async () => {
  const photo = await moving("webp");
  const part = (kind: string, data: Buffer) => {
    const head = Buffer.from(`${kind}\0\0\0\0`);
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data]);
  };
  const at = photo.indexOf("ANMF");
  const end = at + 8 + photo.readUInt32LE(at + 4);
  const words = part("NOTE", Buffer.from(NOTE));
  const frame = part(
    "ANMF",
    Buffer.concat([photo.subarray(at + 8, end), words]),
  );
  const inside = Buffer.concat([
    photo.subarray(8, at),
    words,
    frame,
    photo.subarray(end),
  ]);
  const full = Buffer.concat([part("RIFF", inside), Buffer.from(NOTE)]);
  expect(plain(full, "webp")).toEqual(plain(photo, "webp"));
});

test("only the four kinds are written out", () => {
  expect(plainPhoto(fixture("sideways.heic"), "heic")).toBeNull();
});

test("png: one color profile and one direction are read, however many there are", async () => {
  const photo = await sharp(pixels, { raw: { ...SIZE, channels: 3 } })
    .png()
    .toBuffer();
  const icc = (profile: Buffer) =>
    pngPart(
      "iCCP",
      Buffer.concat([Buffer.from("x\0\0"), deflateSync(profile)]),
    );
  const withParts = (...parts: Buffer[]) =>
    Buffer.concat([photo.subarray(0, 33), ...parts, photo.subarray(33)]);
  const good = icc(await namedProfile());
  const one = plain(withParts(good), "png");
  expect(plain(withParts(good, good, good), "png")).toEqual(one);
  // A damaged first one is not a reason to open the others.
  const damaged = icc(Buffer.alloc(4_900_000));
  expect(plain(withParts(damaged, good), "png")).toEqual(plain(photo, "png"));
  const started = performance.now();
  plain(withParts(...Array<Buffer>(1000).fill(damaged)), "png");
  expect(performance.now() - started).toBeLessThan(2000);
  const turned = (way: number) =>
    pngPart(
      "eXIf",
      Buffer.from(
        `II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0${String.fromCharCode(way)}\0\0\0\0\0\0\0`,
        "latin1",
      ),
    );
  expect(plain(withParts(turned(6), turned(3)), "png")).toEqual(
    plain(withParts(turned(6)), "png"),
  );
});

test("a profile whose parts lie over one another does not grow", async () => {
  const photo = await sharp(pixels, { raw: { ...SIZE, channels: 3 } })
    .png()
    .toBuffer();
  const names = ["rXYZ", "gXYZ", "bXYZ", "wtpt", "chad", "rTRC", "gTRC"];
  const profile = Buffer.alloc(1_000_000);
  profile.write("acsp", 36, "latin1");
  profile.writeUInt32BE(names.length, 128);
  for (const [i, name] of names.entries()) {
    profile.write(name, 132 + i * 12, "latin1");
    profile.writeUInt32BE(500, 136 + i * 12);
    profile.writeUInt32BE(900_000 + i * 4, 140 + i * 12);
  }
  profile.write("curv", 500, "latin1");
  const data = Buffer.concat([Buffer.from("x\0\0"), deflateSync(profile)]);
  const bytes = Buffer.concat([
    photo.subarray(0, 33),
    pngPart("iCCP", data),
    photo.subarray(33),
  ]);
  expect(plain(bytes, "png")).toEqual(plain(photo, "png"));
});

test("webp: the first of two directions counts, as in the others", async () => {
  const side = await colorful()
    .withMetadata({ orientation: 6 })
    .webp()
    .toBuffer();
  const last = Buffer.from(side.subarray(side.indexOf("EXIF")));
  const turn = last.indexOf(Buffer.from([0x12, 0x01, 3, 0]));
  expect(last[turn + 8]).toBe(6);
  last[turn + 8] = 3;
  const two = Buffer.concat([side, last]);
  two.writeUInt32LE(two.length - 8, 4);
  expect(plain(two, "webp")).toEqual(plain(side, "webp"));
});

test("jpg: a direction is kept whatever the filler byte before it", async () => {
  const side = await colorful()
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  side[side.indexOf("Exif\0\0") + 5] = 0xff;
  expect(pictureSize(plain(side, "jpg"), "jpg")).toEqual({
    width: SIZE.height,
    height: SIZE.width,
  });
});

test("png: whether it moves", () => {
  const frames = (count: number) => {
    const data = Buffer.alloc(8);
    data.writeUInt32BE(count);
    return pngPart("acTL", data);
  };
  const png = (...parts: Buffer[]) =>
    Buffer.concat([
      Buffer.alloc(8),
      ...parts,
      pngPart("IDAT", Buffer.from("acTL books")),
    ]);
  expect(pngMoves(png(frames(2)))).toBe(true);
  expect(pngMoves(png(frames(1)))).toBe(false);
  expect(pngMoves(png())).toBe(false);
  // After the picture it says nothing, for browsers and for us.
  expect(pngMoves(Buffer.concat([png(), frames(2)]))).toBe(false);
  expect(pngMoves(Buffer.from("acTL"))).toBe(false);
  // The letters in a note are not the part.
  const note = (words: string) => pngPart("tEXt", Buffer.from(words));
  expect(pngMoves(png(note("Title\0IDAT"), frames(2)))).toBe(true);
  expect(pngMoves(png(note("Title\0acTL books")))).toBe(false);
});
