import fc from "fast-check";
import { expect, it } from "vitest";
import { markElementOrigins } from "./element-origin.ts";
import { scanRequestScripts, scriptDirectiveFinder } from "./html-patterns.ts";
import { removeOutputDirectives } from "./output-directives.ts";
import {
  DIRECTIVE_NAMES,
  componentOutputArb,
  flatWellFormedOutputArb,
  nestedOutputArb,
  oddSyntaxOutputArb,
  quoteShiftOutputArb,
  tagRestOutputArb,
} from "./output-directives-reassembly.test-helper.ts";
import { propertyBounds } from "./property-runs.test-helper.ts";

// Dev `originMarkers` marks build script output after `removeOutputDirectives`
// (build-scripts.ts). The marker is inserted after tag names, so it must not
// give a later pass a directive script or a placeholder the removal left
// none of, whatever the printed output, and it must add nothing else.
const findDirective = scriptDirectiveFinder([...DIRECTIVE_NAMES]);
// A file name that spells a directive: the value is escaped.
const ORIGIN = 'build src/pages/<script data-bascik-build>"x.html:3';
const bounds = propertyBounds(400, "ORIGIN_MARKER_DIRECTIVE_RUNS");

it(
  "never turns printed output into a directive script or placeholder",
  () => {
    let marked = 0;
    fc.assert(
      fc.property(
        fc.oneof(
          flatWellFormedOutputArb,
          nestedOutputArb,
          oddSyntaxOutputArb,
          componentOutputArb,
          quoteShiftOutputArb,
          tagRestOutputArb,
        ),
        (printed) => {
          const removed = removeOutputDirectives(printed).html;
          const withMarkers = markElementOrigins(removed, ORIGIN, "all");
          if (withMarkers !== removed) marked++;
          expect(findDirective(withMarkers)).toBe(findDirective(removed));
          expect(scanRequestScripts(withMarkers, true)).toHaveLength(
            scanRequestScripts(removed, true).length,
          );
          expect(
            withMarkers.replaceAll(
              ' data-bascik-origin="build src/pages/&lt;script data-bascik-build&gt;&quot;x.html:3"',
              "",
            ),
          ).toBe(removed);
        },
      ),
      bounds.options,
    );
    // Not vacuous: most outputs have an element to mark.
    expect(marked).toBeGreaterThan(bounds.options.numRuns / 10);
  },
  bounds.timeoutMs,
);
