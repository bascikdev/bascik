import { describe, expect, it } from "vitest";
import { buildSearchEntries, markdownSearchEntries } from "./search-index.ts";
import { renderMd } from "./md-renderer.ts";
import { DOCS_DIR, routeContentFile } from "./content-path.ts";
import { join } from "node:path";

const sections = (md: string) =>
  markdownSearchEntries(md, "Label", "Section", "/page");

const anchors = (md: string) =>
  sections(md)
    .filter((entry) => entry.heading !== null)
    .map((entry) => entry.path.slice("/page#".length));

describe("search sections follow the rendered headings", () => {
  it("does not treat heading lines inside fenced code as sections", () => {
    const md = [
      "# Page",
      "",
      "Intro.",
      "",
      "## Real",
      "",
      "```md",
      "## Inside a fence",
      "### Also inside",
      "```",
      "",
      "~~~md",
      "## Tilde fence",
      "~~~",
      "",
      "## Next",
    ].join("\n");
    expect(anchors(md)).toEqual(["real", "next"]);
    const real = sections(md).find((entry) => entry.heading === "Real");
    // The fenced lines stay searchable as the section's text.
    expect(real?.text).toContain("Inside a fence");
    expect(real?.text).toContain("Tilde fence");
  });

  it("keeps a shell comment inside a fence as text, not as the page title", () => {
    const md = [
      "# Install",
      "",
      "## Steps",
      "",
      "```sh",
      "# install the bookshop dependencies",
      "yarn install",
      "```",
    ].join("\n");
    const entries = sections(md);
    expect(entries[0].title).toBe("Install");
    expect(entries.find((entry) => entry.heading === "Steps")?.text).toContain(
      "install the bookshop dependencies",
    );
  });

  it("does not index what a build writes for an example, which repeats the example's source", () => {
    const md = [
      "# Page",
      "",
      "## Example",
      "",
      "```html",
      '<p class="price">Nine dollars</p>',
      "```",
      "",
      "```css",
      "p { color: teal; }",
      "```",
      "",
      "```html",
      "<!-- dist/index.html -->",
      '<p class="bascik__book-card__price">Nine dollars</p>',
      "```",
      "",
      "```css",
      ".b_el_book-card_p { color: teal; }",
      "```",
      "",
      "```ts",
      'page.locator(".bascik__book-card__price");',
      "```",
    ].join("\n");
    const text = sections(md).find((e) => e.heading === "Example")?.text;
    expect(text).toBe(
      '<p class="price">Nine dollars</p> p { color: teal; } page.locator(".bascik__book-card__price");',
    );
    // The Internals pages explain that output, so its scoped names stay searchable there.
    const internals = markdownSearchEntries(md, "Label", "Internals", "/page");
    expect(internals[1].text).toContain("b_el_book-card_p");
  });

  it("keeps build output that says something its section does not", () => {
    const md = [
      "# Page",
      "",
      "## Source and output in one block",
      "",
      "```css",
      "/* you write */",
      "@media (prefers-reduced-motion: reduce) { .card { animation: none; } }",
      "/* Bascik emits */",
      "@media (prefers-reduced-motion: reduce) { .bascik__card__card { animation: none; } }",
      "```",
      "",
      "## Source shown on another page",
      "",
      "```html",
      '<p class="bascik__card__note">Streamed in batches</p>',
      "```",
    ].join("\n");
    const [, both, alone] = sections(md);
    expect(both.text).toContain("prefers-reduced-motion");
    expect(both.text).toContain("animation: none");
    expect(alone.text).toContain("Streamed in batches");
  });

  it("does not index a picture's description or its file name, and keeps the text around it", () => {
    const md = [
      "# Page",
      "",
      "Before.",
      "",
      "![An editor showing blog/[slug].html](/assets/demos/dynamic-routes.webp)",
      "",
      "After ![the logo](/logo.svg) it.",
    ].join("\n");
    expect(sections(md)[0].text).toBe("Before. After the logo it.");
  });

  it("anchors and shows a heading written with entities the way the page renders it", () => {
    const md = "# Page\n\n### My page shows &lt;li&gt; as text\n\nBody.\n";
    const [, entry] = sections(md);
    expect(entry.path).toBe("/page#my-page-shows-li-as-text");
    expect(entry.heading).toBe("My page shows <li> as text");
  });

  it("anchors headings with inline code, links, emphasis and punctuation like the renderer", async () => {
    const md = [
      "# Page",
      "",
      "## The `<slot>` element",
      "## Read [the docs](/props) first",
      "### **Bold** and *em* & more",
      "## What's new?",
      "",
      "Setext heading",
      "--------------",
      "",
    ].join("\n");
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "bascik-search-sections-"));
    try {
      const file = join(dir, "page.md");
      await writeFile(file, md);
      const rendered = await renderMd(file);
      const ids = [...rendered.matchAll(/<h[23] id="([^"]*)"/g)].map(
        (match) => match[1],
      );
      expect(anchors(md)).toEqual(ids);
      expect(sections(md).map((entry) => entry.heading)).toEqual([
        null,
        "The <slot> element",
        "Read the docs first",
        "Bold and em & more",
        "What's new?",
        "Setext heading",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // A page without an h1 (a forgotten title line) still has searchable sections instead of none.
  it("indexes a page that forgot its h1, titled by its nav label", () => {
    const entries = sections("Intro text.\n\n## Only section\n\nBody.\n");
    expect(entries[0]).toMatchObject({ title: "Label", text: "Intro text." });
    expect(entries[1]).toMatchObject({
      heading: "Only section",
      text: "Body.",
    });
  });
});

describe("text that only a picture showed", () => {
  it("names each script directive in the section on completing them", async () => {
    const section = (await buildSearchEntries()).find(
      ({ path }) =>
        path === "/tools/vscode-extension#complete-script-directives",
    );
    for (const kind of ["build", "build-once", "routes", "server", "stream"])
      expect(section?.text).toMatch(
        new RegExp(`data-bascik-${kind}(?![\\w-])`),
      );
  });
});

describe("every search result lands on a heading the page has", () => {
  // Renders every page to compare anchors; under coverage instrumentation on a loaded machine it passes 5 s.
  it("links each anchored entry to an id the renderer emits for that page", async () => {
    const entries = await buildSearchEntries();
    const ids = new Map<string, Set<string>>();
    const dead: string[] = [];
    for (const entry of entries) {
      const hash = entry.path.indexOf("#");
      if (hash === -1) continue;
      const route = entry.path.slice(0, hash);
      let pageIds = ids.get(route);
      if (!pageIds) {
        const file = routeContentFile(route);
        const html = file ? await renderMd(join(DOCS_DIR, file)) : "";
        pageIds = new Set(
          [...html.matchAll(/<h[23] id="([^"]*)"/g)].map((match) => match[1]),
        );
        ids.set(route, pageIds);
      }
      if (!pageIds.has(entry.path.slice(hash + 1))) dead.push(entry.path);
    }
    expect(dead).toEqual([]);
  }, 60_000);
});
