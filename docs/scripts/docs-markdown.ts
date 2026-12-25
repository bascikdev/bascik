/**
 * docs-markdown.ts: a docs page's Markdown as `skills/bascik/scripts/read-doc.mjs` prints it.
 *
 * The search index flattens a page to one line per section, which breaks its code samples, so the script reads the
 * Markdown itself. Only the comments that steer this site's own rendering are removed; a comment inside a code
 * fence (`<!-- src/components/... -->`) is part of the sample and stays.
 */
import { NAV } from "../src/lib/nav.ts";
import { readRouteMarkdown } from "../src/lib/content-path.ts";

const FENCE = /^\s*(`{3,}|~{3,})/;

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
      files.push({
        path: `${href.replace(/^\/|\/$/g, "") || "index"}.md`,
        markdown: readableMarkdown(page.markdown),
      });
    }
  return files;
}
