// What kind of thing a selected element is, and which design settings the
// panel offers first for it, so the panel fits what was picked: a heading
// is offered its text settings, a picture its size and corners, a box its
// spacing and background. Each rule is a table, so what is offered never
// depends on guessing: a tag not in the table is a box.
//
// The rules:
// - A component's tag is a block: its design is the component's root's.
// - "Add a design setting" lists the kind's own settings first, under the
//   kind's name, then every other one the studio offers, under "More".
//   Nothing is hidden: any property can still be added, and a rule's own
//   properties are always shown as rows.
export type Kind =
  "text" | "link" | "button" | "picture" | "field" | "list" | "divider" | "box";

const KINDS: Record<string, Kind> = {
  h1: "text",
  h2: "text",
  h3: "text",
  h4: "text",
  h5: "text",
  h6: "text",
  p: "text",
  span: "text",
  strong: "text",
  em: "text",
  small: "text",
  blockquote: "text",
  figcaption: "text",
  label: "text",
  time: "text",
  a: "link",
  button: "button",
  img: "picture",
  picture: "picture",
  video: "picture",
  svg: "picture",
  iframe: "picture",
  input: "field",
  textarea: "field",
  select: "field",
  ul: "list",
  ol: "list",
  hr: "divider",
};

/** What kind of thing a tag is; anything not in the table is a box. */
export const kindOf = (tag: string): Kind => KINDS[tag.toLowerCase()] ?? "box";

/** The kind's name over its settings: plain words, and a developer's. */
export const KIND_NAME: Record<Kind, { plain: string; advanced: string }> = {
  text: { plain: "For text", advanced: "Text" },
  link: { plain: "For a link", advanced: "Link" },
  button: { plain: "For a button", advanced: "Button" },
  picture: { plain: "For a picture", advanced: "Media" },
  field: { plain: "For a form field", advanced: "Form control" },
  list: { plain: "For a list", advanced: "List" },
  divider: { plain: "For a divider", advanced: "Divider" },
  box: { plain: "For a box", advanced: "Container" },
};

const TEXT = [
  "color",
  "font-size",
  "font-weight",
  "line-height",
  "text-align",
  "font-family",
  "letter-spacing",
  "text-transform",
];

/** The design settings a kind is offered first, most used first. */
const FIRST: Record<Kind, string[]> = {
  text: [...TEXT, "margin", "max-width"],
  link: ["color", "text-decoration", "font-weight", "font-size", "padding"],
  button: [
    "background",
    "color",
    "padding",
    "border-radius",
    "border",
    "font-size",
    "font-weight",
    "box-shadow",
  ],
  picture: [
    "width",
    "height",
    "border-radius",
    "border",
    "box-shadow",
    "opacity",
  ],
  field: [
    "padding",
    "border",
    "border-radius",
    "background",
    "color",
    "font-size",
    "width",
  ],
  list: ["gap", "padding", "margin", "color", "font-size", "line-height"],
  divider: ["border", "margin", "width", "opacity"],
  box: [
    "padding",
    "gap",
    "background",
    "border-radius",
    "border",
    "box-shadow",
    "max-width",
    "margin",
    "min-height",
  ],
};

/** Every design setting "Add a design setting" offers, in the order of More. */
export const OFFERED = [
  "color",
  "background",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-transform",
  "text-decoration",
  "padding",
  "margin",
  "gap",
  "border",
  "border-radius",
  "box-shadow",
  "width",
  "height",
  "max-width",
  "min-height",
  "opacity",
];

/**
 * What to offer for an element that already sets `taken`: its kind's own
 * settings first, then the rest. O(offered).
 */
export function offersFor(
  tag: string,
  taken: string[],
): { kind: Kind; first: string[]; more: string[] } {
  const kind = kindOf(tag);
  const first = FIRST[kind].filter((name) => !taken.includes(name));
  return {
    kind,
    first,
    more: OFFERED.filter(
      (name) => !taken.includes(name) && !FIRST[kind].includes(name),
    ),
  };
}
