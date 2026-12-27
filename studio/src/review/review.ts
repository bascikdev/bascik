/**
 * Review a page: load it from the project's running dev server in a
 * headless Chromium, measure it at every width of the matrix (`widths.ts`:
 * 360 up to the very wide screens, 5120),
 * apply the rules (`rules.ts`), and save screenshots at a phone, a middle and
 * a desktop width under `.bascik/studio/review/<page>/`.
 *
 * Clean means clean for the rules in `checked`, at the widths in `widths`;
 * everything in `notChecked` was not looked at.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { compareFindings, type Comparable, type Status } from "./baseline.ts";
import { pagesUsing, scopeOf, type Scope } from "./scope.ts";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { launchChromium } from "./browser.ts";
import { collect, readMediaQueries, settle } from "./measure.ts";
import {
  contrast,
  detect,
  group,
  keyOf,
  RULE_ORDER,
  RULES,
  uncheckedContrast,
  type Defect,
  type Finding,
  type RuleId,
  type Unchecked,
} from "./rules.ts";
import {
  breakpointsOf,
  heightFor,
  MAX_WIDTH,
  MIN_WIDTH,
  SHOT_WIDTHS,
  widthMatrix,
  type MatrixWidth,
} from "./widths.ts";
import { IN_FRAME, pageExists, routeOf, type Project } from "../project.ts";

/** The most findings a review returns; the rest are counted by rule. */
export const MAX_FINDINGS = 50;
/** A screenshot is cut at this height, so a long page is not a huge image. */
export const SHOT_MAX_HEIGHT = 4000;
const LOAD_TIMEOUT_MS = 15_000;

/** What is never looked at, whatever the page. */
const NEVER_CHECKED = [
  "Heights other than the one paired with each width (812px under 768 wide, 1024px under 1024, 900px under 2560, 1440px from 2560).",
  "States after an interaction: open menus and dialogs, hover and focus styles (but for the contrast of a link shown only while it has focus), form errors.",
  "Keyboard order, focus visibility, headings and reading order.",
  "The dark color scheme (pages are loaded with prefers-color-scheme: light), but for the contrast of a link shown only while it has focus.",
  "Wrapping in grid containers, and in rows that hold anything other than controls.",
  "Overlap of inline text, and of elements that are positioned (absolute, fixed, sticky), which overlap by design.",
  "On very wide screens (2560px and up), beyond long lines and content against the window's edge: whether a picture or drawing grows out of scale with the text, how far apart the columns of a band sit, whether a decoration hangs from the content or from the window's edge, whether a repeating ribbon or pattern reaches the far edge, and anything inside a header, nav, footer or aside. No screenshot is taken there.",
  "Placeholder text contrast, image aspect ratios, motion.",
  "Whether a select with appearance: none draws a chevron of its own (a background image, or an element beside or over it), and where that chevron sits.",
  "Palette coherence: whether the shared header, footer, links and buttons match the page's own colors and mood. No measure of it was found free of false positives; judge it from the screenshots, and set the site's tokens (set_tokens) when they do not match.",
];

export interface Screenshot {
  label: "phone" | "middle" | "desktop";
  width: number;
  /** From the project's folder. */
  path: string;
  /** Set when the page was taller than SHOT_MAX_HEIGHT. */
  cut: string | null;
  /**
   * The small JPEG copy an agent gets inline (see SMALL_SHOT), or null when
   * none fit under its byte cap.
   */
  small: {
    path: string;
    width: number;
    height: number;
    bytes: number;
    quality: number;
  } | null;
}

/**
 * The small copy of each screenshot that review_page returns inline, so a
 * reply with three of them stays under the reply budget (tools.ts,
 * REPLY_BUDGET). The top SMALL_SHOT.maxHeight CSS px of the page, scaled to
 * the first width, as JPEG at the first quality; while it is over maxBytes,
 * the quality steps down, then the width. 12,000 bytes is 16,000 characters
 * of base64, so three fit in 48,000 with room for the findings' text.
 * Measured on the e2e fixture and the starter site (README, "Review").
 */
export const SMALL_SHOT = {
  maxHeight: 2000,
  widths: [400, 300, 200],
  qualities: [60, 40, 25],
  maxBytes: 12_000,
} as const;

/** A finding with where it comes from and whether it is new. */
export interface ReviewFinding extends Finding {
  /** See scope.ts: "this page", "shared" or "outside the project". */
  scope: Scope;
  /** How many of the project's pages use the element's component. */
  usedByPages: number | null;
  /** Against the page's previous review; null when there was none. */
  status: Status | null;
}

export interface Review {
  page: string;
  url: string;
  summary: string;
  findings: ReviewFinding[];
  /** The previous review of the page the statuses compare with, or null. */
  baseline: {
    reviewedAt: string;
    findings: number;
    /** Its findings not found again: fixed, or their element changed. */
    gone: number;
  } | null;
  reviewedAt: string;
  /** Findings past MAX_FINDINGS, counted by rule. */
  more: { count: number; byRule: Partial<Record<RuleId, number>> };
  widths: MatrixWidth[];
  checked: { rule: RuleId; definition: string }[];
  notChecked: string[];
  screenshots: Screenshot[];
}

/** The summary line: what was found, where, and what could not be checked. */
export function summarize(
  total: number,
  widths: number,
  unchecked: number,
): string {
  const found =
    total === 0
      ? `No findings at ${widths} widths for the ${RULE_ORDER.length} rules checked`
      : `${total} finding${total === 1 ? "" : "s"} at ${widths} widths`;
  return `${found}${unchecked > 0 ? `; contrast not checked on ${unchecked} element${unchecked === 1 ? "" : "s"}` : ""}.`;
}

/** The review's answer from what was measured. Pure: tested without a browser. */
export function report(input: {
  reviewedAt?: string;
  page: string;
  url: string;
  widths: MatrixWidth[];
  defects: Defect[];
  unchecked: Unchecked[];
  /** Extra not-checked lines found while measuring. */
  notes: string[];
  screenshots: Screenshot[];
}): Review {
  const matrix = input.widths.map((each) => each.width);
  const all = group(input.defects, matrix);
  const findings = all.slice(0, MAX_FINDINGS);
  const byRule: Partial<Record<RuleId, number>> = {};
  for (const finding of all.slice(MAX_FINDINGS)) {
    byRule[finding.rule] = (byRule[finding.rule] ?? 0) + 1;
  }
  const notMeasured = uncheckedContrast(input.unchecked);
  const notChecked = [...input.notes];
  if (notMeasured.elements > 0) {
    const reasons = Object.entries(notMeasured.reasons)
      .map(([why, count]) => `${count}: ${why}`)
      .join("; ");
    notChecked.unshift(
      `Contrast of ${notMeasured.elements} element${notMeasured.elements === 1 ? "" : "s"} (${reasons}).`,
    );
  }
  notChecked.push(...NEVER_CHECKED);
  return {
    page: input.page,
    url: input.url,
    summary: summarize(all.length, matrix.length, notMeasured.elements),
    findings: findings.map((finding) => ({
      ...finding,
      scope: "this page",
      usedByPages: null,
      status: null,
    })),
    baseline: null,
    reviewedAt: input.reviewedAt ?? new Date().toISOString(),
    more: { count: all.length - findings.length, byRule },
    widths: input.widths,
    checked: RULE_ORDER.map((rule) => ({
      rule,
      definition: RULES[rule].definition,
    })),
    notChecked,
    screenshots: input.screenshots,
  };
}

/** What a review keeps of itself, for the next review of the page to compare with. */
export interface StoredReview {
  reviewedAt: string;
  findings: Comparable[];
}

const SCOPE_WORDS: Record<Scope, string> = {
  "this page": "on this page",
  shared: "in shared components",
  "outside the project": "outside the project",
};

/**
 * The review with each finding's scope and status, and the summary saying
 * them. Pure: `scopes` are each finding's scope, in order; `previous` is
 * the page's last review, or null.
 */
export function label(
  review: Review,
  scopes: { scope: Scope; usedByPages: number | null }[],
  previous: StoredReview | null,
): Review {
  const compared = previous
    ? compareFindings(previous.findings, review.findings)
    : null;
  const findings = review.findings.map((finding, i) => ({
    ...finding,
    ...scopes[i]!,
    status: compared ? compared.statuses[i]! : null,
  }));
  const parts: string[] = [];
  if (findings.length > 0) {
    const byScope = (Object.keys(SCOPE_WORDS) as Scope[])
      .map(
        (scope) =>
          [scope, findings.filter((f) => f.scope === scope).length] as const,
      )
      .filter(([, count]) => count > 0)
      .map(([scope, count]) => `${count} ${SCOPE_WORDS[scope]}`);
    parts.push(byScope.join(", "));
  }
  if (compared) {
    const fresh = compared.statuses.filter((each) => each === "new").length;
    parts.push(
      `against the review of ${previous!.reviewedAt}: ${fresh} new, ${findings.length - fresh} already there, ${compared.gone} gone`,
    );
  } else {
    parts.push("no earlier review of this page to compare with");
  }
  const labels = parts.join("; ");
  return {
    ...review,
    findings,
    summary: `${review.summary} ${labels[0]!.toUpperCase()}${labels.slice(1)}.`,
    baseline: previous
      ? {
          reviewedAt: previous.reviewedAt,
          findings: previous.findings.length,
          gone: compared!.gone,
        }
      : null,
  };
}

/** The page's last review as saved, or null when there is none or it cannot be read. */
async function lastReview(file: string): Promise<StoredReview | null> {
  try {
    const stored = JSON.parse(await readFile(file, "utf8")) as StoredReview;
    return typeof stored.reviewedAt === "string" &&
      Array.isArray(stored.findings)
      ? stored
      : null;
  } catch {
    return null;
  }
}

/**
 * A screenshot scaled down by Chromium itself: the PNG drawn in a tab at
 * the smaller width, captured as JPEG. Null when no step of SMALL_SHOT
 * fits under its byte cap. O(widths × qualities) captures, at most 9.
 */
async function smallShot(
  tab: Page,
  png: Buffer,
  width: number,
  height: number,
): Promise<{
  data: Buffer;
  width: number;
  height: number;
  quality: number;
} | null> {
  const top = Math.min(height, SMALL_SHOT.maxHeight);
  for (const to of SMALL_SHOT.widths) {
    const scaledHeight = Math.max(1, Math.round((top * to) / width));
    await tab.setViewportSize({ width: to, height: scaledHeight });
    await tab.setContent(
      `<style>html,body{margin:0}img{display:block;width:${to}px}</style><img src="data:image/png;base64,${png.toString("base64")}">`,
    );
    await tab.waitForFunction(() => document.images[0]?.complete === true);
    for (const quality of SMALL_SHOT.qualities) {
      const data = await tab.screenshot({
        type: "jpeg",
        quality,
        clip: { x: 0, y: 0, width: to, height: scaledHeight },
      });
      if (data.length <= SMALL_SHOT.maxBytes) {
        return { data, width: to, height: scaledHeight, quality };
      }
    }
  }
  return null;
}

/** Where a page's screenshots go, from the project's folder. */
export const reviewFolder = (page: string): string =>
  join(".bascik", "studio", "review", page.replace(/\.html$/, ""));

/**
 * Review `page` as the dev server at `projectUrl` builds it now. Throws an
 * Error whose message says what to do when the page cannot be reviewed.
 * With `screenshots` false none is taken (the check after a change sends no
 * image, and taking them is a quarter to a half of a review's time: README,
 * "Checked after every change"); the page's earlier screenshots are removed
 * either way, since they show the page before the change.
 */
export function reviewPage(
  project: Project,
  page: string,
  projectUrl: string,
  options: { screenshots?: boolean } = {},
): Promise<Review> {
  // One review of a page at a time in this process: each removes the
  // page's review folder and writes its record, and every change starts
  // one (after-change.ts). At most one entry per page.
  const key = `${project.root}\n${page}`;
  const turn = (reviewing.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(() => reviewNow(project, page, projectUrl, options));
  reviewing.set(key, turn);
  return turn;
}

const reviewing = new Map<string, Promise<unknown>>();

async function reviewNow(
  project: Project,
  page: string,
  projectUrl: string,
  { screenshots: takeScreenshots = true }: { screenshots?: boolean },
): Promise<Review> {
  if (!pageExists(project, page)) throw new Error(`There is no page ${page}.`);
  const url = projectUrl + routeOf(page);
  const browser = await launchChromium();
  try {
    const context = await browser.newContext({
      viewport: {
        width: SHOT_WIDTHS.desktop,
        height: heightFor(SHOT_WIDTHS.desktop),
      },
      deviceScaleFactor: 1,
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    // The dev server's live reload would reload the page when a file
    // changes mid-review, and the measuring would fail with "Execution
    // context was destroyed" (pricing-page copilot, fix1). The review
    // measures the page as it was when loaded, so its live-reload
    // connection is never opened: the page's own EventSources still work.
    await context.addInitScript(() => {
      const Real = window.EventSource;
      const Quiet = function (url: string | URL, init?: EventSourceInit) {
        if (String(url).includes("/bascik-live-reload")) {
          return {
            readyState: 0,
            close() {},
            addEventListener() {},
          } as unknown as EventSource;
        }
        return new Real(url, init);
      } as unknown as typeof EventSource;
      Object.assign(Quiet, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
      window.EventSource = Quiet;
    });
    // The canvas's own script is not part of the page, so the review never
    // loads it. Where the studio's public address cannot be reached from the
    // studio's machine (a hosted container with no internet), loading it
    // held the page's load event until the timeout.
    await context.route(
      (address) => isStudioScript(address, url),
      (route) => route.abort(),
    );
    const tab = await context.newPage();
    const pending = new Set<string>();
    tab.on("request", (request) => pending.add(request.url()));
    tab.on("requestfinished", (request) => pending.delete(request.url()));
    tab.on("requestfailed", (request) => pending.delete(request.url()));
    let status: number | undefined;
    try {
      status = (
        await tab.goto(url, { waitUntil: "load", timeout: LOAD_TIMEOUT_MS })
      )?.status();
    } catch (error) {
      throw new Error(loadFailedMessage(error, url, [...pending]));
    }
    // A page answers 200; the not-found page answers 404, as it should.
    const expected = page === "404.html" ? 404 : 200;
    if (status !== expected) {
      throw new Error(
        `${url} answered ${status ?? "nothing"}, so there is no page to review. Fix the build first: render_page shows its error.`,
      );
    }
    await tab.evaluate(settle);
    const media = await tab.evaluate(readMediaQueries);
    const breakpoints = breakpointsOf(media.queries);
    const matrix = widthMatrix(breakpoints);
    const notes: string[] = [];
    for (const href of media.unread) {
      notes.push(
        `Breakpoints in ${href}: another origin's stylesheet cannot be read.`,
      );
    }
    for (const each of matrix.outside) {
      notes.push(
        `The breakpoint ${each.px}px (@media ${each.queries[0]}): outside ${MIN_WIDTH}–${MAX_WIDTH}.`,
      );
    }
    if (matrix.dropped.length > 0) {
      notes.push(
        `${matrix.dropped.length} widths past the cap of ${matrix.widths.length}: ${matrix.dropped.map((each) => each.width).join(", ")}.`,
      );
    }

    const folder = reviewFolder(page);
    const stored = join(project.root, folder, "review.json");
    const previous = await lastReview(stored);
    await rm(join(project.root, folder), { recursive: true, force: true });
    await mkdir(join(project.root, folder), { recursive: true });
    const shots = new Map<number, Screenshot["label"]>(
      Object.entries(SHOT_WIDTHS).map(([label, width]) => [
        width,
        label as Screenshot["label"],
      ]),
    );
    const defects: Defect[] = [];
    let unchecked: Unchecked[] = [];
    const screenshots: Screenshot[] = [];
    const pngs: { png: Buffer; height: number }[] = [];
    let leftOut = 0;
    for (const { width } of matrix.widths) {
      await tab.setViewportSize({ width, height: heightFor(width) });
      await tab.evaluate(settle);
      const snapshot = await tab.evaluate(collect, { width });
      leftOut = Math.max(leftOut, snapshot.colorsLeftOut);
      const found = detect(snapshot);
      defects.push(...found.defects);
      unchecked.push(...found.unchecked);
      const label = takeScreenshots ? shots.get(width) : undefined;
      if (label) {
        const path = join(folder, `${width}.png`);
        const height = await tab.evaluate(
          () => document.documentElement.scrollHeight,
        );
        const png = await tab.screenshot({
          path: join(project.root, path),
          fullPage: true,
          ...(height > SHOT_MAX_HEIGHT
            ? { clip: { x: 0, y: 0, width, height: SHOT_MAX_HEIGHT } }
            : {}),
        });
        screenshots.push({
          label,
          width,
          path,
          cut:
            height > SHOT_MAX_HEIGHT
              ? `cut at ${SHOT_MAX_HEIGHT}px of ${height}px`
              : null,
          small: null,
        });
        // Its small copy is made after the matrix, in another tab.
        pngs.push({ png, height: Math.min(height, SHOT_MAX_HEIGHT) });
      }
    }
    // Links shown only while they have keyboard focus, last: focus can change
    // the page for good, and a screenshot or a later width would show that.
    // Nobody sees them without the keyboard, so they are measured in dark too.
    // What a pass with focus could not measure is kept apart, so that the dark
    // one never takes away what the light one could not.
    const withFocus: Unchecked[] = [];
    for (const colorScheme of ["light", "dark"] as const) {
      await tab.emulateMedia({ colorScheme });
      await tab.evaluate(settle);
      for (const { width } of matrix.widths) {
        await tab.setViewportSize({ width, height: heightFor(width) });
        const snapshot = await tab.evaluate(collect, {
          width,
          focusLinks: true,
        });
        const found = contrast(snapshot);
        defects.push(...found.defects);
        // Measured now, so no longer "outside the window" at this width.
        const now = new Set(snapshot.colors.map((each) => keyOf("", each)));
        unchecked = unchecked.filter(
          (each) => each.width !== width || !now.has(keyOf("", each.spot)),
        );
        withFocus.push(...found.unchecked);
      }
    }
    unchecked.push(...withFocus);
    const scaler = await context.newPage();
    for (const [i, shot] of screenshots.entries()) {
      const { png, height } = pngs[i]!;
      const small = await smallShot(scaler, png, shot.width, height);
      if (small) {
        const smallPath = join(folder, `${shot.width}.small.jpg`);
        await writeFile(join(project.root, smallPath), small.data);
        shot.small = {
          path: smallPath,
          width: small.width,
          height: small.height,
          bytes: small.data.length,
          quality: small.quality,
        };
      }
    }
    if (leftOut > 0) {
      notes.push(
        `Contrast of ${leftOut} text elements past the first 1000 of the page.`,
      );
    }
    const plain = report({
      page,
      url,
      widths: matrix.widths,
      defects,
      unchecked,
      notes,
      screenshots,
    });
    const using = await pagesUsing(project);
    const labeled = label(
      plain,
      plain.findings.map((finding) =>
        scopeOf(project, page, finding.file, using),
      ),
      previous,
    );
    const keep: StoredReview = {
      reviewedAt: labeled.reviewedAt,
      findings: labeled.findings.map(
        ({ rule, at, own, element, descriptor, usedAt, status }) => ({
          rule,
          at,
          own,
          element,
          descriptor,
          usedAt,
          // A first review's findings are what was there before.
          status: status ?? "already there",
        }),
      ),
    };
    await writeFile(stored, JSON.stringify(keep, null, 2) + "\n");
    return labeled;
  } catch (error) {
    throw new Error(navigatedMessage(error, url) ?? (error as Error).message);
  } finally {
    await browser.close();
  }
}

/**
 * The stated message for a page that navigated while it was measured (its
 * own script went to another address), or null for any other error.
 */
/**
 * True for one of the studio's own scripts (`IN_FRAME`, which the studio adds
 * to every page its dev server serves) when it comes from another origin than
 * the page: the page's own file of that name is reviewed like any other.
 */
export function isStudioScript(address: URL, pageUrl: string): boolean {
  return (
    IN_FRAME.includes(address.pathname) &&
    address.origin !== new URL(pageUrl).origin
  );
}

/**
 * Why a page did not load, from Playwright's error: the dev server not
 * answering, or the page not finishing within the time, with the requests it
 * was still waiting for.
 */
export function loadFailedMessage(
  error: unknown,
  url: string,
  pending: string[],
): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/Timeout \d+ms exceeded/.test(message)) {
    const waiting = pending.filter((each) => each !== url);
    return waiting.length > 0
      ? `${url} did not finish loading in ${LOAD_TIMEOUT_MS / 1000} s, so nothing was measured. It was still waiting for: ${waiting.join(", ")}. A request the studio's machine cannot reach holds the page's load event; load it from the project, or review where that address answers.`
      : `${url} did not finish loading in ${LOAD_TIMEOUT_MS / 1000} s, so nothing was measured. Review it again; if this repeats, the dev server is too slow to answer it.`;
  }
  return `The project's dev server did not answer at ${url}. Start the canvas with bascik-studio, then try again. (${message.split("\n")[0]})`;
}

export function navigatedMessage(error: unknown, url: string): string | null {
  return error instanceof Error &&
    /Execution context was destroyed|frame was detached/i.test(error.message)
    ? `${url} went to another address while it was reviewed, so nothing was measured. Review it again; if this repeats, the page navigates by itself after it loads.`
    : null;
}
