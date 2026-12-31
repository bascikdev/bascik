/**
 * The order pages are listed in, everywhere the studio lists them: the
 * canvas, the navigator, View > All pages and `list_pages` (Collin, 14 Dec
 * 2026: "weird that you have Not found as the first one. The index should
 * be the first one."). One rule, called R1 wherever the studio cites it:
 *
 * 1. Rank: Home (the route `/`) first, then every other page and dynamic
 *    route template, then the error pages, whose route is exactly `/404` or
 *    `/500` (Bascik's own test, so `blog/404.html` is an ordinary page).
 * 2. Within a rank, by route, segment by segment: a folder's own page
 *    before what is inside it (`/blog/` before `/blog/tags/`); a static
 *    segment before a `[param]` before a `[...rest]` beside it, as Bascik
 *    matches routes; segments of one kind by plain code-unit order (no
 *    locale, so every machine gives the same order).
 * 3. Two pages with the same route (`about.html` and `about/index.html`,
 *    which Bascik warns about) by their file names, so the order is total.
 *
 * Pure, no Node imports. O(n log n · d) for n pages of depth d.
 */

/**
 * A page or template name: its path under the pages folder, `/` between
 * folders, ending in `.html`. A segment is a plain name (lowercase letters,
 * digits, `-`, `_`) or one dynamic part, `[name]` or `[...name]`, as
 * Bascik's dynamic routes write them. No `..`, no leading `/`, no
 * backslash. Read and framed only: pages are written under the stricter
 * page name rule (project.ts).
 */
export const TEMPLATE_NAME =
  /^(?:(?:[a-z0-9][a-z0-9_-]*|\[(?:\.\.\.)?[A-Za-z_][A-Za-z0-9_-]*\])\/)*(?:[a-z0-9][a-z0-9_-]*|\[(?:\.\.\.)?[A-Za-z_][A-Za-z0-9_-]*\])\.html$/;

/** True when a page name has a dynamic part: one file, many pages. */
export const isTemplate = (page: string): boolean => page.includes("[");

/** The URL a page is served at: `index.html` is its folder. */
export function routeOf(page: string): string {
  const path = page.replace(/\.html$/, "");
  if (path === "index") return "/";
  return path.endsWith("/index") ? `/${path.slice(0, -5)}` : `/${path}`;
}

/** True for the site's own error pages: the route is exactly /404 or /500. */
export const isErrorPage = (page: string): boolean => {
  const route = routeOf(page);
  return route === "/404" || route === "/500";
};

/** 0 Home, 1 everything else, 2 the error pages. */
export const rankOf = (page: string): number =>
  routeOf(page) === "/" ? 0 : isErrorPage(page) ? 2 : 1;

/** A route's segments: `/blog/tags/` is ["blog", "tags"]. */
export const segmentsOf = (route: string): string[] =>
  route.split("/").filter((segment) => segment !== "");

/** 0 a static segment, 1 `[param]`, 2 `[...rest]`. */
const kindOf = (segment: string): number =>
  segment.startsWith("[...") ? 2 : segment.startsWith("[") ? 1 : 0;

const codeUnits = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/** R1 as a comparison of two page names. */
export function comparePages(a: string, b: string): number {
  const rank = rankOf(a) - rankOf(b);
  if (rank !== 0) return rank;
  const left = segmentsOf(routeOf(a));
  const right = segmentsOf(routeOf(b));
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const kind = kindOf(left[i]!) - kindOf(right[i]!);
    if (kind !== 0) return kind;
    const name = codeUnits(left[i]!, right[i]!);
    if (name !== 0) return name;
  }
  // A folder's own page before what is inside it.
  if (left.length !== right.length) return left.length - right.length;
  return codeUnits(a, b);
}

/** The pages in R1 order, as a new list. */
export const sortPages = (pages: readonly string[]): string[] =>
  [...pages].sort(comparePages);

/**
 * Whether `url` (a path, such as /blog/hello-world/) is one of the pages a
 * template makes: each `[param]` matches one segment, a final `[...rest]`
 * one or more, every static segment itself. A trailing slash must match the
 * template's (`blog/[slug]/index.html` makes `/blog/hello-world/`).
 */
export function routeMatches(template: string, url: string): boolean {
  const want = segmentsOf(routeOf(template));
  const got = segmentsOf(url);
  const folder = routeOf(template).endsWith("/");
  if (folder !== url.endsWith("/") && url !== "/") return false;
  for (let i = 0; i < want.length; i++) {
    const segment = want[i]!;
    if (kindOf(segment) === 2) return got.length >= i + 1;
    if (got[i] === undefined) return false;
    if (kindOf(segment) === 0 && got[i] !== segment) return false;
  }
  return got.length === want.length;
}

/**
 * The template a URL belongs to, of several: the most specific by R1's
 * segment order (static before `[param]` before `[...rest]`), as Bascik
 * picks one. Null when none makes it. O(templates · depth).
 */
export function templateFor(
  templates: readonly string[],
  url: string,
): string | null {
  const matching = templates.filter((template) => routeMatches(template, url));
  if (matching.length === 0) return null;
  return [...matching].sort(comparePages)[0]!;
}
