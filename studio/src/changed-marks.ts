/**
 * Which elements a change to an HTML file touched, as source positions
 * (the marks the dev server puts on elements), so the canvas can show
 * where on the page an agent just worked, not only on which page.
 *
 * The rules:
 * - The two sources are compared as trees. Children are matched in order
 *   (longest common run of children whose source is the same but for
 *   white space). Between matches, a child of each side at the same place
 *   with the same tag and the same start tag is looked into, so the mark
 *   lands on the smallest element that changed; any other child of the
 *   new source there is marked whole.
 * - An element whose own text changed (no child element differs) is
 *   marked itself.
 * - Something removed leaves nothing to mark: its parent is marked.
 * - `<script>` and `<style>` are never marked (they draw nothing). When
 *   a change is only in one, the file's first drawn element stands for it:
 *   a component's root when its style changed.
 * - The dev server puts no mark on `<html>`, `<head>` and `<body>`, so a
 *   mark that would land on one lands on the first marked elements inside
 *   it: a page whose script changed, or that lost a block from its body,
 *   shows its top blocks.
 * - At most MAX_MARKS positions: a rewrite of a whole page marks its first
 *   blocks, and the frame's title says the rest.
 * - A source with more than MAX_CHILDREN children in one element, or
 *   nested deeper than MAX_DEPTH, is not looked into there (the element
 *   is marked whole): matching is O(children of one times children of the
 *   other), and looking stops once MAX_MARKS are found.
 */
import {
  parseSource,
  positionOf,
  UNMARKED,
  type SourceElement,
} from "./source.ts";

export const MAX_MARKS = 12;
const MAX_CHILDREN = 400;
/** Deeper than this an element is marked whole, not looked into. */
const MAX_DEPTH = 100;

const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();
const drawn = (element: SourceElement): boolean =>
  element.tag !== "script" && element.tag !== "style";

/**
 * The elements that carry a mark for `element`: itself, or, when the dev
 * server never marks its tag (html, head, body), the first marked elements
 * inside it, so a change to the page's frame is shown on its content.
 */
function marked(element: SourceElement, depth = 0): SourceElement[] {
  if (!UNMARKED.has(element.tag)) return [element];
  if (depth > MAX_DEPTH) return [];
  return element.children
    .filter((child) => drawn(child) && child.tag !== "head")
    .flatMap((child) => marked(child, depth + 1));
}

/** Pairs (index in a, index in b) of a longest common run of equal keys. */
function matched(a: string[], b: string[]): [number, number][] {
  const columns = b.length + 1;
  const longest = new Uint16Array((a.length + 1) * columns);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      longest[i * columns + j] =
        a[i] === b[j]
          ? longest[(i + 1) * columns + j + 1]! + 1
          : Math.max(
              longest[(i + 1) * columns + j]!,
              longest[i * columns + j + 1]!,
            );
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (longest[(i + 1) * columns + j]! >= longest[i * columns + j + 1]!)
      i++;
    else j++;
  }
  return pairs;
}

/**
 * The positions, in `after`, of the elements a change from `before`
 * touched. `file` is the file's path from the project's folder, as the
 * dev server writes it in its marks.
 */
export function changedMarks(
  before: string,
  after: string,
  file: string,
): string[] {
  if (squeeze(before) === squeeze(after)) return [];
  const found: SourceElement[] = [];
  const source = (html: string, element: SourceElement) =>
    squeeze(html.slice(element.start, element.end));
  const startTag = (html: string, element: SourceElement) =>
    squeeze(html.slice(element.start, element.startTagEnd));

  /** Mark what differs among two lists of children; false when nothing
   * of the new list could be marked (only removals, scripts or styles). */
  const within = (
    old: SourceElement[],
    now: SourceElement[],
    depth = 0,
  ): boolean => {
    // Enough found: the rest is not looked at (the frame's title says the
    // page changed), so a large rewrite costs no more than a small one.
    if (found.length >= MAX_MARKS) return true;
    if (
      depth > MAX_DEPTH ||
      old.length > MAX_CHILDREN ||
      now.length > MAX_CHILDREN
    ) {
      return false;
    }
    const before0 = found.length;
    let removed = false;
    let quiet = false;
    const pairs = [
      ...matched(
        old.map((each) => source(before, each)),
        now.map((each) => source(after, each)),
      ),
      [old.length, now.length] as [number, number],
    ];
    let i = 0;
    let j = 0;
    for (const [toOld, toNow] of pairs) {
      while (i < toOld && j < toNow) {
        const was = old[i++]!;
        const is = now[j++]!;
        if (!drawn(is)) {
          quiet = true;
          continue;
        }
        if (
          was.tag === is.tag &&
          startTag(before, was) === startTag(after, is) &&
          within(was.children, is.children, depth + 1)
        ) {
          continue;
        }
        found.push(is);
      }
      if (i < toOld) removed = true;
      for (; j < toNow; j++) {
        if (drawn(now[j]!)) found.push(now[j]!);
        else quiet = true;
      }
      i = toOld + 1;
      j = toNow + 1;
    }
    // Only something taken away (or its own text): the parent shows it.
    // A script or style alone is not this element's to show either.
    return (found.length > before0 || quiet) && !removed;
  };

  const roots = parseSource(after);
  within(parseSource(before), roots);
  // Nothing smaller could be marked (a style, a script, something taken
  // from the top): the first drawn element of the file stands for it.
  if (found.length === 0) {
    const first = roots.find(drawn);
    if (first) found.push(first);
  }
  return [
    ...new Set(found.flatMap((each) => marked(each)).map((each) => each.start)),
  ]
    .sort((a, b) => a - b)
    .slice(0, MAX_MARKS)
    .map((start) => positionOf(after, file, start));
}
