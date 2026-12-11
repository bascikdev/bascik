/**
 * Idiom checks on a project's files, with no model in the loop: does what
 * the agent left behind read as Bascik (component tags, scoped CSS, tokens,
 * variants), or as the plain HTML the studio exists to replace?
 *
 * Every check is a pure function of file texts, so it is tested on strings
 * (`idiom.test.ts`). `Files` maps a path (pages as `src/pages/<page>`,
 * components as `<root>/<name>/<name>.html`, the root as the config writes
 * it) to its text. Each check states its rule in its comment; the README
 * repeats them.
 */
import { parseSource, walk, type SourceElement } from "../src/source.ts";

export type Files = Readonly<Record<string, string>>;

/** A design token as `list_tokens` gives it. */
export interface TokenValue {
  name: string;
  value: string;
}

export interface Idiom {
  /** `style=` attributes in pages and components. Must be 0. */
  styleAttributes: { file: string; count: number }[];
  /** Markup repeated 3 or more times in one page or component (created or changed since the start) that is not a component tag. */
  repeatedMarkup: { file: string; signature: string; count: number }[];
  /** Raw values in the CSS of components created or changed since the start that equal a token's value. */
  hardCodedValues: { file: string; value: string; token: string }[];
  /** Literal colors in the CSS of components created or changed since the start, token or not: a color off the site's palette. */
  rawColors: { file: string; value: string }[];
  /** A component tag in a page with a class on it: an inherited class stays global, so the component's scoped rule never matches it. */
  classOnComponentTag: { file: string; tag: string; value: string }[];
  /** Global stylesheets (CSS under src/pages) changed since the start: styles that belong in a component written site-wide. */
  globalCssChanged: string[];
  components: { all: string[]; created: string[] };
  /** Created components named like an existing one plus a suffix (book-card-featured): a copy where a variant was meant. */
  copiedComponents: string[];
  variants: { all: string[]; created: string[] };
  /** Token names written as var(--name) in pages and components that the site declares. */
  tokensUsed: string[];
}

const isPage = (path: string) =>
  path.startsWith("src/pages/") && path.endsWith(".html");
const isComponent = (path: string) =>
  !path.startsWith("src/pages/") && /([a-z0-9-]+)\/\1\.html$/.test(path);
const componentName = (path: string) => path.split("/").at(-2)!;

/** Rule: a start tag with an attribute named `style`. O(length). */
export function countStyleAttributes(html: string): number {
  let count = 0;
  for (const element of walk(parseSource(html))) {
    if (element.attributes.some((each) => each.name === "style")) count++;
  }
  return count;
}

/** An element's shape: its tag, its classes, and its children's shapes, no text. */
function signature(element: SourceElement): string {
  const classes = element.attributes
    .find((each) => each.name === "class")
    ?.value.trim()
    .split(/\s+/)
    .sort()
    .join(".");
  const children = element.children
    .filter((child) => !["script", "style", "template"].includes(child.tag))
    .map(signature)
    .join(",");
  return `${element.tag}${classes ? `.${classes}` : ""}${children ? `(${children})` : ""}`;
}

const descendants = (element: SourceElement): number =>
  element.children.reduce((sum, child) => sum + 1 + descendants(child), 0);

/**
 * Rule: the same shape (tag, classes, children's shapes; text ignored), with
 * at least 3 elements inside it, 3 or more times on one page, not counting
 * the elements inside a shape already counted. A component tag (a name
 * with a hyphen) is the idiom, so it never counts, and neither does
 * anything in <head>. O(elements × depth).
 */
export function repeatedMarkup(
  html: string,
): { signature: string; count: number }[] {
  const counts = new Map<string, number>();
  const visit = (element: SourceElement) => {
    if (element.tag === "head" || element.tag.includes("-")) return;
    if (descendants(element) >= 3) {
      const key = signature(element);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const child of element.children) visit(child);
  };
  for (const root of parseSource(html)) visit(root);
  const repeated = [...counts]
    .filter(([, count]) => count >= 3)
    .map(([key, count]) => ({ signature: key, count }));
  // Keep the outermost: a shape inside another repeated shape is part of it.
  return repeated.filter(
    (each) =>
      !repeated.some(
        (other) =>
          other !== each &&
          other.signature.includes(each.signature) &&
          other.count <= each.count,
      ),
  );
}

/** The text of every <style> element in a template. */
function styleText(html: string): string {
  return [...walk(parseSource(html))]
    .filter((element) => element.tag === "style")
    .map((element) => html.slice(element.startTagEnd, element.contentEnd))
    .join("\n");
}

/**
 * The values of a style's declarations, without custom property
 * declarations and with var() fallbacks taken out: a fallback is the
 * token's own default, not a value chosen instead of it.
 */
function declaredValues(css: string): string[] {
  return css.split(/[;{}]/).flatMap((declaration) => {
    const [property, ...rest] = declaration.split(":");
    if (rest.length === 0 || property!.trim().startsWith("--")) return [];
    return [rest.join(":").replace(/var\(\s*--[\w-]+\s*,[^)]*\)/g, "var()")];
  });
}

/** Rule: a literal color (#hex, rgb(), hsl(), oklch()) in a declaration of a component's <style>. */
export function rawColors(html: string): string[] {
  return declaredValues(styleText(html)).flatMap((value) =>
    [...value.matchAll(RAW_COLOR)].map((match) => match[0]),
  );
}

const RAW_COLOR = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab)\([^)]*\)/gi;
const RAW_LENGTH = /(?<![\w.-])-?\d*\.?\d+(?:px|rem|em)\b/g;

/** A token's plain values: its value, and both arms of light-dark(). */
function tokenValues(token: TokenValue): string[] {
  const value = token.value.trim().toLowerCase();
  const arms = /^light-dark\((.*),(.*)\)$/.exec(value);
  return arms ? [value, arms[1]!.trim(), arms[2]!.trim()] : [value];
}

/**
 * Rule: in a declaration of a component's <style>, a literal color (#hex,
 * rgb(), hsl(), oklch()) or length (px, rem, em) equal, case and spaces
 * aside, to a token's value or to one arm of a token's light-dark().
 * Declarations of custom properties and var() fallbacks
 * (`var(--space-3, 1rem)`) are skipped. O(style length + tokens).
 */
export function hardCodedValues(
  html: string,
  tokens: readonly TokenValue[],
): { value: string; token: string }[] {
  const byValue = new Map<string, string>();
  for (const token of tokens) {
    for (const value of tokenValues(token)) {
      if (!byValue.has(value)) byValue.set(value, token.name);
    }
  }
  const found: { value: string; token: string }[] = [];
  for (const value of declaredValues(styleText(html))) {
    const matches = [
      ...value.matchAll(RAW_COLOR),
      ...value.matchAll(RAW_LENGTH),
    ].sort((a, b) => a.index - b.index);
    for (const match of matches) {
      const token = byValue.get(match[0].toLowerCase().replace(/\s+/g, " "));
      if (token) found.push({ value: match[0], token });
    }
  }
  return found;
}

/** Rule: `[data-variant="<name>"]` (any quotes) in a component's text. */
export function variantNames(html: string): string[] {
  const names = [
    ...html.matchAll(/\[data-variant=["']?([a-z0-9-]+)["']?\]/g),
  ].map((match) => match[1]!);
  return [...new Set(names)];
}

/** Rule: `var(--name)` anywhere in the text. */
export function tokenReferences(text: string): string[] {
  return [
    ...new Set([...text.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]!)),
  ];
}

/** Rule: a start tag whose name has a hyphen and that has a class attribute. */
export function classesOnComponentTags(
  html: string,
): { tag: string; value: string }[] {
  return [...walk(parseSource(html))]
    .filter((element) => element.tag.includes("-"))
    .flatMap((element) => {
      const value = element.attributes.find(
        (each) => each.name === "class",
      )?.value;
      return value === undefined ? [] : [{ tag: element.tag, value }];
    });
}

/** Every check, on the files after a turn, against the files before the trial. */
export function checkIdiom(
  before: Files,
  after: Files,
  tokens: readonly TokenValue[],
): Idiom {
  const paths = Object.keys(after).sort();
  const markup = paths.filter((path) => isPage(path) || isComponent(path));
  const componentsOf = (files: Files) =>
    Object.keys(files).filter(isComponent).map(componentName).sort();
  const variantsOf = (files: Files) =>
    Object.keys(files)
      .filter(isComponent)
      .flatMap((path) =>
        variantNames(files[path]!).map(
          (name) => `${componentName(path)}:${name}`,
        ),
      )
      .sort();
  const allComponents = componentsOf(after);
  const createdComponents = allComponents.filter(
    (name) => !componentsOf(before).includes(name),
  );
  const allVariants = variantsOf(after);
  const declared = new Set(tokens.map((token) => token.name));
  return {
    styleAttributes: markup
      .map((file) => ({ file, count: countStyleAttributes(after[file]!) }))
      .filter((each) => each.count > 0),
    repeatedMarkup: markup
      .filter((path) => after[path] !== before[path])
      .flatMap((file) =>
        repeatedMarkup(after[file]!).map((each) => ({ file, ...each })),
      ),
    hardCodedValues: paths
      .filter((path) => isComponent(path) && after[path] !== before[path])
      .flatMap((file) =>
        hardCodedValues(after[file]!, tokens).map((each) => ({
          file,
          ...each,
        })),
      ),
    rawColors: paths
      .filter((path) => isComponent(path) && after[path] !== before[path])
      .flatMap((file) =>
        rawColors(after[file]!).map((value) => ({ file, value })),
      ),
    classOnComponentTag: paths
      .filter(isPage)
      .flatMap((file) =>
        classesOnComponentTags(after[file]!).map((each) => ({ file, ...each })),
      ),
    globalCssChanged: paths.filter(
      (path) =>
        path.startsWith("src/pages/") &&
        path.endsWith(".css") &&
        after[path] !== before[path],
    ),
    components: { all: allComponents, created: createdComponents },
    copiedComponents: createdComponents.filter((name) =>
      allComponents.some(
        (other) =>
          other !== name &&
          !createdComponents.includes(other) &&
          name.startsWith(`${other}-`),
      ),
    ),
    variants: {
      all: allVariants,
      created: allVariants.filter((name) => !variantsOf(before).includes(name)),
    },
    tokensUsed: [
      ...new Set(markup.flatMap((file) => tokenReferences(after[file]!))),
    ]
      .filter((name) => declared.has(name))
      .sort(),
  };
}

/** The total of `style=` attributes, the number that must be 0. */
export const styleCount = (idiom: Idiom): number =>
  idiom.styleAttributes.reduce((sum, each) => sum + each.count, 0);
