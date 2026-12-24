/**
 * The words of a file's elements: which can be typed over on the page, and
 * writing new ones into the author's file. Pure: text in, text out.
 *
 * Which elements have words a person can type over (`wordsIn`):
 * - An element with text of its own, holding besides it only what a sentence
 *   holds: links, bold and the like, line breaks, pictures, icons and
 *   component tags. A picture, an icon or a component's tag is kept whole.
 *   (Not a `<button>`: it is a control, with words of its own. A text with
 *   one in it is changed in the source.)
 * - A heading, paragraph, list item, quote, caption or component's tag
 *   without words of its own, empty or holding only those parts of a
 *   sentence, so one whose words were taken out can be given new ones.
 * - In a component's file, an element that shows a prop, or what is written
 *   between the component's tags: its words are in the tag that uses it.
 *
 * What is written (`setWords`):
 * - Only what changed. The rest keeps its exact source: a `&copy;`, a line
 *   break and indent a formatter put there, a comment.
 * - Typed text is text: `<`, `&` and a prop's quotes are written so they are
 *   never read as markup. A typed line break is a `<br />`; in a prop, which
 *   holds text only, a space.
 * - White space is one space, and none at the two ends, as a browser shows
 *   it. `asWritten` keeps every space, for a text drawn that way (a `pre`).
 * - A text with no words left is empty. A link or bold with none left in a
 *   sentence goes, with its tag. A component's tag stays, with its props.
 */
import { parseFragment } from "parse5";
import { placed } from "./own-changes.ts";
import {
  elementAt,
  parseSource,
  setAttribute,
  UNMARKED,
  walk,
  type SourceElement,
} from "./source.ts";

export type Words =
  /** Its own words. `children`: the marks of the elements among them, in
   * order; one that is not itself "words" is kept whole. */
  | { kind: "words"; children: string[] }
  /** The words of this prop on the tag that uses the component. */
  | { kind: "prop"; name: string }
  /** What is written between the tags that use the component. */
  | { kind: "slot" }
  /** A component's tag: the props written on it, and the elements among the
   * words between its tags (null when what is there is not a text). */
  | { kind: "tag"; props: string[]; children: string[] | null };

/** New words, in order: text, and the elements kept among it, by their marks.
 * One with `pieces` gets new words too; one without stays as it is. */
export type Piece = string | { at: string; pieces?: Piece[] };

/** The words as the canvas sent them, checked. */
export function readPieces(value: unknown): Piece[] {
  if (!Array.isArray(value)) throw new Error("Those are not words.");
  return value.map((piece) => {
    if (typeof piece === "string") return piece;
    if (typeof piece?.at !== "string") throw new Error("Those are not words.");
    return piece.pieces === undefined
      ? { at: piece.at }
      : { at: piece.at, pieces: readPieces(piece.pieces) };
  });
}

const names = (list: string) => new Set(list.split(" "));
/** Elements that are part of a sentence, with words of their own. */
const PHRASE = names(
  "a abbr b bdi bdo cite code data del dfn em i ins kbd label mark q s samp small span strong sub sup time u var",
);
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

const has = (element: SourceElement, name: string): boolean =>
  element.attributes.some((each) => each.name === name);
const isComponent = (element: SourceElement): boolean =>
  element.tag.includes("-");
const propOf = (element: SourceElement): string | undefined =>
  element.attributes
    .find((each) => each.name.startsWith(PROP) && each.value === "")
    ?.name.slice(PROP.length);

/** A file as its words are read. */
interface Source {
  html: string;
  /** Where each comment ends, by where it starts. */
  comments: Map<number, number>;
  /** Every element whose words can be typed over (for a component's tag, the
   * words between its tags), by where it starts. */
  typed: Map<number, SourceElement>;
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
  /** What it shows is written on, or between, the tags that use it. */
  const isFilled = (element: SourceElement) =>
    kind === "component" &&
    (propOf(element) !== undefined || isDefaultSlot(element));
  /** `fit`: it holds only what a sentence holds. `own`: it has text of its
   * own. `part`: it is typed over as a part of the sentence it is in, unless
   * it is empty: that is an icon, kept whole. */
  const seen = new Map<
    SourceElement,
    { fit: boolean; own: boolean; part: boolean }
  >();
  const fits = (child: SourceElement) =>
    !has(child, SLOT) &&
    ((child.closed !== "open" &&
      (WHOLE.has(child.tag) || isComponent(child))) ||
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
    });
  };
  roots.forEach(look);

  const typed = new Map<number, SourceElement>();
  const add = (element: SourceElement): void => {
    if (typed.has(element.start)) return;
    typed.set(element.start, element);
    element.children.filter((child) => seen.get(child)?.part).forEach(add);
  };
  for (const [element, { fit, own }] of seen) {
    if (!fit || UNMARKED.has(element.tag) || isFilled(element)) continue;
    if (own || TEXTS.has(element.tag) || isComponent(element)) add(element);
  }
  return { html, comments, typed };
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
  const { typed } = readSource(html, kind);
  const all = placed(html);
  const marks = new Map(
    all.map(({ element, place }) => [element.start, `${file}:${place}`]),
  );
  const words: Record<string, Words> = {};
  for (const { element } of all) {
    const at = marks.get(element.start)!;
    const children = typed.has(element.start)
      ? element.children.map((child) => marks.get(child.start)!)
      : null;
    if (isComponent(element)) {
      const props = element.attributes
        .filter((each) => each.name.startsWith(PROP))
        .map((each) => each.name.slice(PROP.length));
      words[at] = { kind: "tag", props, children };
    } else if (children) {
      words[at] = { kind: "words", children };
    } else if (kind === "component" && element.closed === "tag") {
      const name = propOf(element);
      if (name !== undefined) words[at] = { kind: "prop", name };
      else if (showsSlot(html, element)) words[at] = { kind: "slot" };
    }
  }
  return words;
}

/** Whether all an element of a component shows is what is written between the
 * tags that use it. A component's root stays; any other slot is replaced, so
 * the element around it is the one drawn. */
function showsSlot(html: string, element: SourceElement): boolean {
  if (isDefaultSlot(element)) return element.parent === null;
  return (
    element.children.length === 1 &&
    isDefaultSlot(element.children[0]!) &&
    gapsOf(element).every(([from, to]) => html.slice(from, to).trim() === "")
  );
}
const isDefaultSlot = (element: SourceElement): boolean =>
  element.attributes.some((each) => each.name === SLOT && each.value === "");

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

const EMPTY: Content = { runs: [[]], children: [] };

/** An element's content; `emptied`, a child of it, is taken to have none. */
function contentOf(
  source: Source,
  element: SourceElement,
  how: Manner,
  emptied?: SourceElement,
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
        child === emptied
          ? EMPTY
          : source.typed.has(child.start) && !isComponent(child)
            ? contentOf(source, child, how)
            : null,
    })),
  };
}

const startsOf = (roots: SourceElement[]): number[] =>
  [...walk(roots)]
    .filter((each) => !UNMARKED.has(each.tag))
    .map((each) => each.start);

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
  return content
    ? [tag(start, startTagEnd, [start]), tag(contentEnd, end, [])]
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

/** Whether a piece has nothing to read in it. */
const isBlank = (piece: Piece): boolean =>
  typeof piece === "string"
    ? !/\S/.test(piece)
    : (piece.pieces?.every(isBlank) ?? false);

/** `old` with new words. A child that is not in `pieces` is gone. */
function withPieces(
  old: Content,
  pieces: Piece[],
  startOf: StartOf,
  how: Manner,
): Content {
  const content: Content = { runs: [[]], children: [] };
  const places = new Map(
    old.children.map(({ element }, at) => [element.start, at]),
  );
  let last = -1;
  for (const piece of pieces) {
    if (typeof piece === "string") {
      for (const unit of typedUnits(piece, how))
        content.runs.at(-1)!.push(unit);
      continue;
    }
    const start = startOf(piece.at);
    // Its tag went when it was emptied; the page drawn before still has it.
    if (start === null && piece.pieces?.every(isBlank)) continue;
    const at = places.get(start ?? -1) ?? -1;
    const child = old.children[at];
    if (!child || at <= last || (piece.pieces && !child.content)) {
      throw new Error(NOT_ITS_WORDS);
    }
    last = at;
    if (!piece.pieces) {
      content.children.push(child);
    } else {
      const inner = withPieces(child.content!, piece.pieces, startOf, how);
      // No words left in it: it goes, and what is around it is one text.
      if (!hasWords(inner)) continue;
      content.children.push({ element: child.element, content: inner });
    }
    content.runs.push([]);
  }
  return content;
}

/** Whether anything is left to read or see. The line a browser leaves in an
 * emptied text is nothing. */
const hasWords = ({ runs, children }: Content): boolean =>
  runs.some((run) => run.some(({ text }) => /\S/.test(text))) ||
  children.some(({ element, content }) =>
    content ? hasWords(content) : !(element.tag in DRAWN),
  );

/** A content without the child that starts at `start`. */
function without({ runs, children }: Content, start: number): Content {
  const at = children.findIndex((each) => each.element.start === start);
  const copy = runs.map((run) => run.map((unit) => ({ ...unit })));
  copy.splice(at, 2, [...copy[at]!, ...copy[at + 1]!]);
  return { runs: copy, children: children.toSpliced(at, 1) };
}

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
  const now: Unit = {
    text: typed,
    source: written(typed, how),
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

/** The source of a list. What is kept beside something new is looked at
 * again: a space that was not drawn stays only where it still is not, and an
 * `&` or `<` that was only that does not begin something with what follows. */
function sourceOf(units: Unit[], how: Manner): string {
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
  return kept
    .map((unit, at) => {
      const after = kept[at + 1];
      const joined = after && !after.markup && after !== unit.next;
      return joined && /^(<|&[^;]*)$/.test(unit.source)
        ? written(unit.text, how)
        : unit.source;
    })
    .join("");
}

export interface NewWords {
  pieces: Piece[];
  /** The prop of a component's tag they are the value of. */
  prop?: string;
  /** Every space is drawn as written: a `pre`, or a style that says so. */
  asWritten?: boolean;
}

export interface WrittenWords {
  html: string;
  /** The element whose content was written. */
  element: SourceElement;
  /** Whether that is the sentence around the one asked for, which had no
   * words left and is gone. */
  gone: boolean;
  /** Where each marked element now in it started, in order; null for one
   * that is new. */
  starts: (number | null)[];
}

/** The sentence a link, bold or the like is a part of. */
function sentenceOf(
  { typed }: Source,
  { tag, parent }: SourceElement,
): SourceElement | null {
  return PHRASE.has(tag) && parent && typed.has(parent.start) ? parent : null;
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
  let element = source.typed.get(start);
  if (!element) {
    throw new Error(
      "This holds more than words, or its words are written somewhere else. Change its parts one at a time, or use the source.",
    );
  }
  const how: Manner = {
    asWritten: words.asWritten || isInPre(element),
    line: html.includes("\r\n") ? "\r\n" : "\n",
  };
  const readOld = (from: SourceElement): Content => {
    const content = contentOf(source, from, how);
    // A browser does not draw a line break right after <pre>.
    const [first] = content.runs[0]!;
    if (from.tag === "pre" && first?.text === "\n") first.text = "";
    if (!how.asWritten) collapse(flat(html, content));
    return content;
  };
  let old = readOld(element);
  let now = withPieces(old, words.pieces, startOf, how);
  // Nothing left of a part of a sentence: the sentence is written without it.
  // The outermost such part is found first, so what is around is read once.
  if (!hasWords(now)) {
    let part = element;
    let around = sentenceOf(source, part);
    while (around && !hasWords(contentOf(source, around, how, part))) {
      part = around;
      around = sentenceOf(source, part);
    }
    if (around || part !== element) {
      element = around ?? part;
      old = readOld(element);
      now = around ? without(old, part.start) : EMPTY;
    }
  }
  if (!how.asWritten) collapse(flat(html, now));
  const units = hasWords(now)
    ? [...merged(html, old, now, how)]
    : old.runs.flat().filter((unit) => unit.markup);
  let content = sourceOf(units, how);
  const [first] = units;
  if (element.tag === "pre" && !first?.markup && first?.text[0] === "\n") {
    content = how.line + content;
  }
  return {
    html:
      html.slice(0, element.startTagEnd) +
      content +
      html.slice(element.contentEnd),
    element,
    gone: element.start !== start,
    starts: units.flatMap((unit) => unit.starts ?? []),
  };
}

const isInPre = (element: SourceElement | null): boolean =>
  element !== null && (element.tag === "pre" || isInPre(element.parent));

/** A prop's words, on the component's tag that starts at `start`. */
function setProp(
  { html }: Source,
  start: number,
  { prop, pieces, asWritten = false }: NewWords,
): WrittenWords {
  const element = elementAt(html, start);
  if (
    !isComponent(element) ||
    !pieces.every((each) => typeof each === "string")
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
  const now = typedUnits(pieces.join(""), how);
  if (!asWritten) {
    collapse(old);
    collapse(now);
  }
  const textOf = (units: Unit[]) => units.map((unit) => unit.text).join("");
  const text = textOf(now);
  const starts = startsOf(element.children);
  if (opening && textOf(old) === text) {
    return { html, element, gone: false, starts };
  }
  const value = text === "" ? "" : sourceOf(align(old, text, how), how);
  return {
    html:
      attribute && opening?.[1]
        ? html.slice(0, attribute.start) +
          opening[0] +
          value +
          html.slice(attribute.end - 1)
        : setAttribute(html, element, name, text),
    element,
    gone: false,
    starts,
  };
}
