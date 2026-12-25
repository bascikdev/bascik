import { describe, expect, it } from "vitest";
import config, { build } from "../bascik.config.ts";
import { slugFromHeadingHtml } from "../src/lib/heading-slug.ts";
import { marked } from "marked";
import { markdownSection } from "../../skills/bascik/scripts/read-doc.mjs";
import { readFileSync } from "node:fs";
import {
  docsMarkdownFiles,
  readableMarkdown,
  withExampleFiles,
} from "./docs-markdown.ts";

describe("readableMarkdown", () => {
  it("drops the site's own comments and keeps the ones inside a sample", () => {
    expect(
      readableMarkdown(
        "# A\n\n<!-- demo:x -->\n```html\n<!-- src/a.html -->\n<p></p>\n```\n\n<!-- rules\n{}\n-->\n\nEnd.\n",
      ),
    ).toBe("# A\n\n```html\n<!-- src/a.html -->\n<p></p>\n```\n\nEnd.\n");
  });

  it("keeps a fence shown inside a longer fence", () => {
    const sample = "````md\n<!-- demo:x -->\n```html\n<p></p>\n```\n````\n";
    expect(readableMarkdown(sample)).toBe(sample);
  });
});

describe("the published Markdown", () => {
  it("holds the example files and the release notes that the site adds to a page", async () => {
    const files = new Map(
      (await docsMarkdownFiles()).map((file) => [file.path, file.markdown]),
    );
    const source = (path: string) =>
      readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").trim();
    const toggle = files.get("example-components/theme-toggle.md")!;
    expect(toggle).toContain(
      source("examples/components/theme-toggle/theme-toggle.html"),
    );
    expect(markdownSection(toggle, "theme-init")).toContain(
      source("examples/components/theme-init/theme-init.html"),
    );
    const changelog = source("CHANGELOG.md");
    expect(files.get("releases.md")).toContain(
      changelog.slice(changelog.indexOf("\n## [1.")).slice(0, 500).trim(),
    );
    for (const [path, markdown] of files)
      expect(readableMarkdown(markdown), path).toBe(markdown);
  });

  it("fails on a marker for a file that does not exist", async () => {
    await expect(
      withExampleFiles("<!-- example:file components/no.ts -->", "/x"),
    ).rejects.toThrow(/ENOENT/);
  });

  it("is written by the dev server and the build", () => {
    for (const { pipeline } of [config, build])
      expect(pipeline?.exec?.map((entry) => entry.script)).toContain(
        "scripts/publish-markdown.ts",
      );
  });

  it("lets read-doc.mjs find every heading by the anchor the site gives it", async () => {
    const files = await docsMarkdownFiles();
    expect(files.map((file) => file.path)).toContain("switch/from-react.md");
    const missing: string[] = [];
    for (const { path, markdown } of files)
      for (const token of marked.lexer(markdown)) {
        if (
          token.type !== "heading" ||
          (token.depth !== 2 && token.depth !== 3)
        )
          continue;
        const id = slugFromHeadingHtml(
          marked.parseInline(token.text, { async: false }),
        );
        const section = markdownSection(markdown, id);
        if (!section?.startsWith(token.raw.trim()))
          missing.push(`${path}#${id}`);
      }
    expect(missing).toEqual([]);
  });
});
