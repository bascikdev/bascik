#!/usr/bin/env node
// Print a Bascik docs page, or one section of it, from the Markdown the live docs publish.
import { parseArgs } from "node:util";
import {
  docsBaseUrl,
  fail,
  fetchDocsIndex,
  isMain,
  normalizeDocPath,
} from "./lib/project.mjs";

const HELP = `Usage: node read-doc.mjs <path> [--json]
       node read-doc.mjs --list

Prints a docs page from https://bascik.dev as Markdown, code samples included.
With a #fragment it prints only that section.

Examples:
  node read-doc.mjs /scoped-javascript
  node read-doc.mjs switch/from-vue
  node read-doc.mjs https://bascik.dev/scripts/dynamic-routes#route-object-format

Options:
  --list   List every docs page path with its title
  --json   Print the sections of the search index as JSON (plain text, long ones shortened)
  --help   Show this message

Environment:
  BASCIK_DOCS_URL  Docs origin to query (default https://bascik.dev)`;

const SECTION_LIMIT = 2000;
const pagePathOf = (path) => String(path).replace(/#.*$/, "") || "/";

/** Entries for one page in index order. Exported for tests. */
export function pageSections(entries, path) {
  const target = normalizeDocPath(path);
  return entries.filter((entry) => pagePathOf(entry.path) === target);
}

/** Distinct pages in the index. Exported for tests. */
export function listPages(entries) {
  const pages = new Map();
  for (const entry of entries) {
    const path = pagePathOf(entry.path);
    if (!pages.has(path))
      pages.set(path, { path, title: entry.title, section: entry.section });
  }
  return [...pages.values()];
}

/** The id the docs give a heading, from its Markdown. */
const headingId = (text) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // An entity is punctuation in text, and letters in a code span, which shows it as written.
    .replace(/(`[^`]*`)|&(?:lt|gt|amp|quot);/g, (_, code) => code ?? "")
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");

/** The part of a page under the heading with this id, subheadings included, or undefined. Exported for tests. */
export function markdownSection(markdown, id) {
  const lines = markdown.split("\n");
  let fence = null;
  let start = -1;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(lines[i])?.[1];
    if (mark) {
      if (fence === null) fence = mark;
      else if (mark.startsWith(fence) && lines[i].trim() === mark) fence = null;
      continue;
    }
    const heading = fence === null && /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (!heading) continue;
    if (start >= 0 && heading[1].length <= depth)
      return lines.slice(start, i).join("\n").trim();
    if (start < 0 && headingId(heading[2]) === id) {
      start = i;
      depth = heading[1].length;
    }
  }
  return start < 0 ? undefined : lines.slice(start).join("\n").trim();
}

/** A page's published Markdown, or undefined when this docs site has none for it. */
async function fetchMarkdown(path) {
  const url = `${docsBaseUrl()}/assets/docs${path === "/" ? "/index" : path}.md`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const text = response.ok ? await response.text() : "";
    return text.startsWith("# ") ? text : undefined;
  } catch {
    return undefined; // The search index is tried next, and reports a network failure.
  }
}

function suggestions(entries, path) {
  const needle = normalizeDocPath(path).replace(/^\//, "").toLowerCase();
  const parts = needle.split(/[/-]/).filter(Boolean);
  return listPages(entries)
    .filter((page) =>
      parts.some((part) => page.path.toLowerCase().includes(part)),
    )
    .slice(0, 8);
}

async function main() {
  const { values, positionals } = parseCliArgs("read-doc", {
    allowPositionals: true,
    options: {
      list: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return console.log(HELP);
  if (!values.list && positionals.length === 0) fail(HELP, 2);

  if (!values.list && !values.json) {
    const page = normalizeDocPath(positionals[0]);
    const markdown = await fetchMarkdown(page);
    if (markdown) {
      const id = /#(.+)$/.exec(positionals[0])?.[1];
      const section = id && markdownSection(markdown, id);
      console.log(
        `Source: ${docsBaseUrl()}${page}${section ? `#${id} (one section; leave out #${id} for the whole page)` : ""}\n`,
      );
      if (id && !section)
        console.log(`[No section #${id} on this page; here is all of it.]\n`);
      return console.log(section || markdown.trim());
    }
  }

  let entries;
  try {
    entries = await fetchDocsIndex();
  } catch (error) {
    fail(`read-doc: ${error.message}`);
  }
  const base = docsBaseUrl();

  if (values.list) {
    const pages = listPages(entries);
    if (values.json) return console.log(JSON.stringify(pages, null, 2));
    let section;
    for (const page of pages) {
      if (page.section !== section) {
        section = page.section;
        console.log(`\n${section}`);
      }
      console.log(`  ${page.path.padEnd(42)} ${page.title}`);
    }
    return;
  }

  const sections = pageSections(entries, positionals[0]);
  if (sections.length === 0) {
    const close = suggestions(entries, positionals[0]);
    const hint = close.length
      ? `\nDid you mean:\n${close.map((p) => `  ${p.path}  ${p.title}`).join("\n")}`
      : "";
    fail(
      `read-doc: no docs page at ${normalizeDocPath(positionals[0])}.${hint}\nList pages with --list.`,
    );
  }
  if (values.json) return console.log(JSON.stringify(sections, null, 2));

  const pagePath = pagePathOf(sections[0].path);
  console.log(`# ${sections[0].title}\n\nSource: ${base}${pagePath}\n`);
  for (const section of sections) {
    if (section.heading) console.log(`## ${section.heading}\n`);
    console.log(String(section.text ?? "").trim());
    if (String(section.text ?? "").length >= SECTION_LIMIT) {
      console.log(`\n[Section shortened. Full text: ${base}${section.path}]`);
    }
    console.log("");
  }
}

if (isMain(import.meta.url)) await main();

/**
 * `parseArgs`, with a short message naming the flag and the valid ones, and
 * exit code 2, in place of Node's stack trace on a mistyped or missing flag.
 */
function parseCliArgs(name, config) {
  try {
    return parseArgs(config);
  } catch (error) {
    if (!String(error?.code).startsWith("ERR_PARSE_ARGS_")) throw error;
    const valid = Object.entries(config.options ?? {})
      .map(
        ([long, option]) =>
          `${option.short ? `-${option.short}, ` : ""}--${long}`,
      )
      .join(", ");
    const flag = /'([^']+)'/.exec(error.message)?.[1];
    const problem =
      error.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" && flag
        ? `unknown option "${flag}"`
        : error.message.split(". ")[0].replace(/\.$/, "");
    process.stderr.write(
      `${name}: ${problem}. Valid options: ${valid}. Run with --help.\n`,
    );
    process.exit(2);
  }
}
