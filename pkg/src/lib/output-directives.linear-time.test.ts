import { describe, expect, it } from "vitest";
import {
  directiveScriptParts,
  removeOutputDirectives,
} from "./output-directives.ts";
import { minifyPageHtml, sameDirectiveScripts } from "./page-minification.ts";
import {
  LINEAR_TIME_TIMEOUT_MS,
  expectLinearTime,
} from "./linear-time.test-helper.ts";

/**
 * Build script output is HTML Bascik did not write (a CMS post body, an API
 * response), and removal runs on every printed output, so it must stay
 * linear on hostile text. The regex it replaced was quadratic on a directive
 * open tag followed by many `</script ` with no `>`, and a fixpoint that
 * restarts from the start after each removal is quadratic on many directives
 * and on deep nesting.
 */
const HOSTILE: ReadonlyArray<readonly [string, (n: number) => string]> = [
  ["many directives", (n) => "<script data-bascik-build>x</script>".repeat(n)],
  [
    "nested directives",
    (n) =>
      `${"<scr".repeat(n)}<script data-bascik-build></script>${"ipt data-bascik-build>".repeat(n)}`,
  ],
  [
    "a directive before many unterminated end tags",
    (n) => `<script data-bascik-build>${"</script ".repeat(n)}`,
  ],
  ["many unfinished openers", (n) => "<script ".repeat(n)],
  ["many openers with an unclosed quote", (n) => '<script x="'.repeat(n)],
  [
    "openers that run across markup",
    (n) => "<script x=a'b></script>".repeat(n),
  ],
  ["many less-than signs", (n) => "<".repeat(n)],
  ["many tag pieces", (n) => "<scr".repeat(n)],
  [
    "many directive names after one opener",
    (n) => `<script ${"data-bascik-server ".repeat(n)}`,
  ],
  [
    "many placeholder types after one opener",
    (n) => `<script ${'type="text/bascik-server" '.repeat(n)}`,
  ],
  [
    "names inside a quote that never closes",
    (n) => `<script x="${" data-bascik-build".repeat(n)}`,
  ],
  [
    "many placeholders",
    (n) =>
      "<script type=text/bascik-server data-bascik-server-id=s></script>".repeat(
        n,
      ),
  ],
  [
    "openers inside one quoted value, each before markup",
    (n) => `${'<script x="<a '.repeat(n)}">`,
  ],
  [
    "script tag text in code before many end tags",
    (n) => `<script>${"s(/<script /g)</script>".repeat(n)}`,
  ],
  [
    "openers whose chains cross comments",
    (n) => `<p title="${"<script x=a'b\"><!--'-->".repeat(n)}">`,
  ],
  [
    "script tag text in code before markup, in many scripts",
    (n) =>
      `<script type="module">s(/<script/g); e.innerHTML = "<b>";</script>`.repeat(
        n,
      ),
  ],
  [
    "script tag text in one script's code, each before markup",
    (n) => `<script>${"t = ['<script ', '<i>'];".repeat(n)}</script>`,
  ],
  [
    "script tag text in many stylesheets, each before an unclosed quote",
    (n) => '<style>a{content:"<script x"}</style>'.repeat(n),
  ],
  [
    "script tag text in one stylesheet, each before markup",
    (n) => `<style>${'a{content:"<script x"}<b>'.repeat(n)}</style>`,
  ],
  ["many stylesheets with no end tag", (n) => '<style><script x"'.repeat(n)],
  [
    "stylesheets inside script tags' values",
    (n) => `${"<script title='<style>'><script x'".repeat(n)}</style>`,
  ],
];

describe("removeOutputDirectives", () => {
  it(
    "stays linear on hostile printed output",
    () => {
      for (const [label, input] of HOSTILE) {
        // Running it again on its own output removes nothing more.
        const once = removeOutputDirectives(input(2_000)).html;
        expect(removeOutputDirectives(once).html, label).toBe(once);
        expectLinearTime(input, 40_000, removeOutputDirectives, { label });
      }
    },
    LINEAR_TIME_TIMEOUT_MS * 4,
  );
});

describe("the minifier guard", () => {
  it(
    "compares directive scripts in linear time",
    () => {
      for (const [label, input] of HOSTILE) {
        expectLinearTime(input, 40_000, directiveScriptParts, { label });
        expectLinearTime(
          input,
          40_000,
          (html) => sameDirectiveScripts(html, html, true),
          { label },
        );
      }
    },
    LINEAR_TIME_TIMEOUT_MS * 4,
  );

  it(
    "guards the HTML minifier, which compares with its comments dropped, in linear time",
    () => {
      for (const [label, input] of [
        ...HOSTILE,
        [
          "many comments around directive scripts",
          (n: number) =>
            "<!-- <script data-bascik-server> --><script data-bascik-server>x</script>".repeat(
              n,
            ),
        ] as const,
      ])
        expectLinearTime(input, 20_000, (html) => minifyPageHtml(html), {
          label,
        });
    },
    LINEAR_TIME_TIMEOUT_MS * 4,
  );
});
