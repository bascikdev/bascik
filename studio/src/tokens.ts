/**
 * The site's design tokens: the custom properties its global stylesheets
 * declare on `:root` or `html`, offered first in the style panel so a change
 * reads `var(--space-3)` rather than `1rem`.
 *
 * A stylesheet is global when a page or a component of the project links it
 * with `<link rel="stylesheet" href="…">` and the link leads to a `.css` file
 * in the pages folder, which Bascik serves at the site's root: `/css/x.css`
 * is `src/pages/css/x.css`. That is how the starter site does it (its
 * `site-head` component links `/css/styles.css`). A link to another site, or
 * a relative link written in a component (whose page is not known), is not
 * followed, and the answer says so.
 */
import { existsSync, realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { rootCustomProperties } from "./css.ts";
import {
  listComponents,
  listPages,
  MAX_SOURCE_BYTES,
  type Project,
} from "./project.ts";
import { parseSource, walk } from "./source.ts";
import { pagesUsing } from "./review/scope.ts";

/** What a token is for, by the rule in `tokenKind`. */
export type TokenKind = "color" | "length" | "font" | "other";

export interface Token {
  /** With its dashes: `--color-accent`. */
  name: string;
  value: string;
  /** The stylesheet it is from, relative to the project. */
  file: string;
  kind: TokenKind;
}

export interface Tokens {
  tokens: Token[];
  /** The global stylesheets read, relative to the project, in link order. */
  stylesheets: string[];
  /** What was not read, and why, one sentence each. */
  skipped: string[];
}

/** The most stylesheets read and tokens returned: more than a site has. */
const MAX_STYLESHEETS = 20;
const MAX_TOKENS = 500;

const COLOR_VALUE =
  /^(#[0-9a-f]{3,8}|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(.*\)|transparent|currentcolor|black|white)$/i;
const LENGTH_VALUE =
  /^(0|-?(\d+\.?\d*|\.\d+)(px|rem|em|%|ch|ex|lh|rlh|vw|vh|vmin|vmax|dvw|dvh|svw|svh|lvw|lvh|cqw|cqh|cqi|cqb|pt|cm|mm|in)|(calc|clamp|min|max)\(.*\))$/i;
const COLOR_NAME = /color|bg|fg|accent|text|surface|border/;
const LENGTH_NAME = /space|size|radius|gap|width/;
const FONT_NAME = /font/;

/**
 * A token's kind: by its value first (a color, then a length), then by its
 * name (color words, then length words, then `font`), else `other`. So
 * `--text-sm: 0.8rem` is a length, though `text` is a color word.
 */
export function tokenKind(name: string, value: string): TokenKind {
  if (COLOR_VALUE.test(value)) return "color";
  if (LENGTH_VALUE.test(value)) return "length";
  if (FONT_NAME.test(name)) return "font";
  if (COLOR_NAME.test(name)) return "color";
  if (LENGTH_NAME.test(name)) return "length";
  return "other";
}

/**
 * The kinds of token offered first for a property; every other token is
 * offered under "Other". A property not named here offers all under Other.
 */
export const FITS: Readonly<Record<string, readonly TokenKind[]>> = {
  color: ["color"],
  background: ["color"],
  "background-color": ["color"],
  "border-color": ["color"],
  "font-size": ["length"],
  "font-family": ["font"],
  "font-weight": ["font"],
  padding: ["length"],
  margin: ["length"],
  gap: ["length"],
  "border-radius": ["length"],
  width: ["length"],
};

/** Where a stylesheet link leads in the pages folder, or why it is not read. */
function linkTarget(
  project: Project,
  href: string,
  from: { kind: "page" | "component"; file: string },
): string | { skip: string } {
  const path = href.split(/[?#]/)[0]!;
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(path)) {
    return { skip: `${href} is on another site.` };
  }
  if (!path.endsWith(".css")) return { skip: `${href} is not a .css file.` };
  let target: string;
  if (path.startsWith("/")) target = join(project.pagesDir, path);
  else if (from.kind === "page") target = resolve(dirname(from.file), path);
  else {
    return {
      skip: `${href} in ${relative(project.root, from.file)} is relative, and a component's page is not known.`,
    };
  }
  if (!existsSync(target)) {
    return { skip: `${href} is not a file in src/pages.` };
  }
  const real = realpathSync(target);
  if (!real.startsWith(project.pagesDir + sep)) {
    return { skip: `${href} leads outside src/pages.` };
  }
  return real;
}

/** The stylesheets a page's or component's HTML links, as `linkTarget` reads them. */
function linksIn(
  project: Project,
  html: string,
  from: { kind: "page" | "component"; file: string },
): (string | { skip: string })[] {
  if (!html.includes("stylesheet")) return [];
  const found: (string | { skip: string })[] = [];
  for (const element of walk(parseSource(html))) {
    const attribute = (name: string) =>
      element.attributes.find((each) => each.name === name)?.value;
    const rel = attribute("rel")?.toLowerCase().split(/\s+/) ?? [];
    const href = attribute("href");
    if (element.tag !== "link" || !rel.includes("stylesheet") || !href) {
      continue;
    }
    found.push(linkTarget(project, href, from));
  }
  return found;
}

/**
 * The pages a global stylesheet (absolute path) styles: those that link it,
 * and those that use a component that links it (the starter's `site-head`),
 * directly or through other components. O(size of the pages and components).
 */
export async function pagesLinking(
  project: Project,
  sheet: string,
): Promise<string[]> {
  const pages = new Set<string>();
  for (const page of await listPages(project)) {
    const file = join(project.pagesDir, page);
    const html = await readFile(file, "utf8");
    if (linksIn(project, html, { kind: "page", file }).includes(sheet)) {
      pages.add(page);
    }
  }
  const using = await pagesUsing(project);
  for (const component of await listComponents(project)) {
    const file = join(project.root, component.path);
    const html = await readFile(file, "utf8");
    if (linksIn(project, html, { kind: "component", file }).includes(sheet)) {
      for (const page of using.get(component.name) ?? []) pages.add(page);
    }
  }
  return [...pages].sort();
}

/** The project's global stylesheets and the tokens they declare. */
export async function readTokens(project: Project): Promise<Tokens> {
  const skipped: string[] = [];
  const sheets: string[] = [];
  const files = [
    ...(await listPages(project)).map((page) => ({
      kind: "page" as const,
      file: join(project.pagesDir, page),
    })),
    ...(await listComponents(project)).map((component) => ({
      kind: "component" as const,
      file: join(project.root, component.path),
    })),
  ];
  // O(size of the pages and components): each is read once.
  for (const from of files) {
    const html = await readFile(from.file, "utf8");
    for (const target of linksIn(project, html, from)) {
      if (typeof target !== "string") {
        if (!skipped.includes(target.skip)) skipped.push(target.skip);
      } else if (!sheets.includes(target)) sheets.push(target);
    }
  }
  if (sheets.length > MAX_STYLESHEETS) {
    skipped.push(
      `Only the first ${MAX_STYLESHEETS} of ${sheets.length} stylesheets are read.`,
    );
    sheets.length = MAX_STYLESHEETS;
  }
  // The last declaration of a name wins, as in CSS, with the stylesheets in
  // the order they were first linked.
  const byName = new Map<string, Token>();
  for (const sheet of sheets) {
    const file = relative(project.root, sheet).split(sep).join("/");
    if ((await stat(sheet)).size > MAX_SOURCE_BYTES) {
      skipped.push(`${file} is larger than 1 MiB.`);
      continue;
    }
    const { declarations, skipped: inAtRules } = rootCustomProperties(
      await readFile(sheet, "utf8"),
    );
    if (inAtRules > 0) {
      skipped.push(
        `${file}: custom properties inside ${inAtRules} at-rule block${inAtRules === 1 ? "" : "s"} (@media, @supports, @layer) hold only when their condition does, so they are not offered.`,
      );
    }
    for (const { name, value } of declarations) {
      byName.set(name, { name, value, file, kind: tokenKind(name, value) });
    }
  }
  const tokens = [...byName.values()];
  if (tokens.length > MAX_TOKENS) {
    skipped.push(
      `Only the first ${MAX_TOKENS} of ${tokens.length} tokens are offered.`,
    );
    tokens.length = MAX_TOKENS;
  }
  return {
    tokens,
    stylesheets: sheets.map((sheet) =>
      relative(project.root, sheet).split(sep).join("/"),
    ),
    skipped,
  };
}
