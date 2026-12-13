/**
 * Warnings for a component an agent writes: tokens first, and components
 * the size of a section, not a page. A warning never stops the write; the
 * tool's answer lists it so the agent can fix it.
 *
 * Rules (each warning says which):
 * - **token-value**: in a declaration of the component's `<style>`, a
 *   literal color (#hex, rgb(), hsl(), oklch(), oklab()) or length (px, rem,
 *   em) equal, case and spaces aside, to a site token's value or to one arm
 *   of its light-dark(): write `var(--token)`.
 * - **many-colors**: more than MAX_LITERAL_COLORS literal colors in the
 *   component's `<style>` while the site has color tokens: the component
 *   has its own palette, which also misses the site's dark theme.
 * - **page-sized**: the markup (outside comments, `<style>`, `<script>`)
 *   has a `<main>`, or both a `<header>` and a `<footer>`, or more than
 *   MAX_SECTIONS `<section>` elements: it is a page, not a component; split
 *   it into components the page lists.
 *
 * Custom property declarations (`--x: #fff`) and var() fallbacks
 * (`var(--space-3, 1rem)`) are not counted: a fallback is the token's own
 * default. The same rules and regular expressions are the trials' idiom
 * checks (`trials/idiom.ts`).
 */
import { parseSource, walk } from "./source.ts";

/** A site token as `list_tokens` gives it (only what is read here). */
export interface TokenValue {
  name: string;
  value: string;
  kind?: string;
}

/**
 * The most literal colors a component may have before many-colors: the
 * shipped example components and the starter's have at most 3; the trials'
 * page-sized components had 24 to 65 (studio/NEXT.md, home-section).
 */
export const MAX_LITERAL_COLORS = 6;
/** The most `<section>` elements in one component before page-sized. */
export const MAX_SECTIONS = 3;

export const RAW_COLOR =
  /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab)\([^)]*\)/gi;
export const RAW_LENGTH = /(?<![\w.-])-?\d*\.?\d+(?:px|rem|em)\b/g;

/** A token's plain values: its value, and both arms of light-dark(). */
export function tokenValues(token: TokenValue): string[] {
  const value = token.value.trim().toLowerCase();
  const arms = /^light-dark\((.*),(.*)\)$/.exec(value);
  return arms ? [value, arms[1]!.trim(), arms[2]!.trim()] : [value];
}

/** One literal value in a declaration, with its 1-based line in the file. */
interface Literal {
  value: string;
  line: number;
  kind: "color" | "length";
}

/** Every literal color and length in the declarations of the template's <style> elements. O(length). */
function literals(html: string): Literal[] {
  const found: Literal[] = [];
  const lineAt = (offset: number) => html.slice(0, offset).split("\n").length;
  for (const element of walk(parseSource(html))) {
    if (element.tag !== "style") continue;
    const css = html.slice(element.startTagEnd, element.contentEnd);
    // Declarations are what lies between ; { and }, with their offsets.
    for (const part of css.matchAll(/[^;{}]+/g)) {
      const declaration = part[0];
      const colon = declaration.indexOf(":");
      if (colon === -1 || declaration.slice(0, colon).trim().startsWith("--"))
        continue;
      // A fallback is blanked to spaces, so offsets stay right.
      const value = declaration
        .slice(colon + 1)
        .replace(/var\(\s*--[\w-]+\s*,[^)]*\)/g, (text) =>
          " ".repeat(text.length),
        );
      const base = element.startTagEnd + part.index + colon + 1;
      for (const [kind, pattern] of [
        ["color", RAW_COLOR],
        ["length", RAW_LENGTH],
      ] as const) {
        for (const match of value.matchAll(pattern)) {
          found.push({
            value: match[0],
            line: lineAt(base + match.index),
            kind,
          });
        }
      }
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

/** The warnings for a component's template, given the site's tokens. */
export function styleWarnings(
  html: string,
  tokens: readonly TokenValue[],
): string[] {
  const warnings: string[] = [];
  const byValue = new Map<string, string>();
  for (const token of tokens) {
    for (const value of tokenValues(token)) {
      if (!byValue.has(value)) byValue.set(value, token.name);
    }
  }
  const found = literals(html);
  for (const literal of found) {
    const token = byValue.get(literal.value.toLowerCase().replace(/\s+/g, " "));
    if (token) {
      warnings.push(
        `token-value: line ${literal.line}: ${literal.value} is the site's token ${token}. Write var(${token}).`,
      );
    }
  }
  const colors = found.filter((each) => each.kind === "color");
  const colorTokens = tokens.filter((token) => token.kind === "color").length;
  if (colorTokens > 0 && colors.length > MAX_LITERAL_COLORS) {
    warnings.push(
      `many-colors: ${colors.length} literal colors (more than ${MAX_LITERAL_COLORS}) while the site has ${colorTokens} color tokens: ${[...new Set(colors.map((each) => `${each.value} (line ${each.line})`))].slice(0, 10).join(", ")}${colors.length > 10 ? ", …" : ""}. Use the site's color tokens (list_tokens), so the component matches the site and its dark theme.`,
    );
  }
  const tags = new Map<string, number>();
  for (const element of walk(parseSource(html))) {
    tags.set(element.tag, (tags.get(element.tag) ?? 0) + 1);
  }
  const has = (tag: string) => (tags.get(tag) ?? 0) > 0;
  const sections = tags.get("section") ?? 0;
  const why = [
    has("main") ? "a <main>" : "",
    has("header") && has("footer") ? "a <header> and a <footer>" : "",
    sections > MAX_SECTIONS
      ? `${sections} <section> elements (more than ${MAX_SECTIONS})`
      : "",
  ].filter(Boolean);
  if (why.length > 0) {
    warnings.push(
      `page-sized: the markup has ${why.join(" and ")}, so it is a page, not a component. Keep the site's own header and footer components in the page, and split the rest into one component per section that the page lists.`,
    );
  }
  return warnings;
}

/** A tool's answer with its warnings, if any, after it. */
export function withWarnings(answer: string, warnings: string[]): string {
  return warnings.length === 0
    ? answer
    : `${answer}\nWarnings (written anyway; fix these):\n${warnings.map((each) => `- ${each}`).join("\n")}`;
}
