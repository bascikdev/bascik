/**
 * The "Attributes That Become URLs on the Root" demo on /attribute-inheritance.
 *
 * The Markdown is the single source: the Usage and HTML panes are <!-- demo:url-root-* --> blocks, and the Output pane
 * is generated, never hand-written. scripts/url-root-demos.ts writes the source blocks into a temp site under
 * /tmp/bascik-url-root/ (each at the path its first-line comment names, plus a bascik.config.ts with minification
 * off), runs the real `bascik --build` (no server, no port), and reads <body> from dist/index.html and the warnings
 * from the build's output. This test regenerates through it and compares with the committed blocks.
 *
 * Misuse lens: a hand-edited Output, a stale Output after a compiler change, a quoted warning that is not what the
 * build prints, a Preview that can only show fallback text, and a temp site left behind.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { readDemoBlock } from "../src/lib/md-renderer.ts";

const DOCS_ROOT = path.resolve(import.meta.dirname, "..");
const MD = "content/attribute-inheritance.md";
const COMPONENT_PROP = 'data-bascik-prop-file="src/components/my-embed/"';

const readDocs = (rel: string) =>
  readFileSync(path.join(DOCS_ROOT, rel), "utf8");

const block = async (marker: string): Promise<string> => {
  const result = await readDemoBlock(path.join(DOCS_ROOT, MD), marker);
  expect(result.problem, marker).toBeUndefined();
  return result.code!;
};

describe("url-root demo: source blocks", () => {
  it("each source block's first line names where a reader puts the file", async () => {
    expect((await block("url-root-usage")).split("\n")[0]).toBe(
      "<!-- src/pages/index.html -->",
    );
    expect((await block("url-root-source-html")).split("\n")[0]).toBe(
      "<!-- src/components/my-embed/my-embed.html -->",
    );
  });

  it("the box has no Preview: the docs site blocks <object> embeds, so it could only show fallback text", () => {
    const shell = readDocs("src/pages/attribute-inheritance.html");
    const box = shell.slice(
      shell.lastIndexOf("<component-demo", shell.indexOf(COMPONENT_PROP)),
      shell.indexOf("</component-demo>", shell.indexOf(COMPONENT_PROP)),
    );
    expect(box).toContain('data-bascik-prop-no-preview="true"');
    expect(box).not.toContain('data-bascik-slot="example"');
    expect(existsSync(path.join(DOCS_ROOT, "src/components/my-embed"))).toBe(
      false,
    );
  });

  it("the generator is exposed as a docs script", () => {
    const pkg = JSON.parse(readDocs("package.json"));
    expect(pkg.scripts["generate:url-root-demos"]).toBe(
      "node scripts/generate-url-root-demos.ts",
    );
  });
});

describe("url-root demo: generated Output", () => {
  let run: {
    raw: string;
    formatted: string;
    warnings: string[];
    scratch: string;
  };

  beforeAll(async () => {
    const lib = await import("./url-root-demos.ts");
    run = await lib.runUrlRootDemo();
  }, 180_000);

  afterAll(() => {
    if (run?.scratch) rmSync(run.scratch, { recursive: true, force: true });
  });

  it("builds in a temp site under /tmp/bascik-url-root and removes it", () => {
    expect(run.scratch.startsWith("/tmp/bascik-url-root/")).toBe(true);
    expect(existsSync(run.scratch)).toBe(false);
  });

  it("the committed Output HTML is what the compiler emits", async () => {
    expect(await block("url-root-output-html")).toBe(run.formatted);
  });

  it("the https URL is kept and the javascript: URL becomes about:invalid", () => {
    expect(run.raw).toMatch(/<object\b[^>]*data="https:\/\/[^"]+"/);
    expect(run.raw).toMatch(/<object\b[^>]*data="about:invalid"/);
    expect(run.raw).not.toContain("javascript:");
    expect(run.raw).not.toMatch(/<my-embed\b/);
  });

  it("the build prints exactly one warning, and the page quotes it word for word", () => {
    expect(run.warnings).toHaveLength(1);
    const md = readDocs(MD);
    expect(md).toContain("```text\n" + run.warnings[0] + "\n```");
  });
});
