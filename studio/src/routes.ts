/**
 * The pages a dynamic route template makes (`blog/[slug]/index.html` makes
 * `/blog/hello-world/`, `/blog/second-post/`, ...), for the navigator and
 * `list_routes` (Collin, 14 Dec 2026: dynamic pages, "slugs ... especially
 * with a blog ... show that and be navigable").
 *
 * Where they come from, in this order, and nothing else (the studio never
 * runs a routes script itself or guesses a URL):
 *
 * 1. The newest of two builds' output folders: the site's own
 *    (`directory.out` in its config, `dist` by default, as `bascik --build`
 *    leaves it) and the studio's (`.bascik/studio/build`, written by
 *    `buildSite` below, which never touches the site's own). "Newest" is the
 *    folder's modified time: a build removes and writes its folder again.
 *    Each `.html` file in it is a page's URL (`blog/x/index.html` is
 *    `/blog/x/`), and a URL belongs to the most specific template that makes
 *    it (page-order.ts, `templateFor`). This is the list Bascik's own
 *    `readSiteGraph()` reads its public files from (`publicFiles`); the
 *    studio reads the folder directly because `readSiteGraph` loads the
 *    project's config into the calling process as Bascik's one config, and
 *    compiles every server script, to answer a question the folder answers.
 * 2. No build: no list. The navigator then says "Build the site to list its
 *    posts" and offers `buildSite`.
 *
 * Bascik's route graph (`bascik --graph --json` and the dev server's
 * `/__bascik/graph.json`, draft PR #396, branch route-graph-2026-12-14)
 * replaces (1) once it is in the release branch this studio builds on; it
 * is not yet.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, open, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { routeOf, templateFor } from "./page-order.ts";
import {
  configFile,
  listPages,
  listTemplates,
  type Project,
} from "./project.ts";

/** The most files read from a build: far more pages than a site has. */
export const MAX_BUILT_FILES = 100_000;
/** The most routes one call lists. */
export const PAGE_OF_ROUTES = 50;
/** How long a build may run before it is stopped. */
export const BUILD_TIMEOUT_MS = 180_000;

export interface Built {
  /** "site" for the site's own output folder, "studio" for the studio's. */
  from: "site" | "studio";
  /** The folder, from the project's folder. */
  folder: string;
  /** When it was built (the folder's modified time), ISO. */
  at: string;
  /** Every page URL in it, sorted by code unit. */
  urls: string[];
}

/**
 * The site's address in the studio's own build when the person has set none:
 * the one a new project's Playwright config falls back to. That build is
 * never published; a script that makes a feed only needs some address.
 */
const PLACEHOLDER_SITE_URL = "http://localhost:8080";

/** The studio's own build folder, never the site's. */
export const studioBuildFolder = (project: Project): string =>
  join(project.root, ".bascik", "studio", "build");

/**
 * The site's own output folder: `directory.out` of the config's default
 * export (what `bascik --build` writes), else `dist`. The config is
 * imported, as configuredComponentRoots imports it.
 */
export async function siteOutFolder(project: Project): Promise<string> {
  const file = configFile(project.root);
  let out: unknown;
  if (file) {
    try {
      const config = await import(pathToFileURL(file).href);
      out = config.default?.directory?.out;
    } catch {
      // A config that does not load is the dev server's error to show;
      // the default folder is read meanwhile.
    }
  }
  return join(project.root, typeof out === "string" && out ? out : "dist");
}

/** A built file's URL: `index.html` is `/`, `a/index.html` is `/a/`, `a.html` is `/a`. */
export function urlOfBuiltFile(file: string): string {
  const path = file.replace(/\.html$/, "");
  if (path === "index") return "/";
  return path.endsWith("/index") ? `/${path.slice(0, -5)}` : `/${path}`;
}

/** Every `.html` file under `dir`, from it, `/` between folders, skipping dot folders. */
async function builtFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".html")) continue;
    const file = relative(dir, join(entry.parentPath, entry.name))
      .split(sep)
      .join("/");
    if (file.split("/").some((part) => part.startsWith("."))) continue;
    found.push(file);
    if (found.length >= MAX_BUILT_FILES) break;
  }
  return found;
}

/**
 * How long a folder's list is used again while its modified time stays.
 * A folder's time changes when a page is added at its top only, and the
 * dev server writes its pages one by one, deeper down too, so the list is
 * read again after this long whatever the time says: one listing of the
 * folder at most every 2 s.
 */
export const BUILD_REREAD_MS = 2_000;

/** The last read of each folder: its modified time, its URLs, when read. */
const cache = new Map<
  string,
  { mtime: number; urls: string[]; readAt: number }
>();

/** The newest build's pages, or null when neither folder is there. */
export async function lastBuild(project: Project): Promise<Built | null> {
  const candidates: { from: Built["from"]; dir: string }[] = [
    { from: "site", dir: await siteOutFolder(project) },
    { from: "studio", dir: studioBuildFolder(project) },
  ];
  let best: { from: Built["from"]; dir: string; mtime: number } | null = null;
  for (const candidate of candidates) {
    if (!existsSync(candidate.dir)) continue;
    const { mtimeMs } = await stat(candidate.dir);
    if (!best || mtimeMs > best.mtime) best = { ...candidate, mtime: mtimeMs };
  }
  if (!best) return null;
  const kept = cache.get(best.dir);
  let urls =
    kept?.mtime === best.mtime && Date.now() - kept.readAt < BUILD_REREAD_MS
      ? kept.urls
      : null;
  if (!urls) {
    urls = (await builtFiles(best.dir)).map(urlOfBuiltFile).sort();
    cache.set(best.dir, { mtime: best.mtime, urls, readAt: Date.now() });
  }
  return {
    from: best.from,
    folder: relative(project.root, best.dir).split(sep).join("/"),
    at: new Date(best.mtime).toISOString(),
    urls,
  };
}

/**
 * The URLs of the site's static pages: a built file at one of them is that
 * page's output, never a template's (Bascik serves a static page before a
 * dynamic route).
 */
const staticRoutes = async (project: Project): Promise<Set<string>> =>
  new Set((await listPages(project)).map(routeOf));

/** "hello-world" → "Hello world": a URL's last part in plain words. */
export const instanceName = (url: string): string => {
  const last = decodeURIComponent(url.split("/").filter(Boolean).at(-1) ?? url);
  const words = last.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The most of a built page read for its heading: its head and first part. */
export const HEADING_BYTES = 32_768;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * A built page's first `<h1>`, as plain words, or null when it has none:
 * what the page calls itself ("On reading aloud"), which its URL's words
 * ("Reading aloud") only guess at. Tags inside are dropped; the usual
 * character references are read.
 */
export function headingOf(html: string): string | null {
  const inner = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1];
  if (inner === undefined) return null;
  const words = inner
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
      const code =
        name[1] === "x" || name[1] === "X"
          ? parseInt(name.slice(2), 16)
          : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
  return words || null;
}

/** The built file a URL is served from: the inverse of urlOfBuiltFile. */
export const builtFileOf = (url: string): string =>
  url === "/"
    ? "index.html"
    : url.endsWith("/")
      ? `${url.slice(1)}index.html`
      : `${url.slice(1)}.html`;

/** Headings read, by build folder and its time, then URL. */
const headings = new Map<string, Map<string, string | null>>();

/**
 * The names of built pages: each one's heading (headingOf), else its URL's
 * words (instanceName). At most HEADING_BYTES are read from each file, and
 * a heading is read once per build. O(urls).
 */
export async function routeNames(
  project: Project,
  urls: readonly string[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const build = await lastBuild(project);
  const key = build ? JSON.stringify([build.folder, build.at]) : "";
  if (build && !headings.has(key)) {
    headings.clear();
    headings.set(key, new Map());
  }
  const known = headings.get(key);
  for (const url of urls) {
    let heading = known?.get(url);
    if (build && known && heading === undefined) {
      heading = null;
      try {
        const file = await open(
          join(project.root, build.folder, builtFileOf(url)),
        );
        try {
          const buffer = Buffer.alloc(HEADING_BYTES);
          const { bytesRead } = await file.read(buffer, 0, HEADING_BYTES, 0);
          heading = headingOf(buffer.toString("utf8", 0, bytesRead));
        } finally {
          await file.close();
        }
      } catch {
        // A page removed since the build is named by its URL.
      }
      known.set(url, heading);
    }
    names.set(url, heading ?? instanceName(url));
  }
  return names;
}

export interface RouteList {
  template: string;
  /** Where the list came from; null when there is no build to read. */
  built: Omit<Built, "urls"> | null;
  total: number;
  offset: number;
  routes: { url: string; name: string }[];
}

/**
 * The pages `template` makes, from the last build, `limit` (at most 50)
 * from `offset`, sorted by URL. O(built pages · templates).
 */
export async function listRoutes(
  project: Project,
  template: string,
  offset = 0,
  limit = PAGE_OF_ROUTES,
): Promise<RouteList> {
  const templates = await listTemplates(project);
  if (!templates.includes(template)) {
    throw new Error(
      `${template} is not one of this site's dynamic routes. They are: ${templates.join(", ") || "none"}.`,
    );
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error("offset must be a whole number, 0 or more.");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE_OF_ROUTES) {
    throw new Error(
      `limit must be a whole number from 1 to ${PAGE_OF_ROUTES}.`,
    );
  }
  const build = await lastBuild(project);
  if (!build) return { template, built: null, total: 0, offset, routes: [] };
  const own = await staticRoutes(project);
  const mine = build.urls.filter(
    (url) => !own.has(url) && templateFor(templates, url) === template,
  );
  const { urls: _urls, ...built } = build;
  const shown = mine.slice(offset, offset + limit);
  const names = await routeNames(project, shown);
  return {
    template,
    built,
    total: mine.length,
    offset,
    routes: shown.map((url) => ({ url, name: names.get(url)! })),
  };
}

/** How many pages each template made in the last build. O(built · templates). */
export async function routeCounts(
  project: Project,
  templates: readonly string[],
): Promise<{ built: Omit<Built, "urls"> | null; counts: Map<string, number> }> {
  const counts = new Map(templates.map((template) => [template, 0]));
  const build = await lastBuild(project);
  if (!build) return { built: null, counts };
  const own = await staticRoutes(project);
  for (const url of build.urls) {
    if (own.has(url)) continue;
    const template = templateFor(templates, url);
    if (template) counts.set(template, counts.get(template)! + 1);
  }
  const { urls: _urls, ...built } = build;
  return { built, counts };
}

/** The Bascik CLI the studio depends on: `bin/bascik.js` in its folder. */
export function bascikBin(): string {
  let dir = dirname(
    fileURLToPath(import.meta.resolve("@bascik/bascik/config")),
  );
  while (!existsSync(join(dir, "package.json"))) dir = dirname(dir);
  return join(dir, "bin", "bascik.js");
}

let building: Promise<BuildResult> | null = null;

export interface BuildResult {
  ok: boolean;
  /** Milliseconds it ran. */
  ms: number;
  /** The last lines it printed (at most 40), for a failure's reason. */
  output: string;
}

/**
 * Build the site into the studio's own folder, to list its dynamic pages:
 * `bascik --build` with the project's config, its output folder moved to
 * `.bascik/studio/build` and the sitemap and robots off (the list does not
 * need them). The site's scripts get its address as the person set it, else
 * PLACEHOLDER_SITE_URL. The site's own output folder is never touched. One
 * build at a time: a second call while one runs gets the same result.
 * Stopped after BUILD_TIMEOUT_MS.
 */
export function buildSite(project: Project): Promise<BuildResult> {
  building ??= run(project).finally(() => (building = null));
  return building;
}

async function run(project: Project): Promise<BuildResult> {
  const own = configFile(project.root);
  const config = join(project.root, ".bascik", "studio", "build.config.mjs");
  await mkdir(dirname(config), { recursive: true });
  await writeFile(
    config,
    [
      "// Written by bascik-studio for its own build of the site. Do not edit.",
      // Bascik has read the environment and .env before it loads this file,
      // so an address set in either is kept. The project's config is
      // imported after this line because it may read the address too.
      `process.env.BASCIK_SITE_URL ||= ${JSON.stringify(PLACEHOLDER_SITE_URL)};`,
      own
        ? `const original = await import(${JSON.stringify(pathToFileURL(own).href)});`
        : "const original = {};",
      "const config = original.default ?? {};",
      "export default {",
      "  ...config,",
      `  directory: { ...config.directory, out: ${JSON.stringify(relative(project.root, studioBuildFolder(project)).split(sep).join("/"))} },`,
      "  generate: { ...config.generate, sitemap: false, robots: false },",
      "};",
      "",
    ].join("\n"),
  );
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [bascikBin(), "--build", "--config", config],
      {
        cwd: project.root,
        env: { ...process.env, NO_COLOR: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const lines: string[] = [];
    const keep = (chunk: Buffer) => {
      lines.push(...chunk.toString("utf8").split("\n").filter(Boolean));
      if (lines.length > 40) lines.splice(0, lines.length - 40);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      lines.push(`Stopped after ${BUILD_TIMEOUT_MS / 1000} seconds.`);
      child.kill();
    }, BUILD_TIMEOUT_MS);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      resolve({ ok, ms: Date.now() - started, output: lines.join("\n") });
    };
    child.on("error", (error) => {
      lines.push(error.message);
      done(false);
    });
    child.on("close", (code) => done(code === 0));
  });
}

/**
 * The template the site's articles are shown with: its one template with a
 * `[slug]` part, when it keeps articles in content/posts (posts.ts reads
 * the same folder). Else null.
 */
export function articleTemplate(
  project: Project,
  pages: readonly string[],
): string | null {
  if (!existsSync(join(project.root, "content", "posts"))) return null;
  const slugs = pages.filter((page) => /(^|\/)\[slug\](\/|\.html$)/.test(page));
  return slugs.length === 1 ? slugs[0]! : null;
}
