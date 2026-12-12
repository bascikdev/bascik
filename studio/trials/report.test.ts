import { describe, expect, test } from "vitest";
import { checkIdiom } from "./idiom.ts";
import type { CallRecord } from "./logged-mcp.ts";
import {
  callStats,
  eyeLines,
  newFindings,
  reportMarkdown,
  sharedInOrder,
  summaryRow,
  summaryTable,
  type EyeRecord,
  type TrialResult,
} from "./report.ts";

const call = (tool: string, extra: Partial<CallRecord> = {}): CallRecord => ({
  at: "2026-12-11T00:00:00.000Z",
  tool,
  input: "{}",
  ok: true,
  error: null,
  ms: 1,
  answerChars: 2,
  images: 0,
  findings: null,
  ...extra,
});

describe("callStats", () => {
  test("a review after the last change, with fewer findings, counts as reviewed and fixed", () => {
    const stats = callStats([
      call("list_components"),
      call("write_page"),
      call("review_page", { findings: 2 }),
      call("edit_component", {
        ok: false,
        error: "That text is in <x> more than once.",
      }),
      call("edit_component"),
      call("review_page", { findings: 0 }),
    ]);
    expect(stats.calls).toBe(6);
    expect(stats.changes).toBe(2);
    expect(stats.reviews).toBe(2);
    expect(stats.order).toEqual([
      "list_components",
      "write_page",
      "review_page",
      "edit_component!",
      "edit_component",
      "review_page",
    ]);
    expect(stats.errors).toEqual([
      {
        tool: "edit_component",
        message: "That text is in <x> more than once.",
      },
    ]);
    expect(stats.reviewedAfterLastChange).toBe(true);
    expect(stats.reviewFindings).toEqual([2, 0]);
    expect(stats.fixedFindings).toBe(true);
  });

  test("a change after the last review is not reviewed; a failed change does not count", () => {
    expect(
      callStats([call("review_page", { findings: 1 }), call("edit_page")])
        .reviewedAfterLastChange,
    ).toBe(false);
    expect(
      callStats([call("edit_page", { ok: false, error: "x" })])
        .reviewedAfterLastChange,
    ).toBe(null);
  });

  test("no review means fixed is unknown", () => {
    expect(callStats([call("write_page")]).fixedFindings).toBe(null);
  });
});

test("sharedInOrder is the longest common subsequence", () => {
  expect(sharedInOrder(["h1: A", "p", "a: B"], ["h1: A", "a: B"])).toBe(2);
  expect(sharedInOrder(["a", "b"], ["b", "a"])).toBe(1);
  expect(sharedInOrder([], ["a"])).toBe(0);
});

const idiom = checkIdiom({}, { "src/pages/index.html": "<main></main>" }, []);
const finding = (rule: string, at: string) => ({
  rule,
  widths: "390",
  at,
  message: `${rule} here`,
});

const result = (over: Partial<TrialResult> = {}): TrialResult => ({
  trial: "home-section",
  title: "Add a section",
  builder: "claude",
  model: "sonnet",
  skipped: null,
  startedAt: "2026-12-11T00:00:00.000Z",
  ms: 61_000,
  baseline: [
    {
      page: "index.html",
      error: null,
      findings: [
        finding(
          "wrapped-row",
          "../components/site-header/site-header.html:74:5",
        ),
      ],
    },
  ],
  turns: [
    {
      turn: 1,
      says: "Show my three best sellers.",
      did: null,
      reply: "Done | added it.",
      ms: 30_000,
      tokens: { input: 1000, output: 200, costUsd: 0.05, note: null },
      builderError: null,
      stats: callStats([
        call("write_page"),
        call("review_page", { findings: 1 }),
      ]),
      changedFiles: ["src/pages/index.html"],
      reviews: [
        {
          page: "index.html",
          error: null,
          findings: [
            finding(
              "wrapped-row",
              "../components/site-header/site-header.html:74:5",
            ),
            finding("contrast", "src/pages/index.html:20:7"),
          ],
        },
      ],
      idiom,
      shots: ["turn-1/studio-1440.png"],
    },
  ],
  build: { ok: true, output: "" },
  compare: [],
  structure: null,
  ...over,
});

describe("summary", () => {
  test("new findings leave out those that were there before the agent", () => {
    expect(newFindings(result()).map((each) => each.rule)).toEqual([
      "contrast",
    ]);
  });

  test("an old finding whose line moved is not new (rebuild2 copilot: line 74 to 80)", () => {
    const moved = result();
    moved.turns[0]!.reviews[0]!.findings[0] = finding(
      "wrapped-row",
      "../components/site-header/site-header.html:80:5",
    );
    expect(newFindings(moved).map((each) => each.rule)).toEqual(["contrast"]);
  });

  test("a new page's shared-header finding is matched against the other pages' baseline (pricing-page, fix1)", () => {
    const added = result();
    added.turns[0]!.reviews.push({
      page: "pricing.html",
      error: null,
      findings: [
        {
          ...finding(
            "wrapped-row",
            "../components/site-header/site-header.html:74:5",
          ),
          usedAt: "src/pages/pricing.html:22:5",
        },
        finding("overlap", "src/pages/pricing.html:30:5"),
      ],
    });
    expect(newFindings(added).map((each) => each.rule)).toEqual([
      "contrast",
      "overlap",
    ]);
  });

  test("blank frames and the focus frame at 720 are read from the last turn's windows", () => {
    const shown = result();
    shown.turns[0]!.windows = [
      { width: 1440, frames: 9, blank: 0, focusInView: true },
      { width: 720, frames: 9, blank: 1, focusInView: false },
    ];
    const row = summaryRow(shown);
    expect(row.blankFrames).toBe("0/9 @1440, 1/9 @720");
    expect(row.focusInView720).toBe("no");
  });

  test("a row reads the last turn, the build and every turn's calls", () => {
    expect(summaryRow(result())).toEqual({
      trial: "home-section",
      builder: "claude",
      built: "yes",
      build: "pass",
      style: "0",
      components: "0 new",
      variants: "0 new",
      tokens: "0",
      rawAndRepeats: "0 / 0 / 0",
      globalCss: "0",
      findings: "2 (1 new)",
      blankFrames: "not measured",
      focusInView720: "not measured",
      phoneHeaderOneRow: "not measured",
      reviewedBeforeDone: "1/1 turns",
      calls: "2",
      errors: "0",
      time: "61s",
    });
  });

  test("a skipped builder says why", () => {
    const row = summaryRow(
      result({ skipped: "not available: no copilot on PATH", turns: [] }),
    );
    expect(row.built).toBe("not available: no copilot on PATH");
    expect(row.calls).toBe("–");
  });

  test("the table escapes pipes and has one line per row", () => {
    const table = summaryTable([summaryRow(result())]).split("\n");
    expect(table).toHaveLength(3);
    expect(table[0]).toContain("| Trial | Builder |");
  });
});

test("the report shows what was said, what the agent did and what appeared", () => {
  const markdown = reportMarkdown(result());
  expect(markdown).toContain("> Show my three best sellers.");
  expect(markdown).toContain("write_page → review_page");
  expect(markdown).toContain("`contrast` at 390");
  expect(markdown).toContain(
    "![turn-1/studio-1440.png](turn-1/studio-1440.png)",
  );
  expect(markdown).toContain("bascik --build: passed.");
});

describe("the designer's eye", () => {
  const eye = (over: Partial<EyeRecord> = {}): EyeRecord => ({
    page: "index.html",
    focus: true,
    error: null,
    phoneHeaderOneRow: false,
    phoneHeaderLines: "5 + 1",
    phoneHeaderHeight: 108,
    phone: "turn-1/index-390.png",
    tablet: "turn-1/index-768.png",
    desktop: "turn-1/index-1440.png",
    firstScreenPhone: "eye/index-first-screen-390.png",
    firstScreenDesktop: "eye/index-first-screen-1440.png",
    headerDesktop: "eye/index-header-1440.png",
    ...over,
  });

  test("the summary says whether the focus page's phone header is one row", () => {
    expect(summaryRow(result()).phoneHeaderOneRow).toBe("not measured");
    expect(summaryRow(result({ eye: [eye()] })).phoneHeaderOneRow).toBe(
      "no (5 + 1)",
    );
    expect(
      summaryRow(
        result({
          eye: [eye({ phoneHeaderOneRow: true, phoneHeaderLines: "6" })],
        }),
      ).phoneHeaderOneRow,
    ).toBe("yes");
    expect(
      summaryRow(result({ eye: [eye({ phoneHeaderOneRow: null })] }))
        .phoneHeaderOneRow,
    ).toBe("no header");
    expect(
      summaryRow(result({ eye: [eye({ focus: false })] })).phoneHeaderOneRow,
    ).toBe("no focus page");
    expect(summaryTable([summaryRow(result())])).toContain(
      "Phone header one row?",
    );
  });

  test("each page's three widths sit beside its findings, and palette coherence is left to a person", () => {
    const text = eyeLines(result({ eye: [eye()] })).join("\n");
    expect(text).toContain("## Designer's eye");
    expect(text).toContain("### index.html (the focus page)");
    expect(text).toContain(
      "Phone header (390): 5 + 1 controls per row, 108px tall: not one row.",
    );
    expect(text).toContain(
      "| ![index.html at 390](turn-1/index-390.png) | ![index.html at 768](turn-1/index-768.png) | ![index.html at 1440](turn-1/index-1440.png) |",
    );
    expect(text).toContain("- `contrast` at 390 (src/pages/index.html:20:7)");
    expect(text).toContain("Palette coherence (not checked by the review");
    expect(text).toContain("![header at 1440](eye/index-header-1440.png)");
    expect(text).not.toContain("Craft at 1440");
    expect(eyeLines(result())).toEqual([]);
  });

  test("shows a page's craft numbers when they were measured", () => {
    const text = eyeLines(
      result({
        eye: [
          {
            ...eye(),
            craft: {
              bodyPx: 16,
              display: { px: 128, leading: 0.9, tracking: -0.03, text: "Hi" },
              displayRatio: 8,
              families: ["Inter", "Fraunces"],
              bandBackgrounds: ["rgb(0, 0, 0)"],
              drawings: 2,
              pictures: 1,
              keyframes: 1,
              transitions: 3,
              reducedMotionRule: false,
            },
          },
        ],
      }),
    ).join("\n");
    expect(text).toContain("Craft at 1440");
    expect(text).toContain(
      '- Largest text: 128px, 8.0 times the body (16px), line height 0.90, letter spacing -0.030em: "Hi"',
    );
    expect(text).toContain("- Type families shown: 2 (Inter, Fraunces)");
    expect(text).toContain("- Drawn graphics: 2; pictures and films: 1");
    expect(text).toContain("reduced-motion rule: NO");
    expect(
      eyeLines(result({ eye: [{ ...eye(), craft: null }] })).join("\n"),
    ).not.toContain("Craft at 1440");
  });
});
