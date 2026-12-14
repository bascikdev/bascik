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
 *
 * What the canvas holds (called R2 wherever the studio cites it; Collin, 14 Dec 2026:
 * "What if you have a huge amount of pages? I wouldn't default to all"):
 * only the frames someone opened, from the navigator, View, or an agent's
 * open_page. A project opened for the first time shows Home alone (no Home:
 * the first page in R1 order, page-order.ts). A page added later gets no
 * frame of its own.
 *
 * Who placed a frame (R2a; Collin, 14 Dec 2026, of a canvas saved before
 * R2: "weird that you have Not found as the first one ... the index should
 * be the first one"): a frame the person moved or resized (by dragging,
 * the arrow keys, or an agent's move_frame) carries `"moved": true`, and
 * the studio never moves it again. A frame without it the studio placed.
 * A `studio.json` from before version 3 does not say: when the canvas
 * first loads it, once, frames the studio placed (canvas-upgrade.ts says
 * how that is told, from the old layout's own places) are trimmed to
 * Home's (no Home: the opening page's) and laid out again from the top
 * left (after the person's frames, where that spot is theirs); frames the person placed stay exactly where they are, marked
 * moved. Which pages the person opened a version 1 file cannot say (the
 * old studio gave every page a frame), so Home alone stays of those; a
 * version 2 file that frames only some pages was written under R2, and
 * keeps them all (upgradeFrames says how the two are told apart). The file
 * is written back once, as version 3; a version 3 file is never upgraded
 * again.
 */
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  listSitePages,
  sitePageFile,
  temporaryName,
  type Project,
} from "./project.ts";
import { placedByOldLayout } from "./canvas-upgrade.ts";
import {
  comparePages,
  isTemplate,
  routeMatches,
  routeOf,
} from "./page-order.ts";
import { saved, textBefore } from "./saves.ts";

export interface Frame {
  /** `f1`, `f2`, ...: one frame per id. */
  id: string;
  /** A page, or a dynamic route template (`blog/[slug]/index.html`). */
  page: string;
  /**
   * For a template's frame: which of its pages it shows, as a URL path
   * (`/blog/hello-world/`). Absent for a page, whose URL is its own.
   */
  route?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** True once the person moved or resized it (R2a); absent when the
      studio placed it. */
  moved?: true;
}

/** The version `studio.json` is written as: 3 since frames say who placed
    them (R2a). */
export const CANVAS_VERSION = 3;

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
 * that with room for each page's own requests. Frames exist only for
 * pages someone opened, so this caps every frame, whatever the site's size.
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
  if (frame.moved !== undefined && typeof frame.moved !== "boolean") {
    throw new Error(
      `studio.json holds a frame the studio cannot read: ${JSON.stringify(value)}. Fix or remove it.`,
    );
  }
  const moved = frame.moved === true ? { moved: true as const } : {};
  if (frame.route !== undefined) {
    if (
      typeof frame.route !== "string" ||
      !frame.route.startsWith("/") ||
      frame.route.includes("\\") ||
      frame.route.split("/").some((part) => part === ".." || part === ".")
    ) {
      throw new Error(
        `studio.json holds a frame the studio cannot read: ${JSON.stringify(value)}. Fix or remove it.`,
      );
    }
    return { id, page, route: frame.route, x, y, width, height, ...moved };
  }
  return { id, page, x, y, width, height, ...moved };
}

/**
 * The frames as the file has them, and whether the file is from before
 * version 3 (so needs the R2a upgrade). No file is an empty canvas, with
 * nothing to upgrade.
 */
async function readFrames(
  project: Project,
): Promise<{ frames: Frame[]; old: boolean; version?: number }> {
  const file = canvasFile(project);
  if (!existsSync(file)) return { frames: [], old: false };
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
  const version = (parsed as { version?: unknown }).version;
  const known = typeof version === "number" ? version : undefined;
  return {
    frames: frames.map(checkFrame),
    old: known === undefined || known < CANVAS_VERSION,
    version: known,
  };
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

/** The URL a frame loads: its instance's for a template, else its page's. */
export const frameRoute = (frame: Pick<Frame, "page" | "route">): string =>
  frame.route ?? routeOf(frame.page);

/** True when a frame's route is one its page can show. */
const routeFits = (frame: Pick<Frame, "page" | "route">): boolean =>
  isTemplate(frame.page)
    ? frame.route !== undefined && routeMatches(frame.page, frame.route)
    : frame.route === undefined;

/** The page a canvas with no frames opens on: Home, else the first static
    page in R1 order (`pages` is in that order), else the first. */
export const openingPage = (pages: readonly string[]): string | undefined =>
  pages.find((page) => routeOf(page) === "/") ??
  pages.find((page) => !isTemplate(page)) ??
  undefined;

/**
 * The canvas for the pages there are now (R2): a frame whose page is gone
 * (or whose route its template no longer makes the shape of) is left out;
 * no page gets a frame of its own; a canvas left empty gets the opening
 * page's. O(frames + pages).
 */
export function reconcile(frames: Frame[], pages: string[]): Frame[] {
  const known = new Set(pages);
  const kept = frames.filter(
    (frame) => known.has(frame.page) && routeFits(frame),
  );
  const first = openingPage(pages);
  if (kept.length > 0 || first === undefined) return kept;
  return [{ id: nextId(frames), page: first, ...placeNew([], DEFAULT_SIZE) }];
}

/**
 * R2a for a file from before version 3 (the module's comment states it).
 * `pages` in R1 order; `version` the file's (undefined for version 1).
 * Ids are kept, so "frame f6" still names the same frame. The studio's
 * frames come first, Home's in R1 order; the person's follow in the
 * file's order. O(frames squared), from placedByOldLayout and placeNew; a
 * canvas holds at most MAX_FRAMES.
 */
export function upgradeFrames(
  frames: readonly Frame[],
  pages: readonly string[],
  version?: number,
): Frame[] {
  const byStudio = placedByOldLayout(frames);
  const persons: Frame[] = frames
    .filter((_, i) => !byStudio[i])
    .map((frame) => ({ ...frame, moved: true }));
  // A version 2 file that frames only some pages was written under R2, so
  // its frames are pages someone opened: all kept where they are, the
  // person's marked. Version 1, or a version 2 file still framing every
  // page (one the old studio laid out, rewritten by a change since), had
  // a frame for every page whether opened or not: trimmed to Home.
  const framed = new Set(frames.map((frame) => frame.page));
  const everyPage = pages
    .filter((page) => !isTemplate(page))
    .every((page) => framed.has(page));
  if (version === 2 && !everyPage) {
    return frames.map((frame, i) =>
      byStudio[i] ? frame : { ...frame, moved: true },
    );
  }
  const home = openingPage(pages);
  const studios = frames
    .filter((frame, i) => byStudio[i] && frame.page === home)
    .sort((a, b) => comparePages(a.page, b.page));
  const laid: Frame[] = [];
  for (const frame of studios) {
    const size = { width: frame.width, height: frame.height };
    // From the top left, as a new canvas lays them; where that would sit on
    // (or within GAP beside) a frame of the person's, after theirs instead.
    const free = { ...frame, ...placeNew(laid, size) };
    laid.push(
      persons.some((theirs) => overlap(free, theirs))
        ? { ...frame, ...placeNew([...persons, ...laid], size) }
        : free,
    );
  }
  return [...laid, ...persons];
}

/** The frames in the file, upgraded (R2a) and brought in step with the
    pages there are. `old` is true when the file needs writing as version 3. */
async function current(
  project: Project,
): Promise<{ saved: Frame[]; frames: Frame[]; old: boolean }> {
  const { frames: saved, old, version } = await readFrames(project);
  const pages = await listSitePages(project);
  const upgraded = old ? upgradeFrames(saved, pages, version) : saved;
  return { saved, frames: reconcile(upgraded, pages), old };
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
  const { saved, frames, old } = await current(project);
  const known = new Set(saved.map((frame) => frame.id));
  if (!old && frames.every((frame) => known.has(frame.id))) return frames;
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
    const after =
      JSON.stringify({ version: CANVAS_VERSION, frames }, null, 2) + "\n";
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
 * copy sits beside what it was copied from. A page with no frame gets one;
 * when `source` has none, the new frame goes where placeNew puts it. A
 * frame already there is stepped past. O(frames squared) at worst; a canvas has tens.
 */
export function placeBeside(
  project: Project,
  page: string,
  source: string,
): Promise<Frame> {
  const wrong = unframeable(project, page, undefined);
  if (wrong) return Promise.reject(new Error(wrong));
  return update(project, (frames) => {
    const from = frames.find((frame) => frame.page === source);
    // Under R2 a new page has no frame yet: it gets one here.
    let moved = frames.find((frame) => frame.page === page);
    if (!moved) {
      if (frames.length >= MAX_FRAMES) {
        throw new Error(
          `The canvas holds at most ${MAX_FRAMES} frames, and it has ${frames.length}. ${page} was made; remove a frame to see it.`,
        );
      }
      moved = {
        id: nextId(frames),
        page,
        ...placeNew(
          frames,
          from ? { width: from.width, height: from.height } : DEFAULT_SIZE,
        ),
      };
      frames = [...frames, moved];
    }
    if (!from) return { frames, result: moved };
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

/**
 * What is wrong with showing `page` (at `route`, for a template) in a
 * frame, or null: the page must be there, a template needs one of its own
 * routes, and a page takes none.
 */
function unframeable(
  project: Project,
  page: string,
  route: string | undefined,
): string | null {
  let file: string;
  try {
    file = sitePageFile(project, page);
  } catch (error) {
    return (error as Error).message;
  }
  if (!existsSync(file)) return `There is no page ${page}.`;
  if (isTemplate(page)) {
    if (route === undefined) {
      return `${page} makes many pages: say which one with route, such as one list_routes gives.`;
    }
    if (!routeMatches(page, route)) {
      return `${route} is not one of the pages ${page} makes (${routeOf(page)}).`;
    }
  } else if (route !== undefined && route !== routeOf(page)) {
    return `${page} is served at ${routeOf(page)}, not ${route}.`;
  }
  return null;
}

/** One more frame for a page that exists, such as a phone-width view. */
export function addFrame(
  project: Project,
  page: string,
  size: Partial<typeof DEFAULT_SIZE> = {},
  route?: string,
): Promise<Frame> {
  const wrong = invalidPlace(size) ?? unframeable(project, page, route);
  if (wrong) return Promise.reject(new Error(wrong));
  const own = isTemplate(page) ? route : undefined;
  return update(project, (frames) => {
    if (frames.length >= MAX_FRAMES) {
      throw new Error(
        `The canvas holds at most ${MAX_FRAMES} frames, and it has ${frames.length}. Remove a frame first.`,
      );
    }
    const frame: Frame = {
      id: nextId(frames),
      page,
      ...(own !== undefined ? { route: own } : {}),
      ...placeNew(frames, { ...DEFAULT_SIZE, ...size }),
    };
    return { frames: [...frames, frame], result: frame };
  });
}

/**
 * Open a page on the canvas, as the navigator and open_page do: its frame
 * when it has one (the first, for a page at several sizes), else a new
 * frame at the desktop size. `opened` says which. Refused like addFrame.
 */
export async function openPage(
  project: Project,
  page: string,
  route?: string,
): Promise<{ frame: Frame; opened: boolean }> {
  const wrong = unframeable(project, page, route);
  if (wrong) throw new Error(wrong);
  const own = isTemplate(page) ? route : undefined;
  const there = (await loadCanvas(project)).find(
    (frame) => frame.page === page && frame.route === own,
  );
  if (there) return { frame: there, opened: false };
  return { frame: await addFrame(project, page, {}, own), opened: true };
}

/**
 * View > Close other pages: keep only the frames that show what frame `id`
 * shows (its page, and its route for a template). O(frames).
 */
export function closeOtherPages(project: Project, id: string): Promise<number> {
  return update(project, (frames) => {
    const keep = find(frames, id);
    const kept = frames.filter(
      (frame) => frame.page === keep.page && frame.route === keep.route,
    );
    return { frames: kept, result: frames.length - kept.length };
  });
}

/** Move or resize a frame. Values left out stay as they are. The frame is
    then the person's (R2a): the studio never places it again. */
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
      if (place[key] !== undefined) {
        frame[key] = place[key];
        frame.moved = true;
      }
    }
    return { frames, result: frame };
  });
}

/**
 * Take a frame off the canvas. The page stays; an open page's last frame
 * cannot be removed, so what is open always shows (View > Close other
 * pages takes whole pages off). A template's instances are told apart by
 * their route.
 */
export function removeFrame(project: Project, id: string): Promise<void> {
  return update(project, (frames) => {
    const frame = find(frames, id);
    const same = (other: Frame) =>
      other.page === frame.page && other.route === frame.route;
    if (frames.filter(same).length === 1) {
      throw new Error(
        `${id} is the only frame of ${frame.route ?? frame.page}. An open page keeps a frame; View > Close other pages takes pages off the canvas.`,
      );
    }
    return {
      frames: frames.filter((other) => other !== frame),
      result: undefined,
    };
  });
}
