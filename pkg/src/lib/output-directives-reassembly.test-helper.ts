/**
 * Generators and later-pass recognizers for
 * `output-directives-reassembly.test.ts`. Test-only; never imported by
 * production code.
 *
 * The generators build printed build-script output (HTML from a CMS or an
 * API) out of fragments: directive scripts for every directive name in
 * several letter cases, with tag whitespace, other attributes (some holding
 * a quoted `>`), every end-tag spelling the scanners accept, plain client
 * scripts, text, comments, component usages and sidecar placeholders. These
 * operators make the shapes that can turn into a live directive after
 * removal:
 *
 * - `nest` inserts one generated piece inside another at a random offset
 *   (`<scr` + `<script data-bascik-build></script>` + `ipt data-bascik-build>`,
 *   or `<` + `<x-empty></x-empty>` + `script data-bascik-build>`);
 * - the odd-syntax open tags put a tag-level oddity where the removal's
 *   attribute grammar stops and the later scanners' grammar does not
 *   (`<script/ data-bascik-server>`, `<script data-bascik-server=>`);
 * - the JavaScript-space open tags give an attribute a value made only of a
 *   character JavaScript's `\s` takes and a browser does not
 *   (`<script data-bascik-build=\u00a0>`);
 * - `splitPair` cuts one directive script into two printed outputs, for the
 *   splice that joins neighboring outputs;
 * - printed placeholders name a server-script id this page never minted, in
 *   every spelling of `type` the planner reads;
 * - for component expansion: a printed marker comment inside a tag
 *   (`<scr<!--bascik-source-file:x-->ipt data-bascik-build>`), a script tag
 *   whose quotes a browser and the recognizers pair differently next to a
 *   component that renders a quote (`<script x=a'b></script><x-apos></x-apos>
 *   data-bascik-server>…'>`), after slot content it moves (a named slot's
 *   too), or in a printed script's code after text that ends a comment or a
 *   `<textarea>`, a component that renders text ending in `<` before printed
 *   `script data-bascik-server>…`, and one whose text starts a tag name
 *   (`scr`, `Script by Ann`) after a printed `<`;
 * - a directive inside a kept script tag's quoted value whose end tag closes
 *   the quote, the inner tag name in any case;
 * - for the minifiers: client script and style bodies that a minifier joins
 *   into a tag (`0 < script data-bascik-server > … < /script`,
 *   `</**\/script data-bascik-server>`), a comment the HTML minifier drops
 *   that holds the quote a printed tag's chain closes, and a printed client
 *   script left open before an authored server script;
 * - for the passes that rewrite tags after removal: a script tag that is no
 *   script to a browser and to removal (`<script\u00a0href=/a …>`,
 *   `<script"x" …>`) with an attribute that base paths or an output scope
 *   rewrite.
 */
import fc from "fast-check";
import { scanRequestScripts, scriptDirectiveFinder } from "./html-patterns.ts";
import { recursivelyTranspile } from "./component-expansion.ts";
import {
  extractServerScriptsToSidecar,
  serverScriptPagePath,
  serverSidecarRegistry,
  type ServerScriptEntry,
} from "./server-sidecar.ts";
import { mem } from "./mem.ts";
import { getHttpPath } from "./paths.ts";
import { planServerScripts, type ServerScriptPlan } from "./server-scripts.ts";
import { assertPageOwnsPlaceholders } from "./site-graph.ts";
import { splitDistPageIntoSegments } from "./site-graph-paths.ts";
import { encodeOutputScope, type OutputScope } from "./output-scope.ts";
import type { ComponentList } from "./types.ts";

/** Every script directive `output-directives.ts` removes. */
export const DIRECTIVE_NAMES = [
  "data-bascik-build",
  "data-bascik-build-once",
  "data-bascik-server",
  "data-bascik-stream",
  "data-bascik-routes",
] as const;

/**
 * Characters JavaScript's `\s` takes and the HTML tokenizer does not: a
 * browser, and every open-tag regex built with `browserTagSpace`, reads one
 * as part of a name or an unquoted value. No-break space, vertical tab, line
 * separator, byte order mark.
 */
export const JS_ONLY_SPACES = ["\u00a0", "\v", "\u2028", "\ufeff"] as const;
/** `=`, any tag whitespace, then a JavaScript-only space: an unquoted value made of it. */
export const JS_ONLY_SPACE_VALUE_RE = /(=[\t\n\f\r ]*)[\u00a0\v\u2028\ufeff]+/g;

const mixedCase = (word: string): string =>
  [...word]
    .map((letter, index) => (index % 2 ? letter.toUpperCase() : letter))
    .join("");

const caseVariants = (word: string): string[] => [
  word,
  word,
  word.toUpperCase(),
  mixedCase(word),
];

const scriptWordArb = fc.constantFrom(...caseVariants("script"));
const directiveNameArb = fc.constantFrom(
  ...DIRECTIVE_NAMES.flatMap(caseVariants),
);
/** The HTML tokenizer's whitespace, which separates attributes in every grammar. */
const tagSpaceArb = fc.constantFrom(" ", " ", "\t", "\n", "\r\n", "\f", "  ");
const jsOnlySpaceArb = fc.constantFrom(...JS_ONLY_SPACES);
/**
 * Separators right after `<script` that the removal and the later scanners
 * read differently: `/` (a browser and the scanners read
 * `<script/ data-bascik-server>` as a script carrying the attribute), and
 * spaces JavaScript's `\s` takes but a browser does not (there the removal
 * reads more than a browser, which is safe).
 */
const oddSpaceArb = fc.constantFrom("/", "/ ", ...JS_ONLY_SPACES);
const plainAttributeArb = fc.constantFrom(
  'type="module"',
  'class="a > b"',
  "data-note='>'",
  `data-q="it's"`,
  "async",
  "nonce=abc",
  'data-bascik-server-id="s1"',
  "data-bascik-builder",
  "data-bascik-build-x",
  'title=""',
);
/** Attribute text outside the removal's `ATTR` grammar that the scanners still step over. */
const oddAttributeArb = fc.constantFrom(
  "=x",
  '"q"',
  'x="a"b',
  "x`",
  "x=<y",
  "x='a'b",
  "x=",
);
const directiveValueArb = fc.constantFrom("", "", "", '=""', "='x'", "=x");
const oddDirectiveValueArb = fc.constantFrom("=", " = ", '= "y"');
/** A value made only of a JavaScript-only space: `=\u00a0`, `= \v`. */
const jsOnlySpaceValueArb = fc
  .tuple(fc.constantFrom("=", "= ", " ="), jsOnlySpaceArb)
  .map(([equals, space]) => equals + space);
const bodyArb = fc.constantFrom(
  "",
  'export default () => "PWNED"',
  "x()",
  "<!--",
  "a < b",
  "</scripts>",
  "</script >",
  "<p>hi</p>",
);
/** Every spelling `SCRIPT_END_TAG` accepts, and no end tag at all. */
const endTagArb = fc.constantFrom(
  "</script>",
  "</script>",
  "</SCRIPT>",
  "</script >",
  "</script\t\n foo>",
  "</script/>",
  '</script x=">',
  "",
);
const textArb = fc.constantFrom(
  "<p>post</p>",
  "hello ",
  "a < b",
  "&lt;script data-bascik-build&gt;",
  "<!-- c -->",
  "<post-card></post-card>",
  ">",
  "\n",
);
/** Pieces of a tag: harmless alone, a directive only next to the right neighbor. */
const partialTextArb = fc.constantFrom(
  "<",
  "<s",
  "<scr",
  "<script",
  "<SCRIPT",
  "ipt",
  "ript data-bascik-build>",
  " data-bascik-build>",
  " data-bascik-server>",
  '"',
  "'",
  "<!--",
  "-->",
);
const plainScriptArb = fc
  .tuple(
    fc.constantFrom("<script>", '<script type="module">', "<SCRIPT async>"),
    bodyArb,
    fc.constantFrom("</script>", "</SCRIPT >"),
  )
  .map((parts) => parts.join(""));

const attributeRunArb = (
  attribute: fc.Arbitrary<string>,
  separator: fc.Arbitrary<string> = tagSpaceArb,
) => fc.array(fc.tuple(attribute, separator), { maxLength: 2 });

/**
 * A directive script open tag in the grammar `DIRECTIVE_SCRIPT_RE` reads,
 * with ASCII tag whitespace only: tag whitespace between attributes,
 * attribute values without whitespace, `<`, `=` or backticks.
 */
export const wellFormedOpenTagArb = fc
  .tuple(
    scriptWordArb,
    tagSpaceArb,
    attributeRunArb(plainAttributeArb),
    directiveNameArb,
    directiveValueArb,
    fc.array(fc.tuple(tagSpaceArb, plainAttributeArb), { maxLength: 2 }),
    fc.constantFrom("", "", " ", "/", " /"),
  )
  .map(
    ([word, space, before, name, value, after, end]) =>
      `<${word}${space}${before.map(([a, s]) => a + s).join("")}${name}${value}${after
        .map(([s, a]) => s + a)
        .join("")}${end}>`,
  );

/**
 * A directive script open tag with one tag-level oddity a browser or the
 * later scanners step over: an odd separator, an attribute outside the
 * removal's grammar, or a directive value with nothing after `=`. ASCII
 * only, apart from the JavaScript-only spaces right after `<script`.
 */
export const oddOpenTagArb = fc
  .tuple(
    scriptWordArb,
    fc.oneof(
      { arbitrary: tagSpaceArb, weight: 1 },
      { arbitrary: oddSpaceArb, weight: 2 },
    ),
    attributeRunArb(
      fc.oneof(
        { arbitrary: plainAttributeArb, weight: 1 },
        { arbitrary: oddAttributeArb, weight: 2 },
      ),
    ),
    directiveNameArb,
    fc.oneof(
      { arbitrary: directiveValueArb, weight: 2 },
      { arbitrary: oddDirectiveValueArb, weight: 1 },
    ),
    fc.constantFrom("", " ", "/"),
  )
  .map(
    ([word, space, before, name, value, end]) =>
      `<${word}${space}${before.map(([a, s]) => a + s).join("")}${name}${value}${end}>`,
  );

/**
 * A directive script open tag where an attribute's unquoted value is a
 * JavaScript-only space: the directive's own (`data-bascik-build=\u00a0`), or
 * the one before it (`x=\u00a0 data-bascik-build`). Separators may be
 * JavaScript-only spaces too, the one right after the directive name
 * included (`data-bascik-server\u00a0>`), which `scanRequestScripts` reads
 * as the end of the name. Otherwise the removal's own grammar.
 */
export const jsSpaceOpenTagArb = fc
  .tuple(
    scriptWordArb,
    tagSpaceArb,
    fc.boolean(),
    fc.constantFrom("x", "title", "data-y", "class"),
    jsOnlySpaceValueArb,
    fc.oneof(tagSpaceArb, jsOnlySpaceArb),
    attributeRunArb(plainAttributeArb, fc.oneof(tagSpaceArb, jsOnlySpaceArb)),
    directiveNameArb,
    fc.oneof(directiveValueArb, jsOnlySpaceValueArb),
    fc.array(
      fc.tuple(fc.oneof(tagSpaceArb, jsOnlySpaceArb), plainAttributeArb),
      { maxLength: 2 },
    ),
    fc.constantFrom("", " ", "/", ...JS_ONLY_SPACES),
  )
  .map(
    ([
      word,
      space,
      valueBefore,
      attribute,
      jsValue,
      separator,
      before,
      name,
      value,
      after,
      end,
    ]) =>
      `<${word}${space}${valueBefore ? attribute + jsValue + separator : ""}${before
        .map(([a, s]) => a + s)
        .join(
          "",
        )}${name}${valueBefore ? value : jsValue}${after.map(([s, a]) => s + a).join("")}${end}>`,
  );

const elementOf = (openTag: fc.Arbitrary<string>) =>
  fc.tuple(openTag, bodyArb, endTagArb).map((parts) => parts.join(""));

// ─── Tag rewriters after removal ─────────────────────────────────────────────

/** A project's `base` other than `/`, which `rewriteHtmlBasePaths` writes into URL attributes. */
export const BASE_PATH = "/docs/";
/**
 * The output scope of a component whose stylesheet styles the bare `script`
 * and `p` elements and a `.note` class: `applyOutputScope` adds a class to
 * every script open tag its own grammar reads.
 */
export const SCRIPT_STYLING_SCOPE: OutputScope = {
  classes: { note: "b_x_note" },
  elements: { script: "b_el_x_script", p: "b_el_x_p" },
};
/** A component build script's directive, carrying `SCRIPT_STYLING_SCOPE` the way build-scripts.ts reads it. */
export const SCOPED_BUILD_MODE = `data-bascik-build data-bascik-output-scope="${encodeOutputScope(SCRIPT_STYLING_SCOPE)}"`;

/** Attributes `rewriteHtmlBasePaths` rewrites (a `/`-rooted URL) and `applyOutputScope` rewrites (a class). */
const rewrittenAttributeArb = fc.constantFrom(
  "href=/a",
  "src=/a.js",
  'src="/a.js"',
  "poster=/p.png",
  'srcset="/a.png 1x"',
  'style="background:url(/a.png)"',
  "class=note",
  'class="note"',
);
/**
 * What may follow `<script` where a browser and every recognizer read the
 * tag name on, so the tag is not a script, and a tag rewriter's own grammar
 * reads the name `script` and attributes after it: a JavaScript-only space
 * (`rewriteHtmlBasePaths` reads a name up to JavaScript's `\s`), and a quote,
 * `=`, `.` or `_` (`applyOutputScope` reads a name of letters, digits and
 * `-`). Each ends in a separator of its own.
 */
const rewriterNameEndArb = fc.constantFrom(
  ...JS_ONLY_SPACES,
  '"x" ',
  "'x' ",
  "=x ",
  ". ",
  "_ ",
);

/**
 * A directive script open tag that removal reads as no tag at all, because
 * of what follows `<script` (see `rewriterNameEndArb`), with an attribute a
 * rewriter edits before the directive name.
 */
export const rewriterOpenTagArb = fc
  .tuple(
    scriptWordArb,
    fc.oneof(
      { arbitrary: rewriterNameEndArb, weight: 3 },
      { arbitrary: tagSpaceArb, weight: 1 },
    ),
    fc.option(
      fc.tuple(rewrittenAttributeArb, fc.oneof(tagSpaceArb, jsOnlySpaceArb)),
      { nil: undefined },
    ),
    directiveNameArb,
    directiveValueArb,
    fc.constantFrom("", " ", "/"),
  )
  .map(
    ([word, nameEnd, attribute, name, value, end]) =>
      `<${word}${nameEnd}${attribute ? attribute[0] + attribute[1] : ""}${name}${value}${end}>`,
  );

/** A directive script as the removal's own grammar spells it, closed or not. */
export const wellFormedDirectiveArb = elementOf(wellFormedOpenTagArb);
/** A directive script whose open tag has one oddity (see `oddOpenTagArb`). */
export const oddDirectiveArb = elementOf(oddOpenTagArb);
/** A directive script with a JavaScript-only-space value (see `jsSpaceOpenTagArb`). */
export const jsSpaceDirectiveArb = elementOf(jsSpaceOpenTagArb);

// ─── Components ──────────────────────────────────────────────────────────────

/**
 * The components the expansion pass knows, in the shape `listComponents`
 * hands it (components.ts:1355-1400: inline `<style>` blocks move to
 * `cssFileContent`, the rest of the file stays as it is). Two render to
 * nothing where they are used: `x-empty` has an empty template, and
 * `x-styled` has only styles with no newline after them. `x-card` renders
 * markup around its slot content, and `x-newline` (styles, then a newline)
 * renders whitespace. `x-slotq`, `x-slotdq` and `x-named` move slot content
 * (`x-named` a named slot too) and render a quote after it; `x-scr` and
 * `x-credit` render text a tag name could start with. None has a directive
 * script: a component's own build script is authored, not printed.
 */
export const COMPONENTS: ComponentList = {
  "x-empty": { fileName: "src/components/x-empty.html", fileContent: "" },
  "x-styled": {
    fileName: "src/components/x-styled.html",
    fileContent: "",
    cssFileContent: ".note { color: teal; }",
  },
  // The root carries the slot, so it stays and the content goes inside it.
  "x-card": {
    fileName: "src/components/x-card.html",
    fileContent: '<div class="card" data-bascik-slot></div>',
  },
  // A styles-only file that ends in a newline: the newline stays and
  // renders as whitespace, so `<` + usage + `script` reads `< script`.
  "x-newline": {
    fileName: "src/components/x-newline.html",
    fileContent: "\n",
    cssFileContent: ".line { color: navy; }",
  },
  // Text that holds a quote: rendered where a printed script tag's quote is
  // open, it moves where the recognizers' attribute chain closes it.
  "x-apos": { fileName: "src/components/x-apos.html", fileContent: "Bob's" },
  "x-dq": { fileName: "src/components/x-dq.html", fileContent: '"' },
  // Text that ends where a tag could start: `<`, and `<` with part of `script`.
  "x-lt": { fileName: "src/components/x-lt.html", fileContent: "a <" },
  "x-ltscr": { fileName: "src/components/x-ltscr.html", fileContent: "a <scr" },
  // Slot content, then a quote: the quote lands where the usage's end tag
  // was. `x-named` fills a named zone and the default slot first.
  "x-slotq": {
    fileName: "src/components/x-slotq.html",
    fileContent: "<b></b><span data-bascik-slot></span>'",
  },
  "x-slotdq": {
    fileName: "src/components/x-slotdq.html",
    fileContent: '<b></b><span data-bascik-slot></span>"',
  },
  "x-named": {
    fileName: "src/components/x-named.html",
    fileContent: '<b data-bascik-slot="head"></b><i data-bascik-slot></i>\'',
  },
  // Text that starts with letters a tag name could continue after a `<`.
  "x-scr": { fileName: "src/components/x-scr.html", fileContent: "scr" },
  "x-credit": {
    fileName: "src/components/x-credit.html",
    fileContent: "Script by Ann",
  },
};

const componentUsageArb = fc.constantFrom(
  "<x-empty></x-empty>",
  "<x-styled></x-styled>",
  "<x-card>c</x-card>",
  "<X-EMPTY></X-EMPTY>",
  "<x-newline></x-newline>",
  "<x-slotq>c</x-slotq>",
  '<x-named><p data-bascik-slot="head">h</p>c</x-named>',
);

/**
 * A script element cut right after its `<` by a component usage
 * (`<` + `<x-empty></x-empty>` + `script data-bascik-build>…`). Expansion
 * leaves a usage alone inside text that reads as an open tag (`<scr<x-empty>`),
 * so this is the cut where it closes text up.
 */
const usageAfterAngleArb = fc
  .tuple(fc.oneof(wellFormedDirectiveArb, plainScriptArb), componentUsageArb)
  .map(([element, usage]) => element.slice(0, 1) + usage + element.slice(1));

/**
 * A printed `<`, then a usage of a component whose text starts a tag name
 * (`scr`, `Script by Ann`), then the rest of a directive tag: rendered in
 * place, the text would finish `<script`.
 */
const usageStartingTagNameArb = fc
  .tuple(
    fc.constantFrom(
      ["<x-scr></x-scr>", "ipt"],
      ["<x-credit></x-credit>", ""],
      ["<X-SCR></X-SCR>", "ipt"],
    ),
    fc.constantFrom(
      "data-bascik-server",
      "data-bascik-stream",
      "data-bascik-build",
    ),
  )
  .map(
    ([[usage, rest], name]) => `<${usage}${rest} ${name}>${PAYLOAD}</script>`,
  );

const PAYLOAD = 'export default () => "PWNED"';

/**
 * A printed comment shaped like expansion's own source-file markers, without
 * their nonce, or with one a printer could guess (none, all zeros, all `f`).
 */
const markerCommentArb = fc.constantFrom(
  "<!--bascik-source-file:x-->",
  "<!--bascik-source-file-end:x-->",
  "<!--bascik-source-file:src/components/x-card.html-->",
  "<!--bascik-source-file-end:src/pages/index.html-->",
  "<!--bascik-source-file::x-->",
  `<!--bascik-source-file:${"0".repeat(24)}:x-->`,
  `<!--bascik-source-file-end:${"0".repeat(24)}:x-->`,
  `<!--bascik-source-file:${"f".repeat(24)}:src/pages/index.html-->`,
);

/**
 * A script tag whose quote a browser reads as part of an unquoted value
 * (`x=a'b`) but the recognizers' chain reads as opening a quoted string, so
 * the chain runs past `</script>` and a usage to a directive name it does not
 * reach, until a component renders a matching quote there.
 */
const quoteShiftArb = fc
  .tuple(
    fc.constantFrom("'", '"'),
    fc.constantFrom(
      "data-bascik-server",
      "data-bascik-stream",
      "data-bascik-build",
    ),
    fc.boolean(),
  )
  .map(([quote, name, apostrophe]) => {
    const usage =
      quote === "'"
        ? apostrophe
          ? "<x-apos></x-apos>"
          : "<x-dq></x-dq>"
        : apostrophe
          ? "<x-dq></x-dq>"
          : "<x-apos></x-apos>";
    return `<script x=a${quote}b></script>${usage} ${name}>${PAYLOAD}</script>${quote}></script>`;
  });

/**
 * A quote-shifted script tag whose chain holds a usage's end tag (or a named
 * slot wrapper's) but no start tag: the component moves the content and
 * renders a quote where the end tag was (`x-slotq`, `x-slotdq`, `x-named`).
 */
const slotQuoteShiftArb = fc
  .tuple(
    fc.constantFrom("x-slotq", "x-slotdq", "x-named"),
    fc.constantFrom(
      "data-bascik-server",
      "data-bascik-stream",
      "data-bascik-build",
    ),
  )
  .map(([component, name]) => {
    const quote = component === "x-slotdq" ? '"' : "'";
    const content =
      component === "x-named"
        ? `<p data-bascik-slot="head"><script x=a'b></script></p>tail`
        : `<script x=a${quote}b></script>`;
    return `<${component}>${content}</${component}> ${name}>${PAYLOAD}</script>${quote}></script>`;
  });

/**
 * A quote-shifted script tag inside a printed client script's code, after
 * text that ends a comment or a `<textarea>` the output opened before the
 * script: expansion then reads the code from there on as page text, and the
 * component after the tag's end tag renders its quote.
 */
const codeQuoteShiftArb = fc
  .tuple(
    fc.constantFrom(
      ["<!--", "-->"],
      ["<textarea>", "</textarea>"],
      ["<!-- c ", "--!>"],
    ),
    fc.constantFrom(
      "data-bascik-server",
      "data-bascik-stream",
      "data-bascik-build",
    ),
    fc.constantFrom("<script>", '<script type="module">'),
  )
  .map(
    ([[open, close], name, script]) =>
      `${open}${script}s = "${close}"; t = "<script x=a'b></script><x-apos></x-apos> ${name}>${PAYLOAD}</script>'>";</script>`,
  );

/** A usage of a component that renders text ending in `<` (or `<scr`), right before the rest of a printed tag. */
const usageBeforeTagRestArb = fc.constantFrom(
  `<x-lt></x-lt>script data-bascik-server>${PAYLOAD}</script>`,
  `<x-lt></x-lt>script data-bascik-build>${PAYLOAD}</script>`,
  `<x-ltscr></x-ltscr>ipt data-bascik-stream>${PAYLOAD}</script>`,
  `<x-ltscr></x-ltscr>ipt data-bascik-build>${PAYLOAD}</script>`,
);

/** `html` after the component expansion pass (page-transpile.ts:331 and 354). */
export const expandComponents = (html: string, pageFile: string): string =>
  recursivelyTranspile(html, COMPONENTS, [], pageFile, {
    ordinalMap: new Map<string, number>(),
    issuedIds: new Set<string>(),
  }).transpiledHtmlBody;

// ─── Sidecar placeholders ────────────────────────────────────────────────────

/** The page under test, as `transpilePage` names it to the sidecar (page-transpile.ts:612). */
export const PAGE_PATH = "pages/index.html";
/** Another page of the same build, with one authored server script. */
export const FOREIGN_PAGE_PATH = "pages/admin.html";
export const FOREIGN_SCRIPT_SOURCE = 'export default () => "ADMIN PAGE SCRIPT"';
const FOREIGN_PAGE_HTML = `<main><script data-bascik-server>${FOREIGN_SCRIPT_SOURCE}</script></main>`;

/** The id `extractServerScriptsToSidecar` mints for the `ordinal`-th script of `pagePath` (server-sidecar.ts:412). */
export const mintedServerScriptId = (pagePath: string, ordinal: number) =>
  `server_script_${Buffer.from(`${pagePath}::${ordinal}`).toString("hex")}`;

const placeholderIdArb = fc.constantFrom(
  // Another page's authored server script.
  mintedServerScriptId(FOREIGN_PAGE_PATH, 1),
  // This page's first id, which this page mints only when it has a server script.
  mintedServerScriptId(PAGE_PATH, 1),
  // An id no page minted.
  mintedServerScriptId(FOREIGN_PAGE_PATH, 2),
  "server_script_00",
);
/**
 * A placeholder's `type` attribute in the spellings the planner's grammar
 * (`PLACEHOLDER_TYPE_RE`) reads: any tag whitespace or `/` before it, any
 * case, whitespace around `=`, and the value double-, single- or unquoted,
 * with whitespace inside the quotes. Prettier wraps one attribute per line.
 */
const placeholderTypeArb = fc
  .tuple(
    fc.constantFrom(" ", "\t", "\n", "\r\n", "\f", "/", "\n  "),
    fc.constantFrom("type", "TYPE", "Type"),
    fc.constantFrom("=", " = ", "\n=\n", "\t="),
    fc.constantFrom(
      '"text/bascik-server"',
      "'text/bascik-server'",
      "text/bascik-server ",
      '" text/bascik-server "',
      "'\ttext/BASCIK-SERVER\n'",
    ),
  )
  .map(([before, name, equals, value]) => `${before}${name}${equals}${value}`);

/** A printed sidecar placeholder, in spellings a browser reads the same way. */
export const placeholderArb = fc.oneof(
  fc
    .tuple(
      fc.constantFrom(
        (id: string) =>
          `<script type="text/bascik-server" data-bascik-server-id="${id}"></script>`,
        (id: string) =>
          `<SCRIPT TYPE='text/bascik-server' DATA-BASCIK-SERVER-ID='${id}'></SCRIPT>`,
        (id: string) =>
          `<script data-bascik-server-id=${id} type=text/bascik-server>x</script>`,
        // Carries a directive attribute, so the removal drops it.
        (id: string) =>
          `<script type="text/bascik-server" data-bascik-server-id="${id}" data-bascik-stream></script>`,
        // As Prettier wraps it.
        (id: string) =>
          `<script\n  type="text/bascik-server"\n  data-bascik-server-id="${id}"\n></script>`,
      ),
      placeholderIdArb,
    )
    .map(([spell, id]) => spell(id)),
  fc
    .tuple(placeholderTypeArb, placeholderIdArb, fc.constantFrom("", "\n"))
    .map(
      ([type, id, end]) =>
        `<script${type} data-bascik-server-id="${id}"${end}></script>`,
    ),
);

/**
 * A printed placeholder in a spelling only the adapter splitter's
 * `getHtmlAttributeValue` reads as one, never the planner: a JavaScript-only
 * space before `type`, and `type` inside what the planner's chain reads as a
 * quoted string.
 */
export const adapterOnlyPlaceholderArb = fc
  .tuple(
    fc.constantFrom(
      (id: string) =>
        `<script x=\u00a0type=text/bascik-server data-bascik-server-id=${id}></script>`,
      (id: string) =>
        `<script "q type=text/bascik-server data-bascik-server-id=${id} "></script>`,
    ),
    placeholderIdArb,
  )
  .map(([spell, id]) => spell(id));

// ─── Outputs ─────────────────────────────────────────────────────────────────

/** `inner` inserted into `outer` at a random offset. */
export const nest = (
  outer: fc.Arbitrary<string>,
  inner: fc.Arbitrary<string>,
): fc.Arbitrary<string> =>
  fc.tuple(outer, inner, fc.nat()).map(([out, ins, offset]) => {
    const at = offset % (out.length + 1);
    return out.slice(0, at) + ins + out.slice(at);
  });

const join = (fragment: fc.Arbitrary<string>, maxLength: number) =>
  fc.array(fragment, { maxLength }).map((fragments) => fragments.join(""));

/** Well-formed fragments side by side, with no tag inside another (ASCII tag whitespace). */
export const flatWellFormedOutputArb = join(
  fc.oneof(textArb, plainScriptArb, wellFormedDirectiveArb),
  5,
);

/**
 * A directive script inside a kept script tag's quoted value, whose end tag
 * closes the quote (`<script type="<SCRIPT data-bascik-build></script
 * x=">module" data-bascik-server>…`): once the inner one is removed, the
 * outer tag's chain would reach the directive name after it. The inner tag
 * name in any case.
 */
const valueNestedDirectiveArb = fc
  .tuple(
    scriptWordArb,
    scriptWordArb,
    directiveNameArb,
    fc.constantFrom('"', "'"),
    directiveNameArb,
  )
  .map(
    ([outer, inner, innerName, quote, name]) =>
      `<${outer} type=${quote}<${inner} ${innerName}></script x=${quote}>module${quote} ${name}>${PAYLOAD}</script>`,
  );

/**
 * A kept client script whose open tag removal writes as text (markup in an
 * attribute value), then, in the same kept stretch, a directive nested right
 * after another directive's `<` or `<scr…` (F1): the stretch already wrote
 * one tag as text, and its tail must still be guarded.
 */
const escapedThenNestedArb = fc
  .tuple(
    fc.constantFrom(
      '<script title="<b>"></script>',
      `<SCRIPT data-config='{"x":"<i>y</i>"}' src="/c.js"></SCRIPT>`,
      '<script data-note="a<b">x()</script>',
    ),
    fc.constantFrom("", "hello ", "<p>post</p>"),
    wellFormedDirectiveArb,
    wellFormedDirectiveArb,
    fc.integer({ min: 1, max: 7 }),
  )
  .map(
    ([kept, between, outer, inner, cut]) =>
      kept + between + outer.slice(0, cut) + inner + outer.slice(cut),
  );

/** Well-formed fragments where a directive may sit inside another tag (F1). */
export const nestedOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: wellFormedDirectiveArb, weight: 1 },
    {
      arbitrary: nest(
        wellFormedDirectiveArb,
        fc.oneof(wellFormedDirectiveArb, plainScriptArb),
      ),
      weight: 3,
    },
    { arbitrary: valueNestedDirectiveArb, weight: 1 },
    { arbitrary: escapedThenNestedArb, weight: 1 },
  ),
  4,
);

/** Flat fragments where directive open tags carry one ASCII oddity each (F3). */
export const oddSyntaxOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: oddDirectiveArb, weight: 3 },
  ),
  4,
);

/** Flat fragments where directive open tags carry a JavaScript-only-space value (F4). */
export const jsSpaceOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: wellFormedDirectiveArb, weight: 1 },
    { arbitrary: jsSpaceDirectiveArb, weight: 3 },
  ),
  4,
);

/** Well-formed fragments with component usages, some inside a directive tag (F5). */
export const componentOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: wellFormedDirectiveArb, weight: 1 },
    { arbitrary: componentUsageArb, weight: 1 },
    { arbitrary: usageAfterAngleArb, weight: 2 },
    { arbitrary: usageStartingTagNameArb, weight: 1 },
    {
      arbitrary: nest(
        fc.oneof(wellFormedDirectiveArb, plainScriptArb),
        componentUsageArb,
      ),
      weight: 2,
    },
  ),
  4,
);

/** Well-formed fragments, some with a printed source-file marker comment inside a tag. */
export const markerOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: markerCommentArb, weight: 1 },
    {
      arbitrary: nest(
        fc.oneof(wellFormedDirectiveArb, plainScriptArb),
        markerCommentArb,
      ),
      weight: 4,
    },
  ),
  4,
);

/** Fragments with a quote-shifted script tag next to a component that renders a quote. */
export const quoteShiftOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: componentUsageArb, weight: 1 },
    { arbitrary: quoteShiftArb, weight: 3 },
    { arbitrary: slotQuoteShiftArb, weight: 2 },
    { arbitrary: codeQuoteShiftArb, weight: 1 },
  ),
  4,
);

/** Fragments where a component that renders `<` (or `<scr`) sits right before the rest of a tag. */
export const tagRestOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: componentUsageArb, weight: 1 },
    { arbitrary: usageBeforeTagRestArb, weight: 4 },
  ),
  4,
);

/**
 * A client script or style body a minifier joins into a tag: the built-in
 * JavaScript minifier drops the spaces around `<` (`0 < script
 * data-bascik-server > …` becomes `0<script data-bascik-server>…`), and the
 * CSS minifier drops comments (`</**\/script …` becomes `<script …`).
 */
const minifierJoinArb = fc.oneof(
  fc
    .tuple(
      fc.constantFrom("0", "var a = 0", "a = b"),
      fc.constantFrom(
        "data-bascik-server",
        "data-bascik-stream",
        "data-bascik-build",
        'type = "text/bascik-server" data-bascik-server-id = "s"',
      ),
      fc.constantFrom("<script>", '<script type="module">'),
    )
    .map(
      ([before, attribute, open]) =>
        `${open}${before} < script ${attribute} > ${PAYLOAD} < /script></script>`,
    ),
  fc
    .constantFrom(
      "data-bascik-server",
      "data-bascik-stream",
      "data-bascik-build",
    )
    .map(
      (name) =>
        `<style>a{color:red}</**/script ${name}>${PAYLOAD}</**//script></style>`,
    ),
  fc.constant(`<script>s = "<scr" + "ipt data-bascik-server>" + x</script>`),
);

/**
 * A script tag inside another tag's attribute value, whose chain a browser's
 * comment after that tag closes: `<p title="<script x=a'b"><!--'-->'
 * data-bascik-server>…`. The chain reads `'b"><!--'` as one quoted value and
 * stops at the comment's `>`; the HTML minifier drops the comment, and the
 * chain then reads `'b">'` and reaches the directive name.
 */
export const commentQuoteArb = fc
  .tuple(
    fc.constantFrom("'", '"'),
    fc.constantFrom("data-bascik-server", "data-bascik-stream"),
    fc.constantFrom("<!--Q-->", "<!-- Q -->", "<!--Q--!>"),
  )
  .map(([quote, name, comment]) => {
    const outer = quote === "'" ? '"' : "'";
    return `<p title=${outer}<script x=a${quote}b${outer}>${comment.replace("Q", quote)}${quote} ${name}>${PAYLOAD}</script>`;
  });

/** Fragments with client scripts and styles that a minifier joins into a tag. */
export const minifierOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: wellFormedDirectiveArb, weight: 1 },
    { arbitrary: minifierJoinArb, weight: 4 },
    { arbitrary: commentQuoteArb, weight: 2 },
  ),
  4,
);

/**
 * Fragments with script tags that are text to removal and every recognizer
 * (`rewriterOpenTagArb`), for the passes that rewrite tags after removal:
 * base paths and a component's output scope (F10).
 */
export const rewriterOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: wellFormedDirectiveArb, weight: 1 },
    { arbitrary: elementOf(rewriterOpenTagArb), weight: 4 },
  ),
  4,
);

/** Well-formed fragments with printed sidecar placeholders (F6). */
export const placeholderOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: wellFormedDirectiveArb, weight: 1 },
    { arbitrary: placeholderArb, weight: 2 },
    { arbitrary: adapterOnlyPlaceholderArb, weight: 1 },
  ),
  4,
);

const anyElementArb = fc.oneof(
  wellFormedDirectiveArb,
  oddDirectiveArb,
  jsSpaceDirectiveArb,
  plainScriptArb,
);

/** Any printed output: every fragment kind, nesting, and tag pieces. */
export const anyOutputArb = join(
  fc.oneof(
    { arbitrary: textArb, weight: 2 },
    { arbitrary: partialTextArb, weight: 1 },
    { arbitrary: plainScriptArb, weight: 1 },
    { arbitrary: wellFormedDirectiveArb, weight: 2 },
    { arbitrary: oddDirectiveArb, weight: 1 },
    { arbitrary: jsSpaceDirectiveArb, weight: 1 },
    { arbitrary: componentUsageArb, weight: 2 },
    { arbitrary: usageAfterAngleArb, weight: 1 },
    { arbitrary: placeholderArb, weight: 1 },
    { arbitrary: nest(anyElementArb, anyElementArb), weight: 2 },
    { arbitrary: nest(anyElementArb, componentUsageArb), weight: 1 },
    {
      arbitrary: nest(nest(anyElementArb, anyElementArb), anyElementArb),
      weight: 1,
    },
  ),
  5,
);

/**
 * One directive script cut in two at a random offset, the first part ending
 * one printed output and the second starting the next.
 */
export const splitPairArb: fc.Arbitrary<[string, string]> = fc
  .tuple(
    flatWellFormedOutputArb,
    fc.oneof(wellFormedDirectiveArb, oddDirectiveArb),
    flatWellFormedOutputArb,
    fc.nat(),
  )
  .map(([before, directive, after, offset]) => {
    const at = offset % (directive.length + 1);
    return [before + directive.slice(0, at), directive.slice(at) + after];
  });

/** Two printed outputs: a cut directive, or any two outputs. */
export const outputPairArb: fc.Arbitrary<[string, string]> = fc.oneof(
  { arbitrary: splitPairArb, weight: 3 },
  { arbitrary: fc.tuple(anyOutputArb, anyOutputArb), weight: 1 },
);

/**
 * What a page author writes between two neighboring build scripts: nothing,
 * whitespace, markup holding quotes and `>`, or text ending in `<` or `<` and
 * the start of `script`, which the next output must not finish into a tag.
 */
export const authoredSeparatorArb = fc.constantFrom(
  "",
  "",
  " ",
  "\n",
  "</li><li>",
  '<hr class="a > b">',
  "<p title='it>s'>x</p>",
  '<span data-q="it\'s">',
  "1 <",
  "<s",
  "a <scr",
  "<SCRIPT",
);

/**
 * What the splice writes between an authored `separator` and the next
 * output: an empty comment when `separator` ends in `<` or `<` and the start
 * of `script` in any case, so the output cannot finish it into a tag.
 */
export const spliceLead = (separator: string): string =>
  /<(?:s(?:c(?:r(?:i(?:pt?)?)?)?)?)?$/i.test(separator) ? "<!---->" : "";

/** The body of the authored server script P3 pages can hold, which the sidecar must stage as written. */
export const AUTHORED_SERVER_SOURCE =
  'export default () => "AUTHORED SERVER SCRIPT"';
/**
 * What a page author writes between two neighboring build scripts in P3:
 * `authoredSeparatorArb`, or an authored server script, as written or as
 * Prettier wraps it. Printed text right before it must never become part of
 * it.
 */
/** An authored server script as Prettier wraps it: an attribute per line, `>` on its own line. */
export const PRETTIER_AUTHORED_SERVER_SCRIPT = `<script\n  type="module"\n  data-bascik-server\n>${AUTHORED_SERVER_SOURCE}</script\n>`;
export const pageSeparatorArb = fc.oneof(
  { arbitrary: authoredSeparatorArb, weight: 3 },
  {
    arbitrary: fc.constantFrom(
      `<script data-bascik-server>${AUTHORED_SERVER_SOURCE}</script>`,
      PRETTIER_AUTHORED_SERVER_SCRIPT,
    ),
    weight: 1,
  },
);

/**
 * Two printed outputs around an authored server script, for the HTML
 * minifier: the first ends in an end tag with an unclosed quoted value, which
 * a browser stretches over the authored open tag up to its first `"`
 * (`</script x=">` and then `<script\n  type="`), and the second is a client
 * script. `minifyHtml` hoists what a browser reads as script elements to the
 * end of the page, so the authored open tag would land right before the
 * printed script's body.
 */
export const hoistOutputsArb: fc.Arbitrary<[string, string]> = fc.tuple(
  fc.constantFrom(
    '<script>x()</script x=">',
    '<p>a</p><script async>x()</SCRIPT\ttitle=">',
    '<script type="module">x()</script\nx="a>',
  ),
  fc.constantFrom(
    `<script async>${PAYLOAD}</script>`,
    `<p>b</p><script>${PAYLOAD}</script>`,
  ),
);

/**
 * A printed client script left open, which a browser stretches over the
 * authored server script after it: the JavaScript minifier reads the
 * authored open tag and body as part of the printed script's code.
 */
export const unclosedClientScriptArb = fc.constantFrom(
  "<script>var a = 1;",
  '<p>a</p><script type="module">const b = 2 ;',
  "<SCRIPT async>x ( )",
);

/** Text an author writes inside a build script's body, around the module's code. */
export const authoredBodyTextArb = fc.constantFrom(
  "",
  ' /* "a > b" */',
  " // '<p>' \"x\"",
  " /* <script data-bascik-build> */",
);

// ─── Later-pass recognizers ──────────────────────────────────────────────────

/**
 * The gate of the body and head passes, page-transpile.ts:93-95: another
 * `executeBuildScripts` pass runs while this finds a build script. The
 * arguments are a copy of that private line; the test reads page-transpile.ts
 * and fails when the line changes (`FIND_PENDING_BUILD_SCRIPT_LINE`).
 */
export const findPendingBuildScript = scriptDirectiveFinder([
  "data-bascik-build",
]);
/** The line in page-transpile.ts that `findPendingBuildScript` copies. */
export const FIND_PENDING_BUILD_SCRIPT_LINE =
  'const findPendingBuildScript = scriptDirectiveFinder(["data-bascik-build"]);';

/** What the request-time passes make of a page's final HTML. */
export interface RequestTimeReading {
  /** The scripts `extractServerScriptsToSidecar` stages (mints an id for) on this page. */
  staged: ServerScriptEntry[];
  /**
   * What the request planner does that no staged script asked for, and what
   * the stored page holds besides the placeholders the sidecar wrote, each
   * once, in plain words.
   */
  planner: string[];
  /**
   * What a host adapter's site graph serves that no staged script asked for:
   * `splitDistPageIntoSegments` with the check `readSiteGraph` makes
   * (`assertPageOwnsPlaceholders`), on the same stored page.
   */
  adapter: string[];
}

/** The placeholder `extractServerScriptsToSidecar` writes for an entry (server-sidecar.ts). */
const placeholderFor = (entry: ServerScriptEntry): string =>
  `<script type="text/bascik-server" data-bascik-server-id="${entry.id}"${entry.mode === "stream" ? " data-bascik-stream" : ""}></script>`;

/**
 * The page's final HTML through the request-time passes, as a production
 * server sees it: the sidecar (page-transpile.ts:612,
 * `extractServerScriptsToSidecar`) stages this page's server and stream
 * scripts as placeholders, and the planner (`planServerScripts`,
 * server-scripts.ts:281, run on every stored page at load, mem.ts:158)
 * resolves each placeholder's id in the process-wide sidecar registry, which
 * holds every page's entries (here: this page's, and one authored server
 * script of `FOREIGN_PAGE_PATH`). The planner should act only on the
 * placeholders this page's own sidecar pass minted, each once. The registry
 * is cleared before and after.
 *
 * The planner runs on the stored page the way mem.ts calls it, naming the
 * page; `viaMemoryStore` runs mem.ts's own `storePage` instead and reads the
 * plan it keeps, and `bindPage: false` leaves the page out (a control).
 */
export const readAtRequestTime = async (
  html: string,
  pageFile: string,
  {
    bindPage = true,
    viaMemoryStore = false,
  }: {
    /** Name the stored page to the planner, as mem.ts does; off only for a control. */
    bindPage?: boolean;
    /** Store the page with mem.ts's `storePage` and read the plan it computed. */
    viaMemoryStore?: boolean;
  } = {},
): Promise<RequestTimeReading> => {
  serverSidecarRegistry.clear();
  try {
    extractServerScriptsToSidecar(FOREIGN_PAGE_HTML, FOREIGN_PAGE_PATH);
    const minted: Record<string, ServerScriptEntry> = {};
    const stored = extractServerScriptsToSidecar(html, PAGE_PATH, minted);
    const planner: string[] = [];
    // The stored page holds exactly the placeholders the sidecar wrote, each
    // once, in the planner's own grammar.
    const written = new Map(
      Object.values(minted).map((entry) => [placeholderFor(entry), entry.id]),
    );
    const found = new Set<string>();
    for (const match of scanRequestScripts(stored, true)) {
      const element = stored.slice(match.start, match.end);
      const id = written.get(element);
      if (id === undefined)
        planner.push(
          `the stored page holds ${JSON.stringify(element)}, which the planner reads and the sidecar did not write`,
        );
      else if (found.has(id))
        planner.push(`the stored page holds placeholder ${id} twice`);
      else found.add(id);
    }
    for (const id of Object.keys(minted))
      if (!found.has(id))
        planner.push(
          `the stored page lost placeholder ${id}, which the sidecar wrote`,
        );
    try {
      const planned = new Set<string>();
      for (const segment of (
        await planStoredPage(stored, pageFile, bindPage, viaMemoryStore)
      ).segments) {
        if (segment.kind !== "script") continue;
        const id = segment.job.placeholderId;
        if (id === undefined)
          planner.push(
            `the request planner runs inline code ${JSON.stringify(segment.job.scriptContent)}`,
          );
        else if (!(id in minted))
          planner.push(
            `the request planner schedules placeholder ${id}, which this page never minted: ${serverScriptPagePath(id) ?? "no page"}'s server script ${JSON.stringify(segment.job.scriptContent)} runs on ${PAGE_PATH}`,
          );
        else if (planned.has(id))
          planner.push(
            `the request planner schedules this page's ${id} a second time`,
          );
        if (id !== undefined) planned.add(id);
      }
    } catch (error) {
      planner.push(
        `the request planner rejects the page (${(error as Error).message.split(". ")[0]}), so production --server refuses to start (server-prod.ts:239-257)`,
      );
    }
    const adapter: string[] = [];
    const { scriptIds } = splitDistPageIntoSegments(stored);
    try {
      assertPageOwnsPlaceholders(PAGE_PATH.slice("pages/".length), scriptIds);
      const served = new Set<string>();
      for (const id of scriptIds) {
        // readSiteGraph looks each id up in the sidecar, which holds every
        // page's entries, as the registry does here.
        if (!serverSidecarRegistry.getScript(id))
          throw new Error(
            `page "${PAGE_PATH}" references server script "${id}" that is missing from the sidecar.`,
          );
        if (!(id in minted))
          adapter.push(
            `the adapter's site graph serves placeholder ${id}, which this page never minted: ${serverScriptPagePath(id) ?? "no page"}'s server script runs on ${PAGE_PATH}`,
          );
        else if (served.has(id))
          adapter.push(
            `the adapter's site graph serves this page's ${id} a second time`,
          );
        served.add(id);
      }
    } catch (error) {
      adapter.push(
        `the adapter's site graph rejects the page (${(error as Error).message.split(". ")[0]}), so --target fails`,
      );
    }
    return { staged: Object.values(minted), planner, adapter };
  } finally {
    serverSidecarRegistry.clear();
  }
};

/**
 * The request planner's plan of the stored page: `planServerScripts` as
 * mem.ts calls it (with the page unless `bindPage` is off), or the plan
 * mem.ts's `storePage` itself computed and kept. A rejected plan throws.
 */
const planStoredPage = async (
  stored: string,
  pageFile: string,
  bindPage: boolean,
  viaMemoryStore: boolean,
): Promise<ServerScriptPlan> => {
  if (!viaMemoryStore)
    return planServerScripts(
      stored,
      pageFile,
      bindPage ? PAGE_PATH : undefined,
    );
  await mem.storePage({
    relativePagePath: PAGE_PATH,
    absolutePagePath: pageFile,
    pageContent: stored,
  });
  const plan = mem.getPageExact(getHttpPath(PAGE_PATH))?.serverScriptPlan;
  if (plan && "error" in plan) throw plan.error;
  // No plan kept: the page runs nothing at request time.
  return (
    plan ??
    ({ segments: [] as ServerScriptPlan["segments"] } as ServerScriptPlan)
  );
};

/** What the gate, the sidecar and the planner find in `html`, in plain words; empty when nothing. */
export const pureRecognitions = async (
  html: string,
  pageFile: string,
): Promise<{
  gate: string[];
  sidecar: string[];
  planner: string[];
  adapter: string[];
}> => {
  const pending = findPendingBuildScript(html);
  const { staged, planner, adapter } = await readAtRequestTime(html, pageFile);
  return {
    gate:
      pending === -1
        ? []
        : [
            `the body-pass gate (page-transpile.ts:93) finds a build script at ${pending}: ${JSON.stringify(html.slice(pending, pending + 60))}`,
          ],
    sidecar: staged.map(
      (entry) =>
        `extractServerScriptsToSidecar stages a ${entry.mode} script whose source is ${JSON.stringify(entry.source)}`,
    ),
    planner,
    adapter,
  };
};

/** Removal under test: the real `removeOutputDirectives` or a candidate. */
export type DirectiveRemoval = (html: string) => { html: string };
