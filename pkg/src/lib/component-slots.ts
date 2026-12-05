import { maskRawTextContent } from "./component-masking.ts";
import {
  createAttributeValueScanner,
  readStartTag,
  type AttributeValueScanner,
} from "./component-attribute-scan.ts";
import { createMatchingCloseFinder, getTag } from "./component-tags.ts";
import {
  createMarkerWalk,
  createOpenTagScanner,
  findMarkerAnchors,
  isRegexWhitespace,
  isWordCode,
} from "./element-content-scan.ts";

interface SlotWrapperTag {
  start: number;
  end: number;
  tagName: string;
  /** Where the marker's regex starts: the whitespace before its name. */
  marker: number;
}

const NAMED_SLOT_MARKER_RE =
  /\sdata-bascik-slot\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`/>]+))/iy;
const DEFAULT_SLOT_MARKER_RE = /\sdata-bascik-slot(?!\s*=)/iy;

/**
 * The slot wrapper opening tags in `masked`, in linear time: each call
 * returns the first match at or after `from` (calls in increasing order) of
 *
 * `<(\w+(?:-\w+)*)(?=[\s>])(?:ATTR_VALUE?)\s+data-bascik-slot` + marker +
 * `(?:ATTR_VALUE)>` (flags `gi`; ATTR_VALUE is the attribute chain
 * `(?:[^>"']|"[^"]*"|'[^']*')*`, so `ATTR_VALUE?` is its lazy form), where the
 * marker is `\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>\`/>]+))` for a named
 * wrapper (`valued`) and `(?!\s*=)` for a default slot.
 *
 * Those regexes took cubic time: both chains retried from every opener. The
 * marker's characters are walked by the chain the same way (a quoted value
 * ends at its first same quote, and nothing in it is a `>`), so a tag
 * matches exactly when its attribute chain reaches a `>` and can stop before
 * a marker; the lazy first chain stops before the first such marker, which
 * the named wrapper's captures come from.
 */
const createSlotWrapperScanner = (
  masked: string,
  valued: boolean,
): ((from: number) => SlotWrapperTag | null) => {
  const markerRe = valued ? NAMED_SLOT_MARKER_RE : DEFAULT_SLOT_MARKER_RE;
  const anchors = findMarkerAnchors(masked, /data-bascik-slot/gi, (index) => {
    if (index === 0 || !isRegexWhitespace(masked.charCodeAt(index - 1)))
      return -1;
    markerRe.lastIndex = index - 1;
    return markerRe.test(masked) ? index - 1 : -1;
  });
  if (anchors.length === 0) return () => null;
  const markerAt = createMarkerWalk(masked, anchors, "first");
  const tags = createOpenTagScanner(masked, (start) => {
    // `\w+(?:-\w+)*` followed by whitespace or `>`. Backtracking the name
    // cannot help: a shorter form is followed by a word character or `-`.
    let index = start + 1;
    if (!isWordCode(masked.charCodeAt(index))) return -1;
    for (;;) {
      while (isWordCode(masked.charCodeAt(index))) index++;
      if (
        masked.charCodeAt(index) === 0x2d &&
        isWordCode(masked.charCodeAt(index + 1))
      )
        index++;
      else break;
    }
    const code = masked.charCodeAt(index);
    return code === 0x3e || isRegexWhitespace(code) ? index : -1;
  });
  return (from: number): SlotWrapperTag | null => {
    for (
      let tag = tags.next(from);
      tag !== null;
      tag = tags.next(tag.start + 1)
    ) {
      const marker = markerAt(tag.chainStart);
      if (marker === -1) continue;
      return {
        start: tag.start,
        end: tag.end,
        tagName: masked.slice(tag.start + 1, tag.chainStart),
        marker,
      };
    }
    return null;
  };
};

interface NamedSlot {
  slotName: string;
  startIndex: number;
  endIndex: number;
  content: string;
}

/**
 * Which text a slot scan reads. In a usage's inner content a component tag
 * that carries `data-bascik-slot="name"` is that slot's content. In a
 * template a component tag is a nested usage, never a placeholder.
 */
type SlotScanMode = "usage" | "template";

/** Where the named marker that starts at `marker` ends. */
const namedMarkerEnd = (masked: string, marker: number): number => {
  NAMED_SLOT_MARKER_RE.lastIndex = marker;
  return marker + NAMED_SLOT_MARKER_RE.exec(masked)![0].length;
};

/**
 * Parse all `data-bascik-slot="name"` wrapper elements from `innerContent`,
 * returning an array of `{ slotName, startIndex, endIndex, content }` objects
 * where `startIndex`/`endIndex` delimit the entire wrapper element (including
 * its opening and closing tags) in the original string.
 *
 * Uses a stack-based depth counter so nested same-tag elements are handled
 * correctly — e.g. a `<div data-bascik-slot="x"><div>…</div></div>` wrapper
 * that contains inner `<div>` elements will be correctly closed at the outer
 * `</div>`, not the first inner one.
 */
const parseNamedSlots = (
  innerContent: string,
  componentNames: ReadonlySet<string> = new Set(),
  mode: SlotScanMode = "template",
  // The components whose usages keep the markers written between their tags.
  nestedNames: ReadonlySet<string> = componentNames,
): NamedSlot[] => {
  if (!innerContent.includes("data-bascik-slot")) return [];
  const results: NamedSlot[] = [];
  const masked = maskRawTextContent(innerContent);
  // Quote-aware attribute scan so the marker may appear after other
  // attributes, and `data-bascik-slot` inside a quoted attribute value never
  // false-positives.
  const nextWrapper = createSlotWrapperScanner(masked, true);
  // One close finder and one nested-component index for the whole scan:
  // wrappers come in document order, so each advances monotonically instead
  // of rescanning from each wrapper (quadratic in a template that repeats a
  // slot, or leaves thousands of wrappers unclosed).
  const findClose = createMatchingCloseFinder(innerContent, masked);
  const isInsideNestedComponent = createNestedComponentCheck(
    innerContent,
    nestedNames,
    masked,
  );
  // One attribute scan per component name, resumed by each search, as in
  // `createNestedComponentCheck`.
  const usageScanners = new Map<string, AttributeValueScanner>();
  let from = 0;
  for (
    let wrapper = nextWrapper(from);
    wrapper !== null;
    wrapper = nextWrapper(from)
  ) {
    const { start, end: contentStart, tagName } = wrapper;
    from = contentStart;
    NAMED_SLOT_MARKER_RE.lastIndex = wrapper.marker;
    const [, doubleName, singleName, unquotedName] =
      NAMED_SLOT_MARKER_RE.exec(masked)!;
    const slotName = doubleName ?? singleName ?? unquotedName;
    if (isInsideNestedComponent(start)) continue;
    const componentName = tagName.toLowerCase();
    if (componentNames.has(componentName)) {
      // A component tag is never a wrapper: removing it would delete the
      // component. In a template it is a nested usage and declares nothing.
      if (mode === "template") continue;
      // In a usage the whole component, self-closing or paired, is the
      // slot's content, written back without the marker.
      let scanner = usageScanners.get(componentName);
      if (scanner === undefined) {
        scanner = createAttributeValueScanner(masked);
        usageScanners.set(componentName, scanner);
      }
      const usage = getTag(
        innerContent,
        componentName,
        undefined,
        masked,
        start,
        scanner,
      );
      const usageEnd = usage.endIndex;
      if (usage.startIndex !== start || typeof usageEnd !== "number") continue;
      results.push({
        slotName,
        startIndex: start,
        endIndex: usageEnd,
        content:
          innerContent.slice(start, wrapper.marker) +
          innerContent.slice(namedMarkerEnd(masked, wrapper.marker), usageEnd),
      });
      from = usageEnd;
      continue;
    }
    const closeIndex = findClose(tagName, contentStart);
    if (closeIndex === -1) continue;
    const closeTagMatch = closeTagAt(innerContent, tagName, closeIndex);
    const closeTagLen = closeTagMatch
      ? closeTagMatch[0].length
      : `</${tagName}>`.length;
    const endIndex = closeIndex + closeTagLen;
    results.push({
      slotName,
      startIndex: start,
      endIndex,
      content: innerContent.slice(contentStart, closeIndex),
    });
    // Advance past the entire wrapper element so we don't re-process it
    from = endIndex;
  }
  return results;
};

/**
 * The last parse, so the two reads of one usage's inner content (its default
 * slot, then its named slots) scan it once. Keyed on the text and the name
 * set; the result is only read, never changed, by the callers below.
 */
let lastParse: {
  innerContent: string;
  componentNames: ReadonlySet<string>;
  slots: NamedSlot[];
} | null = null;

const parseNamedSlotsOnce = (
  innerContent: string,
  componentNames: ReadonlySet<string>,
): NamedSlot[] => {
  if (
    lastParse !== null &&
    lastParse.componentNames === componentNames &&
    lastParse.innerContent === innerContent
  )
    return lastParse.slots;
  const slots = parseNamedSlots(innerContent, componentNames, "usage");
  lastParse = { innerContent, componentNames, slots };
  return slots;
};

/**
 * The close tag `</tagName>` (any case) that starts exactly at `closeIndex`,
 * as the browser ends one: `</tagName` and tag whitespace, `/` or `>`, then
 * anything up to `>` (`findMatchingClose`'s close), matched in place instead
 * of on a copy of the rest of the template.
 */
const closeTagAt = (
  html: string,
  tagName: string,
  closeIndex: number,
): RegExpExecArray | null => {
  // nosemgrep javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  const closeRe = new RegExp(`<\\/${tagName}(?:[\\t\\n\\f\\r /][^>]*)?>`, "iy");
  closeRe.lastIndex = closeIndex;
  return closeRe.exec(html);
};

interface ChildSpan {
  startIndex: number;
  contentStart?: number;
  closeIndex?: number;
}

/**
 * Returns a check telling whether an index is inside an unresolved child
 * component usage. Named slots belong to their nearest component boundary, so
 * a parent must not consume slot wrappers authored inside a nested component's
 * usage content.
 *
 * The check is built for indices in increasing order (wrappers are scanned in
 * document order): the tag names opened so far and each component's usages
 * are found once and reused, so a template with thousands of wrappers is not
 * rescanned from the start per wrapper. An index lower than the previous one
 * starts over, so the answer never depends on the order of the calls.
 */
const createNestedComponentCheck = (
  html: string,
  componentNames: ReadonlySet<string>,
  masked: string,
): ((index: number) => boolean) => {
  if (componentNames.size === 0) return () => false;
  // Lowercase names `getTag` could find opening before the index: each `<name`
  // token. `getTag` matches a name only as the whole tag name, so `<a:b`
  // opens `a:b` alone.
  let present = new Set<string>();
  let tokenRe = /<([a-zA-Z][\w:-]*)/g;
  let pendingToken = tokenRe.exec(masked);
  // Each component's usages in document order, found lazily: the sequence a
  // scan from the start yields does not depend on the index asked about.
  let usages = new Map<
    string,
    {
      spans: ChildSpan[];
      live: number;
      searchFrom: number;
      done: boolean;
      // One attribute scan per name, resumed by each search: a scan from
      // the start for every usage read the text once per usage, quadratic
      // in a slot that holds a thousand of them.
      scanner: AttributeValueScanner;
    }
  >();
  let lastIndex = -1;
  return (index: number): boolean => {
    if (index < lastIndex) {
      present = new Set();
      tokenRe = /<([a-zA-Z][\w:-]*)/g;
      pendingToken = tokenRe.exec(masked);
      usages = new Map();
    }
    lastIndex = index;
    while (pendingToken !== null && pendingToken.index < index) {
      present.add(pendingToken[1].toLowerCase());
      pendingToken = tokenRe.exec(masked);
    }
    for (const componentName of componentNames) {
      if (!present.has(componentName.toLowerCase())) continue;
      let state = usages.get(componentName);
      if (state === undefined) {
        state = {
          spans: [],
          live: 0,
          searchFrom: 0,
          done: false,
          scanner: createAttributeValueScanner(masked),
        };
        usages.set(componentName, state);
      }
      while (!state.done && state.searchFrom < index) {
        const child = getTag(
          html,
          componentName,
          undefined,
          masked,
          state.searchFrom,
          state.scanner,
        );
        const startIndex = child.startIndex;
        if (typeof startIndex !== "number") {
          state.done = true;
          break;
        }
        state.spans.push({
          startIndex,
          contentStart: child.contentStart,
          closeIndex: child.closeIndex,
        });
        const endIndex = child.endIndex;
        state.searchFrom =
          typeof endIndex === "number" && endIndex > startIndex
            ? endIndex
            : startIndex + 1;
        if (startIndex >= index) break;
      }
      // A usage that closes at or before this index (or never closes) cannot
      // contain this or any later index: skip the leading run of them for good.
      while (state.live < state.spans.length) {
        const closeIndex = state.spans[state.live].closeIndex;
        if (
          typeof closeIndex === "number" &&
          closeIndex !== -1 &&
          closeIndex > index
        )
          break;
        state.live++;
      }
      for (let at = state.live; at < state.spans.length; at++) {
        const span = state.spans[at];
        if (span.startIndex >= index) break;
        const { contentStart, closeIndex } = span;
        if (
          typeof contentStart === "number" &&
          typeof closeIndex === "number" &&
          closeIndex !== -1 &&
          index >= contentStart &&
          index < closeIndex
        ) {
          return true;
        }
      }
    }
    return false;
  };
};

/**
 * Strip `data-bascik-slot="name"` wrapper elements from inner content,
 * leaving only the content intended for the default slot.
 *
 * e.g. '<p>body</p><div data-bascik-slot="side"><nav>nav</nav></div>'
 *      → '<p>body</p>'
 */
export const extractDefaultSlotContent = (
  innerContent: string | undefined,
  componentNames: ReadonlySet<string> = new Set(),
): string => {
  if (!innerContent) return "";
  const named = parseNamedSlotsOnce(innerContent, componentNames);
  if (named.length === 0) return innerContent.trim();
  // Keep the text between the wrappers (document order, never overlapping)
  // and join once instead of splicing each wrapper out of the whole string.
  const parts: string[] = [];
  let cursor = 0;
  for (const { startIndex, endIndex } of named) {
    parts.push(innerContent.slice(cursor, startIndex));
    cursor = endIndex;
  }
  parts.push(innerContent.slice(cursor));
  return parts.join("").trim();
};

/**
 * Extract named slot content from a component usage's inner HTML.
 * Looks for wrapper elements carrying `data-bascik-slot="slotName"`.
 *
 * Each content is trimmed, as the default slot's is. A tag of one of
 * `componentNames` that carries the marker is kept whole, without the marker.
 *
 * e.g. '<div data-bascik-slot="header"> <h1>H</h1>\n</div>'
 *      → { header: "<h1>H</h1>" }
 *      '<book-card data-bascik-slot="side" />'
 *      → { side: "<book-card />" }
 */
export const extractNamedSlotContent = (
  innerContent: string | undefined,
  componentNames: ReadonlySet<string> = new Set(),
): Record<string, string> => {
  if (!innerContent) return {};
  const slots: Record<string, string> = {};
  // Slot names match whatever their letter case, so a later fill replaces an
  // earlier one spelled differently: the last fill of a name is the one used.
  const keyByLowerName = new Map<string, string>();
  for (const { slotName, content } of parseNamedSlotsOnce(
    innerContent,
    componentNames,
  )) {
    const lowerName = slotName.toLowerCase();
    const earlierKey = keyByLowerName.get(lowerName);
    if (earlierKey !== undefined) delete slots[earlierKey];
    keyByLowerName.set(lowerName, slotName);
    // Trimmed like the default slot's content, so a wrapper written on its
    // own lines renders the same as one written inline (finding 8).
    slots[slotName] = content.trim();
  }
  return slots;
};

/**
 * The slot names a usage's inner content fills more than once, each as first
 * written. Names match as `replaceNamedSlots` matches them, whatever their
 * letter case. Only the last fill of a name is used, so the caller warns.
 */
export const repeatedNamedSlots = (
  innerContent: string | undefined,
  componentNames: ReadonlySet<string> = new Set(),
): string[] => {
  if (!innerContent) return [];
  const fills = new Map<string, { name: string; count: number }>();
  for (const { slotName } of parseNamedSlotsOnce(
    innerContent,
    componentNames,
  )) {
    const key = slotName.toLowerCase();
    const fill = fills.get(key);
    if (fill) fill.count++;
    else fills.set(key, { name: slotName, count: 1 });
  }
  const repeated: string[] = [];
  for (const { name, count } of fills.values())
    if (count > 1) repeated.push(name);
  return repeated;
};

/**
 * In a component template, replace `data-bascik-slot="name"` placeholder
 * elements with the corresponding named slot content.  Placeholders with no
 * matching content are removed entirely.
 *
 * e.g. template `<footer><div data-bascik-slot="links"></div></footer>`
 *      slots   `{ links: "<a href='/'>Home</a>" }`
 *      → `<footer><a href='/'>Home</a></footer>`
 */
export const replaceNamedSlots = (
  fileContent: string,
  slots: Record<string, string>,
  componentNames: ReadonlySet<string> = new Set(),
): string => {
  // Scan wrappers with the same depth-aware parser used for extraction so
  // nested same-tag elements inside a placeholder's fallback content are
  // handled correctly.
  const wrappers = parseNamedSlots(fileContent, componentNames);
  if (wrappers.length === 0) return fileContent;
  const slotsLowerMap = new Map<string, string>();
  for (const [key, val] of Object.entries(slots)) {
    slotsLowerMap.set(key.toLowerCase(), val);
  }
  // One join, not a splice per wrapper: slicing the growing result copied it
  // once per wrapper, quadratic in a template that repeats a slot. The
  // wrappers are in document order and never overlap.
  const parts: string[] = [];
  let cursor = 0;
  for (const { slotName, startIndex, endIndex, content } of wrappers) {
    // Use the element's own inner content as fallback when the slot is not provided
    // Own keys only: a slot named `constructor` or `toString` that the usage
    // did not fill keeps its fallback instead of Object.prototype's member.
    const matchedSlot = Object.hasOwn(slots, slotName)
      ? slots[slotName]
      : slotsLowerMap.get(slotName.toLowerCase());
    const replacement = matchedSlot !== undefined ? matchedSlot : content;
    parts.push(fileContent.slice(cursor, startIndex), replacement);
    cursor = endIndex;
  }
  parts.push(fileContent.slice(cursor));
  return parts.join("");
};

/**
 * The named slots `template` declares, as the slot parser reads them: the
 * wrappers `replaceNamedSlots` fills. A marker inside a nested component's
 * usage belongs to that component, and a marker inside another named
 * wrapper's content is never filled, so neither is declared here.
 */
export const declaredNamedSlots = (
  template: string,
  componentNames: ReadonlySet<string> = new Set(),
): string[] =>
  parseNamedSlots(template, componentNames).map(({ slotName }) => slotName);

interface SlotScope {
  kind: "wrapper" | "component";
  start: number;
  contentStart: number;
  closeIndex: number;
  /** For a wrapper: the end of its close tag. */
  endIndex: number;
  /** For a component tag that carries a named marker: the marker's span. */
  marker?: { start: number; end: number };
}

/**
 * `template` with every named slot wrapper no component can fill replaced by
 * its content, as an unfilled placeholder is. Such a wrapper sits inside
 * another named wrapper's content (a placeholder's fallback, or a wrapper
 * written for a nested component) with no component usage in between:
 * `replaceNamedSlots` skips it at this level, and the nested component (if
 * any) receives it as slot content, never as a wrapper. Without this its
 * `data-bascik-slot` attribute reached the page.
 */
export const removeUnclaimedSlotWrappers = (
  template: string,
  componentNames: ReadonlySet<string> = new Set(),
): string => {
  if (!template.includes("data-bascik-slot")) return template;
  const masked = maskRawTextContent(template);
  const nextWrapper = createSlotWrapperScanner(masked, true);
  const findClose = createMatchingCloseFinder(template, masked);
  const scopes: SlotScope[] = [];
  // Component tags that carry a named marker, by start: where the marker is.
  const markedUsages = new Map<number, { start: number; end: number }>();
  for (
    let wrapper = nextWrapper(0);
    wrapper !== null;
    wrapper = nextWrapper(wrapper.end)
  ) {
    if (componentNames.has(wrapper.tagName.toLowerCase())) {
      markedUsages.set(wrapper.start, {
        start: wrapper.marker,
        end: namedMarkerEnd(masked, wrapper.marker),
      });
      continue;
    }
    const closeIndex = findClose(wrapper.tagName, wrapper.end);
    if (closeIndex === -1) continue;
    const closeTag = closeTagAt(template, wrapper.tagName, closeIndex);
    scopes.push({
      kind: "wrapper",
      start: wrapper.start,
      contentStart: wrapper.end,
      closeIndex,
      endIndex:
        closeIndex +
        (closeTag ? closeTag[0].length : `</${wrapper.tagName}>`.length),
    });
  }
  // A lone wrapper cannot sit inside another, and a marked component tag
  // matters only inside a wrapper's content. Wrappers are in document order.
  if (scopes.length < 2) {
    if (scopes.length === 0) return template;
    const [{ contentStart, closeIndex }] = scopes;
    let inside = false;
    for (const start of markedUsages.keys())
      if (contentStart <= start && start < closeIndex) {
        inside = true;
        break;
      }
    if (!inside) return template;
  }
  const lowerMasked = masked.toLowerCase();
  for (const name of componentNames) {
    if (!lowerMasked.includes(`<${name.toLowerCase()}`)) continue;
    let from = 0;
    // Resumed by each search (see `createNestedComponentCheck`).
    const scanner = createAttributeValueScanner(masked);
    for (;;) {
      const usage = getTag(template, name, undefined, masked, from, scanner);
      const { startIndex, endIndex, contentStart, closeIndex } = usage;
      if (typeof startIndex !== "number") break;
      const marker = markedUsages.get(startIndex);
      if (
        typeof contentStart === "number" &&
        typeof closeIndex === "number" &&
        closeIndex !== -1
      )
        scopes.push({
          kind: "component",
          start: startIndex,
          contentStart,
          closeIndex,
          endIndex: closeIndex,
          marker,
        });
      // A self-closing or unclosed usage holds nothing, but its marker can
      // still sit inside a wrapper.
      else if (marker !== undefined)
        scopes.push({
          kind: "component",
          start: startIndex,
          contentStart: startIndex,
          closeIndex: startIndex,
          endIndex: startIndex,
          marker,
        });
      // Continue inside the usage: a usage of the same component nested in
      // its content is a scope of its own.
      from =
        typeof contentStart === "number" && contentStart > startIndex
          ? contentStart
          : typeof endIndex === "number" && endIndex > startIndex
            ? endIndex
            : startIndex + 1;
    }
  }
  scopes.sort((a, b) => a.start - b.start || b.closeIndex - a.closeIndex);
  // Document-order sweep: the innermost open scope around each wrapper is
  // the one it belongs to.
  const open: SlotScope[] = [];
  const removed: Array<{ start: number; end: number }> = [];
  for (const scope of scopes) {
    while (
      open.length > 0 &&
      !(
        open[open.length - 1].contentStart <= scope.start &&
        scope.start < open[open.length - 1].closeIndex
      )
    )
      open.pop();
    const owner = open[open.length - 1];
    if (scope.kind === "wrapper" && owner?.kind === "wrapper")
      removed.push(
        { start: scope.start, end: scope.contentStart },
        { start: scope.closeIndex, end: scope.endIndex },
      );
    // A component tag is not a wrapper to drop: only its marker goes, and
    // the component renders where it was written.
    else if (scope.marker !== undefined && owner?.kind === "wrapper")
      removed.push(scope.marker);
    open.push(scope);
  }
  if (removed.length === 0) return template;
  removed.sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  for (const { start, end } of removed) {
    if (start < cursor) continue;
    parts.push(template.slice(cursor, start));
    cursor = end;
  }
  parts.push(template.slice(cursor));
  return parts.join("");
};

const ROOT_SKIPPED_TAGS = new Set(["link", "meta", "script", "style"]);

/**
 * A slot marker on the component's root element (`<div class="rs"
 * data-bascik-slot>fallback</div>`) moved onto a new `<div>` around the
 * root's content, so the slot fills the root instead of replacing it: the
 * root keeps its own class, inherited usage attributes land on it, and the
 * fallback stays inside it (finding 27). The `<div>` is a slot wrapper, so
 * it never reaches the output. The root is the first element that is not
 * `<link>`, `<meta>`, `<script>` or `<style>`, as attribute inheritance
 * reads it. A void, self-closing or hyphenated root (a nested component or
 * custom element usage) is left as written.
 */
export const keepSlotRoot = (fileContent: string): string => {
  if (!fileContent.includes("data-bascik-slot")) return fileContent;
  const masked = maskRawTextContent(fileContent);
  const tags = /<([a-zA-Z][\w-]*)/g;
  let match: RegExpExecArray | null;
  while ((match = tags.exec(masked)) !== null) {
    if (!ROOT_SKIPPED_TAGS.has(match[1].toLowerCase())) break;
  }
  if (match === null || match[1].includes("-")) return fileContent;
  const tagName = match[1];
  const start = match.index;
  const { attributes, end } = readStartTag(fileContent.slice(start));
  const marker = attributes.find(
    (attr) => attr.name.toLowerCase() === "data-bascik-slot",
  );
  if (!marker || end === -1) return fileContent;
  const openTag = fileContent.slice(start, start + end);
  if (/\/\s*>$/.test(openTag)) return fileContent;
  const contentStart = start + end;
  const closeIndex = createMatchingCloseFinder(fileContent, masked)(
    tagName,
    contentStart,
  );
  if (closeIndex === -1) return fileContent;
  const before = openTag.slice(0, marker.start).replace(/\s+$/, "");
  const rootOpen = `${before}${openTag.slice(marker.end)}`;
  const wrapper = `<div ${openTag.slice(marker.start, marker.end)}>`;
  return (
    fileContent.slice(0, start) +
    rootOpen +
    wrapper +
    fileContent.slice(contentStart, closeIndex) +
    "</div>" +
    fileContent.slice(closeIndex)
  );
};

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * The template with every slot wrapper, named and default, replaced by a
 * space: the markup an instance renders whatever the usage passes. A tag in
 * slot fallback content renders only when the usage leaves that slot empty,
 * so the expansion's cycle check (finding 44) does not count it. A tag of
 * one of `componentNames` that carries a named marker is no wrapper: it is a
 * usage the template always renders, so it stays.
 */
export const withoutSlotWrappers = (
  fileContent: string,
  componentNames: ReadonlySet<string> = new Set(),
): string => {
  if (!fileContent.includes("data-bascik-slot")) return fileContent;
  const parts: string[] = [];
  let cursor = 0;
  // A wrapper between a nested usage's tags is still blanked, as it always
  // was: the nested component renders it only when it declares that slot.
  for (const { startIndex, endIndex } of parseNamedSlots(
    fileContent,
    componentNames,
    "template",
    NO_NAMES,
  )) {
    parts.push(fileContent.slice(cursor, startIndex), " ");
    cursor = endIndex;
  }
  parts.push(fileContent.slice(cursor));
  return replaceDefaultSlots(parts.join(""), " ");
};

/**
 * In a component template, replace valueless `data-bascik-slot` default slot
 * marker elements with `defaultSlotContent`.  When no content is provided the
 * marker element's own inner content is kept as fallback.
 *
 * Depth-aware: nested same-tag elements inside the marker's fallback content
 * are balanced correctly, and other attributes may precede the marker.
 */
export const replaceDefaultSlots = (
  fileContent: string,
  defaultSlotContent: string,
): string => {
  if (!fileContent.includes("data-bascik-slot")) return fileContent;
  const masked = maskRawTextContent(fileContent);
  const nextWrapper = createSlotWrapperScanner(masked, false);
  const wrappers: Array<{
    startIndex: number;
    endIndex: number;
    content: string;
  }> = [];
  const findClose = createMatchingCloseFinder(fileContent, masked);
  let from = 0;
  for (
    let wrapper = nextWrapper(from);
    wrapper !== null;
    wrapper = nextWrapper(from)
  ) {
    const { start, end: contentStart, tagName } = wrapper;
    from = contentStart;
    const closeIndex = findClose(tagName, contentStart);
    if (closeIndex === -1) continue;
    const closeTagMatch = closeTagAt(fileContent, tagName, closeIndex);
    const closeTagLen = closeTagMatch
      ? closeTagMatch[0].length
      : `</${tagName}>`.length;
    const endIndex = closeIndex + closeTagLen;
    wrappers.push({
      startIndex: start,
      endIndex,
      content: fileContent.slice(contentStart, closeIndex),
    });
    from = endIndex;
  }
  // One join, not a splice per marker: slicing the growing result copied it
  // once per marker, quadratic in a template that repeats the slot. The
  // wrappers are in document order and never overlap.
  const parts: string[] = [];
  let cursor = 0;
  for (const { startIndex, endIndex, content } of wrappers) {
    parts.push(
      fileContent.slice(cursor, startIndex),
      defaultSlotContent || content,
    );
    cursor = endIndex;
  }
  parts.push(fileContent.slice(cursor));
  return parts.join("");
};
