/**
 * Review a page: load it from the project's running dev server in a
 * headless Chromium, measure it at every width of the matrix (`widths.ts`),
 * apply the rules (`rules.ts`), and save screenshots at a phone, a middle and
 * a desktop width under `.bascik/studio/review/<page>/`.
 *
 * Clean means clean for the rules in `checked`, at the widths in `widths`;
 * everything in `notChecked` was not looked at.
 */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { launchChromium } from "./browser.ts";
import { collect, readMediaQueries, settle } from "./measure.ts";
import {
  detect,
  group,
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
  SHOT_WIDTHS,
  widthMatrix,
  type MatrixWidth,
} from "./widths.ts";
import { pageExists, routeOf, type Project } from "../project.ts";

/** The most findings a review returns; the rest are counted by rule. */
export const MAX_FINDINGS = 50;
/** A screenshot is cut at this height, so a long page is not a huge image. */
export const SHOT_MAX_HEIGHT = 4000;
const LOAD_TIMEOUT_MS = 15_000;

/** What is never looked at, whatever the page. */
const NEVER_CHECKED = [
  "Heights other than the one paired with each width (812px under 768 wide, 1024px under 1024, 900px from 1024).",
  "States after an interaction: open menus and dialogs, hover and focus styles, form errors.",
  "Keyboard order, focus visibility, headings and reading order.",
  "The dark color scheme (pages are loaded with prefers-color-scheme: light).",
  "Wrapping in grid containers, and in rows that hold anything other than controls.",
  "Overlap of inline text, and of elements that are positioned (absolute, fixed, sticky), which overlap by design.",
  "Placeholder text contrast, image aspect ratios, motion.",
];

export interface Screenshot {
  label: "phone" | "middle" | "desktop";
  width: number;
  /** From the project's folder. */
  path: string;
  /** Set when the page was taller than SHOT_MAX_HEIGHT. */
  cut: string | null;
}

export interface Review {
  page: string;
  url: string;
  summary: string;
  findings: Finding[];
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
  const contrast = uncheckedContrast(input.unchecked);
  const notChecked = [...input.notes];
  if (contrast.elements > 0) {
    const reasons = Object.entries(contrast.reasons)
      .map(([why, count]) => `${count}: ${why}`)
      .join("; ");
    notChecked.unshift(
      `Contrast of ${contrast.elements} element${contrast.elements === 1 ? "" : "s"} (${reasons}).`,
    );
  }
  notChecked.push(...NEVER_CHECKED);
  return {
    page: input.page,
    url: input.url,
    summary: summarize(all.length, matrix.length, contrast.elements),
    findings,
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

/** Where a page's screenshots go, from the project's folder. */
export const reviewFolder = (page: string): string =>
  join(".bascik", "studio", "review", page.replace(/\.html$/, ""));

/**
 * Review `page` as the dev server at `projectUrl` builds it now. Throws an
 * Error whose message says what to do when the page cannot be reviewed.
 */
export async function reviewPage(
  project: Project,
  page: string,
  projectUrl: string,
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
    const tab = await context.newPage();
    let status: number | undefined;
    try {
      status = (
        await tab.goto(url, { waitUntil: "load", timeout: LOAD_TIMEOUT_MS })
      )?.status();
    } catch {
      throw new Error(
        `The project's dev server did not answer at ${url}. Start the canvas with bascik-studio, then try again.`,
      );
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
        `The breakpoint ${each.px}px (@media ${each.queries[0]}): outside 360–1920.`,
      );
    }
    if (matrix.dropped.length > 0) {
      notes.push(
        `${matrix.dropped.length} widths past the cap of ${matrix.widths.length}: ${matrix.dropped.map((each) => each.width).join(", ")}.`,
      );
    }

    const folder = reviewFolder(page);
    await rm(join(project.root, folder), { recursive: true, force: true });
    await mkdir(join(project.root, folder), { recursive: true });
    const shots = new Map<number, Screenshot["label"]>(
      Object.entries(SHOT_WIDTHS).map(([label, width]) => [
        width,
        label as Screenshot["label"],
      ]),
    );
    const defects: Defect[] = [];
    const unchecked: Unchecked[] = [];
    const screenshots: Screenshot[] = [];
    let leftOut = 0;
    for (const { width } of matrix.widths) {
      await tab.setViewportSize({ width, height: heightFor(width) });
      await tab.evaluate(settle);
      const snapshot = await tab.evaluate(collect, width);
      leftOut = Math.max(leftOut, snapshot.colorsLeftOut);
      const found = detect(snapshot);
      defects.push(...found.defects);
      unchecked.push(...found.unchecked);
      const label = shots.get(width);
      if (label) {
        const path = join(folder, `${width}.png`);
        const height = await tab.evaluate(
          () => document.documentElement.scrollHeight,
        );
        await tab.screenshot({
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
        });
      }
    }
    if (leftOut > 0) {
      notes.push(
        `Contrast of ${leftOut} text elements past the first 1000 of the page.`,
      );
    }
    return report({
      page,
      url,
      widths: matrix.widths,
      defects,
      unchecked,
      notes,
      screenshots,
    });
  } finally {
    await browser.close();
  }
}
