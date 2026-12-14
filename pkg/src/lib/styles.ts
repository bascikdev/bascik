import { readFile } from "node:fs/promises";
import { withOpenFileSlot } from "./open-file-limit.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { minifyAttributeName } from "./names.ts";
import { maskCssSyntax } from "./css-tokenizer.ts";
import {
  createContentShield,
  shieldElementContents,
  shieldHtmlComments,
} from "./shielding.ts";
import { readStartTagAttributes } from "./html-scanner.ts";
import {
  createMarkerWalk,
  createOpenTagScanner,
  findMarkerAnchors,
  isRegexWhitespace,
  openTagsOf,
  replaceScannedElements,
  replaceSpans,
  type OpenTagMatch,
  type OpenTagScanner,
} from "./element-content-scan.ts";

/** `[\w.:-]` */
const isElementSelectorNameCode = (code: number): boolean =>
  (code >= 0x61 && code <= 0x7a) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x30 && code <= 0x3a) || // digits and `:`
  code === 0x5f ||
  code === 0x2d ||
  code === 0x2e;

/**
 * `<(names)(?![\w.:-])(?:[^>"']|"[^"]*"|'[^']*')*>` (flags `gis`) for
 * lowercase names made of `[\w:-]`, in linear time: such a name matches
 * only where it is the whole `[\w.:-]` run after the `<`.
 */
const elementOpenTags = (
  html: string,
  names: ReadonlySet<string>,
): OpenTagScanner =>
  createOpenTagScanner(html, (start) => {
    let index = start + 1;
    while (isElementSelectorNameCode(html.charCodeAt(index))) index++;
    return index > start + 1 &&
      names.has(html.slice(start + 1, index).toLowerCase())
      ? index
      : -1;
  });
import type { BascikComponent } from "./types.ts";
import { decodeSource, stripBom } from "./source-text.ts";
import { recordSourceHash, type SourceHashes } from "./source-hashes.ts";
import {
  forgetUnreadableSourceFile,
  reportUnreadableSourceFile,
  UnreadableSourceError,
} from "./unreadable-source.ts";

/**
 * The class Bascik generates for an element selector: `p { }` in component
 * `card` becomes `.b_el_card_p`, and the class is added to every `<p>` in the
 * template. Components have no shadow DOM, so a bare `p { }` would style
 * every paragraph on the page; a class keeps the rule inside the component.
 *
 * The head `b_el_` differs from the authored head on purpose: an authored
 * class `.el__p` becomes `bascik__card__el__p`, which an element rule can
 * never produce, so the two rules never merge. `scopeKey` is the component
 * name, or `<name>__<instanceId>` when the component needs per-instance CSS.
 * Under `minify.identifiers` the name is hashed to `b` plus 11 Base62
 * characters, which cannot contain `_`, so a hash never equals a readable
 * generated name.
 */
export const elementSelectorClassName = (
  scopeKey: string,
  tagName: string,
): string => minifyAttributeName(`b_el_${scopeKey}_${tagName}`);

/**
 * The class Bascik generates for an `#id` selector: `#btn { }` in component
 * `card` becomes `.b_id_card_btn`, added to the element whose `id` is `btn`.
 * The `id` itself is scoped per instance (`bascik__card__<instanceId>__btn`),
 * so a selector naming it could only style one instance; a class shared by
 * every instance styles them all. See `elementSelectorClassName` for the head.
 */
export const idSelectorClassName = (scopeKey: string, idName: string): string =>
  minifyAttributeName(readableIdSelectorClassName(scopeKey, idName));

/**
 * `idSelectorClassName` before `minify.identifiers` hashes it. The hash is a
 * function of this string, so two pairs share a hash exactly when they share
 * this name (`generated-id-classes.ts` checks that across the site).
 */
export const readableIdSelectorClassName = (
  scopeKey: string,
  idName: string,
): string => `b_id_${scopeKey}_${idName}`;

// CSS unit keywords that are not valid HTML element names.  A CSS syntax
// error (e.g. breaking `0.7rem 1em` across two lines) can place a unit
// keyword at column 0 where the element-selector regex would otherwise
// match it and produce a garbled scoped class name.
// Also includes CSS @keyframes pseudo-selectors (`from`, `to`) which are
// never HTML element names and must not be converted to scoped classes.
const CSS_UNIT_KEYWORDS = new Set([
  // Relative length
  "rem",
  "ex",
  "rex",
  "cap",
  "rcap",
  "ch",
  "rch",
  "ic",
  "ric",
  "lh",
  "rlh",
  // Viewport
  "vw",
  "vh",
  "vmin",
  "vmax",
  "svw",
  "svh",
  "svmin",
  "svmax",
  "dvw",
  "dvh",
  "dvmin",
  "dvmax",
  "lvw",
  "lvh",
  "lvmin",
  "lvmax",
  // Container query
  "cqw",
  "cqh",
  "cqi",
  "cqb",
  "cqmin",
  "cqmax",
  // Absolute length
  "px",
  "cm",
  "mm",
  "in",
  "pt",
  "pc",
  // Angle
  "deg",
  "rad",
  "grad",
  "turn",
  // Time  (note: "s" IS an HTML element, so it is intentionally omitted)
  "ms",
  // Frequency
  "hz",
  "khz",
  // Resolution
  "dpi",
  "dpcm",
  "dppx",
  // CSS @keyframes pseudo-selectors — not HTML elements
  "from",
  "to",
  // Root/structural elements — never inside a component; must not be hashed
  // so that cross-boundary selectors like `html[data-theme="light"] .class`
  // compile correctly in component CSS.
  "html",
  "body",
  "head",
]);

/**
 * `css.replace(pattern, ...)` for a pattern capturing `(prefix)(element)`,
 * replacing a match only when the first `{`, `}` or `;` after it is a `{`:
 * what `(?=[^{};]*\{)` answered, the test that an element name sits in
 * selector position. The lookahead rescanned to the next stop from every
 * candidate, quadratic in a long selector list or a long run of text without
 * a stop; match ends only grow, so one forward cursor answers them all in a
 * single scan.
 *
 * With `outsideParens`, a match is also refused when it starts inside
 * parentheses (`h2` in `:is(p, h2)`, `0` in `rgb(0, 0, 0)`), inside an
 * attribute selector (`xlink|href` in `a[ xlink|href ]`) or at an escaped
 * character (the comma of `.cols-\[1fr\,auto\]`). A second forward cursor
 * counts the parentheses and brackets open since the last `{`, `}` or `;`,
 * so a `(...)`
 * later in the list (`h1, h2:not(.lead), h3`) does not hide the elements
 * before it.
 *
 * A match never spans a stop past its first character (only an escaped one
 * inside a scoped class name), so a match the lookahead refused lies in a
 * stretch where every other match is refused too, and skipping over it
 * changes no result.
 */
const replaceInSelectorPosition = (
  css: string,
  pattern: RegExp,
  outsideParens: boolean,
  convert: (prefix: string, elementName: string) => string,
): string => {
  // The first stop at or after the last match end asked about.
  let stop = -1;
  // The parentheses open at `depthAt`, counted from the last stop before it.
  let depth = 0;
  let depthAt = 0;
  return css.replace(
    pattern,
    (match: string, prefix: string, elementName: string, offset: number) => {
      if (outsideParens) {
        for (; depthAt < offset; depthAt++) {
          const code = css.charCodeAt(depthAt);
          if (code === 92 /* \ */) depthAt++;
          else if (code === 40 /* ( */ || code === 91 /* [ */) depth++;
          else if (code === 41 /* ) */ || code === 93 /* ] */)
            depth = Math.max(0, depth - 1);
          else if (
            code === 123 /* { */ ||
            code === 125 /* } */ ||
            code === 59 /* ; */
          )
            depth = 0;
        }
        // Past `offset` means a backslash escapes the match's first character.
        if (depth > 0 || depthAt > offset) return match;
      }
      const end = offset + match.length;
      if (end > stop) {
        stop = end;
        for (; stop < css.length; stop++) {
          const code = css.charCodeAt(stop);
          if (
            code === 123 /* { */ ||
            code === 125 /* } */ ||
            code === 59 /* ; */
          )
            break;
        }
      }
      return css.charCodeAt(stop) === 123
        ? convert(prefix, elementName)
        : match;
    },
  );
};

export const convertCssElementSelectorsToClasses = (
  css: string,
  componentName: string,
): { css: string; elementsConvertedClasses: string[] } => {
  // Deduplicate: use a Set so the same element name is only pushed once even
  // if it appears in multiple selector passes.  addElementClassesInHtml loops
  // over this list, so duplicates would inject the class twice.
  const seen = new Set<string>();
  const elementsConvertedClasses: string[] = [];

  const toClass = (authoredName: string): string => {
    // CSS unit keywords (rem, vw, px, …) are not HTML elements.  A syntax
    // error in the user's CSS can place them at column 0 where the regex
    // would otherwise match.  Return unchanged so the unit is preserved as-is.
    // HTML element names are ASCII case-insensitive in selectors and in
    // markup, so `H2`, `h2` and `<H2>` all share the lowercase class.
    const elementName = authoredName.toLowerCase();
    if (CSS_UNIT_KEYWORDS.has(elementName)) return authoredName;
    if (!seen.has(elementName)) {
      seen.add(elementName);
      elementsConvertedClasses.push(elementName);
    }
    return `.${elementSelectorClassName(componentName, elementName)}`;
  };

  // Shield strings and url() contents so braces or commas inside string
  // literals (e.g. `content: "p {"` or `[data-x="a { b"]`) never trigger
  // element-selector lookaheads.
  const { css: stringShielded, restore: restoreStrings } =
    shieldCssStrings(css);
  // Shield at-rule preludes too (`@media screen, print`, a wrapped
  // `@supports (a)\n  and (b)`, `@keyframes\nfade`): their keywords sit in
  // selector position for the passes below and would become element classes.
  // `@scope` is left visible because its prelude holds real selectors.
  const { css: shielded, restore: restorePreludes } =
    shieldAtRulePreludes(stringShielded);
  const restore = (value: string): string =>
    restoreStrings(restorePreludes(value));

  // Pass 1: standalone element selectors after a selector boundary.
  // Handles top-level rules and indented selectors inside at-rules:
  //   p { }
  //   @media (...) { p { } }
  //   p:hover { }
  //   tr:nth-child(2n+1) { }
  //   p:not(.lead) { }
  // The context-aware lookahead confirms we are still in selector position.
  // Element names start with a letter (`[a-z][a-z1-6]*`), so @keyframes stops
  // such as `40%` or `0%, 100%` are never mistaken for element selectors.
  const prefixed = (prefix: string, elementName: string): string =>
    `${prefix}${toClass(elementName)}`;
  let result = replaceInSelectorPosition(
    shielded,
    /(^\s*|[;{}]\s*)([a-z][a-z1-6]*)(?![\w|-])/gim,
    false,
    prefixed,
  );

  // Pass 2: same-line comma-separated selector list, e.g. `h1, h2 { }`.
  // Multi-line lists (`h1,\nh2`) are already handled by Pass 1.
  // Two checks confirm selector position:
  //   - In selector context, `{` follows before any `;` or `}`; a property
  //     value ends at a `;` or `}` first.
  //   - The comma is outside parentheses, which keeps the pass out of :is(),
  //     :where(), :has() and :not() arguments (h2 in `:is(p, h2)`) and out of
  //     functions in a value. A `(...)` after the comma is no obstacle, so
  //     every element of `h1, h2:not(.lead), li:nth-child(2)` is converted.
  result = replaceInSelectorPosition(
    result,
    /(,[ \t]*)([a-z][a-z1-6]*)(?![\w|-])/gi,
    true,
    prefixed,
  );

  // Pass 3: element selectors in CSS nesting context (W3C CSS Nesting Module).
  // Handles:
  //   - Explicit nesting: `& p { }`, `& > h2 { }`, `&>h2 { }`, `& + li { }`, `& ~ span { }`.
  //   - `&` followed by pseudo-classes, pseudo-elements or attribute
  //     selectors, then a combinator: `&:hover p { }`, `&[open] > summary { }`
  //     (the same chain Pass 4 accepts after a scoped class).
  //   - 2023 Relaxed direct combinator nesting without explicit `&`:
  //     `> h2 { }`, `+ li { }`, `~ span { }`.
  result = replaceInSelectorPosition(
    result,
    /(&(?:(?:::?[a-z-]+(?:\([^){};]*\))?|\[[^\]{};]*\])+(?:\s*[>+~]\s*|\s+)|\s*(?:[>+~]\s*)?))([a-z][a-z1-6]*)(?![\w|-])/gi,
    false,
    prefixed,
  );
  result = replaceInSelectorPosition(
    result,
    /((?:^|[;{}])\s*[>+~]\s*)([a-z][a-z1-6]*)(?![\w|-])/gi,
    false,
    prefixed,
  );

  // Pass 3b: namespaced type selectors (Selectors Level 4 `ns|E`, `*|E`,
  // `|E`). The prefix names a namespace declared with `@namespace`, not an
  // element, so the passes above refuse a name followed by `|`. The type
  // keeps its namespace and gains the element class (`svg|rect` becomes
  // `svg|rect.b_el_card_rect`): a class cannot follow `ns|` on its own, and
  // keeping the type keeps the namespace check. `ns|*` is a universal
  // selector and, like `*`, stays as written. Brackets and parentheses are
  // skipped, so `[xlink|href]` and `:is(svg|rect)` are untouched.
  result = replaceInSelectorPosition(
    result,
    /((?:^|[\s;{},>+~&])(?:[a-z_][\w-]*|\*)?\|)([a-z][a-z1-6]*)(?![\w|-])/gim,
    true,
    (prefix, elementName) => {
      const elementClass = toClass(elementName);
      return elementClass.startsWith(".")
        ? `${prefix}${elementName}${elementClass}`
        : `${prefix}${elementName}`;
    },
  );

  // Pass 4: element selectors that are descendants of an already-scoped class.
  // Handles `.foo p {}`, `.foo > h2 {}`, `.foo>h2 {}`, `.foo + li {}`, `.foo ~ span {}`,
  // and elements following pseudo-classes/attributes (`.foo:checked + label {}`).
  //
  // After class scoping, class names become `bascik__…__foo`, the classes
  // generated for `#id` and element selectors `b_id_…` and `b_el_…`, or a
  // 12-character hash when identifier minification is enabled. Matching the
  // class selector itself keeps the anchor in selector position. The negative
  // lookahead `(?![\w-])` prevents
  // matching the start of another scoped class name (e.g. `bascik__comp__bar`)
  // or a prefix of a hyphenated custom element such as `code-block`.
  //
  // An escape in a scoped name is one unit: a hex escape takes up to six
  // digits and the one whitespace that ends it (`.a\1 b` is the class
  // `a<U+0001>b`, never `.a\1` and an element `b`), written so each step has
  // exactly one way to match.
  //
  // Note: this pass only applies after Pass 1 has scoped the class selector.
  // Every argument and attribute scan stops at `{`, `}` or `;`: a missing `)`
  // or `]` (a typo) would otherwise rescan the rest of the stylesheet from
  // each scoped class, which is quadratic.
  //
  // Each round converts the next element of a descendant chain
  // (`.card p span` takes two), so a stylesheet costs one pass per level of
  // its deepest chain: linear for any realistic depth, quadratic only for a
  // single selector chaining thousands of elements.
  let previousResult: string;
  do {
    previousResult = result;
    // The `:is(` argument is checked for a scoped class with a lazy
    // lookahead and read once: two `[^){};]*` runs around the class
    // backtracked over every class in an unclosed argument (quadratic).
    // A scoped class name may carry a CSS hex escape (`\31 `), which
    // consumes one whitespace after it; that space is part of the name, not
    // a descendant combinator.
    result = replaceInSelectorPosition(
      result,
      /((?:\.(?:(?:bascik__|b_(?:el|id)_)(?:[\w-]|\\(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{1,5}(?![0-9a-fA-F]))(?:[ \t\n\r\f]|(?![ \t\n\r\f]))|\\[^\n0-9a-fA-F])+|b[0-9a-zA-Z]{11})|:(?:is|where|has|not)\((?=[^){};]*?\.(?:bascik__[\w-]|b_(?:el|id)_[\w-]|b[0-9a-zA-Z]{11}))[^){};]*\))(?:::[a-z-]+|:[a-z-]+(?:\([^){};]*\))?|\[[^\]{};]*\])*(?:\s*[>+~]\s*|\s+)(?:\*(?:\s*[>+~]\s*|\s+))*)([a-z][a-z1-6]*)(?![\w|-])/gi,
      false,
      prefixed,
    );
  } while (result !== previousResult);

  return { css: restore(result), elementsConvertedClasses };
};

const HTML_WHITESPACE = new Set([" ", "\t", "\n", "\r", "\f"]);

/**
 * The quoted attribute values of one open tag, as `[start, end]` index pairs
 * of their opening and closing quotes. Follows the HTML tokenizer: a quote
 * opens a value only right after `=` (and optional whitespace), the value
 * ends at the next matching quote, and backslashes are plain characters.
 * A quote anywhere else (inside an attribute name or an unquoted value) is
 * an ordinary character. An unquoted value runs to whitespace or `>`, so an
 * `=` inside it (`data-x=a"b="`) opens no new value.
 */
export const quotedAttributeValueRanges = (
  openTag: string,
): Array<{ start: number; end: number }> => {
  const ranges: Array<{ start: number; end: number }> = [];
  let afterEquals = false;
  for (let j = 0; j < openTag.length; j++) {
    const char = openTag[j];
    if (!afterEquals) {
      if (char === "=") afterEquals = true;
      continue;
    }
    if (HTML_WHITESPACE.has(char)) continue;
    afterEquals = false;
    if (char === '"' || char === "'") {
      const end = openTag.indexOf(char, j + 1);
      if (end === -1) {
        ranges.push({ start: j, end: openTag.length });
        break;
      }
      ranges.push({ start: j, end });
      j = end;
    } else if (char !== ">") {
      // An unquoted value: skip to its last character.
      while (
        j + 1 < openTag.length &&
        openTag[j + 1] !== ">" &&
        !HTML_WHITESPACE.has(openTag[j + 1])
      )
        j++;
    }
  }
  return ranges;
};

/**
 * Helper to inject or append a scoped class onto an open HTML tag without
 * corrupting class-like text nested inside other attribute values.
 */
export const injectClassIntoTag = (
  openTag: string,
  className: string,
): string => {
  if (!/\sclass\s*=/i.test(openTag)) {
    return openTag.replace(
      /^<[a-zA-Z0-9-]+/i,
      (tagHead) => `${tagHead} class="${className}"`,
    );
  }
  const stringRanges = quotedAttributeValueRanges(openTag);

  let replaced = false;
  let finalStr = "";
  const attrRegexG =
    /(?:\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*?))(?=\s|\/>|>|$)/gi;
  let match;

  while (!replaced && (match = attrRegexG.exec(openTag)) !== null) {
    const matchStart = match.index;
    const isInside = stringRanges.some(
      (r) => matchStart > r.start && matchStart < r.end,
    );
    if (!isInside) {
      const rawUnquoted = match[3];
      // An unquoted value is read up to whitespace or `>`, as browsers do,
      // so it can hold `=` and quotes (`class=a"b`): quote it with the
      // quote it does not hold, or encode `"` when it holds both.
      const classQuote =
        match[2] !== undefined ||
        (rawUnquoted?.includes('"') && !rawUnquoted.includes("'"))
          ? "'"
          : '"';
      const trailingSlash =
        rawUnquoted !== undefined && rawUnquoted.endsWith("/") ? "/" : "";
      const unquotedClean =
        rawUnquoted !== undefined && rawUnquoted.endsWith("/")
          ? rawUnquoted.slice(0, -1)
          : rawUnquoted;
      const classVal =
        match[1] ??
        match[2] ??
        (classQuote === '"'
          ? unquotedClean?.replaceAll('"', "&quot;")
          : unquotedClean) ??
        "";
      finalStr =
        openTag.substring(0, matchStart) +
        ` class=${classQuote}${classVal ? classVal + " " : ""}${className}${classQuote}${trailingSlash}` +
        openTag.substring(matchStart + match[0].length);
      replaced = true;
    }
  }

  if (!replaced) {
    finalStr = openTag.replace(
      /^<[a-zA-Z0-9-]+/i,
      (tagHead) => `${tagHead} class="${className}"`,
    );
  }
  return finalStr;
};

const shieldNonMarkupHtml = (
  html: string,
): { html: string; restore: (value: string) => string } => {
  const commentShield = shieldHtmlComments(html);
  const rawText = shieldElementContents(commentShield.html, [
    "script",
    "style",
    "textarea",
  ]);
  return {
    html: rawText.html,
    restore: (value: string) => commentShield.restore(rawText.restore(value)),
  };
};

/**
 * If a component's css styles any element, add bascik classes to those elements
 */
export const addElementClassesInHtml = (
  componentHtml: string,
  componentName: string,
  elementsConvertedClasses: string[] = [],
): string => {
  if (elementsConvertedClasses.length === 0) return componentHtml;
  const shielded = shieldNonMarkupHtml(componentHtml);
  const elementClassMap = new Map<string, string>();
  const escapedElements: string[] = [];
  for (const element of elementsConvertedClasses) {
    const lower = element.toLowerCase();
    if (!elementClassMap.has(lower)) {
      elementClassMap.set(
        lower,
        elementSelectorClassName(componentName, element),
      );
      escapedElements.push(element.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    }
  }
  const replaceTag = (openTag: string, tagName: string): string => {
    const bascikClassName = elementClassMap.get(tagName.toLowerCase());
    return bascikClassName
      ? injectClassIntoTag(openTag, bascikClassName)
      : openTag;
  };
  // Element names from CSS selectors are `[a-z][a-z1-6]*`; any other name
  // keeps the regex, which is quadratic on openers that never reach `>`.
  if ([...elementClassMap.keys()].every((name) => /^[\w:-]+$/.test(name))) {
    const html = shielded.html;
    return shielded.restore(
      replaceSpans(
        html,
        openTagsOf(elementOpenTags(html, new Set(elementClassMap.keys()))),
        (openTag, { start, chainStart }) =>
          replaceTag(openTag, html.slice(start + 1, chainStart)),
      ),
    );
  }
  // nosemgrep javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  const combinedPattern = new RegExp(
    `<(${escapedElements.join("|")})(?![\\w.:-])(?:[^>"']|"[^"]*"|'[^']*')*>`,
    "gis",
  );
  const result = shielded.html.replace(combinedPattern, replaceTag);
  return shielded.restore(result);
};

// `@keyframes` or a vendor-prefixed `@-webkit-keyframes`, in any case (an
// at-rule name is ASCII case-insensitive). The prefixed rule declares the
// name a prefixed `-webkit-animation` refers to, so both are scoped.
const KEYFRAMES_AT_RULE = /@(?:-[a-z]+-)?keyframes/i;

export const getKeyframeNames = (css: string): string[] | null => {
  if (!KEYFRAMES_AT_RULE.test(css)) return null;
  // Anchor on the @keyframes at-rule itself so only the declared animation
  // name is captured — never `from`/`to`/percentage selectors or idents that
  // merely appear later in the stylesheet. Full CSS ident: [\w-]+ covers
  // dashed (fade-in), digit (spin2), and uppercase (pulseFast) names.
  const { css: shielded } = shieldCssStrings(css);
  const matches = shielded.matchAll(
    /@(?:-[a-z]+-)?keyframes\s+([\w-]+)\s*\{/gi,
  );
  const names = [...new Set([...matches].map((m) => m[1]))];
  return names.length ? names : null;
};

const scopeAnimationShorthandValue = (
  value: string,
  scopedNames: Map<string, string>,
): string => {
  const TIMING_KEYWORDS = new Set([
    "ease",
    "ease-in",
    "ease-out",
    "ease-in-out",
    "linear",
    "step-start",
    "step-end",
  ]);
  const DIRECTION_KEYWORDS = new Set([
    "normal",
    "reverse",
    "alternate",
    "alternate-reverse",
  ]);
  const FILL_MODE_KEYWORDS = new Set(["none", "forwards", "backwards", "both"]);
  const PLAY_STATE_KEYWORDS = new Set(["running", "paused"]);
  const ITERATION_KEYWORDS = new Set(["infinite"]);

  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));

  return parts
    .map((single) => {
      type Token =
        | { type: "func"; raw: string; start: number; end: number }
        | { type: "ident"; value: string; start: number; end: number }
        | { type: "number"; raw: string; start: number; end: number }
        | { type: "other"; raw: string; start: number; end: number };

      const tokens: Token[] = [];
      let i = 0;
      while (i < single.length) {
        const ch = single[i];
        if (/\s/.test(ch)) {
          i++;
          continue;
        }
        const numericMatch =
          /^([+-]?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?)(%|[A-Za-z_][\w-]*)?/.exec(
            single.slice(i),
          );
        if (numericMatch) {
          const raw = numericMatch[0];
          const tokenStart = i;
          const end = i + raw.length;
          tokens.push({
            type: numericMatch[2] ? "other" : "number",
            raw,
            start: tokenStart,
            end,
          });
          i = end;
          continue;
        }
        const identMatch =
          /^(?:--[A-Za-z0-9_-]+|-[A-Za-z_][\w-]*|[A-Za-z_][\w-]*)/.exec(
            single.slice(i),
          );
        if (identMatch) {
          const name = identMatch[0];
          const tokenStart = i;
          const afterIdent = i + name.length;
          if (single[afterIdent] === "(") {
            let funcDepth = 1;
            let j = afterIdent + 1;
            while (j < single.length && funcDepth > 0) {
              if (single[j] === "(") funcDepth++;
              else if (single[j] === ")") funcDepth--;
              j++;
            }
            tokens.push({
              type: "func",
              raw: single.slice(tokenStart, j),
              start: tokenStart,
              end: j,
            });
            i = j;
            continue;
          } else {
            tokens.push({
              type: "ident",
              value: name,
              start: tokenStart,
              end: afterIdent,
            });
            i = afterIdent;
            continue;
          }
        }
        const tokenStart = i;
        while (
          i < single.length &&
          !/\s/.test(single[i]) &&
          !/^[+-]?(?:\d*\.\d+|\d+)/.test(single.slice(i)) &&
          !/^(?:--[A-Za-z0-9_-]|-[A-Za-z_]|[A-Za-z_])/.test(single.slice(i))
        ) {
          i++;
        }
        tokens.push({
          type: "other",
          raw: single.slice(tokenStart, i),
          start: tokenStart,
          end: i,
        });
      }

      let timingConsumed = false;
      let directionConsumed = false;
      let fillModeConsumed = false;
      let playStateConsumed = false;
      let iterationConsumed = false;
      const nonNameOffsets = new Set<number>();

      for (const token of tokens) {
        if (token.type === "func") {
          if (
            !timingConsumed &&
            /^(?:linear|cubic-bezier|steps)\(/i.test(token.raw)
          ) {
            timingConsumed = true;
          }
          continue;
        }
        if (token.type === "number") {
          iterationConsumed = true;
          continue;
        }
        if (token.type === "ident") {
          const lower = token.value.toLowerCase();
          if (!timingConsumed && TIMING_KEYWORDS.has(lower)) {
            nonNameOffsets.add(token.start);
            timingConsumed = true;
          } else if (!directionConsumed && DIRECTION_KEYWORDS.has(lower)) {
            nonNameOffsets.add(token.start);
            directionConsumed = true;
          } else if (!fillModeConsumed && FILL_MODE_KEYWORDS.has(lower)) {
            nonNameOffsets.add(token.start);
            fillModeConsumed = true;
          } else if (!playStateConsumed && PLAY_STATE_KEYWORDS.has(lower)) {
            nonNameOffsets.add(token.start);
            playStateConsumed = true;
          } else if (!iterationConsumed && ITERATION_KEYWORDS.has(lower)) {
            nonNameOffsets.add(token.start);
            iterationConsumed = true;
          }
        }
      }

      let out = "";
      let last = 0;
      for (const token of tokens) {
        out += single.slice(last, token.start);
        if (token.type === "ident") {
          if (
            !nonNameOffsets.has(token.start) &&
            scopedNames.has(token.value)
          ) {
            out += scopedNames.get(token.value);
          } else {
            out += token.value;
          }
        } else {
          out += token.raw;
        }
        last = token.end;
      }
      out += single.slice(last);
      return out;
    })
    .join(",");
};

export const prefixKeyframes = (css: string, componentName: string): string => {
  const keyframeNames = getKeyframeNames(css);
  if (!Array.isArray(keyframeNames)) return css;
  const scopedNames = new Map<string, string>();
  for (const name of keyframeNames) {
    // Skip names that are already scoped — prevents double-scoping when the
    // pipeline runs more than once on the same CSS.
    if (name.startsWith("bascik__")) continue;
    scopedNames.set(
      name,
      minifyAttributeName(`bascik__${componentName}__keyframe__${name}`),
    );
  }
  if (scopedNames.size === 0) return css;
  // Scope @keyframes declarations and animation / animation-name property values
  // (a declaration starts after `{`, `;`, or a nested rule's `}`, and its value
  // ends at `;` or `}`, never at a `{`) so a keyframe named `color`, `flex`, `grid`, or `in` never clobbers CSS
  // property names, unrelated declarations, or selectors.
  const { css: shielded, restore } = shieldCssStrings(css);
  const replaced = shielded
    .replace(
      /(@(?:-[a-z]+-)?keyframes\s+)([\w-]+)(?=\s*\{)/gi,
      (_match, prefix: string, name: string) =>
        `${prefix}${scopedNames.get(name) ?? name}`,
    )
    .replace(
      /((?:^|[;{}])\s*(?:-[a-z]+-)?animation-name\s*:\s*)([^;{}]+)(?=[;}]|(?![\s\S]))/gi,
      (_match, prefix: string, value: string) =>
        `${prefix}${value.replace(
          /(?<![@.\w#-])([\w-]+)(?![\w(-])/g,
          (name: string) => scopedNames.get(name) ?? name,
        )}`,
    )
    .replace(
      /((?:^|[;{}])\s*(?:-[a-z]+-)?animation\s*:\s*)([^;{}]+)(?=[;}]|(?![\s\S]))/gi,
      (_match, prefix: string, value: string) =>
        `${prefix}${scopeAnimationShorthandValue(value, scopedNames)}`,
    );
  return restore(replaced);
};

// An `[id]` attribute selector (`[id]`, `[ ID ]`, `[id="x"]`, `[id~=x]`), but
// not a longer attribute name such as `[id-ref]` or `[idx]`.
const ID_ATTRIBUTE_SELECTOR = /\[\s*id\s*(?:[~|^$*]?=|\])/i;

/** Split a selector list at its top-level commas (not inside `()` or `[]`). */
const splitSelectorList = (selectorList: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let partStart = 0;
  for (let i = 0; i < selectorList.length; i++) {
    const char = selectorList[i];
    if (char === "(" || char === "[") depth++;
    else if ((char === ")" || char === "]") && depth > 0) depth--;
    else if (char === "," && depth === 0) {
      parts.push(selectorList.slice(partStart, i));
      partStart = i + 1;
    }
  }
  parts.push(selectorList.slice(partStart));
  return parts;
};

/** The index just past the `}` that closes the block opened at `open`. */
const blockEnd = (css: string, open: number): number => {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return i + 1;
  }
  return css.length;
};

export const removeIdSelectors = (css: string): string => {
  if (!ID_ATTRIBUTE_SELECTOR.test(css)) return css;
  // Strips the [id] / [id="…"] attribute-selector form which cannot be
  // reliably scoped without DOM wrapping.  The hash form (#foo) is now
  // handled by convertCssIdSelectorsToClasses.
  // Shield string literals first so a `}` inside a quoted value (e.g.
  // content: "x}y") can't end a block early.
  const { css: shielded, restore } = shieldCssStrings(css);
  let result = "";
  let copiedTo = 0;
  // A rule prelude is the text from the last `{`, `}` or `;` to the next `{`.
  let preludeStart = 0;
  for (let i = 0; i < shielded.length; i++) {
    const char = shielded[i];
    if (char === ";" || char === "}") {
      preludeStart = i + 1;
      continue;
    }
    if (char !== "{") continue;
    const prelude = shielded.slice(preludeStart, i);
    const selectorStart =
      preludeStart + (prelude.length - prelude.trimStart().length);
    preludeStart = i + 1;
    // At-rule preludes (`@supports selector([id])`) are not selectors.
    if (shielded[selectorStart] === "@" || !ID_ATTRIBUTE_SELECTOR.test(prelude))
      continue;
    const keptSelectors = splitSelectorList(prelude)
      .filter((part) => !ID_ATTRIBUTE_SELECTOR.test(part))
      .map((part) => part.trim())
      .filter(Boolean);
    result += shielded.slice(copiedTo, selectorStart);
    if (keptSelectors.length > 0) {
      result += `${keptSelectors.join(", ")} `;
      copiedTo = i;
    } else {
      // Drop the whole rule, nested blocks included.
      copiedTo = blockEnd(shielded, i);
      i = copiedTo - 1;
      preludeStart = copiedTo;
    }
  }
  return restore(result + shielded.slice(copiedTo));
};

// ─── CSS #id Selector → Class Conversion ─────────────────────────────────────

/**
 * The `#id` selector `convertCssIdSelectorsToClasses` rewrites, on masked CSS.
 * The name may hold CSS escapes (`#my\.id`, `#my\2e id`), so an id with a
 * CSS-special character is one selector; `idNameOf` decodes it.
 * Built lazily: `CSS_ESCAPE_SOURCE` is declared further down this module.
 */
let cssIdSelectorPattern: RegExp | undefined;
const cssIdSelectors = (): RegExp => {
  cssIdSelectorPattern ??= new RegExp(
    String.raw`#((?:[a-zA-Z]|${CSS_ESCAPE_SOURCE})(?:[a-zA-Z0-9_-]|${CSS_ESCAPE_SOURCE})*)(?=[^{};]*\{)`,
    "g",
  );
  cssIdSelectorPattern.lastIndex = 0;
  return cssIdSelectorPattern;
};

/** The id an `#id` selector's (possibly escaped) name stands for. */
const idNameOf = (raw: string): string => unescapeCssIdentifier(raw);

/**
 * The ids the `#id` selectors in `css` name, in first-seen order: exactly the
 * ids `convertCssIdSelectorsToClasses` turns into generated classes. Used by
 * the site-wide generated class collision check, which needs the names
 * without building them.
 */
export const cssIdSelectorNames = (css: string): string[] => {
  if (!css.includes("#")) return [];
  const { masked } = maskCssSyntax(css, { keepUrlArguments: false });
  const names = new Set<string>();
  for (const match of masked.matchAll(cssIdSelectors()))
    names.add(idNameOf(match[1]));
  return [...names];
};

/**
 * The offset in `css` of the first `#id` selector naming `idName`, or -1.
 * For locating an error, so it runs only when one is reported.
 */
export const cssIdSelectorOffset = (css: string, idName: string): number => {
  if (!css.includes("#")) return -1;
  const { masked, restore } = maskCssSyntax(css, { keepUrlArguments: false });
  for (const match of masked.matchAll(cssIdSelectors())) {
    // A mask token ends before the `#`, so the restored prefix is the
    // original text up to the selector.
    if (idNameOf(match[1]) === idName)
      return restore(masked.slice(0, match.index)).length;
  }
  return -1;
};

/**
 * Convert CSS hash ID selectors (`#idName { … }`) to component-scoped class
 * selectors, then inject the generated class onto the matching HTML element.
 *
 * Context-aware approach
 * ───────────────────────
 * The regex uses a lookahead to identify SELECTOR position vs VALUE position:
 *
 *   /#(name)(?=[^{};]*\{)/g   (name may hold CSS escapes: `#my\.id`)
 *
 * In selector position the next `{` appears before any `;` or `}`.
 * In value position (color declarations, gradient functions, etc.) a `;` or
 * `}` always appears before the next `{`.
 *
 * This correctly handles all common cases:
 *   #btn { }                  → MATCHES  (selector)
 *   #btn:hover { }            → MATCHES  (pseudo-class on selector)
 *   .parent #btn { }          → MATCHES  (compound selector)
 *   color: #abc;              → skipped  (value, `;` before `{`)
 *   background: linear-gradient(#abc, #def)  → skipped  (inside rule, `}` before next `{`)
 *   color: #abc\n}            → skipped  (`}` terminates before `{`)
 *
 * Known remaining edge case: a bare property declaration at the top level of
 * CSS (which is itself invalid) could theoretically produce a false positive.
 * In valid component CSS this does not occur.
 *
 * @example
 *   #btn { color: red }  →  .b_id_my-comp_btn { color: red }
 */
export const convertCssIdSelectorsToClasses = (
  css: string,
  componentName: string,
): { css: string; idsConverted: { idName: string; className: string }[] } => {
  if (!css.includes("#")) return { css, idsConverted: [] };
  const seen = new Map<string, string>();
  const idsConverted: { idName: string; className: string }[] = [];
  // Mask literals first so a hash inside a string literal, a comment, or an
  // attribute-selector value is never mistaken for an ID selector. url()
  // arguments are ALSO masked here (unlike the URL-fragment pass): a quoted
  // url("#id") argument is a URL reference, not an ID selector, so only the
  // selector pass rewrites it, never this one. This keeps genuine #id
  // selectors scoping while leaving `content: "url(#local)"` byte-identical.
  const { masked, restore } = maskCssSyntax(css, { keepUrlArguments: false });
  const cssStr = masked.replace(cssIdSelectors(), (_: string, raw: string) => {
    const idName = idNameOf(raw);
    if (!seen.has(idName)) {
      const className = idSelectorClassName(componentName, idName);
      seen.set(idName, className);
      idsConverted.push({ idName, className });
    }
    // `my.id` -> `.b_id_<comp>_my\.id`, so the selector matches the class
    // token added to the element whose id is `my.id`.
    return `.${escapeCssIdentifierTail(seen.get(idName)!)}`;
  });
  return { css: restore(cssStr), idsConverted };
};

/**
 * Inject the generated id-class onto every HTML element whose `id` attribute
 * matches. Works for unscoped (`id="idName"`), already-scoped
 * (`id="bascik__comp__instanceId__idName"`), and minified (`id="b..."`) forms.
 */
/**
 * `html.replace(new RegExp(`<[a-zA-Z0-9-]+${CHAIN}${idMarker}${CHAIN}>`, "gi"), replace)`
 * (CHAIN the attribute chain `(?:[^>"']|"[^"]*"|'[^']*')*`) in linear time;
 * the regex took cubic time. The marker holds no `>` and its quoted value
 * ends at the first same quote, so the chain walks it the same way: a tag
 * matches when its chain reaches a `>` and can stop before a marker.
 */
const replaceIdTags = (
  html: string,
  isMarkerAt: (html: string, at: number) => boolean,
  replace: (openTag: string) => string,
): string => {
  // Each `id` preceded by the whitespace the marker starts with, where the
  // marker matches from that whitespace (`findWhitespaceMarkerAnchors`).
  const anchors = findMarkerAnchors(html, /id/gi, (index) =>
    index > 0 && isMarkerAt(html, index - 1) ? index - 1 : -1,
  );
  if (anchors.length === 0) return html;
  const markerAt = createMarkerWalk(html, anchors, "first");
  // `[a-zA-Z0-9-]+`: the chain takes any name characters after the first.
  const tags = createOpenTagScanner(html, (start) => {
    const code = html.charCodeAt(start + 1);
    return (code >= 0x30 && code <= 0x39) ||
      ((code | 0x20) >= 0x61 && (code | 0x20) <= 0x7a) ||
      code === 0x2d
      ? start + 2
      : -1;
  });
  function* matching(): Generator<OpenTagMatch> {
    for (let tag = tags.next(0); tag !== null;) {
      if (markerAt(tag.chainStart) === -1) tag = tags.next(tag.start + 1);
      else {
        yield tag;
        tag = tags.next(tag.end);
      }
    }
  }
  return replaceSpans(html, matching(), replace);
};

/**
 * The marker for an `id` attribute naming `idName`: unscoped (`id="panel"`),
 * scoped by any prefix ending in `__`, or exactly `scopedId` (its minified
 * form), in any quoting. Used with the `i` flag.
 */
export const idMarkerPattern = (idName: string, scopedId?: string): string => {
  const escaped = idName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedScoped = scopedId
    ? scopedId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    : "";
  const idGroup = escapedScoped
    ? `(?:(?:[^"]*__)?${escaped}|${escapedScoped})`
    : `(?:[^"]*__)?${escaped}`;
  const idGroupSingle = escapedScoped
    ? `(?:(?:[^']*__)?${escaped}|${escapedScoped})`
    : `(?:[^']*__)?${escaped}`;
  const idGroupUnquoted = escapedScoped
    ? `(?:(?:[^\\s"'=<>` + "`" + `]*__)?${escaped}|${escapedScoped})`
    : `(?:[^\\s"'=<>` + "`" + `]*__)?${escaped}`;
  return `\\sid\\s*=\\s*(?:"${idGroup}"|'${idGroupSingle}'|${idGroupUnquoted}(?=\\s|\\/>|>))`;
};

/**
 * A name the id marker scanner covers: printable ASCII, none of the
 * characters with a role in the marker (whitespace, quotes, `=`, `<`, `>`,
 * backtick, `/`). The `i` flag folds ASCII letters only onto ASCII letters.
 */
const isPlainMarkerName = (name: string): boolean =>
  /^[\x21-\x7e]+$/.test(name) && !/["'=<>`/]/.test(name);

/** ASCII letters upper-cased: the `i` flag's folding (without `u`) for ASCII. */
const foldAscii = (code: number): number =>
  code >= 0x61 && code <= 0x7a ? code - 32 : code;

/** `[\s"'=<>\`]`: what ends the marker's unquoted value run. */
const isUnquotedMarkerEnd = (code: number): boolean =>
  code === 34 ||
  code === 39 ||
  code === 61 ||
  code === 60 ||
  code === 62 ||
  code === 96 ||
  isRegexWhitespace(code);

/**
 * `new RegExp(idMarkerPattern(idName, scopedId), "iy")` tested at `at`
 * (`lastIndex = at`), without a regex, or undefined when a name is not plain
 * (`isPlainMarkerName`) and the caller keeps the regex. The scoped id names
 * the instance, so the regex was compiled once per component instance: most
 * of a build's id scoping time.
 *
 * After `\sid\s*=\s*`, a quote opens a value that runs to the next same quote;
 * otherwise the value is a run of characters other than `[\s"'=<>\`]`, and the
 * name must end at the run's end before whitespace or `>`, or one character
 * earlier at a `/` before that `>` (`/>`). The value matches when it is the
 * name, the scoped id, or ends in `__` and the name (ASCII case-insensitively).
 */
export const createIdMarkerTest = (
  idName: string,
  scopedId?: string,
): ((html: string, at: number) => boolean) | undefined => {
  const scoped = scopedId || undefined;
  if (
    !isPlainMarkerName(idName) ||
    (scoped !== undefined && !isPlainMarkerName(scoped))
  )
    return undefined;
  const nameAt = (html: string, start: number, name: string): boolean => {
    for (let k = 0; k < name.length; k++)
      if (
        foldAscii(html.charCodeAt(start + k)) !== foldAscii(name.charCodeAt(k))
      )
        return false;
    return true;
  };
  const valueMatches = (html: string, start: number, end: number): boolean => {
    const length = end - start;
    if (length === idName.length && nameAt(html, start, idName)) return true;
    if (
      scoped !== undefined &&
      length === scoped.length &&
      nameAt(html, start, scoped)
    )
      return true;
    const nameStart = end - idName.length;
    return (
      length >= idName.length + 2 &&
      html.charCodeAt(nameStart - 1) === 95 &&
      html.charCodeAt(nameStart - 2) === 95 &&
      nameAt(html, nameStart, idName)
    );
  };
  return (html, at) => {
    if (!isRegexWhitespace(html.charCodeAt(at))) return false;
    if (
      foldAscii(html.charCodeAt(at + 1)) !== 0x49 ||
      foldAscii(html.charCodeAt(at + 2)) !== 0x44
    )
      return false;
    let index = at + 3;
    while (isRegexWhitespace(html.charCodeAt(index))) index++;
    if (html.charCodeAt(index) !== 61) return false;
    index++;
    while (isRegexWhitespace(html.charCodeAt(index))) index++;
    const code = html.charCodeAt(index);
    if (code === 34 || code === 39) {
      const close = html.indexOf(code === 34 ? '"' : "'", index + 1);
      return close !== -1 && valueMatches(html, index + 1, close);
    }
    let end = index;
    while (end < html.length && !isUnquotedMarkerEnd(html.charCodeAt(end)))
      end++;
    const next = html.charCodeAt(end);
    if (
      (next === 62 || isRegexWhitespace(next)) &&
      valueMatches(html, index, end)
    )
      return true;
    return (
      next === 62 &&
      end - 1 > index &&
      html.charCodeAt(end - 1) === 47 &&
      valueMatches(html, index, end - 1)
    );
  };
};

export const addIdClassesInHtml = (
  html: string,
  idsConverted: { idName: string; className: string }[],
  scopedIdNames?: Record<string, string>,
): string => {
  if (idsConverted.length === 0) return html;
  const shielded = shieldNonMarkupHtml(html);
  let result = shielded.html;
  idsConverted.forEach(({ idName, className }) => {
    const scopedId = scopedIdNames?.[idName];
    if (!result.includes(idName) && (!scopedId || !result.includes(scopedId)))
      return;
    if (/["'>\s]/.test(idName + (scopedId ?? ""))) {
      const idMarker = idMarkerPattern(idName, scopedId);
      // Not a CSS id (those are `[a-zA-Z][\w-]*`): keep the regex.
      // nosemgrep javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
      const idPattern = new RegExp(
        `<[a-zA-Z0-9-]+(?:[^>"']|"[^"]*"|'[^']*')*${idMarker}(?:[^>"']|"[^"]*"|'[^']*')*>`,
        "gi",
      );
      result = result.replace(idPattern, (openTag) =>
        injectClassIntoTag(openTag, className),
      );
      return;
    }
    const isMarkerAt =
      createIdMarkerTest(idName, scopedId) ??
      (() => {
        // nosemgrep javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
        const marker = new RegExp(idMarkerPattern(idName, scopedId), "iy");
        return (markup: string, at: number): boolean => {
          marker.lastIndex = at;
          return marker.test(markup);
        };
      })();
    result = replaceIdTags(result, isMarkerAt, (openTag) =>
      injectClassIntoTag(openTag, className),
    );
  });
  return shielded.restore(result);
};

/**
 * Shield quoted string literals (and `url(...)` contents) in a CSS string,
 * replacing each with a placeholder sentinel so downstream regex transforms
 * never touch their contents.  Returns the shielded css plus a `restore`
 * function.  Mirrors the sentinel pattern used by `preserveElementContents`
 * in javascript.ts.
 */
export const shieldCssStrings = (
  css: string,
): { css: string; restore: (s: string) => string } => {
  const shield = createContentShield(css);
  // Quoted strings (with escape handling), url(...) contents, and unquoted
  // attribute-selector values (so a[href$=.pdf] keeps `[...]` visible to
  // selector passes while hiding `.pdf` from class-selector regexes). The
  // attribute may carry a namespace (`[xlink|href=…]`, `[*|href=…]`) and the
  // value an `i` or `s` flag (`[href$=.pdf i]`, Selectors Level 4).
  const shielded = css.replace(
    // An escape outside a string (`.it\'s`) is part of a name, never a quote
    // that opens a string, so it is matched first and kept as written.
    /(\\[\s\S])|("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*')|url\(\s*(?:[^)"']|"[^"]*"|'[^']*')*\s*\)|(\[\s*(?:(?:[\w-]+|\*)?\|)?[\w-]+\s*[~|^$*]?=\s*)([^\]"'\s]+)(?=\s*(?:[is]\s*)?\])/gi,
    (
      match,
      escape?: string,
      _str?: string,
      attrPrefix?: string,
      unquotedVal?: string,
    ) => {
      if (escape !== undefined) return escape;
      return attrPrefix !== undefined && unquotedVal !== undefined
        ? `${attrPrefix}${shield.hide(unquotedVal)}`
        : shield.hide(match);
    },
  );
  return {
    css: shielded,
    restore: shield.restore,
  };
};

// One CSS escape: a hex code point (1-6 digits, one optional whitespace
// terminator) or any other character except a newline.
// CSS Syntax preprocessing makes CRLF one newline, so a hex escape's one
// terminating whitespace may be the two characters `\r\n`.
const CSS_ESCAPE_SOURCE = String.raw`\\(?:[0-9a-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?|[^\n\r\f0-9a-fA-F])`;

/**
 * The class name after each `.` in CSS whose strings and `url()` contents are
 * shielded: an identifier that starts with a letter, `_`, a non-ASCII
 * character or an escape, optionally after one `-`, or with `--` (`.-mt-4`,
 * `.--active`; CSS Syntax 3, "would start an identifier"), and runs over
 * word characters, `-`, non-ASCII characters and escapes (`.md\:flex`,
 * `.w-1\/2`, `.\31 0`). A `-` before a digit or a `.` starts a number
 * (`-.5em`), never a class. An escaped dot (`#my\.id`) is part of a name,
 * never the start of a class.
 */
const cssClassSelectorNames = (): RegExp =>
  new RegExp(
    String.raw`(?<=(?:^|[^\\])(?:\\\\)*\.)(?:--|-?(?:[a-zA-Z_\u0080-\uffff]|${CSS_ESCAPE_SOURCE}))(?:[\w\u0080-\uffff-]|${CSS_ESCAPE_SOURCE})*`,
    "g",
  );

/** The identifier a CSS escape sequence stands for (`md\:flex` -> `md:flex`). */
export const unescapeCssIdentifier = (raw: string): string =>
  raw.includes("\\")
    ? raw.replace(
        /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|([\s\S]))/g,
        (_match, hex: string | undefined, char: string | undefined) => {
          if (hex === undefined) return char ?? "";
          const codePoint = Number.parseInt(hex, 16);
          return codePoint === 0 ||
            codePoint > 0x10ffff ||
            (codePoint >= 0xd800 && codePoint <= 0xdfff)
            ? "\ufffd"
            : String.fromCodePoint(codePoint);
        },
      )
    : raw;

/**
 * Escape a class name for use after `.` in a selector, past its first
 * character: anything other than a word character, `-` or non-ASCII is
 * escaped (control characters as hex), so `md:flex` -> `md\:flex`.
 */
export const escapeCssIdentifierTail = (name: string): string =>
  name.replace(/[^\w\u0080-\uffff-]/g, (char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || code === 0x7f
      ? `\\${code.toString(16)} `
      : `\\${char}`;
  });

/** Every class name a (string-shielded) stylesheet declares, unescaped. */
export const declaredCssClassNames = (shieldedCss: string): string[] =>
  [...shieldedCss.matchAll(cssClassSelectorNames())].map(([raw]) =>
    unescapeCssIdentifier(raw),
  );

/**
 * Rename every class selector in a (string-shielded) stylesheet to
 * `bascik__<scopeKey>__<name>`, hashed when identifiers are minified. An
 * escaped name is unescaped first, so the selector and the class attribute
 * token it matches get the same scoped name, then escaped again.
 */
export const scopeCssClassSelectors = (
  shieldedCss: string,
  scopeKey: string,
): string => {
  // A dotted layer name (`@layer base.theme`, `layer(base.theme)`) is not a
  // class selector; scopeLayerNames scopes it.
  const layerShield = createContentShield(shieldedCss);
  const css = shieldedCss.includes("layer")
    ? shieldedCss.replace(/@layer\b[^{};]*|\blayer\([^()]*\)/gi, (layer) =>
        layerShield.hide(layer),
      )
    : shieldedCss;
  return layerShield.restore(scopeClassNames(css, scopeKey));
};

const scopeClassNames = (shieldedCss: string, scopeKey: string): string =>
  shieldedCss.replace(cssClassSelectorNames(), (raw) => {
    if (!raw.includes("\\"))
      return minifyAttributeName(`bascik__${scopeKey}__${raw}`);
    const name = unescapeCssIdentifier(raw);
    const full = `bascik__${scopeKey}__${name}`;
    const scoped = minifyAttributeName(full);
    return scoped === full
      ? `bascik__${scopeKey}__${escapeCssIdentifierTail(name)}`
      : escapeCssIdentifierTail(scoped);
  });

/**
 * Hide every at-rule prelude except `@scope`'s (from the `@` up to the next
 * `{`, `;` or `}`) behind shield tokens. Run on CSS whose strings and `url()`
 * contents are already shielded, so an `@` inside them is never matched.
 */
const shieldAtRulePreludes = (
  css: string,
): { css: string; restore: (s: string) => string } => {
  if (!css.includes("@")) return { css, restore: (value) => value };
  const shield = createContentShield(css);
  return {
    css: css.replace(/@(?!scope(?![\w-]))[\w-]+[^{};]*/gi, (prelude) =>
      shield.hide(prelude),
    ),
    restore: shield.restore,
  };
};

// A character that continues an identifier, number or dimension token.
const CSS_NAME_CHAR = /[\w\-\\\u0080-\uffff]/;

/**
 * Whether the text on each side of a removed comment would join into one
 * token without it (CSS Syntax: a comment separates tokens). `1px/**\/2px`
 * is two dimensions, but `1px2px` is one; `.a/**\/.b` is already `.a.b`.
 */
const commentSeparatesTokens = (
  before: string | undefined,
  after: string | undefined,
  afterNext: string | undefined,
): boolean => {
  if (before === undefined || after === undefined) return false;
  // `/` then `*` would open a new comment.
  if (before === "/") return after === "*";
  // A name before `(` would become a function token (`and/**/(` is not
  // `and(`); `-` before `>` and `!` before `-` could form `-->` or `<!--`.
  if (after === "(") return CSS_NAME_CHAR.test(before);
  if (after === ">") return before === "-";
  if (after === "-" && before === "!") return true;
  if (CSS_NAME_CHAR.test(after))
    // Names and numbers (`0/**/auto`), and a hash or at-keyword
    // (`#/**/fff`), a signed or decimal number (`+/**/1`, `./**/5`).
    return CSS_NAME_CHAR.test(before) || "#@+.".includes(before);
  if (!/[0-9]/.test(before)) return false;
  // A percentage (`1/**/%`) or a decimal (`1/**/.5`).
  return after === "%" || (after === "." && /[0-9]/.test(afterNext ?? ""));
};

export const removeCommentsFromCss = (css: string): string => {
  if (!css.includes("/*")) return css;
  // Single-pass: strings/url() win over comment detection so apostrophes
  // inside comments (e.g. `/* the logo's angle */`) are never mistaken for
  // the start of a CSS string literal. A backslash escapes any character in
  // a string, a newline included (a line continuation), as in shieldCssStrings.
  // Outside a string an escape (`\'`, `\/`) is part of a name: kept as
  // written, never the start of a string or a comment. A comment with no
  // `*/` runs to the end of the stylesheet (CSS Syntax), so it is removed
  // too: left in, it would swallow the CSS Bascik joins after it.
  const pattern =
    /(\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|url\(\s*(?:[^)"']|"[^"]*"|'[^']*')*\s*\))|\/\*(?:[\s\S]*?\*\/|[\s\S]*$)/g;
  let result = "";
  let copiedTo = 0;
  for (const match of css.matchAll(pattern)) {
    result += css.slice(copiedTo, match.index);
    copiedTo = match.index + match[0].length;
    if (match[1] !== undefined) {
      result += match[1];
      continue;
    }
    // A comment right after this one decides the separator itself, once it
    // sees the text that follows it.
    if (css.startsWith("/*", copiedTo)) continue;
    if (commentSeparatesTokens(result.at(-1), css[copiedTo], css[copiedTo + 1]))
      result += " ";
  }
  return result + css.slice(copiedTo);
};

// ─── CSS @import Resolution & Scoping ────────────────────────────────────────

/**
 * Check if a CSS @import target URL is an external / remote URL
 * (e.g. http://, https://, //, data:).
 */
export const isRemoteCssUrl = (url: string): boolean => {
  return /^(?:https?:|\/\/|data:)/i.test(url.trim());
};

export interface ParsedCssImport {
  fullMatch: string;
  url: string;
  isRemote: boolean;
  layer?: string | boolean;
  supports?: string;
  media?: string;
}

/**
 * Parses a single CSS `@import` statement into its constituent components:
 * target URL/path, and optional layer, supports, and media query conditions.
 */
export const parseCssImport = (statement: string): ParsedCssImport | null => {
  const match = statement.match(
    /^@import\s+(?:url\(\s*(?:([`'"])([\s\S]*?)\1|([^)]*?))\s*\)|([`'"])([\s\S]*?)\4)([^;]*);?$/i,
  );
  if (!match) return null;

  const rawUrl = (match[2] ?? match[3] ?? match[5] ?? "").trim();
  const rawConditions = (match[6] ?? "").trim();

  let layer: string | boolean | undefined;
  let supports: string | undefined;
  let media: string | undefined;

  let remainingConditions = rawConditions;

  // 1. Check for layer / layer(name)
  const layerMatch = remainingConditions.match(/\blayer(?:\(([^)]*)\))?/i);
  if (layerMatch) {
    if (layerMatch[1] !== undefined) {
      layer = layerMatch[1].trim();
    } else {
      layer = true;
    }
    remainingConditions = remainingConditions.replace(layerMatch[0], "").trim();
  }

  // 2. Check for supports(...) with balanced parentheses
  const supportsIdx = remainingConditions.search(/\bsupports\(/i);
  if (supportsIdx !== -1) {
    const startInner = remainingConditions.indexOf("(", supportsIdx) + 1;
    let depth = 1;
    let endInner = startInner;
    while (endInner < remainingConditions.length && depth > 0) {
      if (remainingConditions[endInner] === "(") depth++;
      else if (remainingConditions[endInner] === ")") depth--;
      if (depth > 0) endInner++;
    }
    if (depth === 0) {
      supports = remainingConditions.slice(startInner, endInner).trim();
      remainingConditions = (
        remainingConditions.slice(0, supportsIdx) +
        remainingConditions.slice(endInner + 1)
      ).trim();
    }
  }

  // 3. Any remainder is media query list
  if (remainingConditions.length > 0) {
    media = remainingConditions;
  }

  return {
    fullMatch: statement,
    url: rawUrl,
    isRemote: isRemoteCssUrl(rawUrl),
    layer,
    supports,
    media,
  };
};

/**
 * Wrap inlined CSS with any layer, supports, or media queries specified on the @import rule.
 */
export const wrapInlinedCss = (
  css: string,
  layer?: string | boolean,
  supports?: string,
  media?: string,
): string => {
  let result = css.trim();
  if (!result) return "";

  if (supports) {
    result = `@supports (${supports}) {\n${result}\n}`;
  }
  if (layer) {
    if (typeof layer === "string" && layer.length > 0) {
      result = `@layer ${layer} {\n${result}\n}`;
    } else {
      result = `@layer {\n${result}\n}`;
    }
  }
  if (media) {
    result = `@media ${media} {\n${result}\n}`;
  }
  return result;
};

type CssImportPlan = {
  fullStatement: string;
  parsed: NonNullable<ReturnType<typeof parseCssImport>>;
  targetPath: string;
  /** Every file whose creation, edit, or removal changes this import's result. */
  dependencyPaths: string[];
  nextVisited: Set<string>;
  replacement?: string;
};

const isCssNameChar = (char: string | undefined): boolean =>
  char !== undefined && /[\w-]/.test(char);

/**
 * Sorted `[start, end)` ranges of comments, quoted strings, and unquoted
 * `url(...)` tokens. `@import` text inside these is not an at-rule (CSS Syntax
 * Level 3, section 4). A resolved missing import leaves a comment marker that
 * names the import, so this is also what makes resolution idempotent.
 */
const cssOpaqueRanges = (css: string): Array<[number, number]> => {
  const ranges: Array<[number, number]> = [];
  let i = 0;
  while (i < css.length) {
    const char = css[i];
    if (char === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      const end = close === -1 ? css.length : close + 2;
      ranges.push([i, end]);
      i = end;
    } else if (char === '"' || char === "'") {
      // A string ends at its unescaped quote, or at an unescaped newline (bad-string).
      let j = i + 1;
      while (j < css.length && css[j] !== char && css[j] !== "\n")
        j += css[j] === "\\" ? 2 : 1;
      const end = Math.min(j + 1, css.length);
      ranges.push([i, end]);
      i = end;
    } else if (char === "\\") {
      i += 2;
    } else if (
      (char === "u" || char === "U") &&
      css.slice(i, i + 4).toLowerCase() === "url(" &&
      !isCssNameChar(css[i - 1])
    ) {
      let argument = i + 4;
      while (argument < css.length && /\s/.test(css[argument])) argument++;
      if (css[argument] === '"' || css[argument] === "'") {
        // A quoted url() argument is an ordinary string; the next pass records it.
        i = argument;
        continue;
      }
      // An unquoted url() token runs to its closing parenthesis; `/*` inside is not a comment.
      const close = css.indexOf(")", argument);
      const end = close === -1 ? css.length : close + 1;
      ranges.push([i, end]);
      i = end;
    } else {
      i++;
    }
  }
  return ranges;
};

// Observer for CSS import planning, set only while scoping-template.ts records
// one synchronous scoping run. Planning past this point reads the file system.
let cssImportPlanningObserver: (() => void) | null = null;

/**
 * Run `run` synchronously while reporting whether any CSS `@import` planning
 * (and so any file system access) happened. The previous observer is restored.
 */
export const observeCssImportPlanning = <T>(
  observer: () => void,
  run: () => T,
): T => {
  const previous = cssImportPlanningObserver;
  cssImportPlanningObserver = observer;
  try {
    return run();
  } finally {
    cssImportPlanningObserver = previous;
  }
};

const planCssImports = (
  css: string,
  baseFilePath: string | undefined,
  visited: Set<string>,
): CssImportPlan[] => {
  if (!css || !css.includes("@import")) return [];
  cssImportPlanningObserver?.();
  const importRegex =
    /@import\s+(?:url\(\s*(?:([`'"])([\s\S]*?)\1|([^)]*?))\s*\)|([`'"])([\s\S]*?)\4)([^;]*);?/gi;
  const opaque = cssOpaqueRanges(css);
  let opaqueIndex = 0;
  const plans: CssImportPlan[] = [];
  for (const match of css.matchAll(importRegex)) {
    const start = match.index;
    while (opaqueIndex < opaque.length && opaque[opaqueIndex][1] <= start)
      opaqueIndex++;
    if (opaqueIndex < opaque.length && opaque[opaqueIndex][0] <= start)
      continue;
    const fullStatement = match[0];
    const parsed = parseCssImport(fullStatement);
    if (!parsed || parsed.isRemote) continue;
    const baseDir = baseFilePath
      ? existsSync(baseFilePath) && statSync(baseFilePath).isDirectory()
        ? baseFilePath
        : dirname(baseFilePath)
      : process.cwd();
    const requestedPath = resolve(baseDir, parsed.url);
    const dependencyPaths = requestedPath.endsWith(".css")
      ? [requestedPath]
      : [requestedPath, `${requestedPath}.css`];
    let targetPath = requestedPath;
    if (
      !existsSync(targetPath) &&
      !targetPath.endsWith(".css") &&
      existsSync(`${targetPath}.css`)
    ) {
      targetPath = `${targetPath}.css`;
    }
    const nextVisited = new Set(visited);
    nextVisited.add(targetPath);
    if (!existsSync(targetPath)) {
      console.warn(
        `[bascik] warning: Could not resolve CSS @import "${parsed.url}" in "${baseFilePath ?? "component CSS"}"`,
      );
      plans.push({
        fullStatement,
        parsed,
        targetPath,
        dependencyPaths,
        nextVisited,
        replacement: `/* @import "${parsed.url}" not found */`,
      });
    } else if (visited.has(targetPath)) {
      plans.push({
        fullStatement,
        parsed,
        targetPath,
        dependencyPaths,
        nextVisited,
        replacement: "",
      });
    } else {
      plans.push({
        fullStatement,
        parsed,
        targetPath,
        dependencyPaths,
        nextVisited,
      });
    }
  }
  return plans;
};

const cleanImportedCss = (css: string): string =>
  removeCommentsFromCss(css).replace(/@charset\s+["'][^"']+["'];?/gi, "");

const replaceCssImport = (
  css: string,
  fullStatement: string,
  replacement: string,
): string => css.replace(fullStatement, () => replacement);

const wrapPlannedCss = (css: string, plan: CssImportPlan): string =>
  wrapInlinedCss(
    css,
    plan.parsed.layer,
    plan.parsed.supports,
    plan.parsed.media,
  );

/**
 * An `@import`-ed stylesheet that exists but cannot be read fails a build
 * like the component stylesheet that imports it (warns once in dev). Any
 * other failure, such as one deleted since it was planned, keeps the warning.
 */
const reportUnreadableImport = (targetPath: string, error: unknown): void => {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (
    error instanceof UnreadableSourceError ||
    (typeof code === "string" && code !== "ENOENT")
  ) {
    reportUnreadableSourceFile("imported stylesheet", targetPath, error);
    return;
  }
  console.warn(
    "[bascik] warning: Failed to read imported CSS file %s:",
    targetPath,
    error,
  );
};

/**
 * Resolves and inlines local `@import` statements in a CSS string asynchronously.
 * Remote `@import` statements (e.g. Google Fonts) are preserved.
 *
 * @param css The raw CSS content
 * @param baseFilePath The file path of the current CSS/HTML file (used to resolve relative import paths)
 * @param visited Set of canonical file paths already visited (for circular import prevention)
 * @param dependencies Receives every local file path an import names, found or not
 */
export const resolveCssImports = async (
  css: string,
  baseFilePath?: string,
  visited: Set<string> = new Set(),
  dependencies?: Set<string>,
): Promise<string> => {
  let result = css;
  for (const plan of planCssImports(css, baseFilePath, visited)) {
    for (const path of plan.dependencyPaths) dependencies?.add(path);
    if (plan.replacement !== undefined) {
      result = replaceCssImport(result, plan.fullStatement, plan.replacement);
      continue;
    }

    try {
      const importedRaw = cleanImportedCss(
        decodeSource(await withOpenFileSlot(() => readFile(plan.targetPath))),
      );
      forgetUnreadableSourceFile(plan.targetPath);
      const nestedResolved = await resolveCssImports(
        importedRaw,
        plan.targetPath,
        plan.nextVisited,
        dependencies,
      );
      result = replaceCssImport(
        result,
        plan.fullStatement,
        wrapPlannedCss(nestedResolved, plan),
      );
    } catch (err) {
      reportUnreadableImport(plan.targetPath, err);
      result = replaceCssImport(result, plan.fullStatement, "");
    }
  }

  return result;
};

/**
 * Resolves and inlines local `@import` statements in a CSS string synchronously.
 * Remote `@import` statements (e.g. Google Fonts) are preserved.
 */
export const resolveCssImportsSync = (
  css: string,
  baseFilePath?: string,
  visited: Set<string> = new Set(),
  dependencies?: Set<string>,
): string => {
  let result = css;
  for (const plan of planCssImports(css, baseFilePath, visited)) {
    for (const path of plan.dependencyPaths) dependencies?.add(path);
    if (plan.replacement !== undefined) {
      result = replaceCssImport(result, plan.fullStatement, plan.replacement);
      continue;
    }

    try {
      const importedRaw = cleanImportedCss(
        stripBom(readFileSync(plan.targetPath, "utf-8")),
      );
      forgetUnreadableSourceFile(plan.targetPath);
      const nestedResolved = resolveCssImportsSync(
        importedRaw,
        plan.targetPath,
        plan.nextVisited,
        dependencies,
      );
      result = replaceCssImport(
        result,
        plan.fullStatement,
        wrapPlannedCss(nestedResolved, plan),
      );
    } catch (err) {
      reportUnreadableImport(plan.targetPath, err);
      result = replaceCssImport(result, plan.fullStatement, "");
    }
  }

  return result;
};

/**
 * A function returning the `{}` nesting depth at an offset of `css`, for
 * offsets asked in increasing order. Braces in strings and comments do not
 * count, and an offset inside a string or comment has depth -1: what stands
 * there is text, not a statement.
 */
const braceDepthScanner = (css: string): ((offset: number) => number) => {
  let index = 0;
  let depth = 0;
  return (offset: number): number => {
    while (index < offset) {
      const char = css[index];
      if (char === '"' || char === "'") {
        let end = index + 1;
        while (end < css.length && css[end] !== char && css[end] !== "\n")
          end += css[end] === "\\" ? 2 : 1;
        index = end + 1;
        continue;
      }
      if (char === "/" && css[index + 1] === "*") {
        const end = css.indexOf("*/", index + 2);
        index = end === -1 ? css.length : end + 2;
        continue;
      }
      if (char === "{") depth++;
      else if (char === "}" && depth > 0) depth--;
      index++;
    }
    return index > offset ? -1 : depth;
  };
};

// A top-level `@namespace <prefix> <url>;` statement, the URL a string or a
// `url()`. An unquoted `url()` holds no `(`, space or quote, so each attempt
// stops at the next `url(` and many unclosed ones stay linear. A default
// namespace (no prefix) does not match.
const NAMESPACE_STATEMENT =
  /@namespace\s+(?!url\()[\w\u0080-\uffff-]+\s+(?:url\(\s*(?:(?:"[^"\\\n]*(?:\\[\s\S][^"\\\n]*)*"|'[^'\\\n]*(?:\\[\s\S][^'\\\n]*)*'|[^()\s"'\\]+)\s*)?\)|"[^"\\\n]*(?:\\[\s\S][^"\\\n]*)*"|'[^'\\\n]*(?:\\[\s\S][^'\\\n]*)*')\s*;/gi;

/**
 * Hoist `@import` statements (and the `@layer` statements that precede
 * them), then the prefixed `@namespace` statements, to the top of the
 * page's combined component CSS, deduplicating identical imports. CSS
 * Cascading 4 requires `@import` rules to precede all other style rules.
 *
 * CSS Namespaces 3 ignores an `@namespace` rule after any rule other than
 * `@charset` and `@import`, and a selector that uses an undeclared prefix
 * (`svg|rect`) is invalid. Component stylesheets are joined into one, so a
 * component's own `@namespace` usually lands after another component's
 * rules. A prefix only applies to selectors that name it, so moving the
 * statement up changes no other component; identical statements are
 * written once. A default namespace (`@namespace url(…);`) would restrict
 * every component's selectors, so it stays where it was written.
 */
export const hoistCssImports = (css: string): string => {
  if (!css || !/@namespace/i.test(css)) return hoistImportStatements(css);
  const depthAt = braceDepthScanner(css);
  const namespaces = new Set<string>();
  let rest = "";
  let copiedTo = 0;
  for (const statement of css.matchAll(NAMESPACE_STATEMENT)) {
    if (depthAt(statement.index) !== 0) continue;
    namespaces.add(statement[0]);
    rest += css.slice(copiedTo, statement.index);
    copiedTo = statement.index + statement[0].length;
  }
  if (namespaces.size === 0) return hoistImportStatements(css);
  rest += css.slice(copiedTo);
  const imports = hoistImportStatementParts(rest);
  const hoisted = [...(imports?.hoisted ?? []), ...namespaces].join("\n");
  const body = imports ? imports.body : rest.trim();
  return body ? `${hoisted}\n${body}` : hoisted;
};

const hoistImportStatements = (css: string): string => {
  const parts = hoistImportStatementParts(css);
  if (!parts) return css;
  const hoisted = parts.hoisted.join("\n");
  return parts.body ? `${hoisted}\n${parts.body}` : hoisted;
};

const hoistImportStatementParts = (
  css: string,
): { hoisted: string[]; body: string } | null => {
  if (!css || !css.includes("@import")) return null;

  // An `@import` statement, or an `@layer a, b;` statement. The spec lets
  // `@layer` statements precede `@import`, and a statement that names the
  // layer an import goes into (`@layer base, theme; @import … layer(theme)`)
  // sets the layer order, so one that came before an import moves up with it.
  //
  // Each part scans forward once: a string ends at its closing quote (or a
  // line break), a bare `url(...)` takes everything up to `)` in one atomic
  // step (`(?=(...))\1`), and the tail stops at `;`, `{`, `}` or `@`. A lazy
  // `[\s\S]*?` string, `[^)]*?\s*\)` and a `[^;]*` tail made an unclosed
  // quote or `url(` cubic, and let an `@import` with no `;` swallow the next
  // rule up to its first declaration's `;`.
  const statementRegex =
    /@import\s+(?:url\((?:\s*(?:"[^"\\\n]*(?:\\[\s\S][^"\\\n]*)*"|'[^'\\\n]*(?:\\[\s\S][^'\\\n]*)*'|`[^`\\]*(?:\\[\s\S][^`\\]*)*`)\s*|(?=([^)]*))\1)\)|"[^"\\\n]*(?:\\[\s\S][^"\\\n]*)*"|'[^'\\\n]*(?:\\[\s\S][^'\\\n]*)*'|`[^`\\]*(?:\\[\s\S][^`\\]*)*`)[^;{}@]*;|@layer\s+[\w.-]+(?:\s*,\s*[\w.-]+)*\s*;/gi;
  // Only top-level `@layer` statements move: one inside `@media` must stay
  // there.
  // `@import` or `@layer` text inside a string (`content: "@import …;"`) is
  // not a statement and stays where it is.
  const depthAt = braceDepthScanner(css);
  const depths = new Map<number, number>();
  const matches = [...css.matchAll(statementRegex)].filter((statement) => {
    const depth = depthAt(statement.index);
    depths.set(statement.index, depth);
    return depth !== -1;
  });
  const hoistableLayerStatements = new Set(
    matches
      .filter(
        (statement) =>
          !/^@import/i.test(statement[0]) && depths.get(statement.index) === 0,
      )
      .map((statement) => statement.index),
  );
  // Any other `@layer` (a block, or a statement inside a block) declares a
  // layer where it stands, so a statement after it must stay after it, or
  // the layers it names would move ahead of that one.
  let layerOrderFixedFrom = css.length;
  const layerDepthAt = braceDepthScanner(css);
  for (const layer of css.matchAll(/@layer\b/gi)) {
    if (
      !hoistableLayerStatements.has(layer.index) &&
      layerDepthAt(layer.index) !== -1
    ) {
      layerOrderFixedFrom = layer.index;
      break;
    }
  }
  const statements = matches.filter(
    (statement) =>
      /^@import/i.test(statement[0]) ||
      (hoistableLayerStatements.has(statement.index) &&
        statement.index < layerOrderFixedFrom),
  );
  let lastImport = -1;
  statements.forEach((statement, index) => {
    if (/^@import/i.test(statement[0])) lastImport = index;
  });
  if (lastImport === -1) return null;
  const hoisted: string[] = [];
  const seen = new Set<string>();
  let cleanedCss = "";
  let copiedTo = 0;
  for (const statement of statements.slice(0, lastImport + 1)) {
    const trimmed = statement[0].trim();
    const isImport = /^@import/i.test(trimmed);
    // Imports are deduplicated; layer statements are kept as written.
    if (!isImport || !seen.has(trimmed)) {
      seen.add(trimmed);
      hoisted.push(trimmed);
    }
    cleanedCss += css.slice(copiedTo, statement.index);
    copiedTo = statement.index + statement[0].length;
  }
  cleanedCss += css.slice(copiedTo);

  return { hoisted, body: cleanedCss.trim() };
};

export const getComponentCss = async (
  htmlFileName: string,
  cssFileNames: string[],
  importDependencies?: Set<string>,
  /** Receives the stylesheet's hash as read, when source hashes are recorded. */
  sourceHashes?: SourceHashes,
): Promise<string | undefined> => {
  if (!htmlFileName || !Array.isArray(cssFileNames)) return;
  const cssFileName = cssFileNames.find(
    (cssFileName) => cssFileName.replace(/\.css$/, ".html") === htmlFileName,
  );
  if (!cssFileName) return;
  let source: Buffer;
  try {
    source = await withOpenFileSlot(() => readFile(cssFileName));
  } catch (error) {
    reportUnreadableSourceFile("component stylesheet", cssFileName, error);
    return;
  }
  forgetUnreadableSourceFile(cssFileName);
  recordSourceHash(sourceHashes, cssFileName, source);
  try {
    const raw = removeCommentsFromCss(decodeSource(source));
    return await resolveCssImports(
      raw,
      cssFileName,
      undefined,
      importDependencies,
    );
  } catch (error) {
    // An unreadable imported stylesheet, already worded for the user.
    if (error instanceof UnreadableSourceError) throw error;
    console.warn("warning: Failed to read css for %s", htmlFileName, error);
  }
};

// ─── CSS Custom Properties Scoping ───────────────────────────────────────────

/**
 * Scope CSS custom property (--var) declarations and all var() references
 * within a component's stylesheet.
 *
 * Only properties *declared* in this CSS are scoped — external custom
 * properties consumed via var() that are not declared here are left untouched.
 *
 * @example
 *   --brand: #d3ff8d   →  --bascik__my-comp__x1__brand: #d3ff8d
 *   var(--brand)        →  var(--bascik__my-comp__x1__brand)
 */
/**
 * Custom property names (without `--`) a stylesheet declares, as `--name:`
 * declarations or `@property --name` rules, in first-seen order.
 */
export const declaredCustomPropertyNames = (css: string): Set<string> =>
  css.includes("--")
    ? customPropertyNamesInShielded(shieldCssStrings(css).css)
    : new Set();

/**
 * A `--name` at the start of an identifier. The `--` inside a name such as
 * the BEM class `.btn--primary:hover` is not a custom property, and starting
 * only at a name's start keeps a run like `--a--a--a` one scan, not one per
 * `--` (quadratic).
 */
const CUSTOM_PROPERTY_DECLARATION =
  /((?<![\w\u0080-\uffff\\-]))--(\w[\w-]*)(?=\s*:)/gm;

const customPropertyNamesInShielded = (shielded: string): Set<string> => {
  const names = new Set<string>();
  for (const m of shielded.matchAll(CUSTOM_PROPERTY_DECLARATION))
    names.add(m[2]);
  for (const m of shielded.matchAll(/@property\s+--(\w[\w-]*)\s*\{/gm))
    names.add(m[1]);
  return names;
};

const customPropertyScoper = (
  names: ReadonlySet<string>,
  componentName: string,
) => {
  const scoped = new Map<string, string>();
  for (const name of names)
    scoped.set(name, minifyAttributeName(`bascik__${componentName}__${name}`));
  // Whole names only, so a later declared property name never matches inside
  // an earlier generated name or a longer name.
  return (match: string, prefix: string, name: string): string => {
    const scopedName = scoped.get(name);
    return scopedName === undefined ? match : `${prefix}--${scopedName}`;
  };
};

export const scopeCssCustomProperties = (
  css: string,
  componentName: string,
): string => {
  if (!css.includes("--")) return css;
  const { css: shielded, restore } = shieldCssStrings(css);
  const names = customPropertyNamesInShielded(shielded);
  if (names.size === 0) return css;
  const scopeName = customPropertyScoper(names, componentName);
  const replaced = shielded
    .replace(/(@property\s+)--(\w[\w-]*)(?=\s*\{)/gm, scopeName)
    .replace(CUSTOM_PROPERTY_DECLARATION, scopeName)
    .replace(/(var\(\s*)--(\w[\w-]*)(?=\s*[,)])/gm, scopeName);
  return restore(replaced);
};

/**
 * Rename the custom properties a component's stylesheets declare inside one
 * `style` attribute value, the way `scopeCssCustomProperties` renames them in
 * the stylesheet: `--name:` declarations and `var(--name)` references. Names
 * the stylesheets do not declare stay global.
 */
export const scopeCustomPropertiesInStyleValue = (
  value: string,
  names: ReadonlySet<string>,
  componentName: string,
): string => {
  if (names.size === 0 || !value.includes("--")) return value;
  const { css: shielded, restore } = shieldCssStrings(value);
  const scopeName = customPropertyScoper(names, componentName);
  return restore(
    shielded
      .replace(/((?<![\w-]))--(\w[\w-]*)(?=\s*:)/gm, scopeName)
      .replace(/(var\(\s*)--(\w[\w-]*)(?=\s*[,)])/gm, scopeName),
  );
};

// ─── @layer Name Scoping ─────────────────────────────────────────────────────

/**
 * Scope `@layer` names declared in a component's CSS so that layer identifiers
 * from different components never collide.
 *
 * All forms are handled:
 *   @layer base { ... }             →  @layer bascik__comp__layer__base { ... }
 *   @layer reset, base, utilities;  →  each name scoped individually
 *
 * Only names that appear in this CSS are scoped — external layer names
 * referenced elsewhere are left untouched.
 */
// The name in an `@import … layer(name)` statement (strings and `url()`
// contents shielded first).
const IMPORT_LAYER_NAME =
  /(@import\b[^;{}]*?\blayer\(\s*)([\w-]+(?:\.[\w-]+)*)(?=\s*\))/gi;
// The (dotted) names of an `@layer` block or ordering statement.
const LAYER_NAME_LIST =
  /@layer\s+([\w-]+(?:\.[\w-]+)*(?:\s*,\s*[\w-]+(?:\.[\w-]+)*)*)/g;

export const scopeLayerNames = (css: string, componentName: string): string => {
  if (!css.includes("@layer") && !css.includes("layer(")) return css;
  const layerNames = new Set<string>();
  const { css: shielded, restore } = shieldCssStrings(css);
  // Each segment of a dotted name (`base.theme`) is a layer name of its own,
  // so `@layer base.theme` and `@layer base { @layer theme }` stay the same
  // sublayer.
  for (const [, nameList] of shielded.matchAll(LAYER_NAME_LIST))
    for (const [segment] of nameList.matchAll(/[\w-]+/g))
      layerNames.add(segment);
  // A preserved remote `@import url(…) layer(name)` puts its rules in a layer
  // of this component too.
  for (const [, , name] of shielded.matchAll(IMPORT_LAYER_NAME))
    for (const [segment] of name.matchAll(/[\w-]+/g)) layerNames.add(segment);
  if (layerNames.size === 0) return css;
  const scopedNames = new Map<string, string>();
  layerNames.forEach((name) => {
    scopedNames.set(
      name,
      minifyAttributeName(`bascik__${componentName}__layer__${name}`),
    );
  });
  const scopeSegments = (names: string): string =>
    names.replace(/[\w-]+/g, (name) => scopedNames.get(name) ?? name);
  const replaced = shielded
    .replace(
      LAYER_NAME_LIST,
      (match: string, nameList: string) =>
        `${match.slice(0, match.length - nameList.length)}${scopeSegments(nameList)}`,
    )
    .replace(
      IMPORT_LAYER_NAME,
      (_: string, prefix: string, name: string) =>
        `${prefix}${scopeSegments(name)}`,
    );
  return restore(replaced);
};

// ─── @container Name Scoping ──────────────────────────────────────────────────

/**
 * Scope named `container-name` declarations and `@container name` queries so
 * that container identifiers from different components never collide.
 *
 * Only container names *declared* in this CSS are scoped — unnamed container
 * queries (`@container (min-width: …)`) are left untouched.
 *
 * @example
 *   container-name: sidebar            →  container-name: bascik__comp__container__sidebar
 *   @container sidebar (min-width: …)  →  @container bascik__comp__container__sidebar (…)
 */
// CSS-wide keywords and `none` are never container names.
const NOT_CONTAINER_NAMES = new Set([
  "none",
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
  "default",
]);

// A `container-name:` value, or the name part of a `container:` shorthand
// (before its `/ <type>`), up to `;`, `}`, `/` or `!important`.
const CONTAINER_DECLARATION =
  /((?<![\w-])container(?:-name)?\s*:\s*)([^;{}/!]*)/g;
// One whole identifier in that value; `var(...)` and other functions are not
// names.
const CONTAINER_VALUE_NAME = /(?<![\w(-])-?[a-zA-Z_][\w-]*(?![\w(-])/g;

export const scopeContainerNames = (
  css: string,
  componentName: string,
): string => {
  if (!css.includes("container")) return css;
  const containerNames = new Set<string>();
  const { css: shielded, restore } = shieldCssStrings(css);
  for (const [, , value] of shielded.matchAll(CONTAINER_DECLARATION)) {
    for (const [name] of value.matchAll(CONTAINER_VALUE_NAME))
      if (!NOT_CONTAINER_NAMES.has(name.toLowerCase()))
        containerNames.add(name);
  }
  if (containerNames.size === 0) return css;
  // One pass per pattern over whole names: rewriting one name at a time let a
  // later name match inside an earlier generated name or a longer name.
  const scopedNames = new Map<string, string>();
  containerNames.forEach((name) => {
    scopedNames.set(
      name,
      minifyAttributeName(`bascik__${componentName}__container__${name}`),
    );
  });
  const scopeName = (name: string): string => scopedNames.get(name) ?? name;
  const replaced = shielded
    .replace(
      /(@container\b)([^{;]*)/gi,
      (_match, keyword: string, prelude: string) => {
        // Names sit outside parentheses: `@container a (…), b style(…)`.
        let depth = 0;
        let scopedPrelude = "";
        let copiedTo = 0;
        for (const token of prelude.matchAll(/[()]|-?[a-zA-Z_][\w-]*/g)) {
          if (token[0] === "(") depth++;
          else if (token[0] === ")") depth = Math.max(0, depth - 1);
          else if (
            depth === 0 &&
            prelude[token.index + token[0].length] !== "("
          ) {
            const scoped = scopedNames.get(token[0]);
            if (scoped !== undefined) {
              scopedPrelude += prelude.slice(copiedTo, token.index) + scoped;
              copiedTo = token.index + token[0].length;
            }
          }
        }
        return `${keyword}${scopedPrelude}${prelude.slice(copiedTo)}`;
      },
    )
    .replace(
      CONTAINER_DECLARATION,
      (_match, prefix: string, value: string) =>
        `${prefix}${value.replace(CONTAINER_VALUE_NAME, scopeName)}`,
    );
  return restore(replaced);
};

// ─── view-transition-name Scoping ────────────────────────────────────────────

/**
 * Scope `view-transition-name` property values so transition names from
 * different components never collide on the same page.
 *
 * Only names *declared* via `view-transition-name:` in this CSS are scoped —
 * any `::view-transition-*` pseudo-elements referencing names not declared here
 * are left untouched. The keywords `none` and `auto` are not scoped.
 */
export const scopeViewTransitionNames = (
  css: string,
  componentName: string,
): string => {
  if (!css.includes("view-transition-name")) return css;
  const names = new Set<string>();
  const { css: shielded, restore } = shieldCssStrings(css);
  shielded.replace(
    /(?<![\w-])view-transition-name\s*:\s*([\w-]+)/g,
    (_: string, name: string) => {
      if (name !== "none" && name !== "auto") names.add(name);
      return "";
    },
  );
  if (names.size === 0) return css;

  const scopedNames = new Map<string, string>();
  names.forEach((name) => {
    scopedNames.set(
      name,
      minifyAttributeName(`bascik__${componentName}__vtn__${name}`),
    );
  });
  const replaced = shielded
    .replace(
      /((?<![\w-])view-transition-name\s*:\s*)([\w-]+)(?![\w-])/gm,
      (match: string, prefix: string, name: string) => {
        const scoped = scopedNames.get(name);
        return scoped === undefined ? match : `${prefix}${scoped}`;
      },
    )
    .replace(
      /(::view-transition-(?:old|new|group|image-pair)\()([\w-]+)(\))/gm,
      (match: string, prefix: string, name: string, suffix: string) => {
        const scoped = scopedNames.get(name);
        return scoped === undefined ? match : `${prefix}${scoped}${suffix}`;
      },
    );
  return restore(replaced);
};

// ─── @counter-style Name Scoping ─────────────────────────────────────────────

/**
 * Scope `@counter-style` names so that custom counter identifiers from
 * different components never collide.
 *
 * Handles:
 *   @counter-style thumbs { … }              →  @counter-style bascik__comp__counter__thumbs { … }
 *   list-style: thumbs                        →  list-style: bascik__comp__counter__thumbs
 *   list-style-type: thumbs                   →  list-style-type: bascik__comp__counter__thumbs
 *   counter(section, thumbs)                  →  counter(section, thumbs) -> scoped
 *   counters(section, ".", thumbs)            →  counters(section, ".", bascik__comp__counter__thumbs)
 *
 * Only names *declared* in this CSS are scoped — built-in counter styles
 * (e.g. `decimal`, `disc`, `none`) and names from other components are
 * left untouched.
 */
export const scopeCounterStyleNames = (
  css: string,
  componentName: string,
): string => {
  if (!css.includes("@counter-style")) return css;
  const names = new Set<string>();
  const { css: shielded, restore } = shieldCssStrings(css);
  // Collect all @counter-style declarations
  shielded.replace(
    /@counter-style\s+([\w-]+)\s*\{/g,
    (_: string, name: string) => {
      names.add(name);
      return "";
    },
  );
  if (names.size === 0) return css;

  const scopedNames = new Map<string, string>();
  names.forEach((name) => {
    scopedNames.set(
      name,
      minifyAttributeName(`bascik__${componentName}__counter__${name}`),
    );
  });
  // One pass per pattern over whole names: rewriting one name at a time let a
  // later name match inside an earlier generated name or a longer name.
  const scopeName = (match: string, prefix: string, name: string): string => {
    const scoped = scopedNames.get(name);
    return scoped === undefined ? match : `${prefix}${scoped}`;
  };
  const replaced = shielded
    // The @counter-style declaration
    .replace(/(@counter-style\s+)([\w-]+)(?=\s*\{)/gm, scopeName)
    // list-style and list-style-type property references
    .replace(/((?<![\w-])list-style(?:-type)?\s*:\s*)([\w-]+)/gm, scopeName)
    // counter() second argument: counter(name, style)
    .replace(/((?<![\w-])counter\([^,)]+,\s*)([\w-]+)(?=[^)]*\))/gm, scopeName)
    // counters() third argument: counters(name, sep, style)
    .replace(
      /((?<![\w-])counters\([^,)]+,\s*[^,)]+,\s*)([\w-]+)(?=[^)]*\))/gm,
      scopeName,
    );
  return restore(replaced);
};

// ─── anchor-name / @position-try Scoping ─────────────────────────────────────

/**
 * Scope CSS anchor names (dashed-idents declared with `anchor-name`) so that
 * anchor identifiers from different components never collide on the same page.
 *
 * Handles:
 *   anchor-name: --my-anchor              →  anchor-name: --bascik__comp__anchor__my-anchor
 *   position-anchor: --my-anchor          →  position-anchor: --bascik__comp__anchor__my-anchor
 *   @position-try --my-anchor { … }       →  @position-try --bascik__comp__anchor__my-anchor { … }
 *
 * Only anchor names *declared* via `anchor-name:` in this CSS are scoped.
 * References in `position-anchor` or `@position-try` that reference names not
 * declared here are left untouched.
 *
 * Note: anchor names are dashed-idents (`--name`) like CSS custom properties
 * but are a separate namespace — this function is independent of
 * `scopeCssCustomProperties`.
 */
export const scopeAnchorNames = (
  css: string,
  componentName: string,
): string => {
  if (!css.includes("anchor-name") && !css.includes("@position-try"))
    return css;
  const names = new Set<string>();
  const { css: shielded, restore } = shieldCssStrings(css);
  // Collect all anchor-name: --name declarations and @position-try --name declarations
  shielded.replace(
    /(?<![\w-])anchor-name\s*:\s*--(\w[\w-]*)/g,
    (_: string, name: string) => {
      names.add(name);
      return "";
    },
  );
  shielded.replace(
    /@position-try\s+--(\w[\w-]*)/g,
    (_: string, name: string) => {
      names.add(name);
      return "";
    },
  );
  if (names.size === 0) return css;

  const scopedNames = new Map<string, string>();
  names.forEach((name) => {
    scopedNames.set(
      name,
      minifyAttributeName(`bascik__${componentName}__anchor__${name}`),
    );
  });
  const scopeName = (match: string, prefix: string, name: string): string => {
    const scoped = scopedNames.get(name);
    return scoped === undefined ? match : `${prefix}--${scoped}`;
  };
  const replaced = shielded
    .replace(/((?<![\w-])anchor-name\s*:\s*)--(\w[\w-]*)(?![\w-])/gm, scopeName)
    .replace(
      /((?<![\w-])position-anchor\s*:\s*)--(\w[\w-]*)(?![\w-])/gm,
      scopeName,
    )
    .replace(/(@position-try\s+)--(\w[\w-]*)(?=\s*\{)/gm, scopeName);
  return restore(replaced);
};

// ─── Inline <style> Tag Extraction ───────────────────────────────────────────

/**
 * Extract the content of all `<style>` blocks from component HTML, returning
 * the HTML without `<style>` tags and the extracted CSS string.
 *
 * Inner contents of raw-text/code elements (`<code>`, `<pre>`, `<script>`,
 * `<textarea>`) are shielded so literal `<style>` tags in code examples are
 * never extracted.
 */
export const extractInlineStyles = (
  html: string,
): { html: string; css: string } => {
  if (!html || !html.includes("<style")) {
    return { html, css: "" };
  }

  // Mask HTML comments before shielding element contents so that a literal
  // `<style>` reference inside a comment (e.g. "keep CSS in this file's
  // <style> block") is never mistaken for a real style tag opener.
  // The scanner reports only real comments: `<!--` inside a `<style>` block
  // (a CSS string, or a stylesheet wrapped in `<!-- -->`) is CSS text, and
  // hiding it would send the shield token out with the extracted CSS.
  const commentShield = shieldHtmlComments(html);
  const htmlWithMaskedComments = commentShield.html;

  const shielded = shieldElementContents(htmlWithMaskedComments, [
    "code",
    "pre",
    "script",
    "textarea",
  ]);

  const cssBlocks: string[] = [];
  const collectStyleBlock = (
    _match: string,
    openTag: string,
    styleContent: string,
  ): string => {
    let css = removeCommentsFromCss(styleContent).trim();
    if (!css) return "";
    // Read `media` the way the browser does, so a range query such as
    // `(width > 600px)` is read whole. The first `media` attribute counts.
    const media =
      readStartTagAttributes(openTag, 0)
        .find((attribute) => attribute.name === "media")
        ?.value.trim() ?? "";
    // Only `all` (or no value) applies everywhere; `screen` does not apply
    // when printing, so it keeps its wrapper like any other query.
    if (media && media.toLowerCase() !== "all") {
      css = `@media ${media} {\n${css}\n}`;
    }
    cssBlocks.push(css);
    return "";
  };

  // Removing a block can join the text around it into a new `<style>` block
  // (for example `<sty<style>a{}</style>le>b{}</style>`), so repeat until the
  // HTML stops changing. Every pass that changes the HTML shortens it, so the
  // loop always ends.
  let cleanedHtml = shielded.html;
  let previousHtml: string;
  do {
    previousHtml = cleanedHtml;
    // `(<style(?=[\t\n\f\r />])(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/style(?:[\t\n\f\r /][^>]*)?>)`
    // (flags `gi`), in linear time.
    cleanedHtml = replaceScannedElements(
      cleanedHtml,
      "style",
      { opener: "tag-space", closer: "attributes" },
      (openTag, styleContent) => collectStyleBlock("", openTag, styleContent),
    );
  } while (cleanedHtml !== previousHtml);

  // Restore shielded element content first, then restore masked HTML comments.
  const restoredHtml = commentShield.restore(shielded.restore(cleanedHtml));

  return {
    html: restoredHtml,
    css: cssBlocks.join("\n"),
  };
};

// ─── Inline <style> Tag Scoping ───────────────────────────────────────────────

/**
 * Process every `<style>` block inside a component's HTML, applying the full
 * CSS scoping pipeline (class names, element selectors, @keyframes, @layer,
 * @container names, and custom properties).
 *
 * Returns the modified HTML and the list of element names converted to classes
 * so the caller can inject those classes into the HTML in one pass, alongside
 * any classes from a paired `.css` file.
 */
export const scopeInlineStyleTags = (
  html: string,
  componentName: string,
  baseFilePath?: string,
): {
  html: string;
  elementsConvertedClasses: string[];
  idsConverted: { idName: string; className: string }[];
} => {
  if (!html.includes("<style") && !html.includes("<STYLE")) {
    return { html, elementsConvertedClasses: [], idsConverted: [] };
  }
  const allElementClasses: string[] = [];
  const allIdsConverted: { idName: string; className: string }[] = [];
  // `(<style(?=[\t\n\f\r />])(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/style(?:[\t\n\f\r /][^>]*)?>)`
  // (flags `gi`), in linear time.
  const processedHtml = replaceScannedElements(
    html,
    "style",
    { opener: "tag-space", closer: "attributes" },
    (open: string, styleContent: string, close: string) => {
      let css = resolveCssImportsSync(
        removeCommentsFromCss(styleContent),
        baseFilePath,
      );
      // Shield strings/url() so dots inside them aren't treated as class selectors
      const { css: shieldedCss, restore } = shieldCssStrings(css);
      css = restore(scopeCssClassSelectors(shieldedCss, componentName));
      const { css: idCss, idsConverted } = convertCssIdSelectorsToClasses(
        css,
        componentName,
      );
      css = idCss;
      allIdsConverted.push(...idsConverted);
      const { css: elCss, elementsConvertedClasses } =
        convertCssElementSelectorsToClasses(css, componentName);
      css = elCss;
      allElementClasses.push(...elementsConvertedClasses);
      css = prefixKeyframes(css, componentName);
      css = removeIdSelectors(css);
      css = scopeCssCustomProperties(css, componentName);
      css = scopeLayerNames(css, componentName);
      css = scopeContainerNames(css, componentName);
      css = scopeViewTransitionNames(css, componentName);
      css = scopeCounterStyleNames(css, componentName);
      css = scopeAnchorNames(css, componentName);
      return `${open}${css}${close}`;
    },
  );
  return {
    html: processedHtml,
    elementsConvertedClasses: allElementClasses,
    idsConverted: allIdsConverted,
  };
};

// ─── CSS Deduplication ────────────────────────────────────────────────────────

/**
 * Return the CSS string for each unique component name exactly once,
 * preserving first-seen order. Prevents duplicate `<style>` blocks when a
 * component is used multiple times on the same page.
 */
export const deduplicateCss = (
  usedComponents: Pick<
    BascikComponent,
    "name" | "cssFileContent" | "requiresPerInstanceCss"
  >[],
  dedup: boolean = true,
): string => {
  let combined: string;
  if (!dedup) {
    // Per-instance class scoping: every instance emits its own CSS block.
    combined = usedComponents
      .map(({ cssFileContent }) => cssFileContent)
      .filter((css): css is string => Boolean(css))
      .join(" ");
  } else {
    const seen = new Set<string>();
    combined = usedComponents
      .filter(({ name, requiresPerInstanceCss }) => {
        if (requiresPerInstanceCss) return true;
        if (seen.has(name)) return false;
        seen.add(name);
        return true;
      })
      .map(({ cssFileContent }) => cssFileContent)
      .filter((css): css is string => Boolean(css))
      .join(" ");
  }
  return hoistCssImports(combined);
};
