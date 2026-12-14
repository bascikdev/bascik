/**
 * The navigator's Pages list, and `list_pages`: every page and dynamic route
 * template of the site as a tree by URL, in R1 order (page-order.ts), with
 * the names a person reads (Simple) and the paths a developer reads
 * (Advanced). Collin, 14 Dec 2026: "let me go to my pages, let me see my
 * components ... a huge thing missing"; his decision the same day: Simple
 * mode shows blog posts in the navigator as a "Blog posts" folder.
 *
 * Name rules (no guessing):
 * - A page: Home for `/`, "Page not found" for /404, "Server error" for
 *   /500, else its path's last part in plain words (`about-us` is "About
 *   us"; a folder's index is the folder's name).
 * - A template: when it is the site's one `[slug]` template and the site
 *   keeps articles (`content/posts`), "Blog posts", wherever its folder is
 *   (his decision above); else what it makes. In a folder named in the
 *   plural, when its singular is certain (`singular`), one page per one
 *   of them: "One page per tag" for tags/[tag], "One page per category"
 *   for categories/[c]. In another folder, "Pages in <folder>" ("Pages in
 *   Shop": the folder does not say what each page is). At the site's root, "One page per item". Never
 *   the dynamic part's own name (slug, id, tag): that is a developer's
 *   word, for Advanced.
 * - A folder with pages but no page of its own gets a row of its own,
 *   which opens nothing, so the tree has no gap; except a folder holding
 *   only one template, which its template's row stands for ("One page per
 *   tag" already says the folder).
 */
import { readFile } from "node:fs/promises";
import { loadCanvas } from "./canvas.ts";
import { lastChange } from "./changes.ts";
import { isErrorPage, isTemplate, routeOf, segmentsOf } from "./page-order.ts";
import { listSitePages, sitePageFile, type Project } from "./project.ts";
import { articleTemplate, routeCounts, type Built } from "./routes.ts";

/** How long an agent's change marks its pages: 10 minutes. */
export const CHANGED_FOR_MS = 10 * 60 * 1000;
/** The most rows one call lists. */
export const MAX_ROWS = 500;

export interface PageRow {
  /** The file under src/pages; "" for a folder row. */
  page: string;
  route: string;
  /** The plain name (Simple mode). */
  name: string;
  kind: "home" | "page" | "template" | "error" | "folder";
  /** How deep in the tree: 0 for Home and the site's top level. */
  depth: number;
  /** Per-request scripts on the page itself: "server", "stream". */
  live: ("server" | "stream")[];
  /** For a template: how many pages the last build made; null with no build. */
  routes?: number | null;
  /** True when it is one of the site's articles' template ("Blog posts"). */
  articles?: boolean;
  /** True when a frame on the canvas shows it. */
  onCanvas: boolean;
  /** True when an agent changed it in the last CHANGED_FOR_MS. */
  changed: boolean;
}

export interface PageTree {
  /** Rows in the whole list (with the folder filter), before paging. */
  total: number;
  offset: number;
  rows: PageRow[];
  /** The build the route counts came from, or null. */
  built: Omit<Built, "urls"> | null;
}

/** "about-us" → "About us". */
const plain = (name: string): string => {
  const words = name.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Words ending "ies" whose one is "-y" (cookies, movies and series are
 * not): only these are made singular. */
const IES_TO_Y = new Set([
  "activities",
  "categories",
  "cities",
  "communities",
  "companies",
  "countries",
  "entries",
  "families",
  "galleries",
  "libraries",
  "properties",
  "stories",
  "studies",
]);
/** Ends like a plural, but the singular is not what the rules make. */
const NOT_PLURAL = new Set(["caches", "news", "niches"]);

/**
 * The singular of a folder's name, only when it is certain; else null and
 * the template is "Pages in <folder>". The rules, in order:
 * - Not plural: NOT_PLURAL, and words ending "ics" (physics).
 * - "ies": only the IES_TO_Y words, "y" for "ies".
 * - "sses", "ches", "shes", "xes": the "es" goes (classes, branches, boxes).
 * - "es" after b, c, d, f, g, k, l, m, n, p, r or t: the "s" goes
 *   (articles, pages, notes). Not after s, u, z, o or v (statuses,
 *   quizzes, heroes, lives).
 * - "s" after any other consonant but n (tags, books, days): the "s"
 *   goes. Not after a vowel, s or n (atlas, kudos, bonus, glass, lens).
 * O(1) per word.
 */
export function singular(word: string): string | null {
  if (NOT_PLURAL.has(word) || word.endsWith("ics")) return null;
  if (word.endsWith("ies")) {
    return IES_TO_Y.has(word) ? `${word.slice(0, -3)}y` : null;
  }
  if (/(ss|ch|sh|x)es$/.test(word)) return word.slice(0, -2);
  if (/[bcdfgklmnprt]es$/.test(word)) return word.slice(0, -1);
  if (/[^aeiousn]s$/.test(word)) return word.slice(0, -1);
  return null;
}

/** A page's plain name (the rules above). */
export function pageTitle(
  page: string,
  articleTemplate: string | null,
): string {
  const route = routeOf(page);
  if (route === "/") return "Home";
  if (route === "/404") return "Page not found";
  if (route === "/500") return "Server error";
  const segments = segmentsOf(route);
  if (isTemplate(page)) {
    if (page === articleTemplate) return "Blog posts";
    const folder = segments
      .slice(
        0,
        segments.findIndex((segment) => segment.startsWith("[")),
      )
      .at(-1);
    if (!folder) return "One page per item";
    const one = singular(folder.replace(/[-_]+/g, " ").toLowerCase());
    return one ? `One page per ${one}` : `Pages in ${plain(folder)}`;
  }
  return plain(segments.at(-1)!);
}

const LIVE = /<script\b[^>]*\bdata-bascik-(server|stream)\b/g;

/** The per-request script kinds a page's own source holds. */
export const liveKinds = (source: string): ("server" | "stream")[] =>
  [...new Set([...source.matchAll(LIVE)].map((match) => match[1]!))].sort() as (
    "server" | "stream"
  )[];

/**
 * The rows, in order: each page or template, with a folder row before the
 * first page of a folder that has no page of its own. O(pages · depth)
 * plus reading each page once.
 */
export async function pageRows(project: Project): Promise<{
  rows: PageRow[];
  built: Omit<Built, "urls"> | null;
}> {
  const pages = await listSitePages(project);
  const articles = articleTemplate(project, pages);
  const templates = pages.filter(isTemplate);
  const { built, counts } = await routeCounts(project, templates);
  const framed = new Set(
    (await loadCanvas(project)).map((frame) => frame.page),
  );
  const change = await lastChange(project);
  const recent =
    change && Date.now() - Date.parse(change.at) < CHANGED_FOR_MS
      ? new Set(change.pages)
      : new Set<string>();
  const ownFolders = new Set(
    pages
      .filter((page) => routeOf(page).endsWith("/"))
      .map((page) => routeOf(page)),
  );
  // How many pages each folder holds, at any depth: a folder holding only
  // one template directly gets no row (the rules above). O(pages · depth).
  const inFolder = new Map<string, number>();
  for (const page of pages) {
    const segments = segmentsOf(routeOf(page));
    for (let depth = 0; depth < segments.length - 1; depth++) {
      const folder = `/${segments.slice(0, depth + 1).join("/")}/`;
      inFolder.set(folder, (inFolder.get(folder) ?? 0) + 1);
    }
  }
  const shownFolders = new Set<string>();
  const rows: PageRow[] = [];
  for (const page of pages) {
    const route = routeOf(page);
    const segments = segmentsOf(route);
    // The folders this page is in, each needing a row before it.
    // `/blog/` and `/about` are top level (0), `/blog/tags/` is 1 deep.
    const inside = Math.max(0, segments.length - 1);
    const own = `/${segments.slice(0, inside).join("/")}/`;
    const standsFor =
      isTemplate(page) &&
      inside > 0 &&
      !ownFolders.has(own) &&
      inFolder.get(own) === 1;
    for (let depth = 0; depth < inside - (standsFor ? 1 : 0); depth++) {
      const folder = `/${segments.slice(0, depth + 1).join("/")}/`;
      if (ownFolders.has(folder) || shownFolders.has(folder)) continue;
      shownFolders.add(folder);
      rows.push({
        page: "",
        route: folder,
        name: plain(segments[depth]!),
        kind: "folder",
        depth,
        live: [],
        onCanvas: false,
        changed: false,
      });
    }
    let source = "";
    try {
      source = await readFile(sitePageFile(project, page), "utf8");
    } catch {
      // Gone since it was listed: listed without its labels.
    }
    rows.push({
      page,
      route,
      name: pageTitle(page, articles),
      kind:
        route === "/"
          ? "home"
          : isErrorPage(page)
            ? "error"
            : isTemplate(page)
              ? "template"
              : "page",
      depth:
        route === "/" || isErrorPage(page) ? 0 : inside - (standsFor ? 1 : 0),
      live: liveKinds(source),
      ...(isTemplate(page)
        ? {
            routes: built ? (counts.get(page) ?? 0) : null,
            ...(page === articles ? { articles: true } : {}),
          }
        : {}),
      onCanvas: framed.has(page),
      changed: recent.has(page),
    });
  }
  return { rows, built };
}

/**
 * The tree, or the part of it in `folder` (a route such as /blog/), `limit`
 * rows (at most MAX_ROWS) from `offset`.
 */
export async function pageTree(
  project: Project,
  options: {
    folder?: string;
    offset?: number;
    limit?: number;
    /** Words to find: in the plain name, the URL or the file, any case. */
    find?: string;
  } = {},
): Promise<PageTree> {
  const offset = options.offset ?? 0;
  const limit = options.limit ?? 100;
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error("offset must be a whole number, 0 or more.");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ROWS) {
    throw new Error(`limit must be a whole number from 1 to ${MAX_ROWS}.`);
  }
  const folder = options.folder;
  if (folder !== undefined && !/^\/(?:[^/]+\/)*$/.test(folder)) {
    throw new Error(
      `folder is a URL folder such as /blog/, starting and ending with /, not ${JSON.stringify(folder)}.`,
    );
  }
  const { rows, built } = await pageRows(project);
  const words = (options.find ?? "").trim().toLowerCase();
  const kept = rows.filter(
    (row) =>
      (folder === undefined ||
        folder === "/" ||
        row.route.startsWith(folder)) &&
      (words === "" ||
        // A folder row is kept only when it is itself found.
        `${row.name}\n${row.route}\n${row.page}`.toLowerCase().includes(words)),
  );
  return {
    total: kept.length,
    offset,
    rows: kept.slice(offset, offset + limit),
    built,
  };
}
