import { AskedOnce, SETTLE_MS } from "../../lib/asked-once.ts";
import {
  failedAfterLeaving,
  NOT_SAVED,
  STILL_SAVING,
} from "../../lib/leaving.ts";
import { format, type Format } from "../../lib/markdown-format.ts";
import { inTurn, sendChange, sendInPlace } from "../../lib/saved.ts";
import { say } from "../../lib/words.ts";

// The articles view of the side panel (studio-articles.html says what it
// is). The rules:
// - It fills the panel while open: `data-editing="articles"` on the panel,
//   which hides the rest (studio-inspector.html). It opens only when the
//   source editor is closed or closes cleanly (`studio:close-source`).
// - Nothing is written until Save or Ctrl/Cmd+S, and only over the version
//   the article was opened at; a refusal says why and keeps the person's
//   words in the panel. Leaving an article with unsaved changes asks once,
//   and says so when they are on their way (lib/leaving.ts).
// - Each Save has its own place in line (lib/saved.ts): it saves the words it
//   was pressed on, over the version the save before it made.
// - Delete works as deleting a block does: at once, and Edit, Undo brings the
//   article back. Undo cannot bring back words that were never saved, so
//   with unsaved changes it asks once (lib/asked-once.ts: a double click is
//   not the answer). Only the version that was opened is deleted; a refusal
//   says why and leaves the article open.
// - After Edit, Undo or Redo the open article is read again. With nothing
//   unsaved the panel shows what the file holds now, or the list when it is
//   gone; unsaved words are kept, and the note says what happened.
// - The preview shows the article's page as last saved (drafts show on the
//   dev server), and only when the server found the one page that shows
//   articles; otherwise there is no Preview button.

interface Listing {
  slug: string;
  title: string | null;
  date?: string;
  draft?: boolean;
  problem?: string;
}

interface Article {
  slug: string;
  title: string;
  description: string;
  date: string;
  updated: string | null;
  tags: string[];
  draft: boolean;
  body: string;
  version: string;
  preview: string | null;
  /** How many saves of it are in line. */
  saving: number;
  /** What the last of them saves. */
  sent: string;
}

// Each id is written out in getElementById: Bascik scopes a component's ids
// and rewrites them where they are written as a literal.
const byId = <T extends HTMLElement>(element: HTMLElement | null): T => {
  if (!element) throw new Error("studio-articles: a part of it is missing.");
  return element as T;
};
const root = byId<HTMLElement>(document.getElementById("articles"));
const listView = byId<HTMLElement>(document.getElementById("list-view"));
const editView = byId<HTMLElement>(document.getElementById("edit-view"));
const list = byId<HTMLUListElement>(document.getElementById("list"));
const listNote = byId<HTMLElement>(document.getElementById("list-note"));
const newForm = byId<HTMLFormElement>(document.getElementById("new"));
const newTitle = byId<HTMLInputElement>(document.getElementById("new-title"));
const close = byId<HTMLButtonElement>(document.getElementById("close"));
const back = byId<HTMLButtonElement>(document.getElementById("back"));
const unsaved = byId<HTMLElement>(document.getElementById("unsaved"));
const file = byId<HTMLElement>(document.getElementById("file"));
const title = byId<HTMLInputElement>(document.getElementById("title"));
const description = byId<HTMLInputElement>(
  document.getElementById("description"),
);
const date = byId<HTMLInputElement>(document.getElementById("date"));
const updated = byId<HTMLInputElement>(document.getElementById("updated"));
const tags = byId<HTMLInputElement>(document.getElementById("tags"));
const draft = byId<HTMLInputElement>(document.getElementById("draft"));
const body = byId<HTMLTextAreaElement>(document.getElementById("body"));
const bar = byId<HTMLElement>(document.getElementById("bar"));
const preview = byId<HTMLIFrameElement>(document.getElementById("preview"));
const previewButton = byId<HTMLButtonElement>(
  document.getElementById("preview-button"),
);
const note = byId<HTMLElement>(document.getElementById("note"));
const keys = byId<HTMLElement>(document.getElementById("keys"));
const save = byId<HTMLButtonElement>(document.getElementById("save"));
const remove = byId<HTMLButtonElement>(document.getElementById("remove"));

/** The side panel this view sits in (studio-inspector's aside). */
const panel = (): HTMLElement | null => root.parentElement;

keys.textContent = /Mac|iPhone|iPad/.test(navigator.platform)
  ? "⌘S saves"
  : "Ctrl+S saves";

/** The open article as last read or saved, or null on the list. Its body
    is held as the text box shows it: line breaks as \n, without the blank
    lines that start it. */
let open: Article | null = null;
/** How the open article's file writes what the text box does not show:
    its line ending (a text box reads every one as \n) and the blank lines
    before its words. A save puts both back, so only edited words change. */
let shape = { crlf: false, lead: "" };
/** What a failed request says: the server's own words when it refused,
    else (no answer, or one that is not the studio's) that it is not
    answering. */
const problemOf = (error: unknown): string =>
  error instanceof Error && error.name === "Error" && error.message
    ? error.message
    : NO_ANSWER;
const NO_ANSWER =
  "The studio's server is not answering. Reload the studio, then try again.";
/** The open article's file is gone: the server names it by its file. */
const GONE =
  "This article is already deleted. Copy any words you want to keep, then go back to all articles.";
const refusalOf = (error: string): string =>
  error.startsWith("There is no article named") ? GONE : error;
/** Asked once before unsaved words are left behind. */
const leaveAsked = new AskedOnce(back, close);
/** Asked once before unsaved words are deleted with their article. */
const removeAsked = new AskedOnce(remove);
/** A delete on its way: nothing is typed or saved until it is answered. */
let removing = false;

/* ---- The fields and the article ---- */

const fields = () => ({
  title: title.value.trim(),
  description: description.value.trim(),
  date: date.value,
  updated: updated.value === "" ? null : updated.value,
  tags: tags.value
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== ""),
  draft: draft.checked,
  body: body.value,
});

const dirty = (): boolean => {
  if (!open) return false;
  const now = fields();
  return (
    now.title !== open.title ||
    now.description !== open.description ||
    now.date !== open.date ||
    now.updated !== open.updated ||
    now.tags.join(",") !== open.tags.join(",") ||
    now.draft !== open.draft ||
    now.body !== open.body
  );
};

function drawDirty(): void {
  unsaved.hidden = !dirty();
  save.disabled = !dirty();
  leaveAsked.clear();
  back.textContent = "All articles";
  removeAsked.clear();
  remove.textContent = "Delete article";
}

function fill(article: Article): void {
  const crlf = article.body.includes("\r\n");
  const unix = article.body.replace(/\r\n/g, "\n");
  const lead = /^\n*/.exec(unix)![0];
  shape = { crlf, lead };
  open = { ...article, body: unix.slice(lead.length), saving: 0, sent: "" };
  article = open;
  title.value = article.title;
  description.value = article.description;
  date.value = article.date;
  updated.value = article.updated ?? "";
  tags.value = article.tags.join(", ");
  draft.checked = article.draft;
  body.value = article.body;
  file.textContent = `content/posts/${article.slug}.md`;
  remove.disabled = false;
  previewButton.hidden = article.preview === null;
  previewButton.setAttribute("aria-pressed", "false");
  preview.hidden = true;
  preview.removeAttribute("src");
  note.textContent = "";
  drawDirty();
}

/* ---- Opening and closing ---- */

function show(view: "list" | "edit"): void {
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
  if (at) at.dataset.editing = "articles";
  if (!open) await drawList();
  (open ? title : newTitle).focus();
}

function closePanel(press: MouseEvent): void {
  if (!leave(press)) return;
  root.hidden = true;
  open = null;
  show("list");
  const at = panel();
  if (at?.dataset.editing === "articles") delete at.dataset.editing;
}

/** Leave the open article: true when there is nothing unsaved, or the
    person was told once and asks again. */
function leave(press: MouseEvent): boolean {
  if (!open || !dirty() || leaveAsked.confirms(press)) return true;
  const onItsWay = open.saving > 0 && open.sent === JSON.stringify(fields());
  note.textContent = onItsWay ? STILL_SAVING : NOT_SAVED;
  back.textContent = onItsWay ? "Leave now" : "Leave without saving";
  return false;
}

document.addEventListener("studio:articles", () => void openPanel());
// The source editor took the panel: this view steps aside and keeps what
// it holds, unsaved words too, for when Articles is opened again.
const host = panel();
if (host) {
  new MutationObserver(() => {
    if (host.dataset.editing !== "articles") root.hidden = true;
  }).observe(host, { attributes: true, attributeFilter: ["data-editing"] });
}
close.addEventListener("click", closePanel);
back.addEventListener("click", (press) => {
  if (!leave(press)) return;
  open = null;
  show("list");
  void drawList();
});

/* ---- The list ---- */

/** 2026-02-03 as the person's language writes it ("Feb 3, 2026"): the day
    as written, never moved by the time zone. */
const readableDate = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

async function drawList(): Promise<void> {
  show("list");
  listNote.textContent = "";
  try {
    const response = await fetch("/api/posts");
    const data = (await response.json()) as {
      folder?: boolean;
      posts?: Listing[];
      error?: string;
    };
    if (!response.ok) throw new Error(data.error);
    list.replaceChildren(...(data.posts ?? []).map(row));
    if (!data.folder) {
      listNote.textContent = say(
        "This site has no articles folder yet. Ask your AI assistant to add a blog.",
        "This project has no content/posts folder.",
      );
    } else if (list.children.length === 0) {
      listNote.textContent =
        "There are no articles. Give one a title above to start it.";
    }
  } catch {
    listNote.textContent = NO_ANSWER;
  }
}

function row(post: Listing): HTMLLIElement {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "item";
  button.dataset.testid = `studio-articles-item-${post.slug}`;
  const name = document.createElement("span");
  name.className = "item-title";
  name.textContent = post.title ?? post.slug;
  const meta = document.createElement("span");
  meta.className = "item-meta";
  if (post.title === null) {
    meta.textContent = say(
      "Can't be opened here. Ask your AI assistant to fix it.",
      post.problem ?? "",
    );
    button.disabled = true;
  } else {
    meta.textContent = post.date ? readableDate(post.date) : "";
    if (post.draft) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "Draft";
      meta.append(" ", badge);
    }
    button.addEventListener("click", () => void openArticle(post.slug));
  }
  button.append(name, meta);
  item.append(button);
  return item;
}

async function openArticle(slug: string): Promise<void> {
  listNote.textContent = "";
  try {
    const response = await fetch(`/api/posts?${new URLSearchParams({ slug })}`);
    const data = (await response.json()) as Article & { error?: string };
    if (!response.ok) throw new Error(data.error);
    fill(data);
    show("edit");
    title.focus();
  } catch (error) {
    listNote.textContent = problemOf(error);
  }
}

const localDay = (): string => {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

newForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void (async () => {
    listNote.textContent = "";
    try {
      const response = await sendChange("/api/posts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: newTitle.value, today: localDay() }),
      });
      const data = (await response.json()) as { slug?: string; error?: string };
      if (!response.ok || !data.slug) throw new Error(data.error);
      newTitle.value = "";
      await openArticle(data.slug);
      body.focus();
    } catch (error) {
      listNote.textContent = problemOf(error);
    }
  })();
});

/* ---- Saving ---- */

async function saveArticle(): Promise<void> {
  if (removing || !open) return;
  // The article this save is of: its answer is for that one only.
  const article = open;
  if (!dirty() && article.saving === 0) return;
  article.saving++;
  // Its version is about to be replaced: Delete waits for the new one.
  remove.disabled = true;
  const post = fields();
  article.sent = JSON.stringify(post);
  // Written back in the file's own shape (see `shape`).
  const written = shape.lead + post.body;
  const body = shape.crlf ? written.replace(/\n/g, "\r\n") : written;
  note.textContent = "Saving…";
  await inTurn(async (place) => {
    let problem = "";
    try {
      const response = await sendInPlace(place, "/api/posts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slug: article.slug,
          post: { ...post, body },
          version: article.version,
        }),
      });
      const data = (await response.json()) as {
        version?: string;
        error?: string;
      };
      if (response.ok && data.version)
        Object.assign(article, post, { version: data.version });
      else
        problem = refusalOf(
          data.error ?? `The studio answered ${response.status}.`,
        );
    } catch {
      problem =
        "The studio's server did not answer, so the article may not be saved.";
    }
    article.saving--;
    // Left for the list or another article meanwhile: nothing here is its.
    if (open !== article) {
      if (problem !== "" && article.saving === 0)
        failedAfterLeaving(article.title, problem);
      return;
    }
    remove.disabled = article.saving > 0;
    note.textContent = problem || (article.saving > 0 ? "Saving…" : "Saved.");
    drawDirty();
    if (problem !== "") return;
    if (!preview.hidden && article.preview) preview.src = article.preview;
  });
}

/* ---- Deleting ---- */

async function removeArticle(press: MouseEvent): Promise<void> {
  if (!open || open.saving || removing) return;
  if (dirty() && !removeAsked.confirms(press)) {
    note.textContent =
      "Your changes are not saved, and Undo cannot bring them back. Save them, or delete again to drop them too.";
    remove.textContent = "Delete without saving";
    // The note above it pushed it down: keep it where it can be pressed.
    remove.scrollIntoView({ block: "nearest" });
    return;
  }
  const { slug, version, title: name } = open;
  removing = true;
  editView.inert = true;
  note.textContent = "Deleting…";
  let warnings: string[] = [];
  let problem = "";
  try {
    const response = await sendChange("/api/posts", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, version }),
    });
    const data = (await response.json()) as {
      error?: string;
      warnings?: string[];
    };
    warnings = data.warnings ?? [];
    if (!response.ok) {
      problem = refusalOf(
        data.error ?? `The studio answered ${response.status}.`,
      );
    }
  } catch {
    // No answer is not a refusal: the file may be gone.
    problem =
      "The studio's server is not answering, so the article may not be deleted. Reload the studio to see.";
  }
  removing = false;
  editView.inert = false;
  if (problem !== "") {
    note.textContent = problem;
    remove.focus();
    return;
  }
  open = null;
  await drawList();
  // The list is now where the button was: the rest of a double click is not
  // a press on the article under it.
  list.inert = true;
  setTimeout(() => (list.inert = false), SETTLE_MS);
  // Before what drawList says itself (no articles left, no answer).
  listNote.textContent = [
    `Deleted “${name}”. To bring it back, choose Edit, Undo.`,
    ...warnings,
    listNote.textContent,
  ]
    .join(" ")
    .trim();
  // Its button is gone: the keyboard keeps a place in the panel, and not in
  // a text field, whose own undo would take the Undo keys.
  close.focus();
}
remove.addEventListener("click", (press) => void removeArticle(press));

/* ---- After Edit, Undo or Redo ---- */

let rereads = 0;
/** Undo or redo may have changed the open article, taken it away or
    brought it back: read it again. */
async function readAgain(): Promise<void> {
  if (!open || open.saving || removing) return;
  const { slug, version, title: name } = open;
  const turn = ++rereads;
  let status = 0;
  let now: Article;
  try {
    const response = await fetch(`/api/posts?${new URLSearchParams({ slug })}`);
    status = response.status;
    now = (await response.json()) as Article;
  } catch {
    // No answer: the canvas says so, and what is on screen stays.
    return;
  }
  // A later read, a save, a delete or another article came first.
  if (turn !== rereads || open?.saving || removing) return;
  if (open?.slug !== slug || open.version !== version) return;
  if (status === 404) {
    if (dirty()) {
      note.textContent = GONE;
      return;
    }
    open = null;
    await drawList();
    listNote.textContent = `“${name}” was deleted. ${listNote.textContent}`;
    if (!root.hidden) close.focus();
  } else if (status === 200 && now.version === version) {
    // As it was opened: what an earlier undo or redo said no longer holds.
    note.textContent = "";
    drawDirty();
  } else if (status === 200 && !dirty()) {
    fill(now);
  } else {
    note.textContent =
      "This article's file changed. What you typed is still here, and is not saved.";
  }
}
document.addEventListener("studio:undone", () => {
  if (open) void readAgain();
  else if (!root.hidden) void drawList();
});

// Reloading or closing the studio with words not saved asks first.
addEventListener("beforeunload", (event) => {
  if (!root.hidden && dirty()) event.preventDefault();
});

for (const field of [title, description, date, updated, tags, draft, body]) {
  field.addEventListener("input", drawDirty);
  field.addEventListener("change", drawDirty);
}
save.addEventListener("click", () => void saveArticle());
// Ctrl or Cmd with S saves the open article, wherever the keyboard is in the
// studio, and in a frame's page (in-frame.js sends it).
document.addEventListener(
  "keydown",
  (event) => {
    if (root.hidden || !open || !(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() !== "s" || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    void saveArticle();
  },
  true,
);
document.addEventListener("studio:save-key", () => {
  if (!root.hidden && open) void saveArticle();
});

/* ---- The formatting bar and the preview ---- */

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

previewButton.addEventListener("click", () => {
  if (!open?.preview) return;
  const on = preview.hidden;
  preview.hidden = !on;
  previewButton.setAttribute("aria-pressed", String(on));
  if (on) {
    preview.src = open.preview;
    note.textContent = dirty()
      ? "The preview shows the article as last saved. Save to see your changes."
      : "";
  }
});
