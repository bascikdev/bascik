import { describe, expect, test } from "vitest";
import {
  allItems,
  ariaShortcut,
  commandForKey,
  initialState,
  menus,
  shortcutText,
  type KeyPress,
  type MenuState,
  withTyped,
} from "./menu.ts";

const state = (change: Partial<MenuState> = {}): MenuState => ({
  ...initialState("simple", true),
  ...change,
});
const item = (s: MenuState, command: string) =>
  allItems(s).find((each) => each.command === command);
const block = (
  change: Partial<NonNullable<MenuState["block"]>> = {},
): NonNullable<MenuState["block"]> => ({
  moves: [
    { label: "Move up", blocked: "" },
    { label: "Move down", blocked: "It is the last one." },
  ],
  name: "Main heading",
  texts: "one",
  canAddBelow: true,
  ...change,
});

describe("the menus", () => {
  test("are Edit, View, Insert and Site, in that order", () => {
    expect(menus(state()).map((menu) => menu.label)).toEqual([
      "Edit",
      "View",
      "Insert",
      "Site",
    ]);
  });

  test("every item is named, and every item that is off says why", () => {
    for (const mode of ["simple", "advanced"] as const) {
      for (const s of [
        state({ mode }),
        state({ mode, block: block(), page: "Home", frameSelected: true }),
      ]) {
        for (const each of allItems(s)) {
          expect(each.label).not.toBe("");
          expect(typeof each.disabled).toBe("string");
        }
      }
    }
    const empty = state();
    expect(item(empty, "undo")).toMatchObject({
      label: "Undo",
      disabled: "Nothing to undo yet.",
    });
    expect(item(empty, "redo")!.disabled).toBe("Nothing to redo.");
    expect(item(empty, "duplicate")!.disabled).toBe(
      "Select a block on a page first.",
    );
    expect(item(empty, "zoom-fit")!.disabled).toBe(
      "There is no page on the canvas yet.",
    );
    expect(item(empty, "zoom-100")!.disabled).toBe("It is at 100%.");
    expect(item(empty, "type-text")!.disabled).toBe(
      "Select some text on a page first.",
    );
    expect(item(empty, "new-page")!.disabled).toBe("");
  });

  test("Undo and Redo name what they take back", () => {
    const s = state({ undo: "move", redo: "text change" });
    expect(item(s, "undo")).toMatchObject({ label: "Undo move", disabled: "" });
    expect(item(s, "redo")).toMatchObject({
      label: "Redo text change",
      disabled: "",
    });
  });

  test("a selected block turns on its items, with each move's own reason", () => {
    const s = state({ block: block() });
    expect(item(s, "duplicate")!.disabled).toBe("");
    expect(item(s, "delete")!.disabled).toBe("");
    expect(item(s, "move-back")!.disabled).toBe("");
    expect(item(s, "move-ahead")!.disabled).toBe("It is the last one.");
    expect(item(s, "insert-block")!.disabled).toBe("");
    const words = state({
      block: block({ texts: "some", canAddBelow: false }),
    });
    expect(item(words, "type-text")!.disabled).toBe(
      "This holds more than one text. Double-click the words you mean.",
    );
    // An image, or words a script made: there is nothing to double-click.
    const image = state({ block: block({ texts: "none" }) });
    expect(item(image, "type-text")!.disabled).toBe(
      "There are no words here that can be typed on the page.",
    );
    expect(item(words, "insert-block")!.disabled).toBe(
      "The site has no blocks to add yet.",
    );
  });

  test("Delete names the block it removes, so it is not taken for a word's", () => {
    expect(item(state({ block: block() }), "delete")!.label).toBe(
      "Delete main heading",
    );
    expect(item(state(), "delete")!.label).toBe("Delete");
  });

  test("View starts with the navigator, All pages and Close other pages", () => {
    const view = (s: MenuState) =>
      menus(s)[1]!
        .items.slice(0, 4)
        .map((each) => (each === "separator" ? each : each.command));
    expect(view(state())).toEqual([
      "navigator",
      "all-pages",
      "close-others",
      "separator",
    ]);
    // The navigator is a checkbox that follows whether it is open.
    expect(item(state(), "navigator")).toMatchObject({
      kind: "checkbox",
      checked: false,
      label: "Show pages and blocks",
    });
    expect(
      item(state({ navigatorOpen: true, mode: "advanced" }), "navigator"),
    ).toMatchObject({ checked: true, label: "Show navigator" });
    // Close other pages is off, and says why, with one page on the canvas.
    expect(item(state({ pagesOnCanvas: 1 }), "close-others")).toMatchObject({
      disabled: "Only one page is on the canvas.",
    });
    expect(item(state({ pagesOnCanvas: 2 }), "close-others")).toMatchObject({
      disabled: "",
    });
  });

  test("the sizes are radio items, exactly one checked", () => {
    for (const view of ["desktop", "tablet", "phone", "all"] as const) {
      const radios = allItems(state({ view })).filter(
        (each) => each.kind === "radio",
      );
      expect(radios.map((each) => each.command)).toEqual([
        "view-desktop",
        "view-tablet",
        "view-phone",
        "view-all",
      ]);
      expect(
        radios.filter((each) => each.checked).map((each) => each.command),
      ).toEqual([`view-${view}`]);
    }
  });

  test("Articles is in Site only when the site keeps articles", () => {
    expect(item(state(), "articles")).toBeUndefined();
    const site = menus(state({ content: ["articles"] }))[3]!;
    expect(site.items.at(-2)).toBe("separator");
    expect(site.items.at(-1)).toMatchObject({
      command: "articles",
      label: "Articles",
    });
  });

  test("Content is in Site, after Articles, only when the site keeps other collections", () => {
    expect(item(state({ content: ["articles"] }), "content")).toBeUndefined();
    const site = menus(state({ content: ["articles", "collections"] }))[3]!;
    expect(site.items.slice(-2)).toMatchObject([
      { command: "articles", label: "Articles" },
      { command: "content", label: "Content" },
    ]);
  });

  test("comparing is for a copy: off, with the reason, on any other page", () => {
    expect(item(state({ page: null }), "compare-page")!.disabled).not.toBe("");
    const home = item(state({ page: "Home" }), "compare-page")!;
    expect(home.label).toBe("See what a copy changes");
    expect(home.disabled).toBe(
      "This page is not a copy. Try changes on a copy first, then see what it changes.",
    );
    const draft = item(state({ page: "Home 1", draft: true }), "compare-page")!;
    expect(draft.label).toBe("See what Home 1 changes");
    expect(draft.disabled).toBe("");
  });

  test("Site's items name the page they act on", () => {
    const s = state({ page: "Home" });
    expect(item(s, "check-widths")!.label).toBe("Check Home at all widths");
    expect(item(s, "copy-page")!.label).toBe("Try changes on a copy of Home");
    expect(
      item(state({ page: "Home", reviewing: true }), "check-widths")!.disabled,
    ).toBe("A check is already running.");
  });

  test("Simple uses plain words; Advanced adds the developer's items", () => {
    const simple = state({ block: block(), frameSelected: true });
    const advanced = { ...simple, mode: "advanced" as const };
    expect(item(simple, "duplicate")!.label).toBe("Make a copy");
    expect(item(advanced, "duplicate")!.label).toBe("Duplicate");
    expect(item(simple, "view-source")).toBeUndefined();
    expect(item(advanced, "view-source")!.disabled).toBe("");
    expect(item(simple, "remove-frame")).toBeUndefined();
    expect(item(advanced, "remove-frame")!.disabled).toBe("");
    expect(item(simple, "insert-block")!.label).toBe("Block below this");
    expect(item(advanced, "insert-block")!.label).toBe(
      "Component after the selection",
    );
  });

  test("Advanced mode is in View unless a host's account menu holds it", () => {
    expect(item(state(), "advanced-mode")).toMatchObject({
      kind: "checkbox",
      checked: false,
    });
    expect(item(state({ accountMenu: true }), "advanced-mode")).toBeUndefined();
  });
});

describe("shortcuts", () => {
  test("are written as each platform writes them", () => {
    const s = state();
    const undo = item(s, "undo")!.shortcut!;
    const redo = item(s, "redo")!.shortcut!;
    const zoomIn = item(s, "zoom-in")!.shortcut!;
    const zoomOut = item(s, "zoom-out")!.shortcut!;
    expect(shortcutText(undo, true)).toBe("⌘Z");
    expect(shortcutText(redo, true)).toBe("⇧⌘Z");
    expect(shortcutText(redo, false)).toBe("Ctrl+Shift+Z");
    expect(shortcutText(zoomIn, true)).toBe("⌘+");
    expect(shortcutText(zoomOut, false)).toBe("Ctrl+−");
    expect(shortcutText(item(s, "delete")!.shortcut!, true)).toBe("⌫");
    expect(ariaShortcut(redo, true)).toBe("Meta+Shift+Z");
    expect(ariaShortcut(zoomIn, false)).toBe("Control+Plus");
  });

  const press = (key: string, change: Partial<KeyPress> = {}): KeyPress => ({
    key,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...change,
  });

  test("a key press runs its item", () => {
    const mac = state();
    const other = state({ mac: false });
    expect(commandForKey(press("z", { metaKey: true }), mac)).toBe("undo");
    expect(
      commandForKey(press("Z", { metaKey: true, shiftKey: true }), mac),
    ).toBe("redo");
    expect(commandForKey(press("z", { ctrlKey: true }), mac)).toBeNull();
    expect(commandForKey(press("z", { ctrlKey: true }), other)).toBe("undo");
    expect(commandForKey(press("y", { ctrlKey: true }), other)).toBe("redo");
    expect(commandForKey(press("y", { metaKey: true }), mac)).toBeNull();
    expect(commandForKey(press("\\", { metaKey: true }), mac)).toBe(
      "navigator",
    );
    expect(commandForKey(press("\\", { ctrlKey: true }), other)).toBe(
      "navigator",
    );
    expect(commandForKey(press("\\"), mac)).toBeNull();
    expect(
      commandForKey(press("z", { metaKey: true, altKey: true }), mac),
    ).toBeNull();
  });

  test("the copy and Delete run only with a block selected", () => {
    const none = state();
    const selected = state({ block: block() });
    expect(commandForKey(press("d", { metaKey: true }), none)).toBeNull();
    expect(commandForKey(press("Delete"), none)).toBeNull();
    expect(commandForKey(press("d", { metaKey: true }), selected)).toBe(
      "duplicate",
    );
    expect(commandForKey(press("Delete"), selected)).toBe("delete");
    expect(commandForKey(press("Backspace"), selected)).toBe("delete");
    expect(
      commandForKey(press("Backspace", { shiftKey: true }), selected),
    ).toBeNull();
  });
});

test("a refusal repeats the words that were typed, whole, and nothing when there were none", () => {
  const words = "Our picks\n" + "a".repeat(5000);
  expect(withTyped("It changed.", words)).toBe(
    `It changed. What you typed: ${words}`,
  );
  expect(withTyped("It changed.", "  ")).toBe("It changed.");
});
