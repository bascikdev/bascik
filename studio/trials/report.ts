/**
 * Turning what a trial recorded into numbers and a report: pure functions of
 * the records, tested in `report.test.ts`. Nothing here runs a model, a
 * browser or a server.
 */
import type { Idiom } from "./idiom.ts";
import { styleCount } from "./idiom.ts";
import type { CallRecord } from "./logged-mcp.ts";
import type { WindowState } from "./watch.ts";
import { craftLines, type Craft } from "./craft.ts";
import { compareFindings } from "../src/review/baseline.ts";

/** Tools that change the project. Every other tool only reads. */
export const CHANGE_TOOLS: ReadonlySet<string> = new Set([
  "write_page",
  "edit_page",
  "delete_page",
  "duplicate_page",
  "promote_page",
  "write_component",
  "edit_component",
  "edit_file",
  "create_variant",
  "set_variant",
  "extract_selection",
]);

/** What the agent did in one turn, from the MCP server's log. */
export interface CallStats {
  calls: number;
  byTool: Record<string, number>;
  /** In call order, with "!" after a tool whose call failed. */
  order: string[];
  errors: { tool: string; message: string }[];
  changes: number;
  reviews: number;
  /**
   * Whether review_page was called after the turn's last change. null when
   * the turn changed nothing, so there was nothing to review.
   */
  reviewedAfterLastChange: boolean | null;
  /** Findings each review_page returned, in order. */
  reviewFindings: number[];
  /**
   * Whether the agent's own last review in the turn came back clean, or
   * cleaner than its first. null with fewer than one review.
   */
  fixedFindings: boolean | null;
}

/** Summarize one turn's calls. O(calls). */
export function callStats(calls: readonly CallRecord[]): CallStats {
  const byTool: Record<string, number> = {};
  let lastChange = -1;
  let lastReview = -1;
  const reviewFindings: number[] = [];
  calls.forEach((call, index) => {
    byTool[call.tool] = (byTool[call.tool] ?? 0) + 1;
    if (CHANGE_TOOLS.has(call.tool) && call.ok) lastChange = index;
    if (call.tool === "review_page" && call.ok) {
      lastReview = index;
      if (call.findings !== null) reviewFindings.push(call.findings);
    }
  });
  const first = reviewFindings[0];
  const last = reviewFindings.at(-1);
  return {
    calls: calls.length,
    byTool,
    order: calls.map((call) => (call.ok ? call.tool : `${call.tool}!`)),
    errors: calls
      .filter((call) => !call.ok)
      .map((call) => ({ tool: call.tool, message: call.error ?? "" })),
    changes: calls.filter((call) => CHANGE_TOOLS.has(call.tool) && call.ok)
      .length,
    reviews: calls.filter((call) => call.tool === "review_page").length,
    reviewedAfterLastChange: lastChange === -1 ? null : lastReview > lastChange,
    reviewFindings,
    fixedFindings:
      first === undefined || last === undefined
        ? null
        : last === 0 || last < first,
  };
}

/** One finding of the runner's own review, short. Runs before 11 Dec 2026 (fix1) lack the fields after `message`. */
export interface FindingBrief {
  rule: string;
  widths: string;
  at: string | null;
  message: string;
  own?: boolean;
  element?: string | null;
  descriptor?: string | null;
  usedAt?: string | null;
  scope?: string;
  usedByPages?: number | null;
}

/** What the runner measured after one turn. */
export interface TurnRecord {
  turn: number;
  says: string;
  /** What the person did in the studio window before saying it. */
  did: string | null;
  reply: string;
  ms: number;
  tokens: TokenUse | null;
  builderError: string | null;
  stats: CallStats;
  changedFiles: string[];
  /** The runner's review of each page it looked at after the turn. */
  reviews: { page: string; findings: FindingBrief[]; error: string | null }[];
  idiom: Idiom;
  /** What each studio window showed (fix1 on; absent in older runs). */
  windows?: WindowState[];
  /** Screenshots, relative to the run's folder. */
  shots: string[];
}

export interface TokenUse {
  input: number | null;
  output: number | null;
  costUsd: number | null;
  note: string | null;
}

export interface TrialResult {
  trial: string;
  title: string;
  builder: string;
  model: string;
  /** Set when the builder could not run: "not available: <why>". */
  skipped: string | null;
  startedAt: string;
  ms: number;
  /** Findings on the pages before the agent did anything. */
  baseline: { page: string; findings: FindingBrief[]; error: string | null }[];
  turns: TurnRecord[];
  build: { ok: boolean; output: string } | null;
  compare: {
    width: number;
    diffRatio: number | null;
    note: string | null;
  }[];
  structure: { reference: string[]; result: string[]; shared: number } | null;
  /**
   * The designer's eye after the last turn, for each page the runner
   * reviewed then (eye1 on; absent in older runs). Paths from the run's
   * folder.
   */
  eye?: EyeRecord[];
}

/** One page as a designer looks at it: its header on a phone and its pictures. */
export interface EyeRecord {
  page: string;
  /** The trial's focus page. */
  focus: boolean;
  error: string | null;
  phoneHeaderOneRow: boolean | null;
  phoneHeaderLines: string | null;
  phoneHeaderHeight: number | null;
  /** The review's screenshots at 390, 768 and 1440 (null when missing). */
  phone: string | null;
  tablet: string | null;
  desktop: string | null;
  firstScreenPhone: string | null;
  firstScreenDesktop: string | null;
  headerDesktop: string | null;
  /** Craft numbers at 1440 (craft1 on; absent in older runs, null when not measured). */
  craft?: Craft | null;
}

/** The numbers for one row of the summary table. */
export interface SummaryRow {
  trial: string;
  builder: string;
  built: string;
  build: string;
  style: string;
  components: string;
  variants: string;
  tokens: string;
  /** Raw values a token has, literal colors, and repeated markup, in what the agent wrote. */
  rawAndRepeats: string;
  globalCss: string;
  findings: string;
  /** Blank frames / frames in each window after the last turn. */
  blankFrames: string;
  /** Whether the focus page's frame was in view in the 720 window after the last turn. */
  focusInView720: string;
  /** Whether the focus page's header sits on one row at 390, after the last turn. */
  phoneHeaderOneRow: string;
  reviewedBeforeDone: string;
  calls: string;
  errors: string;
  time: string;
}

const seconds = (ms: number) => `${Math.round(ms / 1000)}s`;

/**
 * The runner's findings after the last turn that were not there before the
 * agent started: matched page by page with the studio's own matcher (rule
 * and element identity, not line numbers: src/review/baseline.ts), so an
 * edit that moves an old finding down its file does not make it new. A
 * page with no baseline review (one the agent created) is matched against
 * every baseline page's findings, ignoring where a component is used.
 */
export function newFindings(result: TrialResult): FindingBrief[] {
  const last = result.turns.at(-1);
  if (!last) return [];
  return last.reviews.flatMap((review) => {
    const own = result.baseline.find((each) => each.page === review.page);
    if (own) {
      const { statuses } = compareFindings(own.findings, review.findings);
      return review.findings.filter((_, i) => statuses[i] === "new");
    }
    // A page that was not reviewed before (a new page) is compared with
    // every page that was, without the page that uses a component: the
    // shared header's finding on a new page was there before the agent.
    const unused = (finding: FindingBrief) => ({ ...finding, usedAt: null });
    const { statuses } = compareFindings(
      result.baseline.flatMap((each) => each.findings.map(unused)),
      review.findings.map(unused),
    );
    return review.findings.filter((_, i) => statuses[i] === "new");
  });
}

/** One row of the summary. A skipped trial says why in every cell after its names. */
export function summaryRow(result: TrialResult): SummaryRow {
  const name = { trial: result.trial, builder: result.builder };
  if (result.skipped) {
    const cell = "–";
    return {
      ...name,
      built: result.skipped,
      build: cell,
      style: cell,
      components: cell,
      variants: cell,
      tokens: cell,
      rawAndRepeats: cell,
      globalCss: cell,
      findings: cell,
      blankFrames: cell,
      focusInView720: cell,
      phoneHeaderOneRow: cell,
      reviewedBeforeDone: cell,
      calls: cell,
      errors: cell,
      time: cell,
    };
  }
  const last = result.turns.at(-1);
  const idiom = last?.idiom;
  const allStats = result.turns.map((turn) => turn.stats);
  const changingTurns = allStats.filter(
    (stats) => stats.reviewedAfterLastChange !== null,
  );
  const changed = result.turns.some((turn) => turn.changedFiles.length > 0);
  const total = last?.reviews.flatMap((each) => each.findings).length ?? 0;
  return {
    ...name,
    built: changed ? "yes" : "no change",
    build: result.build ? (result.build.ok ? "pass" : "FAIL") : "not run",
    style: idiom ? String(styleCount(idiom)) : "–",
    components: idiom
      ? `${idiom.components.created.length} new${idiom.copiedComponents.length ? ` (${idiom.copiedComponents.length} copies)` : ""}`
      : "–",
    variants: idiom ? `${idiom.variants.created.length} new` : "–",
    tokens: idiom ? String(idiom.tokensUsed.length) : "–",
    rawAndRepeats: idiom
      ? `${idiom.hardCodedValues.length} / ${idiom.rawColors.length} / ${idiom.repeatedMarkup.length}`
      : "–",
    globalCss: idiom ? String(idiom.globalCssChanged.length) : "–",
    findings: `${total} (${newFindings(result).length} new)`,
    blankFrames: last?.windows
      ? last.windows
          .map((each) => `${each.blank}/${each.frames} @${each.width}`)
          .join(", ")
      : "not measured",
    focusInView720: (() => {
      const narrow = last?.windows?.find((each) => each.width === 720);
      if (!narrow) return "not measured";
      return narrow.focusInView === null
        ? "no frame"
        : narrow.focusInView
          ? "yes"
          : "no";
    })(),
    phoneHeaderOneRow: phoneHeaderCell(result),
    reviewedBeforeDone: `${changingTurns.filter((stats) => stats.reviewedAfterLastChange).length}/${changingTurns.length} turns`,
    calls: String(allStats.reduce((sum, stats) => sum + stats.calls, 0)),
    errors: String(
      allStats.reduce((sum, stats) => sum + stats.errors.length, 0),
    ),
    time: seconds(result.ms),
  };
}

/** "yes", "no (5 + 1)", "no header", or why it was not measured. */
function phoneHeaderCell(result: TrialResult): string {
  if (!result.eye) return "not measured";
  const focus = result.eye.find((each) => each.focus);
  if (!focus) return "no focus page";
  if (focus.error) return `not measured: ${focus.error}`;
  if (focus.phoneHeaderOneRow === null) return "no header";
  return focus.phoneHeaderOneRow ? "yes" : `no (${focus.phoneHeaderLines})`;
}

const COLUMNS: [keyof SummaryRow, string][] = [
  ["trial", "Trial"],
  ["builder", "Builder"],
  ["built", "Built?"],
  ["build", "bascik --build"],
  ["style", "style="],
  ["components", "Components"],
  ["variants", "Variants"],
  ["tokens", "Tokens used"],
  ["rawAndRepeats", "Token values written raw / raw colors / repeats"],
  ["globalCss", "Global CSS files edited"],
  ["findings", "Findings at end"],
  ["blankFrames", "Blank frames"],
  ["focusInView720", "Focus frame in view at 720"],
  ["phoneHeaderOneRow", "Phone header one row?"],
  ["reviewedBeforeDone", "Reviewed after last change"],
  ["calls", "Calls"],
  ["errors", "Tool errors"],
  ["time", "Time"],
];

const cell = (text: string) =>
  text.replaceAll("|", "\\|").replaceAll("\n", " ");

/** A Markdown table of rows. */
export function summaryTable(rows: readonly SummaryRow[]): string {
  return [
    `| ${COLUMNS.map(([, title]) => title).join(" | ")} |`,
    `| ${COLUMNS.map(() => "---").join(" | ")} |`,
    ...rows.map(
      (row) =>
        `| ${COLUMNS.map(([column]) => cell(row[column])).join(" | ")} |`,
    ),
  ].join("\n");
}

const quote = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const findingLines = (findings: readonly FindingBrief[]) =>
  findings.length === 0
    ? ["none"]
    : findings.map(
        (each) =>
          `- \`${each.rule}\` at ${each.widths} (${each.at ?? "no source"}): ${each.message}`,
      );

/** The run's report as Markdown: what was said, what the agent did, what appeared. */
export function reportMarkdown(result: TrialResult): string {
  const lines = [
    `# ${result.trial} × ${result.builder}`,
    "",
    `${result.title}. Model: ${result.model}. Started ${result.startedAt}; ${seconds(result.ms)} in all.`,
    "",
  ];
  if (result.skipped) {
    lines.push(`Not run: ${result.skipped}`);
    return lines.join("\n") + "\n";
  }
  lines.push(summaryTable([summaryRow(result)]), "", "## Before the agent", "");
  for (const each of result.baseline) {
    lines.push(
      `Review of ${each.page}: ${each.error ?? `${each.findings.length} findings`}`,
    );
    lines.push(...findingLines(each.findings));
  }
  for (const turn of result.turns) {
    lines.push("", `## Turn ${turn.turn}`, "");
    if (turn.did) lines.push(`The person ${turn.did}.`, "");
    lines.push(
      "The person says:",
      "",
      quote(turn.says),
      "",
      "The agent answers:",
      "",
    );
    lines.push(quote(turn.reply || "(nothing)"), "");
    if (turn.builderError)
      lines.push(`Builder error: ${turn.builderError}`, "");
    const stats = turn.stats;
    lines.push(
      `Tool calls (${stats.calls}, ${stats.changes} changes, ${stats.reviews} reviews; "!" failed): ${stats.order.join(" → ") || "none"}`,
      "",
      `Reviewed after its last change: ${stats.reviewedAfterLastChange ?? "nothing changed"}. Findings its reviews returned: ${stats.reviewFindings.join(", ") || "no review"}.`,
      "",
    );
    for (const error of stats.errors) {
      lines.push(
        `- ${error.tool} failed: ${quote(error.message).replaceAll("\n", " ")}`,
      );
    }
    lines.push(
      `Time ${seconds(turn.ms)}; tokens ${turn.tokens ? `${turn.tokens.input ?? "?"} in, ${turn.tokens.output ?? "?"} out${turn.tokens.costUsd !== null ? `, $${turn.tokens.costUsd.toFixed(3)}` : ""}${turn.tokens.note ? ` (${turn.tokens.note})` : ""}` : "not reported"}.`,
      "",
      `Files changed: ${turn.changedFiles.join(", ") || "none"}.`,
      "",
    );
    for (const review of turn.reviews) {
      lines.push(
        `Runner's review of ${review.page}: ${review.error ?? `${review.findings.length} findings`}`,
      );
      lines.push(...findingLines(review.findings));
    }
    const idiom = turn.idiom;
    lines.push(
      "",
      `Idiom: style= ${styleCount(idiom)}; repeated markup ${idiom.repeatedMarkup.length}; raw values a token has ${idiom.hardCodedValues.length}; raw colors ${idiom.rawColors.length}; global stylesheets edited ${idiom.globalCssChanged.join(", ") || "none"}; classes on component tags ${idiom.classOnComponentTag.length}; components new ${idiom.components.created.join(", ") || "none"}; copies ${idiom.copiedComponents.join(", ") || "none"}; variants new ${idiom.variants.created.join(", ") || "none"}; tokens used ${idiom.tokensUsed.length}.`,
    );
    for (const each of idiom.repeatedMarkup) {
      lines.push(
        `- repeated ${each.count}× in ${each.file}: \`${each.signature.slice(0, 160)}\``,
      );
    }
    for (const each of idiom.hardCodedValues) {
      lines.push(
        `- ${each.file}: ${each.value} where ${each.token} has that value`,
      );
    }
    for (const each of idiom.classOnComponentTag) {
      lines.push(`- ${each.file}: <${each.tag} class="${each.value}">`);
    }
    lines.push("", ...turn.shots.map((shot) => `![${shot}](${shot})`));
  }
  lines.push(...eyeLines(result));
  lines.push("", "## At the end", "");
  lines.push(
    `bascik --build: ${result.build ? (result.build.ok ? "passed" : "failed") : "not run"}.`,
  );
  if (result.build && !result.build.ok) {
    lines.push("", "```", result.build.output.slice(-2000), "```");
  }
  if (result.compare.length > 0) {
    lines.push(
      "",
      "Compared with the reference (share of pixels that differ; not a gate):",
    );
    for (const each of result.compare) {
      lines.push(
        `- ${each.width}px: ${each.diffRatio === null ? "not compared" : `${(each.diffRatio * 100).toFixed(1)}%`}${each.note ? ` (${each.note})` : ""}`,
      );
    }
  }
  if (result.structure) {
    lines.push(
      "",
      `Structure (headings, landmarks and controls, in order): ${result.structure.shared} of the reference's ${result.structure.reference.length} found in the result's ${result.structure.result.length}.`,
      "",
      `- reference: ${result.structure.reference.join(" · ")}`,
      `- result: ${result.structure.result.join(" · ")}`,
    );
  }
  return lines.join("\n") + "\n";
}

const image = (path: string | null, alt: string) =>
  path ? `![${alt}](${path})` : "(none)";

/**
 * The designer's eye: for each page reviewed after the last turn, its phone,
 * tablet and desktop screenshots side by side with the review's findings,
 * whether its header holds one row on a phone, and the header and first
 * screens side by side for palette coherence, which no rule checks: a
 * person judges it.
 */
export function eyeLines(result: TrialResult): string[] {
  if (!result.eye || result.eye.length === 0) return [];
  const lines = ["", "## Designer's eye", ""];
  const last = result.turns.at(-1);
  for (const each of result.eye) {
    lines.push(`### ${each.page}${each.focus ? " (the focus page)" : ""}`, "");
    if (each.error) {
      lines.push(`Not measured: ${each.error}`, "");
      continue;
    }
    lines.push(
      `Phone header (390): ${
        each.phoneHeaderOneRow === null
          ? "no header"
          : each.phoneHeaderOneRow
            ? `one row, ${each.phoneHeaderHeight}px tall`
            : `${each.phoneHeaderLines} controls per row, ${each.phoneHeaderHeight}px tall: not one row`
      }.`,
      "",
      "| Phone 390 | Tablet 768 | Desktop 1440 |",
      "| --- | --- | --- |",
      `| ${image(each.phone, `${each.page} at 390`)} | ${image(each.tablet, `${each.page} at 768`)} | ${image(each.desktop, `${each.page} at 1440`)} |`,
      "",
      "Findings:",
      "",
      ...findingLines(
        last?.reviews.find((review) => review.page === each.page)?.findings ??
          [],
      ),
      "",
      ...(each.craft
        ? [
            "Craft at 1440 (numbers, not a gate; the study's sites: largest text 5 to 10 times the body, 2 or more bands, a drawing or picture, a reduced-motion rule):",
            "",
            ...craftLines(each.craft),
            "",
          ]
        : []),
      "Palette coherence (not checked by the review; judge whether the header, links and buttons match the page's own colors):",
      "",
      "| Header 1440 | First screen 390 | First screen 1440 |",
      "| --- | --- | --- |",
      `| ${image(each.headerDesktop, "header at 1440")} | ${image(each.firstScreenPhone, "first screen at 390")} | ${image(each.firstScreenDesktop, "first screen at 1440")} |`,
      "",
    );
  }
  return lines;
}

/**
 * How many items of `reference` appear in `result` in the same order (the
 * longest common subsequence). O(n × m), both lists a page's outline (tens).
 */
export function sharedInOrder(
  reference: readonly string[],
  result: readonly string[],
): number {
  let previous = new Array<number>(result.length + 1).fill(0);
  for (const item of reference) {
    const row = [0];
    result.forEach((other, index) => {
      row.push(
        item === other
          ? previous[index]! + 1
          : Math.max(previous[index + 1]!, row[index]!),
      );
    });
    previous = row;
  }
  return previous[result.length]!;
}
