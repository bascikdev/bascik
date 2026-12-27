/**
 * A page's or a component's HTML as the studio edits it: the elements with
 * where each sits in the text, so a change is made to the author's own file
 * at the exact place, and everything else in the file stays byte for byte.
 *
 * The text is read with parse5's tokenizer, not its tree builder: the tree
 * builder follows the browser's rules, under which `<book-card />` is an
 * open tag that swallows what follows it. Bascik reads a self-closed tag as
 * closed, and so does this.
 */
import { createHash } from "node:crypto";
import { Tokenizer, TokenizerMode, type Token } from "parse5";

export interface SourceAttribute {
  name: string;
  value: string;
  /** Whether it is written with a value, an empty one too: `alt=""`, not
   * `alt`. To Bascik only a prop or slot without one is a place to fill. */
  hasValue: boolean;
  /** Where the whole attribute is, name through closing quote. */
  start: number;
  end: number;
}

export interface SourceElement {
  tag: string;
  /** The `<` of the start tag. */
  start: number;
  /** Just after the start tag's `>`. */
  startTagEnd: number;
  /** Just after the end tag, or after the start tag when there is none. */
  end: number;
  /** Where the content ends: the end tag's `<`. */
  contentEnd: number;
  attributes: SourceAttribute[];
  children: SourceElement[];
  parent: SourceElement | null;
  /** True when the content holds text other than white space. */
  hasText: boolean;
  /**
   * How it was closed: by its own end tag, by `/>` or by being an element
   * that has no end tag, or never (`open`: a `<p>` or `<li>` left for the
   * browser to close). The extent of an open element is not known here.
   */
  closed: "tag" | "self" | "open";
}

/** Elements that never have content or an end tag. */
const VOID = new Set(
  "area base br col embed hr img input link meta source track wbr".split(" "),
);

/** Elements whose content is text for the tokenizer, and how it reads it. */
const TEXT_MODES: Record<
  string,
  (typeof TokenizerMode)[keyof typeof TokenizerMode]
> = {
  script: TokenizerMode.SCRIPT_DATA,
  style: TokenizerMode.RAWTEXT,
  xmp: TokenizerMode.RAWTEXT,
  iframe: TokenizerMode.RAWTEXT,
  noembed: TokenizerMode.RAWTEXT,
  noframes: TokenizerMode.RAWTEXT,
  textarea: TokenizerMode.RCDATA,
  title: TokenizerMode.RCDATA,
  plaintext: TokenizerMode.PLAINTEXT,
};

const EQUALS = /[ \t\n\f\r]*=/y;

/**
 * The top-level elements of `html`, each with its descendants. O(length).
 * `onComment` hears where each comment starts and ends.
 */
export function parseSource(
  html: string,
  onComment: (start: number, end: number) => void = () => {},
): SourceElement[] {
  const roots: SourceElement[] = [];
  const open: SourceElement[] = [];
  const close = (element: SourceElement, at: number, endsAt: number) => {
    element.contentEnd = at;
    element.end = endsAt;
  };
  const sawText = () => {
    const parent = open.at(-1);
    if (parent) parent.hasText = true;
  };
  const tokenizer: Tokenizer = new Tokenizer(
    { sourceCodeLocationInfo: true },
    {
      onStartTag(token: Token.TagToken) {
        const location = token.location!;
        const parent = open.at(-1) ?? null;
        const isClosed = token.selfClosing || VOID.has(token.tagName);
        const element: SourceElement = {
          tag: token.tagName,
          start: location.startOffset,
          startTagEnd: location.endOffset,
          end: location.endOffset,
          contentEnd: location.endOffset,
          attributes: token.attrs.map(({ name, value }) => {
            const { startOffset: start, endOffset } = location.attrs![name]!;
            EQUALS.lastIndex = start + name.length;
            const hasValue = EQUALS.test(html);
            // The tokenizer leaves the `=` out of an attribute like `alt=>`.
            const end = Math.max(endOffset, hasValue ? EQUALS.lastIndex : 0);
            return { name, value, hasValue, start, end };
          }),
          children: [],
          parent,
          hasText: false,
          closed: isClosed ? "self" : "open",
        };
        (parent ? parent.children : roots).push(element);
        if (isClosed) return;
        open.push(element);
        const mode = TEXT_MODES[token.tagName];
        if (mode !== undefined) tokenizer.state = mode;
      },
      onEndTag(token: Token.TagToken) {
        const location = token.location!;
        const at = open.findLastIndex((el) => el.tag === token.tagName);
        // An end tag with nothing to end is ignored, as a browser does.
        if (at === -1) return;
        // What was still open inside it ends where it does.
        for (const inner of open.splice(at + 1)) {
          close(inner, location.startOffset, location.startOffset);
        }
        const element = open.pop()!;
        close(element, location.startOffset, location.endOffset);
        element.closed = "tag";
      },
      onCharacter: sawText,
      onNullCharacter: sawText,
      onWhitespaceCharacter() {},
      onComment({ location }: Token.CommentToken) {
        onComment(location!.startOffset, location!.endOffset);
      },
      onDoctype() {},
      onEof() {},
    },
  );
  tokenizer.write(html, true);
  for (const element of open) close(element, html.length, html.length);
  return roots;
}

/**
 * `html` with a space in place of each comment. A `<!--` in a script, a
 * style or an attribute's value is text there, not a comment, and stays.
 */
export function withoutComments(html: string): string {
  // Most pages have none, and a large site has a thousand pages to parse.
  if (!html.includes("<!--")) return html;
  const kept: string[] = [];
  let from = 0;
  parseSource(html, (start, end) => {
    kept.push(html.slice(from, start));
    from = end;
  });
  kept.push(html.slice(from));
  return kept.join(" ");
}

/** Every element, parents before children, in the order of the text. Any
 * depth: a list whose items are never closed is read as one in another. */
export function* walk(roots: SourceElement[]): Generator<SourceElement> {
  const next = roots.toReversed();
  for (let element = next.pop(); element; element = next.pop()) {
    yield element;
    for (let at = element.children.length - 1; at >= 0; at--) {
      next.push(element.children[at]!);
    }
  }
}

/** A short name for a file's exact text: an edit names the text it read. */
export const textHash = (html: string): string =>
  createHash("sha256").update(html).digest("hex").slice(0, 10);

/* ---- Marks: how a drawn element names its place in the source ---- */

export interface Mark {
  /** The file, relative to the project, with `/` between folders. */
  file: string;
  line: number;
  column: number;
}

export const writeMark = (mark: Mark): string =>
  `${mark.file}:${mark.line}:${mark.column}`;

export function readMark(text: string): Mark {
  const match = /^(.+):([1-9]\d*):([1-9]\d*)$/.exec(text);
  if (!match) throw new Error("That is not an element of this project.");
  const line = Number(match[2]);
  const column = Number(match[3]);
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column)) {
    throw new Error("That is not an element of this project.");
  }
  return { file: match[1]!, line, column };
}

/** Bascik strips a leading BOM before measuring UTF-16 line/column positions.
 * Keep it in the file we edit, but exclude it from the first column. */
export function offsetOf(html: string, mark: Mark): number {
  let start = html.startsWith("\uFEFF") ? 1 : 0;
  for (let line = 1; line < mark.line; line++) {
    const newline = html.indexOf("\n", start);
    if (newline === -1) return -1;
    start = newline + 1;
  }
  const end = html.indexOf("\n", start);
  const offset = start + mark.column - 1;
  return offset < (end === -1 ? html.length : end) ? offset : -1;
}

export function positionOf(html: string, file: string, start: number): string {
  const prefix = html.slice(html.startsWith("\uFEFF") ? 1 : 0, start);
  return writeMark({
    file,
    line: prefix.split("\n").length,
    column: prefix.length - prefix.lastIndexOf("\n"),
  });
}

/** What is never marked: it is not drawn, or it is the document's frame. */
export const UNMARKED = new Set([
  "html",
  "head",
  "body",
  "script",
  "style",
  "template",
  "slot",
  "title",
  "meta",
  "link",
  "base",
  "noscript",
]);

/** A script that Bascik runs as it builds the page, and puts what it prints in
 * its place. */
export const isBuildScript = ({ tag, attributes }: SourceElement): boolean =>
  tag === "script" &&
  attributes.some(({ name }) => /^data-bascik-build(-once)?$/.test(name));

/** Whether something is drawn where an element is written. */
export const hasPlace = (element: SourceElement): boolean =>
  !UNMARKED.has(element.tag) || isBuildScript(element);

/* ---- Edits: each returns the file's new text ---- */

/** The element that starts at `start`, or an error that says to look again. */
export function elementAt(html: string, start: number): SourceElement {
  for (const element of walk(parseSource(html))) {
    if (element.start === start) return element;
    if (element.start > start) break;
  }
  throw new Error("That element is no longer there. Select it again.");
}

const escapeText = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** With no `<` either: Bascik looks for its scripts in the whole text of a
 * page, a prop's value included. */
const escapeAttribute = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const splice = (html: string, from: number, to: number, text: string): string =>
  html.slice(0, from) + text + html.slice(to);

export function needsExtent(element: SourceElement, verb: string): void {
  if (element.closed === "open") {
    throw new Error(
      `This <${element.tag}> has no end tag, so the studio cannot tell where it ends. Add </${element.tag}> in the source to ${verb} it.`,
    );
  }
}

/**
 * An element's text as a person reads it, or null when it is not text the
 * studio edits: the element holds other elements, is a raw-text element, or
 * its text has a comment or a character reference other than `&lt;`, `&gt;`
 * and `&amp;` (`&copy;`, `&nbsp;`), which would not survive being read out
 * and written back.
 */
export function editableText(
  html: string,
  element: SourceElement,
): string | null {
  if (
    element.closed !== "tag" ||
    element.children.length > 0 ||
    TEXT_MODES[element.tag] !== undefined
  ) {
    return null;
  }
  const raw = html.slice(element.startTagEnd, element.contentEnd);
  if (raw.includes("<!") || /&(?!(?:lt|gt|amp);)[#A-Za-z]/.test(raw)) {
    return null;
  }
  const text = raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  // As a browser shows it: the line breaks and indent a formatter put in
  // the source are not part of the words. In a <pre> they are.
  return element.tag === "pre" ? text : text.trim().replace(/\s+/g, " ");
}

/** Replace an element's text. Only for an element that holds nothing but text. */
export function setText(
  html: string,
  element: SourceElement,
  text: string,
): string {
  needsExtent(element, "edit");
  if (element.closed === "self" || element.children.length > 0) {
    throw new Error(
      `This <${element.tag}> holds other elements, not only text. Edit the text of one of them, or use the source.`,
    );
  }
  if (TEXT_MODES[element.tag] !== undefined) {
    throw new Error(`The text of a <${element.tag}> is edited in the source.`);
  }
  if (editableText(html, element) === null) {
    throw new Error(
      `This text has a comment or a character such as &copy; written by name. Edit it in the source.`,
    );
  }
  // The white space around the old text stays, so text a formatter put on
  // its own line stays on its own line.
  const raw = html.slice(element.startTagEnd, element.contentEnd);
  const keep = element.tag !== "pre" && raw.trim() !== "";
  const lead = keep ? raw.slice(0, raw.length - raw.trimStart().length) : "";
  const trail = keep ? raw.slice(raw.trimEnd().length) : "";
  return splice(
    html,
    element.startTagEnd,
    element.contentEnd,
    lead + escapeText(text) + trail,
  );
}

const ATTRIBUTE_NAME = /^[a-z][a-z0-9_-]*$/;

/** Set an attribute's value, or remove it with null. */
export function setAttribute(
  html: string,
  element: SourceElement,
  name: string,
  value: string | null,
): string {
  if (
    !ATTRIBUTE_NAME.test(name) ||
    name === "data-bascik-at" ||
    name === "data-bascik-used-at" ||
    name.startsWith("on")
  ) {
    throw new Error(`"${name}" is not an attribute the studio sets.`);
  }
  const existing = element.attributes.find((each) => each.name === name);
  if (value === null) {
    if (!existing) return html;
    // The white space before it goes too.
    let from = existing.start;
    while (/\s/.test(html[from - 1]!)) from--;
    return splice(html, from, existing.end, "");
  }
  const written = `${name}="${escapeAttribute(value)}"`;
  if (existing) return splice(html, existing.start, existing.end, written);
  // A tag written one attribute to a line, as a formatter wraps a long one,
  // gets the new attribute on a line of its own after the last; any other
  // tag gets it right after its name.
  const first = element.attributes[0];
  const last = element.attributes.at(-1);
  const indent = last ? lineStartBefore(html, last.start) : null;
  if (
    first &&
    last &&
    indent !== null &&
    lineStartBefore(html, first.start) !== null
  ) {
    const line = html.includes("\r\n") ? "\r\n" : "\n";
    return splice(
      html,
      last.end,
      last.end,
      `${line}${html.slice(indent, last.start)}${written}`,
    );
  }
  const at = element.start + 1 + element.tag.length;
  return splice(html, at, at, ` ${written}`);
}

/** The declarations of a list such as `color: red; margin: 0`, in order. */
export function parseStyle(style: string): [property: string, value: string][] {
  const declarations: [string, string][] = [];
  let depth = 0;
  let quote = "";
  let from = 0;
  const take = (to: number) => {
    const text = style.slice(from, to);
    const colon = text.indexOf(":");
    if (colon > 0) {
      declarations.push([
        text.slice(0, colon).trim(),
        text.slice(colon + 1).trim(),
      ]);
    }
    from = to + 1;
  };
  for (let at = 0; at < style.length; at++) {
    const char = style[at]!;
    if (quote) {
      if (char === "\\") at++;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === ";" && depth === 0) take(at);
  }
  take(style.length);
  return declarations;
}

const STYLE_PROPERTY = /^(--[a-z0-9-]+|[a-z][a-z-]*)$/;

/**
 * One declaration, checked: the value trimmed, or "" when it is to be
 * removed. Throws for a name that is not a property, and for a value that is
 * not one value.
 */
export function checkedDeclaration(
  property: string,
  value: string | null,
): string {
  if (!STYLE_PROPERTY.test(property)) {
    throw new Error(`"${property}" is not a CSS property name.`);
  }
  const trimmed = value?.trim() ?? "";
  // One declaration is one value: a `;` outside brackets and quotes, a
  // brace, a comment, or a bracket or quote left open, would start
  // something else.
  const after = parseStyle(`x:${trimmed};y:z`);
  if (
    trimmed !== "" &&
    (/[{}<>]|\/\*|\\$/.test(trimmed) ||
      after.length !== 2 ||
      after[0]![1] !== trimmed ||
      after[1]![1] !== "z")
  ) {
    throw new Error(`"${value}" is not one CSS value.`);
  }
  return trimmed;
}

/** The start of the line `at` is on, when only white space is before it. */
function lineStartBefore(html: string, at: number): number | null {
  let from = at;
  while (from > 0 && (html[from - 1] === " " || html[from - 1] === "\t"))
    from--;
  return from === 0 || html[from - 1] === "\n" ? from : null;
}

/** The range to cut for an element: its own line too when it has one. */
function cutRange(html: string, element: SourceElement): [number, number] {
  const from = lineStartBefore(html, element.start);
  let to = element.end;
  while (html[to] === " " || html[to] === "\t") to++;
  if (html[to] === "\r" && html[to + 1] === "\n") to++;
  if (from !== null && (html[to] === "\n" || to === html.length)) {
    return [from, Math.min(html.length, to + 1)];
  }
  return [element.start, element.end];
}

/** The white space that indents the line an element starts on. */
function indentOf(html: string, element: SourceElement): string | null {
  const from = lineStartBefore(html, element.start);
  return from === null ? null : html.slice(from, element.start);
}

export function removeElement(html: string, element: SourceElement): string {
  needsExtent(element, "remove");
  const [from, to] = cutRange(html, element);
  return splice(html, from, to, "");
}

/** `text` as a sibling of `target`, on its own line when the target has one. */
function insertBeside(
  html: string,
  target: SourceElement,
  where: "before" | "after",
  text: string,
): string {
  const indent = indentOf(html, target);
  // The file's own line ending.
  const line = html.includes("\r\n") ? "\r\n" : "\n";
  if (where === "before") {
    return splice(
      html,
      target.start,
      target.start,
      indent === null ? text : `${text}${line}${indent}`,
    );
  }
  return splice(
    html,
    target.end,
    target.end,
    indent === null ? text : `${line}${indent}${text}`,
  );
}

/** `text` as the element's next sibling. */
export function insertAfter(
  html: string,
  element: SourceElement,
  text: string,
): string {
  needsExtent(element, "add something after");
  return insertBeside(html, element, "after", text);
}

/** The props whose words an element of a component shows. One written with a
 * value, an empty one too, is given to the component whose tag it is on. */
export const filledProps = (element: SourceElement): string[] =>
  element.attributes
    .filter(
      ({ name, hasValue }) =>
        name.startsWith(PROP) && name !== PROP && !hasValue,
    )
    .map(({ name }) => name.slice(PROP.length));

/**
 * The props a component's template declares, each with what shows when it is
 * not written: the text of the element it fills, else the value of the
 * attribute it fills, else nothing.
 */
export function declaredProps(template: string): Record<string, string> {
  const props: Record<string, string> = {};
  const elements = [...walk(parseSource(template))];
  for (const element of elements) {
    for (const name of filledProps(element)) {
      props[name] ??= editableText(template, element) ?? "";
    }
  }
  // After every text, so a prop that fills both keeps its text as default.
  for (const element of elements) {
    for (const attribute of element.attributes) {
      if (!attribute.name.startsWith(BOUND)) continue;
      const filled = attribute.name.slice(BOUND.length);
      // Bascik ignores a binding that names no attribute, or whose value is
      // not a prop's name in quotes.
      const written = template.slice(attribute.start, attribute.end);
      if (filled === "" || !/=\s*(["'])[\w-]+\1$/.test(written)) continue;
      // Lowercase, as the attribute that sets it is read from a tag.
      props[attribute.value.toLowerCase()] ??=
        element.attributes.find((each) => each.name === filled)?.value ?? "";
    }
  }
  return props;
}

/** A copy of the element, right after it. */
export function duplicateElement(html: string, element: SourceElement): string {
  needsExtent(element, "duplicate");
  return insertBeside(
    html,
    element,
    "after",
    html.slice(element.start, element.end),
  );
}

const contains = (outer: SourceElement, inner: SourceElement): boolean =>
  inner.start >= outer.start && inner.end <= outer.end;

/** Move an element to just before or after another in the same file. On a line
 * with others, the space on one side of it goes along, so the elements stay as
 * far apart as they were. */
export function moveElement(
  html: string,
  element: SourceElement,
  target: SourceElement,
  where: "before" | "after",
): string {
  needsExtent(element, "move");
  needsExtent(target, "move something beside");
  if (contains(element, target)) {
    throw new Error("An element cannot be moved into itself.");
  }
  let text = html.slice(element.start, element.end);
  let [from, to] = cutRange(html, element);
  const isAlone = from !== element.start || to !== element.end;
  if (!isAlone && indentOf(html, target) === null) {
    const [after] = /^[ \t]*/.exec(html.slice(to))!;
    const [before] = /[ \t]*$/.exec(html.slice(0, from))!;
    if (after !== "") to += after.length;
    else from -= before.length;
    const space = after || before;
    text = where === "before" ? text + space : space + text;
  }
  // Change the later place first, so the earlier offsets still hold. The
  // place to insert is after the element also when the target is around it
  // (out of a section, to after the section).
  const insertAt = where === "before" ? target.start : target.end;
  if (insertAt >= element.end) {
    return splice(insertBeside(html, target, where, text), from, to, "");
  }
  return insertBeside(splice(html, from, to, ""), target, where, text);
}

const PROP = "data-bascik-prop-";

/** The attribute that fills another from a prop: `data-bascik-attr-href`. */
export const BOUND = "data-bascik-attr-";

/** What a text is called when its element has no class to name it. */
const PROP_FOR_TAG: Record<string, string> = {
  h1: "title",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  p: "text",
  a: "link",
  button: "label",
  li: "item",
  figcaption: "caption",
  blockquote: "quote",
};

/**
 * Turn an element into a component: what the component's file holds, and the
 * tag that takes the element's place. Each piece of plain text inside becomes
 * a prop, named after its element's class or tag, with the text as the
 * default in the template and as the value on the tag; so the tag can be
 * duplicated and each copy given its own words. Classes keep working: a
 * class the component's own CSS does not define stays global in Bascik.
 * O(length of the element).
 */
export function extractComponent(
  html: string,
  element: SourceElement,
  name: string,
): { template: string; tag: string } {
  needsExtent(element, "make a component of");
  if (element.closed === "self" || element.tag.includes("-")) {
    throw new Error(
      `<${element.tag}> is a component's tag already. Select the markup around it, or inside the component.`,
    );
  }
  // Without the indent of where it stood.
  const indent = indentOf(html, element) ?? "";
  const source = html
    .slice(element.start, element.end)
    .split("\n")
    .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
  const [root] = parseSource(source);
  const inside = [...walk([root!])];
  const unfit = inside.find((each) =>
    ["script", "style", "slot", "template"].includes(each.tag),
  );
  if (unfit) {
    throw new Error(
      `It holds a <${unfit.tag}>, which the studio does not move into a component. Ask the agent, or do it in the source.`,
    );
  }
  const props: [name: string, value: string][] = [];
  const inserts: [at: number, text: string][] = [];
  for (const each of inside) {
    const text = editableText(source, each);
    if (
      text === null ||
      text.trim() === "" ||
      // White space is part of this text; a prop would lose it.
      each.tag === "pre" ||
      each.attributes.some((attribute) => attribute.name.startsWith(PROP))
    ) {
      continue;
    }
    const base =
      (
        each.attributes.find((attribute) => attribute.name === "class")
          ?.value ?? ""
      )
        .trim()
        .split(/\s+/)[0]!
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^[^a-z]+|-+$/g, "") ||
      PROP_FOR_TAG[each.tag] ||
      each.tag;
    let prop = base;
    for (let n = 2; props.some(([taken]) => taken === prop); n++) {
      prop = `${base}-${n}`;
    }
    props.push([prop, text]);
    inserts.push([each.startTagEnd - 1, ` ${PROP}${prop}`]);
  }
  // After the props, so that on a root that is itself text it is written
  // before them.
  if (!root!.attributes.some((each) => each.name === "data-testid")) {
    inserts.push([root!.startTagEnd - 1, ` data-testid="${name}"`]);
  }
  let template = source;
  for (const [at, text] of inserts.sort((a, b) => b[0] - a[0])) {
    template = splice(template, at, at, text);
  }
  const written = props.map(
    ([prop, value]) => `${PROP}${prop}="${escapeAttribute(value)}"`,
  );
  const oneLine = `<${[name, ...written].join(" ")} />`;
  // As a formatter would write it: one line when it fits in 80 columns,
  // otherwise a prop to a line.
  const line = html.includes("\r\n") ? "\r\n" : "\n";
  return {
    template: `${template}\n`,
    tag:
      indent.length + oneLine.length <= 80
        ? oneLine
        : [
            `<${name}`,
            ...written.map((each) => `${indent}  ${each}`),
            `${indent}/>`,
          ].join(line),
  };
}
