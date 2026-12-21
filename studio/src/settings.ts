/**
 * What an element is set to do, apart from how it looks: where a link goes,
 * which picture an image shows and how it is described, what a form field
 * asks for. The inspector offers these for the element that is selected, so
 * the panel fits what was picked (a link gets "Goes to", an image "Picture"
 * and "Description"), and `change_element` sets them with the op "setting".
 *
 * Each is one HTML attribute, from a table by tag: an attribute not in the
 * table is not offered and not set here (it is edited in the source). The
 * rules, each with the message a refused change gets:
 *
 * - An attribute the component fills from a prop (`data-bascik-attr-href`)
 *   is shown with the prop's name and is not set here: its value comes from
 *   where the component is used.
 * - An address (`href`, `src`, `action`, `poster`) never takes a
 *   `javascript:` or `vbscript:` address, and only a picture or a media file
 *   takes a `data:` one.
 * - A choice takes one of its listed values; a switch is on or off.
 * - An empty value takes the attribute off, except an image's description:
 *   `alt=""` says the picture is decoration, and an image always has `alt`.
 */
import type { SourceElement } from "./source.ts";

export type SettingInput = "text" | "address" | "choice" | "switch";

interface SettingRule {
  /** The attribute. */
  name: string;
  /** What a person who is not a developer calls it. */
  plain: string;
  input: SettingInput;
  /** For a choice: its values, the first being the element's default. */
  choices?: string[];
  /** For a switch: the value written when it is on. */
  on?: string;
  /** True when an empty value is kept as `name=""` instead of removed. */
  keepsEmpty?: true;
  /** A line of help under the field. */
  hint?: string;
}

export interface Setting extends SettingRule {
  /** The value written, or null when the attribute is not written. */
  value: string | null;
  /** The prop the component fills it from, when it is bound to one. */
  prop: string | null;
}

const NAME: SettingRule = {
  name: "name",
  plain: "Field name",
  input: "text",
  hint: "The name its answer is sent under.",
};
const PLACEHOLDER: SettingRule = {
  name: "placeholder",
  plain: "Example text",
  input: "text",
  hint: "Shown in the empty field.",
};
const REQUIRED: SettingRule = {
  name: "required",
  plain: "Must be filled in",
  input: "switch",
  on: "",
};
const CONTROLS: SettingRule = {
  name: "controls",
  plain: "Show play controls",
  input: "switch",
  on: "",
};
const LOOP: SettingRule = {
  name: "loop",
  plain: "Play again when it ends",
  input: "switch",
  on: "",
};

/** The settings of each element, in the order shown. */
const RULES: Record<string, SettingRule[]> = {
  a: [
    {
      name: "href",
      plain: "Goes to",
      input: "address",
      hint: "A page of this site (/about), a place on this page (#contact), or a web address.",
    },
    {
      name: "target",
      plain: "Opens in a new tab",
      input: "switch",
      on: "_blank",
    },
  ],
  img: [
    { name: "src", plain: "Picture", input: "address" },
    {
      name: "alt",
      plain: "Description",
      input: "text",
      keepsEmpty: true,
      hint: "Read aloud by screen readers and shown when the picture does not load. Leave empty when the picture is decoration.",
    },
  ],
  input: [
    {
      name: "type",
      plain: "Kind of field",
      input: "choice",
      choices: [
        "text",
        "email",
        "tel",
        "url",
        "number",
        "password",
        "search",
        "date",
        "time",
        "checkbox",
        "radio",
        "file",
        "hidden",
      ],
    },
    NAME,
    PLACEHOLDER,
    REQUIRED,
  ],
  textarea: [NAME, PLACEHOLDER, REQUIRED],
  select: [NAME, REQUIRED],
  button: [
    {
      name: "type",
      plain: "When pressed",
      input: "choice",
      choices: ["submit", "button", "reset"],
      hint: "submit sends the form it is in; button does nothing by itself; reset clears the form.",
    },
  ],
  form: [
    {
      name: "action",
      plain: "Sends answers to",
      input: "address",
    },
    {
      name: "method",
      plain: "How answers are sent",
      input: "choice",
      choices: ["get", "post"],
    },
  ],
  label: [
    {
      name: "for",
      plain: "Labels the field",
      input: "text",
      hint: "The id of the field this label names.",
    },
  ],
  video: [
    { name: "src", plain: "Video file", input: "address" },
    { name: "poster", plain: "Picture before it plays", input: "address" },
    CONTROLS,
    LOOP,
    { name: "muted", plain: "Starts without sound", input: "switch", on: "" },
  ],
  audio: [
    { name: "src", plain: "Sound file", input: "address" },
    CONTROLS,
    LOOP,
  ],
  iframe: [
    { name: "src", plain: "Shows the page at", input: "address" },
    {
      name: "title",
      plain: "Description",
      input: "text",
      hint: "Read aloud by screen readers: what the embedded page is.",
    },
  ],
};

/** A tag's rules; a tag named like an object's own key (constructor) has none. */
const rulesFor = (tag: string): SettingRule[] =>
  Object.hasOwn(RULES, tag.toLowerCase()) ? RULES[tag.toLowerCase()]! : [];

/**
 * What a person who is not a developer calls an attribute of an element:
 * the setting's name ("Goes to" for a link's href), or null when it is not
 * one of the element's settings.
 */
export const plainSetting = (tag: string, name: string): string | null =>
  rulesFor(tag).find((rule) => rule.name === name)?.plain ?? null;

/** The attribute that fills another from a prop: `data-bascik-attr-href`. */
const BOUND = "data-bascik-attr-";

const attribute = (element: SourceElement, name: string): string | null =>
  element.attributes.find((each) => each.name === name)?.value ?? null;

/** The settings an element takes, each with what is written now. */
export function settingsOf(element: SourceElement): Setting[] {
  return rulesFor(element.tag).map((rule) => ({
    ...rule,
    value: attribute(element, rule.name),
    prop: attribute(element, BOUND + rule.name),
  }));
}

/**
 * The scheme an address names, as a browser reads it: leading white space
 * and control characters are skipped, and tabs and line breaks anywhere are
 * dropped (the URL standard's parser does both), so `java\tscript:` is
 * `javascript`. Null for an address with no scheme, such as `/about`.
 */
export function schemeOf(address: string): string | null {
  const read = address
    .replace(/[\t\n\r]/g, "")
    .replace(/^[\u0000-\u0020]+/, "")
    .toLowerCase();
  return /^([a-z][a-z0-9+.-]*):/.exec(read)?.[1] ?? null;
}

/** Elements whose address is a file shown in place, which may be `data:`. */
const TAKES_DATA = new Set(["img", "video", "audio"]);

/**
 * Check a change to a setting and give back the value to write: null takes
 * the attribute off. Throws, with the reason, when the element has no such
 * setting or the value is not one it takes.
 */
export function checkedSetting(
  element: SourceElement,
  name: string,
  value: string | null,
): string | null {
  const tag = element.tag.toLowerCase();
  const rule = rulesFor(tag).find((each) => each.name === name);
  if (!rule) {
    const known = rulesFor(tag).map((each) => each.name);
    throw new Error(
      known.length > 0
        ? `<${tag}> has no setting "${name}". Its settings: ${known.join(", ")}. Any other attribute is edited in the source.`
        : `<${tag}> has no settings here. Its attributes are edited in the source.`,
    );
  }
  const prop = attribute(element, BOUND + name);
  if (prop !== null) {
    throw new Error(
      `${name} is filled from ${prop ? `the prop "${prop}"` : "a prop"} (${BOUND}${name}), so it is set where the component is used: change that prop on the component's tag.`,
    );
  }
  if (
    value !== null &&
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
  ) {
    throw new Error(`${name} cannot hold a control character.`);
  }
  if (rule.input === "switch") {
    if (value === null || value === "off") return null;
    if (value === "on") return rule.on!;
    throw new Error(`${name} is on or off: send "on" or "off".`);
  }
  if (value === null || value === "") {
    return rule.keepsEmpty && value === "" ? "" : null;
  }
  if (rule.input === "choice" && !rule.choices!.includes(value)) {
    throw new Error(
      `${name} on <${tag}> is one of: ${rule.choices!.join(", ")}. "${value}" is not.`,
    );
  }
  if (rule.input === "address") {
    const scheme = schemeOf(value);
    if (scheme === "javascript" || scheme === "vbscript") {
      throw new Error(
        `${name} cannot be a ${scheme}: address: it would run code where a visitor expects a link. Put behavior in the component's script.`,
      );
    }
    if (scheme === "data" && !(TAKES_DATA.has(tag) && name !== "href")) {
      throw new Error(
        `${name} on <${tag}> cannot be a data: address. Use a file of the site or a web address.`,
      );
    }
  }
  return value;
}
