/**
 * docs-markdown.ts: a docs page's Markdown as `skills/bascik/scripts/read-doc.mjs` prints it.
 *
 * The search index flattens a page to one line per section, which breaks its code samples, so the script reads the
 * Markdown itself. What the site adds when it renders a page is added here too: the example files that
 * `<!-- example:... -->` markers name (src/lib/examples.ts), and the release notes. The other comments that steer
 * the site's own rendering are removed; a comment inside a code fence (`<!-- src/components/... -->`) is part of the
 * sample and stays.
 */
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { NAV } from "../src/lib/nav.ts";
import { DOCS_DIR, readRouteMarkdown } from "../src/lib/content-path.ts";

const FENCE = /^\s*(`{3,}|~{3,})/;

const EXAMPLE_MARKER = /^<!-- example:(demo|file) ?(\S*) -->$/gm;

/**
 * `markdown` with the file each example marker names as a code block. `example:demo` is the page's own component,
 * `components/<name>/<name>.html`. A name that is not a file throws.
 */
export async function withExampleFiles(
  markdown: string,
  route: string,
): Promise<string> {
  const name = route.split("/").at(-1);
  let out = "";
  let from = 0;
  for (const marker of markdown.matchAll(EXAMPLE_MARKER)) {
    const path =
      marker[1] === "demo" ? `components/${name}/${name}.html` : marker[2];
    const source = await readFile(join(DOCS_DIR, "../examples", path), "utf8");
    // Longer than any fence in the file, so the block ends where the file does.
    const runs = source.match(/`{3,}/g) ?? [];
    const fence = "`".repeat(Math.max(2, ...runs.map((run) => run.length)) + 1);
    out += `${markdown.slice(from, marker.index)}\`examples/${path}\`:\n\n${fence}${extname(path).slice(1)}\n${source.trimEnd()}\n${fence}`;
    from = marker.index + marker[0].length;
  }
  return out + markdown.slice(from);
}

/** The release notes as the page shows them: CHANGELOG.md from its first version on. */
async function releaseNotes(): Promise<string> {
  const changelog = await readFile(join(DOCS_DIR, "../CHANGELOG.md"), "utf8");
  const start = changelog.search(/^## /m);
  return start < 0 ? "" : changelog.slice(start);
}

/** `markdown` without the comments between its blocks, such as `<!-- demo:id -->`. */
export function readableMarkdown(markdown: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  let inComment = false;
  for (const line of markdown.split("\n")) {
    if (inComment) {
      inComment = !line.includes("-->");
      continue;
    }
    const mark = FENCE.exec(line)?.[1];
    if (fence === null && /^\s*<!--/.test(line)) {
      inComment = !line.includes("-->");
      continue;
    }
    if (mark && fence === null) fence = mark;
    else if (mark && fence !== null && line.trim() === mark)
      if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
    kept.push(line);
  }
  return `${kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n`;
}

/** Every docs page with Markdown: its path under `assets/docs/` and its text. */
export async function docsMarkdownFiles(): Promise<
  { path: string; markdown: string }[]
> {
  const files: { path: string; markdown: string }[] = [];
  for (const { pages } of NAV)
    for (const { href } of pages) {
      if (/^https?:\/\//i.test(href)) continue;
      const page = await readRouteMarkdown(href);
      if (!page) continue;
      let markdown = await withExampleFiles(page.markdown, href);
      if (href === "/releases") markdown += `\n${await releaseNotes()}`;
      files.push({
        path: `${href.replace(/^\/|\/$/g, "") || "index"}.md`,
        markdown: readableMarkdown(markdown),
      });
    }
  return files;
}
