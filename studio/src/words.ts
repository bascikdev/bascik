/**
 * The words of a file's elements: which can be typed over on the page, and
 * writing new ones into the author's file. Pure: text in, text out.
 *
 * Which elements have words a person can type over (`wordsIn`):
 * - An element with text of its own, holding besides it only what a sentence
 *   holds: links, bold and the like, line breaks, pictures, icons, component
 *   tags and build scripts, which print text there. A picture, an icon, a
 *   component's tag or a script is kept whole.
 *   (Not a `<button>`: it is a control, with words of its own. A text with
 *   one in it is changed in the source.)
 * - A heading, paragraph, list item, quote, caption or component's tag
 *   without words of its own, empty or holding only those parts of a
 *   sentence, so one whose words were taken out can be given new ones. So is
 *   an empty element that fills a named slot. (Not one that a build script
 *   fills: an article's title is not typed over in the layout of all.)
 * - In a component's file, an element that shows a prop, or what is written
 *   between the component's tags: its words are in the tag that uses it.
 *
 * What is written (`setWords`):
 * - Only what changed. The rest keeps its exact source: a `&copy;`, a line
 *   break and indent a formatter put there, a comment. So two quick changes in
 *   one text are both kept, the second typed on a page drawn before the first.
 * - Typed text is text: `<`, `&` and a prop's quotes are written so they are
 *   never read as markup. A typed line break is a `<br />`; in a prop, which
 *   holds text only, a space.
 * - White space is one space, and none at the two ends, as a browser shows
 *   it. `asWritten` keeps every space, for a text drawn that way (a `pre`).
 * - A line typed beside words is one. In a text, link, bold or prop with no
 *   words left to type over, each stretch keeps as many lines as it had in the
 *   file, where they were, beside an only link that was taken out too: when
 *   what stood before that link is gone as well, the link comes first and the
 *   line after it. Any more are what a browser leaves there, and are not
 *   written. Spaces stay.
 * - A text with no words left is empty. A link or bold with none left in a
 *   sentence goes, with its tag, and leaves the space it held; one a line is
 *   left in leaves a space too. A component's tag stays, with its props, and so
 *   does an element that a script may look for (`isWhole`).
 * - A link that holds all the words of its text (a menu item, a heading)
 *   stays when they are taken out, so its address is not lost unseen. What is
 *   typed in that text next goes into the link.
 */
import { parseFragment } from "parse5";
import { placed } from "./own-changes.ts";
import {
  elementAt,
  filledProps,
  hasPlace,
  isBuildScript,
  needsExtent,
  parseSource,
  setAttribute,
  UNMARKED,
  walk,
  type SourceElement,
} from "./source.ts";

export type Words =
  /** Its own words. `children`: the marks of the elements among them, in
   * order; one that is not itself "words" is kept whole. `runs`: the text
   * before, between and after them, one more than there are children, with the
   * file's white space. The page is typed on only where it draws them.
   * `whole`: a sentence round it keeps it whole (isWhole). */
  | { kind: "words"; children: string[]; runs: string[]; whole?: true }
  /** An element of a sentence with nothing in it: an icon that a style draws,
   * or one that a script fills. `whole` as above. */
  | { kind: "empty"; whole?: true }
  /** The words of this prop on the tag that uses the component. */
  | { kind: "prop"; name: string }
  /** What is written between the tags that use the component, or in the
   * element there that fills the slot of this name. */
  | { kind: "slot"; name?: string }
  /** A build script: what it prints stands in its place. */
  | { kind: "script" }
  /** A component's tag: its name, the props written on it, those it passes on
   * from the component it is in, the elements among the words between its
   * tags (null when what is there is not a text) with the text round them,
   * and the element that fills each named slot. */
  | {
      kind: "tag";
      name: string;
      props: string[];
      passes: string[];
      children: string[] | null;
      runs?: string[];
      slots?: Record<string, string>;
    };

/** New words, in order: text, and the elements kept among it, by their marks.
 * One with `pieces` gets new words too; one without stays as it is. */
export type Piece = string | { at: string; pieces?: Piece[] };

/** The words as the canvas sent them, checked. */
export function readPieces(value: unknown, depth = 0): Piece[] {
  if (!Array.isArray(value) || depth > MAX_DEPTH) {
    throw new Error("Those are not words.");
  }
  return value.map((piece) => {
    if (typeof piece === "string") return piece;
    if (typeof piece?.at !== "string") throw new Error("Those are not words.");
    return piece.pieces === undefined
      ? { at: piece.at }
      : { at: piece.at, pieces: readPieces(piece.pieces, depth + 1) };
  });
}

const names = (list: string) => new Set(list.split(" "));
/** Links and plain formatting: one left without words goes, with its tag. */
const FORMATTING = names(
  "a abbr b bdi bdo cite code del dfn em i ins kbd mark q s samp small span strong sub sup u var",
);
/** Elements that are part of a sentence, with words of their own. */
const PHRASE = new Set([...FORMATTING, "data", "label", "time"]);
/** Elements kept whole among the words. */
const WHOLE = names("br img picture svg wbr");
/** Texts that are still texts with no words in them. */
const TEXTS = names("h1 h2 h3 h4 h5 h6 p li blockquote figcaption");
/** Elements whose text is not typed over, nor any inside them. */
const CLOSED = names(
  "head iframe math noembed noframes noscript plaintext script select slot style svg template textarea title xmp",
);
const PROP = "data-bascik-prop-";
const SLOT = "data-bascik-slot";

/** An element of a sentence that is more than formatting, or that a script may
 * look for: it has an id or a data- attribute. (Bascik takes its own out, and
 * data-testid is for tests.) A sentence round it keeps it where it is, whatever
 * is typed there; its own words are typed over by themselves. */
const isWhole = ({ tag, attributes }: SourceElement): boolean =>
  PHRASE.has(tag) &&
  (!FORMATTING.has(tag) ||
    attributes.some(({ name }) =>
      /^(id$|data-(?!bascik-|testid$))/.test(name),
    ));

const isComponent = (element: SourceElement): boolean =>
  element.tag.includes("-");
/** The most elements one inside another in a file whose words are read. A
 * browser draws 512; the functions here call themselves once for each. */
const MAX_DEPTH = 1000;

/** A file as its words are read. */
interface Source {
  html: string;
  /** Where each comment ends, by where it starts. */
  comments: Map<number, number>;
  /** Every element whose words can be typed over (for a component's tag, the
   * words between its tags), by where it starts. */
  typed: Map<number, SourceElement>;
  /** Where each element starts that has text in it, or shows a prop. */
  worded: Set<number>;
  /** Whether what an element shows is written on, or between, the tags that
   * use the component. */
  isFilled: (element: SourceElement) => boolean;
}

/** The stretches of text between an element's children: one more than them. */
function gapsOf(element: SourceElement): [from: number, to: number][] {
  const starts = element.children.map((child) => child.start);
  const ends = element.children.map((child) => child.end);
  return [element.startTagEnd, ...ends].map((from, at) => [
    from,
    starts[at] ?? element.contentEnd,
  ]);
}

/** A stretch of text cut at its comments. */
function cutAtComments(
  { html, comments }: Pick<Source, "html" | "comments">,
  from: number,
  to: number,
): { source: string; comment: boolean }[] {
  const cut = [];
  let start = from;
  for (
    let at = html.indexOf("<", from);
    at !== -1 && at < to;
    at = html.indexOf("<", at)
  ) {
    const end = comments.get(at);
    if (end === undefined) {
      at++;
      continue;
    }
    cut.push({ source: html.slice(start, at), comment: false });
    cut.push({ source: html.slice(at, end), comment: true });
    start = at = end;
  }
  cut.push({ source: html.slice(start, to), comment: false });
  return cut;
}

/** Read a file for its words. Props and slots mean something in a component
 * only. O(length). */
function readSource(html: string, kind: "page" | "component"): Source {
  const comments = new Map<number, number>();
  const roots = parseSource(html, (start, end) => comments.set(start, end));
  refuseTooDeep(roots);
  const isFilled = (element: SourceElement) =>
    kind === "component" &&
    (filledProps(element).length > 0 || isDefaultSlot(element));
  const worded = new Set<number>();
  /** `fit`: it holds only what a sentence holds. `own`: it has text of its
   * own. `part`: it is typed over as a part of the sentence it is in, unless
   * it is empty: that is an icon, kept whole. `printed`: a build script prints
   * in it. */
  const seen = new Map<
    SourceElement,
    { fit: boolean; own: boolean; part: boolean; printed: boolean }
  >();
  const fits = (child: SourceElement) =>
    !isInSlot(child) &&
    ((child.closed !== "open" &&
      (WHOLE.has(child.tag) || isComponent(child) || isBuildScript(child))) ||
      (PHRASE.has(child.tag) &&
        child.closed === "tag" &&
        (isFilled(child) || seen.get(child)!.fit)));
  const look = (element: SourceElement): void => {
    if (CLOSED.has(element.tag)) return;
    element.children.forEach(look);
    const text = gapsOf(element)
      .flatMap(([from, to]) => cutAtComments({ html, comments }, from, to))
      .filter(({ comment }) => !comment)
      .map(({ source }) => source);
    const own = text.some((each) => /[^ \t\n\f\r]/.test(each));
    if (
      own ||
      isFilled(element) ||
      element.children.some((each) => worded.has(each.start))
    ) {
      worded.add(element.start);
    }
    seen.set(element, {
      fit:
        element.closed === "tag" &&
        element.children.every(fits) &&
        // A tag that opens or closes nothing: a browser draws something else.
        !text.some((each) => /<[a-z/!?]/i.test(each)),
      own,
      part:
        PHRASE.has(element.tag) &&
        !isFilled(element) &&
        (own || element.children.length > 0),
      printed: element.children.some(
        (each) => isBuildScript(each) || seen.get(each)?.printed,
      ),
    });
  };
  roots.forEach(look);

  const typed = new Map<number, SourceElement>();
  /** `isEmpty`: the text it is in has no words. A link there had them. */
  const add = (element: SourceElement, isEmpty: boolean): void => {
    if (typed.has(element.start)) return;
    typed.set(element.start, element);
    for (const child of element.children) {
      if (seen.get(child)?.part || (isEmpty && isEmptyLink(child))) {
        add(child, isEmpty);
      }
    }
  };
  const isEmptyLink = (element: SourceElement) =>
    element.tag === "a" && !isFilled(element);
  for (const [element, { fit, own, printed }] of seen) {
    if (!fit || UNMARKED.has(element.tag) || isFilled(element)) continue;
    const isEmptyFill =
      element.children.length === 0 &&
      slotName(element) !== "" &&
      element.parent !== null &&
      isComponent(element.parent);
    const canBeEmpty =
      TEXTS.has(element.tag) || isComponent(element) || isEmptyFill;
    if (own || (canBeEmpty && !printed)) {
      add(element, !worded.has(element.start));
    }
  }
  return { html, comments, typed, worded, isFilled };
}

function refuseTooDeep(roots: SourceElement[]): void {
  let level = roots;
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_DEPTH) {
      throw new Error(
        `This file has more than ${MAX_DEPTH} elements one inside another, so its words cannot be typed over. Look in the source for tags that are never closed.`,
      );
    }
    level = level.flatMap((each) => each.children);
  }
}

/**
 * The words of each element of a file, by its mark. `file` is the file as
 * marks name it. O(length).
 */
export function wordsIn(
  html: string,
  file: string,
  kind: "page" | "component",
): Record<string, Words> {
  const source = readSource(html, kind);
  const { typed } = source;
  const all = placed(html);
  const marks = new Map(
    all.map(({ element, place }) => [element.start, `${file}:${place}`]),
  );
  const words: Record<string, Words> = {};
  for (const { element } of all) {
    const at = marks.get(element.start)!;
    const isTyped = typed.has(element.start);
    const children = isTyped
      ? element.children.map((child) => marks.get(child.start)!)
      : null;
    const runs = isTyped ? runsOf(source, element) : [];
    const whole = isWhole(element) && { whole: true as const };
    if (isComponent(element)) {
      const props = element.attributes
        .filter((each) => each.name.startsWith(PROP) && each.hasValue)
        .map((each) => each.name.slice(PROP.length));
      const passes = kind === "component" ? filledProps(element) : [];
      // The last one with a name is the one Bascik takes.
      const slots = element.children.flatMap((child) => {
        const name = slotName(child);
        return name ? [[name, marks.get(child.start)!]] : [];
      });
      words[at] = {
        kind: "tag",
        name: element.tag,
        props,
        passes,
        children,
        ...(children && { runs }),
        ...(slots.length > 0 && { slots: Object.fromEntries(slots) }),
      };
    } else if (isBuildScript(element)) {
      words[at] = { kind: "script" };
    } else if (children) {
      words[at] = { kind: "words", children, runs, ...whole };
    } else if (kind === "component" && element.closed === "tag") {
      const [name] = filledProps(element);
      if (name !== undefined) words[at] = { kind: "prop", name };
      else {
        const slot = slotShown(html, element);
        if (slot !== null)
          words[at] = { kind: "slot", ...(slot && { name: slot }) };
      }
    }
    if (
      PHRASE.has(element.tag) &&
      element.children.length === 0 &&
      !source.worded.has(element.start)
    ) {
      words[at] ??= { kind: "empty", ...whole };
    }
  }
  return words;
}

/** The text round an element's children, as it is drawn but for its white
 * space, which is the file's. */
const runsOf = (source: Source, element: SourceElement): string[] =>
  gapsOf(element).map(([from, to]) =>
    cutAtComments(source, from, to)
      .filter(({ comment }) => !comment)
      .map((each) =>
        textOf(unitsOf(each.source, { asWritten: true, line: "\n" })),
      )
      .join(""),
  );

/** The name of the slot that is all an element of a component shows ("" for
 * what is written between the tags that use it), or null. A component's root
 * stays; any other slot is replaced, so the element around it is the one
 * drawn. */
function slotShown(html: string, element: SourceElement): string | null {
  if (isDefaultSlot(element)) return element.parent === null ? "" : null;
  const [slot, ...others] = element.children;
  return slot &&
    isInSlot(slot) &&
    others.length === 0 &&
    gapsOf(element).every(([from, to]) => html.slice(from, to).trim() === "")
    ? slotName(slot)
    : null;
}
/** The name of the slot an element is, or fills: "" for none. */
const slotName = (element: SourceElement): string =>
  element.attributes
    .find((each) => each.name === SLOT && each.hasValue)
    ?.value.toLowerCase() ?? "";
const isDefaultSlot = (element: SourceElement): boolean =>
  element.attributes.some((each) => each.name === SLOT && !each.hasValue);
/** A slot, or what fills one. One with an empty name is neither. */
const isInSlot = (element: SourceElement): boolean =>
  element.attributes.some(
    (each) => each.name === SLOT && (!each.hasValue || each.value !== ""),
  );

/* ---- Writing ---- */

/** The smallest part of a text that is kept or written: what it draws ("" for
 * nothing) and its source. */
interface Unit {
  text: string;
  source: string;
  /** What followed it in the source, in the same stretch of text. */
  next?: Unit;
  /** A tag or a comment, not text. */
  markup?: true;
  /** The space a link or bold held that went: drawn only between words. */
  spare?: true;
  /** For tags: where each marked element of it starts in the old source, in
   * order; null for one that is new. */
  starts?: (number | null)[];
}

/** An element's content: the text before, between and after its children. */
interface Content {
  runs: Unit[][];
  children: Child[];
}
interface Child {
  element: SourceElement;
  /** Null when it is kept whole. */
  content: Content | null;
}

/** How a text is read and written. */
interface Manner {
  /** Every space is drawn as written. */
  asWritten: boolean;
  /** For an attribute's value: its quote. */
  quote?: string;
  /** A line break, as the file writes it. */
  line: string;
}

/** What stands for a picture or an icon among the drawn characters. */
const OBJECT = "\uFFFC";
const SPACES = /^[ \t\n\f\r]+$/;

const read = new Map<string, string>();
/** The characters a reference (`&copy;`) draws, as a browser reads it. */
function charactersOf(reference: string): string {
  let text = read.get(reference);
  if (text === undefined) {
    const [node] = parseFragment(reference).childNodes;
    text = node && "value" in node ? node.value : reference;
    if (read.size < 10_000) read.set(reference, text);
  }
  return text;
}

const REFERENCE = "&(?:#[xX]?[0-9a-fA-F]*|[A-Za-z0-9]*);?";
const COLLAPSED = new RegExp(`${REFERENCE}|[ \\t\\n\\f\\r]+|[^]`, "gu");
const WRITTEN = new RegExp(`${REFERENCE}|\\r\\n?|[^]`, "gu");

/** The units of a text without markup. */
function unitsOf(source: string, { asWritten, quote }: Manner): Unit[] {
  const units = (source.match(asWritten ? WRITTEN : COLLAPSED) ?? []).map(
    (each): Unit => {
      // In an attribute, only a reference with its `;` is one for Bascik.
      const text =
        each.length > 1 &&
        each.startsWith("&") &&
        (quote === undefined || each.endsWith(";"))
          ? charactersOf(each)
          : each;
      if (!asWritten && SPACES.test(text)) return { text: " ", source: each };
      return { text: text.replace(/\r\n?/g, "\n"), source: each };
    },
  );
  units.forEach((unit, at) => (unit.next = units[at + 1]));
  return units;
}

/** An element's content. */
function contentOf(
  source: Source,
  element: SourceElement,
  how: Manner,
): Content {
  return {
    runs: gapsOf(element).map(([from, to]) =>
      cutAtComments(source, from, to).flatMap((each) =>
        each.comment
          ? [{ text: "", source: each.source, markup: true as const }]
          : unitsOf(each.source, how),
      ),
    ),
    children: element.children.map((child) => ({
      element: child,
      content:
        source.typed.has(child.start) && !isComponent(child)
          ? contentOf(source, child, how)
          : null,
    })),
  };
}

const startsOf = (roots: SourceElement[]): number[] =>
  [...walk(roots)].filter(hasPlace).map((each) => each.start);

const DRAWN: Record<string, string> = { br: "\n", wbr: "" };

/** The tags of a child: its start and end tag, or one for all of it when it
 * is kept whole. */
function tagsOf(html: string, { element, content }: Child): Unit[] {
  const { start, startTagEnd, contentEnd, end } = element;
  const tag = (from: number, to: number, starts: number[], text = "") => ({
    text,
    source: html.slice(from, to),
    markup: true as const,
    starts,
  });
  // An empty link has its place among the words, as a picture has, and so has
  // what a script may fill.
  const staysEmpty = element.tag === "a" || isWhole(element);
  const drawn = content && staysEmpty && !hasWords(content);
  return content
    ? [
        tag(start, startTagEnd, [start], drawn ? OBJECT : ""),
        tag(contentEnd, end, []),
      ]
    : [tag(start, end, startsOf([element]), DRAWN[element.tag] ?? OBJECT)];
}

/** A content as one list, its children's tags among its text. */
function* flat(html: string, { runs, children }: Content): Generator<Unit> {
  yield* runs[0]!;
  for (const [at, child] of children.entries()) {
    const [open, close] = tagsOf(html, child);
    yield open!;
    if (child.content) yield* flat(html, child.content);
    if (close) yield close;
    yield* runs[at + 1]!;
  }
}

/** Take away the spaces a browser does not draw: one after another, and at
 * the two ends of the text and of its lines. */
function collapse(units: Iterable<Unit>): void {
  let space: Unit | null = null;
  let atStart = true;
  for (const unit of units) {
    if (unit.text === "") continue;
    if (unit.text === " ") {
      if (atStart || space) unit.text = "";
      else space = unit;
      continue;
    }
    atStart = unit.text === "\n";
    if (atStart && space) space.text = "";
    space = null;
  }
  if (space) space.text = "";
}

/** Take away a space left where a link or bold went, unless it is what keeps
 * two words apart. */
function dropSpare(units: Unit[]): void {
  for (const each of [units.toReversed(), units]) {
    let isApart = true;
    for (const unit of each) {
      if (unit.text === "") continue;
      if (unit.spare && isApart) unit.text = "";
      else isApart = /^\s$/.test(unit.text);
    }
  }
}

/** The words a person typed, as units still to be written. */
function typedUnits(text: string, { asWritten, quote }: Manner): Unit[] {
  let typed = text.replace(/\0/g, "").replace(/\r\n?/g, "\n");
  if (!asWritten) {
    typed = typed.replace(
      quote === undefined ? /[ \t\f]+/g : /[ \t\n\f]+/g,
      " ",
    );
  }
  return Array.from(typed, (each) => ({ text: each, source: "" }));
}

const NOT_ITS_WORDS =
  "These words are not the ones that were there. Select the element again.";

/** Where the element with a mark starts: null when the person's own change
 * took it out, -1 when there is none. */
export type StartOf = (at: string) => number | null;

/** All the text of some pieces. */
const allText = (pieces: Piece[]): string =>
  pieces
    .map((each) =>
      typeof each === "string" ? each : allText(each.pieces ?? []),
    )
    .join("");

/** The marks of what is kept whole in some pieces. */
const marksKept = (pieces: Piece[]): string[] =>
  pieces.flatMap((each) =>
    typeof each === "string"
      ? []
      : each.pieces
        ? marksKept(each.pieces)
        : [each.at],
  );

const textOf = (units: Unit[]): string =>
  units.map((unit) => unit.text).join("");

/** Text with no words beside it, with no more lines than were there before:
 * a browser leaves one where words were taken out. */
function withoutLeftLine(run: Unit[], was: Unit[]): Unit[] {
  let lines = was.filter(({ text }) => text === "\n").length;
  return run.filter(({ text }) => text !== "\n" || lines-- > 0);
}

/** `old` with new words. A child that is not in `pieces` is gone. */
function withPieces(
  old: Content,
  pieces: Piece[],
  startOf: StartOf,
  how: Manner,
): Content {
  const content: Content = { runs: [[]], children: [] };
  /** The old text where each new run is. */
  const were: Unit[][] = [];
  const places = new Map(
    old.children.map(({ element }, at) => [element.start, at]),
  );
  let last = -1;
  for (const [index, piece] of pieces.entries()) {
    const run = content.runs.at(-1)!;
    if (typeof piece === "string") {
      for (const unit of typedUnits(piece, how)) run.push(unit);
      continue;
    }
    const start = startOf(piece.at);
    // Its tag went when it was emptied; the page drawn before still has it.
    if (start === null && piece.pieces) {
      const typed = allText(piece.pieces);
      if (!/\S/.test(typed)) {
        // The space it left there is in the file, not on that page. A line in
        // it is the browser's.
        const now = textOf(old.runs[last + 1]!);
        const next = pieces[index + 1];
        const isKept =
          now.startsWith(`${textOf(run)} `) ||
          (typeof next === "string" && now.endsWith(` ${next}`));
        if (isKept || /[^\S\n]/.test(typed)) run.push(spareSpace());
        continue;
      }
    }
    const at = places.get(start ?? -1) ?? -1;
    const child = old.children[at];
    if (!child || at <= last || (piece.pieces && !child.content)) {
      throw new Error(NOT_ITS_WORDS);
    }
    were.push(old.runs.slice(last + 1, at + 1).flat());
    last = at;
    content.children.push(
      piece.pieces
        ? {
            element: child.element,
            content: withPieces(child.content!, piece.pieces, startOf, how),
          }
        : child,
    );
    content.runs.push([]);
  }
  if (hasText(content, [])) return content;
  were.push(old.runs.slice(last + 1).flat());
  const runs = content.runs.map((run, at) => withoutLeftLine(run, were[at]!));
  return { ...content, runs };
}

const spareSpace = (text = " "): Unit => ({ text, source: "", spare: true });

/** The first or the last thing a content draws. */
function endOf({ runs, children }: Content, side: "first" | "last"): string {
  const isFirst = side === "first";
  const find = (run: Unit[]) =>
    isFirst
      ? run.find(({ text }) => text !== "")
      : run.findLast(({ text }) => text !== "");
  for (let step = 0; step <= children.length; step++) {
    const at = isFirst ? step : children.length - step;
    const unit = find(runs[at]!);
    if (unit) return unit.text;
    const child = children[isFirst ? at : at - 1];
    if (!child) continue;
    const { element, content } = child;
    const text = content
      ? endOf(content, side)
      : (DRAWN[element.tag] ?? OBJECT);
    if (text !== "") return text;
  }
  return "";
}

/** `now` without the links, bolds and the like that have no words left. What
 * is around each is one text, with the space it held. One that had none
 * before stays, and so does what is whole or in `kept`. */
function pruned(
  now: Content,
  old: Content,
  kept: Set<SourceElement>,
  how: Manner,
): Content {
  const before = new Map(
    old.children.map((child) => [child.element, child.content]),
  );
  const content: Content = { runs: [[...now.runs[0]!]], children: [] };
  for (const [at, { element, content: words }] of now.children.entries()) {
    const was = before.get(element);
    const inner = words && was ? pruned(words, was, kept, how) : words;
    const run = now.runs[at + 1]!;
    if (
      !inner ||
      hasWords(inner) ||
      !hasWords(was!) ||
      kept.has(element) ||
      isWhole(element)
    ) {
      content.children.push({ element, content: inner });
      content.runs.push([...run]);
      continue;
    }
    const ends = [endOf(was!, "first"), endOf(was!, "last")];
    const last = content.runs.at(-1)!;
    if (how.asWritten && ends.includes("\n")) last.push(spareSpace("\n"));
    else if (
      ends.some((each) => /^\s/.test(each)) ||
      inner.runs.some((units) => /\s/.test(textOf(units)))
    ) {
      last.push(spareSpace());
    }
    for (const unit of run) last.push(unit);
  }
  return content;
}

/** The way to the link that holds all the words of a text, or to the only
 * empty link of a text without words (one with a picture had none to lose);
 * null when there is none. */
function onlyLink({ worded }: Source, text: Content): Child[] | null {
  const links: Child[][] = [];
  let hasOthers = false;
  const look = ({ runs, children }: Content, way: Child[]): void => {
    hasOthers ||= runs.some((run) => run.some(isWord));
    for (const child of children) {
      if (hasOthers) return;
      if (!child.content) hasOthers = worded.has(child.element.start);
      else if (child.element.tag === "a") links.push([...way, child]);
      else look(child.content, [...way, child]);
    }
  };
  look(text, []);
  if (hasOthers) return null;
  const full = links.filter((way) => worded.has(way.at(-1)!.element.start));
  const [link, ...more] =
    full.length > 0
      ? full
      : links.filter((way) => !hasWords(way.at(-1)!.content!));
  return link && more.length === 0 ? link : null;
}

const isWord = ({ text }: Unit): boolean => /\S/.test(text);

/** Put the words written around the only link of a text into it: `way` leads
 * there in `old`, the text before. A space typed before or after them stays on
 * that side of the link. Words typed on the far side of a picture, a component
 * or a line break move into the link too, which stays where it was; one space
 * stands between them and the words from the other side. */
function putInLink(text: Content, old: Content, way: Child[]): void {
  /** The runs in order: a stretch is those with no picture between them. */
  const stretches: Unit[][][] = [[]];
  let inLink = text.runs;
  const read = (
    { runs, children }: Content,
    was: Content,
    [next, ...rest]: Child[],
  ) => {
    let at = children.findIndex(({ element }) => element === next?.element);
    if (next && at === -1) {
      // It was left out of the new words: back to where it was, after the
      // space before it. First, when what was before it is gone too.
      at = children.filter(
        ({ element }) => element.start < next.element.start,
      ).length;
      const place = was.children.indexOf(next);
      const space = at === 0 && place > 0 ? "" : textOf(was.runs[place]!);
      const run = runs[at]!;
      runs.splice(at, 1, run.slice(0, space.length), run.slice(space.length));
      const none: Content = { runs: [[]], children: [] };
      children.splice(at, 0, { element: next.element, content: none });
    }
    if (!next) inLink = runs;
    for (const [index, run] of runs.entries()) {
      stretches.at(-1)!.push(run);
      if (index === at) read(children[index]!.content!, next!.content!, rest);
      else if (index < children.length) stretches.push([]);
    }
  };
  read(text, old, way);

  const add = (run: Unit[], units: Unit[]) => {
    for (const unit of units) run.push(unit);
  };
  const first = inLink[0]!;
  const last = inLink.at(-1)!;
  const linkAt = stretches.findIndex((stretch) => stretch.includes(first));
  const typed = stretches.map((stretch) => {
    const units = stretch.flat();
    if (!units.some(isWord)) return null;
    for (const run of stretch) run.length = 0;
    const from = units.findIndex(isWord);
    const to = units.findLastIndex(isWord) + 1;
    return [units.slice(0, from), units.slice(from, to), units.slice(to)];
  });
  for (const [index, found] of typed.entries()) {
    if (!found) continue;
    const [before, words, after] = found as [Unit[], Unit[], Unit[]];
    const stretch = stretches[index]!;
    const run = index <= linkAt ? first : last;
    add(stretch[0]!, before);
    if (run.some(isWord)) run.push({ text: " ", source: "" });
    add(run, words);
    add(stretch.at(-1)!, after);
  }
}

/** Whether there are words to type over in what `way` leads to: not those of
 * what is kept whole, such as a component's. */
function hasText(
  { runs, children }: Content,
  [next, ...rest]: Child[],
): boolean {
  if (next) {
    const child = children.find((each) => each.element === next.element);
    return child?.content ? hasText(child.content, rest) : false;
  }
  return (
    runs.some((run) => run.some(isWord)) ||
    children.some(({ content }) => content && hasText(content, []))
  );
}

/** A content with other words in the part that `way` leads to. */
function withPart(
  { runs, children }: Content,
  [next, ...rest]: SourceElement[],
  part: Content,
): Content {
  if (!next) return part;
  return {
    runs,
    children: children.map((child) =>
      child.element === next
        ? { element: next, content: withPart(child.content!, rest, part) }
        : child,
    ),
  };
}

/** Whether anything is left to read or see, or that a script may look for. */
const hasWords = ({ runs, children }: Content): boolean =>
  runs.some((run) => run.some(isWord)) ||
  children.some(({ element, content }) =>
    content ? hasWords(content) || isWhole(element) : !(element.tag in DRAWN),
  );

/** Typed text as it is written in the file. */
function written(text: string, { asWritten, quote, line }: Manner): string {
  // `<` in a prop too: Bascik looks for its scripts in a page's whole text.
  const safe = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/\u00a0/g, "&nbsp;");
  if (quote !== undefined) {
    return safe.replaceAll(quote, quote === '"' ? "&quot;" : "&#39;");
  }
  return safe
    .replace(/>/g, "&gt;")
    .replace(/\n/g, () => (asWritten ? line : "<br />"));
}

/** A stretch of text with new words: what is the same at its beginning and
 * its end keeps its source, and so do the comments between. */
function align(old: Unit[], text: string, how: Manner): Unit[] {
  // What draws nothing at the two ends is the formatter's.
  let first = old.findIndex((unit) => unit.text !== "");
  if (first === -1) first = old.length;
  let last = old.findLastIndex((unit) => unit.text !== "") + 1;
  if (last === 0) last = old.length;
  let from = first;
  let start = 0;
  for (let at = first; at < last; at++) {
    const { text: drawn } = old[at]!;
    if (!text.startsWith(drawn, start)) break;
    start += drawn.length;
    if (drawn !== "") from = at + 1;
  }
  let to = last;
  let end = text.length;
  for (let at = last - 1; at >= from; at--) {
    const { text: drawn } = old[at]!;
    if (end - drawn.length < start || !text.endsWith(drawn, end)) break;
    end -= drawn.length;
    if (drawn !== "") to = at;
  }
  const typed = text.slice(start, end);
  const breaks = how.asWritten ? [] : (typed.match(/\n/g) ?? []);
  // A space that was not drawn and now is stays as it was written.
  const same =
    !how.asWritten &&
    typed === " " &&
    old
      .slice(Math.max(0, from - 1), to)
      .find(({ source }) => SPACES.test(source));
  const now: Unit = {
    text: typed,
    source: same ? same.source : written(typed, how),
    starts: breaks.map(() => null),
  };
  // Typed where the first letter it takes the place of was.
  const gone = old.slice(from, to);
  const place = Math.max(
    0,
    gone.findIndex((unit) => unit.text !== ""),
  );
  const comments = (units: Unit[]) => units.filter((unit) => unit.markup);
  return [
    ...old.slice(0, from),
    ...comments(gone.slice(0, place)),
    ...(typed === "" ? [] : [now]),
    ...comments(gone.slice(place)),
    ...old.slice(to),
  ];
}

/** The new content, as one list of what is kept and what is typed. */
function* merged(
  html: string,
  old: Content,
  now: Content,
  how: Manner,
): Generator<Unit> {
  /** The old run the next stretch of text begins with. */
  let from = 0;
  for (const [index, run] of now.runs.entries()) {
    const child = now.children[index];
    let to = from;
    while (child && old.children[to]!.element !== child.element) to++;
    yield* align(
      old.runs.slice(from, child ? to + 1 : undefined).flat(),
      run.map((unit) => unit.text).join(""),
      how,
    );
    if (!child) return;
    const [open, close] = tagsOf(html, child);
    yield open!;
    if (child.content) {
      yield* merged(html, old.children[to]!.content!, child.content, how);
    }
    if (close) yield close;
    from = to + 1;
  }
}

/** A list as it is written. What is kept beside something new is looked at
 * again: a space that was not drawn stays only where it still is not, and an
 * `&` or `<` that was only that does not begin something with what follows. */
function sourceOf(units: Unit[], how: Manner): Unit[] {
  /** Whether nothing is drawn after a unit on its line. */
  const endsLine: boolean[] = [];
  let ends = true;
  for (let at = units.length - 1; at >= 0; at--) {
    endsLine[at] = ends;
    if (units[at]!.text !== "") ends = units[at]!.text.startsWith("\n");
  }
  let before = "\n";
  const kept = units.filter(({ text, markup }, at) => {
    if (text !== "") before = text.at(-1)!;
    return (
      text !== "" ||
      markup ||
      how.asWritten ||
      before === "\n" ||
      before === " " ||
      endsLine[at]
    );
  });
  return kept.map((unit, at) => {
    const after = kept[at + 1];
    const joined = after && !after.markup && after !== unit.next;
    return joined && /^(<|&[^;]*)$/.test(unit.source)
      ? { ...unit, source: written(unit.text, how) }
      : unit;
  });
}

export interface NewWords {
  pieces: Piece[];
  /** The prop of a component's tag they are the value of. */
  prop?: string;
  /** Every space is drawn as written: a `pre`, or a style that says so. */
  asWritten?: boolean;
  /** The words the file may have: the ones typed over, and the ones the page
   * was drawn with, when those were undone since. A page drawn before the
   * person's own last change can show older ones, and new ones made from
   * those would take that change back: see `from`. */
  was?: string[];
  /** The words typed over. When the text has others now, what was typed is put
   * into those, if the other change was in another place of the text; else it
   * is refused. */
  from?: Piece[];
}

/** What to write over the words a text has now (`old`), and how to find the
 * elements it names. */
function piecesFor(
  { pieces, was, from }: NewWords,
  old: Content,
  startOf: StartOf,
): { pieces: Piece[]; startOf: StartOf } {
  const letters = (text: string) =>
    text.replaceAll(OBJECT, "").replace(/\s+/g, "");
  // The page says what it keeps whole: a script of its own may write there.
  const kept = new Set(marksKept(from ?? pieces).map(startOf));
  const inFile = piecesOf(old, kept);
  const now = letters(allText(inFile));
  if (!was || was.some((each) => letters(each) === now))
    return { pieces, startOf };
  const both =
    from &&
    bothChanges([
      [...tokensOf(from, startOf)],
      [...tokensOf(pieces, startOf)],
      [...tokensOf(inFile, Number)],
    ]);
  if (!both)
    throw new Error(
      "These words had changed since the page was drawn, so yours were not saved over them.",
    );
  return { pieces: both, startOf: Number };
}

/** A content as pieces, each element named by where it starts. Those that
 * start in `kept` are whole, without their words. */
const piecesOf = (
  { runs, children }: Content,
  kept: Set<number | null>,
): Piece[] =>
  runs.flatMap((run, index): Piece[] => {
    const child = children[index];
    if (!child) return [textOf(run)];
    const at = String(child.element.start);
    const { content, element } = child;
    return [
      textOf(run),
      content && !kept.has(element.start)
        ? { at, pieces: piecesOf(content, kept) }
        : { at },
    ];
  });

/** Pieces as one list: each letter, and `<12>`, `</12>` and `<12/>` for an
 * element that starts at 12 now (or its mark, when it is gone). */
function* tokensOf(pieces: Piece[], startOf: StartOf): Generator<string> {
  for (const piece of pieces) {
    if (typeof piece === "string") {
      yield* piece;
      continue;
    }
    const name = startOf(piece.at) ?? piece.at;
    if (!piece.pieces) yield `<${name}/>`;
    else {
      yield `<${name}>`;
      yield* tokensOf(piece.pieces, startOf);
      yield `</${name}>`;
    }
  }
}

/** One list changed in two ways, with both changes: null when they touch.
 * O(length). */
function joined(
  from: string[],
  one: string[],
  other: string[],
): string[] | null {
  /** The stretch of `from` that is another one in `to`. */
  const changed = (to: string[]) => {
    const most = Math.min(from.length, to.length);
    let start = 0;
    while (start < most && from[start] === to[start]) start++;
    let same = 0;
    while (same < most - start && from.at(-1 - same) === to.at(-1 - same))
      same++;
    const now = to.slice(start, to.length - same);
    return { start, end: from.length - same, now };
  };
  if (from.join("") === one.join("")) return other;
  if (from.join("") === other.join("")) return one;
  const [first, last] = [changed(one), changed(other)].sort(
    (a, b) => a.start - b.start,
  ) as [ReturnType<typeof changed>, ReturnType<typeof changed>];
  return first.end >= last.start
    ? null
    : [
        ...from.slice(0, first.start),
        ...first.now,
        ...from.slice(first.end, last.start),
        ...last.now,
        ...from.slice(last.end),
      ];
}

/** The pieces that two changes of a text make together: null when they touch.
 * Each stretch of text is looked at by itself, unless an element went. */
function bothChanges(lists: [string[], string[], string[]]): Piece[] | null {
  const isTag = (token: string) => token.length > 2;
  const tags = lists.map((list) => list.filter(isTag));
  const isSame = tags.every((each) => each.join() === tags[0]!.join());
  const stretches = lists.map((list) => {
    if (!isSame) return [list];
    const runs: string[][] = [[]];
    for (const token of list)
      if (isTag(token)) runs.push([]);
      else runs.at(-1)!.push(token);
    return runs;
  }) as [string[][], string[][], string[][]];
  const all: Piece[] = [];
  /** The elements it is in now, the innermost last. */
  const open = [{ name: "", pieces: all }];
  for (const [index, from] of stretches[0].entries()) {
    const run = joined(from, stretches[1][index]!, stretches[2][index]!);
    if (!run) return null;
    const tag = isSame ? tags[0]![index] : undefined;
    for (const token of tag === undefined ? run : [...run, tag]) {
      const { name, pieces } = open.at(-1)!;
      const [, end, at, whole] = /^<(\/?)(.+?)(\/?)>$/.exec(token) ?? [];
      if (at === undefined) pieces.push(token);
      else if (whole) pieces.push({ at });
      else if (!end) {
        const inside: Piece[] = [];
        pieces.push({ at, pieces: inside });
        open.push({ name: at, pieces: inside });
      } else if (at === name) open.pop();
      else return null;
    }
  }
  return open.length === 1 ? all : null;
}

export interface WrittenWords {
  html: string;
  /** The element whose content was written: the one asked for, or the
   * sentence it is a part of. */
  element: SourceElement;
  /** Where the one asked for starts now: null when it went with its last
   * word. */
  start: number | null;
  /** Where each marked element now in what was written started, in order;
   * null for one that is new. */
  starts: (number | null)[];
}

/** A text and the parts of it down to an element, the outermost first. */
function wayTo({ typed }: Source, element: SourceElement): SourceElement[] {
  const way = [element];
  for (
    let { tag, parent } = element;
    PHRASE.has(tag) && parent && typed.has(parent.start);
    { tag, parent } = parent
  ) {
    way.push(parent);
  }
  return way.reverse();
}

/** Why an element has no words to type over. */
function refusal(source: Source, element: SourceElement): string {
  const { tag, start, closed } = element;
  if (source.isFilled(element)) {
    return "These words are written somewhere else: where this component is used. Change them there.";
  }
  if (CLOSED.has(tag)) return `What a <${tag}> holds is changed in the source.`;
  if (!source.worded.has(start)) {
    const none = `There are no words in this <${tag}> to type over.`;
    return closed === "self"
      ? none
      : `${none} Write the first ones in the source.`;
  }
  return "This holds more than words. Change its parts one at a time, or use the source.";
}

/** The file with new words in the element that starts at `start`. O(length). */
export function setWords(
  html: string,
  kind: "page" | "component",
  start: number,
  words: NewWords,
  startOf: StartOf,
): WrittenWords {
  const source = readSource(html, kind);
  if (words.prop !== undefined) return setProp(source, start, words);
  const asked = source.typed.get(start);
  if (!asked) {
    const element = elementAt(html, start);
    needsExtent(element, "type in");
    throw new Error(refusal(source, element));
  }
  // A part of a sentence is written with the sentence around it, which says
  // what spaces are drawn and what is left when the part is emptied.
  const [element, ...way] = wayTo(source, asked) as [
    SourceElement,
    ...SourceElement[],
  ];
  const how: Manner = {
    asWritten: words.asWritten || isInPre(element),
    line: html.includes("\r\n") ? "\r\n" : "\n",
  };
  const readContent = (): Content => {
    const content = contentOf(source, element, how);
    // A browser does not draw a line break right after <pre>.
    const [line] = content.runs[0]!;
    if (element.tag === "pre" && line?.text === "\n") line.text = "";
    return content;
  };
  const old = readContent();
  if (!how.asWritten) collapse(flat(html, old));
  const part = way.reduce(
    ({ children }, next) =>
      children.find((child) => child.element === next)!.content!,
    old,
  );
  const { pieces, ...found } = piecesFor(words, part, startOf);
  const typed = withPieces(part, pieces, found.startOf, how);
  // Around it as it is written: a space not drawn before can be drawn now.
  let now = way.length > 0 ? withPart(readContent(), way, typed) : typed;
  const link = onlyLink(source, old);
  const staysLink = link !== null && !hasText(now, link);
  now = pruned(
    now,
    old,
    new Set(staysLink ? link.map((each) => each.element) : []),
    how,
  );
  if (staysLink) putInLink(now, old, link);
  dropSpare([...flat(html, now)]);
  if (!how.asWritten) collapse(flat(html, now));
  const units =
    staysLink || hasWords(now)
      ? [...merged(html, old, now, how)]
      : old.runs.flat().filter((unit) => unit.markup);
  const written = sourceOf(units, how);
  const [first] = units;
  if (element.tag === "pre" && !first?.markup && first?.text[0] === "\n") {
    written.unshift({ text: "", source: how.line });
  }
  const at = written.findIndex((unit) => unit.starts?.[0] === start);
  const sourceTo = (end?: number) =>
    written
      .slice(0, end)
      .map((unit) => unit.source)
      .join("");
  return {
    html:
      html.slice(0, element.startTagEnd) +
      sourceTo() +
      html.slice(element.contentEnd),
    element,
    start:
      way.length === 0
        ? start
        : at === -1
          ? null
          : element.startTagEnd + sourceTo(at).length,
    starts: units.flatMap((unit) => unit.starts ?? []),
  };
}

const isInPre = (element: SourceElement | null): boolean =>
  element !== null && (element.tag === "pre" || isInPre(element.parent));

/** A prop's words, on the component's tag that starts at `start`. */
function setProp(
  { html }: Source,
  start: number,
  words: NewWords,
): WrittenWords {
  const { prop, asWritten = false } = words;
  const element = elementAt(html, start);
  if (
    !isComponent(element) ||
    !words.pieces.every((each) => typeof each === "string")
  ) {
    throw new Error("A prop holds text only, on a component's tag.");
  }
  const name = PROP + prop;
  const attribute = element.attributes.find((each) => each.name === name);
  const raw = attribute ? html.slice(attribute.start, attribute.end) : "";
  const opening = /^[^=]*=\s*(["']?)/.exec(raw);
  const quote = opening?.[1] || '"';
  const how: Manner = { asWritten, quote, line: "\n" };
  const old = opening
    ? unitsOf(raw.slice(opening[0].length, opening[1] ? -1 : undefined), how)
    : [];
  if (!asWritten) collapse(old);
  // Without the prop, what is drawn is the component's own.
  const { pieces } = attribute
    ? piecesFor(words, { runs: [old], children: [] }, Number)
    : words;
  let now = typedUnits(allText(pieces), how);
  if (!now.some(isWord)) now = withoutLeftLine(now, old);
  if (!asWritten) collapse(now);
  const text = textOf(now);
  const starts = startsOf(element.children);
  if (opening && textOf(old) === text) {
    return { html, element, start, starts };
  }
  const value =
    text === ""
      ? ""
      : sourceOf(align(old, text, how), how)
          .map((unit) => unit.source)
          .join("");
  return {
    html:
      attribute && opening?.[1]
        ? html.slice(0, attribute.start) +
          opening[0] +
          value +
          html.slice(attribute.end - 1)
        : setAttribute(html, element, name, text),
    element,
    start,
    starts,
  };
}
