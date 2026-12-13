/**
 * The canvas: where each frame sits and how large it is. A frame shows one
 * page at one size, so a page can have several (phone, tablet, desktop). The
 * layout is kept in `studio.json` at the project's root, a file to commit
 * with the pages it arranges.
 *
 * Two processes may change it (the studio's server and an MCP server). Each
 * change reads the file, changes it and replaces it whole, so the file is
 * always complete; two changes in the same few milliseconds keep the later
 * one. Within one process changes run one at a time.
 */
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listPages, temporaryName, type Project } from "./project.ts";
import { saved, textBefore } from "./saves.ts";

export interface Frame {
  /** `f1`, `f2`, ...: one frame per id. */
  id: string;
  page: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DEFAULT_SIZE = { width: 1280, height: 800 };
export const MIN_SIZE = 200;
export const MAX_SIZE = 4000;
/** How far from the origin a frame may be placed. */
export const MAX_OFFSET = 1_000_000;
/**
 * The most frames the canvas holds. Each frame is a live page from its own
 * origin (`f<N>.localhost`) holding one live-reload connection, so the
 * browser's 6 connections per host never block a frame; a browser keeps
 * about 256 connections in all (Chromium), and 100 frames stay well under
 * that with room for each page's own requests. Pages always get a frame;
 * this caps the frames added on top of them.
 */
export const MAX_FRAMES = 100;
/** The space between a new frame and the one before it. */
const GAP = 80;

const canvasFile = (project: Project): string =>
  join(project.root, "studio.json");

const isInteger = (value: unknown, min: number, max: number): boolean =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;

/** What is wrong with a frame's place or size, or null. */
export function invalidPlace(place: Partial<Frame>): string | null {
  for (const key of ["x", "y"] as const) {
    if (
      place[key] !== undefined &&
      !isInteger(place[key], -MAX_OFFSET, MAX_OFFSET)
    ) {
      return `${key} must be a whole number between -${MAX_OFFSET} and ${MAX_OFFSET}`;
    }
  }
  for (const key of ["width", "height"] as const) {
    if (
      place[key] !== undefined &&
      !isInteger(place[key], MIN_SIZE, MAX_SIZE)
    ) {
      return `${key} must be a whole number between ${MIN_SIZE} and ${MAX_SIZE}`;
    }
  }
  return null;
}

function checkFrame(value: unknown): Frame {
  const frame = value as Frame;
  if (
    typeof value !== "object" ||
    value === null ||
    typeof frame.id !== "string" ||
    !/^f[1-9][0-9]*$/.test(frame.id) ||
    Number(frame.id.slice(1)) >= PREVIEW_FRAME ||
    typeof frame.page !== "string" ||
    [frame.x, frame.y, frame.width, frame.height].some(
      (n) => n === undefined,
    ) ||
    invalidPlace(frame) !== null
  ) {
    throw new Error(
      `studio.json holds a frame the studio cannot read: ${JSON.stringify(value)}. Fix or remove it.`,
    );
  }
  const { id, page, x, y, width, height } = frame;
  return { id, page, x, y, width, height };
}

/** The frames as the file has them. No file is an empty canvas. */
async function readFrames(project: Project): Promise<Frame[]> {
  const file = canvasFile(project);
  if (!existsSync(file)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new Error(`studio.json is not JSON: ${(error as Error).message}`);
  }
  const frames = (parsed as { frames?: unknown }).frames;
  if (!Array.isArray(frames)) {
    throw new Error('studio.json must be {"frames": [...]}.');
  }
  return frames.map(checkFrame);
}

/** The article preview's frame number (studio-articles). Canvas frames are
    numbered below it, so the preview never shares a frame's origin. */
export const PREVIEW_FRAME = 900;

/** The smallest frame number not in use: at most MAX_FRAMES + 1, far below
    PREVIEW_FRAME, however often frames are added and removed. O(frames). */
function nextId(frames: Frame[]): string {
  const used = new Set(frames.map((frame) => frame.id));
  let n = 1;
  while (used.has(`f${n}`)) n += 1;
  return `f${n}`;
}

/** How wide a row of frames grows before the next frame starts a new row:
 * three frames of the default width. A single long row of every page would
 * be shown too small to read. */
const ROW_WIDTH = 3 * 1280 + 2 * GAP;

/**
 * A place for one more frame: at the end of the lowest row, or, when the
 * row is full, at the start of a new row under everything. O(frames).
 */
function placeNew(
  frames: Frame[],
  size: { width: number; height: number },
): Pick<Frame, "x" | "y" | "width" | "height"> {
  if (frames.length === 0) return { x: 0, y: 0, ...size };
  const y = Math.max(...frames.map((f) => f.y));
  // Everything the new frame would be beside, were it put on this row.
  const beside = frames.filter(
    (f) => f.y < y + size.height && f.y + f.height > y,
  );
  const right = Math.max(...beside.map((f) => f.x + f.width));
  if (right + GAP + size.width <= ROW_WIDTH) {
    return { x: right + GAP, y, ...size };
  }
  const bottom = Math.max(...frames.map((f) => f.y + f.height));
  return { x: 0, y: bottom + 2 * GAP, ...size };
}

/**
 * The canvas for the pages there are now: a frame whose page is gone is
 * left out, and a page with no frame gets one. O(frames + pages).
 */
export function reconcile(frames: Frame[], pages: string[]): Frame[] {
  const known = new Set(pages);
  const kept = frames.filter((frame) => known.has(frame.page));
  const framed = new Set(kept.map((frame) => frame.page));
  const all = [...frames];
  for (const page of pages) {
    if (framed.has(page)) continue;
    const frame = { id: nextId(all), page, ...placeNew(kept, DEFAULT_SIZE) };
    kept.push(frame);
    all.push(frame);
  }
  return kept;
}

/** The frames in the file, brought in step with the pages there are. */
async function current(
  project: Project,
): Promise<{ saved: Frame[]; frames: Frame[] }> {
  const saved = await readFrames(project);
  return { saved, frames: reconcile(saved, await listPages(project)) };
}

/**
 * The canvas as the studio shows it. A page seen for the first time gets a
 * frame, and that frame is saved at once: its id is then the same for
 * everyone who reads the canvas after, whatever pages are added later. (An
 * id worked out again at each read would move to another page when a page
 * that sorts before it appears, and "move frame f6" would move the wrong
 * one.) A canvas with nothing new is only read.
 */
export async function loadCanvas(project: Project): Promise<Frame[]> {
  const { saved, frames } = await current(project);
  const known = new Set(saved.map((frame) => frame.id));
  if (frames.every((frame) => known.has(frame.id))) return frames;
  return update(project, (now) => ({ frames: now, result: now }));
}

let queue: Promise<unknown> = Promise.resolve();

/** Change the canvas: `change` gets the current frames and returns the new. */
function update<Result>(
  project: Project,
  change: (frames: Frame[]) => { frames: Frame[]; result: Result },
): Promise<Result> {
  const run = queue.then(async () => {
    const { frames, result } = change((await current(project)).frames);
    const file = canvasFile(project);
    const before = await textBefore(file);
    const after = JSON.stringify({ frames }, null, 2) + "\n";
    if (after === before) return result;
    const temporary = temporaryName(file);
    await writeFile(temporary, after);
    await rename(temporary, file);
    await saved(file, before, after);
    return result;
  });
  queue = run.catch(() => undefined);
  return run;
}

function find(frames: Frame[], id: string): Frame {
  const frame = frames.find((candidate) => candidate.id === id);
  if (!frame) throw new Error(`There is no frame ${id}.`);
  return frame;
}

const overlap = (a: Frame, b: Frame): boolean =>
  a.x < b.x + b.width + GAP &&
  b.x < a.x + a.width + GAP &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

/**
 * Put a page's frame just to the right of another page's, on its row: a
 * copy sits beside what it was copied from. A frame already there is
 * stepped past. O(frames squared) at worst; a canvas has tens.
 */
export function placeBeside(
  project: Project,
  page: string,
  source: string,
): Promise<Frame> {
  return update(project, (frames) => {
    const from = frames.find((frame) => frame.page === source);
    const moved = frames.find((frame) => frame.page === page);
    if (!from || !moved) throw new Error(`There is no page ${page}.`);
    const placed = { ...moved, x: from.x + from.width + GAP, y: from.y };
    const others = frames.filter((frame) => frame.id !== moved.id);
    for (
      let blocker;
      (blocker = others.find((each) => overlap(placed, each)));
    ) {
      placed.x = blocker.x + blocker.width + GAP;
    }
    return {
      frames: frames.map((frame) => (frame.id === moved.id ? placed : frame)),
      result: placed,
    };
  });
}

/** One more frame for a page that exists, such as a phone-width view. */
export function addFrame(
  project: Project,
  page: string,
  size: Partial<typeof DEFAULT_SIZE> = {},
): Promise<Frame> {
  const wrong = invalidPlace(size);
  if (wrong) return Promise.reject(new Error(wrong));
  return update(project, (frames) => {
    if (!frames.some((frame) => frame.page === page)) {
      throw new Error(`There is no page ${page}.`);
    }
    if (frames.length >= MAX_FRAMES) {
      throw new Error(
        `The canvas holds at most ${MAX_FRAMES} frames, and it has ${frames.length}. Remove a frame first.`,
      );
    }
    const frame = {
      id: nextId(frames),
      page,
      ...placeNew(frames, { ...DEFAULT_SIZE, ...size }),
    };
    return { frames: [...frames, frame], result: frame };
  });
}

/** Move or resize a frame. Values left out stay as they are. */
export function placeFrame(
  project: Project,
  id: string,
  place: Partial<Pick<Frame, "x" | "y" | "width" | "height">>,
): Promise<Frame> {
  const wrong = invalidPlace(place);
  if (wrong) return Promise.reject(new Error(wrong));
  return update(project, (frames) => {
    const frame = find(frames, id);
    for (const key of ["x", "y", "width", "height"] as const) {
      if (place[key] !== undefined) frame[key] = place[key];
    }
    return { frames, result: frame };
  });
}

/**
 * Take a frame off the canvas. The page stays; a page's last frame cannot be
 * removed, because every page has one (delete the page instead).
 */
export function removeFrame(project: Project, id: string): Promise<void> {
  return update(project, (frames) => {
    const frame = find(frames, id);
    if (frames.filter((other) => other.page === frame.page).length === 1) {
      throw new Error(
        `${id} is the only frame of ${frame.page}. Every page has a frame; delete the page to remove it.`,
      );
    }
    return {
      frames: frames.filter((other) => other !== frame),
      result: undefined,
    };
  });
}
