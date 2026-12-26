import {
  lightDark,
  pickedValue,
  pickerFor,
  tokenOf,
  type Swatch,
} from "./color.ts";
import { ARROW, markFile, movesFor, type Place } from "../../lib/moves.ts";
import { elementName, humanize, pageName, styleName } from "../../lib/names.ts";
import { mode, say } from "../../lib/words.ts";
import { withTyped, type Drawn } from "../../lib/menu.ts";
import { AskedOnce } from "../../lib/asked-once.ts";
import { failedAfterLeaving, STILL_SAVING } from "../../lib/leaving.ts";
import { tidyValue } from "../../lib/css-value.ts";
import {
  inTurn,
  NO_ANSWER,
  sendInPlace,
  takePlace,
  type LinePlace,
} from "../../lib/saved.ts";
import { KIND_NAME, offersFor } from "../../lib/kinds.ts";
import {
  isOneSide,
  nudge,
  shorthandOf,
  sidesOf,
  type Sides,
} from "../../lib/numbers.ts";

interface Details {
  at: string;
  version: string;
  tag: string;
  file: string;
  line: number;
  text: string | null;
  props: Record<string, string>;
  /** What this kind of element is set to do (src/settings.ts). */
  settings?: Setting[];
  defaults: Record<string, string>;
  kind: "page" | "component";
  shared: boolean;
  /** Null for an element of a page: styles live in components. */
  style: Record<string, string> | null;
  styleProblem: string | null;
  variant: Variant | null;
  component: { name: string; file: string; slots: string[] } | null;
  /** What made it (src/origin.ts). */
  origin?: {
    kind: string;
    plain: string;
    advanced: string;
    file: string;
    line: number;
  };
}

/** One setting of an element, as the server lists it (src/settings.ts). */
interface Setting {
  name: string;
  plain: string;
  input: "text" | "address" | "choice" | "switch";
  choices?: string[];
  /** For a switch: the value written when it is on. */
  on?: string;
  hint?: string;
  value: string | null;
  /** The prop the component fills it from, when it is bound to one. */
  prop: string | null;
}

/** A component tag's variants, as the server reads them. */
interface Variant {
  component: string;
  file: string;
  shared: boolean;
  names: string[];
  current: string | null;
  style: Record<string, string> | null;
  problem: string | null;
}

interface Token {
  name: string;
  value: string;
  file: string;
  kind: string;
}

/** The site's design tokens, from `/api/tokens`. */
interface Tokens {
  tokens: Token[];
  stylesheets: string[];
  skipped: string[];
  /** The kinds of token each property offers first. */
  fits: Record<string, string[]>;
}

/** The selection, as the page it was made on was drawn (studio-canvas). */
interface Pick extends Drawn {
  frame: string;
  follows?: true;
  path: (Drawn & { tag: string })[];
  place?: Place | null;
  inner?: string | null;
}

const byId = <T extends HTMLElement>(element: HTMLElement | null): T => {
  if (!element) throw new Error("studio-inspector: a part of it is missing.");
  return element as T;
};
const inspector = byId<HTMLElement>(document.getElementById("inspector"));
const empty = byId<HTMLElement>(document.getElementById("empty"));
const heading = byId<HTMLElement>(document.getElementById("heading"));
const where = byId<HTMLElement>(document.getElementById("where"));
const shared = byId<HTMLElement>(document.getElementById("shared"));
const path = byId<HTMLElement>(document.getElementById("path"));
const step = byId<HTMLTemplateElement>(document.getElementById("step"));
const textGroup = byId<HTMLElement>(document.getElementById("text-group"));
const text = byId<HTMLTextAreaElement>(document.getElementById("text"));
const propsGroup = byId<HTMLElement>(document.getElementById("props-group"));
const props = byId<HTMLElement>(document.getElementById("props"));
const styleWhere = byId<HTMLElement>(document.getElementById("style-where"));
const styles = byId<HTMLElement>(document.getElementById("styles"));
const tokensNote = byId<HTMLElement>(document.getElementById("tokens-note"));
const variantGroup = byId<HTMLElement>(
  document.getElementById("variant-group"),
);
const variant = byId<HTMLSelectElement>(document.getElementById("variant"));
const variantWhere = byId<HTMLElement>(
  document.getElementById("variant-where"),
);
const newVariant = byId<HTMLFormElement>(
  document.getElementById("new-variant"),
);
const newVariantName = byId<HTMLInputElement>(
  document.getElementById("new-variant-name"),
);
const newVariantCancel = byId<HTMLButtonElement>(
  document.getElementById("new-variant-cancel"),
);
const settingsGroup = byId<HTMLElement>(
  document.getElementById("settings-group"),
);
const settings = byId<HTMLElement>(document.getElementById("settings"));
const sidesTemplate = byId<HTMLTemplateElement>(
  document.getElementById("sides"),
);
const settingField = byId<HTMLTemplateElement>(
  document.getElementById("setting"),
);
const settingSwitch = byId<HTMLTemplateElement>(
  document.getElementById("setting-switch"),
);
const field = byId<HTMLTemplateElement>(document.getElementById("field"));
const prop = byId<HTMLTemplateElement>(document.getElementById("prop"));
const addStyle = byId<HTMLSelectElement>(document.getElementById("add-style"));
const moveBack = byId<HTMLButtonElement>(document.getElementById("move-back"));
const moveAhead = byId<HTMLButtonElement>(
  document.getElementById("move-ahead"),
);
const align = byId<HTMLElement>(document.getElementById("align"));
const viewSource = byId<HTMLButtonElement>(
  document.getElementById("view-source"),
);
const componentGroup = byId<HTMLElement>(
  document.getElementById("component-group"),
);
const componentWhere = byId<HTMLElement>(
  document.getElementById("component-where"),
);
const slots = byId<HTMLElement>(document.getElementById("slots"));
const enterButton = byId<HTMLButtonElement>(document.getElementById("enter"));
const componentSource = byId<HTMLButtonElement>(
  document.getElementById("component-source"),
);
const duplicate = byId<HTMLButtonElement>(document.getElementById("duplicate"));
const remove = byId<HTMLButtonElement>(document.getElementById("remove"));
const insert = byId<HTMLFormElement>(document.getElementById("insert"));
const insertName = byId<HTMLSelectElement>(
  document.getElementById("insert-name"),
);
const extract = byId<HTMLFormElement>(document.getElementById("extract"));
const extractName = byId<HTMLInputElement>(
  document.getElementById("extract-name"),
);
const note = byId<HTMLElement>(document.getElementById("note"));
// Focus can be moved to these by "Edit in the inspector".
heading.tabIndex = -1;
empty.tabIndex = -1;

/** The element the panel is drawn for, as the server last described it. It
    stays while the next one is read, as its controls do. */
let shown: Details | null = null;
/** Counts selections, so an answer for an earlier one is dropped. */
let turn = 0;
/** The site's tokens, read with each selection; null when unread. */
let tokens: Tokens | null = null;
/** The variant list's choice that opens the form for a new one. */
const NEW_VARIANT = "+new";
const KIND_LABEL: Record<string, string> = {
  color: "Colors",
  length: "Lengths",
  font: "Fonts",
};

const clone = (template: HTMLTemplateElement): HTMLElement =>
  byId(
    (template.content.cloneNode(true) as DocumentFragment)
      .firstElementChild as HTMLElement | null,
  );
const part = <T extends HTMLElement>(element: HTMLElement, name: string): T =>
  byId<T>(element.querySelector<HTMLElement>(`[data-part="${name}"]`));

/**
 * The element the panel's controls change. Every change keeps the subject it
 * was made for, and the server's answer moves the subject to the element's
 * new place and version, so a change that waited is made to that element and
 * never to the one selected since. `at` is null once the element is gone.
 * Its first version is the one the page was drawn from (lib/menu.ts, Drawn).
 *
 * A look (a variant) is the one exception: it is named, not found by its
 * place, so a change to it carries the value it was changed from (`styles`).
 */
interface Subject {
  at: string | null;
  version: string;
  /** True once a Delete took it out of the file. */
  removed?: boolean;
  /** The variant it picks, and that variant's styles as the file last had
      them: a style is set only over the value it was changed from. */
  look?: string;
  styles?: Record<string, string>;
  /** How many of its changes are not answered yet. */
  saving?: number;
  /** True while one of them takes it from its place: another element is then
      drawn there before the panel hears of it. */
  leaving?: boolean;
}
let subject: Subject | null = null;

/* ---- The panel waits: it is not drawn again under the person's hands ---- */

/**
 * The rule: while the panel is in use, or a change it made is on its way, it
 * is not drawn again for the same element. The selection is read and drawn
 * once, when that has settled. So a field is never replaced with text in it,
 * and what a save left half-way (written, not answered) is never shown.
 *
 * In use is: a field with the keyboard holds text not sent yet, or a button
 * is held down (its click is still to come). Settled is: every change is
 * answered, and no field holds a text refused since the element was selected.
 *
 * Another element does not wait for an answer: what was typed is sent for its
 * own element first (see studio:pick), and the panel shows the new one. The
 * same one selected again does, so what was typed in it stays.
 */
type Field = HTMLInputElement | HTMLTextAreaElement;
/** What the file has for a field. Its `defaultValue` is the text last sent. */
const inFile = new WeakMap<Field, string>();
/** The texts that were refused, and why. Each stays in its field, marked, and
    its reason in the note, until the field is sent again, a change asked for
    after the refusal is saved, or something is selected. One sent before the
    latest selection does not stay: the element is shown as the file has it. */
interface Refused {
  text: string;
  why: string;
}
const refused = new Map<Field, Refused>();
/** Why words typed were not saved, with the words (see `typedIn` and `commit`).
    Selecting something takes them from their field, so the note keeps them, to
    copy, until the field is sent again or a later change is saved. */
const unsaved = new Set<string>();
/** Keep words that were not saved, asked for then. They hold Undo by its key
    back (studio-canvas, "What the keys are for"). */
function keepWords(said: string, asked: number): void {
  unsaved.add(said);
  note.dataset.unsaved = String(asked);
}
/** What else the changes since the last one was asked for have to say: why
    one was not made, or what a save hook said (it was saved; its backup or
    history may be missing). It stays through the readings that follow. */
const notices = new Set<string>();
/** True while a button is held down. */
let pressing = false;
/** True when the selection is to be read and drawn once the panel settles. */
let waiting = false;

const isField = (element: Element | null): element is Field =>
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLInputElement && element.type !== "checkbox");

function inUse(): boolean {
  const field = document.activeElement;
  return (
    pressing ||
    (inspector.contains(field) &&
      isField(field) &&
      field.value !== field.defaultValue)
  );
}
/** True when the selection is the element the panel is drawn for. */
const isShown = (pick: Pick): boolean =>
  drawnFor === selections || (subject?.at === pick.at && !subject.leaving);

/** Wait with the selection, by the rule above. */
function mustWait(pick: Pick): boolean {
  const same = isShown(pick);
  if (!inUse() && !(same && (subject?.saving || refused.size > 0)))
    return false;
  waiting = true;
  // What is asked for the selection meanwhile is for the element shown.
  if (same) drawnFor = selections;
  return true;
}

/** Draw the selection again if that was waiting (`show` waits on, if it must). */
function settle(): void {
  if (waiting) reading = show(lastPick);
}
inspector.addEventListener("focusout", settle);
/** A press on a button, or on a switch, from the hand or the Space key, until
    its click. Leaving the button ends it too: let go over a frame, or under a
    system menu, it is not heard here. */
function press(target: EventTarget | null, endings: string[]): void {
  const button = (target as Element).closest("button, [type=checkbox]");
  if (!button) return;
  pressing = true;
  const heard = new AbortController();
  const end = (event: Event) => {
    const to = (event as PointerEvent).relatedTarget as Node | null | undefined;
    if (to && button.contains(to)) return;
    heard.abort();
    // The click comes right after, in the same task.
    setTimeout(() => {
      pressing = false;
      settle();
    });
  };
  for (const ending of endings) button.addEventListener(ending, end, heard);
}
inspector.addEventListener("pointerdown", ({ target }) =>
  press(target, ["pointerup", "pointercancel", "pointerout"]),
);
inspector.addEventListener("keydown", ({ key, repeat, target }) => {
  if (key === " " && !repeat) press(target, ["keyup", "blur"]);
});

/** The note: what is to be said, each in a line of its own, or `otherwise`. */
function drawNote(otherwise = ""): void {
  const whys = [...refused.values()].map(({ why }) => why);
  // A reason said with the words typed is not said without them too.
  const said = [...unsaved];
  const alone = [...whys, ...notices].filter(
    (each) => !said.some((one) => one.startsWith(each)),
  );
  const lines = [...said, ...new Set(alone)];
  if (lines.length === 0 && otherwise !== "") lines.push(otherwise);
  const before = [...note.children].map((line) => line.textContent);
  if (unsaved.size === 0) delete note.dataset.unsaved;
  note.replaceChildren(
    ...lines.map((each) => {
      const line = document.createElement("p");
      line.textContent = each;
      return line;
    }),
  );
  if (lines.some((each) => !before.includes(each)))
    document.dispatchEvent(new Event("studio:noted"));
}

/** Show what the file has in a field. */
function fill(field: Field, value: string): void {
  field.value = value;
  // As the field holds it: a control may tidy what it is given.
  field.defaultValue = field.value;
  inFile.set(field, field.value);
  field.removeAttribute("aria-invalid");
}

/** Refused texts go from their fields, which show what the file has, unless
    they were changed since. */
function letRefusedGo(these: Iterable<[Field, Refused]>): void {
  for (const [field, each] of [...these]) {
    if (refused.get(field) !== each) continue;
    refused.delete(field);
    field.removeAttribute("aria-invalid");
    if (field.value === each.text) field.value = field.defaultValue;
  }
}
/** A field's refused text is sent again, or put back by hand. */
function forgetRefused(field: Field): void {
  const was = refused.get(field);
  if (!was) return;
  refused.delete(field);
  field.removeAttribute("aria-invalid");
  unsaved.delete(was.why);
  notices.delete(was.why);
  drawNote();
}

/** Saves a text, or a change; answers why it was not saved, "" when it was. */
type Save = (text: string) => Promise<string>;

/**
 * Send what a field holds, to be saved. Refused, a typed text stays, marked;
 * a color goes back, for a swatch shows only what is saved. When something was
 * selected since, a text goes back too, and the note has it.
 */
async function commit(field: Field, save: Save): Promise<string> {
  const text = field.value;
  const asked = performance.now();
  const sentIn = selections;
  forgetRefused(field);
  field.defaultValue = text;
  keepPreview();
  let why = await save(text);
  if (why === "") inFile.set(field, text);
  else {
    // Unless a later text was sent: that one's answer decides.
    if (field.defaultValue === text) field.defaultValue = inFile.get(field)!;
    const typed = field.type !== "color";
    if (field.value === text) {
      if (typed && field.isConnected && sentIn === selections) {
        refused.set(field, { text, why });
        field.setAttribute("aria-invalid", "true");
      } else {
        field.value = field.defaultValue;
        if (typed && text.trim() !== "" && !unsaved.has(why)) {
          why = withTyped(why, text);
          keepWords(why, asked);
          drawNote();
        }
      }
    }
    preview(previewing);
  }
  return why;
}

/** Run when a field is left. When the window is (to copy a value from another
    program), the field is not: it still has the keyboard when the person is
    back, and what is half-typed in it is not for the file yet. */
const onLeaving = (field: Field, left: () => void): void =>
  field.addEventListener("blur", () => {
    if (document.activeElement !== field) left();
  });

/** Save a field when it is left, or Enter is pressed: what it holds, once. */
function saves(field: Field, save: Save): void {
  const leave = () => {
    if (field.value === refused.get(field)?.text) return;
    if (field.value !== field.defaultValue) void commit(field, save);
    else {
      clearPreview();
      forgetRefused(field);
    }
  };
  field.addEventListener("change", leave);
  onLeaving(field, leave);
}

/** A change as `/api/element` takes it (src/element.ts checks it). */
type Change = { op?: string } & Record<string, unknown>;

/** How long a reading may take. */
const READ_MS = 10_000;

/** What the server answers to a change. */
interface Answer {
  at?: string | null;
  version?: string;
  /** The value a variant's style has in the file now. */
  value?: string;
  error?: string;
  warnings?: string[];
}

/** Send a change. With no answer, or one that is not the studio's, the file
    may be written or not, and `error` says so. */
async function post(
  place: LinePlace,
  path: string,
  body: object,
): Promise<Answer> {
  try {
    const response = await sendInPlace(place, path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await response.json()) as Answer;
    return response.ok
      ? data
      : { error: data.error ?? `The studio answered ${response.status}.` };
  } catch {
    return { error: NO_ANSWER };
  }
}

/**
 * Wait until the selection is read. A redrawn frame asks for another
 * reading, which replaces the one in progress, so the last one counts.
 */
async function selectionRead(): Promise<void> {
  let last: Promise<void>;
  do {
    last = reading;
    await last;
  } while (last !== reading);
}

/** Make a change in its turn (lib/saved.ts), and say in the note what came of
    it. The panel waits for its answer. */
function make(
  run: (place: LinePlace) => Promise<string>,
  place = takePlace(),
): Promise<string> {
  const target = subject;
  const older = [...refused];
  const olderWords = [...unsaved];
  notices.clear();
  drawNote();
  if (target) target.saving = (target.saving ?? 0) + 1;
  const ran = inTurn(run, place).catch((error: Error) => error.message);
  const sent = ran.then((why) => {
    if (target?.saving && --target.saving === 0) target.leaving = false;
    if (why === "") {
      letRefusedGo(older);
      for (const each of olderWords) unsaved.delete(each);
    } else notices.add(why);
    drawNote();
    return why;
  });
  // After what the field does with the answer.
  void sent.then(() => setTimeout(settle));
  return sent;
}

/** The words a change writes, which a refusal repeats: an element's text, a
 * prop, a setting that is not a switch. A style value or a name is short and
 * stays in its field, so it is repeated only when that is gone (`commit`). */
function typedIn({ op, text, value }: Change): string {
  if (op === "text") return String(text);
  if (op !== "prop" && op !== "setting") return "";
  return typeof value === "string" && value !== "on" && value !== "off"
    ? value
    : "";
}

/**
 * Change the panel's element, in its turn: a quick second click is never
 * dropped. Answers why it was not saved, "" when it was.
 */
function change(body: Change, taken = takePlace()): Promise<string> {
  const target = subject;
  if (target && (body.op === "step" || body.op === "remove"))
    target.leaving = true;
  return make(async (place) => {
    if (!target) return "Select an element first, then try once more.";
    const why = await send(place, target, body);
    if (why === "") return "";
    // A list or a switch shows what was picked at once: it is drawn as the
    // file has it.
    waiting = true;
    const typed = typedIn(body);
    if (typed === "") return why;
    const said = withTyped(why, typed);
    keepWords(said, place.asked);
    return said;
  }, taken);
}

/** The value as CSS reads it: `#FFF` and `#fff` are one, in a `var()` too. */
function asCss(property: string, value: string): string {
  const { style } = document.createElement("i");
  const tidy = tidyValue(value);
  style.setProperty(property, tidy);
  return style.getPropertyValue(property) || tidy;
}

/** Send a change for an element, and tell the canvas its new mark. */
async function send(
  place: LinePlace,
  target: Subject,
  body: Change,
): Promise<string> {
  const { at: from, version, look } = target;
  // Deleted: a second Delete has nothing left to do. Otherwise its place is
  // not known (moved beside its twin), and the change is not made unsaid.
  if (from === null) {
    return target.removed && body.op === "remove"
      ? ""
      : "The last change was not made. Select the element again, then try once more.";
  }
  const property = body.op === "variant-style" ? String(body.property) : "";
  const was = target.styles?.[property] ?? "";
  const data = await post(place, "/api/element", {
    at: from,
    version,
    was,
    ...body,
  });
  if (data.error !== undefined || data.version === undefined) {
    const why = data.error ?? "The studio gave no version.";
    return target === subject && drawnFor === selections
      ? why
      : `The change to the element selected before was not made. ${why}`;
  }
  for (const each of data.warnings ?? []) notices.add(each);
  const at = data.at ?? null;
  // What the file has now is what was sent, as a save hook that formats the
  // file writes it. Another value is someone else's, and not to be set over.
  const sent = String(body.value ?? "");
  const written = data.value ?? sent;
  const ours = asCss(property, written) === asCss(property, sent);
  // The same place in the same version is the same element, also when it was
  // selected again while the change waited; the same of a variant's style.
  for (const one of new Set([target, subject])) {
    if (one?.at === from && one.version === version)
      Object.assign(one, {
        at,
        version: data.version,
        removed: body.op === "remove",
      });
    if (
      property &&
      one?.styles &&
      one.look === look &&
      (one.styles[property] ?? "") === was
    )
      one.styles[property] = ours ? written : sent;
  }
  // What is shown and not saved yet follows the element to its new place.
  if (previewing) preview(previewing);
  document.dispatchEvent(
    new CustomEvent("studio:changed", {
      detail: { from, was: version, at, version: data.version },
    }),
  );
  return "";
}

/**
 * Set a site token from its swatch, through set_tokens' own path
 * (`POST /api/tokens`), in turn with the other changes. `next` makes the new
 * value from the one the token has by then. The server refuses the change when
 * the stylesheet has another. Saved, the frames reload from the stylesheet and
 * the element is read again, so the rows show the token as it is now.
 */
const changeToken = (
  token: Token,
  next: (was: string) => string,
): Promise<string> =>
  make(async (place) => {
    const { name, value: was } = token;
    const value = next(was);
    const data = await post(place, "/api/tokens", { name, value, was });
    if (data.error !== undefined) return data.error;
    for (const each of data.warnings ?? []) notices.add(each);
    token.value = value;
    waiting = true;
    return "";
  });

/* ---- The color picker: a swatch per color, previewed live ---- */

/** A value the frames show that is not saved: a picked color, a step. */
type Preview = { property: string; value: string; variant: string | null };
let previewing: Preview | null = null;

/** Show a value in every frame before it is saved, or (null) clear it. */
function preview(detail: Preview | null): void {
  previewing = detail;
  document.dispatchEvent(
    new CustomEvent("studio:preview", {
      detail: detail && { at: subject?.at, ...detail },
    }),
  );
}

/** Clear a preview that was never saved; a saved one is left to the reload. */
const clearPreview = (): void => {
  if (previewing) preview(null);
};

/** The value shown is being saved: the frames reload from the file, and the
    preview is theirs to drop, with no flash of the old value in between. */
function keepPreview(): void {
  if (!previewing) return;
  previewing = null;
  document.dispatchEvent(new Event("studio:preview-saved"));
}

const SIDE_LABEL = { light: "Light", dark: "Dark" };

/**
 * One swatch: the browser's own color input, drawn as a square of the
 * color, named `Pick a color for <property>`. The rules:
 * - `input` (the person drags in the picker): every frame shows the color
 *   at once; nothing is written.
 * - `change` (the picker commits): the value is saved through `save`. A
 *   color equal to the one drawn saves nothing. A refused save (the file
 *   changed since it was drawn, an invalid value) says why in the note and
 *   clears the preview, so the canvas never shows a color that is not in
 *   the file.
 * - The swatch loses the keyboard with no commit (the picker was
 *   dismissed): the preview is cleared and the swatch shows its color
 *   again.
 * A part with no plain color gets a mark with the reason in place of the
 * input (color.ts states which colors a picker can hold).
 */
function swatchFor(
  property: string,
  swatch: Swatch,
  previewAs: { property: string; variant: string | null },
  save: Save,
): HTMLElement {
  const suffix = swatch.side ? `-${swatch.side}` : "";
  const side = swatch.side ? ` (${swatch.side})` : "";
  if (swatch.why !== "") {
    const none = document.createElement("span");
    none.className = "no-swatch";
    none.setAttribute("role", "img");
    none.title = `No color picker for ${property}${side}: ${swatch.why}. Type the value.`;
    none.setAttribute("aria-label", none.title);
    none.dataset.testid = `studio-inspector-${property}-no-pick${suffix}`;
    return none;
  }
  const input = document.createElement("input");
  input.type = "color";
  // A row just added has no color yet: the swatch is drawn empty, and the
  // picker opens on black.
  input.className = "swatch";
  if (swatch.hex === null) input.dataset.unset = "";
  fill(input, swatch.hex ?? "#000000");
  input.setAttribute("aria-label", `Pick a color for ${property}${side}`);
  input.title = `Pick a color for ${property}${side}`;
  input.dataset.testid = `studio-inspector-${property}-pick${suffix}`;
  input.addEventListener("input", () =>
    preview({ ...previewAs, value: input.value }),
  );
  input.addEventListener("change", () => {
    // Black is a pick too when no color was drawn.
    if (input.value !== input.defaultValue || "unset" in input.dataset)
      void commit(input, save);
    else clearPreview();
  });
  onLeaving(input, () => {
    input.value = input.defaultValue;
    clearPreview();
  });
  return input;
}

/**
 * The color controls of a style row (color.ts `pickerFor` decides which
 * rows have them): one swatch inside the field, at its start, for a value
 * that is one color; for `light-dark()`, a line under the field with a
 * swatch for each side, labeled Light and Dark. A value that names a site
 * token edits the token, and the line says so before a pick is made:
 * every use of the token changes, not only this rule.
 */
function addSwatches(
  row: HTMLElement,
  property: string,
  value: string,
  save: Save,
): void {
  const field = part<HTMLInputElement>(row, "value");
  const picker = pickerFor(property, value, tokens?.tokens ?? []);
  if (!picker) return;
  const { token } = picker;
  const variant = shown?.variant?.current ?? null;
  const swatches = picker.swatches.map((swatch) =>
    swatchFor(
      property,
      swatch,
      // A light-dark() pick is previewed as the picked color alone, so it
      // shows in whichever scheme the frame is in.
      { property: token ? token.name : property, variant },
      (hex) => {
        // Made from the value as it is by then: another side may have been
        // picked, or a value typed, since these swatches were drawn.
        const next = (value: string) =>
          lightDark(value) ? pickedValue({ value }, swatch, hex) : hex;
        if (token && tokenOf(field.defaultValue) === token.name)
          return changeToken(token, next);
        field.value = next(field.defaultValue);
        return commit(field, save);
      },
    ),
  );
  const [first] = picker.swatches;
  if (first!.side === null) {
    field.before(swatches[0]!);
    if (!token) return;
  }
  const under = document.createElement("div");
  under.className = "picks";
  if (first!.side !== null) {
    const pair = document.createElement("div");
    pair.className = "pair";
    pair.dataset.row = "";
    for (const [index, swatch] of swatches.entries()) {
      // A label with its swatch: the word names the input it holds.
      const label = document.createElement(
        swatch instanceof HTMLInputElement ? "label" : "span",
      );
      label.className = "pick";
      label.append(SIDE_LABEL[picker.swatches[index]!.side!], swatch);
      pair.append(label);
    }
    under.append(pair);
  }
  if (token) {
    const says = document.createElement("p");
    says.className = "where";
    says.dataset.testid = `studio-inspector-${property}-token-note`;
    says.textContent = say(
      `This is one of your site's saved colors: changing it changes it everywhere.`,
      `A pick changes the token ${token.name} in ${token.file}: every use of it changes.`,
    );
    under.append(says);
  }
  row.after(under);
}

/**
 * The site's tokens as choices for a style property: those whose kind fits
 * it first, then every other one under "Other", so none is hidden.
 */
function tokenChoices(select: HTMLSelectElement, property: string): void {
  const all = tokens?.tokens ?? [];
  const kinds = tokens?.fits[property] ?? [];
  const option = (token: Token) =>
    new Option(
      `${token.name}: ${token.value.length > 28 ? `${token.value.slice(0, 27)}…` : token.value}`,
      token.name,
    );
  const group = (label: string, list: Token[]) => {
    const element = document.createElement("optgroup");
    element.label = label;
    element.append(...list.map(option));
    return element;
  };
  const fit = all.filter((token) => kinds.includes(token.kind));
  const other = all.filter((token) => !kinds.includes(token.kind));
  select.replaceChildren(
    new Option("Token…", ""),
    ...(fit.length > 0
      ? [group(kinds.map((kind) => KIND_LABEL[kind] ?? kind).join(", "), fit)]
      : []),
    ...(other.length > 0 ? [group("Other", other)] : []),
  );
}

/** One prop: its label above its field, saved when the value is committed. */
function addProp(
  name: string,
  value: string,
  placeholder: string,
  save: Save,
): void {
  const row = clone(prop);
  part(row, "name").textContent = say(humanize(name), name);
  const input = part<HTMLInputElement>(row, "value");
  fill(input, value);
  input.placeholder = placeholder;
  input.dataset.testid = `studio-inspector-${name}`;
  saves(input, save);
  props.append(row);
}

/**
 * One setting of the selected element (src/settings.ts): a field, a list
 * of choices or a switch, saved when the value is committed. One the
 * component fills from a prop is shown, not changed: it says where it is
 * set instead.
 */
function addSetting(setting: Setting): void {
  const body = (value: string | null) => ({
    op: "setting",
    name: setting.name,
    value,
  });
  const name = say(setting.plain, setting.name);
  const testid = `studio-inspector-setting-${setting.name}`;
  if (setting.input === "switch" && setting.prop === null) {
    const row = clone(settingSwitch);
    part(row, "name").textContent = name;
    const box = part<HTMLInputElement>(row, "value");
    // On when it is written as its "on" value: target="_self" is not "a
    // new tab". A switch whose "on" is the bare attribute is on when there.
    box.checked =
      setting.value !== null &&
      (setting.on === "" || setting.value === setting.on);
    box.dataset.testid = testid;
    box.addEventListener(
      "change",
      () => void change(body(box.checked ? "on" : "off")),
    );
    settings.append(row);
    return;
  }
  const row = clone(settingField);
  part(row, "name").textContent = name;
  const input = part<HTMLInputElement>(row, "value");
  const select = part<HTMLSelectElement>(row, "choice");
  const hint = part(row, "hint");
  if (setting.prop !== null) {
    input.disabled = true;
    input.dataset.testid = testid;
    hint.textContent = say(
      `Filled in where this block is used: its "${humanize(setting.prop)}" content.`,
      `Filled from the prop "${setting.prop}" (data-bascik-attr-${setting.name}): set it on the component's tag.`,
    );
    hint.hidden = false;
  } else if (setting.input === "choice") {
    input.remove();
    select.hidden = false;
    select.dataset.testid = testid;
    const choices = setting.choices ?? [];
    select.replaceChildren(
      new Option(say("Not set", "(not set)"), ""),
      ...choices.map((each) => new Option(each, each)),
      // A value the author wrote that is not in the list is kept, shown.
      ...(setting.value !== null && !choices.includes(setting.value)
        ? [new Option(setting.value, setting.value)]
        : []),
    );
    select.value = setting.value ?? "";
    select.addEventListener(
      "change",
      () => void change(body(select.value === "" ? null : select.value)),
    );
  } else {
    select.remove();
    fill(input, setting.value ?? "");
    input.dataset.testid = testid;
    if (setting.input === "address") {
      input.inputMode = "url";
      input.spellcheck = false;
    }
    saves(input, (value) => change(body(value)));
  }
  if (setting.hint && setting.prop === null) {
    hint.textContent = setting.hint;
    hint.hidden = false;
  }
  settings.append(row);
}

/** What saves a style property of the rule shown; set by addStyleFields. */
let saveStyle: (property: string, value: string) => Promise<string> = () =>
  Promise.resolve("");

/**
 * One style row: the property, its value field with the token choice
 * attached, and a remove button. A row the rule does not set yet (just
 * added) writes nothing until a value is committed.
 */
/** The spacing rows whose four sides are open, kept across redraws. */
const openSides = new Set<string>();
/** The properties that set four sides, shown as four fields on request. */
const SPACING = new Set(["padding", "margin"]);
const NUDGE_HINT =
  "Arrow up and down change the number (Shift: larger steps, Alt: smaller)";

/**
 * Let the arrow keys step the number the caret is on (lib/numbers.ts).
 * The canvas shows each step as it is made (`show`); the value is saved as
 * typed text is (`saves`), and Escape puts back the text last saved or sent.
 */
function nudgeable(
  input: HTMLInputElement,
  show: (value: string) => void,
  save: Save,
): void {
  saves(input, save);
  input.title = NUDGE_HINT;
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const next = nudge(
        input.value,
        input.selectionStart ?? input.value.length,
        event.key === "ArrowUp" ? 1 : -1,
        event.shiftKey ? "big" : event.altKey ? "fine" : "step",
      );
      if (!next) return;
      event.preventDefault();
      input.value = next.value;
      input.setSelectionRange(next.start, next.end);
      input.dispatchEvent(new Event("input"));
      show(input.value);
    } else if (event.key === "Enter" && previewing) {
      // The browser saves a typed text itself, but not a step.
      void commit(input, save);
    } else if (event.key === "Escape" && previewing) {
      input.value = input.defaultValue;
      input.dispatchEvent(new Event("input"));
      clearPreview();
    }
  });
}

function addStyleRow(property: string, value: string, added = false): void {
  const row = clone(field);
  // Just added, with nothing sent yet: draw() adds it again.
  if (added) row.dataset.added = "";
  const input = part<HTMLInputElement>(row, "value");
  part(row, "name").textContent = say(styleName(property), property);
  // The row's name is drawn beside the field; the field carries it too.
  input.setAttribute("aria-label", property);
  row.dataset.property = property;
  fill(input, value);
  input.dataset.testid = `studio-inspector-${property}`;
  const variantNow = shown?.variant?.current ?? null;
  const show = (next: string) =>
    preview({ property, variant: variantNow, value: next });
  const save = (next: string) => {
    delete row.dataset.added;
    return saveStyle(property, next);
  };
  nudgeable(input, show, save);
  // Padding and margin: the four sides, each in a field of its own.
  const sides = SPACING.has(property) ? sidesOf(value) : null;
  // Under the row, not in it: a row is one line (name, field, remove).
  const under = sides ? clone(sidesTemplate) : null;
  if (sides && under) {
    const each = part<HTMLButtonElement>(under, "each");
    const fields = part(under, "sides");
    each.hidden = false;
    each.dataset.testid = `studio-inspector-${property}-each`;
    const open = (on: boolean) => {
      each.setAttribute("aria-expanded", String(on));
      fields.hidden = !on;
      if (on) openSides.add(property);
      else openSides.delete(property);
    };
    open(openSides.has(property));
    each.addEventListener("click", () => open(!openSides.has(property)));
    const boxes = [0, 1, 2, 3].map((side) =>
      part<HTMLInputElement>(under, `side-${side}`),
    );
    const NAMES = ["top", "right", "bottom", "left"];
    boxes.forEach((box, index) => {
      // Its side, in the row's value as it is by now.
      const composed = () => {
        const now: Sides = [...(sidesOf(input.defaultValue) ?? sides)];
        now[index] = box.value;
        return shorthandOf(now);
      };
      const saveSide = (side: string): Promise<string> => {
        if (isOneSide(side)) {
          input.value = composed();
          return commit(input, save);
        }
        return make(() =>
          Promise.resolve(
            `${property} ${NAMES[index]} takes one value, such as 8px or a token. "${side}" is more than one.`,
          ),
        );
      };
      fill(box, sides[index]!);
      box.setAttribute("aria-label", `${property} ${NAMES[index]}`);
      box.dataset.testid = `studio-inspector-${property}-${NAMES[index]}`;
      nudgeable(box, () => show(composed()), saveSide);
    });
  }
  const remove = part<HTMLButtonElement>(row, "remove");
  remove.setAttribute("aria-label", `Remove ${property}`);
  remove.title = `Remove ${property}`;
  remove.dataset.testid = `studio-inspector-${property}-remove`;
  remove.addEventListener("click", () => {
    // Set in the file, or sent to it: an empty value takes the declaration
    // off. Only added here: the row goes, and nothing is written.
    if (!("added" in row.dataset)) void saveStyle(property, "");
    else {
      clearPreview();
      row.remove();
      under?.remove();
      offerStyles();
      addStyle.focus();
    }
  });
  const select = part<HTMLSelectElement>(row, "token");
  if ((tokens?.tokens.length ?? 0) > 0) {
    tokenChoices(select, property);
    select.hidden = false;
    select.setAttribute("aria-label", `Token for ${property}`);
    select.title = `Token for ${property}`;
    select.dataset.testid = `studio-inspector-${property}-token`;
    const showToken = () => {
      const named = tokenOf(input.value);
      select.value =
        named && tokens!.tokens.some((token) => token.name === named)
          ? named
          : "";
    };
    showToken();
    input.addEventListener("input", showToken);
    select.addEventListener("change", () => {
      if (select.value === "") return;
      input.value = `var(${select.value})`;
      void commit(input, save);
    });
  }
  styles.append(row);
  if (under) styles.append(under);
  addSwatches(row, property, value, save);
}

/**
 * "Add a style" offers the settings that have no row yet: the ones that fit
 * the selected element first, under its kind's name, then the rest
 * (lib/kinds.ts). A rule may set others; those are shown as rows too.
 */
function offerStyles(): void {
  const taken = [...styles.children]
    .map((row) => (row as HTMLElement).dataset.property)
    .filter((name): name is string => name !== undefined);
  // A variant's rule and a component root's are the root element's: the
  // tag selected is the component's, so its kind is a box.
  const { kind, first, more } = offersFor(shown?.tag ?? "div", taken);
  const options = (names: string[]) =>
    names.map((name) => new Option(say(styleName(name), name), name));
  const group = (label: string, names: string[]) => {
    const made = document.createElement("optgroup");
    made.label = label;
    made.append(...options(names));
    return made;
  };
  addStyle.replaceChildren(
    new Option(say("Add a design setting…", "Add a style…"), ""),
    ...(first.length > 0
      ? [group(say(KIND_NAME[kind].plain, KIND_NAME[kind].advanced), first)]
      : []),
    ...(more.length > 0 ? [group("More", more)] : []),
  );
  addStyle.dataset.kind = kind;
  addStyle.hidden = first.length + more.length === 0;
}
addStyle.addEventListener("change", () => {
  if (addStyle.value === "") return;
  const property = addStyle.value;
  addStyleRow(property, "", true);
  offerStyles();
  byTestId(`studio-inspector-${property}`)?.focus();
});

/** The style rows for one rule (what it sets, then the ones `added` here and
    not sent yet), each saved through `save`. */
function addStyleFields(
  rule: Record<string, string>,
  added: string[],
  save: (property: string, value: string) => Promise<string>,
): void {
  saveStyle = save;
  for (const [property, value] of Object.entries(rule)) {
    if (value !== "") addStyleRow(property, value);
  }
  for (const property of added) {
    if (!rule[property]) addStyleRow(property, "", true);
  }
  offerStyles();
  // Say where the tokens come from when there are none, so an empty list
  // is not a mystery.
  if (tokens === null) {
    tokensNote.textContent =
      "The site's design tokens could not be read: the fields take raw values.";
  } else if (tokens.tokens.length === 0) {
    tokensNote.textContent = `No design tokens found. The studio looks for custom properties on :root and html in the stylesheets the pages and components link from src/pages: ${
      tokens.stylesheets.length > 0
        ? tokens.stylesheets.join(", ")
        : "none are linked"
    }.${tokens.skipped.length > 0 ? ` ${tokens.skipped.join(" ")}` : ""}`;
  } else {
    tokensNote.textContent = tokens.skipped.join(" ");
  }
  tokensNote.hidden = tokensNote.textContent === "";
}

/** The Variant control for a component's tag. */
function drawVariant(details: Details): void {
  const info = details.variant;
  variantGroup.hidden = info === null;
  if (newVariant.hidden) fill(newVariantName, "");
  if (info === null) return;
  variant.disabled = info.problem !== null;
  const current = info.current ?? "";
  variant.replaceChildren(
    new Option(say("Default look", "None"), "", false, current === ""),
    ...info.names.map(
      (name) =>
        new Option(say(humanize(name), name), name, false, name === current),
    ),
    // A variant the tag picks that the component does not define still
    // shows, as what is written.
    ...(current !== "" && !info.names.includes(current)
      ? [new Option(`${current} (not defined)`, current, false, true)]
      : []),
    new Option(say("New look…", "New variant…"), NEW_VARIANT),
  );
  if (!newVariant.hidden) variant.value = NEW_VARIANT;
  // A problem's text names files and CSS: in simple words it is said
  // plainly, and Advanced has the detail.
  variantWhere.textContent = info.problem
    ? say(
        "Its looks can't be changed here. Ask your AI assistant, or switch to Advanced to see why.",
        info.problem,
      )
    : say(
        `Pick how this ${humanize(info.component)} looks.${info.shared ? " Other sites that use this block get it too." : ""}`,
        `A look <${info.component}> defines, picked for this tag by data-variant. A variant styles the component's root element.${
          info.shared
            ? " Shared: other sites that use this folder get it too."
            : ""
        }`,
      );
}

/** Tell the canvas whether the element's words can be typed on the page. */
const sayEditable = ({ text, at, version }: Details): void => {
  document.dispatchEvent(
    new CustomEvent("studio:editable", {
      detail: text === null ? null : { at, version },
    }),
  );
};

const byTestId = (id: string): HTMLElement | null =>
  inspector.querySelector(`[data-testid="${CSS.escape(id)}"]`);

function draw(details: Details, pick: Pick): void {
  const same =
    subject?.at === details.at && subject.version === details.version;
  // A style added and still empty is not in the file: it is added again.
  const added =
    same && shown?.variant?.current === details.variant?.current
      ? ([...styles.children] as HTMLElement[])
          .filter((row) => "added" in row.dataset)
          .map((row) => row.dataset.property!)
      : [];
  // (A step of the path is a way to another element, not a control of it.)
  const active = document.activeElement as HTMLElement | null;
  const focused =
    panelElement.contains(active) && !path.contains(active) ? active : null;
  const caret = isField(focused)
    ? ([focused.selectionStart, focused.selectionEnd] as const)
    : null;
  shown = details;
  if (!subject || !same) subject = { at: details.at, version: details.version };
  const { component, current, style } = details.variant ?? {};
  subject.look = `${component} ${current}`;
  subject.styles = { ...style };
  drawnFor = selections;
  sayEditable(details);
  styleUsable(true);
  // Every field is drawn from the file.
  refused.clear();
  // Simple words name it as a visitor sees it; advanced, by its tag.
  heading.textContent = say(
    elementName(details.tag, details.component !== null),
    `<${details.tag}>`,
  );
  // "line 12" never breaks, so a long path never leaves its number alone.
  const line = document.createElement("span");
  line.className = "line";
  line.textContent = `line ${details.line}`;
  where.replaceChildren(`${details.file}, `, line);
  shared.hidden = !details.shared;
  drawOrigin(details);

  path.replaceChildren();
  for (const each of pick.path) {
    const item = clone(step);
    const button = part<HTMLButtonElement>(item, "step");
    // A tag with a hyphen is a component's (a custom element's name).
    button.textContent = say(
      elementName(each.tag, each.tag.includes("-")),
      each.tag,
    );
    button.setAttribute("aria-current", String(each.at === details.at));
    button.addEventListener("click", () =>
      document.dispatchEvent(
        new CustomEvent("studio:repick", { detail: { at: each.at } }),
      ),
    );
    path.append(item);
  }
  // A long path scrolls: show its end, the selected element.
  path.scrollLeft = path.scrollWidth;

  textGroup.hidden = details.text === null;
  fill(text, details.text ?? "");

  props.replaceChildren();
  // Every prop the component declares, then any other written on the tag.
  // An empty field is a prop not written: the component's default shows,
  // and is the field's placeholder.
  const names = [
    ...new Set([
      ...Object.keys(details.defaults),
      ...Object.keys(details.props),
    ]),
  ];
  propsGroup.hidden = names.length === 0;
  for (const name of names) {
    addProp(
      name,
      details.props[name] ?? "",
      details.defaults[name] ?? "",
      (value) =>
        change({ op: "prop", name, value: value === "" ? null : value }),
    );
  }

  settings.replaceChildren();
  settingsGroup.hidden = (details.settings ?? []).length === 0;
  for (const each of details.settings ?? []) addSetting(each);

  // Plain markup on a page can become a component; a component's tag, and
  // what is inside a component, already is one.
  const isTag = details.tag.includes("-");
  extract.hidden = details.kind !== "page" || isTag;

  // A new variant being named stays until it is made.
  if (!same || details.variant?.names.includes(newVariantName.value))
    newVariant.hidden = true;
  drawVariant(details);
  drawComponent(details);
  drawMoves(pick.place);
  drawAlign(details);
  clearPreview();
  styles.replaceChildren();
  tokensNote.hidden = true;
  const picked = details.variant;
  const rule =
    picked?.current && picked.problem === null
      ? picked.style
      : details.styleProblem === null
        ? details.style
        : null;
  // Never hidden to be shown again: hidden, it would lose the keyboard.
  addStyle.hidden = rule === null;
  // Say where a style change goes before it is made. A page's element has
  // none: the studio never writes a style attribute. A tag that picks a
  // variant edits that variant, in the component.
  if (picked?.current && picked.problem === null) {
    if (picked.style === null) {
      styleWhere.textContent = say(
        `This look isn't made yet. Make it with New look…, or pick another.`,
        `<${picked.component}> does not define the variant "${picked.current}". Make it with New variant…, or pick another.`,
      );
    } else {
      styleWhere.textContent =
        say(
          `Changes here change every ${humanize(picked.component)} with the look "${humanize(picked.current)}".`,
          `Variant ${picked.current} of ${picked.component}: every instance that picks it changes.`,
        ) +
        (picked.shared ? " Other sites that use this folder change too." : "");
      addStyleFields(picked.style, added, (property, value) =>
        change({
          op: "variant-style",
          variant: picked.current,
          property,
          value,
        }),
      );
    }
  } else if (details.style === null) {
    styleWhere.textContent = isTag
      ? say(
          "Its design is set inside the block: double-click it to change it.",
          "Styles live in the component. Double-click to edit the component's styles, or pick a variant for this one.",
        )
      : say(
          "Design is set on blocks. Save this as a reusable block below, then double-click it to change its design.",
          "Styles live in components. Make a component of this markup below, then double-click into it to style it.",
        );
  } else if (details.styleProblem !== null) {
    styleWhere.textContent = say(
      "Its design can't be changed here. Ask your AI assistant, or switch to Advanced to see why.",
      details.styleProblem,
    );
  } else {
    styleWhere.textContent = say(
      "Changes here show everywhere this block is used.",
      "In the component's own styles: every place it is used changes.",
    );
    addStyleFields(details.style, added, (property, value) =>
      change({ op: "style", property, value }),
    );
  }
  inspector.hidden = false;
  empty.hidden = true;
  keepKeyboard(focused, caret);
  void listComponents();
}

/**
 * The control that had the keyboard was drawn again: its new one gets it, at
 * the same caret. When the drawing took it away (a style taken off, a form
 * that did its work) or turned it off (Move up, at the top), a list near it
 * does, so the next Tab goes on from there: in a text the next key would type.
 */
function keepKeyboard(
  had: HTMLElement | null,
  caret: readonly [number | null, number | null] | null,
): void {
  const usable = (element: HTMLElement | null) =>
    element?.checkVisibility() && !element.matches(":disabled");
  if (!had || usable(had)) return;
  const again = byTestId(had.dataset.testid ?? "");
  const next = usable(again)
    ? again
    : [addStyle, variant, insertName, heading].find(usable);
  next?.focus();
  if (next === again && isField(again) && caret && caret[0] !== null)
    again.setSelectionRange(caret[0], caret[1]);
}

/** A component's tag: what it is, its slots, and the way in. */
function drawComponent(details: Details): void {
  const info = details.component;
  componentGroup.hidden = info === null;
  if (info === null) return;
  // Where it is defined, as a path (copied, so the code face); what Edit
  // inside does is the button's title, not a paragraph.
  componentWhere.textContent = info.file;
  slots.textContent =
    info.slots.length === 0
      ? "No slots: nothing goes between its tags."
      : `Slots: ${info.slots.join(", ")}. Fill them between its tags on this page, in View source.`;
}

/** The move buttons, named for where the element goes (moves.ts). */
function drawMoves(place: Place | null | undefined): void {
  for (const [button, move] of [
    [moveBack, movesFor(place)[0]],
    [moveAhead, movesFor(place)[1]],
  ] as const) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("d", ARROW[move.arrow]);
    line.setAttribute("fill", "none");
    line.setAttribute("stroke", "currentColor");
    line.setAttribute("stroke-width", "1.5");
    svg.append(line);
    button.replaceChildren(svg, move.label);
    button.disabled = move.blocked !== "";
    button.title = move.blocked || `${move.label}, past the element beside it`;
    button.dataset.by = String(move.by);
  }
}

/**
 * Text alignment, for an element whose styles the studio edits (inside a
 * component, or a variant): `text-align` in that rule; the button of the
 * value in use is pressed, and pressing it again takes it off.
 */
function drawAlign(details: Details): void {
  const rule = details.variant?.current ? details.variant.style : details.style;
  align.hidden = rule === null || details.styleProblem !== null;
  const now = rule?.["text-align"] ?? "";
  for (const button of align.querySelectorAll<HTMLButtonElement>("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.align === now));
  }
}
align.addEventListener("click", (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>(
    "button[data-align]",
  );
  if (!button || !shown) return;
  const value =
    button.getAttribute("aria-pressed") === "true" ? "" : button.dataset.align!;
  const picked = shown.variant;
  void (picked?.current && picked.style !== null && picked.problem === null
    ? change({
        op: "variant-style",
        variant: picked.current,
        property: "text-align",
        value,
      })
    : change({ op: "style", property: "text-align", value }));
});

/** Tell the canvas whether a block can be added below the selection
    (Insert, Block below this, lib/menu.ts). */
const sayInsertable = (): void => {
  document.dispatchEvent(
    new CustomEvent("studio:insertable", { detail: !insert.hidden }),
  );
};

function hide(): void {
  shown = null;
  subject = null;
  drawnFor = NONE;
  document.dispatchEvent(new CustomEvent("studio:editable", { detail: null }));
  extract.hidden = true;
  insert.hidden = true;
  sayInsertable();
  inspector.hidden = true;
  empty.hidden = false;
}

/** The selection as the canvas last gave it, to read it again. */
let lastPick: Pick | null = null;
/** Counts the selections, not the same element read again in its new place
 * or version: which one the panel is drawn for tells its element from another
 * that has the place now. */
let selections = 0;
const NONE = -1;
let drawnFor = NONE;

// The words changed (Simple or Advanced): the selection is drawn in them.
document.addEventListener("studio:mode", () => {
  if (!shown) return;
  waiting = true;
  settle();
});

/**
 * Read the selection and draw it, unless the panel must wait (its rule is
 * stated above).
 */
async function show(pick: Pick | null): Promise<void> {
  const mine = ++turn;
  lastPick = pick;
  waiting = false;
  if (pick === null) {
    hide();
    drawNote();
    return;
  }
  if (mustWait(pick)) return;
  try {
    const [response, read] = await Promise.all([
      fetch(
        `/api/element?${new URLSearchParams({ at: pick.at, version: pick.version })}`,
        { signal: AbortSignal.timeout(READ_MS) },
      ),
      readTokens(),
    ]);
    const data = (await response.json()) as Details & { error?: string };
    if (mine !== turn) return;
    // Used since the reading began: it is read again after that.
    if (mustWait(pick)) return;
    tokens = read;
    if (!response.ok) {
      // Someone else changed the file since the page was drawn (an agent, an
      // editor). Say so: a click that selects nothing without a word looks
      // broken. What a refused change said stays: it may hold the words that
      // were typed.
      hide();
      drawNote(data.error ?? "That could not be selected.");
      return;
    }
    // Where the person's own changes since the page was drawn have put it.
    const was = { at: pick.at, version: pick.version };
    const now = { at: data.at, version: data.version };
    if (subject?.at === was.at && subject.version === was.version)
      Object.assign(subject, now);
    lastPick = { ...pick, ...now };
    document.dispatchEvent(
      new CustomEvent("studio:described", { detail: { was, now } }),
    );
    draw(data, lastPick);
    drawNote();
  } catch {
    if (mine === turn) drawNote("The studio's server is not answering.");
  }
}

document.addEventListener("studio:pick", (event) => {
  const next = (event as CustomEvent<Pick | null>).detail;
  // Another selection, or none, and not the same element in its new place (a
  // change's answer, a redraw).
  if (!next?.follows) {
    // What a field holds is sent for the element it was typed for, or, a
    // color not picked yet, taken off the frames.
    const field = document.activeElement;
    if (inspector.contains(field) && isField(field)) field.blur();
    pressing = false;
    letRefusedGo(refused);
    // It answers what was said, but for words that were not saved. None is
    // selected after a Delete, whose own answer that is.
    if (next || subject?.at !== null) notices.clear();
    selections++;
  }
  reading = show(next);
});

/** The site's tokens, read each time something is selected, or null. */
async function readTokens(): Promise<Tokens | null> {
  try {
    const response = await fetch("/api/tokens", {
      signal: AbortSignal.timeout(READ_MS),
    });
    return response.ok ? ((await response.json()) as Tokens) : null;
  } catch {
    return null;
  }
}

variant.addEventListener("change", () => {
  if (variant.value === NEW_VARIANT) {
    newVariant.hidden = false;
    newVariantName.focus();
    return;
  }
  void pickLook({ op: "variant", name: variant.value || null });
});

/** The rows and the alignment are for the look picked before: off, until the
    panel is drawn for the new one. */
const styleGroup = byId<HTMLFieldSetElement>(
  document.getElementById("style-group"),
);
function styleUsable(on: boolean): void {
  styleGroup.disabled = !on;
  for (const button of align.querySelectorAll("button")) button.disabled = !on;
}
async function pickLook(body: Change): Promise<string> {
  styleUsable(false);
  const why = await change(body);
  if (why !== "" && shown) {
    drawVariant(shown);
    styleUsable(true);
  }
  return why;
}
newVariant.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!shown?.variant) return;
  const name = newVariantName.value;
  newVariantName.defaultValue = name;
  void pickLook({ op: "new-variant", name }).then((why) => {
    if (why) newVariantName.defaultValue = "";
  });
});
newVariantCancel.addEventListener("click", () => {
  newVariant.hidden = true;
  if (shown) drawVariant(shown);
  variant.focus();
});

/** The project's components, read each time something is selected. */
async function listComponents(): Promise<void> {
  try {
    const response = await fetch("/api/components");
    const all = (await response.json()) as { name: string }[];
    const chosen = insertName.value;
    insertName.replaceChildren(
      ...all.map(
        ({ name }) =>
          new Option(say(humanize(name), name), name, false, name === chosen),
      ),
    );
    // Nothing selected any more: there is nothing to add after.
    insert.hidden = shown === null || all.length === 0;
  } catch {
    insert.hidden = true;
  }
  sayInsertable();
}
insert.addEventListener("submit", (event) => {
  event.preventDefault();
  void change({ op: "insert", name: insertName.value });
});
extract.addEventListener("submit", (event) => {
  event.preventDefault();
  void change({ op: "extract", name: extractName.value }).then((why) => {
    // Refused, the name stays, to be changed.
    if (why === "") extractName.value = "";
  });
});
saves(text, (words) => change({ op: "text", text: words }));
for (const button of [moveBack, moveAhead]) {
  button.addEventListener(
    "click",
    () => void change({ op: "step", by: Number(button.dataset.by) }),
  );
}
/* ---- What made this block (src/origin.ts) ---- */

const origin = byId<HTMLElement>(document.getElementById("origin"));
const originPlain = byId<HTMLElement>(document.getElementById("origin-plain"));
const originAdvanced = byId<HTMLElement>(
  document.getElementById("origin-advanced"),
);
const originOpen = byId<HTMLButtonElement>(
  document.getElementById("origin-open"),
);

/** Only what the server knows is said; with no answer, nothing is. */
function drawOrigin(details: Details): void {
  origin.hidden = !details.origin;
  if (!details.origin) return;
  originPlain.textContent = details.origin.plain;
  originAdvanced.textContent = details.origin.advanced;
  originOpen.title = `Open ${details.origin.file} at line ${details.origin.line}`;
}
originOpen.addEventListener("click", () => {
  if (shown?.origin) {
    void openEditor({ file: shown.origin.file, line: shown.origin.line });
  }
});

viewSource.addEventListener("click", () => {
  if (shown) void openEditor(markFile(shown.at));
});
enterButton.addEventListener("click", () => {
  if (shown) document.dispatchEvent(new CustomEvent("studio:enter"));
});
componentSource.addEventListener("click", () => {
  if (shown?.component)
    void openEditor({ file: shown.component.file, line: 1 });
});

/** The reading of the selection in progress, which an action waits for. */
let reading: Promise<void> = Promise.resolve();

// The canvas's menus and keys act on the element selected when they were
// used, once it is read, and not on one selected while it was read.
document.addEventListener("studio:act", (event) => {
  const wanted = (event as CustomEvent<Change>).detail;
  if (drawnFor === selections) {
    void change(wanted);
    return;
  }
  const mine = selections;
  // Its place is from when it was asked for, not from when it can be made.
  const place = takePlace();
  void selectionRead().then(() => {
    if (mine === selections && drawnFor === selections) {
      void change(wanted, place);
      return;
    }
    place.leave();
    // Selected, it could not be read: the note says why, and that the change
    // was not made.
    if (mine === selections)
      notices.add(`That was not done. ${note.textContent}`);
    else if (subject)
      notices.add(
        "The change was not made: another element was selected first.",
      );
    drawNote();
  });
});
// Insert, Block below this: the list of blocks to add, with the keyboard.
document.addEventListener("studio:focus-insert", () => {
  void reading.then(() => {
    if (!insert.hidden) insertName.focus({ preventScroll: false });
  });
});
document.addEventListener("studio:focus-inspector", () => {
  void reading.then(() =>
    (inspector.hidden ? empty : heading).focus({ preventScroll: false }),
  );
});
document.addEventListener("studio:source", (event) => {
  void openEditor(
    (event as CustomEvent<{ file: string; line: number }>).detail,
  );
});

/* ---- The source editor: a file in the side panel, saved on request ---- */

const panelElement = byId<HTMLElement>(document.getElementById("panel"));
const editor = byId<HTMLElement>(document.getElementById("editor"));
const editorFile = byId<HTMLElement>(document.getElementById("editor-file"));
const editorText = byId<HTMLTextAreaElement>(
  document.getElementById("editor-text"),
);
const editorLabel = byId<HTMLElement>(document.getElementById("editor-label"));
const editorNote = byId<HTMLElement>(document.getElementById("editor-note"));
const editorUnsaved = byId<HTMLElement>(
  document.getElementById("editor-unsaved"),
);
const editorSave = byId<HTMLButtonElement>(
  document.getElementById("editor-save"),
);
const editorClose = byId<HTMLButtonElement>(
  document.getElementById("editor-close"),
);
const editorKeys = byId<HTMLElement>(document.getElementById("editor-keys"));
const editorRead = byId<HTMLElement>(document.getElementById("editor-read"));
const editorLines = byId<HTMLElement>(document.getElementById("editor-lines"));

/**
 * Simple mode shows the code to read and says who changes it (Collin, 14
 * Dec 2026: "their ChatGPT or Claude Code can do this for them ... we're
 * displaying and showing them what's going on"); Advanced edits it, saved
 * with Save or Ctrl/Cmd+S.
 */
function drawEditable(): void {
  const readOnly = mode() !== "advanced";
  editorText.readOnly = readOnly;
  editorRead.hidden = !readOnly;
  editorSave.hidden = readOnly;
  editorKeys.hidden = readOnly;
}
document.addEventListener("studio:mode", drawEditable);
drawEditable();

/** The gutter's numbers, one per line of the text. O(lines). */
let numbered = 0;
function drawLines(): void {
  const count = editorText.value.split("\n").length;
  if (count !== numbered) {
    numbered = count;
    editorLines.textContent = Array.from(
      { length: count },
      (_, index) => index + 1,
    ).join("\n");
  }
  editorLines.scrollTop = editorText.scrollTop;
}
editorText.addEventListener("scroll", () => {
  editorLines.scrollTop = editorText.scrollTop;
});
editorKeys.textContent = /Mac|iPhone|iPad/.test(navigator.platform)
  ? "⌘S saves"
  : "Ctrl+S saves";

/**
 * The open file. The rules:
 * - A save is explicit (the Save button, or Ctrl or Cmd with S), never
 *   automatic, and written only over the version opened, so an agent's change
 *   made meanwhile is never overwritten (the server refuses, and the note says
 *   what to do). Changes the person took back with Undo are not in its way
 *   (src/source-file.ts).
 * - Each Save has its own place in line (lib/saved.ts): it saves the text it
 *   was pressed on, over the version the save before it made.
 * - After Edit, Undo or Redo the file is read again. With nothing unsaved the
 *   editor shows what it holds now; unsaved text is kept, and the note says
 *   what happened.
 * - Typed text goes only when the person drops it: closing with changes not
 *   saved asks once (lib/leaving.ts), and the same file chosen again keeps
 *   them.
 */
interface OpenFile {
  /** Its name, as marks name files. */
  file: string;
  /** The text it had on disk when opened or last saved, as the text box shows
      it, and whether its lines end in CRLF there. */
  saved: string;
  crlf: boolean;
  version: string;
  /** How many saves of it are in line. */
  saving: number;
  /** What the last of them saves. */
  sent: string;
}
let open: OpenFile | null = null;
const closeAsked = new AskedOnce(editorClose);
/** Counts what is asked to be shown here, and each closing: a file read for
    an earlier one is not opened. */
let openings = 0;
/** The file the editor names and could not open, as Redo may bring it back. */
let missing = "";

const dirty = () => open !== null && editorText.value !== open.saved;

function drawDirty(): void {
  editorUnsaved.hidden = !dirty();
  editorSave.disabled = !dirty();
  closeAsked.clear();
  editorClose.textContent = "Close";
}

/** What `/api/file` answers to a reading. */
interface FileRead {
  text?: string;
  version?: string;
  error?: string;
}

function fillEditor(file: string, text: string, version: string): void {
  // The text box shows every line's end as \n.
  const saved = text.replace(/\r\n?/g, "\n");
  const crlf = text.includes("\r\n");
  open = { file, saved, crlf, version, saving: 0, sent: "" };
  missing = "";
  editorText.value = saved;
  editorNote.textContent = "";
  drawDirty();
  drawLines();
}

/** Text not saved stays: no file is opened over it, nor its own again. */
function keepsTyped(file: string): boolean {
  if (!dirty()) return false;
  showEditor();
  if (open!.file !== file)
    editorNote.textContent = `${open!.file} has changes that are not saved. Save or close it before opening another file.`;
  return true;
}

async function openEditor(where: {
  file: string;
  line: number;
}): Promise<void> {
  const mine = ++openings;
  if (keepsTyped(where.file)) {
    if (open!.file === where.file) goToLine(where.line);
    return;
  }
  const was = open?.version;
  let data: FileRead;
  let status = 0;
  try {
    const response = await fetch(
      `/api/file?${new URLSearchParams({ file: where.file })}`,
    );
    status = response.status;
    data = (await response.json()) as FileRead;
  } catch {
    data = {
      error: "The studio's server is not answering. The file was not opened.",
    };
  }
  // Something was typed meanwhile, or something else was asked for.
  if (mine !== openings || keepsTyped(where.file)) return;
  if (data.text === undefined || !data.version) {
    notOpened(where.file, data.error ?? `The studio answered ${status}.`);
    return;
  }
  // Typed and saved meanwhile: what was read is older than what is shown.
  const older =
    open?.file === where.file && (open.saving > 0 || open.version !== was);
  if (!older) fillEditor(where.file, data.text, data.version);
  editorFile.textContent = where.file;
  editorLabel.textContent = `Source of ${where.file}`;
  drawEditable();
  showEditor();
  drawLines();
  // A whole file (line 0, from the navigator) opens at its start with
  // nothing selected and the keyboard left where it was, so no key typed
  // next replaces a line.
  if (where.line <= 0) {
    editorText.setSelectionRange(0, 0);
    editorText.scrollTop = 0;
    editorLines.scrollTop = 0;
    return;
  }
  goToLine(where.line);
}

/** The element's line selected, so it is found at a glance, and scrolled into
    view. Line 0 is none: what is in view stays. */
function goToLine(line: number): void {
  if (line <= 0) return;
  const lines = editorText.value.split("\n");
  const start = lines
    .slice(0, line - 1)
    .reduce((sum, each) => sum + each.length + 1, 0);
  const end = start + (lines[line - 1]?.length ?? 0);
  editorText.focus();
  editorText.setSelectionRange(start, end);
  const lineHeight = parseFloat(getComputedStyle(editorText).lineHeight) || 18;
  editorText.scrollTop = Math.max(0, (line - 4) * lineHeight);
  editorLines.scrollTop = editorText.scrollTop;
}

/** A file that could not be opened: the editor says why, and holds nothing. */
function notOpened(file: string, why: string): void {
  open = null;
  missing = file;
  editorText.value = "";
  editorFile.textContent = file;
  editorNote.textContent = why;
  drawDirty();
  drawLines();
  showEditor();
}

function showEditor(): void {
  editor.hidden = false;
  panelElement.dataset.editing = "source";
}

function closeEditor(): void {
  openings++;
  open = null;
  missing = "";
  editor.hidden = true;
  delete panelElement.dataset.editing;
  editorText.value = "";
}

async function saveEditor(): Promise<void> {
  // The file this save is of: its answer is for that one only.
  const file = open;
  if (!file || editorText.readOnly || (!dirty() && file.saving === 0)) return;
  const text = editorText.value;
  file.saving++;
  file.sent = text;
  editorNote.textContent = "Saving…";
  await inTurn(async (place) => {
    let problem = "";
    let warnings = "";
    try {
      const response = await sendInPlace(place, "/api/file", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          file: file.file,
          text: file.crlf ? text.replace(/\n/g, "\r\n") : text,
          version: file.version,
        }),
      });
      const data = (await response.json()) as {
        version?: string;
        error?: string;
        warnings?: string[];
      };
      if (response.ok && data.version) {
        Object.assign(file, { saved: text, version: data.version });
        warnings = data.warnings?.join(" ") ?? "";
      } else
        problem =
          data.error ?? `The studio answered ${response.status}. Not saved.`;
    } catch {
      problem =
        "The studio's server did not answer, so the file may not be saved.";
    }
    file.saving--;
    // Closed, or another file opened, meanwhile: nothing here is its.
    if (open !== file) {
      if (problem !== "" && file.saving === 0)
        failedAfterLeaving(file.file, problem);
      return;
    }
    editorNote.textContent =
      problem ||
      (file.saving > 0 ? "Saving…" : warnings || `Saved ${file.file}.`);
    drawDirty();
  });
}

let rereads = 0;
/** Undo or redo may have changed the open file, or taken it away: read it
    again. */
async function readEditorAgain(file: OpenFile): Promise<void> {
  if (file.saving) return;
  const { version } = file;
  const mine = ++rereads;
  let now: FileRead;
  try {
    const response = await fetch(
      `/api/file?${new URLSearchParams({ file: file.file })}`,
    );
    if (response.status !== 404 && !response.ok) return;
    now = (await response.json()) as FileRead;
  } catch {
    // No answer: the canvas says so, and what is on screen stays.
    return;
  }
  // A later read, a save or another file came first.
  if (mine !== rereads || open !== file) return;
  if (file.saving || file.version !== version) return;
  if (now.version === version) {
    // As it was opened: what an earlier undo or redo said no longer holds.
    editorNote.textContent = "";
    drawDirty();
  } else if (dirty()) {
    editorNote.textContent = now.version
      ? "This file changed. What you typed is still here, and is not saved."
      : `${now.error ?? "This file cannot be read."} Copy anything you want to keep, then close it.`;
  } else if (now.text !== undefined && now.version) {
    const { scrollTop, selectionStart, selectionEnd } = editorText;
    fillEditor(file.file, now.text, now.version);
    editorText.setSelectionRange(selectionStart, selectionEnd);
    editorText.scrollTop = scrollTop;
  } else notOpened(file.file, now.error ?? "This file cannot be read.");
}
document.addEventListener("studio:undone", () => {
  if (open) void readEditorAgain(open);
  else if (missing && panelElement.dataset.editing === "source")
    void openEditor({ file: missing, line: 0 });
});

// Reloading or closing the studio with text not saved asks first.
addEventListener("beforeunload", (event) => {
  if (dirty()) event.preventDefault();
});
editorText.addEventListener("input", () => {
  drawDirty();
  drawLines();
});
editorSave.addEventListener("click", () => void saveEditor());
editorClose.addEventListener("click", (press) => {
  if (dirty() && !closeAsked.confirms(press)) {
    const onItsWay = open!.saving > 0 && open!.sent === editorText.value;
    editorClose.textContent = onItsWay ? "Close now" : "Close without saving";
    editorNote.textContent = onItsWay
      ? STILL_SAVING
      : "Your changes are not saved. Save them, or close again to drop them.";
    return;
  }
  closeEditor();
});
// Ctrl or Cmd with S saves the open file, wherever the keyboard is in the
// studio; the browser's "save page" never opens over it.
document.addEventListener(
  "keydown",
  (event) => {
    if (open === null || !(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() !== "s" || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    void saveEditor();
  },
  true,
);
// The articles view takes the panel only when the source editor gives way:
// closed at once when nothing is unsaved, else kept with the usual note.
document.addEventListener("studio:close-source", (event) => {
  const asked = (event as CustomEvent<{ closed: boolean }>).detail;
  // A file still being read is not opened over that view.
  openings++;
  if (open === null) return;
  if (dirty()) {
    asked.closed = false;
    editorNote.textContent = `${open.file} has changes that are not saved. Save or close it first.`;
    return;
  }
  closeEditor();
});
// The same keys pressed in a frame's page (in-frame.js sends them).
document.addEventListener("studio:save-key", () => {
  if (open !== null) void saveEditor();
});
// Tab in the editor indents, as in a code editor; Escape then Tab leaves.
let escaped = false;
editorText.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    escaped = true;
    return;
  }
  if (event.key !== "Tab" || escaped || event.shiftKey || editorText.readOnly) {
    escaped = false;
    return;
  }
  event.preventDefault();
  editorText.setRangeText(
    "  ",
    editorText.selectionStart,
    editorText.selectionEnd,
    "end",
  );
  drawDirty();
});
duplicate.addEventListener("click", () => void change({ op: "duplicate" }));
remove.addEventListener("click", () => void change({ op: "remove" }));

/* ---- The review of a page: its findings, and what was checked ---- */

/** A finding as the review answers it (src/review/rules.ts). */
interface Finding {
  rule: string;
  message: string;
  fact: string;
  widths: string;
  widthList: number[];
  at: string | null;
  file: string | null;
  line: number | null;
  own: boolean;
  usedAt: string | null;
  element: string | null;
  scope: "this page" | "shared" | "outside the project";
  usedByPages: number | null;
  status: "new" | "already there" | null;
}

/** "Shared component, used by 3 pages · new": whose job, and since when. */
function findingLabels(finding: Finding): string {
  const pages =
    finding.usedByPages === null
      ? ""
      : `, used by ${finding.usedByPages} page${finding.usedByPages === 1 ? "" : "s"}`;
  const scope =
    finding.scope === "this page"
      ? "On this page"
      : finding.scope === "shared"
        ? `Shared${pages}`
        : `Outside the project${pages}`;
  return finding.status === null ? scope : `${scope} · ${finding.status}`;
}

/** A review as `/api/review` answers it (src/review/review.ts). */
interface ReviewResult {
  page: string;
  summary: string;
  findings: Finding[];
  more: { count: number; byRule: Record<string, number> };
  widths: { width: number; why: string[] }[];
  checked: { rule: string; definition: string }[];
  notChecked: string[];
  screenshots: {
    label: string;
    width: number;
    path: string;
    cut: string | null;
  }[];
}

// What a draft changes against the page it was copied from (src/compare.ts),
// listed before the person uses it. A change selects its block: in the
// draft's frame, or in the page's when the block is only there (removed).
interface CompareNews {
  draft: string;
  page: string;
  same: boolean;
  changes: {
    kind: "added" | "removed" | "changed" | "moved";
    what: string;
    tag?: string;
    words?: string;
    detail?: string;
    plain?: string;
    at: string | null;
    was: string | null;
  }[];
  draftFrame: string | null;
  pageFrame: string | null;
  draftName: string;
  pageName: string;
}

const compareSection = byId<HTMLElement>(document.getElementById("compare"));
const compareSummary = byId<HTMLElement>(
  document.getElementById("compare-summary"),
);
const compareChanges = byId<HTMLElement>(
  document.getElementById("compare-changes"),
);
const compareShared = byId<HTMLElement>(
  document.getElementById("compare-shared"),
);
const compareUse = byId<HTMLButtonElement>(
  document.getElementById("compare-use"),
);
let compared: CompareNews | null = null;

const KIND_WORD = {
  added: "Added",
  removed: "Removed",
  changed: "Changed",
  moved: "Moved",
} as const;

function drawCompare(news: CompareNews): void {
  compared = news;
  const draft = say(news.draftName, news.draft);
  const page = say(news.pageName, news.page);
  const count = news.changes.length;
  compareSummary.textContent = news.same
    ? `${draft} is the same as ${page}. Nothing to use yet.`
    : `${draft} against ${page}: ${count} ${count === 1 ? "difference" : "differences"}.`;
  compareChanges.replaceChildren(
    ...news.changes.map((change) => {
      const li = document.createElement("li");
      const what = document.createElement("span");
      what.className = "finding-rule";
      // A block is named as the panel names it: "Heading" in plain
      // words, its tag in a developer's.
      const plain =
        change.tag === undefined
          ? change.what
          : `${elementName(change.tag, change.tag.includes("-"))}${change.words ? ` "${change.words}"` : ""}`;
      what.textContent = `${KIND_WORD[change.kind]}: ${say(plain, change.what)}`;
      const parts: HTMLElement[] = [what];
      if (change.detail) {
        const detail = document.createElement("span");
        detail.className = "finding-fact";
        detail.textContent = say(change.plain ?? change.detail, change.detail);
        parts.push(detail);
      }
      // Where to show it: the draft's block, or the page's when removed.
      const frame = change.at !== null ? news.draftFrame : news.pageFrame;
      const at = change.at ?? change.was;
      const box = document.createElement(
        frame !== null && at !== null ? "button" : "div",
      );
      box.className = "finding";
      box.dataset.testid = "studio-compare-change";
      box.dataset.kind = change.kind;
      if (box instanceof HTMLButtonElement) {
        box.type = "button";
        box.title = "Select this block in the frame";
        box.addEventListener("click", () =>
          document.dispatchEvent(
            new CustomEvent("studio:select", { detail: { frame, at } }),
          ),
        );
      }
      box.append(...parts);
      li.append(box);
      return li;
    }),
  );
  compareShared.textContent = news.same
    ? ""
    : say(
        "A change made inside a block shows on both pages, so it is not listed here.",
        "Components are shared by both pages: a change inside a component is not a difference.",
      );
  compareShared.hidden = news.same;
  compareUse.textContent = say(
    `Use this version as ${news.pageName}`,
    `Replace ${news.page} with this draft`,
  );
  compareUse.hidden = news.same;
  compareUse.disabled = false;
  // Read again after a change, it stays where the person has it.
  if (compareSection.hidden) {
    compareSection.hidden = false;
    compareSection.scrollIntoView({ block: "nearest" });
  }
}

document.addEventListener("studio:compare", (event) =>
  drawCompare((event as CustomEvent<CompareNews>).detail),
);
document.addEventListener("studio:compare-done", () => {
  compared = null;
  compareSection.hidden = true;
});
byId<HTMLButtonElement>(
  document.getElementById("compare-hide"),
).addEventListener("click", () => {
  compareSection.hidden = true;
  compared = null;
  document.dispatchEvent(new CustomEvent("studio:compare-hidden"));
});
compareUse.addEventListener("click", () => {
  if (!compared) return;
  // One press, one request: off until the list is drawn again.
  compareUse.disabled = true;
  document.dispatchEvent(
    new CustomEvent("studio:use-draft", { detail: { draft: compared.draft } }),
  );
});
// The words changed: the section is drawn again in them.
document.addEventListener("studio:mode", () => {
  if (compared && !compareSection.hidden) drawCompare(compared);
});

type ReviewNews =
  | { page: string; state: "running" }
  | { page: string; state: "failed"; error: string }
  | { page: string; frame: string; state: "done"; review: ReviewResult };

const reviewSection = byId<HTMLElement>(document.getElementById("review"));
const reviewTitle = byId<HTMLElement>(document.getElementById("review-title"));
const reviewSummary = byId<HTMLElement>(
  document.getElementById("review-summary"),
);
const findings = byId<HTMLElement>(document.getElementById("findings"));
const reviewMore = byId<HTMLElement>(document.getElementById("review-more"));
const reviewLists = byId<HTMLElement>(document.getElementById("review-lists"));
const reviewChecked = byId<HTMLElement>(
  document.getElementById("review-checked"),
);
const reviewNotChecked = byId<HTMLElement>(
  document.getElementById("review-not-checked"),
);
const reviewWidths = byId<HTMLElement>(
  document.getElementById("review-widths"),
);
const reviewShots = byId<HTMLElement>(document.getElementById("review-shots"));
byId<HTMLButtonElement>(
  document.getElementById("review-hide"),
).addEventListener("click", () => (reviewSection.hidden = true));

const item = (text: string): HTMLLIElement => {
  const li = document.createElement("li");
  li.textContent = text;
  return li;
};
const span = (text: string): HTMLSpanElement => {
  const element = document.createElement("span");
  element.textContent = text;
  return element;
};

/**
 * One finding: its rule, its widths and source position, and what was
 * measured. With a source position it is a button that selects the element
 * in the frame; without one (the page as a whole) it is text.
 */
function drawFinding(finding: Finding, frame: string): HTMLLIElement {
  const li = document.createElement("li");
  const where = [
    `at ${finding.widths} px`,
    finding.file ? `${finding.file}:${finding.line}` : null,
    finding.usedAt ? `used at ${finding.usedAt.replace(/:\d+$/, "")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // Class names written out at each assignment: Bascik scopes a class
  // name written as a literal there, not one passed in a variable.
  const rule = span(finding.message);
  rule.className = "finding-rule";
  const labels = span(findingLabels(finding));
  labels.className = "finding-labels";
  labels.dataset.testid = "studio-review-finding-labels";
  const widths = span(where);
  widths.className = "finding-where";
  const fact = span(
    finding.at && !finding.own
      ? `${finding.fact} (the position is its nearest ancestor's)`
      : finding.fact,
  );
  fact.className = "finding-fact";
  const parts = [rule, labels, widths, fact];
  const at = finding.at;
  if (at) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "finding";
    button.dataset.testid = "studio-review-finding";
    button.dataset.rule = finding.rule;
    button.title = "Select this element in the frame";
    button.append(...parts);
    button.addEventListener("click", () =>
      document.dispatchEvent(
        new CustomEvent("studio:select", { detail: { frame, at } }),
      ),
    );
    li.append(button);
  } else {
    const box = document.createElement("div");
    box.className = "finding";
    box.dataset.testid = "studio-review-finding";
    box.dataset.rule = finding.rule;
    box.append(...parts);
    li.append(box);
  }
  return li;
}

function drawReview(news: ReviewNews): void {
  reviewSection.hidden = false;
  reviewTitle.textContent = say(
    `Check of ${pageName(news.page)}`,
    `Review of ${news.page}`,
  );
  findings.replaceChildren();
  reviewMore.textContent = "";
  reviewLists.hidden = news.state !== "done";
  if (news.state === "running") {
    reviewSummary.textContent = say(
      `Checking ${pageName(news.page)} on phones, tablets and desktops…`,
      `Reviewing ${news.page} at every width…`,
    );
    return;
  }
  if (news.state === "failed") {
    reviewSummary.textContent = news.error;
    return;
  }
  const { review, frame } = news;
  reviewSummary.textContent = review.summary;
  findings.append(...review.findings.map((each) => drawFinding(each, frame)));
  if (review.more.count > 0) {
    reviewMore.textContent = `${review.more.count} more not listed: ${Object.entries(
      review.more.byRule,
    )
      .map(([rule, count]) => `${count} ${rule}`)
      .join(", ")}. Fix these and review again.`;
  }
  reviewChecked.replaceChildren(
    ...review.checked.map((each) => item(`${each.rule}: ${each.definition}`)),
  );
  reviewNotChecked.replaceChildren(...review.notChecked.map(item));
  reviewWidths.replaceChildren(
    ...review.widths.map((each) =>
      item(`${each.width}: ${each.why.join("; ")}`),
    ),
  );
  reviewShots.replaceChildren(
    ...review.screenshots.map((each) =>
      item(`${each.path}${each.cut ? ` (${each.cut})` : ""}`),
    ),
  );
}

document.addEventListener("studio:review", (event) =>
  drawReview((event as CustomEvent<ReviewNews>).detail),
);
