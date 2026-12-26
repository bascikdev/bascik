/**
 * Prompt 82: single-pass script tokenization and char-code scanning.
 *
 * 1. Operation-count guard: extractScriptDeps must tokenize a script exactly
 *    once. Before this prompt findModuleSpecifiers and
 *    findCallArgumentStringLiterals each tokenized independently (2 passes).
 * 2. Exhaustive BMP equivalence: every char-code predicate used by scanCode
 *    must agree with the regex it replaced on all 65,536 BMP code units.
 * 3. Output identity: the single-pass extraction returns the same specifiers
 *    and call-argument literals as the two separate calls.
 */
import { describe, expect, it } from "vitest";
import {
  __tokenizeStatsForTests,
  findModuleSpecifiers,
  findCallArgumentStringLiterals,
  scanScript,
  __charClassesForTests,
} from "./module-specifiers.ts";
import { extractScriptDeps } from "./build-scripts.ts";

const SAMPLE = `
import { renderMd } from '@/lib/md-renderer.ts';
import x from "./helpers/x.ts"; // comment with 'quotes'
const re = /a[/]b/g; const y = a / b / c;
const data = await readFile('./content/page.md', 'utf8');
const j = JSON.parse(readFileSync("./data/items.json"));
export { x } from '../shared/y.mjs';
const t = \`tpl \${fn('./inner/z.md')} end\`;
console.log(a.import, "not-an-import.md");
`;

describe("extractScriptDeps tokenization count", () => {
  it("tokenizes each script body exactly once", () => {
    __tokenizeStatsForTests.reset();
    extractScriptDeps(SAMPLE, "/proj/src/pages", { importRoot: "/proj/src" });
    expect(__tokenizeStatsForTests.tokenizeCalls).toBe(1);
  });
});

describe("scanScript single-pass extraction matches the two separate calls", () => {
  it("returns identical module specifiers and call-argument literals", () => {
    const { moduleSpecifiers, callArgumentLiterals } = scanScript(SAMPLE);
    expect(moduleSpecifiers).toEqual(findModuleSpecifiers(SAMPLE));
    expect(callArgumentLiterals).toEqual(
      findCallArgumentStringLiterals(SAMPLE),
    );
    expect(moduleSpecifiers.map((s) => s.value)).toEqual([
      "@/lib/md-renderer.ts",
      "./helpers/x.ts",
      "../shared/y.mjs",
    ]);
    expect(callArgumentLiterals.map((s) => s.value)).toEqual([
      "./content/page.md",
      "utf8",
      "./data/items.json",
      "./inner/z.md",
      "not-an-import.md",
    ]);
  });
});

describe("char-code predicates are exhaustively equivalent to their regexes over the BMP", () => {
  const cases: [string, (code: number) => boolean, RegExp][] = [
    ["isSpace ~ /\\s/", __charClassesForTests.isSpace, /\s/],
    [
      "isIdStart ~ /[A-Za-z_$]|[^\\x00-\\x7f\\s]/",
      __charClassesForTests.isIdStart,
      /[A-Za-z_$]|[^\x00-\x7f\s]/,
    ],
    [
      "isIdPart ~ /[A-Za-z0-9_$]|[^\\x00-\\x7f\\s]/",
      __charClassesForTests.isIdPart,
      /[A-Za-z0-9_$]|[^\x00-\x7f\s]/,
    ],
    ["isDigit ~ /[0-9]/", __charClassesForTests.isDigit, /[0-9]/],
    [
      "isNumberPart ~ /[A-Za-z0-9_.]/",
      __charClassesForTests.isNumberPart,
      /[A-Za-z0-9_.]/,
    ],
    ["isAlpha ~ /[A-Za-z]/", __charClassesForTests.isAlpha, /[A-Za-z]/],
  ];
  for (const [name, predicate, regex] of cases) {
    it(name, () => {
      const mismatches: number[] = [];
      for (let code = 0; code < 0x10000; code++) {
        if (predicate(code) !== regex.test(String.fromCharCode(code)))
          mismatches.push(code);
      }
      expect(mismatches).toEqual([]);
    });
  }
});

describe("scanScript: whether the code reads the clock", () => {
  it.each([
    "new Date()",
    "new Date().getFullYear()",
    "new Date( /* now */ )",
    "new Date(\n  // now\n)",
    "const now = new Date;",
    "Date()",
    "new globalThis.Date()",
    "Date.now()",
    "const clock = Date.now;",
    "Temporal.Now.plainDateISO()",
    "const year = (at: Date = new Date()): number => at.getFullYear();",
    "html`&copy; ${new Date().getFullYear()}`",
    // A `/` after a value divides, whatever closes the value.
    "const x = a! / 2; const y = new Date().getFullYear(); // z",
    "i++ / 2; const y = new Date(); a / b",
    "i-- / 2; const y = new Date(); a / b",
    "post.default / 2; const y = new Date(); a / b",
    "prixé / 2 + new Date().getFullYear() + 4 / 2",
    "`${価格 / 2} ${new Date().getFullYear()} ${4 / 2}`",
    "const half = of / 2, now = new Date(), b = 4 / 2;",
    "this.#in / 2 + Date.now() / 2",
    "rules.if(a) / 2 + Date.now() / 2",
    "this.#for(a) / 2 + Date.now() / 2",
    // A regular expression ends at its line, closed or not.
    "const x = {} + /a\nconst y = new Date();\nconst z = a / b;",
    "const x = /[/\r\nconst y = new Date();",
    "const x = /a\\\nconst y = new Date();\nconst z = a / b;",
  ])("%s does", (code) => {
    expect(scanScript(code).readsClock).toBe(true);
  });

  it.each([
    "new Date(0)",
    "new Date(`2026-12-24`)",
    'new Date("2026-12-24")',
    "new Date(post.date)",
    "Date.parse(post.date)",
    "Date.UTC(2026, 0)",
    "post.date instanceof Date",
    "const at = (when: Date) => when.getFullYear();",
    'Temporal.PlainDate.from("2026-12-24")',
    "calendar.Now",
    "getDate()",
    "// new Date()",
    "/* Date.now() */",
    '"new Date() and Date.now()"',
    "'Temporal.Now'",
    "`<code>new Date()</code>`",
    "/Date.now()/",
    "ok && !/Date.now()/.test(code)",
    "ok\n!/Date.now()/.test(code)",
    "for (const c of /Date.now()/.source) use(c);",
    "for (const [c] of /Date.now()/[Symbol.matchAll](code)) use(c);",
    "if (a) /Date.now()/.test(code)",
    "if (a) b(); else /Date.now()/.test(code)",
    "a !== /Date.now()/",
    "a!=/Date.now()/",
    "a + /Date.now()/.source",
    "++/Date.now()/.lastIndex",
    "/[/]Date.now()/",
  ])("%s does not", (code) => {
    expect(scanScript(code).readsClock).toBe(false);
  });
});
