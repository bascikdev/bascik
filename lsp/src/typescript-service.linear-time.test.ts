/**
 * Linear-time checks for TypeScript block diagnostics, which run on every keystroke in a page.
 *
 * The language server's own work for a keystroke in a page with four times the blocks may cost about four times as
 * much, never sixteen: finding the blocks, keeping the unchanged ones' versions and mapping offsets back must not
 * rescan the page per block. (TypeScript's own work can grow faster: see `pageOf`.) The block scan itself must stay
 * linear on half-typed markup: script tags that never close, quotes that never end, and comments.
 */
import { afterAll, describe, expect, it } from "vitest";
import {
  extractPageScopeScripts,
  extractTypeScriptBlocks,
} from "./typescript-blocks.js";
import { TypeScriptProject } from "./typescript-service.js";
import { LINEAR_TIME_TIMEOUT_MS, growthOf } from "./linear-time.test.util.js";
import { createFixture, typescript6 as ts } from "./typescript.test.util.js";

const fixture = createFixture({ "bascik.config.ts": "export default {};\n" });
afterAll(() => fixture.remove());

// Both inputs must exceed V8's large-object allocation boundary. Unit counts alone
// cross it for some fixtures: 8,000/32,000 unclosed-comment units are 56 KB/224 KB.
const SMALL_SCAN_CHARACTERS = 256_000;
// A fixture that is one long run of text is scanned by a native search at memory speed, so its cost per character
// is the CPU's cost of reading memory, which changes where an input stops fitting a cache. Where that is depends on
// the runner: the same linear search read 3.0 at 256 KB against 1 MB, 5.2 to 5.6 at 1 MB against 4 MB and 4.4 at 4 MB
// against 16 MB on one CI runner, and checks of it at 4 MB against 16 MB read 12.2 to 16.6 on others. So such a
// check is measured against a native search over the same two texts (`MEMORY_BOUND_REFERENCE`), which pays the same
// cost of reading them: a linear scan grows about as much as it does (1), and work that rescans the text for each
// character about four times as much. Both texts stay past the large-object boundary, and large enough that each run
// is a few milliseconds of reading.
const MEMORY_BOUND_SCAN_CHARACTERS = 4_000_000;
/** One native pass over all of `text`: U+0001 never occurs in the fixtures. */
const MEMORY_BOUND_REFERENCE = (text: string) => text.indexOf("\u0001");
/** How much more a memory-bound scan grows than reading its texts does. Linear reads about 1, quadratic about 4. */
const MAX_GROWTH_OVER_READING = 2;
const scanGrowth = (
  html: (count: number) => string,
  scan: (text: string) => unknown,
  memoryBound = false,
): number => {
  const smallCharacters = memoryBound
    ? MEMORY_BOUND_SCAN_CHARACTERS
    : SMALL_SCAN_CHARACTERS;
  const prefixLength = html(0).length;
  const unitLength = html(1).length - prefixLength;
  expect(unitLength).toBeGreaterThan(0);
  const smallCount = Math.ceil(smallCharacters / unitLength);
  const small = html(smallCount);
  const large = html(4 * smallCount);
  expect(small.length).toBeGreaterThanOrEqual(smallCharacters);
  expect(large.length - prefixLength).toBe(4 * (small.length - prefixLength));
  if (memoryBound) expect(large.includes("\u0001")).toBe(false);
  const growth = growthOf(
    () => scan(small),
    () => scan(large),
  );
  if (!memoryBound) return growth;
  return (
    growth /
    growthOf(
      () => MEMORY_BOUND_REFERENCE(small),
      () => MEMORY_BOUND_REFERENCE(large),
    )
  );
};

/** The bar a scan's growth must stay under: over reading its texts for a memory-bound one, 8 otherwise. */
const maxScanGrowth = (memoryBound = false) =>
  memoryBound ? MAX_GROWTH_OVER_READING : 8;

/**
 * A page of `count` client blocks, each with a little typed code that reads only its own names, on purpose. Where
 * blocks read a name declared outside them, such as `document` or a `const` or `let` of an earlier block, a keystroke
 * grows faster than the page: with `document.title = ...` in each block, 5 ms at 100 blocks, 17 at 400, 56 at 800,
 * 175 at 1,600 and 590 at 3,200 (one Mac); with one shared `const`, 6, 22, 73, 218 and 649. That is TypeScript's own
 * work: for each such read it walks back over the statements above it (`getTypeAtFlowNode`, about three quarters of
 * the time at 3,200 blocks), and a plain `.ts` file with the same statements grows the same way. What the language
 * server itself does stays in proportion to the page, and this page shows it.
 */
const pageOf = (count: number, edited: string) =>
  Array.from(
    { length: count },
    (_, index) =>
      `<section>Milk frother ${index}</section>\n<script type="text/typescript">\n  const speed${index}: number = ${index === 0 ? edited : index};\n  const twice${index}: number = speed${index} * 2;\n</script>\n`,
  ).join("");

describe("TypeScript block diagnostics: linear time", () => {
  it(
    "costs a keystroke in proportion to the page's block count",
    () => {
      const keystrokeIn = (count: number) => {
        const service = new TypeScriptProject({
          ts,
          projectRoot: fixture.root,
          importRoot: fixture.file("src"),
        });
        const file = fixture.write(
          `src/pages/blocks-${count}.html`,
          pageOf(count, "0"),
        );
        let typed = 0;
        // Warm the program, as an open page is, so the samples measure keystrokes only.
        service.diagnostics(file, pageOf(count, "0"));
        return () => {
          typed++;
          // Alternate between a valid and an invalid value in the first block only.
          const text = pageOf(
            count,
            typed % 2 === 0 ? String(typed) : `"${typed}"`,
          );
          const diagnostics = service.diagnostics(file, text);
          if (diagnostics.length !== typed % 2)
            throw new Error("unexpected diagnostics");
        };
      };
      // Linear reads 3.5 to 4.3 here. One more block scan of the page per block reads 14 to 17, and a lighter pass per
      // block (a regular expression over the page) 7.7 to 9.3, so the limit is 6. At 100 and 400 blocks TypeScript's
      // fixed cost hid the lighter one. Both sizes are past the 500 scripts `TypeScriptProject.classicScript` keeps:
      // with only the larger past it, only its blocks are read again on each keystroke, and linear work reads higher.
      expect(growthOf(keystrokeIn(1_000), keystrokeIn(4_000))).toBeLessThan(6);
    },
    LINEAR_TIME_TIMEOUT_MS,
  );

  // The third entry marks a memory-bound fixture (see MEMORY_BOUND_SCAN_CHARACTERS).
  const scans: Array<[string, (n: number) => string, boolean?]> = [
    [
      "script tags that never close",
      (n) => `text/typescript ${'<script type="text/typescript">'.repeat(n)}`,
    ],
    [
      "open tags missing their >",
      (n) => `text/typescript ${"<script type=x ".repeat(n)}`,
    ],
    [
      "a quote that never ends",
      (n) => `text/typescript <script type="${"a".repeat(n)}`,
      true,
    ],
    [
      "many comments",
      (n) => `text/typescript ${"<!-- <script> -->".repeat(n)}`,
    ],
    [
      "an unclosed comment",
      (n) => `text/typescript <!--${"<script>".repeat(n)}`,
    ],
    [
      "many closed blocks",
      (n) => '<script type="text/typescript">let a = 1;</script>'.repeat(n),
    ],
    [
      "end tags that are not script end tags",
      (n) =>
        `<script type="text/typescript">${"</scripts>".repeat(n)}</script>`,
    ],
  ];

  it.each(scans)(
    "finds blocks in linear time with %s",
    (_label, html, memoryBound) => {
      expect(
        scanGrowth(html, extractTypeScriptBlocks, memoryBound),
      ).toBeLessThan(maxScanGrowth(memoryBound));
    },
    LINEAR_TIME_TIMEOUT_MS,
  );

  it.each(scans)(
    "finds the page's classic scripts in linear time with %s",
    (_label, html, memoryBound) => {
      expect(
        scanGrowth(
          (n) => html(n).replaceAll("text/typescript", "text/javascript"),
          extractPageScopeScripts,
          memoryBound,
        ),
      ).toBeLessThan(maxScanGrowth(memoryBound));
    },
    LINEAR_TIME_TIMEOUT_MS,
  );

  it(
    "costs a keystroke in proportion to the page's plain scripts, whose names stay known",
    () => {
      const keystrokeIn = (count: number) => {
        const service = new TypeScriptProject({
          ts,
          projectRoot: fixture.root,
          importRoot: fixture.file("src"),
        });
        const plain = Array.from(
          { length: count },
          (_, index) =>
            `<script>function track${index}(name) { return name; }</script>\n`,
        ).join("");
        const pageWith = (value: string) =>
          `${plain}<script type="text/typescript">\n  track${count - 1}("open");\n  const speed: number = ${value};\n</script>\n`;
        const file = fixture.write(
          `src/pages/plain-${count}.html`,
          pageWith("0"),
        );
        let typed = 0;
        service.diagnostics(file, pageWith("0"));
        return () => {
          typed++;
          const diagnostics = service.diagnostics(
            file,
            pageWith(typed % 2 === 0 ? String(typed) : `"${typed}"`),
          );
          if (diagnostics.length !== typed % 2)
            throw new Error("unexpected diagnostics");
        };
      };
      // Linear reads 3.1 to 3.5 here, a regular expression over the page per script 5.7 to 6.7, and one more scan for
      // scripts per script 16, so the limit is 5. At 200 and 800 scripts TypeScript's fixed cost hid the regular
      // expression (2.9 to 3.3). Both sizes are past the 500 scripts `classicScript` keeps, as above.
      expect(growthOf(keystrokeIn(1_000), keystrokeIn(4_000))).toBeLessThan(5);
    },
    LINEAR_TIME_TIMEOUT_MS,
  );
});
