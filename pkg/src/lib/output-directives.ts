/**
 * Directive scripts printed by a build script.
 *
 * Build script output is transpiled again so it can contain component tags and
 * plain client scripts. Directive scripts are different: a printed
 * `<script data-bascik-build>` would run at build time and a printed
 * `<script data-bascik-server>` would be registered as request-time code. Build
 * scripts routinely print HTML they did not write (a CMS post body, an API
 * response), so a directive inside that data would execute with the build's
 * privileges. Directives are therefore only honored where an author wrote them
 * in a source file; printed ones are removed before any later pass sees them.
 *
 * The later passes each read printed text with their own grammar, after other
 * passes have joined it to its neighbors: two build scripts' outputs side by
 * side, component expansion, the minifiers. So removal reads every directive
 * any of them could read, and leaves nothing a join could finish:
 *
 * - A script opener is `<script` in any case followed by tag whitespace, `/`
 *   or `>`, the opener every recognizer uses. Its open tag runs along the
 *   quote-aware chain `(?:[^>"']|"[^"]*"|'[^']*')*` to the first `>` it
 *   reaches (`createAttributeScanner`), the widest open tag any recognizer
 *   reads: `BUILD_SCRIPT_RE`'s attributes, `scanRequestScripts` and the
 *   gate's `scriptDirectiveFinder` are all contained in it.
 * - A directive is an opener whose chain can stop at a directive name after
 *   JavaScript's `\s` (`ANY_DIRECTIVE_NAME_MARKER_RE`), or at a sidecar
 *   placeholder's `type="text/bascik-server"` in the request planner's
 *   grammar (`findPlaceholderTypeAnchors`): every recognizer's marker. It is
 *   removed with its body and end tag; an open tag with no end tag is
 *   removed alone, and one with no `>` takes the rest of the output with it.
 * - Nothing removed can close text up. Each stretch kept between removed
 *   spans, and the end of the output, is guarded: a kept `<script` open tag
 *   with no `>`, and a trailing `<` or `<` with the start of `script`, get
 *   their `<` written as `&lt;`. So the text after a removed span, or a
 *   neighbor's output after this one, never finishes a tag here. (A kept
 *   open tag whose `>` lies past a removed span runs across that span's
 *   `<script`, so the next rule already writes it as text.)
 * - A kept `<script` open tag that runs across markup a later pass may edit
 *   is written as text the same way: one whose chain holds a `<` that starts
 *   a tag, an end tag or a comment in a browser (`<` and then a letter, `/`
 *   or `!`), other than a script's end tag. Component expansion edits tags
 *   (a usage, its end tag, a slot wrapper), and the HTML minifier drops
 *   comments: at such a `<`, as in
 *   `<script x=a'b></script><x-apos></x-apos> data-bascik-server…'>`, a
 *   component that renders a quote, or a comment holding one, would move
 *   where the chain closes a quote and let it reach a directive name. A `<`
 *   that starts no markup (`onload="if (a < b) go()"`), a bogus comment
 *   (`<?…>`, which no pass edits), and a script's end tag
 *   (`s.replace(/<script /g, "")</script>`), are kept as written.
 * - Inside the body of a raw-text element this output keeps whole (its open
 *   tag kept as a tag, its end tag in the output), where `&lt;` is not
 *   decoded, such a tag is written in the body's own escape instead: the
 *   letter after `<` as `\u0073` (or `\u0053`) in a JavaScript, JSON or
 *   TypeScript script, and as `\73 ` (or `\53 `) in a `<style>`. Each
 *   means `s` wherever `<script` text can stand there: a string, a template
 *   literal, a regular expression, a comment, and in JavaScript also code,
 *   where `\u0073cript` is the identifier `script` (`if (a <script && b)`,
 *   which `&lt;` or `\u003c` would break). Another body (a template, an
 *   `<xmp>`) has no escape, and gets `&lt;`.
 *
 * Each of these writes a `<` as `&lt;`, or the letter after it as an escape,
 * so no `<` is left before a letter, `/` or `!`: what is written opens no
 * tag, no end tag, no comment and no script opener, and is no tail a
 * neighbor could finish. It moves no quote and no `>`, so it changes no
 * other opener's chain: one left-to-right pass is enough, and running it
 * again removes nothing more. Which one is written never matters to a later
 * pass, and printed text could hold any of them. Every scan is linear
 * (element-content-scan.ts).
 *
 * Passes that rewrite printed text after this one must not undo it: a
 * component's output scope runs before removal (build-scripts.ts), base
 * paths keep every separator they read (base-path.ts), and the minifiers and
 * TypeScript passes keep the directive scripts as they were
 * (`sameDirectiveScripts`, page-minification.ts and page-typescript.ts).
 */
import {
  type CloserIndex,
  createAttributeScanner,
  createCloserIndex,
  createMarkerWalk,
  findWhitespaceMarkerAnchors,
  isScriptOpenerAt,
  isTagNameEndCode,
  nameAt,
  namedCloserEnd,
  scriptOpenerPrefixStart,
} from "./element-content-scan.ts";
import {
  ANY_DIRECTIVE_NAME_LITERAL_RE,
  ANY_DIRECTIVE_NAME_MARKER_RE,
  findPlaceholderTypeAnchors,
} from "./html-patterns.ts";
import { getScriptType, isJavaScriptScript } from "./script-types.ts";

export interface RemovedDirectives {
  html: string;
  /** Directive attribute names found, in order of first appearance (`data-bascik-build`, ...). */
  removed: string[];
  /** How many printed sidecar placeholders (`<script type="text/bascik-server">`) were removed. */
  placeholders?: number;
  /**
   * How many `<script` open tags were written as text (`&lt;script`): left
   * unfinished at the end of the output or of a removed script, or running
   * across markup.
   */
  escaped?: number;
  /**
   * How many of those, inside a printed script's code or a printed style,
   * were written in its own escape instead (`<\u0073cript`, `<\73 cript`),
   * which means the same there. Not counted in `escaped`.
   */
  escapedInCode?: number;
}

/** `a` and `b` (each sorted) merged, without duplicates. */
const mergeSorted = (a: readonly number[], b: readonly number[]): number[] => {
  if (b.length === 0) return [...a];
  if (a.length === 0) return [...b];
  const merged: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const next =
      j >= b.length || (i < a.length && a[i] <= b[j]) ? a[i++] : b[j++];
    if (merged.at(-1) !== next) merged.push(next);
  }
  return merged;
};

/**
 * Where markup a later pass may edit starts in `html`, in increasing order:
 * each `<` that starts a tag, an end tag or a comment in a browser (`<` and
 * then a letter, `/` or `!`), except a script's end tag
 * (`isScriptEndTagAt`). Any other `<` is text wherever it stands, and so is
 * a bogus comment (`<?…>`) to every pass: none edits one.
 */
const editableMarkupStarts = (
  html: string,
  isScriptEndTagAt: (lt: number) => boolean,
): number[] => {
  const starts: number[] = [];
  for (let lt = html.indexOf("<"); lt !== -1; lt = html.indexOf("<", lt + 1)) {
    const code = html.charCodeAt(lt + 1);
    // `| 0x20` maps A-Z onto a-z and nothing else onto a letter.
    const letter = (code | 0x20) >= 0x61 && (code | 0x20) <= 0x7a;
    if (letter || code === 0x21) starts.push(lt);
    else if (code === 0x2f && !isScriptEndTagAt(lt)) starts.push(lt);
  }
  return starts;
};

/**
 * What a kept script opener is written as (see the module comment): a tag,
 * or text, as `&lt;script` in HTML, `<\u0073cript` in JavaScript, JSON or
 * TypeScript code, or `<\73 cript` in CSS.
 */
type OpenerText = "tag" | "html" | "code" | "css";

/** A kept script opener: where it starts, and what it is written as. */
type KeptOpener = readonly [start: number, as: OpenerText];

/**
 * The text a kept opener at `at` starts with, written as `as` (not `"tag"`),
 * and how many characters of `html` it stands for: `<` alone, or `<` and the
 * letter after it (`s` or `S`), whose code is `0x73` or `0x53`.
 */
const openerText = (
  html: string,
  at: number,
  as: Exclude<OpenerText, "tag">,
): readonly [text: string, length: number] => {
  if (as === "html") return ["&lt;", 1];
  const hex = html.charCodeAt(at + 1).toString(16);
  return [as === "code" ? `<\\u00${hex}` : `<\\${hex} `, 2];
};

/** Script types whose body is JSON without `json` in the type. */
const JSON_SCRIPT_TYPES: ReadonlySet<string> = new Set([
  "importmap",
  "speculationrules",
]);

/**
 * Whether a script with open tag `open` holds code where `\u0073` means `s`
 * wherever `<script` text can stand: JavaScript (no type, or a JavaScript
 * type), JSON or TypeScript. A template type (`text/x-template`) holds HTML.
 */
const holdsCode = (open: string): boolean => {
  if (isJavaScriptScript(open)) return true;
  const type = getScriptType(open) ?? "";
  return (
    type.includes("json") ||
    type.includes("typescript") ||
    JSON_SCRIPT_TYPES.has(type)
  );
};

/** Whether `<style` at `start` opens a style element: the whole tag name, in any case. */
const isStyleOpenerAt = (html: string, start: number): boolean =>
  nameAt(html, start + 1, "style") &&
  isTagNameEndCode(html.charCodeAt(start + 6));

/** A directive script removal takes out: `[start, end)`, and its directive name (none for a placeholder). */
interface DirectiveSpan {
  start: number;
  end: number;
  /** Where the open tag ends (just past its `>`), and the end tag starts: `end` when there is none. */
  openTagEnd: number;
  closeStart: number;
  name?: string;
}

/**
 * The directive scripts in `html` (see the module comment), in order and
 * never overlapping, and the script openers kept between them, in order.
 */
const scanDirectiveScripts = (
  html: string,
): { spans: DirectiveSpan[]; kept: KeptOpener[] } => {
  const spans: DirectiveSpan[] = [];
  const kept: KeptOpener[] = [];
  let at = html.indexOf("<");
  if (at === -1) return { spans, kept };
  const nameAnchors = findWhitespaceMarkerAnchors(
    html,
    ANY_DIRECTIVE_NAME_LITERAL_RE,
    ANY_DIRECTIVE_NAME_MARKER_RE,
  );
  const placeholderAnchors = findPlaceholderTypeAnchors(html);
  const isPlaceholderAnchor = new Set(placeholderAnchors);
  const anchors = mergeSorted(nameAnchors, placeholderAnchors);
  const markerAt =
    anchors.length === 0 ? () => -1 : createMarkerWalk(html, anchors, "first");
  const attributeEnd = createAttributeScanner(html);
  const closers = createCloserIndex(
    html,
    namedCloserEnd(html, "script", "attributes"),
  );
  // A script's end tag is no edit: expansion never edits one, and a named
  // slot that moves the script's content puts its placeholder's own end tag
  // after it.
  const scriptEndTagEnd = namedCloserEnd(html, "script", "attributes");
  const markup = editableMarkupStarts(html, (lt) => scriptEndTagEnd(lt) !== -1);
  // The first markup start after the current opener; openers come in order.
  let first = 0;
  /** Whether the chain of the kept opener at `start`, ending at `gt`, runs across markup a later pass may edit. */
  const runsAcrossMarkup = (start: number, gt: number): boolean => {
    while (first < markup.length && markup[first] <= start) first++;
    return first < markup.length && markup[first] < gt;
  };
  // The body of the last raw-text element kept whole, `[rawFrom, rawTo)`: a
  // script's, with its open tag (`rawOpen`), or a style's (no `rawOpen`).
  // `rawText` is what a kept opener inside it is written as, read once. A
  // body starts only after the last one ended, and kept open tags that are
  // tags never overlap (each would be markup in the other's chain), so this
  // is linear.
  let rawFrom = -1;
  let rawTo = -1;
  let rawOpen: string | undefined;
  let rawText: OpenerText | undefined;
  let styleClosers: CloserIndex | undefined;
  const textInBody = (): OpenerText =>
    (rawText ??=
      rawOpen === undefined ? "css" : holdsCode(rawOpen) ? "code" : "html");
  while (at !== -1) {
    const next = html.indexOf("<", at + 1);
    if (!isScriptOpenerAt(html, at)) {
      // A style element kept whole, outside any other body: its body runs
      // to its end tag. Its open tag is read as a script's is.
      if (at >= rawTo && isStyleOpenerAt(html, at)) {
        const gt = attributeEnd(at + 6);
        styleClosers ??= createCloserIndex(
          html,
          namedCloserEnd(html, "style", "attributes"),
        );
        const closer = gt === -1 ? -1 : styleClosers.first(gt + 1, 0);
        if (closer !== -1) {
          rawFrom = gt + 1;
          rawTo = styleClosers.starts[closer];
          rawOpen = undefined;
          rawText = undefined;
        }
      }
      at = next;
      continue;
    }
    const chainStart = at + 7;
    const gt = attributeEnd(chainStart);
    const marker = markerAt(chainStart);
    if (marker === -1) {
      if (gt === -1 || runsAcrossMarkup(at, gt)) {
        const insideBody = at >= rawFrom && at < rawTo;
        kept.push([at, insideBody ? textInBody() : "html"]);
      } else {
        kept.push([at, "tag"]);
        // A script element kept whole, outside any other body: its body
        // runs to its end tag.
        const closer = at >= rawTo ? closers.first(gt + 1, 0) : -1;
        if (closer !== -1) {
          rawFrom = gt + 1;
          rawTo = closers.starts[closer];
          rawOpen = html.slice(at, gt + 1);
          rawText = undefined;
        }
      }
      at = next;
      continue;
    }
    let name: string | undefined;
    if (!isPlaceholderAnchor.has(marker)) {
      ANY_DIRECTIVE_NAME_MARKER_RE.lastIndex = marker;
      name = ANY_DIRECTIVE_NAME_MARKER_RE.exec(html)?.[1]?.toLowerCase();
    }
    let end = html.length;
    let closeStart = end;
    if (gt !== -1) {
      const closer = closers.first(gt + 1);
      end = closer === -1 ? gt + 1 : closers.ends[closer];
      closeStart = closer === -1 ? end : closers.starts[closer];
    }
    spans.push({
      start: at,
      end,
      openTagEnd: gt === -1 ? end : gt + 1,
      closeStart,
      ...(name ? { name } : {}),
    });
    at = end < html.length ? html.indexOf("<", end) : -1;
  }
  return { spans, kept };
};

/** One script element as written: its open tag, body and end tag (empty when it has none). */
export interface ScriptElementParts {
  open: string;
  body: string;
  close: string;
  /** Where the element starts in the text it was read from. */
  start: number;
  /** Where it ends. */
  end: number;
}

/**
 * Every directive script element `removeOutputDirectives` takes out of
 * `html`, as written, in order: a directive or placeholder open tag with its
 * body and end tag (see the module comment). A pass that rewrites a page
 * after removal compares this before and after (page-minification.ts): a
 * change means it made or altered a directive, so its result is not used.
 * Every element the request planner reads (`scanRequestScripts`) is one of
 * these: the same scan with a narrower marker. Linear.
 */
export const directiveScriptParts = (html: string): ScriptElementParts[] =>
  scanDirectiveScripts(html).spans.map(
    ({ start, openTagEnd, closeStart, end }) => ({
      open: html.slice(start, openTagEnd),
      body: html.slice(openTagEnd, closeStart),
      close: html.slice(closeStart, end),
      start,
      end,
    }),
  );

/** Remove every directive `<script>` from build script output. */
export const removeOutputDirectives = (html: string): RemovedDirectives => {
  const { spans, kept } = scanDirectiveScripts(html);
  const removed = new Set<string>();
  let placeholders = 0;
  let escaped = 0;
  let escapedInCode = 0;
  let out = "";
  let keptIndex = 0;

  /**
   * `html[from, to)`, guarded: each kept opener written as text is written
   * as `&lt;script` (or in its body's escape, `openerText`), and the `<` of
   * a trailing `<` with the start of `script` as `&lt;`.
   */
  const guardedStretch = (from: number, to: number): string => {
    const escapes: (readonly [at: number, as: Exclude<OpenerText, "tag">])[] =
      [];
    for (; keptIndex < kept.length && kept[keptIndex][0] < to; keptIndex++) {
      const [at, as] = kept[keptIndex];
      if (as === "tag") continue;
      escapes.push([at, as]);
      if (as === "html") escaped++;
      else escapedInCode++;
    }
    const tail = scriptOpenerPrefixStart(html, from, to);
    if (tail !== -1 && escapes.at(-1)?.[0] !== tail) {
      escapes.push([tail, "html"]);
      // A whole `<script` at the end is an open tag left unfinished.
      if (to - tail === 7) escaped++;
    }
    let text = "";
    let cursor = from;
    for (const [at, as] of escapes) {
      const [written, length] = openerText(html, at, as);
      text += html.slice(cursor, at) + written;
      cursor = at + length;
    }
    return text + html.slice(cursor, to);
  };

  let keptFrom = 0;
  for (const { start, end, name } of spans) {
    if (name) removed.add(name);
    else placeholders++;
    out += guardedStretch(keptFrom, start);
    keptFrom = end;
  }
  out += guardedStretch(keptFrom, html.length);

  if (out === html) return { html, removed: [] };
  return {
    html: out,
    removed: [...removed],
    ...(placeholders > 0 ? { placeholders } : {}),
    ...(escaped > 0 ? { escaped } : {}),
    ...(escapedInCode > 0 ? { escapedInCode } : {}),
  };
};
