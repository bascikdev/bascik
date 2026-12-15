/**
 * @module element-origin
 *
 * What produced each element of a dev page, recorded on the element itself
 * for tools that show what a page is made of (an editor, an agent driving
 * the dev server). On only in the dev server, with `originMarkers: true`
 * (`dev-origin-markers.ts`). This module reads no config and imports nothing
 * from Node, so the portable expansion loop can import it.
 *
 * The attribute is `data-bascik-origin="<kind> <source>"`:
 *
 * - `component <file>:<line>`: the element was written in a component's
 *   template, at that line. Recorded on every element of the template when
 *   the file is read (`stampStartTags`), so an instance costs nothing more.
 * - `slot <component>` or `slot <component> <slot>`: written in the page,
 *   between the tags of a component usage, and placed in that component's
 *   default slot or in the named slot. Recorded when the slot is filled.
 * - `build`, `build-once`, `server` or `stream`, then `<file>:<line>`:
 *   printed by that kind of script, whose opening tag ends on that line of
 *   that file (where its body starts). Recorded on the output as it is
 *   spliced in.
 *
 * Every element a component, a slot or a script produced carries one, not
 * only the outermost: an element with none was written in the page itself.
 * Recording only the outermost elements would need the browser's rules for
 * where an element ends (`<p>a<p>b`, an `<li>` without its end tag), and a
 * wrong guess there would name the wrong origin.
 *
 * The marker goes right after the tag name, so it is the element's first
 * attribute: the browser keeps the first of two attributes with one name,
 * and a marker can be found without reading the tag's other attributes.
 */
import { scanStampedTags, tagNameEnd } from "./element-source.ts";
import {
  collectScriptJobOutput,
  type ScriptJobOutput,
} from "./request-execution.ts";

export const ORIGIN_ATTRIBUTE = "data-bascik-origin";

/** What Bascik writes right after a tag name, up to the value. */
const MARKER_START = ` ${ORIGIN_ATTRIBUTE}="`;

/**
 * `value` made safe inside a double-quoted attribute. `<` and `>` too: a
 * file name that spells a directive script must not read as one to the
 * passes that look for them in the page.
 */
export const originAttributeValue = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/**
 * How slot content is marked (`markElementOrigins`):
 *
 * - `"unmarked-or-slot"`: the usage was written in the page (its tag has no
 *   origin, or a slot's). Elements a component template or a script
 *   produced keep their marker; a slot further out is replaced, so the
 *   innermost slot the page's text is placed in is its origin.
 * - `"unmarked"`: the usage was written in a component's template or printed
 *   by a script. Its slot content is that file's or that script's, or text
 *   the page put in an outer slot and the template forwarded: every marker
 *   stays, so forwarded text keeps naming the usage the page wrote.
 */
export type SlotMarking = "unmarked-or-slot" | "unmarked";

/** Which `SlotMarking` a usage's slot content gets, from the usage's own tag. */
export const slotMarkingFor = (usageTag: string | undefined): SlotMarking => {
  if (!usageTag) return "unmarked-or-slot";
  const nameEnd = tagNameEnd(usageTag, 0);
  if (!usageTag.startsWith(MARKER_START, nameEnd)) return "unmarked-or-slot";
  return usageTag.startsWith("slot ", nameEnd + MARKER_START.length)
    ? "unmarked-or-slot"
    : "unmarked";
};

/**
 * Records `value` on every element of `html` that gets one (start tags
 * outside comments and raw text, except the document frame, metadata,
 * `script` and `style`, as for source positions). Values are escaped here.
 * `"all"` marks every element: script output, which Bascik did not write,
 * so any marker already in it was printed by the script and is shadowed.
 * The slot modes are `SlotMarking`.
 *
 * One scan of `html` and one copy: O(length). A tag cut off at the end of
 * `html` is not a tag (`scanHtml`), so it gets no marker.
 */
export const markElementOrigins = (
  html: string,
  value: string,
  which: "all" | SlotMarking,
): string => markScanned(html, value, which).html;

/** `markElementOrigins`, and whether `html` ends in ordinary content (`scanStampedTags`). */
const markScanned = (
  html: string,
  value: string,
  which: "all" | SlotMarking,
): { html: string; endsInContent: boolean } => {
  if (!html.includes("<")) return { html, endsInContent: true };
  const { starts, endsInContent } = scanStampedTags(html);
  if (starts.length === 0) return { html, endsInContent };
  const marker = `${MARKER_START}${originAttributeValue(value)}"`;
  let result = "";
  let cursor = 0;
  for (const start of starts) {
    const nameEnd = tagNameEnd(html, start);
    let after = nameEnd;
    if (which !== "all" && html.startsWith(MARKER_START, nameEnd)) {
      const valueStart = nameEnd + MARKER_START.length;
      // Another kind of origin is the element's own; keep it, and with
      // "unmarked" keep a slot's too.
      if (which === "unmarked" || !html.startsWith("slot ", valueStart))
        continue;
      const valueEnd = html.indexOf('"', valueStart);
      if (valueEnd === -1) continue;
      after = valueEnd + 1;
    }
    result += html.slice(cursor, nameEnd) + marker;
    cursor = after;
  }
  return {
    html: cursor === 0 ? html : result + html.slice(cursor),
    endsInContent,
  };
};

/**
 * A page file's text with an author's own `data-bascik-origin`, written as
 * an element's first attribute, moved one space off the tag name. Slot
 * marking reads an origin only right after the tag name, so it never takes
 * the author's value for one Bascik recorded: page text in a slot is
 * marked `slot <component>` before it, and the browser keeps that first
 * one. The DOM is the same (space between attributes is not kept).
 */
export const setAsideAuthorOrigins = (html: string): string => {
  if (!html.includes(MARKER_START)) return html;
  let result = "";
  let cursor = 0;
  for (const start of scanStampedTags(html).starts) {
    const nameEnd = tagNameEnd(html, start);
    if (!html.startsWith(MARKER_START, nameEnd)) continue;
    result += html.slice(cursor, nameEnd) + " ";
    cursor = nameEnd;
  }
  return cursor === 0 ? html : result + html.slice(cursor);
};

/**
 * A server or stream script's output with every element marked.
 *
 * - A returned string, or a `server` script's chunks, which every host joins
 *   and renders as one output: marked as one string, after they are joined.
 * - A `stream` script's chunks, written as each arrives: each is marked as
 *   it is pulled, read from where the last one ended. Once a chunk ends
 *   inside a tag, a comment, raw text (`<script>`, `<style>`, `<textarea>`,
 *   ...), `<template>` or SVG/MathML, no later chunk of that script is
 *   marked: read from a fresh state, its text could be taken for tags it
 *   is not, and a marker put there would land inside an attribute value, a
 *   string or a comment. Only the chunk being marked is held.
 */
export const markScriptOutput = async (
  output: ScriptJobOutput,
  origin: string,
  mode: "server" | "stream",
): Promise<ScriptJobOutput> => {
  if (typeof output === "string")
    return markElementOrigins(output, origin, "all");
  if (mode === "server")
    return markElementOrigins(
      await collectScriptJobOutput(output),
      origin,
      "all",
    );
  return {
    [Symbol.asyncIterator]: (): AsyncIterator<string> => {
      const inner = output[Symbol.asyncIterator]();
      let marking = true;
      return {
        async next() {
          const step = await inner.next();
          if (step.done || !marking) return step;
          const marked = markScanned(step.value, origin, "all");
          marking = marked.endsInContent;
          return { done: false, value: marked.html };
        },
        async return(value?: unknown) {
          return inner.return
            ? inner.return(value)
            : { done: true, value: undefined };
        },
      };
    },
  };
};
