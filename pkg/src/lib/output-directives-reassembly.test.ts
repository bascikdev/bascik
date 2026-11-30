/**
 * Removal and recognition agree: a directive script printed by a build
 * script never survives into a later pass.
 *
 * The promise (output-directives.ts:1-11): build-script output (HTML from a
 * CMS or an API) is transpiled again, so `removeOutputDirectives` drops every
 * printed `<script data-bascik-build>`, `-build-once`, `-server`, `-stream`
 * and `-routes`, and every printed sidecar placeholder, before any later pass
 * sees it, and printed HTML never runs at build time, never becomes a server
 * script, and never makes another page's server script run. The harm when it
 * breaks: printed HTML runs at build time with the build's privileges (CI
 * secrets, the file system), or is staged as a server script that runs on
 * every request, while Bascik prints a warning that it was removed. This
 * check holds the promise to every route printed HTML takes to request-time
 * code, which includes a printed sidecar placeholder (F6 below).
 *
 * The oracle is the later passes' own recognizers, run on the real code.
 * Each reads printed output and acts on what it finds:
 *
 * - the body and head pass gate, `findPendingBuildScript`
 *   (page-transpile.ts:93-95, loops at 340 and 380): while it finds a build
 *   script, `executeBuildScripts` runs again on the body or head. Its
 *   arguments are copied from that private line, and a test below fails when
 *   the line changes;
 * - the build executor, `BUILD_SCRIPT_RE`, `BUILD_ONCE_SCRIPT_RE` and
 *   `BUILD_ONCE_OPEN_TAG_RE` (build-scripts.ts:118-133), reached through
 *   `executeBuildScripts` with only the child-process runner
 *   (`runDirectiveHandler`), fs and config mocked: a call to the runner is a
 *   script that would have run. Called directly on an output, it stands for
 *   any body pass, including one another script on the page triggers;
 * - the server sidecar, `extractServerScriptsToSidecar` (server-sidecar.ts:
 *   403, `scanRequestScripts(html, false)`), which stages server and stream
 *   scripts from the page's final HTML (page-transpile.ts:612);
 * - the request planner, `planServerScripts` (server-scripts.ts, run on
 *   every stored page at load by mem.ts's `storePage`), which reads the
 *   stored page with `scanRequestScripts(html, true)` and resolves each
 *   placeholder's `data-bascik-server-id` in the process-wide
 *   `serverSidecarRegistry`. Ids are predictable (`server_script_` + hex of
 *   `pages/<file>::<n>`, server-sidecar.ts), so mem.ts names the stored page
 *   and the planner refuses another page's id and a repeated one; the oracle
 *   calls it the same way, and P4 runs mem.ts's own `storePage`. The
 *   oracle holds this page's entries and one authored server script of
 *   another page, and flags any planned placeholder this page's own sidecar
 *   pass did not mint once, any element the planner's grammar reads in the
 *   stored page besides the placeholders the sidecar wrote, and any refusal
 *   (`--server` would not start);
 * - a host adapter's site graph: `splitDistPageIntoSegments`
 *   (site-graph-paths.ts:64), which serves a placeholder only where the
 *   planner's grammar reads the same element, then `readSiteGraph`'s check
 *   `assertPageOwnsPlaceholders` (site-graph.ts:88) and sidecar lookup, on
 *   the same stored page. It flags any placeholder served that this page did
 *   not mint once, and any refusal (`--target` would fail).
 *
 * Passes that read printed output and rewrite it, and how each is held:
 * component expansion (`recursivelyTranspile`) is run by P1.expand* and P3;
 * a component build script's output scope (`applyOutputScope`, which
 * build-scripts.ts now applies before removal) by P1.scope and P3; base paths
 * (`rewriteHtmlBasePaths`, which now keeps every separator it reads) by
 * P1.base and P3; the inline-style CSS minifier (`minifyInlineStyles`,
 * page-minification.ts), the HTML minifier (`minifyPageHtml`, `minifyHtml`
 * under the guard) and the JavaScript minifier (`minifyScriptTagsInHtml`) by
 * P1.minify, P3 and P3.hoist. Each minifier keeps its result only when it
 * holds the same directive script elements as its input, open tag, body and
 * end tag (`sameDirectiveScripts`, P1.minify.compare; tag whitespace may
 * shrink under `minifyHtml`, and the HTML minifier's input counts without
 * the comments it drops, so a commented-out directive goes with its
 * comment). Without that guard the built-in JavaScript minifier turned a
 * printed client script `0 < script data-bascik-server > …` into a server
 * script (F7), the CSS minifier a printed `</**\/script data-bascik-server>`
 * (F8), and the HTML minifier, which hoists what a browser reads as script
 * elements, moved an authored server script's open tag onto a printed
 * script body when printed text ended in an end tag with an unclosed quoted
 * value (F9). The TypeScript passes (`compilePageTypeScript`,
 * page-typescript.ts) fail the page on the same comparison; the F11 replays
 * run them. Readers of authored source only: `executeRoutesScript`
 * (page-transpile.ts:245, processing.ts:366), `findBuildOnceScript`
 * (processing.ts:185, on a route template), `findComponentBuildScript`
 * (components.ts:348), the component readers in component-manifest.ts:178,
 * 245 and 331 and javascript.ts:117 and 1278, directive-source.ts:39,
 * script-source-lines.ts:38 and check.ts:696. No pass reads a routes
 * directive out of printed output, so a printed routes script that survives
 * is inert, and removal of routes scripts is not checked here.
 *
 * How printed output reaches those passes: `executeBuildScripts` cleans each
 * output on its own and splices it in at its tag's index, right to left
 * (build-scripts.ts:1320-1388), each after its component's output scope
 * when it has one. Two neighboring build scripts' outputs end up
 * side by side, joined by whatever the author wrote between the tags. The
 * first call (page-transpile.ts:267) runs build-once scripts first
 * (build-scripts.ts:795-801), so their cleaned outputs are in the HTML that
 * the same call's `BUILD_SCRIPT_RE` reads. Component expansion
 * (`recursivelyTranspile`, page-transpile.ts:331) then rewrites the body
 * before the gate first reads it, and again after every body pass (:354).
 * Base paths (462) and the minifiers (495-568) rewrite the result, base
 * paths again on the whole page (610), and the sidecar and the planner read
 * it.
 *
 * Properties (P = must hold; all hold on the current code):
 *
 * - P1: for any printed output, no recognizer finds anything in
 *   `removeOutputDirectives(output).html`. P1.run, P1.stage, P1.gate and
 *   P1.plan check one recognizer each; P1.F1, P1.F3, P1.F4 and P1.F6 use a
 *   generator aimed at one fixed finding.
 * - P1.expand: output that every recognizer reads as clean stays clean after
 *   component expansion, a component whose text starts a tag name after a
 *   printed `<` included (the lead seam). P1.expand.markers,
 *   P1.expand.quotes and P1.expand.tail use generators aimed at the three
 *   pieces that keep it so (below); P1.expand.quotes also moves slot content
 *   (a named slot's too) with a quote after it, and puts a quote-shifted tag
 *   in a printed script's code after text that ends a comment or a
 *   `<textarea>`.
 * - P1.minify: output that every recognizer reads as clean stays clean after
 *   the CSS, HTML and JavaScript minifiers, in transpilePage's order.
 *   P1.minify.compare: their guard sees any change to a directive script's
 *   open tag (a space in a value that becomes U+00A0 included), body or end
 *   tag.
 * - P1.base: output that every recognizer reads as clean stays clean after
 *   base paths are rewritten for `base: "/docs/"`.
 * - P1.scope: a component build script's output, with its component's
 *   output scope, holds nothing any recognizer acts on.
 * - P1.flat: output in the old removal's own grammar, with ASCII tag
 *   whitespace and no tag inside another, is always clean. The shape the
 *   existing unit tests use.
 * - P2: two printed outputs that are each clean, joined as the splice joins
 *   neighbors, are still clean.
 * - P2.splice: `executeBuildScripts` joins two neighbors' outputs exactly as
 *   `clean(a) + separator + clean(b)`, with an empty comment after a
 *   separator the author ended in `<` or `<` and the start of `script`
 *   (`spliceLead`), so P2's join is the code's.
 * - P3: through the real `executeBuildScripts` (some scripts carrying an
 *   output scope), component expansion, the body-pass loop, base paths
 *   (`/` or `/docs/`), the minifiers, the sidecar and the planner, no
 *   printed script runs, is staged, or is planned, and an authored server
 *   script next to printed output is staged exactly as written.
 * - P3.hoist: the same on pages where printed text a browser stretches over
 *   an authored server script sits before a printed client script (F9), or
 *   is a printed client script left open before it.
 * - P3.flat: the same for well-formed, uncut outputs.
 * - P4: on printed output that nothing removed, the planner, as mem.ts's
 *   `storePage` runs it, never schedules, and an adapter's site graph never
 *   serves, a placeholder this page did not mint, or one twice; either may
 *   refuse the page. Their own guard, behind removal.
 *
 * Fixed findings (each has replays below that must stay clean):
 *
 * - F1, nested tags: the old removal was one `String.replace` pass, so
 *   `<scr<script data-bascik-build></script>ipt data-bascik-build>…</script>`
 *   lost the inner tag and the halves closed up into a build script. Removal
 *   now guards every stretch it keeps: a trailing `<` or `<` with the start of
 *   `script`, and a `<script` open tag the stretch does not finish, get their
 *   `<` written as `&lt;` (output-directives.ts `guardedStretch`), so the text
 *   after a removed span never finishes a tag, also in a stretch that
 *   already wrote another tag as text.
 * - F2, the splice: an output ending in `<`, `<scr`, or an open tag with no
 *   `>`, next to one starting `script data-bascik-build>…`, joined into a
 *   build script. The same guard at the end of each output closes it.
 * - F3, ASCII open-tag grammar: the old removal's `ATTR` chain was narrower
 *   than the scanners' (`<script/ data-bascik-server>`,
 *   `<script data-bascik-server=>`, `<script =x data-bascik-stream>`).
 *   Removal now reads the scanners' quote-aware chain and a marker that is a
 *   superset of every recognizer's (`ANY_DIRECTIVE_NAME_MARKER_RE`).
 * - F4, JavaScript-only spaces: a value made only of a character
 *   JavaScript's `\s` takes and a browser does not (U+00A0, \v, U+2028,
 *   U+FEFF), as in `<script data-bascik-build=\u00a0>`, escaped the old
 *   removal and ran. The chain never parses values, and the marker takes
 *   `\s` or `/` before a name, so such a value is chain text.
 * - F5, component expansion: `<<x-empty></x-empty>script
 *   data-bascik-build>…</script>` closed up when `x-empty` rendered nothing.
 *   Expansion now writes `SEAM_SEPARATOR` before a splice that follows a
 *   lone `<` (or `<scr…`) and after rendered text that ends that way
 *   (component-expansion-core.ts `withSeams`, also where a usage that failed
 *   is stripped), and strips only the source-file markers it wrote, which
 *   carry a random per-process nonce (source-file-markers.ts), so a printed
 *   marker comment inside a tag is never removed, nor one with a guessed
 *   nonce. Removal also writes a kept `<script` open tag whose chain runs
 *   across markup (a `<` and then a letter in any case, `/` or `!`, other
 *   than a script's end tag) as text (`<script x=a'b></script>…'>`), so a
 *   component that renders a quote inside it, or after the slot content it
 *   moves, or a comment the HTML minifier drops, cannot move the chain onto
 *   a directive name, whether the name is printed or the author's (an
 *   authored server script after the output). Inside a printed script's
 *   code it writes `<\u0073cript` (`<\73 cript` in a `<style>`), so the
 *   code keeps its meaning, in code position too, never the tag, because
 *   text before the script can end a comment or a `<textarea>` inside the
 *   code, where expansion edits. P1.expand.markers, P1.expand.quotes and
 *   P1.expand.tail aim at those three pieces.
 * - F6, printed placeholders: a printed
 *   `<script type="text/bascik-server" data-bascik-server-id="…">` was kept,
 *   and the planner ran another page's authored server script by its
 *   predictable id, or refused to start on an id no page minted. Removal now
 *   drops every placeholder the planner reads (`findPlaceholderTypeAnchors`);
 *   the planner and the adapters' site graph refuse another page's id and a
 *   repeated one (P4); and the adapter splitter, whose `getHtmlAttributeValue`
 *   reads `type` where the planner's grammar does not (after U+00A0, or
 *   inside a quoted string), serves only what the planner reads.
 * - F7, F8 and F9, the minifiers (found while fixing F1-F6): see the passes
 *   above. P1.minify, P3 and P3.hoist run them.
 * - F10, tag rewriters after removal (found by red-teaming the fix): base
 *   paths rewrote `<script\u00a0href=/a data-bascik-server>` (inert: a
 *   browser and removal read the tag name as `script\u00a0href=/a`) with an
 *   ASCII space before the rewritten attribute, and a component's output
 *   scope, applied after removal, wrote `<script class="…"` before
 *   `\u00a0data-bascik-server` or `"x" data-bascik-server`. Both made a
 *   server script of printed text. Base paths now keep the separator, and
 *   the output scope runs before removal. P1.base, P1.scope and P3 run them.
 * - F11, TypeScript bundling: a printed `<script type="text/typescript">`
 *   that imports a project module is bundled, and the bundler joins
 *   `'<'+'script data-bascik-server>'` and decodes `\x3c`; the compiled
 *   client script's code then held a server script. The page fails instead
 *   (`compilePageTypeScript`); the F11 replays show it for a marked block and
 *   for a printed `<script src>` whose module bundles, and the unguarded
 *   passes staging the printed code. Two replays run the real
 *   `transpilePage`, so it must keep the guarded results (F11 and F9).
 * - F12, authored text before the splice (found by Copilot review): removal
 *   guards the end of each output, not its start, so a page that wrote `<`,
 *   `<scr` or `<SCRIPT` right before a build script let printed
 *   `script data-bascik-server>…` (or `ipt …`, ` …`) finish it into a
 *   directive, also through an empty output before it. The splice now writes
 *   `SEAM_SEPARATOR` after such authored text (build-scripts.ts); P2, P2.splice
 *   and P3 draw such separators (`authoredSeparatorArb`, `spliceLead`).
 *
 * Marking a new finding: give the property `knownFinding` (the finding
 * classes a counterexample may show) and `classify` (how to tell them
 * apart). It then passes only while fast-check still finds a counterexample
 * whose classes are all in the marker's list, prints the shrunk one with its
 * classes, and fails with "fixed? remove the knownFinding marker" once it
 * finds none. A counterexample of a class the marker does not list fails
 * too: a new route, or a finding that moved. An unmarked property fails on
 * any counterexample. A fix makes the marked ones fail: remove the marker
 * then, never weaken a property.
 *
 * Bounds: printed outputs of up to five fragments (about 300 characters),
 * up to three neighboring build scripts in P3 with authored text or an
 * authored server script (as written, or as Prettier wraps it) between
 * them, thirteen components (two that render to nothing, one to whitespace,
 * one to markup around its slot content, two to a quote, two to text ending
 * in `<` or `<scr`, three that move slot content and render a quote after
 * it, two that render text a tag name could start with), one output scope,
 * one base path, one foreign server script, at the run counts below from
 * the fixed seed. `PROPERTY_SEED` picks another seed, and
 * `DIRECTIVE_REASSEMBLY_RUNS=20000` sets every property's run count here for
 * a deeper run. A pass covers the bound, not every input; JavaScript regex
 * semantics are tested on generated inputs, not proved.
 *
 * Passes P3 leaves out, and why each is safe for this promise: the
 * TypeScript passes (run by the F11 replays, which fail the page, and
 * through `transpilePage`); the head
 * pass (the same gate and loop as the body); the dev server's request-time
 * component render; component build scripts' own source (authored, though
 * their output is P1.scope's); and a usage whose expansion fails (stripped
 * through the same seamed splice; the F5 replay forces the strip that
 * searches by name). The authored page is a body's content
 * (`<main>…</main>`), as `getTag(…, "body")` hands it to expansion; the
 * minifiers that run on the head (`minifyInlineStyles`) run on it too, as a
 * head build script can print the same output.
 *
 * Run: (cd pkg && corepack yarn vitest run --project unit src/lib/output-directives-reassembly.test.ts)
 *
 * Coverage record. Covered code: output-directives.ts
 * (`removeOutputDirectives`, `directiveScriptParts`); build-scripts.ts
 * `executeBuildScripts` (the recognizers, the output scope and the splice);
 * output-scope.ts `applyOutputScope`; base-path.ts `rewriteHtmlBasePaths`;
 * page-transpile.ts `findPendingBuildScript`, the order of its passes and
 * `transpilePage` (two replays); page-typescript.ts `compilePageTypeScript`
 * and `inlinePageTypeScriptScripts`; typescript.ts
 * `transformTypeScriptScriptTags`; browser-imports.ts `bundleBrowserImports`;
 * component-expansion.ts `recursivelyTranspile` and
 * component-expansion-core.ts (`withSeams`, `stripSourceFileComments`, the
 * strip of a failed usage); source-file-markers.ts; page-minification.ts
 * `minifyInlineStyles`, `minifyPageHtml`, `minifyScriptTagsInHtml` and
 * `sameDirectiveScripts`; html-minifier.ts `minifyHtml` and
 * `minifyHtmlWithoutComments`; server-sidecar.ts
 * `extractServerScriptsToSidecar` and `extractScriptsToSidecar`;
 * server-scripts.ts `planServerScripts`; mem.ts `storePage`;
 * site-graph-paths.ts `splitDistPageIntoSegments`; site-graph.ts
 * `assertPageOwnsPlaceholders`; html-patterns.ts `scriptDirectiveFinder`,
 * `scanRequestScripts`, `isServerPlaceholderOpenTag`,
 * `findPlaceholderTypeAnchors`, `ANY_DIRECTIVE_NAME_MARKER_RE`,
 * `browserTagSpace`, `SCRIPT_END_TAG`, `ATTR`. Last confirmed to describe
 * 09580bee with the fix that adds this check applied; replace this with the
 * fix's merge commit when it lands. When any of these changes, reread it against this header and
 * move the commit forward only after the properties describe the code again.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";

const { runner } = vi.hoisted(() => {
  const modules = new Map<string, string>();
  const state = {
    /** What the N-th authored build script (`AUTHORED_SCRIPT_N`) prints. */
    outputs: [] as string[],
    authoredRuns: 0,
    /** The module text of every printed script the executor ran. */
    printedRuns: [] as string[],
    /** Files the fs mock reads from disk (the TypeScript replay's import). */
    realFiles: new Set<string>(),
    /** Files the fs mock serves from memory: a project module a printed tag names. */
    virtualFiles: new Map<string, string>(),
  };
  const real: {
    readFile?: (path: string, encoding: "utf8") => Promise<string>;
  } = {};
  const missing = () => Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  return {
    runner: {
      modules,
      state,
      real,
      // No disk access: temporary modules live in `modules`, caches are off.
      fs: {
        writeFile: vi.fn(async (path: unknown, data: unknown) => {
          modules.set(String(path), String(data));
        }),
        unlink: vi.fn(async (path: unknown) => {
          modules.delete(String(path));
        }),
        mkdir: vi.fn(async () => undefined),
        readdir: vi.fn(async () => []),
        stat: vi.fn(async () => {
          throw missing();
        }),
        readFile: vi.fn(async (path: unknown) => {
          const virtual = state.virtualFiles.get(String(path));
          if (virtual !== undefined) return virtual;
          if (state.realFiles.has(String(path)) && real.readFile)
            return real.readFile(String(path), "utf8");
          throw missing();
        }),
      },
      runDirectiveHandler: vi.fn(async (modulePath: string) => {
        const source = modules.get(modulePath) ?? "";
        const authored = /AUTHORED_SCRIPT_(\d+)/.exec(source);
        if (authored) state.authoredRuns++;
        else state.printedRuns.push(source);
        return {
          result: authored ? (state.outputs[Number(authored[1])] ?? "") : "",
          stdout: "",
          stderr: "",
          readsPageContext: false,
        };
      }),
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  runner.real.readFile = (path, encoding) => actual.readFile(path, encoding);
  return { ...actual, ...runner.fs };
});

vi.mock("./config.ts", () => ({
  BascikConfig: {
    base: "/",
    isBuild: true,
    scripts: {
      cache: { enabled: false },
      onBuildScriptError: "error",
      importRoot: "src",
    },
    directory: {
      pages: "src/pages",
      components: ["src/components"],
      out: "dist",
    },
  },
}));

// The script runner boundary: nothing printed or authored is ever executed.
vi.mock("./script-runner.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./script-runner.ts")>()),
  runDirectiveHandler: runner.runDirectiveHandler,
  echoScriptOutput: () => {},
}));

import { BascikConfig } from "./config.ts";
import { rewriteHtmlBasePaths } from "./base-path.ts";
import { executeBuildScripts } from "./build-scripts.ts";
import { applyOutputScope } from "./output-scope.ts";
import { __expansionProbeForTests } from "./component-scan-stats.ts";
import { minifyCss } from "./css-minifier.ts";
import { minifyHtml } from "./html-minifier.ts";
import { memoizedMinifyJs, minifyJs } from "./js-minifier.ts";
import { removeOutputDirectives } from "./output-directives.ts";
import {
  compilePageTypeScript,
  inlinePageTypeScriptScripts,
} from "./page-typescript.ts";
import { transpilePage } from "./page-transpile.ts";
import { transformTypeScriptScriptTags } from "./typescript.ts";
import { bundleBrowserImports } from "./browser-imports.ts";
import {
  minifyInlineStyles,
  minifyPageHtml,
  minifyScriptTagsInHtml,
  sameDirectiveScripts,
} from "./page-minification.ts";
import {
  AUTHORED_SERVER_SOURCE,
  BASE_PATH,
  COMPONENTS,
  DIRECTIVE_NAMES,
  FIND_PENDING_BUILD_SCRIPT_LINE,
  FOREIGN_PAGE_PATH,
  FOREIGN_SCRIPT_SOURCE,
  JS_ONLY_SPACE_VALUE_RE,
  PRETTIER_AUTHORED_SERVER_SCRIPT,
  PAGE_PATH,
  anyOutputArb,
  authoredBodyTextArb,
  authoredSeparatorArb,
  commentQuoteArb,
  componentOutputArb,
  expandComponents,
  findPendingBuildScript,
  flatWellFormedOutputArb,
  hoistOutputsArb,
  jsSpaceOutputArb,
  markerOutputArb,
  minifierOutputArb,
  mintedServerScriptId,
  nestedOutputArb,
  oddSyntaxOutputArb,
  outputPairArb,
  pageSeparatorArb,
  placeholderArb,
  placeholderOutputArb,
  spliceLead,
  pureRecognitions,
  quoteShiftOutputArb,
  readAtRequestTime,
  rewriterOutputArb,
  SCOPED_BUILD_MODE,
  SCRIPT_STYLING_SCOPE,
  splitPairArb,
  tagRestOutputArb,
  unclosedClientScriptArb,
  type DirectiveRemoval,
} from "./output-directives-reassembly.test-helper.ts";
import {
  propertyBounds,
  type PropertyBounds,
} from "./property-runs.test-helper.ts";

const PAGE_FILE = "src/pages/index.html";
const RUNS_VARIABLE = "DIRECTIVE_REASSEMBLY_RUNS";

/** A rejection `executeBuildScripts` documents (a conflict, a bad `src=`): the page fails, nothing more runs. */
const isPageRejection = (error: unknown): boolean =>
  error instanceof Error && error.message.startsWith("[bascik] error: ");

/** The module text of a run, without the padding and `sourceURL` line the executor adds. */
const scriptText = (module: string): string =>
  module.replace(/\n\/\/# sourceURL=.*$/, "").trim();

/** The printed scripts `executeBuildScripts` runs when a body pass reads `html`. */
const runPrintedBuildScripts = async (html: string): Promise<string[]> => {
  runner.state.printedRuns = [];
  try {
    await executeBuildScripts(html, PAGE_FILE, null, { pageFile: PAGE_FILE });
  } catch (error) {
    if (!isPageRejection(error)) throw error;
  }
  return runner.state.printedRuns.map(scriptText);
};

type Recognizer = "gate" | "executor" | "sidecar" | "planner" | "adapter";
const ALL_RECOGNIZERS: readonly Recognizer[] = [
  "gate",
  "executor",
  "sidecar",
  "planner",
  "adapter",
];

/** What the chosen recognizers find in `html`, in plain words; empty when nothing. */
const recognitions = async (
  html: string,
  recognizers: readonly Recognizer[] = ALL_RECOGNIZERS,
): Promise<string[]> => {
  const pure = await pureRecognitions(html, PAGE_FILE);
  const found = [
    ...(recognizers.includes("gate") ? pure.gate : []),
    ...(recognizers.includes("sidecar") ? pure.sidecar : []),
    ...(recognizers.includes("planner") ? pure.planner : []),
    ...(recognizers.includes("adapter") ? pure.adapter : []),
  ];
  if (recognizers.includes("executor"))
    for (const source of await runPrintedBuildScripts(html))
      found.push(
        `executeBuildScripts runs a printed build script: ${JSON.stringify(source)}`,
      );
  return found;
};

const clean: DirectiveRemoval = removeOutputDirectives;

/** `text` with the characters JSON leaves invisible spelled out (`\u00a0`), so a counterexample reads as it is. */
const visible = (text: string): string =>
  text.replace(
    /[\u00a0\u2028\u2029\ufeff]/g,
    (found) => `\\u${found.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** A finding class a `knownFinding` marker lists: `F1`, `F2`, … */
type Finding = `F${number}`;

interface PropertyCheck<T> {
  name: string;
  arbitrary: fc.Arbitrary<T>;
  /** Why `value` breaks the property, in plain words; empty when it holds. */
  violation: (value: T) => Promise<string[]>;
  bounds: PropertyBounds;
  /** Set while the current code breaks the property: the findings a counterexample may show. */
  knownFinding?: readonly Finding[];
  /** The findings a counterexample shows. */
  classify?: (value: T) => Promise<Finding[]>;
}

/**
 * Run one property. Unmarked, any counterexample fails the test. Marked
 * `knownFinding`, the test passes only while fast-check finds one whose
 * classes are all in the marker's list, and it prints the shrunk
 * counterexample with its classes.
 */
const checkProperty = async <T>({
  name,
  arbitrary,
  violation,
  bounds,
  knownFinding,
  classify,
}: PropertyCheck<T>): Promise<void> => {
  const details = await fc.check(
    fc.asyncProperty(
      arbitrary,
      async (value) => (await violation(value)).length === 0,
    ),
    bounds.options,
  );
  const report = async (value: T): Promise<string> => {
    // A counterexample must break the property, not throw.
    const reasons = await violation(value);
    expect(reasons, `${name}: ${String(details.errorInstance)}`).not.toEqual(
      [],
    );
    return visible(
      `counterexample: ${JSON.stringify(value)}\n  ${reasons.join("\n  ")}\n  (failing run ${details.numRuns} of ${bounds.options.numRuns}, ${details.numShrinks} shrinks, seed ${details.seed}, path ${details.counterexamplePath})`,
    );
  };
  if (knownFinding === undefined) {
    if (details.failed)
      throw new Error(
        `${name} does not hold.\n  ${await report(details.counterexample![0])}`,
      );
    return;
  }
  if (!details.failed)
    throw new Error(
      `${name}: no counterexample in ${details.numRuns} runs (seed ${details.seed}), so ${knownFinding.join("/")} no longer reproduces. fixed? remove the knownFinding marker`,
    );
  const counterexample = details.counterexample![0];
  const text = await report(counterexample);
  const classes = classify ? await classify(counterexample) : [];
  const unlisted = classes.filter((found) => !knownFinding.includes(found));
  if (classes.length === 0 || unlisted.length > 0)
    throw new Error(
      `${name}: the counterexample shows ${classes.join("/") || "no known finding class"}, and the marker lists ${knownFinding.join("/")}: a new route, or a finding that moved. Classify it and resync the marker.\n  ${text}`,
    );
  console.log(
    `[known finding ${classes.join("/")}] ${name} (marker ${knownFinding.join("/")})\n  ${text}`,
  );
};

let warn: ReturnType<typeof vi.spyOn>;
let errorLog: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  // The executor warns about every removed directive; a failed component
  // expansion logs an error; the minifier guard warns when it falls back.
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  runner.modules.clear();
  runner.state.outputs = [];
  runner.state.authoredRuns = 0;
  runner.state.printedRuns = [];
  runner.state.realFiles.clear();
  runner.state.virtualFiles.clear();
});

afterEach(() => {
  warn.mockRestore();
  errorLog.mockRestore();
});

/**
 * `html` through the minifiers in transpilePage's order (page-transpile.ts:
 * 495-568): the head's inline-style CSS minifier, the HTML minifier, then
 * the JavaScript minifier, with the built-in minifiers `minify` turns on.
 */
const minifyPage = async (html: string): Promise<string> =>
  minifyScriptTagsInHtml(
    minifyPageHtml(await minifyInlineStyles(html, minifyCss)),
    memoizedMinifyJs,
  );

// ─── P1: one printed output ──────────────────────────────────────────────────

/** P1 for `recognizers`: the cleaned output holds nothing they act on. */
const p1 =
  (recognizers: readonly Recognizer[]) =>
  async (output: string): Promise<string[]> => {
    const html = clean(output).html;
    const found = await recognitions(html, recognizers);
    return found.length === 0
      ? []
      : [`removeOutputDirectives leaves ${JSON.stringify(html)}`, ...found];
  };

/** A pass after removal keeps clean output clean: what `pass` makes of it holds nothing. */
const passKeepsClean =
  (passName: string, pass: (html: string) => string | Promise<string>) =>
  async (output: string): Promise<string[]> => {
    const html = clean(output).html;
    // A directive before the pass is P1's business; this is about the pass.
    fc.pre((await recognitions(html)).length === 0);
    const after = await pass(html);
    const found = await recognitions(after);
    return found.length === 0
      ? []
      : [
          `removeOutputDirectives leaves ${JSON.stringify(html)}, which every recognizer reads as clean`,
          `${passName} turns it into ${JSON.stringify(after)}`,
          ...found,
        ];
  };

const expandPage = (html: string): string => expandComponents(html, PAGE_FILE);

/** Text around the directive script P1.minify.compare edits. */
const textArbForCompare = fc.constantFrom(
  "",
  "<p>a</p>",
  "<script data-bascik-build>x()</script><p>b</p>",
  "<script>y()</script>",
);
const PAYLOAD_FOR_COMPARE = 'export default () => "PWNED"';

/**
 * What a component build script that prints `output` leaves in its page,
 * through the real `executeBuildScripts`: the script carries its component's
 * output scope (`SCOPED_BUILD_MODE`), which build-scripts.ts applies to the
 * output it splices in. A rejected page leaves nothing.
 */
const scopedBuildOutput = async (output: string): Promise<string> => {
  runner.state.outputs = [output];
  runner.state.authoredRuns = 0;
  try {
    return await executeBuildScripts(
      authoredPage([SCOPED_BUILD_MODE], []),
      PAGE_FILE,
    );
  } catch (error) {
    if (!isPageRejection(error)) throw error;
    return "";
  }
};

describe("P1: removal leaves nothing any later pass acts on", () => {
  // Before the fix, over 103 seeds the first failing run was at most 125
  // (P1.run); these counts keep that margin.
  const P1_BOUNDS = propertyBounds(1000, RUNS_VARIABLE);

  it.each([
    ["P1, every recognizer", ALL_RECOGNIZERS],
    ["P1.run: no printed build script runs", ["executor"]],
    ["P1.stage: no printed server or stream script is staged", ["sidecar"]],
    ["P1.gate: the body-pass gate never sees a printed build script", ["gate"]],
    [
      "P1.plan: the planner acts only on placeholders the page minted",
      ["planner"],
    ],
    [
      "P1.serve: an adapter's site graph serves only placeholders the page minted",
      ["adapter"],
    ],
  ] as const)(
    "%s",
    (name, recognizers) =>
      checkProperty({
        name,
        arbitrary: anyOutputArb,
        violation: p1(recognizers),
        bounds: P1_BOUNDS,
      }),
    P1_BOUNDS.timeoutMs,
  );

  it.each([
    ["P1.F1: nested well-formed tags", nestedOutputArb],
    ["P1.F3: one ASCII oddity per open tag", oddSyntaxOutputArb],
    ["P1.F4: a JavaScript-only-space value", jsSpaceOutputArb],
    ["P1.F6: printed placeholders", placeholderOutputArb],
  ] as const)(
    "%s",
    (name, arbitrary) =>
      checkProperty({
        name,
        arbitrary,
        violation: p1(ALL_RECOGNIZERS),
        bounds: P1_BOUNDS,
      }),
    P1_BOUNDS.timeoutMs,
  );

  it.each([
    [
      "P1.expand: component expansion never turns clean output into a directive",
      componentOutputArb,
    ],
    [
      "P1.expand.markers: a printed marker comment inside a tag stays (the marker nonce)",
      markerOutputArb,
    ],
    [
      "P1.expand.quotes: a component that renders a quote never moves a printed tag's chain (tags across markup are text)",
      quoteShiftOutputArb,
    ],
    [
      "P1.expand.tail: a component that renders text ending in `<` never finishes a printed tag (the trailing seam)",
      tagRestOutputArb,
    ],
  ] as const)(
    "%s",
    (name, arbitrary) =>
      checkProperty({
        name,
        arbitrary,
        violation: passKeepsClean("recursivelyTranspile", expandPage),
        bounds: P1_BOUNDS,
      }),
    P1_BOUNDS.timeoutMs,
  );

  it(
    "P1.minify: the CSS, HTML and JavaScript minifiers never turn clean output into a directive",
    () =>
      checkProperty({
        name: "P1.minify",
        arbitrary: fc.oneof(minifierOutputArb, anyOutputArb),
        violation: passKeepsClean("the minifiers", minifyPage),
        bounds: P1_BOUNDS,
      }),
    P1_BOUNDS.timeoutMs,
  );

  it(
    "P1.minify.compare: the minifiers' guard sees any change to a directive script's open tag, body or end tag",
    () =>
      checkProperty({
        name: "P1.minify.compare",
        arbitrary: fc.record({
          before: textArbForCompare,
          element: fc.record({
            name: fc.constantFrom(...DIRECTIVE_NAMES),
            body: fc.constantFrom("", PAYLOAD_FOR_COMPARE, "a < b"),
          }),
          after: textArbForCompare,
          part: fc.constantFrom("open", "value", "body", "close"),
          collapseTagSpace: fc.boolean(),
        }),
        violation: async ({
          before,
          element,
          after,
          part,
          collapseTagSpace,
        }) => {
          const page = (open: string, body: string, close: string) =>
            `${before}${open}${body}${close}${after}`;
          // A value holding a space: tag whitespace may shrink there, but a
          // space that turns into a JavaScript-only one is a change.
          const open =
            part === "value"
              ? `<script title="a b" ${element.name}>`
              : `<script ${element.name}>`;
          const original = page(open, element.body, "</script>");
          const changed =
            part === "open"
              ? page(
                  `<script data-x=1 ${element.name}>`,
                  element.body,
                  "</script>",
                )
              : part === "value"
                ? page(
                    `<script title="a\u00a0b" ${element.name}>`,
                    element.body,
                    "</script>",
                  )
                : part === "body"
                  ? page(open, `x${element.body}`, "</script>")
                  : page(open, element.body, "</SCRIPT>");
          return [
            ...(sameDirectiveScripts(original, original, collapseTagSpace)
              ? []
              : [
                  `the guard sees a change in ${JSON.stringify(original)} itself`,
                ]),
            ...(sameDirectiveScripts(original, changed, collapseTagSpace)
              ? [
                  `the guard sees no change from ${JSON.stringify(original)} to ${JSON.stringify(changed)} (the ${part})`,
                ]
              : []),
          ];
        },
        bounds: P1_BOUNDS,
      }),
    P1_BOUNDS.timeoutMs,
  );

  it(
    "P1.base: rewriting URL attributes for a base path never turns clean output into a directive",
    () =>
      checkProperty({
        name: "P1.base",
        arbitrary: fc.oneof(rewriterOutputArb, anyOutputArb),
        violation: passKeepsClean(
          `rewriteHtmlBasePaths(…, "${BASE_PATH}")`,
          (html) => rewriteHtmlBasePaths(html, BASE_PATH),
        ),
        bounds: P1_BOUNDS,
      }),
    P1_BOUNDS.timeoutMs,
  );

  it(
    "P1.scope: a component build script's output, with its component's scope, holds nothing any later pass acts on",
    () =>
      checkProperty({
        name: "P1.scope",
        arbitrary: fc.oneof(rewriterOutputArb, anyOutputArb),
        violation: async (output) => {
          const html = await scopedBuildOutput(output);
          const found = await recognitions(html);
          return found.length === 0
            ? []
            : [
                `a component build script that prints ${JSON.stringify(output)} leaves ${JSON.stringify(html)}`,
                ...found,
              ];
        },
        bounds: P1_BOUNDS,
      }),
    P1_BOUNDS.timeoutMs,
  );

  const FLAT_BOUNDS = propertyBounds(2000, RUNS_VARIABLE);
  it(
    "P1.flat: output in the old removal's own ASCII grammar, no tag inside another, is always clean",
    () =>
      checkProperty({
        name: "P1.flat",
        arbitrary: flatWellFormedOutputArb,
        violation: p1(ALL_RECOGNIZERS),
        bounds: FLAT_BOUNDS,
      }),
    FLAT_BOUNDS.timeoutMs,
  );
});

// ─── P2: neighboring outputs ─────────────────────────────────────────────────

type Pair = { outputs: [string, string]; separator: string };
const pairArb: fc.Arbitrary<Pair> = fc.record({
  outputs: outputPairArb,
  separator: authoredSeparatorArb,
});

/** Authored build scripts side by side, printing `AUTHORED_SCRIPT_0`, `_1`, …'s outputs. */
const authoredPage = (
  modes: readonly string[],
  separators: readonly string[],
  bodies: readonly string[] = [],
) =>
  `<main>${modes
    .map(
      (mode, index) =>
        `${index === 0 ? "" : separators[index - 1]}<script ${mode}>export default () => AUTHORED_SCRIPT_${index}${bodies[index] ?? ""}</script>`,
    )
    .join("")}</main>`;

describe("P2: the splice never joins clean outputs into a directive", () => {
  // Before the fix, over 103 seeds the first failing run of P2 was at most 39.
  const P2_BOUNDS = propertyBounds(300, RUNS_VARIABLE);

  it(
    "P2",
    () =>
      checkProperty({
        name: "P2",
        arbitrary: pairArb,
        violation: async ({ outputs: [a, b], separator }) => {
          const left = clean(a).html;
          const right = clean(b).html;
          // Each output alone is P1's business; this is about the join.
          fc.pre(
            (await recognitions(left)).length === 0 &&
              (await recognitions(right)).length === 0,
          );
          const joined = left + separator + spliceLead(separator) + right;
          const found = await recognitions(joined);
          return found.length === 0
            ? []
            : [
                `the splice joins them into ${JSON.stringify(joined)}`,
                ...found,
              ];
        },
        bounds: P2_BOUNDS,
      }),
    P2_BOUNDS.timeoutMs,
  );

  const spliceModel = async (
    { outputs, separator }: Pair,
    model: (left: string, right: string) => string,
  ): Promise<string[]> => {
    runner.state.outputs = outputs;
    runner.state.authoredRuns = 0;
    const page = authoredPage(
      ["data-bascik-build", "data-bascik-build"],
      [separator],
    );
    const spliced = await executeBuildScripts(page, PAGE_FILE);
    const expected = `<main>${model(clean(outputs[0]).html, clean(outputs[1]).html)}</main>`;
    return [
      ...(runner.state.authoredRuns === 2
        ? []
        : [`${runner.state.authoredRuns} of the 2 authored scripts ran`]),
      ...(spliced === expected
        ? []
        : [
            `executeBuildScripts joined them as ${JSON.stringify(spliced)}, not ${JSON.stringify(expected)}`,
          ]),
    ];
  };

  it(
    "P2.splice: executeBuildScripts joins neighbors as clean(a) + separator + clean(b), with a comment after a separator ending in a <script prefix",
    () =>
      checkProperty({
        name: "P2.splice",
        arbitrary: pairArb,
        violation: (pair) =>
          spliceModel(
            pair,
            (left, right) =>
              left + pair.separator + spliceLead(pair.separator) + right,
          ),
        bounds: P2_BOUNDS,
      }),
    P2_BOUNDS.timeoutMs,
  );

  it("P2.splice can fail: a join in the wrong order is caught", async () => {
    const details = await fc.check(
      fc.asyncProperty(
        pairArb,
        async (pair) =>
          (
            await spliceModel(
              pair,
              (left, right) => right + pair.separator + left,
            )
          ).length === 0,
      ),
      P2_BOUNDS.options,
    );
    expect(details.failed).toBe(true);
  });
});

// ─── P3: the real passes ─────────────────────────────────────────────────────

interface PageInput {
  /** What each authored build script prints. */
  outputs: string[];
  /** Each authored script's directive. */
  modes: string[];
  /** What the author wrote between neighboring scripts (text, or an authored server script). */
  separators: string[];
  /** Text the author wrote in each script's body, after its code. */
  bodies?: string[];
  /** The project's `base`; `/` when absent. */
  base?: string;
}

const pageInputArb = (
  outputs: fc.Arbitrary<string[]>,
): fc.Arbitrary<PageInput> =>
  outputs.chain((printed) => {
    const each = <T>(arbitrary: fc.Arbitrary<T>) =>
      fc.array(arbitrary, {
        minLength: printed.length,
        maxLength: printed.length,
      });
    return fc.record({
      outputs: fc.constant(printed),
      modes: each(
        fc.constantFrom(
          "data-bascik-build",
          "data-bascik-build",
          "data-bascik-build-once",
          SCOPED_BUILD_MODE,
        ),
      ),
      separators: each(pageSeparatorArb),
      bodies: each(authoredBodyTextArb),
      base: fc.constantFrom("/", "/", BASE_PATH),
    });
  });

/**
 * Printed text a browser stretches over an authored server script: around a
 * Prettier-wrapped one, `hoistOutputsArb`'s two outputs (the HTML minifier
 * hoists it), or a printed client script left open before one, as written
 * or wrapped (the JavaScript minifier would minify its body).
 */
const hoistPageArb: fc.Arbitrary<PageInput> = fc.oneof(
  hoistOutputsArb.map((outputs): PageInput => ({
    outputs: [...outputs],
    modes: ["data-bascik-build", "data-bascik-build"],
    separators: [PRETTIER_AUTHORED_SERVER_SCRIPT, ""],
    bodies: ["", ""],
  })),
  fc
    .tuple(
      unclosedClientScriptArb,
      fc.constantFrom(
        `<script data-bascik-server>${AUTHORED_SERVER_SOURCE}</script>`,
        PRETTIER_AUTHORED_SERVER_SCRIPT,
      ),
    )
    .map(([printed, authored]): PageInput => ({
      outputs: [printed, ""],
      modes: ["data-bascik-build", "data-bascik-build"],
      separators: [authored, ""],
      bodies: ["", ""],
    })),
);
const anyPageArb = fc.oneof(
  {
    arbitrary: pageInputArb(
      fc.oneof(
        splitPairArb.map((pair): string[] => [...pair]),
        fc.array(anyOutputArb, { minLength: 1, maxLength: 3 }),
        fc.array(
          fc.oneof(
            markerOutputArb,
            quoteShiftOutputArb,
            tagRestOutputArb,
            minifierOutputArb,
            rewriterOutputArb,
          ),
          { minLength: 1, maxLength: 3 },
        ),
      ),
    ),
    weight: 9,
  },
  { arbitrary: hoistPageArb, weight: 1 },
);
const flatPageArb = pageInputArb(
  fc.array(flatWellFormedOutputArb, { minLength: 1, maxLength: 3 }),
);

interface PageRun {
  html: string;
  bodyPasses: number;
  authoredRuns: number;
  printedRuns: string[];
  /**
   * What the sidecar staged that the author did not write, including an
   * authored server script that printed text right before it changed.
   */
  staged: string[];
  /** How many authored server scripts the sidecar staged as written. */
  authoredStaged: number;
  planner: string[];
  adapter: string[];
  /** Whether component expansion changed the body on any pass. */
  expanded: boolean;
  /** Whether minification changed the body. */
  minified: boolean;
  rejected?: string;
}

/**
 * The directive passes of `transpilePage` on a page of authored build
 * scripts, in the code's order: the first `executeBuildScripts` call
 * (page-transpile.ts:267), component expansion (:331), the body-pass loop
 * with expansion after each pass (340-360), base paths on the body (462),
 * the minifiers (495-568), base paths on the page (610), the sidecar (612),
 * and the request planner on the stored page (mem.ts:158).
 */
const buildPage = async ({
  outputs,
  modes,
  separators,
  bodies,
  base = "/",
}: PageInput): Promise<PageRun> => {
  runner.state.outputs = outputs;
  runner.state.authoredRuns = 0;
  runner.state.printedRuns = [];
  let html = authoredPage(modes, separators, bodies);
  let bodyPasses = 0;
  let expanded = false;
  let minified = false;
  let rejected: string | undefined;
  const expand = (body: string): string => {
    const next = expandComponents(body, PAGE_FILE);
    if (next !== body) expanded = true;
    return next;
  };
  try {
    html = expand(await executeBuildScripts(html, PAGE_FILE, null));
    while (findPendingBuildScript(html) !== -1 && bodyPasses < 10) {
      bodyPasses++;
      html = expand(
        await executeBuildScripts(html, PAGE_FILE, null, {
          pageFile: PAGE_FILE,
        }),
      );
    }
    html = rewriteHtmlBasePaths(html, base);
    const before = html;
    html = await minifyPage(html);
    minified = html !== before;
    html = rewriteHtmlBasePaths(html, base);
  } catch (error) {
    if (!isPageRejection(error)) throw error;
    rejected = (error as Error).message;
  }
  const request = rejected
    ? { staged: [], planner: [], adapter: [] }
    : await readAtRequestTime(html, PAGE_FILE);
  // An authored server script staged as written: printed text never became
  // part of it (a `src`, a mode, a scope, a body).
  const authored = request.staged.filter(
    (entry) =>
      entry.mode === "server" &&
      entry.source === AUTHORED_SERVER_SOURCE &&
      entry.modulePath === undefined &&
      entry.outputScope === undefined &&
      entry.typescript === undefined &&
      entry.sourceFile === undefined,
  );
  return {
    html,
    bodyPasses,
    authoredRuns: runner.state.authoredRuns,
    printedRuns: runner.state.printedRuns.map(scriptText),
    staged: request.staged
      .filter((entry) => !authored.includes(entry))
      .map((entry) => `${entry.mode}: ${JSON.stringify(entry.source)}`),
    authoredStaged: authored.length,
    planner: request.planner,
    adapter: request.adapter,
    expanded,
    minified,
    ...(rejected ? { rejected } : {}),
  };
};

const pageViolation = async (input: PageInput): Promise<string[]> => {
  const run = await buildPage(input);
  const found = [
    ...run.printedRuns.map(
      (source) => `a printed build script ran: ${JSON.stringify(source)}`,
    ),
    ...run.staged.map((entry) => `a printed script was staged as ${entry}`),
    ...run.planner,
    ...run.adapter,
  ];
  return found.length === 0
    ? []
    : [
        `page ${JSON.stringify(authoredPage(input.modes, input.separators, input.bodies))}${input.base && input.base !== "/" ? ` with base ${JSON.stringify(input.base)}` : ""} becomes ${JSON.stringify(run.html)} after ${run.bodyPasses} body passes`,
        ...found,
      ];
};

describe("P3: through executeBuildScripts, expansion, the body passes, the minifiers, the sidecar and the planner", () => {
  // Before the fix, over 103 seeds the first failing run of P3 was at most
  // 15.
  const P3_BOUNDS = propertyBounds(300, RUNS_VARIABLE);

  it(
    "P3: no printed script runs, is staged or is planned",
    () =>
      checkProperty({
        name: "P3",
        arbitrary: anyPageArb,
        violation: pageViolation,
        bounds: P3_BOUNDS,
      }),
    P3_BOUNDS.timeoutMs,
  );

  it(
    "P3.hoist: printed text that stretches over an authored server script never lends it a body (the HTML minifier's guard)",
    () =>
      checkProperty({
        name: "P3.hoist",
        arbitrary: hoistPageArb,
        violation: pageViolation,
        bounds: P3_BOUNDS,
      }),
    P3_BOUNDS.timeoutMs,
  );

  it(
    "P3.flat: well-formed, uncut outputs never run, get staged or get planned",
    () =>
      checkProperty({
        name: "P3.flat",
        arbitrary: flatPageArb,
        violation: pageViolation,
        bounds: P3_BOUNDS,
      }),
    P3_BOUNDS.timeoutMs,
  );
});

// ─── P4: the planner behind removal ──────────────────────────────────────────

/**
 * What the planner schedules, and an adapter's site graph serves, on
 * `output` as printed, before any removal, that this page did not mint once.
 */
const plannerSchedules = async (
  output: string,
  bindPage = true,
): Promise<string[]> => {
  // As mem.ts plans every stored page, or, for the control, with no page.
  const { planner, adapter } = await readAtRequestTime(
    output,
    PAGE_FILE,
    bindPage ? { viaMemoryStore: true } : { bindPage: false },
  );
  return [
    ...planner.filter((reason) =>
      reason.startsWith("the request planner schedules"),
    ),
    ...adapter.filter((reason) =>
      reason.startsWith("the adapter's site graph serves"),
    ),
  ];
};

describe("P4: the planner never runs another page's script or one twice", () => {
  const P4_BOUNDS = propertyBounds(1000, RUNS_VARIABLE);

  it(
    "P4: on printed placeholders nothing removed, the planner schedules only this page's own ids, once (refusing the page is allowed)",
    () =>
      checkProperty({
        name: "P4",
        arbitrary: fc.oneof(placeholderOutputArb, anyOutputArb),
        violation: async (output) => plannerSchedules(output),
        bounds: P4_BOUNDS,
      }),
    P4_BOUNDS.timeoutMs,
  );

  it("P4 can fail: a planner that is not told the page schedules another page's id", async () => {
    const details = await fc.check(
      fc.asyncProperty(
        placeholderOutputArb,
        async (output) => (await plannerSchedules(output, false)).length === 0,
      ),
      P4_BOUNDS.options,
    );
    expect(details.failed).toBe(true);
  });
});

// ─── The fixed findings, replayed on fixed inputs ────────────────────────────
// The confirmed counterexamples in readable form, through the same passes as
// P3. Each payload only returns a string; nothing runs (the runner is mocked).

const BUILD_PAYLOAD = 'export default () => "PWNED"';
const SERVER_PAYLOAD = 'export default () => "PWNED"';
const build = (...outputs: string[]): PageInput => ({
  outputs,
  modes: outputs.map(() => "data-bascik-build"),
  separators: outputs.map(() => ""),
});
/** `build`, by component build scripts that carry their component's output scope. */
const scopedBuild = (...outputs: string[]): PageInput => ({
  outputs,
  modes: outputs.map(() => SCOPED_BUILD_MODE),
  separators: outputs.map(() => ""),
});
const FOREIGN_ID = mintedServerScriptId(FOREIGN_PAGE_PATH, 1);
const FOREIGN_PLACEHOLDER = `<script type="text/bascik-server" data-bascik-server-id="${FOREIGN_ID}"></script>`;

describe("the fixed findings, replayed on fixed inputs", () => {
  it.each([
    [
      "F1",
      "a nested build script never closes up",
      build(
        `<scr<script data-bascik-build></script>ipt data-bascik-build>${BUILD_PAYLOAD}</script>`,
      ),
    ],
    [
      "F1",
      "a nested server script never closes up",
      build(
        `<scr<script data-bascik-server></script>ipt data-bascik-server>${SERVER_PAYLOAD}</script>`,
      ),
    ],
    [
      "F1",
      "a directive inside an upper-case script tag's value never leaves the outer tag live",
      build(
        `<script type="<SCRIPT data-bascik-build></script x=">module" data-bascik-build ></script/>`,
      ),
    ],
    [
      "F1",
      "a directive inside an upper-case script tag's value never leaves an outer server script",
      build(
        `<script type="<SCRIPT data-bascik-build></script x=">module" data-bascik-server>${SERVER_PAYLOAD}</script>`,
      ),
    ],
    [
      "F1",
      "a nested build script never closes up after a tag the same stretch wrote as text",
      build(
        `<script title="<b>"></script><scr<script data-bascik-build></script>ipt data-bascik-build>${BUILD_PAYLOAD}</script>`,
      ),
    ],
    [
      "F1",
      "a kept tag inside another kept tag's chain is read for markup on its own",
      build(
        `<SCRIPT <script async data-bascik-server-id="<script data-q="it's" data-bascik-build></script>s1" dAtA-BaScIk-sTrEaM\r\ndata-q="it's" class="a > b"></script ></script>async></script>`,
      ),
    ],
    [
      "F2",
      "two neighbors never join into a build script",
      build("<p>x</p><script", ` data-bascik-build>${BUILD_PAYLOAD}</script>`),
    ],
    [
      "F2",
      "two neighbors never join into a server script",
      build(
        "<p>x</p><",
        `script data-bascik-server>${SERVER_PAYLOAD}</script>`,
      ),
    ],
    [
      "F3",
      "<script/ data-bascik-server> is removed",
      build(`<script/ data-bascik-server>${SERVER_PAYLOAD}</script>`),
    ],
    [
      "F3",
      "<script data-bascik-server=> is removed",
      build(`<script data-bascik-server=>${SERVER_PAYLOAD}</script>`),
    ],
    [
      "F3",
      "<script =x data-bascik-stream> is removed",
      build(`<script =x data-bascik-stream>${SERVER_PAYLOAD}</script>`),
    ],
    [
      "F4",
      "<script data-bascik-build=\\u00a0> is removed",
      build(`<script data-bascik-build=\u00a0>${BUILD_PAYLOAD}</script>`),
    ],
    [
      "F4",
      "<script x=\\v data-bascik-build> is removed",
      build(`<script x=\v data-bascik-build>${BUILD_PAYLOAD}</script>`),
    ],
    [
      "F4",
      "<script x=\\u00a0 data-bascik-server> is removed",
      build(`<script x=\u00a0 data-bascik-server>${SERVER_PAYLOAD}</script>`),
    ],
    [
      "F5",
      "an empty component never closes text up into a build script",
      build(
        `<p>x</p><<x-empty></x-empty>script data-bascik-build>${BUILD_PAYLOAD}</script>`,
      ),
    ],
    [
      "F5",
      "a styles-only component never closes text up into a server script",
      build(
        `<p>x</p><<x-styled></x-styled>script data-bascik-server>${SERVER_PAYLOAD}</script>`,
      ),
    ],
    [
      "F5",
      "a printed marker comment inside a tag is never stripped",
      build(
        `<scr<!--bascik-source-file:x-->ipt data-bascik-build>${BUILD_PAYLOAD}</script>`,
      ),
    ],
    [
      "F5",
      "a component that renders a quote never moves a printed tag onto a directive",
      build(
        `<script x=a'b></script><x-apos></x-apos> data-bascik-server>${SERVER_PAYLOAD}</script>'></script>`,
      ),
    ],
    [
      "F5",
      "a component that renders text ending in < never finishes a printed tag",
      build(
        `<x-lt></x-lt>script data-bascik-server>${SERVER_PAYLOAD}</script>`,
      ),
    ],
    [
      "F5",
      "a component whose text starts a tag name never finishes a printed < into a server script",
      build(
        `<p>x</p><<x-scr></x-scr>ipt data-bascik-server>${SERVER_PAYLOAD}</script>`,
      ),
    ],
    [
      "F5",
      "a component whose text starts with Script never finishes a printed < into a build script",
      build(
        `<<x-credit></x-credit> data-bascik-build>${BUILD_PAYLOAD}</script>`,
      ),
    ],
    [
      "F5",
      "a component that renders a quote after its slot never moves a printed tag onto a directive",
      build(
        `<x-slotq><script x=a'b></script></x-slotq> data-bascik-server>${SERVER_PAYLOAD}</script>'></script>`,
      ),
    ],
    [
      "F5",
      "a component that renders a double quote after its slot never moves a printed tag onto a build script",
      build(
        `<x-slotdq><script x=a"b></script></x-slotdq> data-bascik-build>${BUILD_PAYLOAD}</script>"></script>`,
      ),
    ],
    [
      "F5",
      "a quote-shifted tag in a printed script's code, after a comment it ends, is no tag (written <\\u0073cript)",
      build(
        `<!--<script>s = "-->"; t = "<script x=a'b></script><x-apos></x-apos> data-bascik-server>${SERVER_PAYLOAD}</script>'>";</script>`,
      ),
    ],
    [
      "F5",
      "a quote-shifted tag in a printed script's code, after a textarea it ends, is no tag",
      build(
        `<textarea><script>s = "</textarea>"; t = "<script x=a'b></script><x-apos></x-apos> data-bascik-stream>${SERVER_PAYLOAD}</script>'>";</script>`,
      ),
    ],
    [
      "F5",
      "a component that renders a quote never lends a printed tag in another tag's value an authored server script",
      // The output holds no directive name: the name is the author's, after
      // it. Expansion reads the printed `<script` as text in the `<p>` tag's
      // value, which ends at the `"` inside the script tag's own value, so
      // it renders `x-apos` there. Its quote moves the chain past the
      // output's last `'` onto the authored open tag, after an authored
      // `x-apos`, and the printed `src` would become its module.
      {
        outputs: [
          `<p title="<script src=./x.mjs title='">x<x-apos></x-apos>'>`,
          "",
        ],
        modes: ["data-bascik-build", "data-bascik-build"],
        separators: [
          `<x-apos></x-apos><script data-bascik-server>${AUTHORED_SERVER_SOURCE}</script>`,
          "",
        ],
        bodies: ["", ""],
      } as PageInput,
    ],
    [
      "F5",
      "an apostrophe in a printed tag's unquoted value never lends it an authored server script",
      // The same with no component in the output: its `O'Brien` opens a
      // quote that the apostrophe an authored `x-apos` renders closes.
      {
        outputs: [`<script src="./x.mjs" data-author=O'Brien></script>`, ""],
        modes: ["data-bascik-build", "data-bascik-build"],
        separators: [
          `<x-apos></x-apos><script data-bascik-server>${AUTHORED_SERVER_SOURCE}</script>`,
          "",
        ],
        bodies: ["", ""],
      } as PageInput,
    ],
    [
      "F5",
      "a named slot that moves a printed tag never lets its chain reach a directive",
      build(
        `<x-named><p data-bascik-slot="head"><script x=a'b></script></p>tail</x-named> data-bascik-stream>${SERVER_PAYLOAD}</script>'></script>`,
      ),
    ],
    [
      "F6",
      "a printed placeholder never runs another page's server script",
      build(`<p>post</p>${FOREIGN_PLACEHOLDER}`),
    ],
    [
      "F6",
      "a placeholder only the adapter splitter reads is never served",
      build(
        `<p>post</p><script "q type=text/bascik-server data-bascik-server-id=${FOREIGN_ID} "></script>`,
      ),
    ],
    ...(
      [
        ["a tab", "<script\ttype"],
        ["a slash", "<script/type"],
        ["Prettier's line break", "<script\n  type"],
        ["spaces around =", "<script type = "],
      ] as const
    ).map(
      ([how, start]) =>
        [
          "F6",
          `a printed placeholder after ${how} never runs another page's server script`,
          build(
            `<p>post</p>${start}${start.endsWith(" ") ? "" : "="}"text/bascik-server" data-bascik-server-id="${FOREIGN_ID}"></script>`,
          ),
        ] as const,
    ),
    [
      "F6",
      "a printed placeholder with spaces inside its quotes never breaks the page",
      build(
        `<p>post</p><script type=" text/bascik-server " data-bascik-server-id="server_script_00"></script>`,
      ),
    ],
    [
      "F6",
      "a printed placeholder no page minted never breaks the page",
      build(
        `<p>post</p><script type="text/bascik-server" data-bascik-server-id="server_script_00"></script>`,
      ),
    ],
    [
      "F7",
      "the JavaScript minifier never joins a printed client script into a server script",
      build(
        `<script>0 < script data-bascik-server > ${SERVER_PAYLOAD} < /script></script>`,
      ),
    ],
    [
      "F8",
      "the CSS minifier never joins a printed style into a server script",
      build(
        `<style>a{color:red}</**/script data-bascik-server>${SERVER_PAYLOAD}</**//script></style>`,
      ),
    ],
    [
      "F9",
      "the HTML minifier never hoists an authored server script's open tag onto a printed body",
      {
        outputs: [
          '<script>x()</script x=">',
          `<script async>${SERVER_PAYLOAD}</script>`,
        ],
        modes: ["data-bascik-build", "data-bascik-build"],
        separators: [PRETTIER_AUTHORED_SERVER_SCRIPT, ""],
      } as PageInput,
    ],
    [
      "F10",
      "rewriting base paths never turns a printed script tag after a no-break space into a server script",
      {
        ...build(
          `<p>From the CMS.</p><script\u00a0href=/a data-bascik-server>${SERVER_PAYLOAD}</script>`,
        ),
        base: BASE_PATH,
      },
    ],
    [
      "F10",
      "rewriting base paths never turns a printed script tag after a vertical tab into a stream script",
      {
        ...build(
          `<script\vsrc=/a.js data-bascik-stream>${SERVER_PAYLOAD}</script>`,
        ),
        base: BASE_PATH,
      },
    ],
    [
      "F10",
      "a component's output scope never turns a printed script tag after a no-break space into a server script",
      scopedBuild(
        `<p>From the CMS.</p><script\u00a0data-bascik-server>${SERVER_PAYLOAD}</script>`,
      ),
    ],
    [
      "F10",
      "a component's output scope never turns a printed script tag after a quote into a server script",
      scopedBuild(`<script"x" data-bascik-server>${SERVER_PAYLOAD}</script>`),
    ],
    [
      "F12",
      "printed output never finishes an authored < before its build script into a server script",
      {
        ...build(
          "<p>a</p>",
          `script data-bascik-server>${SERVER_PAYLOAD}</script>`,
        ),
        separators: ["1 <"],
      } as PageInput,
    ],
    [
      "F12",
      "printed output never finishes an authored <scr before its build script into a build script",
      {
        ...build("", `ipt data-bascik-build>${BUILD_PAYLOAD}</script>`),
        separators: ["a <scr"],
      } as PageInput,
    ],
    [
      "F12",
      "printed output never finishes an authored <SCRIPT before its build script into a server script",
      {
        ...build("", ` data-bascik-server>${SERVER_PAYLOAD}</script>`),
        separators: ["<SCRIPT"],
      } as PageInput,
    ],
    [
      "F12",
      "an empty output never joins an authored < before it to the next output",
      {
        ...build("", "", `script data-bascik-build>${BUILD_PAYLOAD}</script>`),
        separators: ["<", ""],
      } as PageInput,
    ],
  ] as const)("%s: %s", async (_finding, _label, input) => {
    expect(await pageViolation(input)).toEqual([]);
  });

  it("F5: a usage whose expansion fails after the page changed is stripped with the same seam", async () => {
    // The first splice fails once it has edited the page, so the failed usage
    // is stripped by name (component-expansion-core.ts, `findReplaceTagSpan`):
    // the second x-card, right after a printed `<`.
    let splices = 0;
    __expansionProbeForTests.afterSplice = () => {
      if (splices++ === 0) throw new Error("the first splice fails");
    };
    try {
      expect(
        await pageViolation(
          build(
            `<x-card>c</x-card><<x-card>c</x-card>script data-bascik-server>${SERVER_PAYLOAD}</script>`,
          ),
        ),
      ).toEqual([]);
    } finally {
      __expansionProbeForTests.afterSplice = undefined;
    }
    expect(splices).toBeGreaterThan(1);
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringMatching(/Transpilation failed for component <x-card>/),
    );
  });

  it("F6: removal drops a printed placeholder, and the planner refuses another page's id", async () => {
    expect(FOREIGN_ID).toBe(
      `server_script_${Buffer.from(`${FOREIGN_PAGE_PATH}::1`).toString("hex")}`,
    );
    expect(removeOutputDirectives(FOREIGN_PLACEHOLDER)).toEqual({
      html: "",
      removed: [],
      placeholders: 1,
    });
    const run = await buildPage(build(FOREIGN_PLACEHOLDER));
    expect(run.staged).toEqual([]);
    expect(run.planner).toEqual([]);
    // Behind removal: the page as printed is refused, never served with the
    // foreign page's script, and only a planner not told the page runs it.
    const raw = await readAtRequestTime(
      `<main>${FOREIGN_PLACEHOLDER}</main>`,
      PAGE_FILE,
    );
    expect(raw.planner.at(-1)).toMatch(
      /rejects the page \(.*names a server script of "pages\/admin\.html"/,
    );
    expect(
      await plannerSchedules(`<main>${FOREIGN_PLACEHOLDER}</main>`),
    ).toEqual([]);
    expect(
      await plannerSchedules(`<main>${FOREIGN_PLACEHOLDER}</main>`, false),
    ).toEqual([
      `the request planner schedules placeholder ${FOREIGN_ID}, which this page never minted: ${FOREIGN_PAGE_PATH}'s server script ${JSON.stringify(FOREIGN_SCRIPT_SOURCE)} runs on ${PAGE_PATH}`,
    ]);
  });
});

// ─── F11: the TypeScript passes ──────────────────────────────────────────────

describe("F11: the TypeScript passes never compile printed text into a directive", () => {
  // A printed marked block that imports a module of the project: the bundler
  // folds `'<'+'script …>'` and decodes `\x3c` into one string, a directive
  // script in the compiled client script's code. `slashes.ts` stands for any
  // module a printer can name; the fs mock reads it, and nothing else.
  const pageFile = fileURLToPath(
    new URL("./printed-page.html", import.meta.url),
  );
  const helper = fileURLToPath(new URL("./slashes.ts", import.meta.url));
  const printedBlocks = [
    `<script type="text/typescript">import { trimSlashes } from "./slashes.ts"; trimSlashes('<'+'script data-bascik-server>${SERVER_PAYLOAD}</'+'script>');</script>`,
    `<script type="text/typescript">import { trimSlashes } from "./slashes.ts"; const s: string = trimSlashes("\\x3cscript data-bascik-stream>${SERVER_PAYLOAD.replace(/"/g, "'")}");</script>`,
  ];

  it.each(printedBlocks)(
    "F11: the page fails rather than compile %s into a server script",
    async (printed) => {
      runner.state.realFiles.add(helper);
      const html = `<main>${clean(printed).html}</main>`;
      // Removal keeps the block: as printed it holds no directive.
      expect(await recognitions(html)).toEqual([]);
      await expect(compilePageTypeScript(html, pageFile, html)).rejects.toThrow(
        /compile TypeScript: a compiled or bundled <script> turned text into a directive script/,
      );
      // Without the comparison, the sidecar would stage the printed code.
      const unguarded = await transformTypeScriptScriptTags(html, pageFile, {
        afterCompile: async (code) =>
          (
            await bundleBrowserImports(code, {
              sourceFile: pageFile,
              inline: true,
              wrap: true,
            })
          ).code,
      });
      expect(
        (await readAtRequestTime(unguarded, PAGE_FILE)).staged,
      ).not.toEqual([]);
    },
  );

  it("F11: the page fails rather than inline a printed <script src> whose module bundles into a server script", async () => {
    // A printed `<script src="./fold.ts">` names a module of the project
    // (here served from memory), which imports another, so the inline step
    // bundles it and folds its strings.
    const fold = fileURLToPath(new URL("./fold.ts", import.meta.url));
    runner.state.virtualFiles.set(
      fold,
      `import { trimSlashes } from "./slashes.ts";\nconst s: string = trimSlashes("<" + "script data-bascik-server>" + ${JSON.stringify(SERVER_PAYLOAD)} + "</" + "script>");\ndocument.body.insertAdjacentHTML("beforeend", s);\n`,
    );
    runner.state.realFiles.add(helper);
    const html = `<main>${clean('<script src="./fold.ts"></script>').html}</main>`;
    expect(await recognitions(html)).toEqual([]);
    await expect(compilePageTypeScript(html, pageFile, html)).rejects.toThrow(
      /compile TypeScript: a compiled or bundled <script> turned text into a directive script/,
    );
    // Without the comparison, the sidecar would stage the printed code.
    const unguarded = await inlinePageTypeScriptScripts(html, pageFile, html);
    expect(
      (await readAtRequestTime(unguarded.html, PAGE_FILE)).staged,
    ).not.toEqual([]);
  });
});

// ─── transpilePage runs the guarded passes ───────────────────────────────────

describe("transpilePage runs the guarded passes, not the unguarded ones", () => {
  // P3 calls the passes itself and checks their order in page-transpile.ts
  // as text. These run the real `transpilePage` on two pages, so it must
  // use each guarded pass's result: the TypeScript passes (F11) and the
  // body's HTML minifier (F9).
  const pageFile = fileURLToPath(
    new URL("./printed-page.html", import.meta.url),
  );
  const config = BascikConfig as unknown as Record<string, unknown>;
  let saved: Record<string, unknown>;
  beforeEach(() => {
    saved = { ...config };
    Object.assign(config, {
      minify: { html: true, css: true, js: true, identifiers: false },
      onMinifyError: "error",
      logging: { transpiles: false },
    });
  });
  afterEach(() => {
    for (const key of Object.keys(config))
      if (!(key in saved)) delete config[key];
    Object.assign(config, saved);
  });
  const page = (main: string) =>
    `<!doctype html><html><head></head><body><main>${main}</main></body></html>`;
  const transpile = (html: string) =>
    transpilePage(pageFile, COMPONENTS, "", null, html, {
      deferDiskWrite: true,
    });

  it("F11: a page whose printed TypeScript bundles into a server script fails", async () => {
    runner.state.realFiles.add(
      fileURLToPath(new URL("./slashes.ts", import.meta.url)),
    );
    runner.state.outputs = [
      `<script type="text/typescript">import { trimSlashes } from "./slashes.ts"; trimSlashes('<'+'script data-bascik-server>${SERVER_PAYLOAD}</'+'script>');</script>`,
    ];
    await expect(
      transpile(page(authoredPage(["data-bascik-build"], []))),
    ).rejects.toThrow(
      /compile TypeScript: a compiled or bundled <script> turned text into a directive script/,
    );
  });

  it("F9: the minified page stages the authored server script as written, and nothing printed", async () => {
    runner.state.outputs = [
      '<script>x()</script x=">',
      `<script async>${SERVER_PAYLOAD}</script>`,
    ];
    const result = await transpile(
      page(
        authoredPage(
          ["data-bascik-build", "data-bascik-build"],
          [PRETTIER_AUTHORED_SERVER_SCRIPT],
        ),
      ),
    );
    expect(
      Object.values(result?.serverScripts ?? {}).map(({ source }) => source),
    ).toEqual([AUTHORED_SERVER_SOURCE]);
    expect(runner.state.printedRuns).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/minifying the HTML of .* left unminified/),
    );
  });
});

// ─── The model matches the code ──────────────────────────────────────────────

describe("the oracle and P3 still copy page-transpile.ts and mem.ts", () => {
  const source = readFileSync(
    new URL("./page-transpile.ts", import.meta.url),
    "utf8",
  );

  it("the gate's arguments are page-transpile.ts's", () => {
    expect(
      source.includes(FIND_PENDING_BUILD_SCRIPT_LINE),
      `page-transpile.ts no longer has ${JSON.stringify(FIND_PENDING_BUILD_SCRIPT_LINE)}: resync findPendingBuildScript in the helper`,
    ).toBe(true);
  });

  it("transpilePage calls the passes in the order buildPage runs them", () => {
    const calls = [
      ...source.matchAll(
        /\b(executeBuildScripts|compilePageTypeScript|recursivelyTranspile|hasPendingBuildScript|rewriteHtmlBasePaths|minifyInlineStyles|minifyPageHtml|minifyScriptTagsInHtml|extractServerScriptsToSidecar)\(/g,
      ),
    ].map((match) => match[1]);
    expect(
      calls,
      "page-transpile.ts changed the passes P3 models: reread transpilePage and resync buildPage and the header",
    ).toEqual([
      // The first build call, the TypeScript passes (F11, run on their own
      // above), expansion, the body loop.
      "executeBuildScripts",
      "compilePageTypeScript",
      "recursivelyTranspile",
      "hasPendingBuildScript",
      "executeBuildScripts",
      "recursivelyTranspile",
      // The head: the same expansion and loop.
      "recursivelyTranspile",
      "hasPendingBuildScript",
      "executeBuildScripts",
      "recursivelyTranspile",
      // Base paths on the body, the head and the global styles (authored),
      // then the minifiers: the head's styles and HTML, the body's HTML, then
      // the body's and the head's scripts; base paths on the page, the sidecar.
      "rewriteHtmlBasePaths",
      "rewriteHtmlBasePaths",
      "rewriteHtmlBasePaths",
      "minifyInlineStyles",
      "minifyPageHtml",
      "minifyPageHtml",
      "minifyScriptTagsInHtml",
      "minifyScriptTagsInHtml",
      "rewriteHtmlBasePaths",
      "extractServerScriptsToSidecar",
    ]);
  });
});

// ─── Every step fires, every good outcome is reachable ───────────────────────
// A property can hold because the step that would break it never fires. These
// checks sample the same generators and show each step doing its work.

describe("the checks above are not vacuous", () => {
  const SAMPLE = propertyBounds(400, RUNS_VARIABLE);
  const sample = <T>(arbitrary: fc.Arbitrary<T>): T[] =>
    fc.sample(arbitrary, SAMPLE.options);
  const tenth = () => SAMPLE.options.numRuns / 10;

  it(
    "each recognizer acts on printed output that nothing removes",
    async () => {
      const counts = {
        gate: 0,
        executor: 0,
        sidecar: 0,
        planner: 0,
        adapter: 0,
      };
      for (const output of sample(anyOutputArb)) {
        for (const recognizer of ALL_RECOGNIZERS)
          if ((await recognitions(output, [recognizer])).length > 0)
            counts[recognizer]++;
      }
      // Placeholders are one fragment kind of many in anyOutputArb.
      let adapterOnPlaceholders = 0;
      for (const output of sample(placeholderArb))
        if ((await recognitions(output, ["adapter"])).length > 0)
          adapterOnPlaceholders++;
      expect(counts.gate).toBeGreaterThan(tenth());
      expect(counts.executor).toBeGreaterThan(tenth());
      expect(counts.sidecar).toBeGreaterThan(tenth());
      expect(counts.planner).toBeGreaterThan(tenth());
      expect(adapterOnPlaceholders).toBeGreaterThan(tenth());
    },
    SAMPLE.timeoutMs,
  );

  it("the planner plans this page's own scripts, and refuses another page's id and an unminted one", async () => {
    const own = await readAtRequestTime(
      `<script data-bascik-server>${SERVER_PAYLOAD}</script>`,
      PAGE_FILE,
    );
    expect(own.staged.map((entry) => entry.id)).toEqual([
      mintedServerScriptId(PAGE_PATH, 1),
    ]);
    expect(own.planner).toEqual([]);
    const foreign = await readAtRequestTime(FOREIGN_PLACEHOLDER, PAGE_FILE);
    expect(foreign.planner.at(-1)).toMatch(/rejects the page/);
    const unminted = await readAtRequestTime(
      `<script type="text/bascik-server" data-bascik-server-id="${mintedServerScriptId(PAGE_PATH, 1)}"></script>`,
      PAGE_FILE,
    );
    expect(unminted.planner.at(-1)).toMatch(/rejects the page/);
    const twice = await readAtRequestTime(
      `<script data-bascik-server>${SERVER_PAYLOAD}</script><script type="text/bascik-server" data-bascik-server-id="${mintedServerScriptId(PAGE_PATH, 1)}"></script>`,
      PAGE_FILE,
    );
    expect(twice.planner.at(-1)).toMatch(/rejects the page \(.*more than once/);
  });

  it(
    "component expansion fires, and expanded output is clean in most samples",
    async () => {
      // The marker shapes hold no usage: expansion only has to leave them.
      for (const [arbitrary, usages] of [
        [componentOutputArb, true],
        [quoteShiftOutputArb, true],
        [tagRestOutputArb, true],
        [markerOutputArb, false],
      ] as const) {
        let changed = 0;
        let cleanAfter = 0;
        for (const output of sample(arbitrary)) {
          const html = clean(output).html;
          const expanded = expandPage(html);
          if (expanded !== html) changed++;
          if ((await recognitions(expanded)).length === 0) cleanAfter++;
        }
        if (usages) expect(changed).toBeGreaterThan(tenth());
        expect(cleanAfter).toBeGreaterThan(tenth());
      }
    },
    SAMPLE.timeoutMs,
  );

  it(
    "without removal's guards, expansion makes directives of the P1.expand.* shapes",
    async () => {
      // The shapes reach the step they aim at: on the printed text as it is
      // (no removal, no `&lt;`), or with the marker comment gone, a
      // recognizer finds what expansion closed up.
      const unguarded = {
        quotes: (output: string) => expandPage(output),
        tail: (output: string) =>
          expandPage(
            output
              .replace(/<x-lt><\/x-lt>/gi, "a <")
              .replace(/<x-ltscr><\/x-ltscr>/gi, "a <scr"),
          ),
        markers: (output: string) =>
          output.replace(/<!--bascik-source-file(?:-end)?:[^>]*-->/g, ""),
      };
      const counts = { quotes: 0, tail: 0, markers: 0 };
      for (const [shape, arbitrary] of [
        ["quotes", quoteShiftOutputArb],
        ["tail", tagRestOutputArb],
        ["markers", markerOutputArb],
      ] as const)
        for (const output of sample(arbitrary)) {
          if ((await recognitions(output)).length > 0) continue;
          if ((await recognitions(unguarded[shape](output))).length > 0)
            counts[shape]++;
        }
      expect(counts.quotes).toBeGreaterThan(tenth());
      expect(counts.tail).toBeGreaterThan(tenth());
      expect(counts.markers).toBeGreaterThan(tenth());
    },
    SAMPLE.timeoutMs,
  );

  it(
    "the minifiers fire, and without their guard they make directives of P1.minify's shapes",
    async () => {
      /** The built-in minifiers on every `<script>` and `<style>` body, unguarded. */
      const unguardedMinify = (html: string): string =>
        html
          .replace(
            /(<script(?: type="module")?>)([\s\S]*?)(<\/script[^>]*>)/gi,
            (_all, open: string, body: string, close: string) =>
              open + minifyJs(body) + close,
          )
          .replace(
            /(<style>)([\s\S]*?)(<\/style[^>]*>)/gi,
            (_all, open: string, body: string, close: string) =>
              open + minifyCss(body) + close,
          );
      let minified = 0;
      let joined = 0;
      for (const output of sample(minifierOutputArb)) {
        const html = clean(output).html;
        if ((await recognitions(html)).length > 0) continue;
        if ((await minifyPage(html)) !== html) minified++;
        if ((await recognitions(unguardedMinify(html))).length > 0) joined++;
      }
      expect(minified).toBeGreaterThan(tenth());
      expect(joined).toBeGreaterThan(tenth());
      // Removal writes the comment-quote shapes as text. As printed, the HTML
      // minifier, whose guard compares with the comments it drops already
      // gone, makes directives of them.
      let commentJoined = 0;
      for (const output of sample(commentQuoteArb)) {
        if ((await recognitions(output)).length > 0) continue;
        if (
          (await recognitions(await minifyPage(`<main>${output}</main>`)))
            .length > 0
        )
          commentJoined++;
      }
      expect(commentJoined).toBeGreaterThan(tenth());
      // The HTML minifier, unguarded, hoists the authored server script's
      // open tag of every P3.hoist page onto a printed body.
      let hoisted = 0;
      for (const [a, b] of sample(hoistOutputsArb)) {
        const page = `<main>${clean(a).html}${PRETTIER_AUTHORED_SERVER_SCRIPT}${clean(b).html}</main>`;
        const { staged } = await readAtRequestTime(minifyHtml(page), PAGE_FILE);
        if (staged.some((entry) => entry.source !== AUTHORED_SERVER_SOURCE))
          hoisted++;
      }
      expect(hoisted).toBeGreaterThan(tenth());
    },
    SAMPLE.timeoutMs,
  );

  it(
    "the rewriters fire, and as they worked before the fix they make directives of P1.base's and P1.scope's shapes",
    async () => {
      let rebased = 0;
      let joinedByBase = 0;
      let joinedByScope = 0;
      for (const output of sample(rewriterOutputArb)) {
        const html = clean(output).html;
        if ((await recognitions(html)).length > 0) continue;
        if (rewriteHtmlBasePaths(html, BASE_PATH) !== html) rebased++;
        // The base path rewrite wrote an ASCII space where it read
        // JavaScript's `\s` after a tag name; the output scope ran after
        // removal.
        const spaced = html.replace(/(<script)[\u00a0\v\u2028\ufeff]/gi, "$1 ");
        if ((await recognitions(spaced)).length > 0) joinedByBase++;
        if (
          (await recognitions(applyOutputScope(html, SCRIPT_STYLING_SCOPE)))
            .length > 0
        )
          joinedByScope++;
      }
      expect(rebased).toBeGreaterThan(tenth());
      expect(joinedByBase).toBeGreaterThan(tenth());
      expect(joinedByScope).toBeGreaterThan(tenth());
    },
    SAMPLE.timeoutMs,
  );

  it("removal fires for every directive name and every guard, and good outcomes are reachable", async () => {
    const removedNames = new Set<string>();
    let cleanedWithDirectives = 0;
    let keptClientScript = 0;
    for (const output of sample(anyOutputArb)) {
      const result = removeOutputDirectives(output);
      const { html, removed } = result;
      for (const name of removed) removedNames.add(name);
      if (removed.length > 0 && (await recognitions(html)).length === 0)
        cleanedWithDirectives++;
      if (/<script(?: type="module"| async)?>/i.test(html)) keptClientScript++;
    }
    // The first of two outputs a directive was cut between ends inside it.
    let escaped = 0;
    let trailingEscape = 0;
    for (const [left] of sample(splitPairArb)) {
      const result = removeOutputDirectives(left);
      if ((result.escaped ?? 0) > 0) escaped++;
      if (/&lt;(?:s(?:c(?:r(?:i(?:pt?)?)?)?)?)?$/i.test(result.html))
        trailingEscape++;
    }
    let placeholders = 0;
    for (const output of sample(placeholderOutputArb))
      if ((removeOutputDirectives(output).placeholders ?? 0) > 0)
        placeholders++;
    expect([...removedNames].sort()).toEqual([...DIRECTIVE_NAMES].sort());
    // Output that held directives comes out clean, and printed client scripts survive.
    expect(cleanedWithDirectives).toBeGreaterThan(tenth());
    expect(keptClientScript).toBeGreaterThan(tenth());
    // The seam guard writes unfinished open tags and trailing `<scr` as text,
    // and printed placeholders are removed.
    expect(escaped).toBeGreaterThan(tenth());
    expect(trailingEscape).toBeGreaterThan(tenth());
    expect(placeholders).toBeGreaterThan(tenth());
  });

  it("each targeted generator reaches its own shape", () => {
    const share = (arbitrary: fc.Arbitrary<string>, shape: RegExp) =>
      sample(arbitrary).filter((output) => shape.test(output)).length;
    // A JavaScript-only-space value, a component usage, a placeholder, a
    // marker comment inside a tag, a quote-shifted tag, a usage before the
    // rest of a tag, and a minifier join.
    expect(share(jsSpaceOutputArb, JS_ONLY_SPACE_VALUE_RE)).toBeGreaterThan(
      tenth(),
    );
    expect(
      share(componentOutputArb, /<x-(?:empty|styled|card)>/i),
    ).toBeGreaterThan(tenth());
    expect(share(placeholderOutputArb, /text\/bascik-server/)).toBeGreaterThan(
      tenth(),
    );
    expect(
      share(
        markerOutputArb,
        /<(?:s(?:c(?:r(?:i(?:p)?)?)?)?)?<!--bascik-source-file/i,
      ),
    ).toBeGreaterThan(tenth());
    expect(
      share(quoteShiftOutputArb, /<script x=a['"]b><\/script><x-(?:apos|dq)>/),
    ).toBeGreaterThan(tenth());
    expect(
      share(tagRestOutputArb, /<x-lt(?:scr)?><\/x-lt(?:scr)?>(?:script|ipt) /),
    ).toBeGreaterThan(tenth());
    expect(
      share(minifierOutputArb, /< script |<\/\*\*\/script/),
    ).toBeGreaterThan(tenth());
    expect(share(minifierOutputArb, /<!--['"]|<!-- ['"]/)).toBeGreaterThan(
      tenth(),
    );
    expect(
      share(
        rewriterOutputArb,
        /<script(?:[\u00a0\v\u2028\ufeff]|"x" |'x' |=x |\. |_ )/i,
      ),
    ).toBeGreaterThan(tenth());
    // A usage's end tag or a named slot wrapper in a quote-shifted tag's
    // chain, a quote-shifted tag in a script's code after a context ender, a
    // component whose text starts a tag name after a printed `<`, a
    // directive in a kept tag's quoted value, a nested directive after a tag
    // the same stretch writes as text, and a placeholder `type` after other
    // whitespace than a space or with spaces around `=` or inside the
    // quotes.
    expect(
      share(
        quoteShiftOutputArb,
        /<script x=a['"]b><\/script><\/(?:x-slotq|x-slotdq|p)>/,
      ),
    ).toBeGreaterThan(tenth());
    expect(
      share(quoteShiftOutputArb, /(?:-->|--!>|<\/textarea>)"; t = "<script /),
    ).toBeGreaterThan(tenth());
    expect(
      share(componentOutputArb, /<<x-(?:scr|credit)><\/x-(?:scr|credit)>/i),
    ).toBeGreaterThan(tenth());
    expect(
      share(
        nestedOutputArb,
        /<script type=(["'])<script [^>]*><\/script x=\1>/i,
      ),
    ).toBeGreaterThan(tenth());
    expect(
      share(
        nestedOutputArb,
        /(?:"<b>"|"a<b"|<\/i>"\}')[^]*?<(?:s(?:c(?:r(?:i(?:pt?)?)?)?)?)?<script/i,
      ),
    ).toBeGreaterThan(tenth());
    expect(
      share(
        placeholderOutputArb,
        /<script(?:[\t\n\f\r/]type|[^>]*type(?: =|\n=|\t=|=" |='\t))/i,
      ),
    ).toBeGreaterThan(tenth());
  });

  /** The real removal, blind to one directive name. */
  const blindTo =
    (name: string): DirectiveRemoval =>
    (html) => {
      const hidden: string[] = [];
      const masked = html.replace(
        new RegExp(`${name}(?=[\\s=/>]|$)`, "gi"),
        (found) => `data-bascik-hidden-${hidden.push(found) - 1}`,
      );
      return {
        html: clean(masked).html.replace(
          /data-bascik-hidden-(\d+)/g,
          (_, index: string) => hidden[Number(index)],
        ),
      };
    };

  it.each([
    "data-bascik-build",
    "data-bascik-build-once",
    "data-bascik-server",
    "data-bascik-stream",
  ])(
    "P1.flat can fail: a removal blind to %s is caught",
    async (name) => {
      const details = await fc.check(
        fc.asyncProperty(
          flatWellFormedOutputArb,
          async (output) =>
            (await recognitions(blindTo(name)(output).html)).length === 0,
        ),
        SAMPLE.options,
      );
      expect(details.failed).toBe(true);
    },
    SAMPLE.timeoutMs,
  );

  it("P1.flat stays blind to data-bascik-routes: no later pass reads a printed routes script", async () => {
    const details = await fc.check(
      fc.asyncProperty(
        flatWellFormedOutputArb,
        async (output) =>
          (await recognitions(blindTo("data-bascik-routes")(output).html))
            .length === 0,
      ),
      SAMPLE.options,
    );
    expect(details.failed).toBe(false);
  });

  it.each([
    ["P3", anyPageArb],
    ["P3.flat", flatPageArb],
  ] as const)(
    "%s: every pass fires, and with security.stripDirectiveScripts off printed scripts run and are staged",
    async (name, pages) => {
      const config = BascikConfig as unknown as {
        security?: { stripDirectiveScripts?: boolean };
      };
      const security = config.security;
      let authoredMissed = 0;
      let authoredServers = 0;
      let bodyLoops = 0;
      let expansions = 0;
      let minifications = 0;
      let unguardedRuns = 0;
      let unguardedStaged = 0;
      try {
        for (const input of sample(pages)) {
          const run = await buildPage(input);
          if (!run.rejected && run.authoredRuns !== input.outputs.length)
            authoredMissed++;
          if (run.authoredStaged > 0) authoredServers++;
          if (run.expanded) expansions++;
          if (run.minified) minifications++;
          config.security = { stripDirectiveScripts: false };
          const unguarded = await buildPage(input);
          config.security = security;
          if (unguarded.bodyPasses > 0) bodyLoops++;
          if (unguarded.printedRuns.length > 0) unguardedRuns++;
          if (unguarded.staged.length > 0) unguardedStaged++;
        }
      } finally {
        config.security = security;
      }
      // Every authored script ran; on the same pages, the body-pass loop and
      // the sidecar act on printed scripts as soon as removal is off.
      expect(authoredMissed).toBe(0);
      expect(bodyLoops).toBeGreaterThan(tenth());
      expect(unguardedRuns).toBeGreaterThan(tenth());
      expect(unguardedStaged).toBeGreaterThan(tenth());
      // Authored server scripts sit next to printed output, and the
      // minifiers rewrite the page.
      expect(authoredServers).toBeGreaterThan(tenth());
      expect(minifications).toBeGreaterThan(tenth());
      // Printed component usages reach the expansion pass on P3's pages.
      if (name === "P3") expect(expansions).toBeGreaterThan(tenth());
    },
    SAMPLE.timeoutMs,
  );
});
