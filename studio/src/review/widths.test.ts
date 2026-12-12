import { expect, test } from "vitest";
import {
  breakpointsOf,
  heightFor,
  MAX_WIDTH,
  mediaQueries,
  mediaWidths,
  WIDE_FROM,
  WIDE_WIDTHS,
  widthMatrix,
  widthRanges,
} from "./widths.ts";

test("a media query's widths: min, max and range forms, in px, em and rem", () => {
  expect(mediaWidths("(min-width: 600px)")).toEqual([600]);
  // A fraction is floored, so B and B + 1 fall on the two sides of it.
  expect(mediaWidths("(max-width: 719.98px)")).toEqual([719]);
  // An em in a media query is the browser's 16px, whatever the page sets.
  expect(mediaWidths("screen and (min-width: 40em)")).toEqual([640]);
  expect(mediaWidths("(max-width: 48rem)")).toEqual([768]);
  expect(mediaWidths("(width < 720px)")).toEqual([720]);
  expect(mediaWidths("(720px <= width)")).toEqual([720]);
  expect(mediaWidths("(400px <= width <= 700px)").sort()).toEqual([400, 700]);
  expect(
    mediaWidths("(min-width: 30em) and (max-width: 1199px)").sort(),
  ).toEqual([1199, 480]);
});

test("features that are not the page's width are not breakpoints", () => {
  expect(mediaWidths("(prefers-color-scheme: dark)")).toEqual([]);
  expect(mediaWidths("(min-height: 600px)")).toEqual([]);
  expect(mediaWidths("(min-device-width: 600px)")).toEqual([]);
  expect(mediaWidths("(device-width < 600px)")).toEqual([]);
  expect(mediaWidths("(hover: hover) and (pointer: fine)")).toEqual([]);
  expect(mediaWidths("print")).toEqual([]);
});

test("the media queries of CSS text, nested ones too, without comments or container queries", () => {
  const css = `
    .a { color: red; }
    /* @media (min-width: 999px) { .old {} } */
    @media (min-width: 600px) {
      .a { color: blue; }
      @media (prefers-reduced-motion: reduce) { .a { transition: none; } }
    }
    @container card (min-width: 400px) { .b { gap: 0; } }
    @media   screen and
      (max-width: 719.98px) { .c { display: none; } }
    .d { min-width: 120px; width: 1100px; }
  `;
  expect(mediaQueries(css)).toEqual([
    "(min-width: 600px)",
    "(prefers-reduced-motion: reduce)",
    "screen and (max-width: 719.98px)",
  ]);
  expect(breakpointsOf(mediaQueries(css))).toEqual([
    { px: 600, queries: ["(min-width: 600px)"] },
    { px: 719, queries: ["screen and (max-width: 719.98px)"] },
  ]);
});

test("one breakpoint declared by several queries is one breakpoint, with each query", () => {
  expect(
    breakpointsOf([
      "(min-width: 768px)",
      "(max-width: 767px)",
      "(min-width: 48em)",
      "(min-width: 768px)",
    ]),
  ).toEqual([
    { px: 767, queries: ["(max-width: 767px)"] },
    { px: 768, queries: ["(min-width: 768px)", "(min-width: 48em)"] },
  ]);
});

test("the matrix: 360, the screenshots, B - 1, B, B + 1, the midpoints, 1920 and the very wide screens, each with why", () => {
  const matrix = widthMatrix(breakpointsOf(["(min-width: 600px)"]));
  expect(matrix.widths.map((each) => each.width)).toEqual([
    360, 390, 480, 599, 600, 601, 768, 1260, 1440, 1920, 2560, 3840, 5120,
  ]);
  const why = Object.fromEntries(
    matrix.widths.map((each) => [each.width, each.why]),
  );
  expect(why[360]).toEqual(["the narrowest width designed for"]);
  expect(why[599]).toEqual(["B - 1 of @media (min-width: 600px)"]);
  expect(why[600]).toEqual(["B of @media (min-width: 600px)"]);
  expect(why[601]).toEqual(["B + 1 of @media (min-width: 600px)"]);
  expect(why[480]).toEqual(["the midpoint between 360 and 600"]);
  expect(why[1260]).toEqual(["the midpoint between 600 and 1920"]);
  expect(why[768]).toEqual(["the middle screenshot"]);
  expect(why[1920]).toEqual(["a full HD screen"]);
  expect(why[2560]).toEqual(["a very wide screen (1440p)"]);
  expect(why[3840]).toEqual(["a very wide screen (4K)"]);
  expect(why[5120]).toEqual([
    "the widest width checked (5K, an ultrawide, or a page zoomed far out)",
  ]);
  expect(matrix.dropped).toEqual([]);
  expect(matrix.outside).toEqual([]);
});

test("a page with no breakpoints is checked at the bounds, the screenshots, the middle and the very wide screens", () => {
  expect(widthMatrix([]).widths.map((each) => each.width)).toEqual([
    360, 390, 768, 1140, 1440, 1920, 2560, 3840, 5120,
  ]);
});

test("the very wide widths start where the wide-screen rules do, and end the matrix", () => {
  expect(WIDE_WIDTHS).toEqual([2560, 3840, 5120]);
  expect(WIDE_FROM).toBe(WIDE_WIDTHS[0]);
  expect(MAX_WIDTH).toBe(WIDE_WIDTHS.at(-1));
});

test("a breakpoint past 1920 is checked at B - 1, B and B + 1; midpoints stop at 1920, where the fixed wide widths take over", () => {
  const matrix = widthMatrix(
    breakpointsOf(["(min-width: 600px)", "(min-width: 3000px)"]),
  );
  expect(matrix.widths.map((each) => each.width)).toEqual([
    360, 390, 480, 599, 600, 601, 768, 1260, 1440, 1920, 2560, 2999, 3000, 3001,
    3840, 5120,
  ]);
  expect(matrix.outside).toEqual([]);
  // A breakpoint on a fixed wide width says both.
  const on = widthMatrix(breakpointsOf(["(min-width: 2560px)"]));
  expect(on.widths.find((each) => each.width === 2560)?.why).toEqual([
    "a very wide screen (1440p)",
    "B of @media (min-width: 2560px)",
  ]);
  expect(on.widths.map((each) => each.width)).toEqual([
    360, 390, 768, 1140, 1440, 1920, 2559, 2560, 2561, 3840, 5120,
  ]);
});

test("a width that is two things says both", () => {
  const matrix = widthMatrix(breakpointsOf(["(max-width: 767px)"]));
  expect(matrix.widths.find((each) => each.width === 768)?.why).toEqual([
    "the middle screenshot",
    "B + 1 of @media (max-width: 767px)",
  ]);
});

test("breakpoints outside 360 to 5120 are listed as not checked; their neighbors inside still count", () => {
  const matrix = widthMatrix(
    breakpointsOf([
      "(min-width: 320px)",
      "(min-width: 7680px)",
      "(max-width: 360px)",
      "(max-width: 5120px)",
    ]),
  );
  expect(matrix.outside.map((each) => each.px)).toEqual([320, 7680]);
  // 5120 is B; 5119 is B - 1; 5121 is outside.
  expect(matrix.widths.map((each) => each.width)).toContain(5119);
  expect(matrix.widths.map((each) => each.width)).not.toContain(5121);
  // 360 is B; 359 is outside; 361 is B + 1.
  expect(matrix.widths.map((each) => each.width)).toContain(361);
  expect(matrix.widths.map((each) => each.width)).not.toContain(359);
});

test("the cap keeps the bounds, the screenshots and the very wide widths, then every B, then B - 1 and B + 1, then midpoints, and names what it left out", () => {
  const queries = Array.from(
    { length: 20 },
    (_, index) => `(min-width: ${400 + index * 70}px)`,
  );
  const first = widthMatrix(breakpointsOf(queries));
  const again = widthMatrix(breakpointsOf([...queries].reverse()));
  expect(first).toEqual(again);
  expect(first.widths).toHaveLength(40);
  const widths = first.widths.map((each) => each.width);
  for (const kept of [360, 390, 768, 1440, 1920, 2560, 3840, 5120]) {
    expect(widths).toContain(kept);
  }
  for (let index = 0; index < 20; index++) {
    expect(widths).toContain(400 + index * 70);
  }
  expect(first.dropped.length).toBeGreaterThan(0);
  expect(first.dropped.every((each) => !widths.includes(each.width))).toBe(
    true,
  );
  // Widths stay sorted.
  expect(widths).toEqual([...widths].sort((a, b) => a - b));
});

test("each width has a height: a phone, a portrait tablet, a laptop, a very wide screen", () => {
  expect(
    [360, 767, 768, 1023, 1024, 1920, 2559, 2560, 3840, 5120].map(heightFor),
  ).toEqual([812, 812, 1024, 1024, 900, 900, 900, 1440, 1440, 1440]);
});

test("widths as ranges over the matrix", () => {
  const matrix = [360, 390, 480, 599, 600, 1440];
  expect(widthRanges([360, 390, 480], matrix)).toBe("360–480");
  expect(widthRanges([360, 600, 1440], matrix)).toBe("360, 600–1440");
  expect(widthRanges([599], matrix)).toBe("599");
  expect(widthRanges([], matrix)).toBe("");
});
