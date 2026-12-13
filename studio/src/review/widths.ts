/**
 * The widths a page is reviewed at, from the breakpoints its own CSS
 * declares.
 *
 * The rule: 360 (the narrowest width the studio designs for); the three
 * screenshot widths (390 phone, 768 middle, 1440 desktop); 1920; the very
 * wide screens 2560, 3840 and 5120 (a 1440p, a 4K, and a 5K or ultrawide
 * monitor, or a page zoomed far out: a page is used there as it is on a
 * phone, and one with no cap on its content falls apart there and nowhere
 * narrower); for every breakpoint B between 360 and 5120, B - 1, B and
 * B + 1; and the midpoint of every interval between neighboring
 * breakpoints from 360 to 1920 (360 and 1920 count as neighbors at the
 * ends). Past 1920 no midpoint is added: the three fixed wide widths are
 * the samples there, so a page with no breakpoints costs three more widths,
 * not six. At most MAX_WIDTHS: when there are more, the bounds, the
 * screenshot widths and the fixed wide widths are kept first (8 widths),
 * then every B, then every B - 1 and B + 1, then the midpoints, each tier
 * from narrow to wide, and the widths left out are named.
 *
 * Ported from skills/bascik-refactor/scripts/lib/matrix.mjs (`mediaWidths`,
 * `expandMatrix`), as plain TypeScript for the studio; the studio does not
 * import from skills/.
 */

export const MIN_WIDTH = 360;
/** The widest common desktop: midpoints between breakpoints stop here. */
export const DESKTOP_WIDTH = 1920;
/** The very wide screens, always checked, each with why. */
const WIDE: readonly (readonly [number, string])[] = [
  [2560, "a very wide screen (1440p)"],
  [3840, "a very wide screen (4K)"],
  [
    5120,
    "the widest width checked (5K, an ultrawide, or a page zoomed far out)",
  ],
];
export const WIDE_WIDTHS: readonly number[] = WIDE.map(([width]) => width);
/** From this width the wide-screen rules judge a page (rules.ts). */
export const WIDE_FROM = WIDE_WIDTHS[0]!;
export const MAX_WIDTH = WIDE_WIDTHS.at(-1)!;
export const MAX_WIDTHS = 40;
/** The screenshot widths: a phone, a middle width, a desktop. */
export const SHOT_WIDTHS = { phone: 390, middle: 768, desktop: 1440 } as const;

/**
 * An em or rem in a media query is the browser's initial font size, 16px
 * unless the person changed it (CSS Media Queries 4, "Units"); the page's own
 * `html { font-size }` does not change it.
 */
const PX_PER_EM = 16;

/** A breakpoint and the media queries that declare it. */
export interface Breakpoint {
  px: number;
  queries: string[];
}

/** One width of the matrix and why it is in it. */
export interface MatrixWidth {
  width: number;
  why: string[];
}

export interface Matrix {
  widths: MatrixWidth[];
  /** Widths the rule asked for that the cap left out, with why. */
  dropped: MatrixWidth[];
  /** Breakpoints outside 360..5120, which are not checked. */
  outside: Breakpoint[];
}

const toPx = (value: string, unit: string): number =>
  Math.floor(Number(value) * (unit === "px" ? 1 : PX_PER_EM));

/**
 * The widths a media query's condition switches at: `min-width`,
 * `max-width` and the range forms (`width < 720px`, `720px <= width`), in
 * px, em or rem. A fraction is floored: `max-width: 719.98px` is 719, so
 * 719 and 720 (B and B + 1) fall on its two sides. `device-width`, heights
 * and other features are not widths of the page and are ignored.
 */
export function mediaWidths(query: string): number[] {
  const found: number[] = [];
  const patterns = [
    /(?<![\w-])(?:min|max)-width\s*:\s*([\d.]+)(px|em|rem)\b/g,
    /(?<![\w-])width\s*[<>]=?\s*([\d.]+)(px|em|rem)\b/g,
    /([\d.]+)(px|em|rem)\s*[<>]=?\s*width(?![\w-])/g,
  ];
  for (const pattern of patterns) {
    for (const match of query.matchAll(pattern)) {
      found.push(toPx(match[1]!, match[2]!));
    }
  }
  return found.filter((px) => Number.isFinite(px) && px > 0);
}

/** Comments out of CSS, so a commented-out query is not read. */
const withoutComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, " ");

/**
 * The `@media` queries in CSS text, as written (whitespace collapsed),
 * nested ones included. `@container` queries size to a container, not the
 * window, so they are not breakpoints of the page.
 */
export function mediaQueries(css: string): string[] {
  const queries: string[] = [];
  for (const match of withoutComments(css).matchAll(/@media\b([^{;]*)\{/g)) {
    queries.push(match[1]!.replace(/\s+/g, " ").trim());
  }
  return queries;
}

/** Each breakpoint the queries declare, with the queries, sorted. */
export function breakpointsOf(queries: readonly string[]): Breakpoint[] {
  const byPx = new Map<number, string[]>();
  for (const query of queries) {
    for (const px of mediaWidths(query)) {
      const list = byPx.get(px) ?? [];
      if (!list.includes(query)) list.push(query);
      byPx.set(px, list);
    }
  }
  return [...byPx]
    .map(([px, list]) => ({ px, queries: list }))
    .sort((a, b) => a.px - b.px);
}

/** How a breakpoint is named in a reason: its first query, and how many more. */
const named = (breakpoint: Breakpoint): string => {
  const [first, ...rest] = breakpoint.queries;
  return `@media ${first}${rest.length > 0 ? ` (and ${rest.length} more)` : ""}`;
};

/** The review's widths for these breakpoints. Deterministic. */
export function widthMatrix(
  breakpoints: readonly Breakpoint[],
  cap = MAX_WIDTHS,
): Matrix {
  const inside = breakpoints.filter(
    (breakpoint) => breakpoint.px >= MIN_WIDTH && breakpoint.px <= MAX_WIDTH,
  );
  const outside = breakpoints.filter(
    (breakpoint) => !inside.includes(breakpoint),
  );
  const reasons = new Map<number, string[]>();
  /** Widths in the order they are kept when the cap is reached. */
  const order: number[] = [];
  const want = (width: number, why: string) => {
    if (width < MIN_WIDTH || width > MAX_WIDTH) return;
    const list = reasons.get(width);
    if (list) {
      if (!list.includes(why)) list.push(why);
      return;
    }
    reasons.set(width, [why]);
    order.push(width);
  };
  want(MIN_WIDTH, "the narrowest width designed for");
  want(SHOT_WIDTHS.phone, "the phone screenshot");
  want(SHOT_WIDTHS.middle, "the middle screenshot");
  want(SHOT_WIDTHS.desktop, "the desktop screenshot");
  want(DESKTOP_WIDTH, "a full HD screen");
  for (const [width, why] of WIDE) want(width, why);
  for (const breakpoint of inside) {
    want(breakpoint.px, `B of ${named(breakpoint)}`);
  }
  for (const breakpoint of inside) {
    want(breakpoint.px - 1, `B - 1 of ${named(breakpoint)}`);
    want(breakpoint.px + 1, `B + 1 of ${named(breakpoint)}`);
  }
  // Midpoints up to 1920 only: past it the fixed wide widths are the samples.
  const points = [
    ...new Set([
      MIN_WIDTH,
      ...inside.map((each) => each.px).filter((px) => px < DESKTOP_WIDTH),
      DESKTOP_WIDTH,
    ]),
  ];
  for (let index = 1; index < points.length; index++) {
    const low = points[index - 1]!;
    const high = points[index]!;
    want(
      Math.floor((low + high) / 2),
      `the midpoint between ${low} and ${high}`,
    );
  }
  const describe = (width: number): MatrixWidth => ({
    width,
    why: reasons.get(width)!,
  });
  const byWidth = (a: MatrixWidth, b: MatrixWidth) => a.width - b.width;
  return {
    widths: order.slice(0, cap).map(describe).sort(byWidth),
    dropped: order.slice(cap).map(describe).sort(byWidth),
    outside,
  };
}

/**
 * The height paired with a width: a phone, a portrait tablet, a laptop, or
 * (from 2560) a 1440p or ultrawide monitor, so a band sized in vh is as
 * tall there as on such a screen. The first three are from
 * skills/bascik-refactor/scripts/lib/matrix.mjs (`defaultHeight`).
 */
export function heightFor(width: number): number {
  if (width < 768) return 812;
  if (width < 1024) return 1024;
  if (width < WIDE_FROM) return 900;
  return 1440;
}

/**
 * Widths as ranges over the matrix: a run of neighboring matrix widths is
 * one range. [360, 390, 1440] of [360, 390, 480, 1440] is "360–390, 1440".
 */
export function widthRanges(
  hit: readonly number[],
  matrix: readonly number[],
): string {
  const set = new Set(hit);
  const runs: number[][] = [];
  let run: number[] = [];
  for (const width of matrix) {
    if (set.has(width)) run.push(width);
    else if (run.length > 0) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length > 0) runs.push(run);
  return runs
    .map((each) =>
      each.length === 1 ? `${each[0]}` : `${each[0]}–${each.at(-1)}`,
    )
    .join(", ");
}
