/**
 * Styles for an element of a component, kept where Bascik keeps them: in the
 * component's own `<style>` block, under the element's class (or its tag
 * name when it is the only one). The block is scoped to the component, so
 * one change restyles every place the component is used, and nothing else.
 *
 * Only the rule whose selector is exactly that class or tag is read and
 * written. Rules inside `@media` and the like, and longer selectors such as
 * `.card:hover`, are left alone. A variant's rule is written the same way,
 * under `<root rule>[data-variant="<name>"]`. This module also reads the
 * custom properties a global stylesheet declares on `:root`, for tokens.
 */
import {
  checkedDeclaration,
  parseSource,
  walk,
  type SourceElement,
} from "./source.ts";

interface Rule {
  selector: string;
  /** The line the rule starts on is indented by this. */
  indent: string;
  bodyStart: number;
  bodyEnd: number;
}

interface Declaration {
  property: string;
  value: string;
  /** From the first character of the property to just past its `;`. */
  start: number;
  end: number;
  valueStart: number;
  valueEnd: number;
}

/** Where a comment or a quoted string that starts at `at` ends, or `at`. */
function skip(css: string, at: number): number {
  if (css.startsWith("/*", at)) {
    const end = css.indexOf("*/", at + 2);
    return end === -1 ? css.length : end + 2;
  }
  const quote = css[at];
  if (quote !== '"' && quote !== "'") return at;
  for (let to = at + 1; to < css.length; to++) {
    if (css[to] === "\\") to++;
    else if (css[to] === quote) return to + 1;
  }
  return css.length;
}

/** Where the block that opens at `open` (a `{`) closes: the index of its `}`. */
function blockEnd(css: string, open: number): number {
  let depth = 0;
  for (let at = open; at < css.length; at++) {
    const past = skip(css, at);
    if (past !== at) {
      at = past - 1;
    } else if (css[at] === "{") depth++;
    else if (css[at] === "}" && --depth === 0) return at;
  }
  return css.length;
}

/** The top-level rules between `from` and `to`. O(length). */
function rulesIn(css: string, from: number, to: number): Rule[] {
  const rules: Rule[] = [];
  let preludeStart = from;
  for (let at = from; at < to; at++) {
    const past = skip(css, at);
    if (past !== at) {
      // A comment before a rule is not part of its selector.
      if (css.slice(preludeStart, at).trim() === "") preludeStart = past;
      at = past - 1;
    } else if (css[at] === ";") preludeStart = at + 1;
    else if (css[at] === "{") {
      const end = Math.min(blockEnd(css, at), to);
      const prelude = css.slice(preludeStart, at);
      const lead = prelude.length - prelude.trimStart().length;
      const lineStart = css.lastIndexOf("\n", preludeStart + lead) + 1;
      rules.push({
        selector: prelude.trim().replace(/\s+/g, " "),
        indent: /^[ \t]*/.exec(css.slice(lineStart))![0],
        bodyStart: at + 1,
        bodyEnd: end,
      });
      at = end;
      preludeStart = end + 1;
    }
  }
  return rules;
}

/** The declarations written directly in a rule's body. O(length). */
function declarationsIn(css: string, rule: Rule): Declaration[] {
  const found: Declaration[] = [];
  let start = rule.bodyStart;
  let parens = 0;
  const take = (end: number, past: number) => {
    const text = css.slice(start, end);
    const colon = text.indexOf(":");
    const lead = text.length - text.trimStart().length;
    if (colon > lead) {
      const value = text.slice(colon + 1);
      const valueStart =
        start + colon + 1 + (value.length - value.trimStart().length);
      found.push({
        property: text.slice(lead, colon).trim(),
        value: value.trim(),
        start: start + lead,
        end: past,
        valueStart,
        valueEnd: valueStart + value.trim().length,
      });
    }
    start = past;
  };
  for (let at = rule.bodyStart; at < rule.bodyEnd; at++) {
    const past = skip(css, at);
    if (past !== at) {
      if (css.slice(start, at).trim() === "") start = past;
      at = past - 1;
    } else if (css[at] === "(") parens++;
    else if (css[at] === ")") parens = Math.max(0, parens - 1);
    else if (css[at] === ";" && parens === 0) take(at, at + 1);
    else if (css[at] === "{") {
      // A nested rule: not a declaration of this one.
      at = blockEnd(css, at);
      start = at + 1;
    }
  }
  take(rule.bodyEnd, rule.bodyEnd);
  return found;
}

const CLASS_NAME = /^-?[A-Za-z_][\w-]*$/;

/**
 * The selector an element's styles are kept under: its first class, or its
 * tag name when no other element of the template has that tag.
 */
export function scopedSelector(html: string, element: SourceElement): string {
  const first = element.attributes
    .find((each) => each.name === "class")
    ?.value.trim()
    .split(/\s+/)[0];
  if (first && CLASS_NAME.test(first)) return `.${first}`;
  let same = 0;
  for (const each of walk(parseSource(html))) {
    if (each.tag === element.tag) same++;
  }
  if (same === 1) return element.tag;
  throw new Error(
    `This <${element.tag}> has no class, and the component has ${same} of them, so there is no rule that means only this one. Give it a class in the source first.`,
  );
}

/** The component's style block: its first top-level `<style>`. */
export const styleBlock = (html: string): SourceElement | undefined =>
  parseSource(html).find(
    (each) => each.tag === "style" && each.closed === "tag",
  );

function ruleFor(
  html: string,
  block: SourceElement,
  selector: string,
): Rule | undefined {
  // The last one wins in CSS, so the last one is the one read and written.
  return rulesIn(html, block.startTagEnd, block.contentEnd).findLast(
    (rule) => rule.selector === selector,
  );
}

/** The declarations of the rule written exactly as `selector`, or {}. */
export function readRule(
  html: string,
  selector: string,
): Record<string, string> {
  const block = styleBlock(html);
  const rule = block && ruleFor(html, block, selector);
  return rule
    ? Object.fromEntries(
        declarationsIn(html, rule).map((each) => [each.property, each.value]),
      )
    : {};
}

/** The declarations of the element's rule in the component's style block. */
export const readScoped = (
  html: string,
  element: SourceElement,
): Record<string, string> => readRule(html, scopedSelector(html, element));

/**
 * Set one property in the element's rule, or remove it (`value` null or
 * empty). The rule, and the style block, are made when they are not there.
 */
export const setScoped = (
  html: string,
  element: SourceElement,
  property: string,
  value: string | null,
): string => setRule(html, scopedSelector(html, element), property, value);

/** `html` with an empty rule for `selector` at the end of its style block. */
export function addRule(html: string, selector: string): string {
  const block = styleBlock(html);
  if (!block) return `<style>\n  ${selector} {\n  }\n</style>\n${html}`;
  if (ruleFor(html, block, selector)) {
    throw new Error(`The component already has a rule ${selector}.`);
  }
  const end = html.slice(0, block.contentEnd).trimEnd().length;
  return `${html.slice(0, end)}\n  ${selector} {\n  }\n${html.slice(block.contentEnd)}`;
}

/**
 * Set one property in the rule written exactly as `selector`, or remove it
 * (`value` null or empty). The rule, and the style block, are made when they
 * are not there.
 */
export function setRule(
  html: string,
  selector: string,
  property: string,
  value: string | null,
): string {
  const wanted = checkedDeclaration(property, value);
  const block = styleBlock(html);
  if (!block) {
    return wanted === ""
      ? html
      : `<style>\n  ${selector} {\n    ${property}: ${wanted};\n  }\n</style>\n${html}`;
  }
  const rule = ruleFor(html, block, selector);
  if (!rule) {
    if (wanted === "") return html;
    const end = html.slice(0, block.contentEnd).trimEnd().length;
    return `${html.slice(0, end)}\n  ${selector} {\n    ${property}: ${wanted};\n  }\n${html.slice(block.contentEnd)}`;
  }
  const all = declarationsIn(html, rule).filter(
    (each) => each.property === property,
  );
  if (all.length > 1) {
    throw new Error(
      `${selector} sets ${property} ${all.length} times. Which one counts is for the source to say: edit it there.`,
    );
  }
  const written = all[0];
  if (written && wanted !== "") {
    return (
      html.slice(0, written.valueStart) + wanted + html.slice(written.valueEnd)
    );
  }
  if (written) {
    // Take the declaration's whole line when it has one to itself.
    const lineStart = html.lastIndexOf("\n", written.start) + 1;
    const alone = html.slice(lineStart, written.start).trim() === "";
    const lineEnd = html.indexOf("\n", written.end);
    const toEnd =
      alone && lineEnd !== -1 && html.slice(written.end, lineEnd).trim() === "";
    return toEnd
      ? html.slice(0, lineStart) + html.slice(lineEnd + 1)
      : html.slice(0, written.start) + html.slice(written.end);
  }
  if (wanted === "") return html;
  const body = html.slice(rule.bodyStart, rule.bodyEnd);
  const end = rule.bodyStart + body.trimEnd().length;
  const last = html[end - 1];
  const close = body.trim() === "" || last === ";" || last === "}" ? "" : ";";
  return `${html.slice(0, end)}${close}\n${rule.indent}  ${property}: ${wanted};${
    body.includes("\n") || body.trim() === "" ? `\n${rule.indent}` : " "
  }${html.slice(rule.bodyEnd)}`;
}

/* ---- Variants: a named look a page picks for one use of a component ---- */

/**
 * A page picks a variant with `data-variant="<name>"` on the component's tag.
 * Bascik forwards every attribute but `data-bascik-*` from the tag to the
 * component's root element (Attribute Inheritance), and leaves an attribute
 * selector as written after the scoped class before it, so the component's
 * rule `.card[data-variant="featured"]` matches that one use. A class on the
 * tag would not do: an inherited class stays global, and the component's own
 * `.featured` is renamed to its scoped name.
 */
export const VARIANT_ATTRIBUTE = "data-variant";

/** A variant's name: lowercase letters and digits, words joined by hyphens. */
export const VARIANT_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** What Bascik passes over when it looks for the root to forward onto. */
const NOT_ROOT = new Set(["style", "script", "link", "meta"]);

/**
 * The selector a component's variants are written under: its root element's
 * rule (its first class, or its tag when it is the only one). A variant
 * styles the root only; parts inside it are styled in the source. Throws,
 * with the reason, when the component cannot take a variant.
 */
export function variantBase(html: string, name: string): string {
  const root = parseSource(html).find((each) => !NOT_ROOT.has(each.tag));
  if (!root) {
    throw new Error(`<${name}> has no root element to put a variant on.`);
  }
  if (root.tag.includes("-")) {
    throw new Error(
      `The root of <${name}> is the component <${root.tag}>. Give <${root.tag}> the variant instead.`,
    );
  }
  if (root.attributes.some((each) => each.name === VARIANT_ATTRIBUTE)) {
    throw new Error(
      `The root of <${name}> sets ${VARIANT_ATTRIBUTE} itself, and a root's own value wins over the one on the tag, so a page cannot pick a variant. Take it off the root first.`,
    );
  }
  try {
    return scopedSelector(html, root);
  } catch (error) {
    throw new Error(
      `A variant is written under the root's rule, and ${(error as Error).message}`,
    );
  }
}

export const variantSelector = (base: string, variant: string): string =>
  `${base}[${VARIANT_ATTRIBUTE}="${variant}"]`;

/**
 * The variants a component defines: each top-level rule of its style block
 * written exactly as `<root rule>[data-variant="<name>"]`, in the order
 * written, once each. O(length).
 */
export function variantsOf(html: string, base: string): string[] {
  const block = styleBlock(html);
  if (!block) return [];
  const prefix = `${base}[${VARIANT_ATTRIBUTE}="`;
  const names = rulesIn(html, block.startTagEnd, block.contentEnd)
    .map((rule) => rule.selector)
    .filter(
      (selector) => selector.startsWith(prefix) && selector.endsWith('"]'),
    )
    .map((selector) => selector.slice(prefix.length, -2))
    .filter((variant) => VARIANT_NAME.test(variant));
  return [...new Set(names)];
}

/* ---- Design tokens: custom properties a global stylesheet declares ---- */

/**
 * The custom properties declared directly in the top-level rules of a
 * stylesheet whose selector is only `:root` or `html` (or a list of the
 * two), in the order written. A block inside an at-rule (`@media`,
 * `@supports`, `@layer`) holds only when its condition does, so it is not
 * read; `skipped` counts those that declare custom properties. A rule such
 * as `:root[data-theme="dark"]` is conditional too, and is not read.
 * O(length).
 */
export function rootCustomProperties(css: string): {
  declarations: { name: string; value: string }[];
  skipped: number;
} {
  const declarations: { name: string; value: string }[] = [];
  let skipped = 0;
  for (const rule of rulesIn(css, 0, css.length)) {
    if (rule.selector.startsWith("@")) {
      if (/--[\w-]+\s*:/.test(css.slice(rule.bodyStart, rule.bodyEnd))) {
        skipped++;
      }
      continue;
    }
    const isRoot = rule.selector
      .split(",")
      .every((each) => [":root", "html"].includes(each.trim()));
    if (!isRoot) continue;
    for (const each of declarationsIn(css, rule)) {
      if (/^--[\w-]+$/.test(each.property) && each.value !== "") {
        declarations.push({ name: each.property, value: each.value });
      }
    }
  }
  return { declarations, skipped };
}

/** One token as `setRootCustomProperties` changed it. */
export interface TokenChange {
  name: string;
  /** Null for a token the stylesheet did not declare: added. */
  before: string | null;
  after: string;
}

const isRootRule = (rule: Rule) =>
  !rule.selector.startsWith("@") &&
  rule.selector
    .split(",")
    .every((each) => [":root", "html"].includes(each.trim()));

/**
 * The custom properties written in `text` (`--name: value;` each), as
 * set_tokens takes them. Anything else in it is an error that says what.
 */
export function tokenDeclarations(
  text: string,
): { name: string; value: string }[] {
  const wrapped = `:root{${text}}`;
  const [rule] = rulesIn(wrapped, 0, wrapped.length);
  const found = rule ? declarationsIn(wrapped, rule) : [];
  if (rulesIn(wrapped, 0, wrapped.length).length !== 1 || /[{}]/.test(text)) {
    throw new Error(
      "Write only declarations, such as --color-accent: #b5541c;",
    );
  }
  const rest = found.reduceRight(
    (left, each) => left.slice(0, each.start) + left.slice(each.end),
    wrapped.slice(0, rule!.bodyEnd),
  );
  const left = rest
    .slice(rule!.bodyStart)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim();
  if (left !== "") {
    throw new Error(
      `Not a declaration: "${left}". Write each as --name: value;`,
    );
  }
  if (found.length === 0) {
    throw new Error("No tokens given. Write --name: value; for each.");
  }
  for (const each of found) {
    if (!/^--[A-Za-z_][\w-]*$/.test(each.property)) {
      throw new Error(
        `${each.property} is not a custom property: a token's name starts with --.`,
      );
    }
    if (each.value === "") throw new Error(`${each.property} has no value.`);
  }
  return found.map((each) => ({ name: each.property, value: each.value }));
}

/**
 * Set custom properties on `:root` in a global stylesheet. A token declared
 * there has its value replaced where it is written (its last declaration,
 * the one that wins); a new one is added at the end of the first `:root`
 * rule, or in a new `:root` rule at the start when there is none. A token
 * written as `light-dark(light, dark)` keeps both: a new value for it must
 * be `light-dark(…)` too, or the change is refused with what to write. Only
 * top-level `:root`/`html` rules are read, as `rootCustomProperties` does.
 * O(length + tokens).
 */
export function setRootCustomProperties(
  css: string,
  tokens: readonly { name: string; value: string }[],
): { css: string; changes: TokenChange[] } {
  const roots = rulesIn(css, 0, css.length).filter(isRootRule);
  const declared = new Map<string, Declaration>();
  for (const rule of roots) {
    for (const each of declarationsIn(css, rule)) {
      if (each.property.startsWith("--")) declared.set(each.property, each);
    }
  }
  const edits: { at: number; end: number; text: string }[] = [];
  const added: string[] = [];
  const changes: TokenChange[] = [];
  const seen = new Set<string>();
  for (const { name, value } of tokens) {
    if (seen.has(name)) throw new Error(`${name} is given twice.`);
    seen.add(name);
    const before = declared.get(name);
    if (
      before &&
      /^light-dark\(/i.test(before.value) &&
      !/^light-dark\(/i.test(value)
    ) {
      throw new Error(
        `${name} is ${before.value}, a light and a dark value. Give both: ${name}: light-dark(<light>, <dark>);`,
      );
    }
    if (before) {
      edits.push({ at: before.valueStart, end: before.valueEnd, text: value });
    } else {
      added.push(`${name}: ${value};`);
    }
    changes.push({ name, before: before?.value ?? null, after: value });
  }
  if (added.length > 0) {
    const first = roots[0];
    if (first) {
      const indent = `${first.indent}  `;
      const body = css.slice(first.bodyStart, first.bodyEnd);
      const trimmed = body.trimEnd();
      const at = first.bodyStart + trimmed.length;
      // A last declaration written without its semicolon gets one first.
      const open =
        trimmed.trim() !== "" && !/[;{]$|\*\/$/.test(trimmed) ? ";" : "";
      edits.push({
        at,
        end: at,
        text: open + added.map((line) => `\n${indent}${line}`).join(""),
      });
    } else {
      edits.push({
        at: 0,
        end: 0,
        text: `:root {\n${added.map((line) => `  ${line}`).join("\n")}\n}\n\n`,
      });
    }
  }
  const result = edits
    // From the end, so each edit leaves the places of those before it; at
    // one place, an insertion before the replacement that ends there.
    .sort((a, b) => b.at - a.at || a.end - a.at - (b.end - b.at))
    .reduce(
      (text, edit) => text.slice(0, edit.at) + edit.text + text.slice(edit.end),
      css,
    );
  return { css: result, changes };
}
