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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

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

import { BascikConfig } from "./config.ts";
import {
  expandComponents,
  stripSourceFileComments,
  type ExpandOptions,
} from "./component-expansion-core.ts";
import {
  BUILD_EXPANSION_LIMITS,
  recursivelyTranspile,
} from "./component-expansion.ts";
import { removeHtmlRanges, scanHtml, type HtmlRange } from "./html-scanner.ts";
import { deriveInstanceId } from "./names.ts";
import {
  sourceFileEnd,
  sourceFileOpenAt,
  sourceFileStart,
  sourceFileStartPrefix,
} from "./source-file-markers.ts";
import { PageProcessingError } from "./page-diagnostics.ts";
import { applyScopingResult } from "./scoping-instantiate.ts";
import * as scopingTemplate from "./scoping-template.ts";
import { clearScopingTemplates } from "./scoping-template.ts";
import type {
  BascikComponent,
  ComponentList,
  TranspileResult,
} from "./types.ts";
import {
  componentList,
  ID_REFS_PAGE,
  PAGE,
  PAGE_PATH,
  type Golden,
  type GoldenEntry,
} from "./__fixtures__/component-expansion-core.fixture.ts";

// These tests check output, not speed: each file does seconds of real
// compiling (generated inputs, every repository component, multi-MiB pages).
// Vitest's 5 s default is a wall-clock limit, so on a loaded machine (CI
// shards, a load average in the hundreds) it failed tests whose every
// assertion held. Speed is checked where it is measured, in the
// *.linear-time.test.ts files.
vi.setConfig({ testTimeout: 120_000 });

const golden = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "./__fixtures__/component-expansion-core.golden.json",
        import.meta.url,
      ),
    ),
    "utf8",
  ),
) as Golden;

const freshState = () => ({
  ordinalMap: new Map<string, number>(),
  issuedIds: new Set<string>(),
});

/** The options the build wrapper passes (component-expansion.ts). */
const buildOptions = (
  filePath: string | undefined,
  instanceState: ReturnType<typeof freshState>,
  overrides: Partial<ExpandOptions> = {},
): ExpandOptions => ({
  scope: (component, instanceId) =>
    scopingTemplate.scopeComponentInstance(component, instanceId),
  mintId: (componentName, ordinal) =>
    deriveInstanceId(
      filePath || "page",
      componentName,
      ordinal,
      instanceState.issuedIds,
    ),
  injectAttrProps: "before-scope",
  numberSourceUrls: true,
  inheritAttributes: Boolean(BascikConfig.scoping?.inheritAttributes),
  instanceState,
  limits: BUILD_EXPANSION_LIMITS,
  // The build wrapper logs and strips the failed tag, then keeps going, so the
  // loop must continue after `onError` returns; a host that wants to abort the
  // render throws from here instead.
  onError: () => {},
  flatten: (value) => {
    if (value.length > 0) Buffer.byteLength(value);
    return value;
  },
  ...overrides,
});

/** Everything downstream reads from `usedComponents`, in order. */
const instanceSummary = (result: TranspileResult) =>
  result.usedComponents.map((component: BascikComponent) => [
    component.name,
    component.cssFileContent,
    component.requiresPerInstanceCss,
    JSON.stringify(component.scopedIdNames),
  ]);

/** The golden is JSON, where `undefined` fields became `null`. */
const asGoldenEntry = (result: TranspileResult): GoldenEntry =>
  JSON.parse(
    JSON.stringify({
      html: result.transpiledHtmlBody,
      instances: instanceSummary(result),
    }),
  ) as GoldenEntry;

const viaWrapper = (
  html: string,
  list: ComponentList,
  filePath?: string,
  instanceState = freshState(),
) => {
  clearScopingTemplates();
  return recursivelyTranspile(html, list, [], filePath, instanceState);
};

const viaCore = (
  html: string,
  list: ComponentList,
  filePath?: string,
  instanceState = freshState(),
  overrides: Partial<ExpandOptions> = {},
) => {
  clearScopingTemplates();
  return expandComponents(
    html,
    list,
    buildOptions(filePath, instanceState, overrides),
    [],
    filePath,
  );
};

/**
 * The request-time rewrite of D3/D4: a fragment `href` and the bare-id
 * reference attributes map through the instance's scoped id names; every
 * other target is plain text even when its value equals an id.
 */
const BARE_ID_TARGET =
  /^(?:for|form|list|popovertarget|commandfor|aria-[\w-]+|itemref|headers)$/i;
const requestRewriteIdRefs = (
  target: string,
  value: string,
  scopedIdNames: Record<string, string>,
): string => {
  if (/^(?:xlink:)?href$/i.test(target)) {
    return value.startsWith("#") && scopedIdNames[value.slice(1)]
      ? `#${scopedIdNames[value.slice(1)]}`
      : value;
  }
  if (BARE_ID_TARGET.test(target)) {
    return value
      .split(/(\s+)/)
      .map((part) => scopedIdNames[part] ?? part)
      .join("");
  }
  return value;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([true, false])(
  "matches the pre-extraction golden (identifiers %s)",
  (identifiers) => {
    const expected = golden[`identifiers:${identifiers}`];

    beforeEach(() => {
      (BascikConfig.minify as { identifiers: boolean }).identifiers =
        identifiers;
      clearScopingTemplates();
    });

    it("the golden exercises what it claims to", () => {
      const html = expected.page.html;
      expect(expected.page.instances.map(([name]) => name)).toEqual([
        "outer-box",
        "mid-box",
        "inner-box",
        "outer-box",
        "mid-box",
        "inner-box",
        "mid-box",
        "inner-box",
        "inner-box",
        "v-card",
        "glow-card",
        "glow-card",
        "mid-box",
        "inner-box",
        "inner-box",
        "inner-box",
      ]);
      // Injected prop, forwarded prop (attr-bound onto the nested usage tag),
      // default and named slot content, the forwarded default slot.
      expect(html).toMatch(
        /<h2 class="[^"]*">T &amp; &lt;b&gt; &quot;q&quot;<\/h2>/,
      );
      expect(html).toContain("<em>T &amp; &lt;b&gt; &quot;q&quot;</em>");
      expect(html).toContain("<span>from outer</span>");
      expect(html).toMatch(/<article class="[^"]*">Hello <i>slot<\/i>/);
      expect(html).toContain("outer head");
      expect(html).toMatch(/<\/a>F<\/section>/);
      expect(html).toMatch(/<article class="[^"]*">second</);
      // Inherited attributes, entity-escaped bound attribute.
      expect(html).toMatch(
        /^<section class="[^"]* user" id="[^"]+" aria-label="L">/,
      );
      expect(html).toContain('class="cta" href="/x?a=1&amp;b=2"');
      // The fragment href was scoped with the id it points at.
      const scopedX = JSON.parse(expected.page.instances[9][3]!).x as string;
      expect(html).toContain(`href="#${scopedX}"`);
      expect(html).toContain(`<label for="${scopedX}">L</label>`);
      // Masking: comment, textarea, script text, JSON-LD and escaped text.
      expect(html).toContain("<!-- <outer-box> in a comment -->");
      expect(html).toContain("<textarea><outer-box></outer-box></textarea>");
      expect(html).toContain(`<script>var s = "<v-card/>";</script>`);
      expect(html).toContain(`{"t":"<mid-box>"}`);
      expect(html).toContain("<pre><code>&lt;outer-box&gt;</code></pre>");
      // Per-instance CSS, second-instance sourceURL numbering, unclosed usage.
      expect(expected.page.instances[10][2]).toBe(true);
      expect(html).toContain(
        "//# sourceURL=src/components/inner-box.html?instance=2",
      );
      expect(html).toMatch(/<article class="[^"]*">inner fallback/);
      // No source-file markers survive.
      expect(html).not.toContain("bascik-source-file");
    });

    it("recursivelyTranspile reproduces the golden", () => {
      expect(
        asGoldenEntry(viaWrapper(PAGE, componentList(), PAGE_PATH)),
      ).toEqual(expected.page);
      expect(asGoldenEntry(viaWrapper(PAGE, componentList()))).toEqual(
        expected.noPath,
      );
      expect(
        asGoldenEntry(viaWrapper(ID_REFS_PAGE, componentList(), PAGE_PATH)),
      ).toEqual(expected.idRefs);
    });

    it("expandComponents with the build options reproduces the golden", () => {
      expect(asGoldenEntry(viaCore(PAGE, componentList(), PAGE_PATH))).toEqual(
        expected.page,
      );
      expect(asGoldenEntry(viaCore(PAGE, componentList()))).toEqual(
        expected.noPath,
      );
      expect(
        asGoldenEntry(viaCore(ID_REFS_PAGE, componentList(), PAGE_PATH)),
      ).toEqual(expected.idRefs);
    });

    it("threads instanceState across passes exactly like the wrapper", () => {
      // page-transpile.ts runs the loop more than once per page with one shared
      // state, so ordinals and issued ids must continue, not restart.
      const first = `<inner-box>one</inner-box><glow-card></glow-card>`;
      const second = `<inner-box>two</inner-box><glow-card></glow-card>`;
      const wrapperState = freshState();
      const coreState = freshState();
      const expectedPasses = [
        viaWrapper(first, componentList(), PAGE_PATH, wrapperState),
        viaWrapper(second, componentList(), PAGE_PATH, wrapperState),
      ];
      const actual = [
        viaCore(first, componentList(), PAGE_PATH, coreState),
        viaCore(second, componentList(), PAGE_PATH, coreState),
      ];
      expect(actual.map((r) => r.transpiledHtmlBody)).toEqual(
        expectedPasses.map((r) => r.transpiledHtmlBody),
      );
      expect(actual.map(instanceSummary)).toEqual(
        expectedPasses.map(instanceSummary),
      );
      expect([...coreState.issuedIds]).toEqual([...wrapperState.issuedIds]);
      expect([...coreState.ordinalMap]).toEqual([...wrapperState.ordinalMap]);
      // The second pass really did continue the sequence.
      expect(actual[1].transpiledHtmlBody).toContain("?instance=2");
    });

    it("leaves an unknown tag alone and removes a component without content, like the wrapper", () => {
      const list: ComponentList = {
        ...componentList(),
        "empty-box": {
          fileName: "src/components/empty-box.html",
          fileContent: "",
        },
      };
      const html = `<unknown-tag>x</unknown-tag><empty-box>gone</empty-box><inner-box>kept</inner-box>`;
      const viaW = viaWrapper(html, list, PAGE_PATH);
      const viaC = viaCore(html, list, PAGE_PATH);
      expect(viaC.transpiledHtmlBody).toBe(viaW.transpiledHtmlBody);
      expect(instanceSummary(viaC)).toEqual(instanceSummary(viaW));
      // A component without content renders nothing, and the pass goes on
      // to expand what follows it (F026: it used to end the pass there,
      // leaving `<inner-box>kept</inner-box>` unexpanded).
      expect(viaW.transpiledHtmlBody).toMatch(
        /^<unknown-tag>x<\/unknown-tag><article class="[^"]+">kept<script>/,
      );
      expect(viaW.transpiledHtmlBody).not.toMatch(/empty-box|gone/);
      expect(instanceSummary(viaW).map(([name]) => name)).toEqual([
        "inner-box",
      ]);
    });

    it("reports a failed stage through onError, strips the tag and continues, like the wrapper logs and strips", () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const boom = new Error("scope exploded");
      vi.spyOn(scopingTemplate, "scopeComponentInstance").mockImplementation(
        (component, instanceId) => {
          if (component.name === "v-card") throw boom;
          return scopingTemplate.runScopingPipeline(component, instanceId);
        },
      );
      const html = `<inner-box>before</inner-box><v-card data-bascik-prop-t="T"></v-card><inner-box>after</inner-box>`;
      const viaW = viaWrapper(html, componentList(), PAGE_PATH);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][0]).toMatch(
        /Transpilation failed for component <v-card> during attribute scoping/,
      );
      expect(viaW.transpiledHtmlBody).not.toContain("v-card");
      errorSpy.mockClear();

      const onError = vi.fn();
      const actual = viaCore(html, componentList(), PAGE_PATH, freshState(), {
        onError,
      });
      expect(actual.transpiledHtmlBody).toBe(viaW.transpiledHtmlBody);
      expect(instanceSummary(actual)).toEqual(instanceSummary(viaW));
      expect(onError).toHaveBeenCalledTimes(1);
      const [component, stage, error] = onError.mock.calls[0];
      expect(component.name).toBe("v-card");
      expect(stage).toBe("attribute scoping");
      expect(error).toBe(boom);
      // The core never writes to the console: that is the host's decision.
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("wraps a page whose text holds a printed marker-shaped comment, so a diagnostic still names the page", () => {
      vi.spyOn(scopingTemplate, "scopeComponentInstance").mockImplementation(
        (component, instanceId) => {
          if (component.name === "v-card") throw new Error("scope exploded");
          return scopingTemplate.runScopingPipeline(component, instanceId);
        },
      );
      const onError = vi.fn();
      viaCore(
        `<!--bascik-source-file:printed.html--><v-card></v-card>`,
        componentList(),
        PAGE_PATH,
        freshState(),
        { onError },
      );
      expect(onError).toHaveBeenCalledTimes(1);
      const html: string = onError.mock.calls[0][3];
      expect(sourceFileOpenAt(html, html.indexOf("<v-card"), "none")).toBe(
        PAGE_PATH,
      );
    });

    it("throws from the loop when a host throws from onError", () => {
      vi.spyOn(scopingTemplate, "scopeComponentInstance").mockImplementation(
        () => {
          throw new Error("scope exploded");
        },
      );
      expect(() =>
        viaCore(
          `<inner-box>x</inner-box>`,
          componentList(),
          PAGE_PATH,
          freshState(),
          {
            onError: (component, stage, error) => {
              throw new Error(
                `${component.name}/${stage}: ${(error as Error).message}`,
              );
            },
          },
        ),
      ).toThrow("inner-box/attribute scoping: scope exploded");
    });
  },
);

describe("stripSourceFileComments", () => {
  it("removes start and end markers, leaving everything else", () => {
    expect(
      stripSourceFileComments(
        `${sourceFileStart("src/pages/a.html")}<p>a</p><!-- kept -->` +
          sourceFileEnd("src/pages/a.html"),
      ),
    ).toBe("<p>a</p><!-- kept -->");
  });

  it("leaves an unclosed marker as written", () => {
    expect(
      stripSourceFileComments(
        `<p>a</p>${sourceFileStart("x")}${sourceFileStartPrefix()}y`,
      ),
    ).toBe(`<p>a</p>${sourceFileStartPrefix()}y`);
  });

  it("keeps a marker-shaped comment it did not write, so printed text never closes up", () => {
    // A build script can print a marker without the process's nonce; removing
    // it would join `<scr` and `ipt` into a build script.
    const printed =
      "<scr<!--bascik-source-file:x-->ipt data-bascik-build>x()</script>" +
      "<!--bascik-source-file-end:x-->";
    expect(stripSourceFileComments(printed)).toBe(printed);
    expect(
      stripSourceFileComments(
        `${sourceFileStart("p.html")}${printed}${sourceFileEnd("p.html")}`,
      ),
    ).toBe(printed);
  });
});

describe("an expansion splice never closes printed text up into a tag", () => {
  const list: ComponentList = {
    "x-empty": { fileName: "src/components/x-empty.html", fileContent: "" },
    "x-styled": {
      fileName: "src/components/x-styled.html",
      fileContent: "",
      cssFileContent: ".a { color: teal; }",
    },
    "x-lt": { fileName: "src/components/x-lt.html", fileContent: "a <" },
    "x-ltscr": {
      fileName: "src/components/x-ltscr.html",
      fileContent: "b <scr",
    },
    "x-text": { fileName: "src/components/x-text.html", fileContent: "t" },
  };
  // A component with no file has no markers, so its rendered text is the
  // splice itself.
  const unnamed: ComponentList = { "x-lt": { fileContent: "a <" } };
  const SEAM = "<!---->";

  it.each([
    [
      "an empty template after a lone <",
      "<p>x</p><<x-empty></x-empty>script data-bascik-build>x()</script>",
      `<p>x</p><${SEAM}script data-bascik-build>x()</script>`,
    ],
    [
      "a styles-only template after a lone <",
      "<<x-styled></x-styled>script data-bascik-server>x</script>",
      `<${SEAM}script data-bascik-server>x</script>`,
    ],
    [
      "a template ending in <",
      "<x-lt></x-lt>script data-bascik-server>x</script>",
      `a <${SEAM}script data-bascik-server>x</script>`,
    ],
    [
      "a template ending in <scr",
      "<x-ltscr></x-ltscr>ipt data-bascik-build>x()</script>",
      `b <scr${SEAM}ipt data-bascik-build>x()</script>`,
    ],
  ])("separates %s from the text around it", (_case, html, expected) => {
    for (const result of [
      viaCore(html, list, PAGE_PATH),
      viaWrapper(html, list, PAGE_PATH),
    ])
      expect(result.transpiledHtmlBody).toBe(expected);
  });

  it("seams the rendered text of a component that has no file, so no markers", () => {
    expect(
      viaCore("<x-lt></x-lt>script data-bascik-server>x</script>", unnamed)
        .transpiledHtmlBody,
    ).toBe(`a <${SEAM}script data-bascik-server>x</script>`);
  });

  it("adds nothing where no tag could form", () => {
    const html = "<p>a <x-text></x-text> b</p><x-empty></x-empty><p>c</p>";
    expect(viaCore(html, list, PAGE_PATH).transpiledHtmlBody).toBe(
      "<p>a t b</p><p>c</p>",
    );
  });
});

describe("expandComponents limits", () => {
  beforeEach(() => {
    (BascikConfig.minify as { identifiers: boolean }).identifiers = false;
  });

  it("the build wrapper exports the limits it passes", () => {
    expect(BUILD_EXPANSION_LIMITS).toEqual({
      maxSubstitutions: 10_000,
      maxOutputBytes: 50 * 1024 * 1024,
    });
  });

  it("stops at limits.maxSubstitutions with the wrapper's message, naming the next tag", () => {
    const html = Array.from(
      { length: 4 },
      () => `<inner-box></inner-box>`,
    ).join("");
    expect(() =>
      viaCore(html, componentList(), PAGE_PATH, freshState(), {
        limits: {
          maxSubstitutions: 3,
          maxOutputBytes: BUILD_EXPANSION_LIMITS.maxOutputBytes,
        },
      }),
    ).toThrow(
      /component expansion exceeded safety limits \(3 substitutions\)\. This usually means a component recursively includes itself \(e\.g\. <inner-box> contains its own tag/,
    );
  });

  it("stops at limits.maxOutputBytes", () => {
    // The limit is checked before each substitution against the whole page,
    // source-file markers included: with a page path the 46-byte input is
    // already 148 bytes, so 200 lets the first instance in (one `<article>`
    // template is well over 200 bytes more) and trips before the second.
    expect(() =>
      viaCore(
        `<inner-box></inner-box><inner-box></inner-box>`,
        componentList(),
        PAGE_PATH,
        freshState(),
        {
          limits: {
            maxSubstitutions: BUILD_EXPANSION_LIMITS.maxSubstitutions,
            maxOutputBytes: 200,
          },
        },
      ),
    ).toThrow(/exceeded safety limits \(1 substitutions\)/);
  });

  it("the wrapper reads components.expansionLimits and the error names the setting", () => {
    const components = BascikConfig.components as unknown as Record<
      string,
      unknown
    >;
    const previous = components.expansionLimits;
    components.expansionLimits = {
      maxInstances: 3,
      maxPageLength: BUILD_EXPANSION_LIMITS.maxOutputBytes,
    };
    try {
      let caught: unknown;
      try {
        viaWrapper(
          `<inner-box></inner-box>`.repeat(4),
          componentList(),
          PAGE_PATH,
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(PageProcessingError);
      expect((caught as Error).message).toMatch(/\(3 substitutions\)/);
      expect((caught as Error).message).toContain("components.expansionLimits");
    } finally {
      components.expansionLimits = previous;
    }
  });

  it("the wrapper reads components.expansionLimits.maxPageLength", () => {
    const components = BascikConfig.components as unknown as Record<
      string,
      unknown
    >;
    const previous = components.expansionLimits;
    components.expansionLimits = {
      maxInstances: BUILD_EXPANSION_LIMITS.maxSubstitutions,
      maxPageLength: 200,
    };
    try {
      expect(() =>
        viaWrapper(
          `<inner-box></inner-box><inner-box></inner-box>`,
          componentList(),
          PAGE_PATH,
        ),
      ).toThrow(PageProcessingError);
    } finally {
      components.expansionLimits = previous;
    }
  });

  it("the wrapper still raises a PageProcessingError for the page at the build limits", () => {
    const list: ComponentList = {
      "recursive-card": {
        fileName: "src/components/recursive-card.html",
        fileContent: `${"x".repeat(BUILD_EXPANSION_LIMITS.maxOutputBytes + 1)}<recursive-card></recursive-card>`,
      },
    };
    let caught: unknown;
    try {
      viaWrapper(`<recursive-card></recursive-card>`, list, PAGE_PATH);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PageProcessingError);
    expect((caught as PageProcessingError).stage).toBe("component expansion");
    expect((caught as PageProcessingError).pagePath).toBe(PAGE_PATH);
    expect((caught as Error).message).toMatch(
      /safety limits \(1 substitutions\).*<recursive-card>/,
    );
  });
});

describe.each([true, false])(
  "request-time parameters (identifiers %s)",
  (identifiers) => {
    const expected = golden[`identifiers:${identifiers}`];

    beforeEach(() => {
      (BascikConfig.minify as { identifiers: boolean }).identifiers =
        identifiers;
      clearScopingTemplates();
    });

    // Scoping rewrites attribute values only where they reference an id, so
    // for title, src, alt, data-* and a non-fragment href the injection order
    // cannot change a byte.
    it('injectAttrProps "after-scope" is byte-identical for non-fragment attr bindings', () => {
      const html =
        `<v-card data-bascik-prop-link="/pricing" data-bascik-prop-t="T" data-bascik-prop-dx="1" data-bascik-prop-img="/a.png" data-bascik-prop-alt="pic"></v-card>` +
        `<outer-box data-bascik-prop-title="fwd" data-bascik-prop-link="/x">s</outer-box>`;
      const viaW = viaWrapper(html, componentList(), PAGE_PATH);
      const actual = viaCore(html, componentList(), PAGE_PATH, freshState(), {
        injectAttrProps: "after-scope",
      });
      expect(viaW.transpiledHtmlBody).toContain('href="/pricing"');
      expect(actual.transpiledHtmlBody).toBe(viaW.transpiledHtmlBody);
      expect(instanceSummary(actual)).toEqual(instanceSummary(viaW));
    });

    // The page's `--paint` and the component's are two properties. Scoping
    // renames the component's, so a bound reference must keep the page's.
    it("a var() bound to a presentation attribute names the page's property, before and after scoping", () => {
      const list: ComponentList = {
        "v-dot": {
          fileName: "src/components/v-dot/v-dot.html",
          fileContent: `<svg><circle fill="var(--paint)" data-bascik-attr-stop-color="tint" data-bascik-attr-r="size" /></svg>`,
          cssFileContent: ".dot { --paint: red }",
        },
      };
      const html = `<v-dot data-bascik-prop-tint="var(--paint)" data-bascik-prop-size="calc(2 * var( --paint))"></v-dot>`;
      const viaW = viaWrapper(html, list, PAGE_PATH);
      const after = viaCore(html, list, PAGE_PATH, freshState(), {
        injectAttrProps: "after-scope",
      });
      expect(viaW.transpiledHtmlBody).toContain(
        'stop-color="var(--paint)" r="calc(2 * var( --paint))"',
      );
      expect(viaW.transpiledHtmlBody).toMatch(/ fill="var\(--b[^)]+\)"/);
      expect(after.transpiledHtmlBody).toBe(viaW.transpiledHtmlBody);
    });

    it("a fragment href diverges after scoping and rewriteIdRefs restores it through scopedIdNames", () => {
      const html = `<v-card data-bascik-prop-link="#x" data-bascik-prop-t="T"></v-card>`;
      const viaW = viaWrapper(html, componentList(), PAGE_PATH);
      const scopedId = viaW.usedComponents[0].scopedIdNames?.x;
      expect(scopedId).toBeTruthy();
      expect(viaW.transpiledHtmlBody).toContain(`href="#${scopedId}"`);

      const divergent = viaCore(
        html,
        componentList(),
        PAGE_PATH,
        freshState(),
        {
          injectAttrProps: "after-scope",
        },
      );
      expect(divergent.transpiledHtmlBody).toContain('href="#x"');

      const rewriteIdRefs = vi.fn(requestRewriteIdRefs);
      const restored = viaCore(html, componentList(), PAGE_PATH, freshState(), {
        injectAttrProps: "after-scope",
        rewriteIdRefs,
      });
      expect(restored.transpiledHtmlBody).toBe(viaW.transpiledHtmlBody);
      expect(rewriteIdRefs).toHaveBeenCalledWith("href", "#x", { x: scopedId });
    });

    it("rewriteIdRefs sees the target attribute: one prop bound to `for` and `title` is rewritten for `for` only", () => {
      // The golden shows the build scoping `for`, `form`, `aria-describedby`
      // and the fragment `href`, and leaving `title="p"` and `/docs#hint`
      // alone. A rewriter keyed on the value alone could not tell `for="p"`
      // from `title="p"`, so the target name is part of the call.
      const rewriteIdRefs = vi.fn(requestRewriteIdRefs);
      const actual = viaCore(
        ID_REFS_PAGE,
        componentList(),
        PAGE_PATH,
        freshState(),
        { injectAttrProps: "after-scope", rewriteIdRefs },
      );
      expect(asGoldenEntry(actual)).toEqual(expected.idRefs);
      const scoped = JSON.parse(expected.idRefs.instances[0][3]!) as Record<
        string,
        string
      >;
      const firstInstanceCalls = rewriteIdRefs.mock.calls.slice(0, 5);
      expect(firstInstanceCalls).toEqual([
        ["for", "p", scoped],
        ["title", "p", scoped],
        ["form", "f", scoped],
        ["aria-describedby", "hint", scoped],
        ["href", "#hint", scoped],
      ]);
      expect(rewriteIdRefs).toHaveBeenCalledTimes(10);
    });

    it("numberSourceUrls false leaves every instance's sourceURL unnumbered", () => {
      // Request-time instances are not numbered (design D4): the manifest's
      // first-instance script hashes assume identical script text per instance.
      const html = `<inner-box>a</inner-box><inner-box>b</inner-box>`;
      const numbered = viaCore(html, componentList(), PAGE_PATH);
      expect(numbered.transpiledHtmlBody).toContain(
        "//# sourceURL=src/components/inner-box.html?instance=2",
      );
      const plain = viaCore(html, componentList(), PAGE_PATH, freshState(), {
        numberSourceUrls: false,
      });
      expect(plain.transpiledHtmlBody).not.toContain("?instance=");
      expect(
        plain.transpiledHtmlBody.match(
          /\/\/# sourceURL=src\/components\/inner-box\.html<\/script>/g,
        ),
      ).toHaveLength(2);
      // The only difference is the suffix.
      expect(numbered.transpiledHtmlBody.replace("?instance=2", "")).toBe(
        plain.transpiledHtmlBody,
      );
    });

    it("applies finalizeInstance to each filled instance (after inheritance) and never to author text", () => {
      const finalizeInstance = vi.fn(
        (html: string) => `<!--fi-->${html}<!--/fi-->`,
      );
      const html = `<p>author</p><outer-box class="user">s</outer-box><!-- <mid-box> --><inner-box>x</inner-box>`;
      const result = viaCore(html, componentList(), PAGE_PATH, freshState(), {
        finalizeInstance,
      });
      // outer-box, its nested mid-box and inner-box, plus the top-level inner-box.
      expect(result.usedComponents.map((c) => c.name)).toEqual([
        "outer-box",
        "mid-box",
        "inner-box",
        "inner-box",
      ]);
      expect(finalizeInstance).toHaveBeenCalledTimes(4);
      expect(result.transpiledHtmlBody.match(/<!--fi-->/g)).toHaveLength(4);
      expect(
        result.transpiledHtmlBody.startsWith("<p>author</p><!--fi--><section "),
      ).toBe(true);
      expect(result.transpiledHtmlBody).toContain("<!-- <mid-box> -->");
      // The instance handed to finalizeInstance already carries inherited attributes.
      expect(finalizeInstance.mock.calls[0][0]).toMatch(
        /^<section class="[^"]* user" id="[^"]+">/,
      );
    });

    it("mints ids through mintId with the page ordinal of each component", () => {
      const mintId = vi.fn(
        (name: string, ordinal: number) =>
          `r${ordinal}${name.length.toString(16).padStart(6, "0")}`,
      );
      const result = viaCore(
        `<inner-box>a</inner-box><inner-box>b</inner-box><glow-card></glow-card>`,
        componentList(),
        PAGE_PATH,
        freshState(),
        { mintId },
      );
      expect(mintId.mock.calls).toEqual([
        ["inner-box", 1],
        ["inner-box", 2],
        ["glow-card", 1],
      ]);
      // The minted id is what scoping saw.
      expect(result.usedComponents[2].scopedIdNames).toEqual(
        identifiers
          ? { glow: expect.stringMatching(/^b[0-9a-zA-Z]{11}$/) }
          : { glow: "bascik__glow-card__r1000009__glow" },
      );
    });

    it("returns the flattened body when a flattener is given and the plain body otherwise", () => {
      const flatten = vi.fn((value: string) => value);
      const html = `<inner-box>x</inner-box>`;
      const withFlatten = viaCore(
        html,
        componentList(),
        PAGE_PATH,
        freshState(),
        { flatten },
      );
      expect(flatten).toHaveBeenCalled();
      expect(flatten.mock.lastCall?.[0]).toBe(withFlatten.transpiledHtmlBody);
      const withoutFlatten = viaCore(
        html,
        componentList(),
        PAGE_PATH,
        freshState(),
        {
          flatten: undefined,
        },
      );
      expect(withoutFlatten.transpiledHtmlBody).toBe(
        withFlatten.transpiledHtmlBody,
      );
    });

    it("skips attribute inheritance when inheritAttributes is false", () => {
      const html = `<inner-box class="user" aria-label="L">x</inner-box>`;
      const inherited = viaCore(html, componentList(), PAGE_PATH);
      const plain = viaCore(html, componentList(), PAGE_PATH, freshState(), {
        inheritAttributes: false,
      });
      expect(inherited.transpiledHtmlBody).toMatch(
        /^<article class="[^"]* user" aria-label="L">/,
      );
      expect(plain.transpiledHtmlBody).toMatch(/^<article class="[^"]*">/);
      expect(plain.transpiledHtmlBody).not.toContain("aria-label");
    });

    it("records on the root where the instance was written, with or without inheritance", () => {
      const html = `<inner-box data-bascik-at="src/pages/a.html:3:5" class="user">x</inner-box><inner-box>y</inner-box>`;
      for (const inheritAttributes of [true, false]) {
        const result = viaCore(html, componentList(), PAGE_PATH, freshState(), {
          inheritAttributes,
        }).transpiledHtmlBody;
        // Once: the usage without a position gets none.
        expect(result.split("data-bascik-used-at").length).toBe(2);
        expect(result).toMatch(
          /^<article [^>]*data-bascik-used-at="src\/pages\/a\.html:3:5"/,
        );
        // The usage tag's own position is not carried over as the root's.
        expect(result).not.toContain('data-bascik-at="src/pages/a.html:3:5"');
      }
    });

    it("marks slot content with the innermost slot it fills, only with originMarkers", () => {
      const list: ComponentList = {
        "outer-x": {
          fileName: "src/components/outer-x.html",
          fileContent:
            '<section data-bascik-origin="component src/components/outer-x.html:1"><div data-bascik-slot></div></section>',
        },
        "inner-y": {
          fileName: "src/components/inner-y.html",
          fileContent:
            '<article data-bascik-origin="component src/components/inner-y.html:1"><div data-bascik-slot></div><footer data-bascik-slot="foot"></footer></article>',
        },
      } as unknown as ComponentList;
      // A build script's output in the slot keeps its own origin; an
      // author's attribute after the tag name is shadowed by the marker.
      const html =
        '<outer-x><inner-y><p>hi</p><span data-bascik-slot="foot"><i>f</i></span></inner-y>' +
        '<em class="x" data-bascik-origin="mine">outer</em>' +
        '<ul data-bascik-origin="build src/pages/a.html:4"><li data-bascik-origin="build src/pages/a.html:4">b</li></ul>text</outer-x>';
      const on = viaCore(html, list, PAGE_PATH, freshState(), {
        originMarkers: true,
      }).transpiledHtmlBody;
      const origin = (tag: string) =>
        new RegExp(`<${tag} data-bascik-origin="([^"]*)"`).exec(on)?.[1];
      expect(origin("section")).toBe("component src/components/outer-x.html:1");
      expect(origin("article")).toBe("component src/components/inner-y.html:1");
      expect(origin("p")).toBe("slot inner-y");
      expect(origin("i")).toBe("slot inner-y foot");
      expect(origin("em")).toBe("slot outer-x");
      expect(origin("ul")).toBe("build src/pages/a.html:4");
      expect(origin("li")).toBe("build src/pages/a.html:4");
      // One marker per element: the slot further out was replaced.
      expect(
        on.match(/<p [^>]*/)?.[0].split("data-bascik-origin"),
      ).toHaveLength(2);
      const off = viaCore(html, list, PAGE_PATH).transpiledHtmlBody;
      expect(off).not.toContain('"slot ');
      expect(on.replace(/ data-bascik-origin="slot [^"]*"/g, "")).toBe(off);
    });

    it("names forwarded slot content after the usage the page wrote", () => {
      const list: ComponentList = {
        "outer-x": {
          fileName: "src/components/outer-x.html",
          fileContent:
            '<section data-bascik-origin="component src/components/outer-x.html:1"><inner-y data-bascik-origin="component src/components/outer-x.html:1"><b data-bascik-origin="component src/components/outer-x.html:1">own</b><div data-bascik-slot></div></inner-y></section>',
        },
        "inner-y": {
          fileName: "src/components/inner-y.html",
          fileContent:
            '<article data-bascik-origin="component src/components/inner-y.html:1"><div data-bascik-slot></div></article>',
        },
      } as unknown as ComponentList;
      const on = viaCore(
        "<outer-x><p>page text</p></outer-x>",
        list,
        PAGE_PATH,
        freshState(),
        { originMarkers: true },
      ).transpiledHtmlBody;
      const origin = (tag: string) =>
        new RegExp(`<${tag} data-bascik-origin="([^"]*)"`).exec(on)?.[1];
      expect(origin("p")).toBe("slot outer-x");
      expect(origin("b")).toBe("component src/components/outer-x.html:1");
      expect(origin("article")).toBe("component src/components/inner-y.html:1");
    });

    it("leaves the tag unexpanded when scope returns null", () => {
      const html = `<inner-box>kept</inner-box><glow-card></glow-card>`;
      const result = viaCore(html, componentList(), PAGE_PATH, freshState(), {
        scope: (component, instanceId) =>
          component.name === "glow-card"
            ? null
            : scopingTemplate.scopeComponentInstance(component, instanceId),
      });
      expect(result.transpiledHtmlBody).toContain("<glow-card></glow-card>");
      // The inner-box template's own script logs the literal "<inner-box>",
      // so only the usage tag must be gone.
      expect(result.transpiledHtmlBody).not.toContain(
        "<inner-box>kept</inner-box>",
      );
      expect(result.transpiledHtmlBody).toMatch(/^<article class="[^"]*">kept/);
      expect(result.usedComponents.map((c) => c.name)).toEqual(["inner-box"]);
    });

    it("reads the usage fields from the object scope returns, so a fresh copy built from a ScopingResult works", () => {
      // A manifest-backed scope has only a ScopingResult (the template's
      // output), not the build's mutate-and-return object. Applying it onto a
      // spread copy of the usage keeps content, inner content and the splice
      // offsets, and the page comes out exactly as the build's.
      const inputs: BascikComponent[] = [];
      const returned: BascikComponent[] = [];
      const scope = (component: BascikComponent, instanceId: string) => {
        inputs.push(component);
        const real = scopingTemplate.runScopingPipeline(
          { ...component },
          instanceId,
        );
        const copy = applyScopingResult(
          { ...component },
          {
            fileContent: real.fileContent,
            cssFileContent: real.cssFileContent,
            scopedIdNames:
              real.scopedIdNames === undefined
                ? undefined
                : JSON.stringify(real.scopedIdNames),
            requiresPerInstanceCss: real.requiresPerInstanceCss,
          },
        );
        returned.push(copy);
        return copy;
      };
      const result = viaCore(PAGE, componentList(), PAGE_PATH, freshState(), {
        scope,
      });
      expect(asGoldenEntry(result)).toEqual(expected.page);
      expect(returned.length).toBe(expected.page.instances.length);
      for (let index = 0; index < returned.length; index++) {
        expect(returned[index]).not.toBe(inputs[index]);
      }
      expect(result.usedComponents).toEqual(returned);
    });

    it("routes per-instance warnings through `warn` and defaults to console.warn", () => {
      const list: ComponentList = {
        "noisy-card": {
          fileName: "src/components/noisy-card.html",
          fileContent: `<div data-bascik-preserve="bogus" title="old" data-bascik-attr-title="u" data-bascik-attr-id><span data-bascik-prop-t>fallback</span></div>`,
        },
      };
      // A prop value with an unescaped delimiting quote, a conflicting
      // binding, a directive without a target and an unknown preserve token.
      const html = `<noisy-card data-bascik-prop-t="say "hello"" data-bascik-prop-u="new"></noisy-card>`;
      // Scoping would strip the preserve directive itself (and warn from the
      // scoping run); an identity scope leaves it to the loop.
      const identityScope = (component: BascikComponent) => component;
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const warn = vi.fn();
      const hooked = viaCore(html, list, PAGE_PATH, freshState(), {
        scope: identityScope,
        warn,
      });
      expect(warnSpy).not.toHaveBeenCalled();
      const messages = warn.mock.calls.map(([message]) => message as string);
      expect(messages).toEqual([
        expect.stringMatching(/Ignoring malformed data-bascik-prop-t/),
        expect.stringMatching(/Attribute binding conflict: attribute "title"/),
        expect.stringMatching(/Ignoring malformed data-bascik-attr-id/),
        expect.stringMatching(
          /data-bascik-preserve ignores unknown token "bogus"/,
        ),
      ]);
      expect(hooked.transpiledHtmlBody).toBe(
        `<div title="new"><span>fallback</span></div>`,
      );

      const defaulted = viaCore(html, list, PAGE_PATH, freshState(), {
        scope: identityScope,
      });
      expect(defaulted.transpiledHtmlBody).toBe(hooked.transpiledHtmlBody);
      expect(warnSpy.mock.calls.map(([message]) => message)).toEqual(messages);
    });
  },
);

// `security.blockScriptUrls` / `security.blockCodeBindings` at build time
// (Collin 2026-10-29): recursivelyTranspile reads them from the config and
// passes them to the loop as `bindings`; the loop takes the same option.
describe("a component cycle fails on the first repeat (finding 44)", () => {
  // Two components that include each other took ~22 s to reach the
  // 10000-substitution limit, while --check named the cycle instantly.
  const cycleList = (): ComponentList => ({
    "feature-card": {
      fileName: "src/components/feature-card/feature-card.html",
      fileContent:
        '<article class="card"><my-counter></my-counter><div data-bascik-slot></div></article>',
    },
    "my-counter": {
      fileName: "src/components/my-counter/my-counter.html",
      fileContent: "<div><feature-card>x</feature-card></div>",
    },
  });

  it("names the cycle and the component file, within the first repeat", () => {
    const used: BascikComponent[] = [];
    let caught: unknown;
    try {
      clearScopingTemplates();
      expandComponents(
        "<feature-card></feature-card>",
        cycleList(),
        buildOptions(PAGE_PATH, freshState()),
        used,
        PAGE_PATH,
      );
    } catch (error) {
      caught = error;
    }
    expect((caught as Error)?.message).toContain(
      "component cycle detected: <feature-card> -> <my-counter> -> <feature-card>",
    );
    expect((caught as Error).message).toContain(
      "src/components/feature-card/feature-card.html",
    );
    // The bound: the two templates of the cycle, not thousands of copies.
    expect(used.length).toBeLessThanOrEqual(2);
  });

  it("the build wrapper raises it as a page error for the page", () => {
    let caught: unknown;
    try {
      viaWrapper("<my-counter></my-counter>", cycleList(), PAGE_PATH);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PageProcessingError);
    expect((caught as Error).message).toContain(
      "component cycle detected: <my-counter> -> <feature-card> -> <my-counter>",
    );
  });

  it("a self-including component is a cycle of one", () => {
    const list: ComponentList = {
      "my-card": {
        fileName: "src/components/my-card.html",
        fileContent: "<div><h2>Card</h2><my-card></my-card></div>",
      },
    };
    expect(() =>
      viaCore("<my-card></my-card>", list, PAGE_PATH, freshState()),
    ).toThrow(/component cycle detected: <my-card> -> <my-card>/);
  });

  // Misuse lens: the same tag nested through a page's own markup is not a cycle.
  it("allows a component nested in its own slot by the page", () => {
    const list: ComponentList = {
      "my-box": {
        fileName: "src/components/my-box.html",
        fileContent:
          '<section class="box"><div data-bascik-slot></div></section>',
      },
    };
    const result = viaCore(
      "<my-box><my-box><my-box>deep</my-box></my-box></my-box>",
      list,
      PAGE_PATH,
    );
    expect(result.usedComponents).toHaveLength(3);
    expect(result.transpiledHtmlBody).toContain("deep");
  });

  it("allows a self-reference in slot fallback content the usage replaces", () => {
    const list: ComponentList = {
      "tree-node": {
        fileName: "src/components/tree-node.html",
        fileContent:
          "<li><div data-bascik-slot><tree-node>leaf</tree-node></div></li>",
      },
    };
    const result = viaCore(
      "<ul><tree-node><b>given</b></tree-node></ul>",
      list,
      PAGE_PATH,
    );
    expect(result.usedComponents).toHaveLength(1);
    expect(result.transpiledHtmlBody).toContain("<b>given</b>");
  });

  it("allows a tree nested through the page when the template self-reference is fallback", () => {
    const list: ComponentList = {
      "tree-node": {
        fileName: "src/components/tree-node.html",
        fileContent:
          "<li><ul data-bascik-slot><tree-node></tree-node></ul></li>",
      },
    };
    const result = viaCore(
      "<tree-node><tree-node><tree-node>leaf</tree-node></tree-node></tree-node>",
      list,
      PAGE_PATH,
    );
    expect(result.usedComponents).toHaveLength(3);
    expect(result.transpiledHtmlBody).toContain("leaf");
  });

  it("does not count a tag named in a template's comment or script", () => {
    const list: ComponentList = {
      "doc-card": {
        fileName: "src/components/doc-card.html",
        fileContent:
          '<div><!-- use <doc-card> --><div data-bascik-slot></div><script>console.log("<doc-card>")</script></div>',
      },
    };
    const result = viaCore(
      "<doc-card><doc-card>x</doc-card></doc-card>",
      list,
      PAGE_PATH,
    );
    expect(result.usedComponents).toHaveLength(2);
  });

  it("allows A inside B by slot when only B's template includes A", () => {
    const list: ComponentList = {
      "a-wrap": {
        fileName: "src/components/a-wrap.html",
        fileContent: "<div><div data-bascik-slot></div></div>",
      },
      "b-card": {
        fileName: "src/components/b-card.html",
        fileContent: "<p><a-wrap>inner</a-wrap></p>",
      },
    };
    const result = viaCore(
      "<a-wrap><b-card></b-card></a-wrap>",
      list,
      PAGE_PATH,
    );
    expect(result.usedComponents.map((c) => c.name)).toEqual([
      "a-wrap",
      "b-card",
      "a-wrap",
    ]);
  });
});

describe("binding toggles at build time", () => {
  const list = (): ComponentList => ({
    "link-box": {
      fileName: "src/components/link-box.html",
      fileContent: `<a class="l" data-bascik-attr-href="u" data-bascik-attr-onclick="c">go</a>`,
    },
  });
  const USAGE = `<link-box data-bascik-prop-u="javascript:x" data-bascik-prop-c="go()"></link-box>`;
  const security = () => BascikConfig as unknown as { security?: unknown };

  beforeEach(() => {
    (BascikConfig.minify as { identifiers: boolean }).identifiers = false;
  });
  afterEach(() => {
    delete security().security;
  });

  it("default: the href is blocked and onclick is not bound", () => {
    const html = viaWrapper(USAGE, list(), PAGE_PATH).transpiledHtmlBody;
    expect(html).toContain(`href="about:invalid"`);
    expect(html).not.toContain("onclick");
  });

  it("security.blockScriptUrls: false in the config binds the href as written", () => {
    security().security = { blockScriptUrls: false, blockCodeBindings: true };
    const html = viaWrapper(USAGE, list(), PAGE_PATH).transpiledHtmlBody;
    expect(html).toContain(`href="javascript:x"`);
    expect(html).not.toContain("onclick");
  });

  it("security.blockCodeBindings: false in the config binds onclick", () => {
    security().security = { blockScriptUrls: true, blockCodeBindings: false };
    const html = viaWrapper(USAGE, list(), PAGE_PATH).transpiledHtmlBody;
    expect(html).toContain(`onclick="go()"`);
    expect(html).toContain(`href="about:invalid"`);
  });

  it("expandComponents takes a bindings option", () => {
    clearScopingTemplates();
    const html = viaCore(USAGE, list(), PAGE_PATH, freshState(), {
      bindings: { blockScriptUrls: false, blockCodeBindings: false },
    } as Partial<ExpandOptions>).transpiledHtmlBody;
    expect(html).toContain(`href="javascript:x"`);
    expect(html).toContain(`onclick="go()"`);
  });
});

describe("expanded instances do not pin the page (F025)", () => {
  beforeEach(() => {
    (BascikConfig.minify as { identifiers: boolean }).identifiers = false;
  });

  it("drops each instance's usage slices before recording it", () => {
    // `content` and `innerContent` are slices of the page string; kept on every
    // recorded instance, each one pins a flat copy of the whole page, so memory
    // grows as instances x page size until the page is done.
    const html = `<p>${"x".repeat(1_000)}</p>${`<inner-box>slot</inner-box>`.repeat(20)}`;
    const result = viaCore(html, componentList(), PAGE_PATH);
    expect(result.usedComponents).toHaveLength(20);
    for (const instance of result.usedComponents) {
      expect(instance.content).toBeUndefined();
      expect(instance.innerContent).toBeUndefined();
      // Everything downstream reads is still there.
      expect(instance.name).toBe("inner-box");
      expect(instance.cssFileContent).toContain("{e:f}");
    }
  });

  it("the wrapper's instances drop them too", () => {
    const result = viaWrapper(
      `<outer-box>a</outer-box><mid-box>b</mid-box>`,
      componentList(),
      PAGE_PATH,
    );
    expect(result.usedComponents.length).toBeGreaterThan(2);
    expect(
      result.usedComponents.filter(
        (c) => c.content !== undefined || c.innerContent !== undefined,
      ),
    ).toEqual([]);
  });
});

describe("a component with an empty template (F026)", () => {
  /**
   * The page without its complete script elements, where inner-box's
   * template names itself: the compiler's own scanner finds them, and the
   * ranges are cut out the way the compiler cuts them.
   */
  const markup = (html: string): string => {
    const scripts: HtmlRange[] = [];
    scanHtml(html, {
      script: (script) => {
        if (script.terminated) scripts.push(script);
      },
    });
    return removeHtmlRanges(html, scripts).html;
  };

  beforeEach(() => {
    (BascikConfig.minify as { identifiers: boolean }).identifiers = false;
  });

  it("misuse: the markup helper cuts only script elements, not a component after a commented-out <script>", () => {
    expect(
      markup(
        '<!-- <script> --><inner-box>x</inner-box><SCRIPT type="module">"<inner-box>"</SCRIPT>',
      ),
    ).toBe("<!-- <script> --><inner-box>x</inner-box>");
    // An unterminated script never runs; the helper leaves it for the assertion to see.
    expect(markup("<p></p><script><inner-box>")).toBe(
      "<p></p><script><inner-box>",
    );
  });

  const withStub = (): ComponentList => ({
    ...componentList(),
    "stub-card": {
      fileName: "src/components/stub-card.html",
      fileContent: "",
    },
  });

  it("renders nothing for its usage and expands every component after it", () => {
    const html = `<inner-box>1</inner-box><stub-card>gone</stub-card><inner-box>2</inner-box><glow-card></glow-card><inner-box>3</inner-box>`;
    for (const result of [
      viaCore(html, withStub(), PAGE_PATH),
      viaWrapper(html, withStub(), PAGE_PATH),
    ]) {
      expect(result.transpiledHtmlBody).not.toContain("stub-card");
      expect(result.transpiledHtmlBody).not.toContain("gone");
      expect(markup(result.transpiledHtmlBody)).not.toMatch(
        /<inner-box|<glow-card/,
      );
      expect(result.usedComponents.map((c) => c.name)).toEqual([
        "inner-box",
        "inner-box",
        "glow-card",
        "inner-box",
      ]);
      // The slot text of each instance landed in order.
      const body = result.transpiledHtmlBody;
      expect(body.indexOf(">1<")).toBeLessThan(body.indexOf(">2<"));
      expect(body.indexOf(">2<")).toBeLessThan(body.indexOf(">3<"));
    }
  });

  it("handles self-closing, unclosed, repeated and nested empty usages", () => {
    const html =
      `<stub-card /><inner-box>a</inner-box><stub-card></stub-card><stub-card></stub-card>` +
      `<inner-box>b <stub-card>x</stub-card> c</inner-box><stub-card><inner-box>dropped</inner-box></stub-card>` +
      `<inner-box>d</inner-box><stub-card>`;
    const result = viaCore(html, withStub(), PAGE_PATH);
    expect(markup(result.transpiledHtmlBody)).not.toMatch(
      /<stub-card|<inner-box/,
    );
    // The usage's own content goes with it, nested usages included.
    expect(result.transpiledHtmlBody).not.toContain("dropped");
    expect(result.transpiledHtmlBody).toContain("b  c");
    expect(result.usedComponents.map((c) => c.name)).toEqual([
      "inner-box",
      "inner-box",
      "inner-box",
    ]);
  });

  it("an empty component inside a template is removed and its siblings still expand", () => {
    const list: ComponentList = {
      ...withStub(),
      "host-box": {
        fileName: "src/components/host-box.html",
        fileContent: `<div class="host"><stub-card></stub-card><inner-box>in host</inner-box></div>`,
      },
    };
    const result = viaCore(
      `<host-box></host-box><inner-box>after</inner-box>`,
      list,
      PAGE_PATH,
    );
    expect(markup(result.transpiledHtmlBody)).not.toMatch(
      /<stub-card|<inner-box/,
    );
    expect(result.transpiledHtmlBody).toContain("in host");
    expect(result.transpiledHtmlBody).toContain("after");
  });

  it("counts empty usages toward maxSubstitutions", () => {
    expect(() =>
      viaCore(
        `<stub-card></stub-card>`.repeat(4),
        withStub(),
        PAGE_PATH,
        freshState(),
        {
          limits: {
            maxSubstitutions: 3,
            maxOutputBytes: BUILD_EXPANSION_LIMITS.maxOutputBytes,
          },
        },
      ),
    ).toThrow(/\(3 substitutions\)/);
  });
});

describe("usage attributes outside [\\w:-] reach the root (F027)", () => {
  beforeEach(() => {
    (BascikConfig.minify as { identifiers: boolean }).identifiers = false;
  });

  it("inherits @click, x-on:click.prevent, :class and hx-on::after-request whole", () => {
    const list: ComponentList = {
      "my-card": {
        fileName: "src/components/my-card.html",
        fileContent: `<div class="card"><span data-bascik-prop-title>t</span></div>`,
      },
    };
    const html = `<main><my-card @click="open()" x-on:click.prevent="go()" :class="{a:1}" hx-on::after-request="done()" class="x" data-bascik-prop-title="Hi"></my-card></main>`;
    for (const result of [
      viaCore(html, list, PAGE_PATH),
      viaWrapper(html, list, PAGE_PATH),
    ]) {
      const root = /<div [^>]*>/.exec(result.transpiledHtmlBody)?.[0] ?? "";
      expect(root).toContain('@click="open()"');
      expect(root).toContain('x-on:click.prevent="go()"');
      expect(root).toContain(':class="{a:1}"');
      expect(root).toContain('hx-on::after-request="done()"');
      expect(root).not.toMatch(/x-on:click=""/);
      expect(root).toMatch(/class="[^"]*card x"/);
      expect(result.transpiledHtmlBody).toContain("<span>Hi</span>");
    }
  });
});

describe("a usage that passes what the template does not declare warns (findings 47, 23)", () => {
  const PAGE = "src/pages/index.html";
  const card: ComponentList = {
    "feature-card": {
      fileName: "src/components/feature-card.html",
      fileContent:
        '<article><header data-bascik-slot="header"></header><div data-bascik-slot></div><p data-bascik-prop-brand>My Site</p><a data-bascik-attr-href="link">go</a></article>',
    },
    "no-slot": {
      fileName: "src/components/no-slot.html",
      fileContent: "<p>no slot here</p>",
    },
  };
  const run = (html: string, list: ComponentList = card) => {
    const warnings: string[] = [];
    const result = viaCore(html, list, PAGE, freshState(), {
      warn: (message) => warnings.push(message),
    });
    return { html: result.transpiledHtmlBody, warnings };
  };

  it("names an undeclared named slot, its component, and the page, and says the content was dropped", () => {
    const { warnings, html } = run(
      '<feature-card><div data-bascik-slot="sidebar">Learn more</div></feature-card>',
    );
    expect(html).not.toContain("Learn more");
    const hit = warnings.filter((w) => w.includes('slot "sidebar"'));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toContain("<feature-card>");
    expect(hit[0]).toContain("dropped");
    expect(hit[0]).toContain(PAGE);
    expect(hit[0]).toContain("bascik --check");
  });

  it("names an undeclared prop", () => {
    const { warnings } = run(
      '<feature-card data-bascik-prop-brnad="Acme"></feature-card>',
    );
    const hit = warnings.filter((w) => w.includes('prop "brnad"'));
    expect(hit).toHaveLength(1);
    expect(hit[0]).toContain("<feature-card>");
    expect(hit[0]).toContain(PAGE);
  });

  it("is silent for declared slots and props, in any letter case, and for attribute bindings", () => {
    const { warnings } = run(
      '<feature-card data-bascik-prop-Brand="A" data-bascik-prop-link="/x"><h1 data-bascik-slot="Header">H</h1><p>body</p></feature-card>',
    );
    expect(warnings).toEqual([]);
  });

  it("warns once per component and name on a page, not once per instance", () => {
    const { warnings } = run(
      '<feature-card data-bascik-prop-brnad="A"></feature-card>'.repeat(3),
    );
    expect(warnings.filter((w) => w.includes('prop "brnad"'))).toHaveLength(1);
  });

  it("a name that appears only in a template comment or script text is not declared", () => {
    const list: ComponentList = {
      "x-box": {
        fileName: "src/components/x-box.html",
        fileContent:
          '<div><!-- data-bascik-slot="aside" --><script>const s = "data-bascik-prop-tone";</script></div>',
      },
    };
    const { warnings } = run(
      '<x-box data-bascik-prop-tone="red"><i data-bascik-slot="aside">a</i></x-box>',
      list,
    );
    expect(warnings.some((w) => w.includes('slot "aside"'))).toBe(true);
    expect(warnings.some((w) => w.includes('prop "tone"'))).toBe(true);
  });

  describe("a named marker the slot parser gives to no slot of this template", () => {
    const nested: ComponentList = {
      "outer-c": {
        fileName: "src/components/outer-c.html",
        fileContent:
          '<div><inner-box><span data-bascik-slot="tail"><i data-bascik-slot="extra">outer-fb</i></span></inner-box></div>',
      },
      "inner-box": {
        fileName: "src/components/inner-box.html",
        fileContent: '<div><em data-bascik-slot="tail">inner-fb</em></div>',
      },
      // A placeholder inside another placeholder's fallback.
      "fb-card": {
        fileName: "src/components/fb-card.html",
        fileContent:
          '<section><div data-bascik-slot="a"><b data-bascik-slot="b">fb-b</b></div></section>',
      },
    };

    it("inside a nested component's slot wrapper: the usage's content for it warns as undeclared", () => {
      const { warnings, html } = run(
        '<outer-c><b data-bascik-slot="extra">EXTRA-C</b></outer-c>',
        nested,
      );
      expect(html).not.toContain("EXTRA-C");
      const hit = warnings.filter((w) => w.includes('slot "extra"'));
      expect(hit).toHaveLength(1);
      expect(hit[0]).toContain("<outer-c>");
    });

    it("inside another placeholder's fallback: the usage's content for it warns as undeclared", () => {
      const { warnings, html } = run(
        '<fb-card><i data-bascik-slot="b">B</i></fb-card>',
        nested,
      );
      expect(html).not.toContain(">B<");
      expect(warnings.filter((w) => w.includes('slot "b"'))).toHaveLength(1);
    });

    it("never ships its data-bascik-slot attribute: the element is replaced by its content, as an unfilled placeholder is", () => {
      expect(run("<outer-c></outer-c>", nested).html).toBe(
        "<div><div>outer-fb</div></div>",
      );
      expect(run("<fb-card></fb-card>", nested).html).toBe(
        "<section>fb-b</section>",
      );
    });

    it("a usage-site wrapper inside another wrapper's content renders as its content", () => {
      expect(
        run(
          '<inner-box><span data-bascik-slot="tail"><u data-bascik-slot="deep">D</u></span></inner-box>',
          nested,
        ).html,
      ).toBe("<div>D</div>");
    });

    it("a wrapper for a component nested inside a slot wrapper still reaches that component", () => {
      const list: ComponentList = {
        ...nested,
        "deep-c": {
          fileName: "src/components/deep-c.html",
          fileContent:
            '<div><inner-box><span data-bascik-slot="tail"><inner-box><u data-bascik-slot="tail">deep</u></inner-box></span></inner-box></div>',
        },
      };
      const { warnings, html } = run("<deep-c></deep-c>", list);
      expect(html).toBe("<div><div><div>deep</div></div></div>");
      expect(warnings).toEqual([]);
    });
  });

  it("names children passed to a component with no data-bascik-slot (finding 23)", () => {
    const { warnings, html } = run("<no-slot><p>dropped?</p></no-slot>");
    expect(html).not.toContain("dropped?");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("<no-slot>");
    expect(warnings[0]).toContain("data-bascik-slot");
    expect(warnings[0]).toContain("dropped");
    expect(warnings[0]).toContain(PAGE);
  });

  it("is silent for whitespace or comment-only children and for self-closing usages", () => {
    expect(
      run("<no-slot>\n  <!-- note -->\n</no-slot><no-slot />").warnings,
    ).toEqual([]);
  });

  it("a slot wrapper meant for a nested component is not the outer usage's", () => {
    const list: ComponentList = {
      ...card,
      "outer-box": {
        fileName: "src/components/outer-box.html",
        fileContent: "<section><div data-bascik-slot></div></section>",
      },
    };
    const { warnings } = run(
      '<outer-box><feature-card><b data-bascik-slot="header">h</b></feature-card></outer-box>',
      list,
    );
    expect(warnings).toEqual([]);
  });

  it("a usage inside a component template names that template as where it was written", () => {
    const list: ComponentList = {
      ...card,
      "page-shell": {
        fileName: "src/components/page-shell.html",
        fileContent:
          '<main><feature-card data-bascik-prop-brnad="x"></feature-card></main>',
      },
    };
    const { warnings } = run("<page-shell></page-shell>", list);
    const hit = warnings.find((w) => w.includes('prop "brnad"'));
    expect(hit).toContain("src/components/page-shell.html");
  });
});

// Finding 27: a slot marker on the component root replaced the root, so the
// usage's attributes landed on the slotted content (or vanished with the
// fallback text) and the root's own class matched nothing.
describe("a slot marker on the component root keeps the root (finding 27)", () => {
  const list: ComponentList = {
    "root-slot": {
      fileName: "src/components/root-slot.html",
      fileContent: '<div class="rs" data-bascik-slot>fallback</div>',
    },
    "root-named": {
      fileName: "src/components/root-named.html",
      fileContent:
        '<section class="rn" data-testid="rn" data-bascik-slot="body"><p>empty</p></section>',
    },
  };
  const rootOf = (html: string) =>
    /^<(div|section)\b[^>]*>/.exec(html.trim())?.[0] ?? "";

  it.each([
    ['<root-slot class="usage-class"><p>given</p></root-slot>', "<p>given</p>"],
    ['<root-slot class="usage-class"></root-slot>', "fallback"],
    ['<root-slot class="usage-class" />', "fallback"],
  ])("%s renders the root with the usage class around %s", (usage, inner) => {
    const html = viaWrapper(usage, list).transpiledHtmlBody;
    const root = rootOf(html);
    expect(root, html).toMatch(/^<div\b/);
    const classes = /class="([^"]*)"/.exec(root)![1].split(/\s+/);
    expect(classes).toContain("usage-class");
    expect(classes.some((c) => c.endsWith("rs"))).toBe(true);
    expect(html).toContain(inner);
    expect(html).not.toContain('<p class="usage-class"');
    expect(html).not.toContain("data-bascik-slot");
  });

  it("keeps a named-slot root and lands data-testid on it", () => {
    const filled = viaWrapper(
      '<root-named data-testid="page-rn"><div data-bascik-slot="body"><b>x</b></div></root-named>',
      list,
    ).transpiledHtmlBody;
    expect(rootOf(filled)).toMatch(/^<section\b[^>]*data-testid="page-rn"/);
    expect(filled).toMatch(/<section\b[^>]*>\s*<b>x<\/b>\s*<\/section>/);
    const empty = viaWrapper(
      '<root-named data-testid="page-rn"></root-named>',
      list,
    ).transpiledHtmlBody;
    expect(empty).toMatch(/<section\b[^>]*>\s*<p>empty<\/p>\s*<\/section>/);
  });
});

// Finding 8: a named slot's content was not trimmed while the default slot's
// was, so the same markup rendered with different whitespace by slot kind.
describe("named slot content is trimmed like default slot content (finding 8)", () => {
  it("drops the whitespace around a named wrapper's content", () => {
    const list: ComponentList = {
      "two-slots": {
        fileName: "src/components/two-slots.html",
        fileContent:
          '<div><h2 data-bascik-slot="title"></h2><p data-bascik-slot></p></div>',
      },
    };
    const html = viaWrapper(
      '<two-slots><span data-bascik-slot="title">\n    Hi\n  </span>\n  Body\n</two-slots>',
      list,
    ).transpiledHtmlBody;
    expect(html).toBe("<div>HiBody</div>");
  });
});
