/**
 * The review's rules, as plain functions of what the browser measured at one
 * width (a `Snapshot`, collected by `measure.ts`), and the grouping of what
 * they find across widths into findings.
 *
 * Each rule has an id, a sentence an agent reads, and a definition (the
 * README says the same). A rule reports only what it measured; what it could
 * not measure is listed as not checked, never as passing.
 *
 * Some predicates are ported from skills/bascik-refactor/scripts
 * (production-defects.mjs: clipped text and its "intended" ellipsis and line
 * clamp, visually hidden text, horizontal scroll; overlap-diff.mjs: the 1px
 * overlap floor). The studio does not import from skills/.
 */
import { WIDE_FROM, widthRanges } from "./widths.ts";

export type RuleId =
  | "page-overflow"
  | "past-viewport"
  | "text-clipped"
  | "text-overflow"
  | "overlap"
  | "wrapped-row"
  | "nav-no-collapse"
  | "long-line"
  | "edge-content"
  | "default-control"
  | "select-arrow"
  | "theme-switch"
  | "contrast"
  | "input-name"
  | "image-alt"
  | "target-size";

interface Rule {
  /** What is wrong, in one sentence, as the agent reads it. */
  message: string;
  /** Exactly what is measured and what is let through. */
  definition: string;
}

/** The rules, most severe first: findings are ordered this way. */
export const RULES: Readonly<Record<RuleId, Rule>> = {
  "page-overflow": {
    message: "The page scrolls sideways: something is wider than the window.",
    definition:
      "The document's scrollWidth is more than its clientWidth (the window without its scrollbar).",
  },
  "past-viewport": {
    message: "An element reaches past the edge of the window.",
    definition:
      "A visible element's box ends more than 1px past the window's right edge or starts more than 1px before its left edge. Only the outermost such element is reported. Let through: an element clipped or scrolled inside a box that is itself within the window (a carousel, a code block; html and body do not count, so overflow hidden on them does not hide this), and an element entirely outside the window that is positioned (absolute or fixed) or transformed, as a skip link or a closed off-canvas menu is.",
  },
  "text-clipped": {
    message:
      "Text is cut off by its box (overflow hidden, with no ellipsis or line clamp).",
    definition:
      "An element with text of its own, not inline, whose content is more than 1px wider (or taller) than its box on an axis where its overflow is hidden or clip. Intended: text-overflow: ellipsis, or a -webkit-line-clamp. Overflow auto or scroll scrolls on purpose and is not reported.",
  },
  "text-overflow": {
    message: "Text runs out of its box.",
    definition:
      "An element with text of its own, not inline, whose content is more than 1px wider than its box while its overflow is visible (a long word or a nowrap label wider than its box). Taller content with overflow visible is not reported.",
  },
  overlap: {
    message: "Two neighboring elements overlap.",
    definition:
      "Two sibling elements in the normal flow (position static or relative), both visible and both holding content (text, an image or a control), whose boxes intersect by more than 1px both ways. Let through: a sibling pulled on purpose with a negative margin, a relative offset or a transform. Up to 60 children per parent are compared.",
  },
  "wrapped-row": {
    message: "A row of controls wrapped onto more than one line.",
    definition:
      "A flex container in a row direction with flex-wrap whose visible children sit on more than one line (a child starts a line when it does not overlap the line's height), when either every child is a control, or the last line holds only one child, a control, while another line holds two or more (the control is orphaned). A control is a button, link, input, select, textarea or summary, or an element whose only child is one, such as a list item with a link. Let through: every child as wide as the row (stacked on purpose, one per line). Grid containers are not checked.",
  },
  "nav-no-collapse": {
    message:
      "On a phone, the header shows every link at once and takes more than one row: put the links behind a menu button.",
    definition:
      "At a width under 480px, a header element, or a nav element not inside one, holding more than 3 links (a[href]; not counted: one visually hidden, or positioned entirely above or beside the page, as a skip link is until it has focus) that are all shown (none hidden behind a menu: every one visible, with a box), while its shown controls (those links, buttons and summary elements) sit on more than one line (a control starts a line when it does not overlap the line's height).",
  },
  "long-line": {
    message:
      "On a very wide screen a line of text is far longer than a readable line: cap the width of the content (a centered column with a max-width, or a max-width in ch on the text), and let only backgrounds run the full width.",
    definition:
      "At a width of 2560px or more, a block of text (the text nodes whose nearest ancestor that is not display: inline is the same element; visible, not visually hidden, not inside an svg) whose widest line holds more than 150 characters. A line's characters are its width over the block's average character width (the summed width of the block's text boxes over its characters, white space collapsed), so letter spacing, capitals and mixed fonts are counted as drawn; a line is the text boxes that share a row. 150 is twice the 75 characters of a book's longest line: a cap chosen for reading (65ch to 80ch draws 85 to 115 characters) stays under it, and text with no cap in a 2560px window is past 300 at 16px. Not judged: text that does not wrap (white-space nowrap or pre, as code is: its length is its own, not its container's), three or more uncapped columns side by side (each can stay under 150), whether a capped line is short enough to read well (WCAG 2.2, 1.4.8, asks for 80 characters), and any width under 2560px.",
  },
  "edge-content": {
    message:
      "On a very wide screen, text or controls sit against the window's edge: put the page's content in a centered column with a max-width, and let only band backgrounds run edge to edge.",
    definition:
      "At a width of 2560px or more, a visible control (link, button, input, select, textarea, summary, or an element with a control's role) or an element's own text (the boxes of its words, not its block's box, so a full-width band with centered or capped words passes) that starts or ends within 5% of the window's width from the window's left or right edge (128px at 2560): a column capped for reading and centered leaves far more. One finding for the page: it names the first such element in the document and counts the others (of the first 200 within 10% of an edge). Not judged, as they may run along the window on purpose: anything inside a header, nav, footer or aside element (or role banner, navigation, contentinfo or complementary), inside an element positioned fixed or sticky, or inside a box other than html and body that clips or scrolls sideways and holds more than fits (a carousel, a ticker; the element's own box too, unless it is a control); text inside a control (the control's box is judged); anything reaching past the window (past-viewport reports it); images and decorations; and any width under 2560px.",
  },
  "default-control": {
    message: "A button has the browser's default look.",
    definition:
      "A visible button element whose computed background color, border (width, style and color on each side), border radius and font (family, size and weight) all equal those of an unstyled button in an empty document with the same color scheme.",
  },
  "select-arrow": {
    message:
      "A styled select still has the browser's arrow, which ignores padding and sits against the right border: set appearance: none, keep room on the right, and draw a chevron set in by the control's padding (the select-field example; the bascik-components skill's select rule).",
    definition:
      "A visible select that is a dropdown (not multiple, size 1 or less) whose padding, border (width, style and color on each side) or background (color or image) differs from those of an unstyled select in an empty document with the same color scheme, while its computed appearance is neither none nor base-select, so the browser still draws its arrow. Not judged: a select with appearance: none (whether a chevron is drawn in its place is not measured), and a select with only its font, color or size changed.",
  },
  "theme-switch": {
    message:
      "A header's theme switch is an icon button, never text, and where the header has a menu button at a phone width it is a row inside the menu, not a button in the bar (the site-header and theme-toggle examples).",
    definition:
      'A visible button, or element with role button or switch, inside a header element and not inside a menu (an ancestor that is an open popover, a dialog, a details element or has role menu; a popover that is not open but is laid out in the bar is the bar), whose name (aria-label, else title, else its text) contains "dark theme", "light theme", "dark mode", "light mode", "theme" or "color scheme", when either it shows text of its own (a text node that is visible and not visually hidden), at any width; or, at a width under 480px, the same header also shows a menu control (another visible button with popovertarget, aria-expanded, aria-haspopup or aria-controls, or a summary). Not judged: a theme switch outside a header, one named some other way, and whether a menu, once opened, holds a theme row.',
  },
  contrast: {
    message: "Text contrast is below WCAG AA (4.5:1, or 3:1 for large text).",
    definition:
      "For each element with text of its own: the text color against the colors painted under it at its first line, found with the browser's hit test, composited (translucent colors included; a page with no background is white, or the browser's near-black in a dark color scheme). Large is 24px or more, or 18.66px (14pt) and bold (700). Not checked, and counted: text over an image, a gradient or media, under a translucent ancestor (opacity), a filter or blend mode, covered by another element, outside the window, or whose own color is fully transparent. Disabled controls are exempt (WCAG 1.4.3). A link that is hidden or off the page until it has keyboard focus, as a skip link is, is given focus and measured then, in the light color scheme at every width and in the dark one at 390, 768 and 1440px (the first 50 such links).",
  },
  "input-name": {
    message: "A form field has no accessible name.",
    definition:
      "A visible input (not hidden, submit, reset, button or image), select or textarea with no aria-labelledby text, aria-label, label text, title or placeholder.",
  },
  "image-alt": {
    message: "An image has no alt attribute.",
    definition:
      'A visible img with no alt attribute (alt="" marks a decorative image and passes), outside an aria-hidden subtree and without role presentation or none.',
  },
  "target-size": {
    message:
      "A control is smaller than 24 × 24 CSS px (WCAG 2.2 AA, 2.5.8) and too close to another.",
    definition:
      "A visible, enabled link, button, input, select, textarea, summary, or element with a button-like role, under 24px wide or tall, unless WCAG's exceptions hold: a 24px circle on its center touches no other target and no other small target's circle (spacing); it is inline in a line of text; it is a native checkbox or radio (the browser's own control).",
  },
};

export const RULE_ORDER = Object.keys(RULES) as RuleId[];

/** A box in CSS px, in the document (the page scrolled to its top left). */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Which element, as the page's source positions name it. */
export interface Spot {
  /** The closest data-bascik-at, its own or an ancestor's: file:line:column. */
  at: string | null;
  /** True when `at` is the element's own mark. */
  own: boolean;
  /** Where its component is used (data-bascik-used-at), when it is in one. */
  usedAt: string | null;
  tag: string;
  /** Its first 40 characters of text. */
  text: string;
  /** Its own words (direct text nodes), first 40 characters: for matching across reviews. */
  ownText?: string;
  /** Its place in the DOM, child indexes from html: for ancestry. */
  path: string;
}

/** What the browser measured at one width. Only candidates are listed. */
export interface Snapshot {
  width: number;
  /** The window's width without its scrollbar, and the document's. */
  clientWidth: number;
  scrollWidth: number;
  /** Elements whose box reaches past either edge of the window. */
  pastViewport: (Spot & {
    rect: Rect;
    clippedByAncestor: boolean;
    offscreenOnPurpose: boolean;
  })[];
  /** Non-inline elements with text of their own whose content is bigger than their box. */
  texts: (Spot & {
    scrollWidth: number;
    clientWidth: number;
    scrollHeight: number;
    clientHeight: number;
    overflowX: string;
    overflowY: string;
    /** text-overflow: ellipsis or a line clamp. */
    intended: boolean;
  })[];
  /** Flex containers with flex-wrap (row direction) and two or more children. */
  rows: (Spot & {
    contentWidth: number;
    children: (Rect & { control: boolean })[];
  })[];
  /** Pairs of in-flow content siblings whose boxes intersect at all. */
  overlaps: {
    a: Spot;
    b: Spot;
    width: number;
    height: number;
    /** Either is pulled on purpose (negative margin, relative offset, transform). */
    pulled: boolean;
  }[];
  targets: (Spot & {
    rect: Rect;
    /** Inline in a line of text. */
    inline: boolean;
    /** A native checkbox or radio. */
    native: boolean;
  })[];
  /** Text colors, with what is under them, or why that could not be found. */
  colors: (Spot & {
    /** sRGB 0-255 and alpha 0-1. */
    color: [number, number, number, number];
    /** The colors under the text, topmost first; null when not computable. */
    layers: [number, number, number, number][] | null;
    why: string | null;
    fontSize: number;
    fontWeight: number;
    /** For a link shown only while it has focus: the color scheme it was measured in, focused. Else null. */
    focused: "light" | "dark" | null;
  })[];
  /** Text elements past the most the page measures for contrast. */
  colorsLeftOut: number;
  images: Spot[];
  unnamed: Spot[];
  /** Headers, and navs not in a header: their links and shown controls. */
  headers: (Spot & {
    /** Links in it that are not visually hidden. */
    links: number;
    /** Of those, the ones shown (visible, with a box). */
    shownLinks: number;
    /** The boxes of its shown controls (links, buttons, summary). */
    controls: Rect[];
  })[];
  /** Visible buttons whose look is the browser's default. */
  plainButtons: Spot[];
  /** Visible dropdown selects the page styled that still have the browser's arrow. */
  nativeArrowSelects: Spot[];
  /** Theme switches shown in a header's bar (not inside a menu). */
  themeSwitches: (Spot & {
    /** It shows text of its own. */
    showsText: boolean;
    /** The same header shows a menu control. */
    besideMenu: boolean;
  })[];
  /**
   * At a width of 2560px or more (empty under it): blocks of wrapping text
   * whose widest line holds more than 100 characters, the first 50.
   */
  longLines: (Spot & {
    /** The widest line's characters: its width over the block's average character width. */
    characters: number;
    /** The summed width of that line's text boxes, in px. */
    lineWidth: number;
  })[];
  /**
   * At a width of 2560px or more (empty under it): controls, and elements
   * with text of their own, outside bars and sideways scrollers, that come
   * within a tenth of the window's width of its left or right edge; the
   * first 200, in document order.
   */
  edgeContent: (Spot & {
    /** From the window's left edge to where it starts, in px. */
    left: number;
    /** From where it ends to the window's right edge, in px. */
    right: number;
  })[];
}

/** One thing wrong at one width. */
export interface Defect {
  rule: RuleId;
  width: number;
  spot: Spot | null;
  /** What was measured, in a few words. */
  fact: string;
  /** The same defect at another width has the same key. */
  key: string;
}

/** A contrast the review could not compute, at one width. */
export interface Unchecked {
  width: number;
  spot: Spot;
  why: string;
}

const round = (value: number, places = 0): number => {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};

/** How an element is named in a fact: `<button> “Buy now”`. */
export const nameOf = (spot: Spot): string =>
  `<${spot.tag}>${spot.text ? ` “${spot.text}”` : ""}`;

/** The same element at every width: its mark, and its DOM place when the mark is an ancestor's. */
const keyOf = (rule: string, spot: Spot, extra = ""): string =>
  `${rule}|${spot.at ?? ""}|${spot.own ? "" : spot.path}|${spot.usedAt ?? ""}${extra}`;

const isAncestor = (a: string, b: string): boolean => b.startsWith(`${a}.`);

export function pageOverflow(snapshot: Snapshot): Defect[] {
  const extra = snapshot.scrollWidth - snapshot.clientWidth;
  if (extra <= 0) return [];
  return [
    {
      rule: "page-overflow",
      width: snapshot.width,
      spot: null,
      fact: `the page is ${snapshot.scrollWidth}px wide in a ${snapshot.clientWidth}px window`,
      key: "page-overflow",
    },
  ];
}

export function pastViewport(snapshot: Snapshot): Defect[] {
  const candidates = snapshot.pastViewport.filter(
    (each) => !each.clippedByAncestor && !each.offscreenOnPurpose,
  );
  // The outermost only: its children reach past because it does. O(n²) over
  // the few elements that reach past (the page sends at most 200).
  const outermost = candidates.filter(
    (each) => !candidates.some((other) => isAncestor(other.path, each.path)),
  );
  return outermost.map((each) => {
    const right = each.rect.x + each.rect.width;
    const fact =
      right > snapshot.clientWidth + 1
        ? `${nameOf(each)} is ${round(each.rect.width)}px wide and ends ${round(right - snapshot.clientWidth)}px past the right edge of a ${snapshot.clientWidth}px window`
        : `${nameOf(each)} starts ${round(-each.rect.x)}px before the left edge of the window`;
    return {
      rule: "past-viewport",
      width: snapshot.width,
      spot: each,
      fact,
      key: keyOf("past-viewport", each),
    };
  });
}

const CLIPS = new Set(["hidden", "clip"]);

export function clippedText(snapshot: Snapshot): Defect[] {
  const defects: Defect[] = [];
  for (const each of snapshot.texts) {
    if (each.intended) continue;
    const wide = each.scrollWidth - each.clientWidth > 1;
    const tall = each.scrollHeight - each.clientHeight > 1;
    const size = `content ${each.scrollWidth}×${each.scrollHeight}px, box ${each.clientWidth}×${each.clientHeight}px`;
    if (
      (wide && CLIPS.has(each.overflowX)) ||
      (tall && CLIPS.has(each.overflowY))
    ) {
      defects.push({
        rule: "text-clipped",
        width: snapshot.width,
        spot: each,
        fact: `${nameOf(each)} is cut off: ${size}`,
        key: keyOf("text-clipped", each),
      });
    } else if (wide && each.overflowX === "visible") {
      defects.push({
        rule: "text-overflow",
        width: snapshot.width,
        spot: each,
        fact: `${nameOf(each)} runs ${each.scrollWidth - each.clientWidth}px out of its ${each.clientWidth}px box`,
        key: keyOf("text-overflow", each),
      });
    }
  }
  return defects;
}

/**
 * The lines a row's children sit on: a child joins the current line when it
 * overlaps the line's height by more than 1px, else it starts a new one.
 * Children in document order. Returns the number of children on each line.
 */
export function linesOf(children: readonly Rect[]): number[] {
  const lines: { top: number; bottom: number; count: number }[] = [];
  for (const child of children) {
    const line = lines.at(-1);
    const bottom = child.y + child.height;
    if (line && child.y < line.bottom - 1 && bottom > line.top + 1) {
      line.top = Math.min(line.top, child.y);
      line.bottom = Math.max(line.bottom, bottom);
      line.count++;
    } else {
      lines.push({ top: child.y, bottom, count: 1 });
    }
  }
  return lines.map((line) => line.count);
}

export function wrappedRows(snapshot: Snapshot): Defect[] {
  const defects: Defect[] = [];
  for (const row of snapshot.rows) {
    const lines = linesOf(row.children);
    if (lines.length < 2) continue;
    const stacked = row.children.every(
      (child) => child.width >= row.contentWidth - 1,
    );
    if (stacked) continue;
    const allControls = row.children.every((child) => child.control);
    const last = row.children.at(-1)!;
    const orphan =
      lines.at(-1) === 1 && last.control && lines.some((count) => count > 1);
    if (!allControls && !orphan) continue;
    defects.push({
      rule: "wrapped-row",
      width: snapshot.width,
      spot: row,
      fact: orphan
        ? `${row.children.length} items in a ${round(row.contentWidth)}px row sit on ${lines.length} lines (${lines.join(" + ")}), the last control alone on its line`
        : `${row.children.length} controls in a ${round(row.contentWidth)}px row sit on ${lines.length} lines (${lines.join(" + ")})`,
      key: keyOf("wrapped-row", row),
    });
  }
  return defects;
}

/** Under this width, a header showing every link on more than one row is a finding. */
export const PHONE_BELOW = 480;
/** More links than this need a menu on a phone. */
export const MAX_INLINE_LINKS = 3;

export function navNoCollapse(snapshot: Snapshot): Defect[] {
  if (snapshot.width >= PHONE_BELOW) return [];
  const defects: Defect[] = [];
  for (const header of snapshot.headers) {
    if (header.links <= MAX_INLINE_LINKS) continue;
    if (header.shownLinks < header.links) continue;
    const lines = linesOf(header.controls);
    if (lines.length < 2) continue;
    defects.push({
      rule: "nav-no-collapse",
      width: snapshot.width,
      spot: header,
      fact: `${header.links} links all shown; its ${header.controls.length} controls sit on ${lines.length} lines (${lines.join(" + ")})`,
      key: keyOf("nav-no-collapse", header),
    });
  }
  return defects;
}

export function defaultControls(snapshot: Snapshot): Defect[] {
  return snapshot.plainButtons.map((spot) => ({
    rule: "default-control" as const,
    width: snapshot.width,
    spot,
    fact: "background, border and font are the browser's defaults",
    key: keyOf("default-control", spot),
  }));
}

export function selectArrows(snapshot: Snapshot): Defect[] {
  return snapshot.nativeArrowSelects.map((spot) => ({
    rule: "select-arrow" as const,
    width: snapshot.width,
    spot,
    fact: "padding, border or background is the page's, the arrow is the browser's",
    key: keyOf("select-arrow", spot),
  }));
}

/** Under this width a header that has a menu keeps its theme switch in it. The same line as nav-no-collapse. */
const THEME_IN_MENU_BELOW = 480;

export function themeSwitches(snapshot: Snapshot): Defect[] {
  const defects: Defect[] = [];
  for (const { showsText, besideMenu, ...spot } of snapshot.themeSwitches) {
    const inBarOnPhone = besideMenu && snapshot.width < THEME_IN_MENU_BELOW;
    if (!showsText && !inBarOnPhone) continue;
    defects.push({
      rule: "theme-switch" as const,
      width: snapshot.width,
      spot,
      fact: [
        showsText ? "it shows text, not an icon alone" : "",
        inBarOnPhone ? "it sits in the bar beside a menu button" : "",
      ]
        .filter(Boolean)
        .join("; "),
      key: keyOf("theme-switch", spot),
    });
  }
  return defects;
}

/**
 * The most characters a line of text may hold on a very wide screen before
 * it is a finding. The rule finds a line that the window sized, not one a
 * designer chose: WCAG 2.2 (1.4.8) asks for 80 characters at most and books
 * are set at 45 to 75, but a cap written for reading, such as max-width:
 * 65ch to 80ch, draws 85 to 115 characters (a ch is the width of "0": 1.3
 * average characters of Arial, 1.44 of system-ui and Georgia, measured in
 * Chromium on macOS; the starter site's column holds 103). 150 is twice the
 * 75 of a book's longest line: no measure chosen for reading reaches it, and
 * text with no cap in a 2560px window is past 300 at 16px, or about 170 in
 * each of two columns.
 */
export const MAX_LINE_CHARACTERS = 150;

export function longLines(snapshot: Snapshot): Defect[] {
  if (snapshot.width < WIDE_FROM) return [];
  return snapshot.longLines
    .filter((each) => each.characters > MAX_LINE_CHARACTERS)
    .map(({ characters, lineWidth, ...spot }) => ({
      rule: "long-line" as const,
      width: snapshot.width,
      spot,
      fact: `${nameOf(spot)} has a line of about ${round(characters)} characters (${round(lineWidth)}px of text)`,
      key: keyOf("long-line", spot),
    }));
}

/**
 * How close to the window's edge, as a share of its width, text or a
 * control is against it. A column capped for reading (1600px at the very
 * most) and centered in a 2560px window leaves 480px, 19%, on each side, and
 * more in a wider one; within 5% (128px at 2560) the window placed the
 * content, not a column.
 */
export const EDGE_SHARE = 0.05;

export function edgeContent(snapshot: Snapshot): Defect[] {
  if (snapshot.width < WIDE_FROM) return [];
  const within = snapshot.clientWidth * EDGE_SHARE;
  // In document order: the page sends at most 200.
  const near = snapshot.edgeContent.filter(
    (each) => Math.min(each.left, each.right) < within,
  );
  const first = near[0];
  if (!first) return [];
  const { left, right, ...spot } = first;
  const where =
    left <= right
      ? `starts ${round(left)}px from the left edge`
      : `ends ${round(right)}px from the right edge`;
  const more = near.length - 1;
  const others =
    more === 0
      ? ""
      : `; ${more} more text ${more === 1 ? "element or control sits" : "elements and controls sit"} within ${round(within)}px of an edge`;
  return [
    {
      rule: "edge-content",
      width: snapshot.width,
      spot,
      fact: `${nameOf(spot)} ${where} of a ${snapshot.clientWidth}px window${others}`,
      // One finding for the page, whichever element is first at each width.
      key: "edge-content",
    },
  ];
}

export function overlaps(snapshot: Snapshot): Defect[] {
  return snapshot.overlaps
    .filter((pair) => !pair.pulled && pair.width > 1 && pair.height > 1)
    .map((pair) => ({
      rule: "overlap" as const,
      width: snapshot.width,
      spot: pair.a,
      fact: `${nameOf(pair.a)} and ${nameOf(pair.b)} overlap by ${round(pair.width)}×${round(pair.height)}px`,
      key: keyOf(
        "overlap",
        pair.a,
        `|${pair.b.at ?? ""}|${pair.b.own ? "" : pair.b.path}`,
      ),
    }));
}

/** WCAG 2.2's minimum target size, in CSS px. */
export const TARGET = 24;

/** The distance from a point to a box: 0 inside it. */
const distanceTo = (x: number, y: number, rect: Rect): number =>
  Math.hypot(
    Math.max(rect.x - x, 0, x - (rect.x + rect.width)),
    Math.max(rect.y - y, 0, y - (rect.y + rect.height)),
  );

export function targetSize(snapshot: Snapshot): Defect[] {
  const small = (rect: Rect) => rect.width < TARGET || rect.height < TARGET;
  const center = (rect: Rect) => ({
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  });
  const defects: Defect[] = [];
  // O(targets²): the page sends at most 500.
  for (const target of snapshot.targets) {
    if (!small(target.rect) || target.inline || target.native) continue;
    const mine = center(target.rect);
    // WCAG's spacing exception: a 24px circle on the center of each small
    // target touches no other target and no other small target's circle.
    const near = snapshot.targets.find((other) => {
      if (other === target) return false;
      if (small(other.rect)) {
        const theirs = center(other.rect);
        return Math.hypot(mine.x - theirs.x, mine.y - theirs.y) < TARGET;
      }
      return distanceTo(mine.x, mine.y, other.rect) < TARGET / 2;
    });
    if (!near) continue;
    defects.push({
      rule: "target-size",
      width: snapshot.width,
      spot: target,
      fact: `${nameOf(target)} is ${round(target.rect.width, 1)}×${round(target.rect.height, 1)}px, within 24px of ${nameOf(near)}`,
      key: keyOf("target-size", target),
    });
  }
  return defects;
}

type Rgba = readonly [number, number, number, number];

/** `top` painted over an opaque `bottom`. */
export function composite(top: Rgba, bottom: Rgba): Rgba {
  const alpha = top[3];
  return [
    top[0] * alpha + bottom[0] * (1 - alpha),
    top[1] * alpha + bottom[1] * (1 - alpha),
    top[2] * alpha + bottom[2] * (1 - alpha),
    1,
  ];
}

/** WCAG 2.x relative luminance of an sRGB color. */
export function luminance(color: Rgba): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(color[0]) +
    0.7152 * channel(color[1]) +
    0.0722 * channel(color[2])
  );
}

export function contrastRatio(a: Rgba, b: Rgba): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

const WHITE: Rgba = [255, 255, 255, 1];

/** Large text in WCAG's sense: 24px, or 18.66px (14pt) and bold. */
export const isLarge = (fontSize: number, fontWeight: number): boolean =>
  fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);

/** A text color as painted over the colors under it, and their contrast; null when it could not be measured. */
export function painted(each: {
  color: Rgba;
  layers: readonly Rgba[] | null;
}): { text: Rgba; background: Rgba; ratio: number } | null {
  if (each.layers === null || each.color[3] === 0) return null;
  // Paint from the bottom up, over white.
  let background: Rgba = WHITE;
  for (const layer of [...each.layers].reverse()) {
    background = composite(layer, background);
  }
  const text = composite(each.color, background);
  return { text, background, ratio: contrastRatio(text, background) };
}

export function contrast(snapshot: Snapshot): {
  defects: Defect[];
  unchecked: Unchecked[];
} {
  const defects: Defect[] = [];
  const unchecked: Unchecked[] = [];
  for (const each of snapshot.colors) {
    const paint = painted(each);
    if (!paint) {
      unchecked.push({
        width: snapshot.width,
        spot: each,
        why: each.why ?? "its own color is fully transparent",
      });
      continue;
    }
    const { text, background, ratio } = paint;
    const needed = isLarge(each.fontSize, each.fontWeight) ? 3 : 4.5;
    // WCAG does not round: 4.49:1 fails 4.5:1.
    if (ratio >= needed) continue;
    // The same colors in both schemes are one finding, said for light.
    const when = each.focused
      ? ` when it has keyboard focus${each.focused === "dark" ? ", in the dark color scheme" : ""}`
      : "";
    const hex = (color: Rgba) =>
      `#${color
        .slice(0, 3)
        .map((value) => Math.round(value).toString(16).padStart(2, "0"))
        .join("")}`;
    defects.push({
      rule: "contrast",
      width: snapshot.width,
      spot: each,
      fact: `${nameOf(each)}${when} is ${hex(text)} on ${hex(background)}: ${Math.floor(ratio * 100) / 100}:1, needs ${needed}:1 (${round(each.fontSize, 1)}px, weight ${each.fontWeight})`,
      key: keyOf(
        "contrast",
        each,
        each.focused ? `|focused ${hex(text)} ${hex(background)}` : "",
      ),
    });
  }
  return { defects, unchecked };
}

export function imagesWithoutAlt(snapshot: Snapshot): Defect[] {
  return snapshot.images.map((spot) => ({
    rule: "image-alt" as const,
    width: snapshot.width,
    spot,
    fact: `${nameOf(spot)} has no alt attribute`,
    key: keyOf("image-alt", spot),
  }));
}

export function fieldsWithoutName(snapshot: Snapshot): Defect[] {
  return snapshot.unnamed.map((spot) => ({
    rule: "input-name" as const,
    width: snapshot.width,
    spot,
    fact: `${nameOf(spot)} has no label, aria-label, aria-labelledby, title or placeholder`,
    key: keyOf("input-name", spot),
  }));
}

/** Every rule at one width. */
export function detect(snapshot: Snapshot): {
  defects: Defect[];
  unchecked: Unchecked[];
} {
  const colors = contrast(snapshot);
  return {
    defects: [
      ...pageOverflow(snapshot),
      ...pastViewport(snapshot),
      ...clippedText(snapshot),
      ...overlaps(snapshot),
      ...wrappedRows(snapshot),
      ...navNoCollapse(snapshot),
      ...longLines(snapshot),
      ...edgeContent(snapshot),
      ...defaultControls(snapshot),
      ...selectArrows(snapshot),
      ...themeSwitches(snapshot),
      ...colors.defects,
      ...fieldsWithoutName(snapshot),
      ...imagesWithoutAlt(snapshot),
      ...targetSize(snapshot),
    ],
    unchecked: colors.unchecked,
  };
}

/** One defect across the widths where it was found. */
export interface Finding {
  rule: RuleId;
  message: string;
  /** What was measured at the narrowest width it was found at. */
  fact: string;
  /** The widths as ranges over the matrix: "360–390, 1440". */
  widths: string;
  widthList: number[];
  /** The element's source position (file:line:column), or the nearest marked ancestor's. */
  at: string | null;
  file: string | null;
  line: number | null;
  /** True when `at` is the element's own position. */
  own: boolean;
  /** Where the component it is in is used, when it is in one. */
  usedAt: string | null;
  element: string | null;
  /**
   * The element as findings are matched across reviews (baseline.ts): its
   * tag and its own words, not its children's.
   */
  descriptor: string | null;
}

/** "src/pages/index.html:12:5" as file and line. */
export function sourceOf(at: string | null): {
  file: string | null;
  line: number | null;
} {
  const match = at ? /^(.*):(\d+):(\d+)$/.exec(at) : null;
  return match
    ? { file: match[1]!, line: Number(match[2]) }
    : { file: null, line: null };
}

/**
 * The defects of every width as findings: one per rule and element, with
 * the widths it was found at. Ordered by rule (most severe first), then by
 * how many widths, then by source position.
 */
export function group(
  defects: readonly Defect[],
  matrix: readonly number[],
): Finding[] {
  const byKey = new Map<string, Defect[]>();
  for (const defect of defects) {
    const list = byKey.get(defect.key) ?? [];
    list.push(defect);
    byKey.set(defect.key, list);
  }
  const findings: Finding[] = [];
  for (const list of byKey.values()) {
    const sorted = [...list].sort((a, b) => a.width - b.width);
    const first = sorted[0]!;
    const widthList = [...new Set(sorted.map((each) => each.width))];
    findings.push({
      rule: first.rule,
      message: RULES[first.rule].message,
      fact: `${first.fact} at ${first.width}px`,
      widths: widthRanges(widthList, matrix),
      widthList,
      at: first.spot?.at ?? null,
      ...sourceOf(first.spot?.at ?? null),
      own: first.spot?.own ?? false,
      usedAt: first.spot?.usedAt ?? null,
      element: first.spot ? nameOf(first.spot) : null,
      descriptor: first.spot
        ? nameOf({ ...first.spot, text: first.spot.ownText ?? first.spot.text })
        : null,
    });
  }
  const rank = (rule: RuleId) => RULE_ORDER.indexOf(rule);
  return findings.sort(
    (a, b) =>
      rank(a.rule) - rank(b.rule) ||
      b.widthList.length - a.widthList.length ||
      (a.at ?? "").localeCompare(b.at ?? "", "en", { numeric: true }),
  );
}

/** Contrasts not computed, one per element across widths, with the reasons counted. */
export function uncheckedContrast(unchecked: readonly Unchecked[]): {
  elements: number;
  reasons: Record<string, number>;
} {
  const reasonOf = new Map<string, string>();
  for (const each of unchecked) {
    const key = keyOf("contrast", each.spot);
    if (!reasonOf.has(key)) reasonOf.set(key, each.why);
  }
  const reasons: Record<string, number> = {};
  for (const why of reasonOf.values()) reasons[why] = (reasons[why] ?? 0) + 1;
  return { elements: reasonOf.size, reasons };
}
