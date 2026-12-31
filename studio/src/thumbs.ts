/**
 * The pictures View > All pages shows (Collin, 14 Dec 2026: "View > All
 * pages shows thumbnails; clicking one opens it live"). A thumbnail is a
 * screenshot of the page from the project's dev server, in the Chromium the
 * review uses (review/browser.ts), at a desktop's 1280 × 800 drawn at a
 * quarter of its pixels (320 × 200, a JPEG of a few KB), so a grid of 24
 * costs pictures, not 24 live pages with a live-reload connection each.
 *
 * The rules:
 * - Kept in `.bascik/studio/thumbs/`, one file per page (and route), with
 *   the site's stamp (the newest modified time of any file under `src`,
 *   the component roots and `content`) in its name. A picture is used again
 *   while the stamp is the same; any change to the site makes new ones as
 *   they are asked for. The stamp is read at most once a second.
 * - One picture is taken at a time, in order of asking; the browser starts
 *   at the first and closes after IDLE_MS with nothing asked.
 * - A page that does not load in LOAD_TIMEOUT_MS gets no picture: the
 *   error says so, and the grid shows the page's name in its place.
 *
 * Measured (14 Dec 2026, an Apple M5 Max, the made-up Larkspur Books site
 * of e2e/navigator-fixture, seven pages through GET /api/thumb with
 * src/thumb-cost.ts):
 * the first picture 0.31 s (the browser starting included), each one after
 * 0.15 to 0.19 s, a picture 2.9 to 5.3 KB; a picture already kept 2 ms.
 * So a grid of 24 the site has not changed since is 24 file reads, and
 * after a change about 4 s of pictures, drawn as each arrives.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { launchChromium } from "./review/browser.ts";
import { isMissing, temporaryName, type Project } from "./project.ts";

export const THUMB_VIEWPORT = { width: 1280, height: 800 };
/** Drawn at a quarter of the pixels: 320 × 200. */
export const THUMB_SCALE = 0.25;
const LOAD_TIMEOUT_MS = 15_000;
const IDLE_MS = 60_000;
const STAMP_MS = 1_000;

const thumbsFolder = (project: Project): string =>
  join(project.root, ".bascik", "studio", "thumbs");

/** The newest modified time of the site's sources. O(files). */
async function newest(dirs: readonly string[]): Promise<number> {
  let latest = 0;
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const entries = await readdir(dir, {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      try {
        const { mtimeMs } = await stat(join(entry.parentPath, entry.name));
        if (mtimeMs > latest) latest = mtimeMs;
      } catch (error) {
        // Gone since it was listed, as a save's temporary file is.
        if (!isMissing(error)) throw error;
      }
    }
  }
  return latest;
}

let stampCache: { root: string; at: number; stamp: string } | null = null;

/** The site's stamp (see the rules), read at most once a second. */
export async function siteStamp(project: Project): Promise<string> {
  if (
    stampCache?.root === project.root &&
    Date.now() - stampCache.at < STAMP_MS
  ) {
    return stampCache.stamp;
  }
  const stamp = String(
    Math.floor(
      await newest([
        join(project.root, "src"),
        join(project.root, "content"),
        ...project.componentRoots,
      ]),
    ),
  );
  stampCache = { root: project.root, at: Date.now(), stamp };
  return stamp;
}

let browser: Promise<Browser> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
let line: Promise<unknown> = Promise.resolve();

function keepBrowser(): Promise<Browser> {
  if (idle) clearTimeout(idle);
  browser ??= launchChromium();
  idle = setTimeout(() => {
    const closing = browser;
    browser = null;
    void closing?.then((each) => each.close()).catch(() => undefined);
  }, IDLE_MS);
  idle.unref?.();
  return browser;
}

/**
 * The thumbnail of the page at `route` on the dev server at `serverUrl`,
 * as JPEG bytes: from the folder when the site has not changed since it was
 * taken, else taken now (in line behind any other).
 */
export async function thumbnail(
  project: Project,
  serverUrl: string,
  route: string,
): Promise<Buffer> {
  if (!route.startsWith("/") || route.includes("\\") || route.includes("..")) {
    throw new Error(`${route} is not a page's address.`);
  }
  const stamp = await siteStamp(project);
  const key = createHash("sha256").update(route).digest("hex").slice(0, 16);
  const file = join(thumbsFolder(project), `${key}-${stamp}.jpg`);
  if (existsSync(file)) return readFile(file);
  const taken = line.then(() => take(serverUrl, route));
  line = taken.catch(() => undefined);
  const bytes = await taken;
  await mkdir(thumbsFolder(project), { recursive: true });
  // Older pictures of this page go; the folder holds one per page.
  for (const old of await readdir(thumbsFolder(project))) {
    if (old.startsWith(`${key}-`)) {
      await rm(join(thumbsFolder(project), old), { force: true });
    }
  }
  const temporary = temporaryName(file);
  await writeFile(temporary, bytes);
  await rename(temporary, file);
  return bytes;
}

async function take(serverUrl: string, route: string): Promise<Buffer> {
  const context = await (
    await keepBrowser()
  ).newContext({
    viewport: THUMB_VIEWPORT,
    deviceScaleFactor: THUMB_SCALE,
  });
  try {
    const tab = await context.newPage();
    try {
      await tab.goto(new URL(route, serverUrl).href, {
        waitUntil: "load",
        timeout: LOAD_TIMEOUT_MS,
      });
    } catch {
      throw new Error(
        `${route} did not load in ${LOAD_TIMEOUT_MS / 1000} seconds, so it has no picture.`,
      );
    }
    return await tab.screenshot({ type: "jpeg", quality: 70 });
  } finally {
    await context.close();
  }
}
