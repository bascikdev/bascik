/**
 * @module element-source
 *
 * Where each element was written, recorded on the element itself, for tools
 * that edit the author's files from the rendered page (a visual editor, an
 * agent that is pointed at an element). On only in the dev server, with
 * `sourcePositions: true` (`dev-element-sources.ts`). This module reads no
 * config, so the portable expansion loop can import it.
 *
 * As with a directive script (`directive-source.ts`), the position cannot be
 * read off the built HTML: components are expanded into the page and their
 * scripts and styles moved. So it is recorded on each start tag as soon as
 * the raw file is read, as `data-bascik-at="<file>:<line>:<column>"`. When a
 * component is expanded, its root also gets `data-bascik-used-at`, the
 * position of the tag that was written to use it (`usageSource`).
 */
import { readStartTag } from "./component-attribute-scan.ts";
import { scanHtml } from "./html-scanner.ts";
import { getHtmlAttributeValue } from "./html-patterns.ts";

/** `<file>:<line>:<column>` of the element's `<` in the file it was written in. */
export const ELEMENT_SOURCE_ATTRIBUTE = "data-bascik-at";
/** On a component's root: the same, for the tag that used the component. */
export const USAGE_SOURCE_ATTRIBUTE = "data-bascik-used-at";

/**
 * Elements that get no position: the document's own frame and metadata, which
 * the build reads and rewrites by tag, and elements whose start tag other
 * stamps own (`script`) or that are never rendered as written (`style`).
 */
export const UNSTAMPED = new Set([
  "html",
  "head",
  "body",
  "title",
  "meta",
  "link",
  "base",
  "script",
  "style",
  "noscript",
]);

/** The start tags that get a position, in order: the index of each `<`. */
export const stampedTagStarts = (html: string): number[] =>
  scanStampedTags(html).starts;

/**
 * `stampedTagStarts`, and whether `html` ends in ordinary content: not
 * inside a tag, comment, raw text element, `<template>` or SVG/MathML, and
 * not past where the scan lost the browser's parse. Text that follows
 * `html` is read from a fresh state only when this is true.
 */
export const scanStampedTags = (
  html: string,
): { starts: number[]; endsInContent: boolean } => {
  const starts: number[] = [];
  const result = scanHtml(html, {
    token: (token) => {
      if (
        token.kind === "tag" &&
        !token.isEndTag &&
        !token.inForeignCode &&
        !UNSTAMPED.has(token.name)
      ) {
        starts.push(token.start);
      }
    },
  });
  return {
    starts,
    endsInContent:
      result.insertionPoint === html.length && result.stoppedAt === html.length,
  };
};

const inAttribute = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * Records `file`, line, and column on every element of a file that was just
 * read from disk. Positions are measured in `raw`, the file as written; the
 * attributes are added to `stamped`, the same text after the script stamps
 * (`stampDirectiveSources`, `stampScriptLines`), which add characters to
 * `<script>` tags only. Comments, and the text of `script`, `style`,
 * `textarea` and the like, are never read as tags (`scanHtml`).
 *
 * The attribute goes right after the tag name, where it cannot join an
 * unquoted value (`<a href=/docs/>`) or change whether a tag closes itself.
 * It adds no newlines. One pass over each text: O(length).
 *
 * If the two texts do not hold the same tags, nothing is recorded: no
 * position is better than a wrong one.
 */
export const stampElementSources = (
  stamped: string,
  raw: string,
  file: string,
): string => {
  const prefix = ` ${ELEMENT_SOURCE_ATTRIBUTE}="${inAttribute(file)}:`;
  return stampStartTags(
    stamped,
    raw,
    (line, column) => `${prefix}${line}:${column}"`,
  );
};

/**
 * Adds `attribute(line, column)` right after the tag name of every start tag
 * that gets a position (`stampedTagStarts`), with the line and column of
 * its `<` in `raw`: the shared pass behind `stampElementSources` and the
 * dev origin markers (element-origin.ts). `stamped` must hold the same tags
 * as `raw`; when it does not, it is returned unchanged.
 */
export const stampStartTags = (
  stamped: string,
  raw: string,
  attribute: (line: number, column: number) => string,
): string => {
  const rawStarts = stampedTagStarts(raw);
  const starts = raw === stamped ? rawStarts : stampedTagStarts(stamped);
  if (starts.length !== rawStarts.length || starts.length === 0) return stamped;
  let result = "";
  let cursor = 0;
  let line = 1;
  let lineStart = 0;
  let newline = raw.indexOf("\n");
  for (let index = 0; index < starts.length; index++) {
    const rawStart = rawStarts[index];
    while (newline !== -1 && newline < rawStart) {
      line++;
      lineStart = newline + 1;
      newline = raw.indexOf("\n", lineStart);
    }
    const nameEnd = tagNameEnd(stamped, starts[index]);
    result += `${stamped.slice(cursor, nameEnd)}${attribute(line, rawStart - lineStart + 1)}`;
    cursor = nameEnd;
  }
  return result + stamped.slice(cursor);
};

/**
 * Just past the name of the tag whose `<` is at `start`, where the browser
 * ends it: at HTML whitespace (tab, newline, form feed, carriage return,
 * space), `/` or `>`. Not at JavaScript's other `\s` spaces: in
 * `<script\vdata-bascik-build>` the name runs on past the `\v`, and an
 * attribute written there would make the tag a script.
 */
export const tagNameEnd = (html: string, start: number): number => {
  let nameEnd = start + 1;
  while (nameEnd < html.length && !/[\t\n\f\r />]/.test(html[nameEnd]))
    nameEnd++;
  return nameEnd;
};

/**
 * The position to record on a component's root as where it was used: the
 * usage tag's own, unless that tag is itself the root of a component used
 * further out, whose usage it then carries. Undefined when the usage tag has
 * no position (positions are off, or a build script printed the tag).
 */
export const usageSource = (usage: string | undefined): string | undefined => {
  if (!usage) return undefined;
  // The opening tag only: an element inside the usage has its own position.
  const { end } = readStartTag(usage);
  if (end === -1) return undefined;
  const openTag = usage.slice(0, end);
  if (!openTag.includes(ELEMENT_SOURCE_ATTRIBUTE)) return undefined;
  return (
    getHtmlAttributeValue(openTag, USAGE_SOURCE_ATTRIBUTE) ??
    getHtmlAttributeValue(openTag, ELEMENT_SOURCE_ATTRIBUTE)
  );
};
