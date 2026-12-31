import { expect, test } from "vitest";
import { compareFindings, type Comparable } from "./baseline.ts";

const header = (line: number, status?: Comparable["status"]): Comparable => ({
  rule: "wrapped-row",
  at: `../components/site-header/site-header.html:${line}:5`,
  own: true,
  element: "<div> “Home Shop”",
  usedAt: "src/pages/index.html:12:3",
  status,
});

test("an edit above an element does not make its old finding new", () => {
  // rebuild2 copilot: the header finding moved from line 74 to line 80.
  const { statuses, gone } = compareFindings([header(74)], [header(80)]);
  expect(statuses).toEqual(["already there"]);
  expect(gone).toBe(0);
});

test("a finding with no match is new, and one not found again is gone", () => {
  const button: Comparable = {
    rule: "target-size",
    at: "src/pages/index.html:20:7",
    own: true,
    element: "<a> “More”",
    usedAt: null,
  };
  expect(compareFindings([header(74)], [button])).toEqual({
    statuses: ["new"],
    gone: 1,
  });
});

test("another rule on the same element is new", () => {
  expect(
    compareFindings([header(74)], [{ ...header(74), rule: "contrast" }])
      .statuses,
  ).toEqual(["new"]);
});

test("the same line in another file is new", () => {
  expect(
    compareFindings(
      [header(74)],
      [{ ...header(74), at: "src/components/nav/nav.html:74:5" }],
    ).statuses,
  ).toEqual(["new"]);
});

test("two identical elements are matched to the nearest earlier one, each once", () => {
  const card = (line: number): Comparable => ({
    rule: "image-alt",
    at: `src/pages/index.html:${line}:5`,
    own: true,
    element: "<img>",
    usedAt: null,
  });
  // Two cards were there; a third was added below, and an edit above moved
  // the two old ones down by 3 lines.
  const { statuses, gone } = compareFindings(
    [card(10), card(20)],
    [card(13), card(23), card(40)],
  );
  expect(statuses).toEqual(["already there", "already there", "new"]);
  expect(gone).toBe(0);
});

test("a finding that was new stays new until it is fixed", () => {
  expect(compareFindings([header(74, "new")], [header(75)]).statuses).toEqual([
    "new",
  ]);
  expect(
    compareFindings([header(74, "already there")], [header(75)]).statuses,
  ).toEqual(["already there"]);
});

test("findings of an old trial run without element fields still match by rule and file", () => {
  expect(
    compareFindings(
      [{ rule: "overlap", at: "src/pages/a.html:3:1" }],
      [{ rule: "overlap", at: "src/pages/a.html:9:1" }],
    ).statuses,
  ).toEqual(["already there"]);
});

test("a row whose children's text changed is the same row (home-section claude, fix1: the site name changed)", () => {
  const row = (text: string, line: number): Comparable => ({
    ...header(line),
    element: `<div> “${text} Home About Blog Contact Da…”`,
    descriptor: "<div>",
  });
  expect(
    compareFindings([row("Example Site", 74)], [row("Crumb & Co.", 74)])
      .statuses,
  ).toEqual(["already there"]);
});

test("an element whose own words changed is new", () => {
  const text = (words: string): Comparable => ({
    rule: "contrast",
    at: "src/pages/index.html:9:5",
    own: true,
    element: `<p> “${words}”`,
    descriptor: `<p> “${words}”`,
    usedAt: null,
  });
  expect(compareFindings([text("Old")], [text("New")]).statuses).toEqual([
    "new",
  ]);
});
