/**
 * No colored stripe down one side of a box: see "Shared principles" in create/TEMPLATE-DESIGN.md. Reads every CSS
 * rule in the files the templates write, the examples, the docs and the shop, in `.css` files, `<style>` blocks and
 * the docs' code samples alike.
 *
 * Not found: a bar that is an element of its own or an image, and a gradient whose width is a variable or a percentage
 * (a progress bar is drawn the same way).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TEMPLATES } from "../templates.js";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");

/** Lines that are structure, not decoration: `file rule`, each with its reason. */
const STRUCTURE = new Set([
  // The line a timeline's dates hang from.
  "corporate/src/components/company-timeline/company-timeline.html .timeline",
  // The guide line of the pages nested under a search result.
  "docs/src/components/docs-search/docs-search.css .sitelinks",
  // The rule under a site header, between its navigation and the page: the home page's example, its source, and its
  // compiled output.
  "docs/src/pages/index.html .how-nav",
  "docs/content/index.md .nav",
  "docs/content/index.md .bascik__site-nav__nav",
  // The play triangle, drawn with borders.
  "docs/src/components/video-link/video-link.css .play::before",
  // The row a reader has picked in a chart's table, marked as the current item.
  'reports/src/pages/css/styles.css .chart-figure .data-table tr[data-active="true"]',
]);

type Side = "top" | "right" | "bottom" | "left";
const SIDES: Side[] = ["top", "right", "bottom", "left"];
const OPPOSITE = { top: "bottom", bottom: "top", left: "right", right: "left" };

/** The edges each border property sets, by the part of its name after `border-`. */
const EDGES: Record<string, Side[]> = {
  "": SIDES,
  ...Object.fromEntries(SIDES.map((side) => [side, [side]])),
  block: ["top", "bottom"],
  "block-start": ["top"],
  "block-end": ["bottom"],
  inline: ["left", "right"],
  "inline-start": ["left"],
  "inline-end": ["right"],
};

/** The thinnest line that reads as a stripe, in pixels. A 2px line under a link or a heading is an underline. */
const THICK = { top: 3, bottom: 3, left: 2, right: 2 };

const UNITS: Record<string, number> = { px: 1, pt: 4 / 3, em: 16, rem: 16 };
const KEYWORD_WIDTHS: Record<string, number> = { thin: 1, medium: 3, thick: 5 };

/** The lengths in a value, in pixels, whatever their order. A function such as `rgb()` or `var()` is no length. */
function lengths(value: string): number[] {
  let plain = value;
  while (/\([^()]*\)/.test(plain)) plain = plain.replace(/\([^()]*\)/g, "");
  return plain.split(/\s+/).flatMap((word) => {
    if (word in KEYWORD_WIDTHS) return KEYWORD_WIDTHS[word];
    const length = /^(-?[\d.]+)(px|pt|r?em)?$/.exec(word);
    if (!length) return [];
    return Number(length[1]) * UNITS[length[2] ?? "px"];
  });
}

/** How thick a border shorthand draws its line. A width this cannot read, such as `var(--w)`, counts as thick. */
function borderWidth(value: string): number {
  if (/\b(?:none|hidden|transparent|inherit|initial|unset)\b/.test(value))
    return 0;
  return lengths(value)[0] ?? KEYWORD_WIDTHS.thick;
}

/** Whether a rule's declarations draw a line on one edge that the opposite edge does not have. */
function hasThickEdge(declarations: [string, string][]): boolean {
  const widths = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const [property, value] of declarations) {
    const name = /^border(?:-(.+?))??(-width)?$/.exec(property);
    const edges = name && EDGES[name[1] ?? ""];
    if (!edges) continue;
    // `border-width: 1px 4px` gives the top and right edges, and each edge left out copies the opposite one.
    const listed = name[2] ? lengths(value) : [];
    edges.forEach((side, i) => {
      widths[side] =
        listed[i] ?? listed[i - 2] ?? listed[0] ?? borderWidth(value);
    });
  }
  return SIDES.some(
    (side) =>
      widths[side] >= THICK[side] &&
      widths[side] > widths[OPPOSITE[side] as Side],
  );
}

/** Whether a `box-shadow` draws a hard line inside one edge. */
const hasInsetLine = (value: string): boolean =>
  value.split(/,(?![^(]*\))/).some((shadow) => {
    if (!/\binset\b/.test(shadow)) return false;
    const [x = 0, y = 0, blur = 0] = lengths(shadow).map(Math.abs);
    return (
      blur === 0 &&
      ((x >= THICK.left && y === 0) || (y >= THICK.top && x === 0))
    );
  });

/** Whether a `::before` or `::after` is a thin bar along the whole of one edge. */
function isBar(declarations: [string, string][]): boolean {
  const style = new Map(declarations);
  const [first, right = first, bottom = first, left = right] = (
    style.get("inset") ?? "auto"
  ).split(/\s+/);
  const is = (value: string, ...names: string[]) =>
    names.some((name) => style.get(name) === value);
  const tall =
    is("100%", "height", "block-size") ||
    is("0", "inset-block") ||
    ((style.get("top") ?? first) === "0" &&
      (style.get("bottom") ?? bottom) === "0");
  const wide =
    is("100%", "width", "inline-size") ||
    is("0", "inset-inline") ||
    ((style.get("left") ?? left) === "0" &&
      (style.get("right") ?? right) === "0");
  const [width] = lengths(style.get("width") ?? style.get("inline-size") ?? "");
  const [height] = lengths(
    style.get("height") ?? style.get("block-size") ?? "",
  );
  return (tall && width <= 8) || (wide && height >= THICK.top && height <= 8);
}

/** The parts of a value between its top-level commas: the layers of a background, or the arguments of a function. */
function commaParts(value: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of value) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
}

/** The widest line that reads as a stripe rather than as a band of color, in pixels. */
const WIDEST = 8;

/** Whether a gradient changes color at once within a stripe's width of either end, as `red 4px, transparent 4px`. */
function hasThinStop(gradient: string): boolean {
  const stops = commaParts(gradient);
  const sideways = /^\s*(?:to (?:left|right)|-?(?:90|270)deg)\s*$/.test(
    stops[0],
  );
  const thinnest = sideways ? THICK.left : THICK.top;
  const isThin = (width: number) => width >= thinnest && width <= WIDEST;
  return stops.some((stop, i) => {
    const next = stops[i + 1];
    if (next === undefined) return false;
    const end = lengths(stop).at(-1);
    const start = lengths(next)[0];
    // A stop placed before the one ahead of it starts where that one ends: `red 4px, transparent 0`.
    if (end !== undefined && start !== undefined && start <= end)
      return isThin(end);
    // The far end: `transparent calc(100% - 4px), red 0`.
    const [fromEnd, nextFromEnd] = [stop, next].map(
      (text) => /calc\(100% - ([^()]+)\)/.exec(text)?.[1],
    );
    return (
      fromEnd !== undefined &&
      (start === 0 || nextFromEnd === fromEnd) &&
      isThin(lengths(fromEnd)[0] ?? 0)
    );
  });
}

/** Whether a background size, such as `4px 100%`, is a thin bar along the whole of one edge. */
function isBarSize(size: string): boolean {
  const [width, height] = size.trim().split(/\s+/);
  const [across = 0] = lengths(width);
  const [down = 0] = lengths(height ?? "");
  return (
    (height === "100%" && across >= THICK.left && across <= WIDEST) ||
    (width === "100%" && down >= THICK.top && down <= WIDEST)
  );
}

/** Whether a background gradient draws a line along one edge. A repeating gradient is a pattern. */
function hasGradientLine(declarations: [string, string][]): boolean {
  const layers = declarations.flatMap(([property, value]) =>
    /^background(?:-image)?$/.test(property) ? commaParts(value) : [],
  );
  const sizes = declarations.flatMap(([property, value]) =>
    property === "background-size" ? commaParts(value) : [],
  );
  return layers.some((layer, i) => {
    const gradient = /^\s*linear-gradient\((.*)\)([^()]*)$/s.exec(layer);
    if (!gradient) return false;
    const size = gradient[2].split("/")[1] ?? sizes[i % (sizes.length || 1)];
    return hasThinStop(gradient[1]) || isBarSize(size ?? "");
  });
}

/** Every rule in `text` with its own declarations, a rule nested in another one or in `@media` included. */
function rules(text: string): { selector: string; body: string }[] {
  const closed: { selector: string; body: string }[] = [];
  const open: { selector: string; body: string }[] = [];
  const parts = text.replace(/\/\*[\s\S]*?\*\//g, " ").split(/([{}])/);
  for (let i = 0; i < parts.length; i += 2) {
    const before = parts[i];
    const opens = parts[i + 1] === "{";
    // Ahead of a `{`, the enclosing rule's declarations end at the last `;`, and the selector follows.
    const at = opens
      ? Math.max(before.lastIndexOf(";"), before.lastIndexOf(">\n")) + 1
      : before.length;
    const enclosing = open.at(-1);
    if (enclosing) enclosing.body += `${before.slice(0, at)};`;
    if (opens)
      open.push({
        selector: before.slice(at).trim().replace(/\s+/g, " "),
        body: "",
      });
    else if (enclosing && parts[i + 1] === "}") closed.push(open.pop()!);
  }
  return closed;
}

/** The selectors in `text` whose rule draws a stripe on one edge. */
function stripes(text: string): string[] {
  const found: string[] = [];
  for (const { selector, body } of rules(text)) {
    // The marker of the current link or tab is structure.
    if (/\[aria-(?:current|selected)/.test(selector)) continue;
    const declarations = body.split(";").flatMap((line) => {
      const colon = line.indexOf(":");
      return colon < 0
        ? []
        : [
            [line.slice(0, colon).trim(), line.slice(colon + 1).trim()] as [
              string,
              string,
            ],
          ];
    });
    if (
      hasThickEdge(declarations) ||
      hasGradientLine(declarations) ||
      declarations.some(
        ([property, value]) => property === "box-shadow" && hasInsetLine(value),
      ) ||
      (/::?(?:before|after)/.test(selector) && isBar(declarations))
    )
      found.push(selector);
  }
  return found;
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(join(REPO_ROOT, dir), { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /\.(?:css|html|md)$/.test(entry.name) &&
        !/node_modules|[\\/]dist(?:[\\/]|$)/.test(entry.parentPath),
    )
    .map((entry) => join(entry.parentPath, entry.name));

const inFile = (name: string, text: string): string[] =>
  stripes(text)
    .map((selector) => `${name} ${selector}`)
    .filter((place) => !STRUCTURE.has(place));

describe("no colored stripe down one side of a box", () => {
  it.each(TEMPLATES.map((template) => [template.name, template] as const))(
    "the %s template",
    (name, template) => {
      const files = template.files({ siteName: "My Site" });
      expect(
        files.flatMap(([path, data]) =>
          /\.(?:css|html)$/.test(path)
            ? inFile(`${name}/${path}`, String(data))
            : [],
        ),
      ).toEqual([]);
    },
  );

  it.each([
    "examples",
    "docs/src",
    "docs/content",
    "shop/src",
    "adapters/cloudflare/e2e/fixture/src",
  ])("%s", (dir) => {
    const files = sourceFiles(dir);
    expect(files.length).toBeGreaterThan(5);
    expect(
      files.flatMap((file) =>
        inFile(
          relative(REPO_ROOT, file).replaceAll("\\", "/"),
          readFileSync(file, "utf8"),
        ),
      ),
    ).toEqual([]);
  });

  it("finds each way of drawing one, and leaves structure alone", () => {
    const drawn = [
      ".a { border-left: 4px solid red; }",
      ".a { border: 1px solid gray; border-inline-start: 0.25rem solid red }",
      "@media (width > 1px) { .a { border-right-width: 3px; } }",
      ".a { border-top: 3px solid red; }",
      ".a { border-left: thick solid red; }",
      ".a { border-left: solid 4px red; }",
      ".a { border-left: solid red; }",
      ".a { border-left: var(--w) solid red; }",
      ".a { border-width: 1px 1px 1px 4px; }",
      ".a { border-width: 4px 1px 1px; }",
      ".a { border: 1px solid gray; border-bottom: 4px solid red; }",
      ".a { border-block-end: 4px solid rgb(0 0 0 / 50%); }",
      ".a { box-shadow: inset 3px 0 0 red; }",
      ".a { box-shadow: 0 1px 2px rgb(0, 0, 0), red 0 -4px 0 inset; }",
      ".a::before { position: absolute; inset-block: 0; width: 4px; }",
      ".a::before { top: 0; bottom: 0; left: 0; width: 4px; }",
      ".a::before { inset: 0 auto 0 0; width: 4px; }",
      ".a::after { inset: auto 0 0; height: 4px; }",
      ".a { background: linear-gradient(to right, red 4px, transparent 4px); }",
      ".a { background-image: linear-gradient(90deg, rgb(1, 2, 3) 0 4px, white 0); }",
      ".a { background: linear-gradient(to right, white calc(100% - 4px), red 0); }",
      ".a { background: linear-gradient(red 0.25rem, white 0.25rem); }",
      ".a { background: linear-gradient(red, red) left / 4px 100% no-repeat, white; }",
      ".a { background-image: linear-gradient(red, red); background-size: 4px 100%; }",
      ".a { border-left: 4px solid red; .b { color: red; } }",
      ".a { .b { color: red; } border-left: 4px solid red; }",
      ".a { color: red; &:hover { border-left: 4px solid red; } }",
    ];
    for (const css of drawn) expect(stripes(css), css).toHaveLength(1);
    const structure = [
      ".a { border-right: 1px solid gray; }",
      ".a { border-block: 1px solid gray; }",
      ".a { border-top: 1px solid gray; }",
      ".a { border-left: thin solid gray; }",
      ".a { border-left: 1px solid var(--border); }",
      ".a { border-bottom: 2px solid red; }",
      ".a { border-left: 0; }",
      ".a { border-top: 1pt solid gray; }",
      ".a { border: 4px solid red; }",
      ".a { border-width: 4px 1px; }",
      ".a { border: 3px solid gray; border-top-color: red; }",
      ".a { border-left: 3px solid transparent; }",
      '.a[aria-current="page"] { border-left: 3px solid red; }',
      ".a { box-shadow: inset 0 1px 0 white; }",
      ".a::before { width: 6px; height: 6px; }",
      ".a { background: linear-gradient(to right, red, white); }",
      ".a { background: linear-gradient(to right, red 50%, white 50%); }",
      ".a { background: linear-gradient(gray 1px, transparent 1px); }",
      ".a { background: linear-gradient(red, red) 0 100% / 100% 2px no-repeat; }",
      ".a { background: linear-gradient(to right, red 200px, white 200px); }",
      ".a { border: 1px solid gray; .b { border: 1px solid red; } }",
    ];
    for (const css of structure) expect(stripes(css), css).toEqual([]);
  });
});
