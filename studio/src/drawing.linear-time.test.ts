import { expect, test } from "vitest";
import {
  growthOf,
  LINEAR_TIME_TIMEOUT_MS,
} from "../../lsp/src/linear-time.test.util.ts";
import { readDrawing } from "./drawing.ts";
import { svg } from "./test-drawings.ts";

/** Each made four times as large. The last number is the larger one. */
const SHAPES: [string, (n: number) => string, number][] = [
  [
    "elements, names and what they name",
    (n) =>
      svg(
        Array.from(
          { length: n },
          (_, i) =>
            `<g id="a${i}" class="b" fill="url(#a${i - 1})"><path d="M0 0h9"/></g>`,
        )
          .join("")
          // So that no more than two are in one another.
          .replace(/#a(\d*[13579])\b/g, "#b$1"),
      ),
    40_000,
  ],
  [
    "names of nothing, in a part that is shown often",
    (n) =>
      svg(
        `<g id="a" style="fill:${"url(#b)".repeat(n)}"/>${'<use href="#a"/>'.repeat(n)}`,
      ),
    20_000,
  ],
  [
    "comments that do not end",
    (n) => svg(`<style>${"/* ".repeat(n)}</style>`),
    400_000,
  ],
  [
    "strings in a style",
    (n) => svg(`<style>${"'a' ".repeat(n)}</style>`),
    400_000,
  ],
  [
    "an address that does not end",
    (n) => svg(`<style>url(${" ".repeat(n)}</style>`),
    1_000_000,
  ],
  [
    "a word that is no function",
    (n) => svg(`<style>''${"a".repeat(n)}</style>`),
    1_000_000,
  ],
  [
    "a picture in single bytes",
    (n) => svg(`<image href="data:,${"%41".repeat(n)}"/>`),
    400_000,
  ],
  ["words", (n) => svg(`<text>${"a&gt;".repeat(n)}</text>`), 400_000],
];

test.each(SHAPES)(
  "reading does not grow faster than the file: %s",
  (_, make, n) => {
    const [small, large] = [n / 4, n].map((size) => Buffer.from(make(size)));
    // Linear work reads about 4, and quadratic about 16.
    expect(
      growthOf(
        () => readDrawing(small!),
        () => readDrawing(large!),
      ),
    ).toBeLessThan(8);
  },
  LINEAR_TIME_TIMEOUT_MS,
);
