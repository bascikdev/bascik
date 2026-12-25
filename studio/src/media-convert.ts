/**
 * Making a photo or a video ready on this computer, and adding it to the
 * project. For the Studio alone on a laptop: with a host's module
 * (media-host.ts) the Studio handles no bytes.
 *
 * The rules:
 * - It uses what the computer has and never installs anything: `sharp` when
 *   the project has it, `sips` (a Mac) or `heif-dec` for HEIC, `ffmpeg` for
 *   video. Without one it says which.
 * - A photo becomes WebP at 640, 1280 and 2000 pixels wide, never wider than
 *   it was, upright, in the web's colors, with everything hidden in it gone.
 *   A video becomes one H.264 MP4 and a still picture.
 * - A drawing is written out again (drawing.ts), each photo inside it saved
 *   afresh by `sharp`. Without `sharp` one with a photo inside is refused.
 * - Without `sharp`, a JPG, PNG, WebP or GIF of at most 1.5 MB is written out
 *   without its notes (media-plain.ts), in the size it has.
 * - A PNG that moves is written out like that with `sharp` too, which would
 *   make it a still. One over 1.5 MB is refused.
 * - Without ffmpeg, an H.264 MP4 is taken as it is, unless it says where it
 *   was taken or has a track of words, which may.
 * - All the work is done in a folder of its own, and put in place when
 *   everything is ready: the record last. Whatever fails, the project is as
 *   it was, and a file that was there before is never touched. Files a
 *   stopped Studio left there go the next day.
 * - One photo or drawing at a time, and one video at a time, so 20 photos at
 *   once need the memory of one. A video is read and written by ffmpeg, and
 *   is never in the Studio's memory.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, existsSync } from "node:fs";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type Sharp from "sharp";
import { writeDrawing, type CleanPicture } from "./drawing.ts";
import {
  fileName,
  freeName,
  HEAD_BYTES,
  KIND_OF,
  MAX_FILE_BYTES,
  MAX_MOVING_BYTES,
  MAX_PHOTO_BYTES,
  MAX_PHOTO_PIXELS,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  MEDIA_FOLDER,
  MediaRefusal,
  mediaFolder,
  mediaName,
  ORIGINALS_FOLDER,
  pictureSize,
  recordPath,
  recordText,
  SAYS,
  typeOf,
  videoTooLong,
  WEB_PHOTO_BYTES,
  type MediaFile,
  type MediaKind,
  type MediaRecord,
  type MediaType,
  type Size,
} from "./media.ts";
import { plainPhoto, pngMoves } from "./media-plain.ts";
import {
  readVideo,
  saysWhere,
  type ReadRange,
  type VideoFacts,
} from "./media-place.ts";
import {
  inTurns,
  isMissing,
  projectFile,
  putInPlace,
  reasonOf,
  writeBeside,
  type Project,
} from "./project.ts";
import { saved } from "./saves.ts";

/* ---- What this computer has ---- */

export interface MediaTools {
  sharp: typeof Sharp | null;
  /** The command that opens a HEIC photo. */
  heic: "sips" | "heif-dec" | null;
  /** The ffmpeg command, and which of its filters turns HDR into ordinary
      color. */
  ffmpeg: { command: string; hdr: "zscale" | "scale" | null } | null;
}

/** How a command ended. `code` is null when it could not start or was
    stopped. */
interface Ended {
  code: number | null;
  missing: boolean;
  late: boolean;
  output: string;
}

/**
 * Run a command to its end, or stop it after `timeoutMs`, or when the Studio
 * itself ends. Only the end of what it says is kept.
 */
export function runCommand(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<Ended> {
  return new Promise((done) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let late = false;
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-65_536);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const stop = () => void child.kill("SIGKILL");
    const timer = setTimeout(() => {
      late = true;
      stop();
    }, timeoutMs);
    process.once("exit", stop);
    const end = (code: number | null, missing: boolean) => {
      clearTimeout(timer);
      process.removeListener("exit", stop);
      done({ code, missing, late, output });
    };
    child.once("error", () => end(null, true));
    child.once("close", (code) => end(code, false));
  });
}

const LOOK_MS = 10_000;
const has = async (command: string, args: string[]): Promise<boolean> =>
  !(await runCommand(command, args, LOOK_MS)).missing;

/** The project's own `sharp`, or null when it has none that loads here. */
async function projectSharp(project: Project): Promise<typeof Sharp | null> {
  try {
    const file = createRequire(join(project.root, "package.json")).resolve(
      "sharp",
    );
    return (
      (await import(pathToFileURL(file).href)) as { default: typeof Sharp }
    ).default;
  } catch {
    return null;
  }
}

async function findFfmpeg(): Promise<MediaTools["ffmpeg"]> {
  const command = "ffmpeg";
  const about = (filter: string) =>
    runCommand(command, ["-hide_banner", "-h", `filter=${filter}`], LOOK_MS);
  const scale = await about("scale");
  if (scale.missing) return null;
  if (!(await about("zscale")).output.includes("Unknown filter")) {
    return { command, hdr: "zscale" };
  }
  // Newer versions do it in `scale` itself, which then has an `intent`.
  return {
    command,
    hdr: /^\s*-?intent\s/m.test(scale.output) ? "scale" : null,
  };
}

/** What this computer can convert with. Looked at anew for each file, so a
    tool installed meanwhile is used. */
export async function findTools(project: Project): Promise<MediaTools> {
  const [sharp, sips, heifDec, ffmpeg] = await Promise.all([
    projectSharp(project),
    process.platform === "darwin" ? has("sips", ["--version"]) : false,
    has("heif-dec", ["--version"]),
    findFfmpeg(),
  ]);
  return { sharp, heic: sips ? "sips" : heifDec ? "heif-dec" : null, ffmpeg };
}

/* ---- One file made ready ---- */

/** A file ready for its place, in the folder the work is done in. */
interface ReadyFile extends Partial<Size> {
  path: string;
  /** What its name has between the name and the fingerprint. */
  part: string | number | null;
  ending: string;
}

interface Ready {
  files: ReadyFile[];
  poster?: ReadyFile;
  seconds?: number;
  /** True when the file is used as it came, so no original is kept beside. */
  asItIs: boolean;
}

const WIDTHS = [640, 1280, 2000];
const QUALITIES = [80, 65, 50];
/** For all that is done with one photo or drawing, from its copy to its last
    web copy. */
export const PHOTO_MS = 60_000;
/** What is left until `end` in whole seconds, as `sharp` counts them; 0 when
    nothing is, which `sharp` would take for no limit. */
const secondsTo = (end: number): number =>
  Math.max(0, Math.ceil((end - Date.now()) / 1000));

const refuse = (code: keyof typeof SAYS): never => {
  throw new MediaRefusal(code);
};

/** A HEIC as a JPG, which `sharp` and every browser can read. */
async function openHeic(
  tools: MediaTools,
  source: string,
  work: string,
  end: number,
): Promise<string> {
  // Its size is at the start of the file; the photo is not opened for it.
  const size = pictureSize(await headOf(source), "heic");
  if (!size) return refuse("photo-unreadable");
  if (size.width * size.height > MAX_PHOTO_PIXELS) {
    return refuse("photo-too-large");
  }
  if (!tools.heic) return refuse("no-heic");
  const out = join(work, "heic.jpg");
  const args =
    tools.heic === "sips"
      ? [
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          "95",
          source,
          "--out",
          out,
        ]
      : ["-q", "95", source, out];
  const ended = await runCommand(tools.heic, args, end - Date.now());
  if (ended.missing) return refuse("no-heic");
  if (ended.late) return refuse("photo-too-large");
  // Of a file with several photos in it, heif-dec numbers what it writes.
  const written = [out, join(work, "heic-1.jpg")].find((each) =>
    existsSync(each),
  );
  // sips ends with 0 even when it wrote nothing.
  return written ?? refuse("photo-unreadable");
}

async function readyPhoto(
  tools: MediaTools,
  source: string,
  type: MediaType,
  work: string,
  end = Date.now() + PHOTO_MS,
): Promise<Ready> {
  if (type === "heic") {
    const photo = await openHeic(tools, source, work, end);
    return readyPhoto(tools, photo, "jpg", work, end);
  }
  const { size: bytes } = await stat(source);
  const movingPng = type === "png" && pngMoves(await readFile(source));
  if (!tools.sharp || movingPng) {
    if (bytes > WEB_PHOTO_BYTES) {
      return refuse(movingPng ? "moving-png" : "no-sharp");
    }
    const content = await readFile(source);
    const size = pictureSize(content, type);
    if (!size) return refuse("photo-unreadable");
    if (size.width * size.height > MAX_PHOTO_PIXELS) {
      return refuse("photo-too-large");
    }
    const plain = plainPhoto(content, type);
    const seen = plain && pictureSize(plain, type);
    if (!seen) return refuse("photo-unreadable");
    const path = join(work, `photo.${type}`);
    await writeFile(path, plain);
    const file = { path, part: seen.width, ending: type, ...seen };
    return { files: [file], asItIs: false };
  }
  const { sharp } = tools;
  let seen: Awaited<ReturnType<ReturnType<typeof Sharp>["metadata"]>>;
  try {
    // The size is read from the start of the file; no pixel is opened yet.
    seen = await sharp(source, { limitInputPixels: false }).metadata();
  } catch {
    return refuse("photo-unreadable");
  }
  const moving = (seen.pages ?? 1) > 1;
  const pixels = seen.width * seen.height * (seen.pages ?? 1);
  if (moving && (bytes > MAX_MOVING_BYTES || pixels > MAX_PHOTO_PIXELS)) {
    return refuse("moving-too-large");
  }
  if (pixels > MAX_PHOTO_PIXELS) return refuse("photo-too-large");
  // `sharp` takes a GIF that was cut short, with the pictures it still has.
  if (type === "gif" && !plainPhoto(await readFile(source), type)) {
    return refuse("photo-unreadable");
  }
  const across = (seen.orientation ?? 1) >= 5 ? seen.height : seen.width;
  const files: ReadyFile[] = [];
  // One size after another: each opens the photo again, and memory holds one.
  for (const width of new Set(WIDTHS.map((each) => Math.min(each, across)))) {
    const path = join(work, `photo-${width}.webp`);
    let height = 0;
    for (const quality of QUALITIES) {
      const seconds = secondsTo(end);
      if (seconds === 0) return refuse("photo-too-large");
      try {
        const photo = sharp(source, {
          animated: moving,
          failOn: "error",
          limitInputPixels: MAX_PHOTO_PIXELS,
        });
        // `rotate()` turns it upright; a moving picture has no such mark.
        const written = await (moving ? photo : photo.rotate())
          .resize({ width })
          .webp({ quality })
          .timeout({ seconds })
          .toFile(path);
        height = written.pageHeight ?? written.height;
      } catch (error) {
        if (/timeout/.test((error as Error).message)) {
          return refuse("photo-too-large");
        }
        await mustWrite(work); // A full disk is not the photo's fault.
        return refuse("photo-unreadable");
      }
      if ((await stat(path)).size <= WEB_PHOTO_BYTES) break;
    }
    files.push({ path, part: width, ending: "webp", width, height });
  }
  return { files, asItIs: false };
}

/** Throw the disk's own error when the work folder takes no more. */
async function mustWrite(work: string): Promise<void> {
  const probe = join(work, "probe");
  try {
    await writeFile(probe, Buffer.alloc(1_000_000));
  } finally {
    await rm(probe, { force: true }).catch(() => undefined);
  }
}

/** Each photo inside a drawing saved afresh, upright and with nothing hidden
    in it. A drawing is not made smaller, so what a JPG loses must not show.
    A WebP becomes a PNG, which keeps every pixel too: a lossless WebP of 98
    megapixels took 3 GB to write, and the PNG 1.2 GB. All of them have
    PHOTO_MS together. */
export function cleanWith(sharp: typeof Sharp): CleanPicture {
  const end = Date.now() + PHOTO_MS;
  return async (picture) => {
    const seconds = secondsTo(end);
    if (seconds === 0) return null;
    try {
      const options = {
        failOn: "error",
        limitInputPixels: MAX_PHOTO_PIXELS,
      } as const;
      const { format, pages = 1 } = await sharp(picture, options).metadata();
      if (format === "gif" && !plainPhoto(picture, "gif")) return null;
      if (format === "png" && pngMoves(picture)) {
        return plainPhoto(picture, "png");
      }
      const photo =
        pages > 1
          ? sharp(picture, { ...options, animated: true })
          : sharp(picture, options).rotate();
      const saved =
        format === "jpeg"
          ? photo.jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
          : format === "webp"
            ? pages > 1
              ? photo.webp({ lossless: true })
              : photo.png()
            : format === "png" || format === "gif"
              ? photo.toFormat(format)
              : null;
      return (await saved?.timeout({ seconds }).toBuffer()) ?? null;
    } catch {
      return null; // Damaged, too large or too slow: it cannot be checked.
    }
  };
}

async function readyDrawing(
  { sharp }: MediaTools,
  source: string,
  work: string,
): Promise<Ready> {
  const drawing = await writeDrawing(
    await readFile(source),
    sharp ? cleanWith(sharp) : undefined,
  );
  if ("refused" in drawing) return refuse(drawing.refused);
  const { svg, ...size } = drawing;
  const path = join(work, "drawing.svg");
  await writeFile(path, svg);
  return {
    files: [{ path, part: null, ending: "svg", ...size }],
    asItIs: false,
  };
}

async function readyFile(source: string, type: MediaType): Promise<Ready> {
  if ((await stat(source)).size > MAX_FILE_BYTES)
    return refuse("file-too-large");
  if (saysWhere(await readFile(source), type)) return refuse("file-says-where");
  return { files: [{ path: source, part: null, ending: type }], asItIs: true };
}

/* ---- Video ---- */

/** 3 minutes, and 5 times the video's length. */
export const videoMs = (seconds: number): number => (180 + 5 * seconds) * 1000;

/** At most 1080 pixels on the short side, both sides even. */
const SHRINK =
  "w='if(gt(iw,ih),-2,trunc(min(1080,iw)/2)*2)':h='if(gt(iw,ih),trunc(min(1080,ih)/2)*2,-2)'";
/** HDR to ordinary color. The first is the one tried on 24 December 2026;
    the second is ffmpeg's own, for a build without zscale (Homebrew's). */
const TO_ORDINARY_COLOR = {
  zscale: `scale=${SHRINK},zscale=t=linear:npl=203,tonemap=mobius:desat=0,zscale=p=bt709:t=bt709:m=bt709:r=tv`,
  scale: `scale=${SHRINK}:out_primaries=bt709:out_transfer=bt709:out_color_matrix=bt709:out_range=tv:intent=perceptual`,
};

const factsOf = async (path: string): Promise<VideoFacts | null> => {
  const file = await open(path);
  try {
    const read: ReadRange = async (offset, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    };
    return await readVideo(read, (await file.stat()).size);
  } finally {
    await file.close();
  }
};

const mustBeShort = ({ seconds }: VideoFacts): void => {
  if (seconds >= MAX_VIDEO_SECONDS + 1) throw videoTooLong(seconds);
};

async function readyVideo(
  tools: MediaTools,
  source: string,
  type: MediaType,
  work: string,
): Promise<Ready> {
  const facts = await factsOf(source);
  // ffmpeg would make a shorter film of one that is cut, and say it went well.
  if (!facts || facts.cut) return refuse("video-unreadable");
  mustBeShort(facts);
  const { seconds, width, height } = facts;
  if (!tools.ffmpeg) {
    if (type !== "mp4" || !/^avc[13]$/.test(facts.codec)) {
      return refuse("no-ffmpeg");
    }
    // Nobody could say how long it is, so it cannot be taken as it is.
    if (facts.fragments) return refuse("no-ffmpeg");
    // Nothing here leaves a track of words out, and it may be a route.
    if (facts.place || facts.words) return refuse("video-says-where");
    const file = { path: source, part: width, ending: "mp4", width, height };
    return { files: [file], seconds, asItIs: true };
  }
  if (facts.hdr && !tools.ffmpeg.hdr) return refuse("no-hdr");
  const out = join(work, "video.mp4");
  const filter =
    facts.hdr && tools.ffmpeg.hdr
      ? TO_ORDINARY_COLOR[tools.ffmpeg.hdr]
      : `scale=${SHRINK}`;
  // Only the picture and the sound are taken: no other track, no text about
  // the file, no chapters.
  // prettier-ignore
  const args = [
    "-nostdin", "-hide_banner", "-v", "error", "-y",
    "-protocol_whitelist", "file", "-f", "mov", "-i", `file:${source}`,
    "-map", "0:V:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
    "-vf", `${filter},format=yuv420p`, "-fpsmax", "60",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-maxrate", "6M", "-bufsize", "12M",
    "-c:a", "aac", "-b:a", "128k", "-ac", "2",
    "-movflags", "+faststart", `file:${out}`,
  ];
  let made: VideoFacts | null = null;
  for (let tries = 0; tries < 2 && !made; tries++) {
    const ended = await runCommand(
      tools.ffmpeg.command,
      args,
      // A film in fragments may not say how long it is.
      videoMs(seconds || MAX_VIDEO_SECONDS),
    );
    if (ended.missing) return refuse("no-ffmpeg");
    if (ended.late) return refuse("video-took-too-long");
    if (ended.code !== 0) await mustWrite(work);
    if (
      /Invalid data found when processing input/.test(ended.output) &&
      ended.code !== 0
    ) {
      return refuse("video-unreadable");
    }
    // Its word for a film that ends too soon, where the file does not say so.
    if (/partial file/.test(ended.output)) return refuse("video-unreadable");
    if (ended.code === 0) made = await factsOf(out);
  }
  if (!made || made.place) return refuse("video-failed");
  mustBeShort(made); // What it says of itself may be less than what it plays.
  // Much of it could not be played; the person must hear it.
  if (made.seconds < seconds * 0.9 - 1) return refuse("video-unreadable");
  const poster = await posterOf(tools.ffmpeg.command, out, work);
  return {
    files: [
      {
        path: out,
        part: made.width,
        ending: "mp4",
        width: made.width,
        height: made.height,
      },
    ],
    poster: {
      path: poster,
      part: "poster",
      ending: "jpg",
      width: made.width,
      height: made.height,
    },
    seconds: made.seconds,
    asItIs: false,
  };
}

/** The first frame that is not black, or the first when all of them are. */
async function posterOf(
  command: string,
  video: string,
  work: string,
): Promise<string> {
  const out = join(work, "poster.jpg");
  const notBlack =
    "signalstats,metadata=mode=select:key=lavfi.signalstats.YAVG:value=24:function=greater";
  for (const filter of [notBlack, "null"]) {
    // prettier-ignore
    const args = [
      "-nostdin", "-hide_banner", "-v", "error", "-y", "-i", `file:${video}`,
      "-vf", filter, "-frames:v", "1", "-q:v", "3", "-map_metadata", "-1", `file:${out}`,
    ];
    await runCommand(command, args, PHOTO_MS);
    if (existsSync(out)) return out;
  }
  return refuse("video-failed");
}

/* ---- Adding it to the project ---- */

export interface AddMedia {
  /** The file on this computer. */
  file: string;
  /** What to call it. Default: what the file is called. */
  name?: string;
  description?: string;
}

export interface Added {
  /** What it is called, which may not be what was asked: a name that is
      taken gets a number. */
  name: string;
  record: MediaRecord;
}

async function headOf(path: string, length = HEAD_BYTES): Promise<Buffer> {
  const file = await open(path);
  try {
    const buffer = Buffer.alloc(length);
    return buffer.subarray(
      0,
      (await file.read(buffer, 0, length, 0)).bytesRead,
    );
  } finally {
    await file.close();
  }
}

async function fingerprintOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** The largest file of each kind, and what is said of a larger one. */
const LARGEST: Record<MediaKind, [number, keyof typeof SAYS]> = {
  photo: [MAX_PHOTO_BYTES, "photo-too-large"],
  drawing: [MAX_PHOTO_BYTES, "photo-too-large"],
  video: [MAX_VIDEO_BYTES, "video-too-large"],
  file: [MAX_FILE_BYTES, "file-too-large"],
};

const WORK = ".adding-";
const DAY_MS = 24 * 60 * 60 * 1000;

/** A folder to work in, inside the originals' own: on the same disk, so a
    file gets its place in one step. Git ignores all of it. */
async function workFolder(originals: string): Promise<string> {
  await mkdir(originals, { recursive: true });
  // One that is there may have a person's own rules in it.
  await writeFile(join(originals, ".gitignore"), "*\n", { flag: "wx" }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    },
  );
  for (const left of await readdir(originals)) {
    if (!left.startsWith(WORK)) continue;
    const path = join(originals, left);
    // Another add's folder goes when that one is done, maybe just now.
    const about = await stat(path).catch((error: unknown) => {
      if (isMissing(error)) return null;
      throw error;
    });
    if (about && Date.now() - about.mtimeMs > DAY_MS)
      await rm(path, { recursive: true, force: true });
  }
  return mkdtemp(join(originals, WORK));
}

/**
 * Add a photo, a drawing, a video or a file to the project: its web copies
 * into `src/pages/media`, its original into `media-originals`, its record
 * into `media`. A file that is not taken is a MediaRefusal; whatever fails,
 * the project is as it was.
 */
export async function addMedia(
  project: Project,
  tools: MediaTools,
  { file, name, description }: AddMedia,
): Promise<Added> {
  const source = resolve(file);
  let bytes: number;
  let type: MediaType | null;
  try {
    const about = await stat(source);
    if (!about.isFile()) return refuse("not-a-kind");
    bytes = about.size;
    type = typeOf(await headOf(source));
  } catch (error) {
    if (error instanceof MediaRefusal) throw error;
    throw isMissing(error)
      ? new Error(`There is no file ${source}.`)
      : new Error(`${source} could not be read (${reasonOf(error)}).`);
  }
  if (!type) return refuse("not-a-kind");
  const kind = KIND_OF[type];
  const [most, code] = LARGEST[kind];
  if (bytes > most) return refuse(code);

  const originals = mediaFolder(project, ORIGINALS_FOLDER);
  mediaFolder(project, MEDIA_FOLDER);
  const turn = join(originals, kind === "video" ? "video" : "photo");
  const wanted = mediaName(
    name ?? basename(source).replace(/\.[^.]*$/, ""),
    kind,
  );
  return inTurns([turn], async () => {
    let work: string | null = null;
    try {
      work = await workFolder(originals);
      // Work from a copy: the person's file may change or go meanwhile. On
      // most disks the copy takes no room (a clone).
      const copy = join(work, `original.${type}`);
      await copyFile(source, copy, constants.COPYFILE_FICLONE);
      if ((await stat(copy)).size > most) return refuse(code);
      const ready = await (kind === "photo"
        ? readyPhoto(tools, copy, type, work)
        : kind === "video"
          ? readyVideo(tools, copy, type, work)
          : kind === "drawing"
            ? readyDrawing(tools, copy, work)
            : readyFile(copy, type));
      return await inTurns([mediaFolder(project, "media")], () =>
        putIn(project, wanted, copy, ready, {
          kind,
          description: description?.trim() ?? null,
          original: { type, bytes, file: null },
        }),
      );
    } catch (error) {
      if (error instanceof MediaRefusal) throw error;
      throw new Error(
        `The file could not be added (${reasonOf(error)}). Nothing was changed.`,
      );
    } finally {
      if (work) {
        await rm(work, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  });
}

/** Put what is ready in its place, under the first name that is free. */
async function putIn(
  project: Project,
  wanted: string,
  copy: string,
  ready: Ready,
  about: Pick<MediaRecord, "kind" | "description" | "original">,
): Promise<Added> {
  const pages = mediaFolder(project, MEDIA_FOLDER);
  const originals = mediaFolder(project, ORIGINALS_FOLDER);
  await mkdir(pages, { recursive: true });
  const taken = new Set<string>();
  for (const each of await namesIn(mediaFolder(project, "media"))) {
    if (each.endsWith(".json")) taken.add(each.slice(0, -".json".length));
  }
  for (;;) {
    const name = freeName(wanted, taken);
    const path = projectFile(project, recordPath(name)).file;
    const placed: string[] = [];
    const place = async (from: string, to: string) => {
      await putNew(from, to);
      placed.push(to);
    };
    /** Only what was put there just now. A file that cannot be taken back is
        one that no record names: it is on no page. */
    const takeBack = () =>
      Promise.allSettled(placed.map((each) => rm(each, { force: true })));
    const page = async (each: ReadyFile): Promise<MediaFile> => {
      const { width, height } = each;
      const file = fileName(
        name,
        each.part,
        await fingerprintOf(each.path),
        each.ending,
      );
      const { size: bytes } = await stat(each.path);
      await place(each.path, join(pages, file));
      return { file, bytes, ...(width && height ? { width, height } : {}) };
    };
    let record: MediaRecord;
    let text: string;
    try {
      const files: MediaFile[] = [];
      const original = { ...about.original };
      if (!ready.asItIs) {
        original.file = fileName(
          name,
          null,
          await fingerprintOf(copy),
          original.type,
        );
        await place(copy, join(originals, original.file));
      }
      for (const each of ready.files) files.push(await page(each));
      record = {
        kind: about.kind,
        description: about.description,
        files,
        ...(ready.poster ? { poster: await page(ready.poster) } : {}),
        ...(ready.seconds ? { seconds: ready.seconds } : {}),
        original,
      };
      text = recordText(record);
      if (!(await putInPlace(await writeBeside(path, text), path, null, text)))
        throw new NameTaken();
    } catch (error) {
      await takeBack();
      if (!(error instanceof NameTaken)) throw error;
      taken.add(name);
      continue;
    }
    await saved(path, null, text);
    return { name, record };
  }
}

/** A record or a file of this name is there: another process's, or one whose
    record is gone (undo leaves the pictures). It is somebody's, so the next
    name is used and it is never written over, shared or taken away. */
class NameTaken extends Error {}

/** Give the file at `from` the name `to` as well, when nothing has it. */
async function putNew(from: string, to: string): Promise<void> {
  const isThere = (error: unknown) =>
    (error as NodeJS.ErrnoException).code === "EEXIST";
  try {
    await link(from, to);
  } catch (error) {
    if (isThere(error)) throw new NameTaken();
    try {
      // Some disks (a memory card) have no second names, so a copy.
      await copyFile(from, to, constants.COPYFILE_EXCL);
    } catch (failure) {
      throw isThere(failure) ? new NameTaken() : failure;
    }
  }
}

async function namesIn(folder: string): Promise<string[]> {
  try {
    return await readdir(folder);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}
