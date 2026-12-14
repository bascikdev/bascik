// The studio's header: the brand and the host's links from the theme
// (src/theme.ts checked them: each href is a path or an http(s) address).
// The links collapse behind the menu button only when they do not fit:
// measured, so a longer label or more links collapse sooner. The open menu
// is a popover, so Escape, a click outside and the Tab order come from the
// browser. With the theme unreadable the header keeps Bascik Studio's own
// brand and shows no links: the canvas still works.
//
// A theme with an account menu: the Simple/Advanced switch is a row of that
// menu, not pills in the bar; the bar ends with the assistant's status (a
// theme's `assistant`) and the person icon. On a phone (under PHONE px) or
// when they do not fit, the bar is the brand and the menu button, and the
// menu button opens the same account menu with the status and the links as
// its first rows (UI rules 1 and 2).
import { namesOf, onAssistant, watchAssistant } from "../../lib/assistant.ts";
import type { AssistantState } from "../../lib/assistant.ts";
import { brand as readBrand, type Brand, type Link } from "../../lib/brand.ts";
import { mode, setMode, storedMode } from "../../lib/words.ts";

/** Under this width a header with an account menu always collapses. */
const PHONE = 640;

const header = document.getElementById("header") as HTMLElement;
const bar = document.getElementById("bar") as HTMLElement;
const brand = document.getElementById("brand") as HTMLAnchorElement;
const logo = document.getElementById("logo") as HTMLImageElement;
const label = document.getElementById("label") as HTMLElement;
const nav = document.getElementById("nav") as HTMLElement;
const list = document.getElementById("list") as HTMLElement;
const button = document.getElementById("menu-button") as HTMLButtonElement;
const modes = document.getElementById("mode") as HTMLElement;
const simple = document.getElementById("mode-simple") as HTMLButtonElement;
const advanced = document.getElementById("mode-advanced") as HTMLButtonElement;
const chip = document.getElementById("chip") as HTMLAnchorElement;
const chipText = document.getElementById("chip-text") as HTMLElement;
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

/** The popover the menu button opens: the account menu, else the nav. */
const menu = (): HTMLElement => (hasAccount ? account : nav);
const isOpen = (): boolean =>
  nav.matches(":popover-open") || account.matches(":popover-open");

/**
 * Without an account menu: the links in the bar, then the menu button only
 * if they do not all show. With one: everything in the bar, unless the
 * window is a phone's or it does not fit; then the brand and the menu
 * button.
 */
const fit = (): void => {
  if (isOpen()) return;
  const hadFocus = document.activeElement === button;
  button.hidden = true;
  delete header.dataset.collapsed;
  label.hidden = label.textContent === "";
  if (hasAccount) {
    const tight =
      innerWidth < PHONE ||
      nav.scrollWidth > nav.clientWidth ||
      bar.scrollWidth > bar.clientWidth;
    if (tight) {
      header.dataset.collapsed = "";
      button.hidden = false;
    }
  } else if (nav.scrollWidth > nav.clientWidth) {
    button.hidden = false;
  }
  if (hadFocus && !button.hidden) button.focus();
};

/** Open a menu under the button that opens it, right edges lined up. */
for (const popover of [nav, account]) {
  popover.addEventListener("beforetoggle", (event): void => {
    if ((event as ToggleEvent).newState === "open") {
      const opener = button.hidden ? person : button;
      const at = opener.getBoundingClientRect();
      popover.style.top = `${at.bottom + 4}px`;
      popover.style.right = `${document.documentElement.clientWidth - at.right}px`;
    } else {
      focusWasInMenu = popover.contains(document.activeElement);
    }
  });
  popover.addEventListener("toggle", (event): void => {
    const open = (event as ToggleEvent).newState === "open";
    const opener = popover === account && button.hidden ? person : button;
    opener.setAttribute("aria-expanded", String(open));
    if (open) {
      // The nav: its first link. The account menu: its first row that is
      // drawn (the status and the bar's links are drawn only on a phone).
      const rows = popover === nav ? "a" : "a, button";
      [...popover.querySelectorAll<HTMLElement>(rows)]
        .find((row) => row.getClientRects().length > 0)
        ?.focus();
      return;
    }
    popover.style.top = popover.style.right = "";
    if (focusWasInMenu) opener.focus();
    fit();
  });
  popover.addEventListener("focusout", (event): void => {
    const next = event.relatedTarget as Node | null;
    if (
      popover.matches(":popover-open") &&
      next &&
      next !== button &&
      next !== person &&
      !popover.contains(next)
    ) {
      popover.hidePopover();
    }
  });
}

/* ---- Simple or Advanced words (lib/words.ts states the rules) ---- */

const drawMode = (): void => {
  simple.setAttribute("aria-pressed", String(mode() === "simple"));
  advanced.setAttribute("aria-pressed", String(mode() === "advanced"));
  menuMode.setAttribute("aria-checked", String(mode() === "advanced"));
};
document.addEventListener("studio:mode", drawMode);
simple.addEventListener("click", () => setMode("simple", true));
advanced.addEventListener("click", () => setMode("advanced", true));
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
  if (theme.account) {
    hasAccount = true;
    modes.hidden = true;
    person.hidden = false;
    person.setAttribute("aria-label", theme.account.label);
    button.popoverTargetElement = account;
    button.setAttribute("aria-controls", account.id);
    // The bar's links again, for the menu on a phone.
    menuLinks.replaceChildren(
      ...theme.links.map((link, i) =>
        menuRow(link, `studio-header-menu-link-${i}`),
      ),
    );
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
  if (nav.matches(":popover-open")) nav.hidePopover();
  if (account.matches(":popover-open")) account.hidePopover();
  fit();
}).observe(bar);

void readBrand().then((theme) => {
  if (theme) draw(theme);
  else if (!storedMode()) setMode("advanced", false);
});
