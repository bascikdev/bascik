// The articles panel's formatting bar: each button writes plain Markdown
// around or before the selected text, so an article stays a readable file
// anyone can edit by hand. The rules:
// - Bold, italic and link wrap the selection; with nothing selected they
//   insert a placeholder and select it, ready to type over.
// - Heading, list, numbered list and quote mark the start of every line the
//   selection touches; when every such line already has the mark, the
//   button takes it off instead (a toggle).
// - The new selection covers what was selected, now formatted.
// O(length of the text).

export type Format =
  "bold" | "italic" | "link" | "heading" | "list" | "numbered" | "quote";

export interface Edit {
  text: string;
  start: number;
  end: number;
}

const WRAP = {
  bold: ["**", "**", "bold words"],
  italic: ["_", "_", "italic words"],
} as const;

const PREFIX = {
  heading: () => "## ",
  list: () => "- ",
  numbered: (n: number) => `${n}. `,
  quote: () => "> ",
} as const;

/** The mark at a line's start, for a toggle (any number for a numbered one). */
const MARKED = {
  heading: /^#{1,6} /,
  list: /^[-*] /,
  numbered: /^\d+\. /,
  quote: /^> ?/,
} as const;

export function format(
  text: string,
  start: number,
  end: number,
  kind: Format,
): Edit {
  if (kind === "bold" || kind === "italic") {
    const [open, close, placeholder] = WRAP[kind];
    const inner = text.slice(start, end) || placeholder;
    return {
      text: text.slice(0, start) + open + inner + close + text.slice(end),
      start: start + open.length,
      end: start + open.length + inner.length,
    };
  }
  if (kind === "link") {
    const words = text.slice(start, end) || "link words";
    const url = "https://";
    const written = `[${words}](${url})`;
    // The address is selected: it is what the person types next.
    const at = start + words.length + 3;
    return {
      text: text.slice(0, start) + written + text.slice(end),
      start: at,
      end: at + url.length,
    };
  }
  // A line mark: from the start of the first line the selection touches to
  // the end of the last.
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const nextBreak = text.indexOf("\n", Math.max(end - 1, start));
  const to = nextBreak === -1 ? text.length : nextBreak;
  const lines = text.slice(from, to).split("\n");
  const marked = MARKED[kind];
  const off = lines.every((line) => marked.test(line));
  const changed = lines
    .map((line, i) =>
      off ? line.replace(marked, "") : PREFIX[kind](i + 1) + line,
    )
    .join("\n");
  return {
    text: text.slice(0, from) + changed + text.slice(to),
    start: from,
    end: from + changed.length,
  };
}
