/**
 * Made-up media for the tests: the small films ffmpeg made on 24 December
 * 2026 (`media-fixtures/`), and what a test changes in them.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const fixturePath = (name: string): string =>
  fileURLToPath(new URL(`./media-fixtures/${name}`, import.meta.url));
export const fixture = (name: string): Buffer =>
  readFileSync(fixturePath(name));

/** One box of a video. Text is written byte for byte. */
export const box = (type: string, ...inside: (Buffer | string)[]): Buffer => {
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
export function withInMovie(extra: Buffer): Buffer {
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

/** A track with nothing but its kind. */
export const track = (handler: string): Buffer =>
  box(
    "trak",
    box("mdia", box("hdlr", "\0".repeat(8), handler, "\0".repeat(12))),
  );

/**
 * The clean video, of one second, saying other lengths in seconds: the
 * movie's own (`mvhd`), what a trim left (`elst`; null takes the trim's box
 * away), the track's own (`mdhd`) and its pictures together (`stts`).
 */
export function lasting(says: {
  mvhd: number;
  elst: number | null;
  mdhd: number;
  stts: number;
}): Buffer {
  const video = fixture("clean.mp4");
  const at = (type: string) => video.indexOf(type) + 4;
  const times = (offset: number, by: number) =>
    video.writeUInt32BE(video.readUInt32BE(offset) * by, offset);
  times(at("mvhd") + 16, says.mvhd);
  times(at("mdhd") + 16, says.mdhd);
  times(at("stts") + 12, says.stts);
  if (says.elst !== null) times(at("elst") + 8, says.elst);
  else video.write("free", at("elst") - 4, "latin1");
  return video;
}

/** An EXIF block whose first folder holds `entries`, each its tag and its
    value, then `rest`. */
export function exif(
  entries: [number, number][],
  rest: Buffer = Buffer.alloc(0),
) {
  const head = Buffer.alloc(10 + entries.length * 12 + 4);
  head.write("II*\0", "latin1");
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(entries.length, 8);
  for (const [i, [tag, value]] of entries.entries()) {
    head.writeUInt16LE(tag, 10 + i * 12);
    head.writeUInt32LE(value, 18 + i * 12);
  }
  return Buffer.concat([Buffer.from("Exif\0\0"), head, rest]);
}
