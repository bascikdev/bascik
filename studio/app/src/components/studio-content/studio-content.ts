import { AskedOnce } from "../../lib/asked-once.ts";
import {
  failedAfterLeaving,
  NOT_SAVED,
  STILL_SAVING,
} from "../../lib/leaving.ts";
import { format, type Format } from "../../lib/markdown-format.ts";
import { inTurn, sendChange, sendInPlace } from "../../lib/saved.ts";
import { say } from "../../lib/words.ts";

// The content view of the side panel (studio-content.html says what it is).
// The rules:
// - It fills the panel while open: `data-editing="content"` on the panel,
//   which hides the rest (studio-inspector.html). It opens only when the
//   source editor is closed or closes cleanly (`studio:close-source`).
// - A site with one collection opens on that collection's entries.
// - An entry's fields are the ones its file has, each drawn for its kind.
//   Nothing is written until Save or Ctrl/Cmd+S, and only over the version
//   the entry was opened at; a refusal says why and keeps the person's words
//   in the panel. Leaving an entry with unsaved changes asks once, and says
//   so when they are on their way (lib/leaving.ts).
// - A save sends all the panel holds, so the file has what is on screen, also
//   after an Undo; the lines of what did not change stay as the file has them
//   (src/collections.ts).
// - Each Save has its own place in line (lib/saved.ts): it saves the words it
//   was pressed on, over the version the save before it made.
// - After Edit, Undo or Redo the open entry is read again, or the list drawn
//   again. With nothing unsaved the panel shows what the file holds now, or
//   the list when it is gone; unsaved words are kept, and the note says what
//   happened.
// - A list is typed with commas between its items; a list one of whose
//   items has a comma in it is shown and not edited here.

type Kind = "text" | "number" | "switch" | "date" | "list";
type Value = string | number | boolean | string[];
interface Field {
  key: string;
  kind: Kind;
  value: Value;
}
interface Entry {
  collection: string;
  slug: string;
  fields: Field[];
  body: string;
  version: string;
  /** How many saves of it are in line. */
  saving: number;
  /** What the last of them saves. */
  sent: string;
}
interface Listing {
  slug: string;
  title: string | null;
  draft?: boolean;
  problem?: string;
}

// Each id is written out in getElementById: Bascik scopes a component's ids
// and rewrites them where they are written as a literal.
const byId = <T extends HTMLElement>(element: HTMLElement | null): T => {
  if (!element) throw new Error("studio-content: a part of it is missing.");
  return element as T;
};
const root = byId<HTMLElement>(document.getElementById("content"));
const collectionsView = byId<HTMLElement>(
  document.getElementById("collections-view"),
);
const listView = byId<HTMLElement>(document.getElementById("list-view"));
const editView = byId<HTMLElement>(document.getElementById("edit-view"));
const collections = byId<HTMLUListElement>(
  document.getElementById("collections"),
);
const collectionsNote = byId<HTMLElement>(
  document.getElementById("collections-note"),
);
const close = byId<HTMLButtonElement>(document.getElementById("close"));
const up = byId<HTMLButtonElement>(document.getElementById("up"));
const listTitle = byId<HTMLElement>(document.getElementById("list-title"));
const folder = byId<HTMLElement>(document.getElementById("folder"));
const list = byId<HTMLUListElement>(document.getElementById("list"));
const listNote = byId<HTMLElement>(document.getElementById("list-note"));
const newForm = byId<HTMLFormElement>(document.getElementById("new"));
const newTitle = byId<HTMLInputElement>(document.getElementById("new-title"));
const back = byId<HTMLButtonElement>(document.getElementById("back"));
const entryTitle = byId<HTMLElement>(document.getElementById("entry-title"));
const unsaved = byId<HTMLElement>(document.getElementById("unsaved"));
const file = byId<HTMLElement>(document.getElementById("file"));
const fieldsBox = byId<HTMLElement>(document.getElementById("fields"));
const body = byId<HTMLTextAreaElement>(document.getElementById("body"));
const bar = byId<HTMLElement>(document.getElementById("bar"));
const note = byId<HTMLElement>(document.getElementById("note"));
const keys = byId<HTMLElement>(document.getElementById("keys"));
const save = byId<HTMLButtonElement>(document.getElementById("save"));

/** The side panel this view sits in (studio-inspector's aside). */
const panel = (): HTMLElement | null => root.parentElement;

keys.textContent = /Mac|iPhone|iPad/.test(navigator.platform)
  ? "⌘S saves"
  : "Ctrl+S saves";

const NO_ANSWER =
  "The studio's server is not answering. Reload the studio, then try again.";
const problemOf = (error: unknown): string =>
  error instanceof Error && error.name === "Error" && error.message
    ? error.message
    : NO_ANSWER;

/** A folder's or a field's name as words: "team-members" is "Team members". */
const wordsOf = (name: string): string => {
  const words = name.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The collection whose entries are listed, or null on the first view. */
let collection: string | null = null;
/** True when the site has one collection: there is no first view to go to. */
let only = false;
/** The open entry as last read or saved (its body as the text box shows
    it: line breaks as \n, without the blank lines that start it). */
let open: Entry | null = null;
/** How the file writes what the text box does not show (see studio-articles). */
let shape = { crlf: false, lead: "" };
/** Each field's control, by key; a field not edited here has none. */
let controls = new Map<string, HTMLInputElement>();
const leaveAsked = new AskedOnce(back, close);
/** Counts each move to another view: an answer that comes back after the
    person moved on is dropped, so a slow one never draws over a newer view. */
let turn = 0;
/** True while a new entry is being made: a second Enter waits. */
let starting = false;

async function ask<T>(url: string, send?: unknown): Promise<T> {
  const response = await (send === undefined
    ? fetch(url)
    : sendChange(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(send),
      }));
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `The studio answered ${response.status}.`);
  }
  return data;
}

/* ---- The fields ---- */

const editable = (field: Field): boolean =>
  field.kind !== "list" ||
  (field.value as string[]).every((item) => !item.includes(","));

/** What a field's control holds now, as its kind. */
function valueOf(field: Field, input: HTMLInputElement): Value {
  switch (field.kind) {
    case "switch":
      return input.checked;
    case "number":
      // An emptied number is not a number: the server says so.
      return input.value.trim() === "" ? Number.NaN : Number(input.value);
    case "list":
      return input.value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");
    default:
      return input.value.trim();
  }
}

const same = (a: Value, b: Value): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((item, index) => item === b[index])
    : a === b || (Number.isNaN(a) && Number.isNaN(b));

/** The entry's fields with what their controls hold now; one that is not
    edited here has none, and keeps its value. */
const heldNow = (entry: Entry): Field[] =>
  entry.fields.map((field) => {
    const input = controls.get(field.key);
    return input ? { ...field, value: valueOf(field, input) } : field;
  });

const dirty = (): boolean => {
  const entry = open;
  return (
    entry !== null &&
    (body.value !== entry.body ||
      heldNow(entry).some(
        ({ value }, index) => !same(value, entry.fields[index]!.value),
      ))
  );
};
/** All that a save now would save. */
const allHeld = (entry: Entry): string =>
  JSON.stringify([heldNow(entry), body.value]);

function drawDirty(): void {
  unsaved.hidden = !dirty();
  save.disabled = !dirty();
  leaveAsked.clear();
  back.textContent = "All entries";
}

function control(field: Field): HTMLElement {
  const label = document.createElement("label");
  const name = document.createElement("span");
  const input = document.createElement("input");
  input.dataset.testid = `studio-content-field-${field.key}`;
  input.autocomplete = "off";
  name.textContent = wordsOf(field.key);
  if (field.kind === "switch") {
    label.className = "check";
    input.type = "checkbox";
    input.className = "box";
    input.checked = field.value as boolean;
    label.append(input, name);
  } else {
    label.className = "field";
    name.className = "label";
    label.append(name, input);
    if (field.kind === "date") {
      input.type = "date";
      input.value = field.value as string;
    } else if (field.kind === "number") {
      input.type = "number";
      input.step = "any";
      input.value = String(field.value);
    } else if (field.kind === "list") {
      input.value = (field.value as string[]).join(", ");
      const hint = document.createElement("span");
      hint.className = "hint";
      hint.textContent = editable(field)
        ? "Separated by commas."
        : say(
            "This list is changed by your AI assistant: one of its items has a comma in it.",
            "An item has a comma in it: edit this list in the file.",
          );
      label.append(hint);
    } else {
      input.maxLength = 2000;
      input.value = field.value as string;
    }
  }
  if (editable(field)) controls.set(field.key, input);
  else input.disabled = true;
  input.addEventListener("input", drawDirty);
  input.addEventListener("change", drawDirty);
  return label;
}

function fill(entry: Entry): void {
  const crlf = entry.body.includes("\r\n");
  const unix = entry.body.replace(/\r\n/g, "\n");
  const lead = /^\n*/.exec(unix)![0];
  shape = { crlf, lead };
  open = { ...entry, body: unix.slice(lead.length), saving: 0, sent: "" };
  controls = new Map();
  fieldsBox.replaceChildren(...open.fields.map(control));
  body.value = open.body;
  entryTitle.textContent = nameOf(open);
  file.textContent = `content/${entry.collection}/${entry.slug}.md`;
  note.textContent = "";
  drawDirty();
}

/** What an entry is called: its title or name, else its file's name. */
function nameOf(entry: Entry): string {
  const named = entry.fields.find(
    (field) =>
      (field.key === "title" || field.key === "name") &&
      field.kind === "text" &&
      field.value !== "",
  );
  return named ? (named.value as string) : entry.slug;
}

/* ---- Opening and closing ---- */

function show(view: "collections" | "list" | "edit"): void {
  collectionsView.hidden = view !== "collections";
  listView.hidden = view !== "list";
  editView.hidden = view !== "edit";
}

async function openPanel(): Promise<void> {
  // The source editor gives way only when it has nothing unsaved.
  const asked = { closed: true };
  document.dispatchEvent(
    new CustomEvent("studio:close-source", { detail: asked }),
  );
  if (!asked.closed) return;
  root.hidden = false;
  const at = panel();
  if (at) at.dataset.editing = "content";
  if (open) return;
  if (collection === null) await drawCollections();
  else await drawList();
}

/** Leave the open entry: true when there is nothing unsaved, or the person
    was told once and asks again. */
function leave(press: MouseEvent): boolean {
  if (!open || !dirty() || leaveAsked.confirms(press)) return true;
  const onItsWay = open.saving > 0 && open.sent === allHeld(open);
  note.textContent = onItsWay ? STILL_SAVING : NOT_SAVED;
  back.textContent = onItsWay ? "Leave now" : "Leave without saving";
  return false;
}

function closePanel(press: MouseEvent): void {
  if (!leave(press)) return;
  turn++;
  root.hidden = true;
  open = null;
  collection = null;
  show("collections");
  const at = panel();
  if (at?.dataset.editing === "content") delete at.dataset.editing;
}

document.addEventListener("studio:content", () => void openPanel());
// Another view took the panel: this one steps aside and keeps what it
// holds, unsaved words too, for when Content is opened again.
const host = panel();
if (host) {
  new MutationObserver(() => {
    if (host.dataset.editing !== "content") root.hidden = true;
  }).observe(host, { attributes: true, attributeFilter: ["data-editing"] });
}
close.addEventListener("click", closePanel);
up.addEventListener("click", (press) => {
  if (only) closePanel(press);
  else void drawCollections();
});
back.addEventListener("click", (press) => {
  if (!leave(press)) return;
  open = null;
  void drawList();
});

/* ---- The lists ---- */

function item(
  testid: string,
  title: string,
  meta: string | Node,
  pick: (() => void) | null,
): HTMLLIElement {
  const li = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "item";
  button.dataset.testid = testid;
  const name = document.createElement("span");
  name.className = "item-title";
  name.textContent = title;
  const under = document.createElement("span");
  under.className = "item-meta";
  under.append(meta);
  button.append(name, under);
  if (pick) button.addEventListener("click", pick);
  else button.disabled = true;
  li.append(button);
  return li;
}

async function drawCollections(again = false): Promise<void> {
  const mine = ++turn;
  collection = null;
  collectionsNote.textContent = "";
  collections.replaceChildren();
  show("collections");
  try {
    const { collections: found } = await ask<{
      collections: { collection: string; entries: number }[];
    }>("/api/content");
    if (mine !== turn) return;
    only = found.length === 1;
    if (only) {
      collection = found[0]!.collection;
      await drawList(again);
      return;
    }
    show("collections");
    collections.replaceChildren(
      ...found.map((each) =>
        item(
          `studio-content-collection-${each.collection}`,
          wordsOf(each.collection),
          each.entries === 1 ? "1 entry" : `${each.entries} entries`,
          () => {
            collection = each.collection;
            void drawList();
          },
        ),
      ),
    );
    if (found.length === 0) {
      collectionsNote.textContent = say(
        "This site keeps no lists yet. Ask your AI assistant to add one, such as a team or events list.",
        "content/ has no folder of entries other than posts.",
      );
    }
    if (!again) close.focus();
  } catch (error) {
    if (mine !== turn) return;
    show("collections");
    collectionsNote.textContent = problemOf(error);
  }
}

/** `again`: what is shown is read again. It takes neither the keyboard nor
    the turn of an entry being opened. */
async function drawList(again = false): Promise<void> {
  if (collection === null) return;
  const mine = again ? turn : ++turn;
  show("list");
  list.replaceChildren();
  listTitle.textContent = wordsOf(collection);
  folder.textContent = `content/${collection}`;
  up.textContent = only ? "Close" : "All content";
  listNote.textContent = "";
  try {
    const { entries } = await ask<{ entries: Listing[] }>(
      `/api/content?${new URLSearchParams({ collection })}`,
    );
    if (mine !== turn) return;
    list.replaceChildren(
      ...entries.map((entry) => {
        if (entry.title === null && entry.problem !== undefined) {
          return item(
            `studio-content-item-${entry.slug}`,
            entry.slug,
            say(
              "Can't be opened here. Ask your AI assistant to fix it.",
              entry.problem,
            ),
            null,
          );
        }
        const meta = document.createDocumentFragment();
        if (entry.title !== null) meta.append(`${entry.slug} `);
        if (entry.draft) {
          const badge = document.createElement("span");
          badge.className = "badge";
          badge.textContent = "Draft";
          meta.append(badge);
        }
        return item(
          `studio-content-item-${entry.slug}`,
          entry.title ?? entry.slug,
          meta,
          () => void openEntry(entry.slug),
        );
      }),
    );
    if (entries.length === 0) {
      listNote.textContent =
        "Nothing here yet. Give the first one a title above.";
    }
    if (!again) newTitle.focus();
  } catch (error) {
    if (mine !== turn) return;
    list.replaceChildren();
    listNote.textContent = problemOf(error);
  }
}

async function openEntry(slug: string): Promise<void> {
  if (collection === null) return;
  const mine = ++turn;
  listNote.textContent = "";
  try {
    const entry = await ask<Entry>(
      `/api/content?${new URLSearchParams({ collection, slug })}`,
    );
    if (mine !== turn) return;
    fill(entry);
    show("edit");
    (fieldsBox.querySelector("input") ?? body).focus();
  } catch (error) {
    if (mine === turn) listNote.textContent = problemOf(error);
  }
}

const localDay = (): string => {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

newForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (starting || collection === null) return;
  starting = true;
  const mine = turn;
  void (async () => {
    listNote.textContent = "";
    try {
      const made = await ask<{ slug: string }>("/api/content", {
        collection,
        title: newTitle.value,
        today: localDay(),
      });
      // Made, but the person moved on meanwhile: it is in the list.
      if (mine !== turn) return;
      newTitle.value = "";
      await openEntry(made.slug);
    } catch (error) {
      if (mine === turn) listNote.textContent = problemOf(error);
    } finally {
      starting = false;
    }
  })();
});

/* ---- Saving ---- */

async function saveEntry(): Promise<void> {
  // The entry this save is of: its answer is for that one only.
  const entry = open;
  if (!entry || (!dirty() && entry.saving === 0)) return;
  entry.saving++;
  entry.sent = allHeld(entry);
  const fields = heldNow(entry);
  const words = body.value;
  // Written back in the file's own shape (see `shape`).
  const written = shape.lead + words;
  const inShape = shape.crlf ? written.replace(/\n/g, "\r\n") : written;
  note.textContent = "Saving…";
  await inTurn(async (place) => {
    let problem = "";
    try {
      const response = await sendInPlace(place, "/api/content", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          collection: entry.collection,
          slug: entry.slug,
          // By entries: a field may be named as something an object already
          // has. JSON has no NaN: null is refused as "is a number".
          fields: Object.fromEntries(
            fields.map(({ key, value }) => [key, value]),
          ),
          body: inShape,
          version: entry.version,
        }),
      });
      const data = (await response.json()) as {
        version?: string;
        error?: string;
      };
      if (response.ok && data.version)
        Object.assign(entry, { fields, body: words, version: data.version });
      else problem = data.error ?? `The studio answered ${response.status}.`;
    } catch {
      problem =
        "The studio's server did not answer, so the entry may not be saved.";
    }
    entry.saving--;
    // Left for the list or another entry meanwhile: nothing here is its.
    if (open !== entry) {
      if (problem !== "" && entry.saving === 0)
        failedAfterLeaving(nameOf(entry), problem);
      return;
    }
    note.textContent = problem || (entry.saving > 0 ? "Saving…" : "Saved.");
    entryTitle.textContent = nameOf(entry);
    drawDirty();
  });
}

/* ---- After Edit, Undo or Redo ---- */

let rereads = 0;
/** Undo or redo may have changed the open entry, or taken it away: read it
    again. */
async function readAgain(entry: Entry): Promise<void> {
  if (entry.saving) return;
  const { slug, version } = entry;
  const mine = ++rereads;
  const asked = new URLSearchParams({ collection: entry.collection, slug });
  let now: Entry | null = null;
  try {
    const response = await fetch(`/api/content?${asked}`);
    if (response.status !== 404 && !response.ok) return;
    if (response.ok) now = (await response.json()) as Entry;
  } catch {
    // No answer: the canvas says so, and what is on screen stays.
    return;
  }
  // A later read, a save or another entry came first.
  if (mine !== rereads || open !== entry) return;
  if (entry.saving || entry.version !== version) return;
  if (now?.version === version) {
    // As it was opened: what an earlier undo or redo said no longer holds.
    note.textContent = "";
    drawDirty();
  } else if (dirty()) {
    note.textContent = now
      ? "This entry's file changed. What you typed is still here, and is not saved."
      : "This entry's file is gone. Copy any words you want to keep, then go back to all entries.";
  } else if (now) {
    const at = [...controls].find(([, input]) => input.matches(":focus"))?.[0];
    fill(now);
    if (at !== undefined) controls.get(at)?.focus();
  } else {
    open = null;
    await drawList(true);
    listNote.textContent =
      `“${nameOf(entry)}” was taken away. ${listNote.textContent}`.trim();
    if (!root.hidden) up.focus();
  }
}
document.addEventListener("studio:undone", () => {
  if (open) void readAgain(open);
  else if (!root.hidden)
    void (collection === null ? drawCollections(true) : drawList(true));
});

// Reloading or closing the studio with words not saved asks first.
addEventListener("beforeunload", (event) => {
  // Also when another view has the panel: the words are still held here.
  if (dirty()) event.preventDefault();
});
body.addEventListener("input", drawDirty);
save.addEventListener("click", () => void saveEntry());
document.addEventListener(
  "keydown",
  (event) => {
    if (root.hidden || !open || !(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() !== "s" || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    void saveEntry();
  },
  true,
);
document.addEventListener("studio:save-key", () => {
  if (!root.hidden && open) void saveEntry();
});

/* ---- The formatting bar ---- */

bar.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
    "button[data-format]",
  );
  if (!button) return;
  const edit = format(
    body.value,
    body.selectionStart,
    body.selectionEnd,
    button.dataset.format as Format,
  );
  body.focus();
  // Through the editing command, so the browser's undo takes it back.
  body.setSelectionRange(0, body.value.length);
  if (!document.execCommand("insertText", false, edit.text)) {
    body.value = edit.text;
  }
  body.setSelectionRange(edit.start, edit.end);
  drawDirty();
});
