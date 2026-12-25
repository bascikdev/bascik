// The studio's menu bar: Edit, View, Insert and Site, as a desktop app has
// them (Collin, 14 Dec 2026: "think of like a regular toolbar at the top of
// a thing ... View with a bunch of options, or ... Edit with a bunch of
// options"). This module is the rules only, a pure function of the
// studio's state, so every item's words, shortcut, check mark and reason
// for being off is tested without a browser (menu.test.ts); the header
// draws it (studio-header/menubar.ts) and the canvas carries it out.
//
// The rules:
// - Every item is always listed, in the same place: an item that cannot be
//   used now is off (aria-disabled) and says why in plain words, so a menu
//   never changes shape under the pointer. Two exceptions, stated: content
//   tools (Articles, Content) appear only when the site has that content, and the
//   developer's items (view source, remove a frame) only in Advanced words.
// - Words are plain in Simple mode and the developer's in Advanced.
// - A shortcut is shown where one exists, as the platform writes it
//   (⌘Z on a Mac, Ctrl+Z elsewhere), and the same key runs the same item.
import type { Mode } from "./words.ts";

/** How the canvas shows pages: at one size, or at every size. */
export type ViewSize = "desktop" | "tablet" | "phone" | "all";

/** Kinds of content a site keeps, each with its own tool. */
export type Content = "articles" | "collections";

export type Command =
  | "undo"
  | "redo"
  | "duplicate"
  | "delete"
  | "move-back"
  | "move-ahead"
  | "type-text"
  | "click-to-edit"
  | "view-source"
  | "view-desktop"
  | "view-tablet"
  | "view-phone"
  | "view-all"
  | "zoom-in"
  | "zoom-out"
  | "zoom-fit"
  | "zoom-selection"
  | "zoom-100"
  | "panel"
  | "advanced-mode"
  | "remove-frame"
  | "new-page"
  | "insert-block"
  | "check-widths"
  | "copy-page"
  | "compare-page"
  | "articles"
  | "content"
  | "navigator"
  | "all-pages"
  | "close-others";

/** A move of the selected block, as moves.ts words it. */
export interface MoveState {
  label: string;
  /** Why it cannot be used now, or "". */
  blocked: string;
}

export type Texts = "one" | "some" | "none";

export interface MenuState {
  mode: Mode;
  /** True on a Mac: ⌘ and ⇧ are drawn, and Cmd is the key. */
  mac: boolean;
  /** What Undo and Redo would take back or make again, or null. */
  undo: string | null;
  redo: string | null;
  /** The selected block on a page, or null when none is. */
  block: null | {
    moves: [MoveState, MoveState];
    /** What it is called. */
    name: string;
    /** Whether its words can be typed over on the page: it is one text, holds
     * some, or none. */
    texts: Texts;
    /** True when the site has blocks to add below it. */
    canAddBelow: boolean;
  };
  /** The page the canvas is about (selected, else shown), named; null with none. */
  page: string | null;
  /** True when that page is a draft: a copy made to try changes on. */
  draft: boolean;
  view: ViewSize;
  /** The canvas's zoom, 1 for 100%. */
  zoom: number;
  panelOpen: boolean;
  /** True while a click in a frame selects; false while pages are used. */
  clickToEdit: boolean;
  /** The content the site keeps, each with its tool in Site. */
  content: Content[];
  /** True while Check all widths runs. */
  reviewing: boolean;
  /** True when a host's account menu holds the Advanced switch. */
  accountMenu: boolean;
  /** True when a frame is selected (for Remove this frame). */
  frameSelected: boolean;
  /** True while the navigator (the site's pages, blocks and files) is open. */
  navigatorOpen: boolean;
  /** How many pages the canvas shows (for Close other pages). */
  pagesOnCanvas: number;
}

export const initialState = (mode: Mode, mac: boolean): MenuState => ({
  mode,
  mac,
  undo: null,
  redo: null,
  block: null,
  page: null,
  draft: false,
  view: "all",
  zoom: 1,
  panelOpen: true,
  clickToEdit: true,
  content: [],
  reviewing: false,
  accountMenu: false,
  frameSelected: false,
  navigatorOpen: false,
  pagesOnCanvas: 0,
});

/** A key with the platform's command key (Cmd on a Mac, Ctrl elsewhere). */
export interface Shortcut {
  /** As KeyboardEvent.key reports it, lowercase for letters. */
  key: string;
  mod: boolean;
  shift?: boolean;
}

export interface MenuItem {
  command: Command;
  label: string;
  kind: "command" | "checkbox" | "radio";
  checked?: boolean;
  /** Why it is off, in plain words; "" when it can be used. */
  disabled: string;
  shortcut?: Shortcut;
  /** What it does, for its tooltip, when the label alone may not say. */
  hint?: string;
}

/**
 * An element as a page shows it: its mark, and the version of its file the
 * page was drawn from ("" when the page does not say, which no file has).
 *
 * The rule for every way of editing (the menus, a key, the panel, typing on
 * the page, dragging): a mark is a line and a column, so once the file
 * changed it may name another element. Each change therefore carries the
 * version the page was drawn from, never one read from the file later, and
 * is refused, in words, when someone else has changed the file since. The
 * person's own changes are followed instead (src/own-changes.ts): the server
 * finds the element where they put it.
 */
export interface Drawn {
  at: string;
  version: string;
}

/** Said when something asked of an element is not done because its file is
 * not the one the page was drawn from. */
export const PAGE_STALE =
  "That was not done: the page has changed since it was drawn. Select the element again.";

/** Why typed words were not saved, with the words, so they can be copied:
 * the page or the panel that held them shows the file's again. */
export const withTyped = (why: string, typed: string): string =>
  typed.trim() === "" ? why : `${why} What you typed: ${typed}`;

export type Entry = MenuItem | "separator";

export interface Menu {
  id: "edit" | "view" | "insert" | "site";
  label: string;
  items: Entry[];
}

const SHORTCUTS: Partial<Record<Command, Shortcut>> = {
  undo: { key: "z", mod: true },
  redo: { key: "z", mod: true, shift: true },
  duplicate: { key: "d", mod: true },
  delete: { key: "Delete", mod: false },
  "zoom-in": { key: "=", mod: true },
  "zoom-out": { key: "-", mod: true },
  "zoom-100": { key: "0", mod: true },
  navigator: { key: "\\", mod: true },
};

const NO_BLOCK = "Select a block on a page first.";
/** Said when words are asked for in something with several. */
export const SEVERAL_TEXTS =
  "This holds more than one text. Double-click the words you mean.";
const NO_TEXT = "There are no words here that can be typed on the page.";
const NO_PAGE = "There is no page on the canvas yet.";

/** The menus for a state. O(items). */
export function menus(state: MenuState): Menu[] {
  const simple = state.mode === "simple";
  const say = (plain: string, developer: string) =>
    simple ? plain : developer;
  const item = (
    command: Command,
    label: string,
    disabled = "",
    extra: Partial<MenuItem> = {},
  ): MenuItem => ({
    command,
    label,
    kind: "command",
    disabled,
    ...(SHORTCUTS[command] ? { shortcut: SHORTCUTS[command] } : {}),
    ...extra,
  });
  const block = state.block;
  const [back, ahead] = block?.moves ?? [
    { label: "Move up", blocked: NO_BLOCK },
    { label: "Move down", blocked: NO_BLOCK },
  ];

  const edit: Entry[] = [
    item(
      "undo",
      state.undo ? `Undo ${state.undo}` : "Undo",
      state.undo ? "" : "Nothing to undo yet.",
    ),
    item(
      "redo",
      state.redo ? `Redo ${state.redo}` : "Redo",
      state.redo ? "" : "Nothing to redo.",
    ),
    "separator",
    item("duplicate", say("Make a copy", "Duplicate"), block ? "" : NO_BLOCK),
    item(
      "delete",
      block
        ? `Delete ${block.name.charAt(0).toLowerCase()}${block.name.slice(1)}`
        : "Delete",
      block ? "" : NO_BLOCK,
    ),
    "separator",
    item("move-back", back.label, back.blocked),
    item("move-ahead", ahead.label, ahead.blocked),
    "separator",
    item(
      "type-text",
      say("Type on the page", "Edit text in place"),
      !block
        ? "Select some text on a page first."
        : { one: "", some: SEVERAL_TEXTS, none: NO_TEXT }[block.texts],
    ),
    ...(simple
      ? []
      : [item("view-source", "View source", block ? "" : NO_BLOCK)]),
    "separator",
    item("click-to-edit", say("Click to edit", "Click to select"), "", {
      kind: "checkbox",
      checked: state.clickToEdit,
      hint: "On: a click on a page selects what is under it. Off: links and forms work as they do for a visitor.",
    }),
  ];

  const sizes: [ViewSize, string][] = [
    ["desktop", "Desktop"],
    ["tablet", "Tablet"],
    ["phone", "Phone"],
  ];
  const view: Entry[] = [
    item("navigator", say("Show pages and blocks", "Show navigator"), "", {
      kind: "checkbox",
      checked: state.navigatorOpen,
      hint: say(
        "The list of your site's pages, its reusable blocks and its settings.",
        "The site's pages, routes, components and files.",
      ),
    }),
    item("all-pages", "All pages", "", {
      hint: "A picture of every page; click one to open it.",
    }),
    item(
      "close-others",
      say("Close other pages", "Close other frames' pages"),
      state.pagesOnCanvas > 1 ? "" : "Only one page is on the canvas.",
      {
        hint: "Keep only the selected page (or the one in view) on the canvas. The other pages stay in your site.",
      },
    ),
    "separator",
    ...sizes.map(([size, name]) =>
      item(`view-${size}` as Command, `View as ${name.toLowerCase()}`, "", {
        kind: "radio",
        checked: state.view === size,
        hint: `Show every page at a ${name.toLowerCase()}'s width.`,
      }),
    ),
    item("view-all", "View all sizes", "", {
      kind: "radio",
      checked: state.view === "all",
      hint: "Show every page at a desktop's, a tablet's and a phone's width, side by side.",
    }),
    "separator",
    item("zoom-in", "Zoom in"),
    item("zoom-out", "Zoom out"),
    item("zoom-fit", "Fit to screen", state.page === null ? NO_PAGE : ""),
    item(
      "zoom-selection",
      say("Zoom to the selected page", "Zoom to the selected frame"),
      state.frameSelected
        ? ""
        : "Select a page first, by its title or a click in it.",
    ),
    item(
      "zoom-100",
      "Zoom to 100%",
      Math.round(state.zoom * 100) === 100 ? "It is at 100%." : "",
    ),
    "separator",
    item("panel", say("Show side panel", "Show inspector"), "", {
      kind: "checkbox",
      checked: state.panelOpen,
    }),
    ...(state.accountMenu
      ? []
      : [
          item("advanced-mode", "Advanced mode", "", {
            kind: "checkbox" as const,
            checked: !simple,
            hint: "Shows the developer's words and the code.",
          }),
        ]),
    ...(simple
      ? []
      : [
          item(
            "remove-frame",
            "Remove this frame",
            state.frameSelected
              ? ""
              : "Select a page first, by its title or a click in it.",
          ),
        ]),
  ];

  const insert: Entry[] = [
    item("new-page", "New page…"),
    item(
      "insert-block",
      say("Block below this", "Component after the selection"),
      !block
        ? NO_BLOCK
        : block.canAddBelow
          ? ""
          : say(
              "The site has no blocks to add yet.",
              "The project has no components to add yet.",
            ),
    ),
  ];

  const pageOff = state.page === null ? NO_PAGE : "";
  const site: Entry[] = [
    item(
      "check-widths",
      state.page ? `Check ${state.page} at all widths` : "Check all widths",
      pageOff || (state.reviewing ? "A check is already running." : ""),
      {
        hint: "Open the page at every width, from a phone to a very wide screen, and list what breaks.",
      },
    ),
    item(
      "copy-page",
      state.page
        ? say(
            `Try changes on a copy of ${state.page}`,
            `Copy ${state.page} as a draft`,
          )
        : say("Try changes on a copy", "Copy page as draft"),
      pageOff,
      {
        hint: "Copy the page to a new draft page beside it, to try another direction.",
      },
    ),
    item(
      "compare-page",
      state.page && state.draft
        ? say(
            `See what ${state.page} changes`,
            `Compare ${state.page} with its page`,
          )
        : say("See what a copy changes", "Compare draft with its page"),
      pageOff ||
        (state.draft
          ? ""
          : say(
              "This page is not a copy. Try changes on a copy first, then see what it changes.",
              "This page is not a draft. Copy a page as a draft first.",
            )),
      {
        hint: "List what the copy changes against the page it was made from, block by block, before you use it.",
      },
    ),
  ];
  // Content tools: one per kind of content the site keeps, named for it.
  // A store's Products would be listed here the same way.
  const tools: Record<Content, MenuItem> = {
    articles: item("articles", "Articles", "", {
      hint: "Write and edit your site's articles.",
    }),
    collections: item("content", "Content", "", {
      hint: say(
        "Edit the lists your site keeps, such as its team, events or products.",
        "Edit the Markdown entries of the folders in content/.",
      ),
    }),
  };
  if (state.content.length > 0) {
    site.push("separator", ...state.content.map((kind) => tools[kind]));
  }

  return [
    { id: "edit", label: "Edit", items: edit },
    { id: "view", label: "View", items: view },
    { id: "insert", label: "Insert", items: insert },
    { id: "site", label: "Site", items: site },
  ];
}

/** Every item of every menu, for looking one up. */
export const allItems = (state: MenuState): MenuItem[] =>
  menus(state)
    .flatMap((menu) => menu.items)
    .filter((entry): entry is MenuItem => entry !== "separator");

const MAC_KEYS: Record<string, string> = {
  "=": "+",
  "-": "−",
  Delete: "⌫",
};
const OTHER_KEYS: Record<string, string> = { "=": "+", "-": "−" };

/** A shortcut as the platform writes it: ⇧⌘Z on a Mac, Ctrl+Shift+Z elsewhere. */
export function shortcutText(shortcut: Shortcut, mac: boolean): string {
  const key = shortcut.key;
  if (mac) {
    const name = MAC_KEYS[key] ?? key.toUpperCase();
    return `${shortcut.shift ? "⇧" : ""}${shortcut.mod ? "⌘" : ""}${name}`;
  }
  const name = OTHER_KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  return [shortcut.mod ? "Ctrl" : "", shortcut.shift ? "Shift" : "", name]
    .filter(Boolean)
    .join("+");
}

/** The shortcut for aria-keyshortcuts: Meta+Shift+Z, Control+Z. */
export function ariaShortcut(shortcut: Shortcut, mac: boolean): string {
  const key =
    shortcut.key === "="
      ? "Plus"
      : shortcut.key.length === 1
        ? shortcut.key.toUpperCase()
        : shortcut.key;
  return [
    shortcut.mod ? (mac ? "Meta" : "Control") : "",
    shortcut.shift ? "Shift" : "",
    key,
  ]
    .filter(Boolean)
    .join("+");
}

/** A key press, as much of a KeyboardEvent as the rules read. */
export interface KeyPress {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * The item a key press runs, or null. The menu bar runs Undo, Redo, the
 * copy and Delete from the keyboard (zoom keys are the canvas's own, so
 * they work over a frame too). Undo and Redo are always sent: the studio's
 * server knows best whether there is something to take back, and answers
 * when there is not. Delete and the copy run only with a block selected.
 * Whether the key is for the selected element just then, the canvas says
 * (studio-canvas.ts, "What the keys are for").
 * Backspace deletes too, and Ctrl+Y redoes outside a Mac, as those
 * platforms do.
 */
export function commandForKey(
  press: KeyPress,
  state: MenuState,
): Command | null {
  if (press.altKey) return null;
  const mod = state.mac ? press.metaKey : press.ctrlKey;
  const other = state.mac ? press.ctrlKey : press.metaKey;
  if (other) return null;
  const key = press.key.length === 1 ? press.key.toLowerCase() : press.key;
  if (mod && key === "\\" && !press.shiftKey) return "navigator";
  if (mod && key === "z") return press.shiftKey ? "redo" : "undo";
  if (mod && !state.mac && key === "y" && !press.shiftKey) return "redo";
  if (!state.block) return null;
  if (mod && key === "d" && !press.shiftKey) return "duplicate";
  if (!mod && !press.shiftKey && (key === "Delete" || key === "Backspace")) {
    return "delete";
  }
  return null;
}
