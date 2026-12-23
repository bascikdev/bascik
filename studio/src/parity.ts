/**
 * Every control the studio's panels offer, by its `data-testid`, and the MCP
 * tool that does the same thing, so the person's own AI can do whatever the
 * person can (Collin, 12 Dec 2026). The rule: a control that changes the
 * project (a file, a frame, the canvas) names its tool; a control that only
 * changes what the person sees (zoom, which panel is open, which element is
 * selected) says so, with why, since an agent has nothing to see.
 *
 * `e2e/parity.spec.ts` opens every state of the panels and fails on a control
 * on screen that is not here; `parity.test.ts` fails on a tool named here
 * that the studio does not have. A container entry covers every control
 * inside it (the style rows are one per CSS property).
 */
export type Parity =
  | { tool: string; op?: string; container?: true }
  | { view: string; container?: true };

const VIEW = {
  zoom: "the canvas's zoom is the person's view of it",
  select: "selection is the person's; get_selection reads it",
  panel: "which panel is open is the person's view",
  help: "help for the person: copying a command",
};

/** The menu bar's items (app/src/lib/menu.ts, Command). */
const MENU_ITEMS: Record<string, Parity> = {
  undo: {
    view: "undo takes back the person's own changes in the studio; an agent changes files back with edit_file",
  },
  redo: {
    view: "redo makes again what the person undid in the studio; an agent changes files with edit_file",
  },
  duplicate: { tool: "change_element", op: "duplicate" },
  delete: { tool: "change_element", op: "remove" },
  "move-back": { tool: "change_element", op: "step" },
  "move-ahead": { tool: "change_element", op: "step" },
  "type-text": { tool: "change_element", op: "text" },
  "click-to-edit": {
    view: "Click to edit on or off is how the person's clicks are read",
  },
  "view-source": { tool: "read_file" },
  "view-desktop": { tool: "add_frame" },
  "view-tablet": { tool: "add_frame" },
  "view-phone": { tool: "add_frame" },
  "view-all": { tool: "add_frame" },
  "zoom-in": { view: VIEW.zoom },
  "zoom-out": { view: VIEW.zoom },
  "zoom-fit": { view: VIEW.zoom },
  "zoom-selection": { view: VIEW.zoom },
  "zoom-100": { view: VIEW.zoom },
  panel: { view: VIEW.panel },
  "advanced-mode": {
    view: "Simple or Advanced words are how the studio speaks to the person",
  },
  "remove-frame": { tool: "remove_frame" },
  "new-page": { tool: "write_page" },
  "insert-block": { tool: "change_element", op: "insert" },
  "check-widths": { tool: "review_page" },
  "copy-page": { tool: "duplicate_page" },
  "compare-page": { tool: "compare_page" },
  articles: { tool: "list_posts" },
  content: { tool: "list_collections" },
  navigator: { view: VIEW.panel },
  "all-pages": { tool: "list_pages" },
  "close-others": { tool: "remove_frame" },
};

export const PARITY: Record<string, Parity> = {
  // The header: the host's links and the words the studio speaks.
  "studio-brand": { view: "the logo leads to the host's home page" },
  "studio-header-links": {
    view: "the host's own pages (an account, signing out) are the person's",
    container: true,
  },
  "studio-header-menu-button": { view: VIEW.panel },
  // The header's row: the zoom readout and the panel button.
  "studio-zoom": { view: VIEW.zoom },
  "studio-panel-toggle": { view: VIEW.panel },
  "studio-canvas-offer-phone": { tool: "add_frame" },
  // The menu bar: each menu's name, and its items (MENU_ITEMS), in the
  // dropdown menus and in the phone's sheet.
  ...Object.fromEntries(
    ["edit", "view", "insert", "site"].flatMap((menu) => [
      [`studio-menu-${menu}`, { view: VIEW.panel }],
      [`studio-menu-sheet-${menu}-name`, { view: VIEW.panel }],
    ]),
  ),
  ...Object.fromEntries(
    Object.entries(MENU_ITEMS).flatMap(([command, parity]) => [
      [`studio-menu-item-${command}`, parity],
      [`studio-menu-sheet-item-${command}`, parity],
    ]),
  ),
  // Insert, New page: its name, then add or cancel.
  "studio-new-page-name": { tool: "write_page" },
  "studio-new-page-add": { tool: "write_page" },
  "studio-new-page-cancel": { view: VIEW.panel },
  // A frame: its title moves it, its corner resizes it.
  "studio-frame-title": { tool: "place_frame" },
  "studio-frame-grip": { tool: "place_frame" },
  // The context menu of an element.
  "studio-context-edit": { view: VIEW.panel },
  "studio-context-inside": { view: VIEW.select },
  "studio-context-edit-text": { tool: "change_element", op: "text" },
  "studio-context-component-source": { tool: "read_file" },
  "studio-context-source": { tool: "read_file" },
  "studio-context-move-back": { tool: "change_element", op: "step" },
  "studio-context-move-ahead": { tool: "change_element", op: "step" },
  "studio-context-duplicate": { tool: "change_element", op: "duplicate" },
  "studio-context-delete": { tool: "change_element", op: "remove" },
  "studio-context-insert": { tool: "change_element", op: "insert" },
  // The inspector.
  "studio-inspector-path": { view: VIEW.select, container: true },
  "studio-inspector-enter": { view: VIEW.select },
  "studio-inspector-component-source": { tool: "read_component" },
  "studio-inspector-move-back": { tool: "change_element", op: "step" },
  "studio-inspector-move-ahead": { tool: "change_element", op: "step" },
  "studio-inspector-align": {
    tool: "change_element",
    op: "style",
    container: true,
  },
  "studio-inspector-duplicate": { tool: "change_element", op: "duplicate" },
  "studio-inspector-view-source": { tool: "read_file" },
  "studio-inspector-remove": { tool: "change_element", op: "remove" },
  "studio-inspector-text": { tool: "change_element", op: "text" },
  "studio-inspector-props": {
    tool: "change_element",
    op: "prop",
    container: true,
  },
  "studio-inspector-settings": {
    tool: "change_element",
    op: "setting",
    container: true,
  },
  "studio-inspector-variant": { tool: "set_variant" },
  "studio-inspector-new-variant": { tool: "create_variant", container: true },
  "studio-inspector-styles": {
    tool: "change_element",
    op: "style",
    container: true,
  },
  "studio-inspector-add-style": { tool: "change_element", op: "style" },
  "studio-inspector-insert": {
    tool: "change_element",
    op: "insert",
    container: true,
  },
  "studio-inspector-extract": { tool: "extract_selection", container: true },
  // The review.
  "studio-compare-hide": { view: VIEW.panel },
  "studio-compare-changes": { view: VIEW.select, container: true },
  "studio-compare-use": { tool: "promote_page" },
  "studio-review-hide": { view: VIEW.panel },
  "studio-review-findings": { view: VIEW.select, container: true },
  "studio-review-lists": { view: VIEW.panel, container: true },
  // The source editor in the side panel.
  "studio-source-text": { tool: "edit_file" },
  "studio-source-save": { tool: "edit_file" },
  "studio-source-close": { view: VIEW.panel },
  // Articles: list, start, read, save and delete (src/posts.ts).
  "studio-articles-new": { tool: "new_post", container: true },
  "studio-articles-list": { tool: "read_post", container: true },
  "studio-articles-close": { view: VIEW.panel },
  "studio-articles-back": { view: VIEW.panel },
  "studio-articles-edit": { tool: "write_post", container: true },
  "studio-articles-delete": { tool: "delete_post" },
  // Content: the collections, their entries, and one entry (src/collections.ts).
  "studio-content-collections": { tool: "list_entries", container: true },
  "studio-content-new": { tool: "new_entry", container: true },
  "studio-content-list": { tool: "read_entry", container: true },
  "studio-content-close": { view: VIEW.panel },
  "studio-content-up": { view: VIEW.panel },
  "studio-content-back": { view: VIEW.panel },
  "studio-content-edit": { tool: "write_entry", container: true },
  // The navigator: the site's pages (list_pages, list_routes, open_page),
  // its blocks (list_components) and its files (list_files, read_file).
  "studio-navigator-toggle": { view: VIEW.panel },
  "studio-navigator-close": { view: VIEW.panel },
  "studio-navigator-tabs": { view: VIEW.panel, container: true },
  "studio-navigator-find": { tool: "list_pages" },
  "studio-navigator-tree": { tool: "open_page", container: true },
  "studio-navigator-more": { tool: "list_pages" },
  "studio-navigator-all": { tool: "list_pages" },
  "studio-navigator-blocks": { tool: "list_components", container: true },
  "studio-navigator-files": { tool: "read_file", container: true },
  "studio-all-pages-body": { tool: "open_page", container: true },
  "studio-all-pages-close": { view: VIEW.panel },
  "studio-all-pages-back": { tool: "list_pages" },
  "studio-all-pages-next": { tool: "list_pages" },
  // What made the selected block (explain_block), and its file.
  "studio-inspector-origin-open": { tool: "explain_block" },
  // How to connect the agent.
  "studio-connect": { view: VIEW.help, container: true },
};
