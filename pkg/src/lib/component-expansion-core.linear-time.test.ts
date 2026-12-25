/**
 * Tests for the portable expansion loop (prompt 157).
 *
 * `expandComponents` is `recursivelyTranspile`'s loop with its host-bound
 * calls turned into parameters so the same loop can render server and stream
 * script output at request time on hosts without `node:*`. The parity oracle
 * is `__fixtures__/component-expansion-core.golden.json`: the output of
 * `recursivelyTranspile` BEFORE the loop was extracted, recorded on the shared
 * fixtures in both identifier modes. Both entry points must reproduce it byte
 * for byte, so a regression inside the loop fails here even though the build
 * wrapper now runs that same loop. Regenerate the golden only from a build
 * known to be correct, never from the code under test.
 *
 * The request-time cases pin the parameters a manifest-backed host plugs in.
 * Injecting attr-bound props after scoping is byte-identical to injecting
 * them before it, except where scoping would have rewritten the injected
 * value: id references (`href="#x"`, `for`, `form`, `aria-*`, ...). Those are
 * restored per target attribute by `rewriteIdRefs` through `scopedIdNames`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./config.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./config.ts")>();
  return {
    ...original,
    BascikConfig: {
      ...original.BascikConfig,
      minify: { ...original.BascikConfig.minify, identifiers: true },
      // Own copy: the real config is frozen, and the expansionLimits tests
      // set a limit for one test.
      components: { ...original.BascikConfig.components },
      scoping: {
        scriptBlocks: true,
        inheritAttributes: true,
        attributes: { class: true, id: true, name: true },
        preserve: ["code"],
        deduplicateCss: true,
      },
    },
    shouldLog: vi.fn(() => true),
  };
});

import {
  expandComponents,
  stripSourceFileComments,
} from "./component-expansion-core.ts";
import {
  EXPANSION_WORK_TIMEOUT_MS,
  LINEAR_WORK_PER_CHARACTER,
  expansionWork,
} from "./expansion-work.test-helper.ts";
import type { ComponentList } from "./types.ts";
import {
  sourceFileEndPrefix,
  sourceFileStartPrefix,
} from "./source-file-markers.ts";
import {
  LINEAR_TIME_TIMEOUT_MS,
  expectLinearTime,
} from "./linear-time.test-helper.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("stripSourceFileComments", () => {
  it(
    "runs in linear time on many unclosed markers",
    () => {
      // Request-time expansion runs it on server-script output, which can
      // carry visitor text. `/<!--bascik-source-file:[\s\S]*?-->/g` rescanned
      // to the end from every opener: 40k openers took 4 s (CodeQL
      // js/polynomial-redos).
      for (const opener of [
        sourceFileStartPrefix(),
        sourceFileEndPrefix(),
        // Printed marker-shaped text, which the strip never removes.
        "<!--bascik-source-file:",
      ]) {
        const html = (count: number) => `<p>a</p>${opener.repeat(count)}`;
        expect(stripSourceFileComments(html(40_000))).toBe(html(40_000));
        expectLinearTime(html, 40_000, stripSourceFileComments, {
          label: opener,
        });
      }
    },
    LINEAR_TIME_TIMEOUT_MS,
  );
});

describe("expandComponents on failing instances", () => {
  it(
    "strips each failed usage where it was found, reading each part of the page a bounded number of times",
    async () => {
      // A host whose onError returns (the build logs) strips the usage and
      // goes on, splicing the mask like an empty template (R2-07).
      const list: ComponentList = {
        "x-fail": { fileName: "x-fail.html", fileContent: "<p>never</p>" },
      };
      const usages = 200;
      const page = (size: number) => {
        const filler = "<p>text <!-- note --> more</p>".repeat(
          Math.max(1, Math.ceil(size / usages / 30)),
        );
        return `${filler}<x-fail>a</x-fail>`.repeat(usages);
      };
      const expand = (html: string) =>
        expandComponents(html, list, {
          scope: () => {
            throw new Error("scoping failed");
          },
          mintId: (name, ordinal) => `${name}-${ordinal}`,
          injectAttrProps: "before-scope",
          numberSourceUrls: false,
          inheritAttributes: true,
          instanceState: { ordinalMap: new Map(), issuedIds: new Set() },
          limits: { maxSubstitutions: 1e9, maxOutputBytes: 1e9 },
          onError: () => {},
          warn: () => {},
        }).transpiledHtmlBody;
      expect(expand(page(1))).not.toContain("x-fail");
      const html = page(400_000);
      const { read } = await expansionWork(() => expand(html));
      // Each splice copies the page, so only what is read is linear.
      expect(read / html.length).toBeLessThan(LINEAR_WORK_PER_CHARACTER);
    },
    EXPANSION_WORK_TIMEOUT_MS,
  );
});
