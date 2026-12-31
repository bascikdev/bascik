// The menu bar's drawing and keyboard, from the rules in lib/menu.ts. It
// follows the WAI-ARIA menubar pattern:
// - The bar is one Tab stop; Left and Right move between Edit, View,
//   Insert and Site (Home and End to the ends), and with a menu open they
//   open the next one. Down, Enter or Space opens a menu at its first item,
//   Up at its last.
// - In a menu, Down and Up move (wrapping), Home and End go to the ends, a
//   letter goes to the next item starting with it, Enter or Space chooses,
//   Escape closes and gives the keyboard back to the menu's name, and Tab
//   closes it and moves on.
// - An item that is off can still get the keyboard (so a screen reader
//   hears why it is off) but does nothing when chosen.
// - A click outside, the window losing focus (a click in a frame's page)
//   or a resize closes the menu.
// The elements are made here without classes: the header's style reaches
// them by role and `data-part` under its own containers, and its script
// hands this module its elements, since Bascik renames a component's ids
// and classes in the component's own files only.
import {
  ariaShortcut,
  menus,
  shortcutText,
  type Command,
  type Entry,
  type Menu,
  type MenuItem,
  type MenuState,
} from "../../lib/menu.ts";

export interface MenubarParts {
  /** The role="menubar" element in the header's row. */
  bar: HTMLElement;
  /** Where the dropdown menus (popovers) go. */
  menus: HTMLElement;
  /** The sections of the collapsed sheet, on a phone. */
  sheet: HTMLElement;
}

export interface Menubar {
  setState(next: Partial<MenuState>): void;
  state(): MenuState;
  close(): void;
}

const SVG = "http://www.w3.org/2000/svg";

/** A check for a chosen item, or a dot for the chosen one of a set. */
function mark(kind: MenuItem["kind"]): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  if (kind === "radio") {
    const dot = document.createElementNS(SVG, "circle");
    dot.setAttribute("cx", "8");
    dot.setAttribute("cy", "8");
    dot.setAttribute("r", "3");
    dot.setAttribute("fill", "currentColor");
    svg.append(dot);
  } else {
    const tick = document.createElementNS(SVG, "path");
    tick.setAttribute("d", "M3.5 8.5l3 3 6-7");
    tick.setAttribute("fill", "none");
    tick.setAttribute("stroke", "currentColor");
    tick.setAttribute("stroke-width", "1.75");
    svg.append(tick);
  }
  return svg;
}

/**
 * One item as a button: its check, its words (and why it is off), its
 * keys. `inMenu` items carry the menu roles; the sheet's are plain buttons
 * with aria-pressed for a choice.
 */
function itemButton(
  item: MenuItem,
  state: MenuState,
  inMenu: boolean,
  showNote: boolean,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.command = item.command;
  button.dataset.label = item.label;
  button.dataset.testid = `studio-menu${inMenu ? "" : "-sheet"}-item-${item.command}`;
  const choice = item.kind !== "command";
  if (inMenu) {
    button.tabIndex = -1;
    button.setAttribute(
      "role",
      item.kind === "checkbox"
        ? "menuitemcheckbox"
        : item.kind === "radio"
          ? "menuitemradio"
          : "menuitem",
    );
    if (choice) button.setAttribute("aria-checked", String(!!item.checked));
  } else if (choice) {
    button.setAttribute("aria-pressed", String(!!item.checked));
  }
  if (item.disabled) button.setAttribute("aria-disabled", "true");
  const check = document.createElement("span");
  check.dataset.part = "check";
  if (choice && item.checked) check.append(mark(item.kind));
  const words = document.createElement("span");
  words.dataset.part = "words";
  const label = document.createElement("span");
  label.dataset.part = "label";
  label.textContent = item.label;
  words.append(label);
  if (item.disabled) button.setAttribute("aria-description", item.disabled);
  if (item.disabled && showNote) {
    const note = document.createElement("span");
    note.dataset.part = "note";
    note.textContent = item.disabled;
    words.append(note);
  }
  button.append(check, words);
  if (item.shortcut) {
    const keys = document.createElement("kbd");
    keys.dataset.part = "keys";
    keys.textContent = shortcutText(item.shortcut, state.mac);
    button.setAttribute(
      "aria-keyshortcuts",
      ariaShortcut(item.shortcut, state.mac),
    );
    button.append(keys);
  }
  const tip = item.disabled || item.hint;
  if (tip) button.title = tip;
  return button;
}

/**
 * A menu's entries as elements. Why an item is off is written under it;
 * when several items of one group (between separators) are off for the
 * same reason, it is written once, under the last of them, so a menu
 * never repeats a sentence. Every item that is off also carries its
 * reason as its description and tooltip.
 */
function drawEntries(
  entries: Entry[],
  state: MenuState,
  inMenu: boolean,
): HTMLElement[] {
  const out: HTMLElement[] = [];
  let group: MenuItem[] = [];
  const flush = () => {
    const count = new Map<string, number>();
    for (const item of group) {
      if (item.disabled)
        count.set(item.disabled, (count.get(item.disabled) ?? 0) + 1);
    }
    group.forEach((item, i) => {
      const shared = (count.get(item.disabled) ?? 0) > 1;
      out.push(itemButton(item, state, inMenu, !shared));
      const lastOfReason =
        shared &&
        !group.slice(i + 1).some((next) => next.disabled === item.disabled);
      if (lastOfReason) {
        const note = document.createElement("p");
        note.dataset.part = "group-note";
        note.setAttribute("aria-hidden", "true");
        note.textContent = item.disabled;
        out.push(note);
      }
    });
    group = [];
  };
  for (const entry of entries) {
    if (entry === "separator") {
      flush();
      out.push(rule());
    } else group.push(entry);
  }
  flush();
  return out;
}

function rule(): HTMLHRElement {
  const line = document.createElement("hr");
  line.setAttribute("role", "separator");
  return line;
}

export function createMenubar(
  parts: MenubarParts,
  initial: MenuState,
  run: (command: Command) => void,
  /** Called after an item of the sheet is chosen, to close the sheet. */
  sheetDone: () => void,
): Menubar {
  let state = initial;
  let model: Menu[] = menus(state);
  /** The menu that is open, by index, or -1. */
  let open = -1;
  /** The name that has the bar's one Tab stop. */
  let current = 0;

  const triggers: HTMLButtonElement[] = [];
  const lists: HTMLElement[] = [];
  model.forEach((menu, i) => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.setAttribute("role", "menuitem");
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    // Plain ids for aria-controls and aria-labelledby (this module's
    // elements are not in the component's markup, so Bascik scopes none).
    trigger.setAttribute("id", `studio-menu-${menu.id}`);
    trigger.setAttribute("aria-controls", `studio-menu-${menu.id}-list`);
    trigger.dataset.testid = `studio-menu-${menu.id}`;
    trigger.tabIndex = i === 0 ? 0 : -1;
    trigger.textContent = menu.label;
    const list = document.createElement("div");
    list.setAttribute("id", `studio-menu-${menu.id}-list`);
    list.setAttribute("role", "menu");
    list.setAttribute("aria-labelledby", `studio-menu-${menu.id}`);
    list.popover = "manual";
    list.dataset.testid = `studio-menu-${menu.id}-list`;
    trigger.addEventListener("click", () => {
      if (open === i) closeMenu(true);
      else openMenu(i, "first");
    });
    // With a menu open, pointing at another name opens that one.
    trigger.addEventListener("pointerenter", () => {
      if (open !== -1 && open !== i) openMenu(i, "none");
    });
    trigger.addEventListener("keydown", (event) => triggerKey(event, i));
    list.addEventListener("keydown", (event) => listKey(event, i));
    list.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>(
        "button[data-command]",
      );
      if (button) choose(button);
    });
    triggers.push(trigger);
    lists.push(list);
  });
  parts.bar.replaceChildren(...triggers);
  parts.menus.replaceChildren(...lists);

  function drawList(i: number): void {
    const list = lists[i]!;
    const focused = (document.activeElement as HTMLElement | null)?.dataset
      ?.command;
    list.replaceChildren(...drawEntries(model[i]!.items, state, true));
    if (focused && list.matches(":popover-open")) {
      list.querySelector<HTMLElement>(`[data-command="${focused}"]`)?.focus();
    }
  }

  // The items of a menu: its children that run a command (not the
  // separators and the notes).
  const items = (i: number): HTMLButtonElement[] =>
    [...lists[i]!.children].filter(
      (child): child is HTMLButtonElement =>
        child instanceof HTMLButtonElement && !!child.dataset.command,
    );

  function place(i: number): void {
    const at = triggers[i]!.getBoundingClientRect();
    const list = lists[i]!;
    list.style.top = `${at.bottom + 4}px`;
    const width = list.getBoundingClientRect().width;
    const room = document.documentElement.clientWidth;
    list.style.left = `${Math.max(4, Math.min(at.left, room - width - 4))}px`;
  }

  function setCurrent(i: number): void {
    current = i;
    triggers.forEach((trigger, n) => (trigger.tabIndex = n === i ? 0 : -1));
  }

  function openMenu(i: number, focus: "first" | "last" | "none"): void {
    if (open !== -1 && open !== i) closeMenu(false);
    setCurrent(i);
    drawList(i);
    const list = lists[i]!;
    if (!list.matches(":popover-open")) list.showPopover();
    place(i);
    open = i;
    triggers[i]!.setAttribute("aria-expanded", "true");
    const all = items(i);
    if (focus === "first") all[0]?.focus();
    else if (focus === "last") all.at(-1)?.focus();
    else triggers[i]!.focus();
  }

  function closeMenu(giveBack: boolean): void {
    if (open === -1) return;
    const i = open;
    open = -1;
    if (lists[i]!.matches(":popover-open")) lists[i]!.hidePopover();
    triggers[i]!.setAttribute("aria-expanded", "false");
    if (giveBack) triggers[i]!.focus();
  }

  function choose(button: HTMLButtonElement): void {
    if (button.getAttribute("aria-disabled") === "true") return;
    closeMenu(true);
    run(button.dataset.command as Command);
  }

  function triggerKey(event: KeyboardEvent, i: number): void {
    const count = triggers.length;
    const go = (n: number) => {
      const next = (n + count) % count;
      if (open !== -1) openMenu(next, "first");
      else {
        setCurrent(next);
        triggers[next]!.focus();
      }
    };
    switch (event.key) {
      case "ArrowRight":
        go(i + 1);
        break;
      case "ArrowLeft":
        go(i - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(count - 1);
        break;
      case "ArrowDown":
      case "Enter":
      case " ":
        openMenu(i, "first");
        break;
      case "ArrowUp":
        openMenu(i, "last");
        break;
      case "Escape":
        closeMenu(true);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function listKey(event: KeyboardEvent, i: number): void {
    const all = items(i);
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (n: number) => all[(n + all.length) % all.length]?.focus();
    switch (event.key) {
      case "ArrowDown":
        focus(at + 1);
        break;
      case "ArrowUp":
        focus(at - 1);
        break;
      case "Home":
        focus(0);
        break;
      case "End":
        focus(all.length - 1);
        break;
      case "ArrowRight":
        openMenu((i + 1) % triggers.length, "first");
        break;
      case "ArrowLeft":
        openMenu((i - 1 + triggers.length) % triggers.length, "first");
        break;
      case "Escape":
        closeMenu(true);
        break;
      case "Enter":
      case " ":
        if (at !== -1) choose(all[at]!);
        break;
      case "Tab":
        closeMenu(false);
        return;
      default: {
        // A letter: the next item whose words start with it.
        if (event.key.length !== 1 || event.metaKey || event.ctrlKey) return;
        const letter = event.key.toLowerCase();
        const starts = (n: number) =>
          all[n]!.dataset.label!.toLowerCase().startsWith(letter);
        for (let step = 1; step <= all.length; step++) {
          const n = (at + step) % all.length;
          if (starts(n)) {
            all[n]!.focus();
            break;
          }
        }
      }
    }
    event.preventDefault();
  }

  // A press outside the bar and its menus closes the open menu.
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (open === -1) return;
      const target = event.target as Node;
      if (parts.bar.contains(target) || parts.menus.contains(target)) return;
      closeMenu(false);
    },
    true,
  );
  // A click in a frame's page takes the focus out of this window.
  addEventListener("blur", () => closeMenu(false));
  addEventListener("resize", () => closeMenu(false));
  // The bar's one Tab stop is the name used last.
  parts.bar.addEventListener("focusin", (event) => {
    const i = triggers.indexOf(event.target as HTMLButtonElement);
    if (i !== -1) setCurrent(i);
  });

  /** The sheet: each menu a section that opens in place. */
  function drawSheet(): void {
    const opened = new Set(
      [...parts.sheet.children]
        .filter((each) => (each as HTMLDetailsElement).open)
        .map((each) => (each as HTMLElement).dataset.menu),
    );
    parts.sheet.replaceChildren(
      ...model.map((menu) => {
        const section = document.createElement("details");
        section.dataset.menu = menu.id;
        section.dataset.testid = `studio-menu-sheet-${menu.id}`;
        section.open = opened.has(menu.id);
        const summary = document.createElement("summary");
        summary.dataset.part = "summary";
        summary.dataset.testid = `studio-menu-sheet-${menu.id}-name`;
        summary.textContent = menu.label;
        const body = document.createElement("div");
        body.dataset.part = "items";
        body.append(...drawEntries(menu.items, state, false));
        section.append(summary, body);
        return section;
      }),
    );
  }
  parts.sheet.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>(
      "button[data-command]",
    );
    if (!button || button.getAttribute("aria-disabled") === "true") return;
    sheetDone();
    run(button.dataset.command as Command);
  });

  drawSheet();
  return {
    setState(next) {
      state = { ...state, ...next };
      const now = menus(state);
      if (JSON.stringify(now) === JSON.stringify(model)) return;
      model = now;
      if (open !== -1) drawList(open);
      drawSheet();
    },
    state: () => state,
    close: () => closeMenu(false),
  };
}
