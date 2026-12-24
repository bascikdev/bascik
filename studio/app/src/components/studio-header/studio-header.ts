// The studio's top bar: the brand, the menu bar, the host's links from
// the theme (src/theme.ts checked them: each href is a path or an http(s)
// address), the zoom readout and the panel button. With the theme
// unreadable the header keeps Bascik Studio's own brand and shows no links:
// the canvas still works.
//
// A theme with an account menu: the Simple/Advanced switch is a row of that
// menu, and the bar ends with the assistant's status (a theme's
// `assistant`) and the person icon. Without one, Advanced mode is an item
// of View. On a phone (under PHONE px) or when anything does not fit, the
// bar is the brand and the menu button, and the menu button opens the
// account menu's sheet with the host's action, the status,
// the menus as sections, the links and the account rows (UI rules 1 and
// 2). Measured, so a longer label or more links collapse sooner.
import { namesOf, onAssistant, watchAssistant } from "../../lib/assistant.ts";
import type { AssistantState } from "../../lib/assistant.ts";
import { brand as readBrand, type Brand, type Link } from "../../lib/brand.ts";
import {
  commandForKey,
  initialState,
  type Command,
  type KeyPress,
  type MenuState,
} from "../../lib/menu.ts";
import { mode, setMode, storedMode } from "../../lib/words.ts";
import { createMenubar } from "./menubar.ts";

/** Under this width the bar always collapses. */
const PHONE = 640;

const header = document.getElementById("header") as HTMLElement;
const bar = document.getElementById("bar") as HTMLElement;
const brand = document.getElementById("brand") as HTMLAnchorElement;
const logo = document.getElementById("logo") as HTMLImageElement;
const label = document.getElementById("label") as HTMLElement;
const nav = document.getElementById("nav") as HTMLElement;
const list = document.getElementById("list") as HTMLElement;
const button = document.getElementById("menu-button") as HTMLButtonElement;
const zoom = document.getElementById("zoom") as HTMLButtonElement;
const panel = document.getElementById("panel") as HTMLButtonElement;
const navigatorToggle = document.getElementById(
  "navigator-toggle",
) as HTMLButtonElement;
const chip = document.getElementById("chip") as HTMLAnchorElement;
const chipText = document.getElementById("chip-text") as HTMLElement;
const action = document.getElementById("action") as HTMLAnchorElement;
const menuAction = document.getElementById("menu-action") as HTMLAnchorElement;
const person = document.getElementById("account-button") as HTMLButtonElement;
const account = document.getElementById("account") as HTMLElement;
const menuAssistant = document.getElementById(
  "menu-assistant",
) as HTMLAnchorElement;
const menuAssistantText = document.getElementById(
  "menu-assistant-text",
) as HTMLElement;
const menuLinks = document.getElementById("menu-links") as HTMLElement;
const accountLinks = document.getElementById("account-links") as HTMLElement;
const menuMode = document.getElementById("menu-mode") as HTMLButtonElement;
const separator = document.getElementById("account-separator") as HTMLElement;
const last = document.getElementById("account-last") as HTMLAnchorElement;
let focusWasInMenu = false;
/** True when the theme has an account menu. */
let hasAccount = false;

/* ---- The menu bar (lib/menu.ts states its rules) ---- */

const mac = /Mac|iPhone|iPad/.test(navigator.platform);

/** Send a command to whoever carries it out (the canvas, mostly). */
function run(command: Command, byKey = false): void {
  if (command === "advanced-mode") {
    setMode(mode() === "advanced" ? "simple" : "advanced", true);
    return;
  }
  document.dispatchEvent(
    new CustomEvent("studio:command", { detail: { command, byKey } }),
  );
}

const menubar = createMenubar(
  {
    bar: document.getElementById("menubar") as HTMLElement,
    menus: document.getElementById("menus") as HTMLElement,
    sheet: document.getElementById("sections") as HTMLElement,
  },
  initialState(mode(), mac),
  (command) => run(command),
  () => {
    if (account.matches(":popover-open")) account.hidePopover();
  },
);

/** The zoom readout and the panel button show the canvas's state. */
function drawCanvasState(state: MenuState): void {
  const percent = `${Math.round(state.zoom * 100)}%`;
  zoom.textContent = percent;
  zoom.setAttribute("aria-label", `Zoom ${percent}. Zoom to 100%`);
  panel.setAttribute("aria-expanded", String(state.panelOpen));
  navigatorToggle.setAttribute("aria-expanded", String(state.navigatorOpen));
}

document.addEventListener("studio:menu-state", (event) => {
  const before = menubar.state();
  menubar.setState((event as CustomEvent<Partial<MenuState>>).detail);
  const now = menubar.state();
  drawCanvasState(now);
  // The readout's width follows its digits: measure the row again.
  if (before.zoom !== now.zoom) fit();
});
document.dispatchEvent(new CustomEvent("studio:menu-ask"));
zoom.addEventListener("click", () => run("zoom-100"));
panel.addEventListener("click", () => run("panel"));
navigatorToggle.addEventListener("click", () => run("navigator"));

/** True when focus is where typing goes: a field, or text being edited. */
const typingHere = (element: Element | null): boolean =>
  element instanceof HTMLInputElement ||
  element instanceof HTMLTextAreaElement ||
  element instanceof HTMLSelectElement ||
  (element instanceof HTMLElement && element.isContentEditable) ||
  element?.closest("dialog[open]") != null;

/** Run the item a key press names (lib/menu.ts, commandForKey). */
function shortcut(press: KeyPress): boolean {
  const command = commandForKey(press, menubar.state());
  if (command === null) return false;
  run(command, true);
  return true;
}
// A shortcut works anywhere in the studio but a text field, where the
// keys are the field's own (Ctrl+Z undoes typing there).
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || typingHere(document.activeElement)) return;
  if (shortcut(event)) event.preventDefault();
});
// A key pressed in a frame's page with Select on (in-frame.js sends it).
document.addEventListener("studio:menu-key", (event) => {
  shortcut((event as CustomEvent<KeyPress>).detail);
});

/** The popover the menu button opens: always the account menu's sheet. */
const isOpen = (): boolean => account.matches(":popover-open");

/**
 * Everything in the bar, unless the window is a phone's or something does
 * not fit (the row, or the host's links); then the brand and the menu
 * button.
 */
const fit = (): void => {
  if (isOpen()) return;
  const hadFocus = document.activeElement === button;
  button.hidden = true;
  delete header.dataset.collapsed;
  label.hidden = label.textContent === "";
  // scrollWidth rounds up and clientWidth down, so a box of a fractional
  // width reads 1px over when nothing is: more than 1 is an overflow.
  const tight =
    innerWidth < PHONE ||
    nav.scrollWidth > nav.clientWidth + 1 ||
    bar.scrollWidth > bar.clientWidth + 1;
  if (tight) {
    menubar.close();
    header.dataset.collapsed = "";
    button.hidden = false;
  }
  if (hadFocus && !button.hidden) button.focus();
};

/** Open the sheet under the button that opens it, right edges lined up. */
account.addEventListener("beforetoggle", (event): void => {
  if ((event as ToggleEvent).newState === "open") {
    const opener = button.hidden ? person : button;
    const at = opener.getBoundingClientRect();
    account.style.top = `${at.bottom + 4}px`;
    account.style.right = `${document.documentElement.clientWidth - at.right}px`;
  } else {
    focusWasInMenu = account.contains(document.activeElement);
  }
});
account.addEventListener("toggle", (event): void => {
  const open = (event as ToggleEvent).newState === "open";
  const opener = button.hidden ? person : button;
  opener.setAttribute("aria-expanded", String(open));
  if (open) {
    // Its first row that is drawn (the action, the menus, the status and the bar's
    // links are drawn only while the bar is collapsed).
    [...account.querySelectorAll<HTMLElement>("summary, a, button")]
      .find((row) => row.getClientRects().length > 0)
      ?.focus();
    return;
  }
  account.style.top = account.style.right = "";
  if (focusWasInMenu) opener.focus();
  fit();
});
account.addEventListener("focusout", (event): void => {
  const next = event.relatedTarget as Node | null;
  if (
    account.matches(":popover-open") &&
    next &&
    next !== button &&
    next !== person &&
    !account.contains(next)
  ) {
    account.hidePopover();
  }
});

/* ---- Simple or Advanced words (lib/words.ts states the rules) ---- */

const drawMode = (): void => {
  menuMode.setAttribute("aria-checked", String(mode() === "advanced"));
  // The panel's name in the studio's words (View, Show panel / inspector).
  panel.setAttribute("aria-label", mode() === "simple" ? "Panel" : "Inspector");
  navigatorToggle.setAttribute(
    "aria-label",
    mode() === "simple" ? "Pages" : "Navigator",
  );
  menubar.setState({ mode: mode() });
  fit();
};
document.addEventListener("studio:mode", drawMode);
menuMode.addEventListener("click", () =>
  setMode(mode() === "advanced" ? "simple" : "advanced", true),
);
// The person's own choice now; the theme's when it arrives, unless they
// made one.
const chosen = storedMode();
if (chosen) setMode(chosen, false);
drawMode();

/* ---- The assistant's status (lib/assistant.ts states the rules) ---- */

function drawAssistant(state: AssistantState, connect: string): void {
  const words =
    state.kind === "connected"
      ? "AI connected"
      : state.kind === "none"
        ? "Connect AI"
        : "AI assistant";
  // The name a screen reader hears starts with the words shown (WCAG
  // 2.5.3), then says the rest; the same sentence is the tooltip.
  const full =
    state.kind === "connected"
      ? `AI connected: ${namesOf(state.names)}. Manage`
      : state.kind === "none"
        ? "Connect AI: connect your AI assistant"
        : "AI assistant: could not check whether it is connected";
  for (const [link, text] of [
    [chip, chipText],
    [menuAssistant, menuAssistantText],
  ] as const) {
    link.href = connect;
    link.dataset.state = state.kind;
    link.title = full;
    link.setAttribute("aria-label", full);
    text.textContent = words;
    link.hidden = false;
  }
  fit();
}

/* ---- The brand and the host's links ---- */

/**
 * A link in a list item. Its class is set by the caller, as a literal, so
 * Bascik rewrites it to the component's scoped name.
 */
const linkItem = (
  { label: words, href }: Link,
  testid: string,
): { item: HTMLLIElement; link: HTMLAnchorElement } => {
  const item = document.createElement("li");
  item.className = "item";
  const link = document.createElement("a");
  link.href = href;
  link.textContent = words;
  link.dataset.testid = testid;
  item.append(link);
  return { item, link };
};

/** A link in the bar. */
const barLink = (each: Link, testid: string): HTMLLIElement => {
  const { item, link } = linkItem(each, testid);
  link.className = "link";
  return item;
};

/** A row of the account menu. */
const menuRow = (each: Link, testid: string): HTMLLIElement => {
  const { item, link } = linkItem(each, testid);
  link.className = "row";
  return item;
};

function draw(theme: Brand): void {
  if (!storedMode())
    setMode(theme.mode === "simple" ? "simple" : "advanced", false);
  logo.src = theme.logo;
  logo.alt = theme.name;
  label.textContent = theme.label;
  document.title = theme.name;
  if (theme.home) brand.href = theme.home;
  else brand.removeAttribute("href");
  brand.setAttribute(
    "aria-label",
    theme.home ? `${theme.name}, home` : theme.name,
  );
  list.replaceChildren(
    ...theme.links.map((link, i) => barLink(link, `studio-header-link-${i}`)),
  );
  // The bar's links again, for the sheet on a phone.
  menuLinks.replaceChildren(
    ...theme.links.map((link, i) =>
      menuRow(link, `studio-header-menu-link-${i}`),
    ),
  );
  if (theme.action) {
    for (const link of [action, menuAction]) {
      link.href = theme.action.href;
      link.textContent = theme.action.label;
      link.hidden = false;
    }
  }
  if (theme.account) {
    hasAccount = true;
    menubar.setState({ accountMenu: true });
    menuMode.hidden = false;
    person.hidden = false;
    person.setAttribute("aria-label", theme.account.label);

    accountLinks.replaceChildren(
      ...theme.account.links.map((link, i) =>
        menuRow(link, `studio-header-account-link-${i}`),
      ),
    );
    if (theme.account.last) {
      last.href = theme.account.last.href;
      last.textContent = theme.account.last.label;
      last.hidden = separator.hidden = false;
    }
  }
  if (theme.assistant) {
    const { status, connect } = theme.assistant;
    onAssistant((state) => drawAssistant(state, connect));
    watchAssistant(status);
  }
  fit();
}

new ResizeObserver((): void => {
  if (account.matches(":popover-open")) account.hidePopover();
  fit();
}).observe(bar);

void readBrand().then((theme) => {
  if (theme) draw(theme);
  else if (!storedMode()) setMode("advanced", false);
});
