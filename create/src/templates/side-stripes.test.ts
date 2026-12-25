/**
 * No colored stripe down one side of a box: see "Shared principles" in create/TEMPLATE-DESIGN.md. Reads every CSS
 * rule in the files the templates write, the examples, the docs and the shop, in `.css` files, `<style>` blocks and
 * the docs' code samples alike.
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
  // The play triangle, drawn with borders.
  "docs/src/components/video-link/video-link.css .play::before",
  // The row a reader has picked in a chart's table, marked as the current item.
  'reports/src/pages/css/styles.css .chart-figure .data-table tr[data-active="true"]',
]);

const SIDE_BORDER =
  /(?:^|[;\s])border-(?:left|right|inline-start|inline-end|top|block-start)(?:-width)?\s*:\s*([\d.]+)(px|r?em)([^;]*)/g;
const INSET_SHADOW = /inset\s+-?([\d.]+)(px|r?em)\s+0(?:px)?(?:\s+0(?:px)?)?\s/;
const WIDTH = /(?:^|[;\s])(?:width|inline-size)\s*:\s*([\d.]+)(px|r?em)/;
const FULL_HEIGHT =
  /(?:^|[;\s])(?:inset-block\s*:\s*0|(?:height|block-size)\s*:\s*100%|inset\s*:\s*0\s+auto\s+0|top\s*:\s*0[^;]*;[^}]*bottom\s*:\s*0)/;

const pixels = (size: string, unit: string): number =>
  Number(size) * (unit === "px" ? 1 : 16);

/** The selectors in `text` whose rule draws a stripe on one edge. */
function stripes(text: string): string[] {
  const found: string[] = [];
  // Split at the braces: a rule is what lies between one `{` and the next brace, if that is a `}`. So a rule inside
  // `@media` is read as the rule itself.
  const parts = text.replace(/\/\*[\s\S]*?\*\//g, " ").split(/([{}])/);
  for (let i = 1; i + 2 < parts.length; i += 2) {
    if (parts[i] !== "{" || parts[i + 2] !== "}") continue;
    const before = parts[i - 1];
    const body = parts[i + 1];
    const selector = before
      .slice(Math.max(before.lastIndexOf(";"), before.lastIndexOf(">\n")) + 1)
      .trim()
      .replace(/\s+/g, " ");
    // The marker of the current link or tab is structure.
    if (/\[aria-(?:current|selected)/.test(selector)) continue;
    const border = [...body.matchAll(SIDE_BORDER)].some(
      ([, size, unit, rest]) =>
        pixels(size, unit) >= (/border-(?:top|block)/.test(body) ? 3 : 2) &&
        !/transparent/.test(rest),
    );
    const shadow = INSET_SHADOW.exec(body);
    const width = /::?(?:before|after)/.test(selector) && WIDTH.exec(body);
    if (
      border ||
      (shadow && pixels(shadow[1], shadow[2]) >= 2) ||
      (width && pixels(width[1], width[2]) <= 8 && FULL_HEIGHT.test(body))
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
      ".a { box-shadow: inset 3px 0 0 red; }",
      ".a::before { position: absolute; inset-block: 0; width: 4px; }",
      ".a::before { top: 0; bottom: 0; left: 0; width: 4px; }",
    ];
    for (const css of drawn) expect(stripes(css), css).toHaveLength(1);
    const structure = [
      ".a { border-right: 1px solid gray; }",
      ".a { border-block: 1px solid gray; }",
      ".a { border-top: 1px solid gray; }",
      ".a { border-left: 3px solid transparent; }",
      '.a[aria-current="page"] { border-left: 3px solid red; }',
      ".a { box-shadow: inset 0 1px 0 white; }",
      ".a::before { width: 6px; height: 6px; }",
    ];
    for (const css of structure) expect(stripes(css), css).toEqual([]);
  });
});
