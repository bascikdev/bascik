/**
 * Adding media on a laptop, with and without each tool. What needs a real
 * `sips`, `heif-dec` or `ffmpeg` runs where the computer has it; the rules
 * around them are tested everywhere with small commands that stand in.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { readRecord, SAYS, type RefusalCode } from "./media.ts";
import { readVideo, saysWhere } from "./media-place.ts";
import { plainPhoto } from "./media-plain.ts";
import {
  addMedia,
  cleanWith,
  findTools,
  PHOTO_MS,
  runCommand,
  videoMs,
  type MediaTools,
} from "./media-convert.ts";
import type { Project } from "./project.ts";
import { setSaveHook, type SaveEvent } from "./saves.ts";
import { box, fixturePath, lasting, track, withInMovie } from "./test-media.ts";
import { testProject } from "./test-project.ts";

// Real pictures are made and opened; a busy computer takes its time.
vi.setConfig({ testTimeout: 60_000 });

const NONE: MediaTools = { sharp: null, heic: null, ffmpeg: null };
const WITH_SHARP: MediaTools = { ...NONE, sharp };
const here = await findTools(testProjectless());

/** Only the project's folder is read by findTools. */
function testProjectless(): Project {
  return { root: tmpdir(), pagesDir: tmpdir(), componentRoots: [] };
}

afterEach(() => {
  setSaveHook(null, "/");
  vi.unstubAllEnvs();
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "bascik-media-"));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function put(name: string, bytes: Buffer | string): string {
  const path = join(folder(), name);
  writeFileSync(path, bytes);
  return path;
}

/** Every file of the project that adding could have made. */
const filesOf = (project: Project): string[] =>
  readdirSync(project.root, { recursive: true, withFileTypes: true })
    .filter((each) => each.isFile() && each.name !== ".gitignore")
    .map((each) =>
      join(each.parentPath, each.name).slice(project.root.length + 1),
    )
    .sort();

const refusal = async (
  file: string,
  tools: MediaTools,
  code: RefusalCode,
): Promise<void> => {
  const project = testProject();
  await expect(addMedia(project, tools, { file })).rejects.toMatchObject({
    code,
    ...(code === "video-too-long" ? {} : { message: SAYS[code] }),
  });
  expect(filesOf(project)).toEqual([]);
};

/** A made-up shop front as a phone takes it: stored on its side, in the
    phone's wider colors, saying where. Seen upright, 2400 by 3200, it is red
    above and blue below. */
async function phonePhoto(): Promise<Buffer> {
  const upright = await sharp({
    create: { width: 2400, height: 3200, channels: 3, background: "#c82828" },
  })
    .composite([
      {
        input: {
          create: {
            width: 2400,
            height: 1600,
            channels: 3,
            background: "#2828c8",
          },
        },
        top: 1600,
        left: 0,
      },
    ])
    .png()
    .toBuffer();
  const side = await sharp(upright).rotate(-90).png().toBuffer();
  return sharp(side)
    .withMetadata({ orientation: 6, icc: "p3" })
    .withExifMerge({
      IFD0: { Artist: "Made Up" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "10/1 20/1 30/1" },
    })
    .jpeg()
    .toBuffer();
}

/** The colors a quarter and three quarters of the way down. */
async function colors(file: string): Promise<number[][]> {
  const { data, info } = await sharp(file)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [0.25, 0.75].map((down) => {
    const row = Math.floor(info.height * down);
    const at = (row * info.width + (info.width >> 1)) * 3;
    return [...data.subarray(at, at + 3)];
  });
}
function near(seen: number[][], wanted: number[][], within: number): void {
  for (const [i, color] of wanted.entries()) {
    for (const [k, part] of color.entries()) {
      expect(Math.abs(seen[i]![k]! - part)).toBeLessThanOrEqual(within);
    }
  }
}
const RED_ABOVE_BLUE = [
  [0xc8, 0x28, 0x28],
  [0x28, 0x28, 0xc8],
];

test("with sharp: a phone's photo becomes three upright clean copies, and its original is kept out of git", async () => {
  const photo = await phonePhoto();
  expect(saysWhere(photo, "jpg")).toBe(true);
  const project = testProject();
  const file = put("IMG 0001.JPG", photo);
  const { name, record } = await addMedia(project, WITH_SHARP, {
    file,
    name: "Shop front",
    description: " The Paper Lantern, from the street ",
  });
  expect(name).toBe("shop-front");
  expect(record.files.map(({ width, height }) => [width, height])).toEqual([
    [640, 853],
    [1280, 1707],
    [2000, 2667],
  ]);
  expect(record).toMatchObject({
    kind: "photo",
    description: "The Paper Lantern, from the street",
    original: { type: "jpg", bytes: photo.length },
  });
  for (const each of record.files) {
    expect(each.file).toMatch(/^shop-front-\d+-[0-9a-f]{8}\.webp$/);
    const path = join(project.root, "src/pages/media", each.file);
    const bytes = readFileSync(path);
    expect(bytes.length).toBe(each.bytes);
    expect(bytes.length).toBeLessThanOrEqual(1_500_000);
    expect(saysWhere(bytes, "webp")).toBe(false);
    const { exif, icc, xmp, orientation } = await sharp(path).metadata();
    expect([exif, icc, xmp, orientation]).toEqual(Array(4).fill(undefined));
    near(await colors(path), RED_ABOVE_BLUE, 6);
  }
  expect(await readRecord(project, name)).toEqual(record);
  // The original byte for byte, in a folder that git leaves out.
  const originals = join(project.root, "media-originals");
  expect(readFileSync(join(originals, record.original.file!))).toEqual(photo);
  expect(readFileSync(join(originals, ".gitignore"), "utf8")).toBe("*\n");
  expect(filesOf(project)).toHaveLength(5);
});

test("a photo is never made larger, and a heavy one is saved again lighter", async () => {
  const project = testProject();
  const small = await sharp({
    create: { width: 900, height: 300, channels: 4, background: "#0000" },
  })
    .png()
    .toBuffer();
  const added = await addMedia(project, WITH_SHARP, {
    file: put("a.png", small),
  });
  expect(added.record.files.map((each) => each.width)).toEqual([640, 900]);
  const noise = await sharp({
    create: {
      width: 2000,
      height: 2000,
      channels: 3,
      background: "#888",
      noise: { type: "gaussian", mean: 128, sigma: 60 },
    },
  })
    .jpeg()
    .toBuffer();
  const heavy = await addMedia(project, WITH_SHARP, {
    file: put("b.jpg", noise),
  });
  const first = await sharp(noise)
    .resize(2000)
    .webp({ quality: 80 })
    .toBuffer();
  expect(heavy.record.files[2]!.bytes).toBeLessThan(first.length);
});

/** A GIF of `pages` frames that differ. */
const moving = (pages: number, width: number, height: number) => {
  const raw = Buffer.alloc(width * height * pages * 3);
  for (let i = 0; i < pages; i++) {
    raw.fill(40 + i * 50, i * width * height * 3, (i + 1) * width * height * 3);
  }
  return sharp(raw, {
    raw: { width, height: height * pages, channels: 3, pageHeight: height },
  })
    .gif({ delay: Array<number>(pages).fill(100) })
    .toBuffer();
};

test("a GIF that moves stays moving; one over 10 MB is a video", async () => {
  const gif = await moving(4, 700, 100);
  const { record } = await addMedia(testProjectKept(), WITH_SHARP, {
    file: put("wave.gif", gif),
  });
  expect(record.files.map(({ width, height }) => [width, height])).toEqual([
    [640, 91],
    [700, 100],
  ]);
  const path = join(kept!.root, "src/pages/media", record.files[1]!.file);
  expect((await sharp(path).metadata()).pages).toBe(4);
  const large = put("large.gif", gif);
  truncateSync(large, 10_000_001);
  await refusal(large, WITH_SHARP, "moving-too-large");
});
let kept: Project | undefined;
const testProjectKept = () => (kept = testProject());

test("without sharp: a light photo is written out without its notes; the others say why not", async () => {
  const flat = sharp({
    create: { width: 320, height: 240, channels: 3, background: "#8a4" },
  });
  for (const format of ["jpg", "png", "webp", "gif"] as const) {
    const bytes = await flat
      .clone()
      .toFormat(format === "jpg" ? "jpeg" : format)
      .toBuffer();
    const project = testProject();
    const ours = plainPhoto(bytes, format)!;
    // The name's ending is not believed.
    const { record } = await addMedia(project, NONE, {
      file: put("a.bin", bytes),
    });
    expect(record.files).toEqual([
      {
        file: expect.stringMatching(
          new RegExp(`^a-320-[0-9a-f]{8}\\.${format}$`),
        ),
        bytes: ours.length,
        width: 320,
        height: 240,
      },
    ]);
    expect(record.original).toEqual({
      type: format,
      bytes: bytes.length,
      file: expect.stringMatching(new RegExp(`\\.${format}$`)),
    });
    const read = (path: string) => readFileSync(join(project.root, path));
    expect(read(`src/pages/media/${record.files[0]!.file}`)).toEqual(ours);
    expect(read(`media-originals/${record.original.file}`)).toEqual(bytes);
  }
  // A phone's photo: turned as it asks, in its color, saying nothing.
  const project = testProject();
  const photo = await phonePhoto();
  const { record } = await addMedia(project, NONE, {
    file: put("a.jpg", photo),
  });
  expect(record.files).toMatchObject([{ width: 2400, height: 3200 }]);
  const path = join(project.root, "src/pages/media", record.files[0]!.file);
  expect(saysWhere(readFileSync(path), "jpg")).toBe(false);
  expect(readFileSync(path).includes("Made Up")).toBe(false);
  const upright = await sharp(path).rotate().toColourspace("srgb").toBuffer();
  near(await colors(put("a.jpg", upright)), RED_ABOVE_BLUE, 6);
  // Cut short.
  for (const format of ["jpeg", "png"] as const) {
    const whole = await flat.clone().toFormat(format).toBuffer();
    const cut = whole.subarray(0, whole.length >> 1);
    await refusal(put("cut", cut), NONE, "photo-unreadable");
  }
  const heavy = put("b.jpg", await flat.clone().jpeg().toBuffer());
  truncateSync(heavy, 1_500_001);
  await refusal(heavy, NONE, "no-sharp");
  await refusal(
    put("c.png", pngOf(1, 1).subarray(0, 12)),
    NONE,
    "photo-unreadable",
  );
  await refusal(
    put("d.jpg", Buffer.from("\xff\xd8\xff\xd9", "latin1")),
    NONE,
    "photo-unreadable",
  );
});

/** The start of a PNG that says it is this large. */
function pngOf(width: number, height: number): Buffer {
  const head = Buffer.alloc(33);
  head.write("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return head;
}

test("photos that are too large, or damaged, with sharp", async () => {
  const wide = await sharp({
    create: { width: 10_001, height: 10_000, channels: 3, background: "#8a4" },
    limitInputPixels: false,
  })
    .png()
    .toBuffer();
  await refusal(put("wide.png", wide), WITH_SHARP, "photo-too-large");
  await refusal(
    put("wide.png", pngOf(10_001, 10_000)),
    NONE,
    "photo-too-large",
  );
  const heavy = put("heavy.jpg", await phonePhoto());
  truncateSync(heavy, 50_000_001);
  await refusal(heavy, WITH_SHARP, "photo-too-large");
  const photo = await phonePhoto();
  await refusal(
    put("cut.jpg", photo.subarray(0, photo.length >> 1)),
    WITH_SHARP,
    "photo-unreadable",
  );
  const gif = await moving(4, 700, 100);
  const cut = put("cut.gif", gif.subarray(0, gif.length >> 1));
  await refusal(cut, WITH_SHARP, "photo-unreadable");
  await refusal(put("no.jpg", "\xff\xd8\xff"), WITH_SHARP, "not-a-kind");
  await refusal(
    put("no.jpg", Buffer.from("\xff\xd8\xff books", "latin1")),
    WITH_SHARP,
    "photo-unreadable",
  );
});

const drawing = (inside = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30">${inside}</svg>`;

test("a drawing is written out again, or refused; its original is kept beside", async () => {
  const project = testProject();
  const given = drawing('<!-- GPSLatitude --><g inert="1"/>');
  const { record } = await addMedia(project, NONE, {
    file: put("Logo.svg", given),
  });
  const ours =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><g/></svg>\n';
  expect(record).toMatchObject({
    kind: "drawing",
    description: null,
    files: [{ width: 40, height: 30, bytes: ours.length }],
  });
  const read = (path: string) => readFileSync(join(project.root, path), "utf8");
  expect(read(`src/pages/media/${record.files[0]!.file}`)).toBe(ours);
  expect(read(`media-originals/${record.original.file}`)).toBe(given);
  for (const [inside, code] of [
    ["<script/>", "drawing-has-program"],
    ['<use href="a.svg#b"/>', "drawing-loads-from-elsewhere"],
    ["<nonsense/>", "photo-unreadable"],
  ] as const) {
    await refusal(put("a.svg", drawing(inside)), NONE, code);
  }
});

test("a photo inside a drawing is saved afresh, and says nothing", async () => {
  const project = testProject();
  const image = (bytes: Buffer) =>
    drawing(
      `<image href="data:image/jpeg;base64,${bytes.toString("base64")}"/>`,
    );
  const still = sharp(await phonePhoto());
  for (const [kind, bytes] of [
    ["jpeg", await phonePhoto()],
    ["png", await still.clone().keepMetadata().png().toBuffer()],
    ["webp", await still.clone().keepMetadata().webp().toBuffer()],
    ["gif", await still.clone().gif().toBuffer()],
  ] as const) {
    const file = put("a.svg", image(bytes));
    const { record } = await addMedia(project, WITH_SHARP, { file });
    const ours = readFileSync(
      join(project.root, "src/pages/media", record.files[0]!.file),
    );
    expect(saysWhere(ours, "svg"), kind).toBe(false);
    const [, type, base64] = /data:image\/(\w+);base64,([^"]*)/.exec(
      ours.toString(),
    )!;
    expect(type).toBe(kind === "webp" ? "png" : kind);
    const seen = await sharp(Buffer.from(base64!, "base64")).metadata();
    expect([seen.exif, seen.xmp, seen.orientation]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  }
  // Nobody here can clean it, or it cannot be opened, or is of another kind.
  const inside = image(await phonePhoto());
  await refusal(put("a.svg", inside), NONE, "drawing-has-photo");
  for (const bytes of [
    (await phonePhoto()).subarray(0, 900),
    (await moving(4, 700, 100)).subarray(0, -20),
    Buffer.from(drawing()),
    readFileSync(fixturePath("sideways.heic")),
  ]) {
    await refusal(put("a.svg", image(bytes)), WITH_SHARP, "drawing-has-photo");
  }
});

test("a drawing of no size that can be counted has a record that reads back", async () => {
  const project = testProject();
  for (const root of [
    'viewBox="0 0 1e20 1e20"',
    'viewBox="0 0 1e300 1e300"',
    `viewBox="0 0 4 3" width="${"9".repeat(400)}"`,
  ]) {
    const { name, record } = await addMedia(project, NONE, {
      file: put("big.svg", `<svg xmlns="http://www.w3.org/2000/svg" ${root}/>`),
    });
    expect(record.files[0]).not.toHaveProperty("width");
    expect(await readRecord(project, name)).toEqual(record);
  }
});

/** A PNG of two frames, the second another color. */
async function movingPng(): Promise<Buffer> {
  const part = (kind: string, ...inside: Buffer[]) => {
    const body = Buffer.concat([Buffer.from(kind, "latin1"), ...inside]);
    const bytes = Buffer.alloc(body.length + 8);
    bytes.writeUInt32BE(body.length - 4);
    body.copy(bytes, 4);
    bytes.writeUInt32BE(crc32(body), body.length + 4);
    return bytes;
  };
  const numbers = (...all: number[]) => {
    const bytes = Buffer.alloc(all.length * 4);
    for (const [i, each] of all.entries()) bytes.writeUInt32BE(each, i * 4);
    return bytes;
  };
  const [one, two] = await Promise.all([shot("#8a4"), shot("#24c")]);
  const pixels = (png: Buffer) => {
    const at = png.indexOf("IDAT");
    return png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4));
  };
  const frame = (number: number) =>
    part("fcTL", numbers(number, 8, 8, 0, 0, 0x0001000a, 0).subarray(0, 26));
  return Buffer.concat([
    one!.subarray(0, 33),
    part("acTL", numbers(2, 0)),
    part("tEXt", Buffer.from("Title\0Paper Lane")),
    frame(0),
    part("IDAT", pixels(one!)),
    frame(1),
    part("fdAT", numbers(2), pixels(two!)),
    part("IEND"),
  ]);
}

test("a PNG that moves keeps moving, by itself and in a drawing; a large one is refused", async () => {
  const png = await movingPng();
  // The reason for the rule. When this fails, sharp can do it itself.
  expect((await sharp(png).metadata()).pages ?? 1).toBe(1);
  const ours = plainPhoto(png, "png")!;
  expect(ours.includes("fdAT")).toBe(true);
  expect(ours.includes("Paper Lane")).toBe(false);
  const project = testProject();
  const read = (file: string) =>
    readFileSync(join(project.root, "src/pages/media", file));
  const { record } = await addMedia(project, WITH_SHARP, {
    file: put("wave.png", png),
  });
  expect(record.files).toMatchObject([{ width: 8, height: 8 }]);
  expect(read(record.files[0]!.file)).toEqual(ours);
  const inside = `<image href="data:image/png;base64,${png.toString("base64")}"/>`;
  const drawn = await addMedia(project, WITH_SHARP, {
    file: put("wave.svg", drawing(inside)),
  });
  expect(read(drawn.record.files[0]!.file).toString()).toContain(
    ours.toString("base64"),
  );
  const large = put("large.png", png);
  truncateSync(large, 1_500_001);
  await refusal(large, WITH_SHARP, "moving-png");
});

test("a WebP inside a drawing becomes a PNG of the same pixels", async () => {
  const webp = await sharp({
    create: { width: 30, height: 20, channels: 4, background: "#2468ac80" },
  })
    .webp()
    .toBuffer();
  const saved = (await cleanWith(sharp)(webp))!;
  expect((await sharp(saved).metadata()).format).toBe("png");
  const pixels = (bytes: Buffer) => sharp(bytes).raw().toBuffer();
  expect(await pixels(saved)).toEqual(await pixels(webp));
});

test("a PDF and a font are kept as they are, or refused", async () => {
  const project = testProject();
  const menu = await addMedia(project, NONE, {
    file: put("menu.pdf", "%PDF-1.7 soup"),
  });
  expect(menu.record).toMatchObject({ kind: "file", original: { file: null } });
  expect(menu.record.files[0]!.file).toMatch(/^menu-[0-9a-f]{8}\.pdf$/);
  await addMedia(project, NONE, {
    file: put("font.woff2", "wOF2\0\x01\0\0books"),
  });

  await refusal(put("a.pdf", "%PDF-1.7 GPSLatitude"), NONE, "file-says-where");
  const large = put("a.pdf", "%PDF-1.7");
  truncateSync(large, 20_000_001);
  await refusal(large, NONE, "file-too-large");
});

test("what is not a file of ours is refused, and a file that is not there is named", async () => {
  await refusal(put("notes.jpg", "only words"), WITH_SHARP, "not-a-kind");
  await refusal(put("empty.jpg", ""), WITH_SHARP, "not-a-kind");
  await refusal(folder(), WITH_SHARP, "not-a-kind");
  const gone = join(folder(), "gone.jpg");
  await expect(addMedia(testProject(), NONE, { file: gone })).rejects.toThrow(
    `There is no file ${gone}.`,
  );
});

test("a name that is taken gets a number; 20 at once each get their own", async () => {
  const project = testProject();
  const files = await Promise.all(
    Array.from({ length: 20 }, async (_, i) =>
      put(
        `${i}.png`,
        await sharp({
          create: {
            width: 8,
            height: 8,
            channels: 3,
            background: { r: i, g: 0, b: 0 },
          },
        })
          .png()
          .toBuffer(),
      ),
    ),
  );
  const added = await Promise.all(
    files.map((file) => addMedia(project, NONE, { file, name: "shop" })),
  );
  // Which photo gets which number is by whose turn came first.
  expect(added.map((each) => each.name).sort()).toEqual(
    ["shop", ...Array.from({ length: 19 }, (_, i) => `shop-${i + 2}`)].sort(),
  );
  // The same photo again is one of its own, beside the first.
  const again = await addMedia(project, NONE, {
    file: files[0]!,
    name: "shop",
  });
  expect(again.name).toBe("shop-21");
  expect(filesOf(project)).toHaveLength(63);
});

test("another process that takes the name in the last moment keeps its files", async () => {
  const project = testProject();
  const file = put(
    "a.png",
    await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#8a4" },
    })
      .png()
      .toBuffer(),
  );
  // Another Studio has added the same photo under the same name; this one
  // looked at the names before that.
  const { name, record } = await addMedia(project, NONE, {
    file,
    name: "shop",
  });
  expect(name).toBe("shop");
  vi.doMock("node:fs/promises", async (original) => {
    const real = await original<typeof import("node:fs/promises")>();
    return {
      ...real,
      readdir: async (path: string) =>
        path.endsWith("media") ? [] : real.readdir(path),
    };
  });
  vi.resetModules();
  onTestFinished(() => {
    vi.doUnmock("node:fs/promises");
    vi.resetModules();
  });
  const other = await import("./media-convert.ts");
  const second = await other.addMedia(project, NONE, { file, name: "shop" });
  expect(second.name).toBe("shop-2");
  expect(await readRecord(project, "shop")).toEqual(record);
  for (const each of [...record.files, ...second.record.files]) {
    expect(existsSync(join(project.root, "src/pages/media", each.file))).toBe(
      true,
    );
  }
});

const shot = (background: string): Promise<Buffer> =>
  sharp({ create: { width: 8, height: 8, channels: 3, background } })
    .png()
    .toBuffer();

test("a picture that was there before is never replaced or taken away", async () => {
  const project = testProject();
  const file = put("shop.png", await shot("#8a4"));
  const { record } = await addMedia(project, WITH_SHARP, { file });
  // Undo takes the record away and leaves the pictures.
  rmSync(join(project.root, "media"), { recursive: true });
  const before = filesOf(project);
  expect(before).toHaveLength(2);
  const page = join(project.root, "src/pages/media", record.files[0]!.file);
  // Its bytes are the person's, whatever they are now.
  writeFileSync(page, "changed by hand");
  // The same photo again, while no record can be written.
  writeFileSync(join(project.root, "media"), "");
  await expect(addMedia(project, WITH_SHARP, { file })).rejects.toThrow(
    "Nothing was changed.",
  );
  rmSync(join(project.root, "media"));
  expect(filesOf(project)).toEqual(before);
  expect(readFileSync(page, "utf8")).toBe("changed by hand");
  // And when it can, it gets files of its own.
  const again = await addMedia(project, WITH_SHARP, { file });
  expect(again.name).toBe("shop-2");
  expect(readFileSync(page, "utf8")).toBe("changed by hand");
  expect(filesOf(project)).toHaveLength(5);
});

test("a disk that gives a file no second name gets a copy, and still replaces nothing", async () => {
  vi.doMock("node:fs/promises", async (original) => ({
    ...(await original<typeof import("node:fs/promises")>()),
    link: () =>
      Promise.reject(Object.assign(new Error("no"), { code: "ENOTSUP" })),
  }));
  vi.resetModules();
  onTestFinished(() => {
    vi.doUnmock("node:fs/promises");
    vi.resetModules();
  });
  const other = await import("./media-convert.ts");
  const project = testProject();
  const file = put("shop.png", await shot("#8a4"));
  await other.addMedia(project, NONE, { file });
  rmSync(join(project.root, "media"), { recursive: true });
  const again = await other.addMedia(project, NONE, { file });
  expect(again.name).toBe("shop-2");
  // Two pictures, two originals, a record.
  expect(filesOf(project)).toHaveLength(5);
});

test("a disk that refuses leaves the project as it was, and says so", async () => {
  const project = testProject();
  // `media` is a file, so no record can be written.
  writeFileSync(join(project.root, "media"), "");
  const file = put("a.svg", drawing());
  await expect(addMedia(project, NONE, { file })).rejects.toThrow(
    /^The file could not be added \(.*\)\. Nothing was changed\.$/,
  );
  expect(filesOf(project)).toEqual(["media"]);
});

test("a folder that is a link to somewhere else is refused", async () => {
  const project = testProject();
  const outside = folder();
  symlinkSync(outside, join(project.root, "src/pages/media"));
  await expect(
    addMedia(project, NONE, { file: put("a.svg", drawing()) }),
  ).rejects.toThrow("leads outside the project's folder");
  expect(readdirSync(outside)).toEqual([]);
});

test("what a stopped Studio left goes the next day, and today's work is left alone", async () => {
  const project = testProject();
  const originals = join(project.root, "media-originals");
  for (const name of [".adding-old", ".adding-now"]) {
    mkdirSync(join(originals, name), { recursive: true });
  }
  const before = new Date(Date.now() - 25 * 60 * 60 * 1000);
  utimesSync(join(originals, ".adding-old"), before, before);
  await addMedia(project, NONE, { file: put("a.pdf", "%PDF-1.7") });
  expect(readdirSync(originals).sort()).toEqual([".adding-now", ".gitignore"]);
});

test("a person's own rules for git in the originals' folder stay", async () => {
  const project = testProject();
  const originals = join(project.root, "media-originals");
  mkdirSync(originals);
  writeFileSync(join(originals, ".gitignore"), "*\n!logo.svg\n");
  await addMedia(project, NONE, { file: put("a.pdf", "%PDF-1.7") });
  expect(readFileSync(join(originals, ".gitignore"), "utf8")).toBe(
    "*\n!logo.svg\n",
  );
});

test("another add's folder that goes while this one looks is gone, and no failure", async () => {
  const project = testProject();
  vi.doMock("node:fs/promises", async (original) => {
    const real = await original<typeof import("node:fs/promises")>();
    return {
      ...real,
      readdir: async (path: string) =>
        path.endsWith("media-originals")
          ? [".adding-gone", ...(await real.readdir(path))]
          : real.readdir(path),
    };
  });
  vi.resetModules();
  onTestFinished(() => {
    vi.doUnmock("node:fs/promises");
    vi.resetModules();
  });
  const other = await import("./media-convert.ts");
  const file = put("a.pdf", "%PDF-1.7");
  expect((await other.addMedia(project, NONE, { file })).name).toBe("a");
});

test("the save hook hears of the record, once", async () => {
  const project = testProject();
  const events: SaveEvent[] = [];
  setSaveHook((event) => void events.push(event), project.root);
  await addMedia(project, NONE, { file: put("a.svg", drawing()) });
  expect(events).toMatchObject([{ file: "media/a.json", before: null }]);
  expect(events[0]!.after).toBe(
    readFileSync(join(project.root, "media/a.json"), "utf8"),
  );
});

/* ---- Commands that stand in ---- */

/** A command of this name that runs `script` (Node), first on the PATH. */
function standIn(name: string, script: string): string {
  const bin = folder();
  const file = join(bin, name);
  writeFileSync(file, `#!${process.execPath}\n${script}`);
  chmodSync(file, 0o755);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
  return file;
}
const posix = process.platform !== "win32";

test.runIf(posix)(
  "HEIC: without a tool, with one that writes one or several photos, and one that cannot",
  async () => {
    const file = fixturePath("sideways.heic");
    await refusal(file, WITH_SHARP, "no-heic");
    const heifDec: MediaTools = { ...WITH_SHARP, heic: "heif-dec" };
    const photo = put("photo.jpg", await phonePhoto());
    for (const out of ["out", "out.replace('.jpg', '-1.jpg')"]) {
      standIn(
        "heif-dec",
        `const out = process.argv.at(-1); require("fs").copyFileSync(${JSON.stringify(photo)}, ${out});`,
      );
      const { record } = await addMedia(testProject(), heifDec, { file });
      expect(record.files).toHaveLength(3);
      // The original is the HEIC, not what was made on the way.
      expect(record.original).toMatchObject({
        type: "heic",
        file: expect.stringMatching(/\.heic$/),
      });
    }
    // Without sharp the JPG it wrote is written out without its notes.
    const project = testProject();
    const { record } = await addMedia(
      project,
      { ...heifDec, sharp: null },
      { file },
    );
    expect(record.original).toMatchObject({ type: "heic" });
    const page = join(project.root, "src/pages/media", record.files[0]!.file);
    expect(saysWhere(readFileSync(page), "jpg")).toBe(false);
    // The time it took is part of the photo's one minute.
    standIn(
      "heif-dec",
      `setTimeout(() => require("fs").copyFileSync(${JSON.stringify(photo)}, process.argv.at(-1)), 1100);`,
    );
    const given: number[] = [];
    const timed = ((file: string, options: object) => {
      const opened = sharp(file, options);
      opened.timeout = ({ seconds }) => {
        given.push(seconds);
        return opened;
      };
      return opened;
    }) as unknown as typeof sharp;
    await addMedia(testProject(), { ...heifDec, sharp: timed }, { file });
    expect(given[0]).toBeLessThanOrEqual(PHOTO_MS / 1000 - 1);
    standIn("heif-dec", "process.exit(1);");
    await refusal(file, heifDec, "photo-unreadable");
    // Too large is known before anything opens it.
    const large = Buffer.from(readFileSync(file));
    large.writeUInt32BE(20_000, large.indexOf("ispe") + 8);
    large.writeUInt32BE(20_000, large.indexOf("ispe") + 12);
    await refusal(put("a.heic", large), heifDec, "photo-too-large");
  },
);

test("video without ffmpeg: a clean H.264 MP4 is taken as it is; the others say why not", async () => {
  const { record } = await addMedia(testProject(), NONE, {
    file: fixturePath("clean.mp4"),
    name: "tour",
  });
  expect(record).toMatchObject({
    kind: "video",
    seconds: 1,
    files: [{ width: 160, height: 120 }],
    original: { type: "mp4", file: null },
  });
  expect(record.poster).toBeUndefined();
  await refusal(fixturePath("place-xyz.mp4"), NONE, "video-says-where");
  await refusal(fixturePath("phone-hdr-sideways.mov"), NONE, "no-ffmpeg");
  await refusal(
    put("a.mp4", readFileSync(fixturePath("clean.mp4")).subarray(0, 3000)),
    NONE,
    "video-unreadable",
  );
  // A download that broke, with the description at the front.
  const film = readFileSync(fixturePath("clean-faststart.mp4"));
  for (const part of [0.97, 0.9]) {
    const cut = film.subarray(0, film.length * part);
    await refusal(put("a.mp4", cut), NONE, "video-unreadable");
  }
  const large = put("a.mp4", readFileSync(fixturePath("clean.mp4")));
  truncateSync(large, 2_000_000_001);
  await refusal(large, NONE, "video-too-large");
  // Fourteen minutes, also when the file says it is one.
  const long = { mvhd: 840, elst: 840, mdhd: 840, stts: 840 };
  await refusal(put("a.mp4", lasting(long)), NONE, "video-too-long");
  await refusal(
    put("a.mp4", lasting({ ...long, mvhd: 60 })),
    NONE,
    "video-too-long",
  );
  // One minute, trimmed from fourteen.
  const trimmed = await addMedia(testProject(), NONE, {
    file: put("a.mp4", lasting({ ...long, mvhd: 60, elst: 60 })),
  });
  expect(trimmed.record.seconds).toBe(60);
  // Words in it may be captions or a route.
  const words = withInMovie(track("sbtl"));
  await refusal(put("a.mp4", words), NONE, "video-says-where");
  // In fragments nobody knows how long it is.
  const pieces = withInMovie(box("mvex"));
  await refusal(put("a.mp4", pieces), NONE, "no-ffmpeg");
});

test.runIf(posix)(
  "video with an ffmpeg that fails, stops half way, or makes too much",
  async () => {
    const count = join(folder(), "count");
    const run = (
      script: string,
      hdr: "scale" | null = "scale",
    ): MediaTools => ({
      ...NONE,
      ffmpeg: {
        command: standIn(
          "ffmpeg",
          `const fs = require("fs"); fs.appendFileSync(${JSON.stringify(count)}, "x");
         const out = process.argv.at(-1).slice("file:".length); ${script}`,
        ),
        hdr,
      },
    });
    const clean = fixturePath("clean.mp4");
    const phone = fixturePath("phone-hdr-sideways.mov");
    await refusal(phone, run("", null), "no-hdr");
    // Our own failure is tried twice, and never leaves half a file.
    await refusal(
      phone,
      run('fs.writeFileSync(out, "half"); process.exit(1)'),
      "video-failed",
    );
    expect(readFileSync(count, "utf8")).toBe("xx");
    await refusal(
      phone,
      run(
        'console.error("Invalid data found when processing input"); process.exit(1)',
      ),
      "video-unreadable",
    );
    await refusal(
      phone,
      { ...NONE, ffmpeg: { command: "/no/such/ffmpeg", hdr: "scale" } },
      "no-ffmpeg",
    );
    // It says it is done, but what it made still says where.
    await refusal(
      phone,
      run(
        `fs.copyFileSync(${JSON.stringify(fixturePath("place-xyz.mp4"))}, out)`,
      ),
      "video-failed",
    );
    // It says it is done, but most of the video is missing.
    const minute = { mvhd: 60, elst: 60, mdhd: 60, stts: 60 };
    await refusal(
      put("a.mp4", lasting(minute)),
      run(`fs.copyFileSync(${JSON.stringify(clean)}, out)`),
      "video-unreadable",
    );
    // It said one minute, and what came out of it plays for fourteen.
    const fourteen = { mvhd: 840, elst: 840, mdhd: 840, stts: 840 };
    const made = put("made.mp4", lasting(fourteen));
    await refusal(
      put("a.mp4", lasting(minute)),
      run(`fs.copyFileSync(${JSON.stringify(made)}, out)`),
      "video-too-long",
    );
  },
);

/** `refusal`, with a command that never ends: once it runs, `ms` pass. */
async function refusalWhenLate(
  name: string,
  ms: number,
  file: string,
  tools: MediaTools,
  code: RefusalCode,
): Promise<void> {
  const started = join(folder(), "started");
  const command = standIn(
    name,
    `require("fs").writeFileSync(${JSON.stringify(started)}, ""); setInterval(() => undefined, 1000);`,
  );
  if (tools.ffmpeg) tools = { ...tools, ffmpeg: { ...tools.ffmpeg, command } };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    let ended = false;
    const refused = refusal(file, tools, code).finally(() => (ended = true));
    while (!existsSync(started)) await new Promise(setImmediate);
    vi.advanceTimersByTime(ms - 1);
    for (let i = 0; i < 100; i++) await new Promise(setImmediate);
    expect(ended).toBe(false);
    vi.advanceTimersByTime(1);
    await refused;
  } finally {
    vi.useRealTimers();
  }
}

test.runIf(posix)(
  "a video or a HEIC that takes too long to open is stopped, and the person hears it",
  async () => {
    await refusalWhenLate(
      "ffmpeg",
      videoMs(1),
      fixturePath("clean.mp4"),
      { ...NONE, ffmpeg: { command: "", hdr: null } },
      "video-took-too-long",
    );
    await refusalWhenLate(
      "heif-dec",
      PHOTO_MS,
      fixturePath("sideways.heic"),
      { ...WITH_SHARP, heic: "heif-dec" },
      "photo-too-large",
    );
  },
);

test("a photo has one minute for all its copies together", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  const given: number[] = [];
  // Each copy takes 25 seconds.
  const slow = ((file: string, options: object) => {
    const photo = sharp(file, options);
    const save = photo.toFile.bind(photo) as (path: string) => Promise<object>;
    photo.timeout = ({ seconds }) => {
      given.push(seconds);
      return photo;
    };
    return Object.assign(photo, {
      toFile: async (path: string) => {
        const saved = await save(path);
        vi.setSystemTime(Date.now() + 25_000);
        return saved;
      },
    });
  }) as unknown as typeof sharp;
  const file = put("a.jpg", await phonePhoto());
  const project = testProject();
  await addMedia(project, { ...NONE, sharp: slow }, { file });
  expect(given).toEqual([60, 35, 10]);
  // With copies to save again, it runs out.
  const noise = await sharp({
    create: {
      width: 2000,
      height: 2000,
      channels: 3,
      background: "#888",
      noise: { type: "gaussian", mean: 128, sigma: 60 },
    },
  })
    .jpeg()
    .toBuffer();
  await refusal(
    put("b.jpg", noise),
    { ...NONE, sharp: slow },
    "photo-too-large",
  );
  expect(given).toEqual([60, 35, 10, 60, 35, 10]);
});

test("a photo that sharp stops for its time is too large", async () => {
  // As sharp 0.35 says it; `seconds` is the design's minute.
  let seconds = 0;
  const slow = ((file: string, options: object) => {
    const photo = sharp(file, options);
    photo.timeout = (options) => {
      seconds = options.seconds;
      return photo;
    };
    return Object.assign(photo, {
      toFile: () => Promise.reject(new Error("timeout: 42% complete")),
    });
  }) as unknown as typeof sharp;
  await refusal(
    put("a.png", await shot("#8a4")),
    { ...NONE, sharp: slow },
    "photo-too-large",
  );
  expect(seconds).toBe(PHOTO_MS / 1000);
});

test.runIf(posix)(
  "a command that takes too long is stopped, and one that is not there is known",
  async () => {
    const slow = standIn("slow", "setInterval(() => undefined, 1000)");
    const ended = await runCommand(slow, [], 300);
    expect(ended).toMatchObject({ late: true, missing: false, code: null });
    expect(await runCommand("/no/such/command", [], 300)).toMatchObject({
      missing: true,
      late: false,
    });
    // 3 minutes, and 5 times the length.
    expect(videoMs(60)).toBe(8 * 60 * 1000);
  },
);

test("findTools finds the project's own sharp, and does without", async () => {
  expect(here.sharp).toBeNull();
  const project = testProject({ "package.json": "{}" });
  expect((await findTools(project)).sharp).toBeNull();
  mkdirSync(join(project.root, "node_modules/sharp"), { recursive: true });
  writeFileSync(
    join(project.root, "node_modules/sharp/index.js"),
    "module.exports = 'its own';",
  );
  expect((await findTools(project)).sharp).toBe("its own");
});

/* ---- The real ones, where this computer has them ---- */

test.runIf(here.heic)(
  "a real HEIC, on its side: upright, right in color, clean",
  async () => {
    for (const name of ["sideways.heic", "two-photos.heic"]) {
      const project = testProject();
      const { record } = await addMedia(
        project,
        { ...here, sharp },
        { file: fixturePath(name) },
      );
      expect(record.files.map(({ width, height }) => [width, height])).toEqual([
        [480, 640],
      ]);
      const path = join(project.root, "src/pages/media", record.files[0]!.file);
      near(await colors(path), RED_ABOVE_BLUE, 12);
      expect(saysWhere(readFileSync(path), "webp")).toBe(false);
    }
  },
);

test.runIf(here.ffmpeg?.hdr)(
  "a real phone video: upright H.264 in ordinary color, clean, with a still",

  async () => {
    const project = testProject();
    const { record } = await addMedia(project, here, {
      file: fixturePath("phone-hdr-sideways.mov"),
      name: "tour",
    });
    expect(record.files).toMatchObject([{ width: 180, height: 320 }]);
    expect(record.files[0]!.file).toMatch(/^tour-180-[0-9a-f]{8}\.mp4$/);
    expect(record.poster!.file).toMatch(/^tour-poster-[0-9a-f]{8}\.jpg$/);
    expect(record.original.file).toMatch(/\.mov$/);
    const at = (file: string) => join(project.root, "src/pages/media", file);
    const video = readFileSync(at(record.files[0]!.file));
    const facts = await readVideo(
      async (offset, length) => video.subarray(offset, offset + length),
      video.length,
    );
    expect(facts).toMatchObject({ codec: "avc1", hdr: false, place: false });
    // It starts before it has all arrived.
    expect(video.indexOf("moov")).toBeLessThan(video.indexOf("mdat"));
    expect(await sharp(at(record.poster!.file)).metadata()).toMatchObject({
      width: 180,
      height: 320,
    });
  },
);

test.runIf(here.ffmpeg)(
  "a film cut to 97 and 90% is refused, also when its box names no length",
  async () => {
    const file = join(folder(), "a.mp4");
    // prettier-ignore
    await runCommand("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x240:r=10:d=60",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", file,
    ], 30_000);
    const film = readFileSync(file);
    const open = Buffer.from(film);
    open.writeUInt32BE(0, open.indexOf("mdat") - 4);
    for (const part of [0.97, 0.9]) {
      const end = Math.floor(film.length * part);
      const cut = put("a.mp4", film.subarray(0, end));
      await refusal(cut, here, "video-unreadable");
      await refusal(cut, NONE, "video-unreadable");
      await refusal(
        put("a.mp4", open.subarray(0, end)),
        here,
        "video-unreadable",
      );
    }
    const { record } = await addMedia(testProject(), here, {
      file: put("a.mp4", open),
    });
    expect(record.seconds).toBe(60);
  },
);

test.runIf(here.ffmpeg)(
  "a film in fragments that does not say its length is taken when it is whole",
  async () => {
    const file = join(folder(), "a.mp4");
    // prettier-ignore
    await runCommand("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x240:r=10:d=8", "-pix_fmt", "yuv420p",
      "-g", "20", "-movflags", "frag_keyframe+empty_moov", file,
    ], 30_000);
    await refusal(file, NONE, "no-ffmpeg");
    const { record } = await addMedia(testProject(), here, { file });
    expect(record.seconds).toBe(8);
    const film = readFileSync(file);
    const cut = put("b.mp4", film.subarray(0, film.length - 500));
    await refusal(cut, here, "video-unreadable");
  },
);

test.runIf(here.ffmpeg)(
  "the still is the first frame that is not black, or the first of a black video",

  async () => {
    for (const [source, dark] of [
      [
        "color=black:s=320x240:d=1[a];color=white:s=320x240:d=1[b];[a][b]concat",
        false,
      ],
      ["color=black:s=320x240:d=1", true],
    ] as const) {
      const file = join(folder(), "a.mp4");
      // prettier-ignore
      await runCommand("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", source, "-pix_fmt", "yuv420p", file], 30_000);
      const project = testProject();
      const { record } = await addMedia(project, here, { file });
      const still = join(project.root, "src/pages/media", record.poster!.file);
      const [above] = await colors(still);
      expect(above![0]! < 40).toBe(dark);
    }
  },
);
