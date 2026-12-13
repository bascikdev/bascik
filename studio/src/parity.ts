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

export const PARITY: Record<string, Parity> = {
  // The header: the host's links and the words the studio speaks.
  "studio-brand": { view: "the logo leads to the host's home page" },
  "studio-header-links": {
    view: "the host's own pages (an account, signing out) are the person's",
    container: true,
  },
  "studio-header-menu-button": { view: VIEW.panel },
  "studio-mode": {
    view: "Simple or Advanced words are how the studio speaks to the person",
    container: true,
  },
  // The canvas's toolbar.
  "studio-canvas-zoom-out": { view: VIEW.zoom },
  "studio-canvas-fit": { view: VIEW.zoom },
  "studio-canvas-zoom-in": { view: VIEW.zoom },
  "studio-canvas-mode": {
    view: "Select on or off is how the person's clicks are read",
  },
  "studio-canvas-frames": { view: VIEW.zoom },
  "studio-canvas-review": { tool: "review_page" },
  "studio-canvas-articles": { tool: "list_posts" },
  "studio-canvas-phone": { tool: "add_frame" },
  "studio-canvas-tablet": { tool: "add_frame" },
  "studio-canvas-copy": { tool: "duplicate_page" },
  "studio-canvas-remove": { tool: "remove_frame" },
  "studio-canvas-more": { view: VIEW.panel },
  "studio-canvas-panel": { view: VIEW.panel },
  "studio-canvas-offer-phone": { tool: "add_frame" },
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
  "studio-review-hide": { view: VIEW.panel },
  "studio-review-findings": { view: VIEW.select, container: true },
  "studio-review-lists": { view: VIEW.panel, container: true },
  // The source editor in the side panel.
  "studio-source-text": { tool: "edit_file" },
  "studio-source-save": { tool: "edit_file" },
  "studio-source-close": { view: VIEW.panel },
  // Articles: list, start, read and save (src/posts.ts).
  "studio-articles-new": { tool: "new_post", container: true },
  "studio-articles-list": { tool: "read_post", container: true },
  "studio-articles-close": { view: VIEW.panel },
  "studio-articles-back": { view: VIEW.panel },
  "studio-articles-edit": { tool: "write_post", container: true },
  // How to connect the agent.
  "studio-connect": { view: VIEW.help, container: true },
};
