import { expect, test, type Page } from "@playwright/test";
import { choose, openPages } from "./menu.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addReviewPages, removeReviewPages } from "./review-fixture.ts";

// The studio is used split screen, beside the person's agent, so every width
// from the minimum, 360px, to 1920px is a normal case. This walks all of them
// in 20px steps, at two heights, in four states, and checks the layout rules
// mechanically:
// - the document never scrolls sideways or down (the inspector scrolls in
//   itself);
// - the canvas gets the room (studio-canvas/narrow.ts): the inspector, when
//   open, is a column of at most 35% of the width from 1024 up, and a sheet
//   under the canvas of at most 40% of the height under 1024; closed, the
//   canvas is the whole window; the toolbar's Inspector button says which
//   (aria-expanded);
// - the toolbar is one row inside the canvas, its contents on one center line
//   with equal space above and below, its buttons one height;
// - every group of buttons is one row;
// - no control sticks out of its container or the window;
// - no text is cut off, except in a deliberately scrollable code field
//   (marked `data-scrolls`);
// - a label's text sits directly above its field (8px at most, same left
//   edge) or beside it (8px from the label column, which is only as wide as
//   the longest label in its grid);
// - after "fit", from 1024 up the frames with their titles are centered in
//   the part of the canvas under the toolbar (2px); under 1024 one frame
//   (the one the frame switcher names) is fitted by its width: at 50% or
//   more, centered across when it fits whole, else its left edge 16px in,
//   its title 16px under the toolbar; and no frame title is cut inside its
//   size: it shows "name · W × H" whole, or the name alone (which may end in
//   an ellipsis), with the full title as its accessible name;
// - no step of the path is named "component" (a component's tag is named
//   after its component);
// - a style row is shown only for a property the rule sets (its value is not
//   empty, unless it was just added and has the keyboard);
// - a color row's swatch (and the mark where a color has no picker) is 24px
//   or more each way, on the center line of the field or label that holds
//   it, and inside it; the line of swatches and words under a field starts
//   at the field's left edge and stays inside the panel;
// - the connect help follows the content directly (16px), never pinned to
//   the bottom of the panel;
// - all of this with a review's findings listed in the panel too.

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const INDEX = join(PROJECT, "src", "pages", "index.html");
const CARD = join(PROJECT, "src", "components", "book-card", "book-card.html");
const read = (file: string) => readFileSync(file, "utf8");
// Read when the spec loads, before any spec runs: the fixture as copied.
const INDEX_HTML = read(INDEX);
const CARD_HTML = read(CARD);
const STYLES = join(PROJECT, "src", "pages", "css", "styles.css");
const STYLES_CSS = read(STYLES);

/** Every 20px from 360 to 1920, then the very wide screens (UI rule 3a):
    1440p, 4K, 5K and 8K wide. */
const WIDE = [2560, 3840, 5120, 7680];
const WIDTHS = [
  ...Array.from({ length: (1920 - 360) / 20 + 1 }, (_, i) => 360 + i * 20),
  ...WIDE,
];
const HEIGHTS = [800, 600];
/**
 * For the sweeps that force the panel open or closed: every 40px, and each
 * side of the 1024 switch between sheet and column, so the whole run stays
 * inside its timeout.
 */
const PANEL_WIDTHS = [
  ...new Set([
    ...WIDTHS.filter((width) => width <= 1920 && width % 40 === 0),
    ...WIDE,
    1000,
    1020,
    1024,
    1040,
  ]),
].sort((a, b) => a - b);

/** The rules, checked in the page. Returns one line per broken rule. */
async function audit(): Promise<string[]> {
  // The window's resize event (the panel's layout) and the header's
  // ResizeObserver run in the next frames: let them, fit the frames to this
  // window as a person would after resizing it (View, Fit to screen), and
  // let the header settle.
  const frames2 = () =>
    new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    );
  await frames2();
  document.dispatchEvent(
    new CustomEvent("studio:command", { detail: { command: "zoom-fit" } }),
  );
  await frames2();
  const problems: string[] = [];
  const width = innerWidth;
  const box = (element: Element) => element.getBoundingClientRect();
  const nameOf = (element: Element) =>
    (element as HTMLElement).dataset?.testid ||
    element.id ||
    `${element.tagName.toLowerCase()}${element.getAttribute("aria-label") ? `[${element.getAttribute("aria-label")}]` : ""}`;
  // The frames on the canvas pan and zoom with it: they are not the
  // studio's layout.
  const shown = (element: Element) =>
    element.checkVisibility({ visibilityProperty: true }) &&
    box(element).width > 1 &&
    element.closest('[data-testid="studio-frame"]') === null;
  const scrolls = (element: Element) =>
    element.closest("[data-scrolls]") !== null;

  const root = document.documentElement;
  if (root.scrollWidth > width) {
    problems.push(`page: scrolls sideways (${root.scrollWidth} > ${width})`);
  }
  if (root.scrollHeight > innerHeight) {
    problems.push(`page: scrolls down (${root.scrollHeight} > ${innerHeight})`);
  }
  const canvas = document.querySelector('[data-testid="studio-canvas"]')!;
  const inspector = document.querySelector("aside")!;
  const toggle = document.querySelector('[data-testid="studio-panel-toggle"]')!;
  const open = inspector.checkVisibility();
  if (toggle.getAttribute("aria-expanded") !== String(open)) {
    problems.push(
      `panel: ${open ? "open" : "closed"} but its button says aria-expanded=${toggle.getAttribute("aria-expanded")}`,
    );
  }
  if (!open) {
    // The whole window under the studio's header, beside the navigator
    // while it is a column (from 1312 wide; below that it is a drawer
    // over the canvas, which keeps the whole window).
    const header = document
      .querySelector('[data-testid="studio-header"]')!
      .getBoundingClientRect();
    const navigator = document.querySelector(
      '[data-testid="studio-navigator"]',
    );
    const column =
      navigator?.checkVisibility() &&
      getComputedStyle(navigator).position !== "absolute"
        ? box(navigator)
        : null;
    if (column && Math.abs(box(canvas).left - column.right) > 1) {
      problems.push("canvas: not beside the navigator's column");
    }
    if (
      Math.abs(box(canvas).width - (width - (column?.width ?? 0))) > 1 ||
      Math.abs(box(canvas).top - header.bottom) > 1 ||
      Math.abs(box(canvas).height - (innerHeight - header.bottom)) > 1
    ) {
      problems.push("canvas: not the whole window while the panel is closed");
    }
  } else if (width < 1024) {
    // A sheet under the canvas, at most 40% of the height; 60% while it
    // holds something written in (the source editor, an article), which
    // needs the lines (studio-inspector.html, data-editing).
    if (box(inspector).top < box(canvas).bottom - 1) {
      problems.push("panel: not under the canvas under 1024 wide");
    }
    const share = (inspector as HTMLElement).dataset.editing ? 0.6 : 0.4;
    if (box(inspector).height > share * innerHeight + 1) {
      problems.push(
        `panel: ${Math.round(box(inspector).height)}px tall, over ${share * 100}% of ${innerHeight}`,
      );
    }
  } else {
    if (box(inspector).left < box(canvas).right - 1) {
      problems.push("panel: not beside the canvas from 1024 wide");
    }
    // At most 35% of the width; half while it holds something written in
    // (studio-inspector.html, data-editing: min(44rem, 50vw)).
    const part = (inspector as HTMLElement).dataset.editing ? 0.5 : 0.35;
    if (box(inspector).width > part * width + 1) {
      problems.push(
        `panel: ${Math.round(box(inspector).width)}px wide, over ${part * 100}% of ${width}`,
      );
    }
  }

  // The header's row: one row at every width (UI rule 1), nothing cut off,
  // every item on its center line (rule 6); collapsed, it is the brand and
  // the menu button only (rule 2).
  const bar = document.querySelector('[data-testid="studio-header"] > div')!;
  const barBox = box(bar);
  if (bar.scrollWidth > bar.clientWidth + 1) {
    problems.push("header: its contents are cut off");
  }
  const items = [...bar.children].filter(shown);
  // Equal room above and below each item (UI rule 6), inside the row's
  // padding, and the row's buttons one height.
  const inner = {
    top: barBox.top + parseFloat(getComputedStyle(bar).paddingTop),
    bottom: barBox.bottom - parseFloat(getComputedStyle(bar).paddingBottom),
  };
  const heights = items
    .filter((item) => item.tagName === "BUTTON")
    .map((item) => box(item).height);
  if (heights.length > 1 && Math.max(...heights) - Math.min(...heights) > 0.5) {
    problems.push(
      `header: buttons of different heights (${heights.join(", ")})`,
    );
  }
  for (const item of items) {
    const b = box(item);
    const above = b.top - inner.top;
    const below = inner.bottom - b.bottom;
    if (Math.abs(above - below) > 1) {
      problems.push(
        `header: ${nameOf(item)} not centered (${above.toFixed(1)} above, ${below.toFixed(1)} below)`,
      );
    }
    if (b.left < barBox.left - 0.5 || b.right > barBox.right + 0.5) {
      problems.push(`header: ${nameOf(item)} cut off`);
    }
  }
  const menubar = document.querySelector('[data-testid="studio-menubar"]')!;
  const collapsed = !shown(menubar);
  if (collapsed) {
    const names = items.map(nameOf).join(", ");
    if (
      items.length !== 2 ||
      !shown(
        document.querySelector('[data-testid="studio-header-menu-button"]')!,
      )
    ) {
      problems.push(
        `header: collapsed, it shows ${names}, not the brand and the menu button`,
      );
    }
  } else {
    const names = [...menubar.children].filter(shown);
    if (names.length !== 4) {
      problems.push(`menu bar: ${names.length} menus shown, not 4`);
    }
    const tops = names.map((name) => box(name).top);
    if (Math.max(...tops) - Math.min(...tops) > 0.5) {
      problems.push("menu bar: more than one row");
    }
    if (width < 640) problems.push("header: not collapsed on a phone");
  }

  // Groups of buttons, and rows marked as one row, are one row.
  for (const group of document.querySelectorAll("body *")) {
    if (!shown(group)) continue;
    const children = [...group.children].filter(shown);
    const isButtons =
      children.length >= 2 &&
      children.every((child) => child.tagName === "BUTTON");
    if (!isButtons && !group.hasAttribute("data-row")) continue;
    const centers = children.map((child) => {
      const b = box(child);
      return (b.top + b.bottom) / 2;
    });
    if (Math.max(...centers) - Math.min(...centers) > 1) {
      problems.push(
        `group ${nameOf(group)}: not one row (${children.map(nameOf).join(", ")})`,
      );
    }
  }

  // Controls stay inside their container and the window.
  for (const control of document.querySelectorAll(
    "button, input, select, textarea, summary, a[href], [tabindex]",
  )) {
    if (!shown(control) || scrolls(control.parentElement!)) continue;
    const b = box(control);
    if (b.left < -0.5 || b.right > width + 0.5) {
      problems.push(`control ${nameOf(control)}: outside the window`);
      continue;
    }
    const parent = box(control.parentElement!);
    if (b.left < parent.left - 0.5 || b.right > parent.right + 0.5) {
      problems.push(`control ${nameOf(control)}: sticks out of its container`);
    }
  }

  // No text is cut off.
  for (const element of document.querySelectorAll("body *")) {
    if (
      element.matches("input, select, textarea, option, svg *, iframe") ||
      !shown(element) ||
      scrolls(element)
    ) {
      continue;
    }
    const hasText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim(),
    );
    if (!hasText) continue;
    if (
      element.clientWidth > 0 &&
      element.scrollWidth > element.clientWidth + 1
    ) {
      problems.push(
        `text ${nameOf(element)}: cut off ("${element.textContent!.trim().slice(0, 30)}")`,
      );
    }
  }

  // A label is directly above its field or beside it.
  const labels = [...document.querySelectorAll("label")].filter(
    (label) => shown(label) && label.control && shown(label.control),
  );
  const textBox = (label: HTMLLabelElement) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    let found: { rect: DOMRect; parent: Element } | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent!.trim() || label.control!.contains(node)) continue;
      const parent = node.parentElement!;
      if (parent.closest("select, option")) continue;
      // Read by a screen reader only (visually hidden): no place on screen.
      if (box(parent).width <= 1) return null;
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.width > 1) found = { rect, parent };
      break;
    }
    return found;
  };
  const widest = new Map<Element | null, number>();
  for (const label of labels) {
    const text = textBox(label);
    if (!text) continue;
    const grid = label.parentElement;
    widest.set(grid, Math.max(widest.get(grid) ?? 0, text.rect.width));
  }
  for (const label of labels) {
    const text = textBox(label);
    if (!text) continue;
    const t = text.rect;
    const f = box(label.control!);
    const stacked =
      f.top >= t.bottom - 1 &&
      f.top - t.bottom <= 9 &&
      Math.abs(f.left - t.left) <= 1;
    // The label's column: the element that holds its text, or the label
    // itself when it is a grid cell of its own (not wrapping its field).
    const column = !label.contains(label.control!)
      ? box(label)
      : text.parent === label || text.parent.contains(label.control!)
        ? t
        : box(text.parent);
    const beside =
      Math.abs((f.top + f.bottom) / 2 - (t.top + t.bottom) / 2) <= 3 &&
      f.left >= column.right - 0.5 &&
      f.left - column.right <= 9 &&
      column.width <= (widest.get(label.parentElement) ?? 0) + 1;
    // A checkbox or radio button comes first, its words right after it, as
    // every platform draws one.
    const tick =
      label.control instanceof HTMLInputElement &&
      (label.control.type === "checkbox" || label.control.type === "radio") &&
      Math.abs((f.top + f.bottom) / 2 - (t.top + t.bottom) / 2) <= 3 &&
      t.left >= f.right - 0.5 &&
      t.left - f.right <= 9;
    if (!stacked && !beside && !tick) {
      problems.push(
        `label "${label.textContent!.replace(/\s+/g, " ").trim().slice(0, 24)}": not directly above or beside ${nameOf(label.control!)}`,
      );
    }
  }

  // Fit centers the frames, titles included, in the canvas; in a narrow
  // window it fits one frame's width (the canvas names it, data-focused).
  const frames = [
    ...document.querySelectorAll<HTMLElement>('[data-testid="studio-frame"]'),
  ]
    .filter((frame) => !frame.hidden)
    .map(box);
  const zoom =
    Number(
      document
        .querySelector('[data-testid="studio-zoom"]')!
        .textContent!.replace("%", ""),
    ) / 100;
  const focused = (canvas as HTMLElement).dataset.focused ?? "";
  if (frames.length > 0 && width < 1024) {
    const element = document.querySelector(
      `[data-testid="studio-frame"][data-frame="${focused}"]`,
    );
    if (!element) {
      problems.push("canvas: fit named no frame");
    } else {
      const b = box(element);
      const view = box(element.querySelector("iframe")!);
      const room = box(canvas).width - 32;
      if (zoom < 0.5 - 0.005) {
        problems.push(`canvas: one frame fitted at ${zoom * 100}%, under 50%`);
      }
      if (view.width <= room + 1) {
        const dx =
          (b.left + b.right - box(canvas).left - box(canvas).right) / 2;
        if (Math.abs(dx) > 2) {
          problems.push(
            `canvas: the fitted frame is off center (${dx.toFixed(1)})`,
          );
        }
      } else if (Math.abs(b.left - box(canvas).left - 16) > 2) {
        problems.push(
          `canvas: the fitted frame's left edge is ${(b.left - box(canvas).left).toFixed(1)}px in, not 16`,
        );
      }
      if (Math.abs(b.top - box(canvas).top - 16) > 2) {
        problems.push(
          `canvas: the fitted frame's title is ${(b.top - box(canvas).top).toFixed(1)}px under the canvas's top, not 16`,
        );
      }
    }
  } else if (frames.length > 0) {
    const area = {
      left: box(canvas).left,
      right: box(canvas).right,
      top: box(canvas).top,
      bottom: box(canvas).bottom,
    };
    const all = {
      left: Math.min(...frames.map((b) => b.left)),
      right: Math.max(...frames.map((b) => b.right)),
      top: Math.min(...frames.map((b) => b.top)),
      bottom: Math.max(...frames.map((b) => b.bottom)),
    };
    const dx = (all.left + all.right - area.left - area.right) / 2;
    const dy = (all.top + all.bottom - area.top - area.bottom) / 2;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
      problems.push(
        `canvas: fit leaves the frames off center (${dx.toFixed(1)}, ${dy.toFixed(1)})`,
      );
    }
  }
  // A frame title is never cut inside its size.
  for (const title of document.querySelectorAll<HTMLElement>(
    '[data-testid="studio-frame-title"]',
  )) {
    const text = title.textContent!.trim();
    const full = title.getAttribute("aria-label") ?? "";
    const clipped = title.scrollWidth > title.clientWidth + 1;
    if (!/ · \d+ × \d+$/.test(full) || !full.startsWith(text)) {
      problems.push(`frame title "${text}": no full title as its name`);
    }
    if (clipped && / · /.test(text)) {
      problems.push(`frame title "${text}": cut inside its size`);
    }
  }

  // A component's tag is named after its component in the path.
  for (const step of document.querySelectorAll(
    '[data-testid="studio-inspector-step"]',
  )) {
    if (step.textContent!.trim() === "component") {
      problems.push('path: a step is named "component"');
    }
  }

  // Style rows only for what the rule sets.
  for (const row of document.querySelectorAll(
    '[data-testid="studio-inspector-styles"] input',
  )) {
    const input = row as HTMLInputElement;
    if (input.value === "" && document.activeElement !== input) {
      problems.push(`style: an empty row for ${input.dataset.testid}`);
    }
  }

  // A color row: its swatches, and the line under its field.
  for (const swatch of document.querySelectorAll(
    '[data-testid^="studio-inspector-"][data-testid*="-pick"]',
  )) {
    if (!shown(swatch)) continue;
    const b = box(swatch);
    const holder = box(swatch.parentElement!);
    if (b.width < 24 - 0.01 || b.height < 24 - 0.01) {
      problems.push(
        `swatch ${nameOf(swatch)}: ${b.width.toFixed(1)} × ${b.height.toFixed(1)}, under 24px`,
      );
    }
    if (
      Math.abs((b.top + b.bottom) / 2 - (holder.top + holder.bottom) / 2) > 1
    ) {
      problems.push(`swatch ${nameOf(swatch)}: off its field's center line`);
    }
    if (b.left < holder.left - 0.5 || b.right > holder.right + 0.5) {
      problems.push(`swatch ${nameOf(swatch)}: sticks out of its container`);
    }
  }
  const styleRows = document.querySelector(
    '[data-testid="studio-inspector-styles"]',
  );
  for (const under of styleRows?.children ?? []) {
    // The rows are marked data-row; what sits between them is a color
    // row's line of swatches and words, under the field of the row before.
    if (under.hasAttribute("data-row") || !shown(under)) continue;
    const b = box(under);
    const field = box(under.previousElementSibling!.children[1]!);
    if (Math.abs(b.left - field.left) > 1 || b.top < field.bottom - 0.5) {
      problems.push("color row: its swatch line is not under its field");
    }
    if (b.right > box(styleRows!).right + 0.5) {
      problems.push("color row: its swatch line sticks out of the panel");
    }
  }

  // The connect help follows the content.
  const connect = document.querySelector('[data-testid="studio-connect"]');
  if (connect && shown(connect)) {
    // The content before it: an element that shows something (an empty
    // spacer pushing it down is not content).
    let before = connect.previousElementSibling;
    while (
      before &&
      !(shown(before) && (before.textContent!.trim() || before.children.length))
    ) {
      before = before.previousElementSibling;
    }
    if (before && box(connect).top - box(before).bottom > 17) {
      problems.push(
        `connect: ${Math.round(box(connect).top - box(before).bottom)}px under the content`,
      );
    }
  }
  return problems;
}

/**
 * Every width at both heights: the broken rules, each with where. With
 * `panel`, the inspector is opened or closed by its button at each size
 * when it is not so already (the person's choice); without, it is as the
 * studio's rules leave it.
 */
async function sweep(
  page: Page,
  state: string,
  panel?: "open" | "closed",
): Promise<string[]> {
  const problems: string[] = [];
  for (const height of HEIGHTS) {
    for (const width of panel ? PANEL_WIDTHS : WIDTHS) {
      await page.setViewportSize({ width, height });
      if (panel) {
        // The resize event has run once the panel's layout is the new one.
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(done)),
        );
        const open = await page.evaluate(
          () => document.documentElement.dataset.panel === "open",
        );
        if (open !== (panel === "open")) await choose(page, "view", "panel");
      }
      for (const problem of await page.evaluate(audit)) {
        problems.push(`${state} ${width}×${height}: ${problem}`);
      }
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // The canvas clips (it never scrolls), so fit the frames to the window the
  // next steps click in, as a person would.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  await choose(page, "view", "zoom-fit");
  return problems;
}

const home = (page: Page) =>
  page
    .getByTestId("studio-frame")
    .filter({ hasText: "index.html" })
    .frameLocator("iframe");

test.beforeAll(() => {
  writeFileSync(INDEX, INDEX_HTML);
  writeFileSync(CARD, CARD_HTML);
});
test.afterAll(() => {
  writeFileSync(INDEX, INDEX_HTML);
  writeFileSync(CARD, CARD_HTML);
  removeReviewPages(PROJECT);
});

/** Fails with the problems grouped by rule, and the first 20 in full. */
function expectNone(problems: string[]): void {
  const byRule = new Map<string, number>();
  for (const problem of problems) {
    const rule = problem.replace(/^[^:]*: /, "").replace(/\(.*\)|".*"/g, "");
    byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
  }
  expect(
    problems,
    `${problems.length} broken: ${JSON.stringify(Object.fromEntries(byRule), null, 1)}\nFirst ones:\n${problems.slice(0, 20).join("\n")}`,
  ).toEqual([]);
}

// One page through every state, in order, one test per state so each sweep
// has its own timeout (all of them in one test passed 20 minutes).
test.describe.serial("the layout holds at every width from 360 to 7680", () => {
  let page: Page;
  test.beforeAll(async ({ browser, baseURL }) => {
    page = await browser.newPage({ baseURL });
  });
  test.afterAll(async () => {
    await page.close();
  });
  test.beforeEach(() => test.setTimeout(600_000));

  test("nothing selected, as the studio leaves the panel", async () => {
    await page.goto("/");
    await expect(home(page).getByTestId("book-card")).toHaveCount(2);
    expectNone(await sweep(page, "nothing selected"));
  });

  test("nothing selected, the panel opened and closed by the person", async () => {
    expectNone([
      ...(await sweep(page, "nothing selected, panel open", "open")),
      ...(await sweep(page, "nothing selected, panel closed", "closed")),
    ]);
  });

  test("a page element selected, the panel as left and closed", async () => {
    await home(page).getByRole("heading", { level: 1 }).click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<h1>",
    );
    await expect(page.getByTestId("studio-inspector-extract")).toBeVisible();
    expectNone([
      ...(await sweep(page, "page element")),
      ...(await sweep(page, "page element, panel closed", "closed")),
    ]);
    await choose(page, "view", "panel");
    await expect(page.getByTestId("studio-inspector-heading")).toBeVisible();
  });

  test("the new variant form", async () => {
    await home(page).getByText("Ada Okafor").click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<book-card>",
    );
    await page.getByTestId("studio-inspector-variant").selectOption("+new");
    expectNone(await sweep(page, "new variant form"));
  });

  test("a component variant with a style from a token", async () => {
    await page
      .getByTestId("studio-inspector-new-variant-name")
      .fill("featured");
    await page.getByTestId("studio-inspector-new-variant-make").click();
    await expect(page.getByTestId("studio-inspector-style-where")).toHaveText(
      /^Variant featured of book-card/,
    );
    // One style set from a token, so the variant's rule has a row.
    await page.getByTestId("studio-inspector-add-style").selectOption("color");
    await page
      .getByTestId("studio-inspector-color-token")
      .selectOption("--color-accent");
    await expect(page.getByTestId("studio-inspector-color")).toHaveValue(
      "var(--color-accent)",
    );
    expectNone(await sweep(page, "component variant"));
  });

  test("an element inside a component", async () => {
    await home(page).getByText("Grace Lin").dblclick();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<p>",
    );
    await expect(page.getByTestId("studio-inspector-color")).toBeVisible();
    expectNone(await sweep(page, "inside a component"));
  });

  test("color rows: a token with a light and a dark swatch, and a token with one", async () => {
    // Still the author's <p>, whose rule sets a color. A site token written
    // as light-dark() gives its row a swatch for each side under the field.
    const before = read(CARD);
    try {
      writeFileSync(
        STYLES,
        STYLES_CSS.replace(
          "  --color-surface:",
          "  --color-ink: light-dark(#1a1a1a, #f0f0f0);\n  --color-surface:",
        ),
      );
      const color = page.getByTestId("studio-inspector-color");
      await expect(
        page.getByTestId("studio-inspector-color-pick"),
      ).toBeVisible();
      await color.fill("var(--color-ink)");
      await color.press("Enter");
      await expect(
        page.getByTestId("studio-inspector-color-pick-light"),
      ).toBeVisible();
      await expect(
        page.getByTestId("studio-inspector-color-pick-dark"),
      ).toBeVisible();
      await page
        .getByTestId("studio-inspector-add-style")
        .selectOption("background");
      await page
        .getByTestId("studio-inspector-background-token")
        .selectOption("--color-accent");
      await expect(
        page.getByTestId("studio-inspector-background-pick"),
      ).toHaveValue("#2a6000");
      await expect(
        page.getByTestId("studio-inspector-background-token-note"),
      ).toBeVisible();
      await expect(
        page.getByTestId("studio-inspector-color-token-note"),
      ).toBeVisible();
      expectNone(await sweep(page, "color rows"));
    } finally {
      writeFileSync(CARD, before);
      writeFileSync(STYLES, STYLES_CSS);
    }
  });

  test("a review's findings in the panel, one of them selected", async () => {
    addReviewPages(PROJECT);
    // The page is opened, as the navigator opens it.
    await openPages(page, "review-broken.html");
    const broken = page
      .getByTestId("studio-frame")
      .filter({ hasText: "review-broken.html" });
    await expect(broken).toHaveCount(1, { timeout: 15_000 });
    await expect(
      broken.frameLocator("iframe").getByRole("heading", { level: 1 }),
    ).toBeVisible({ timeout: 15_000 });
    // The new frame is placed beside the others: fit, so none is under the
    // inspector's column.
    await choose(page, "view", "zoom-fit");
    await broken.getByTestId("studio-frame-title").click();
    await choose(page, "site", "check-widths");
    await expect(page.getByTestId("studio-review-finding")).toHaveCount(5, {
      timeout: 60_000,
    });
    await page
      .getByRole("button", { name: /Text contrast is below WCAG AA/ })
      .click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<p>",
    );
    expectNone(await sweep(page, "review findings"));
  });

  test("the articles list, then an article open with its formatting bar", async () => {
    await choose(page, "site", "articles");
    await expect(page.getByTestId("studio-articles")).toBeVisible();
    expectNone(await sweep(page, "articles list"));
    await page.getByTestId("studio-articles-item-staff-reading-list").click();
    await expect(page.getByTestId("studio-articles-title")).toBeVisible();
    expectNone(await sweep(page, "an article open"));
    // Delete asks about unsaved words: a longer button, and a note above it.
    const summary = page.getByTestId("studio-articles-description");
    const held = await summary.inputValue();
    await summary.fill("Six books.");
    await page.getByTestId("studio-articles-delete").click();
    await expect(page.getByTestId("studio-articles-delete")).toHaveText(
      "Delete without saving",
    );
    expectNone(await sweep(page, "an article's delete asking"));
    await summary.fill(held);
    await page.getByTestId("studio-articles-back").click();
    await page.getByTestId("studio-articles-close").click();
  });

  test("the collections, a collection's entries, then an entry open with its fields", async () => {
    await choose(page, "site", "content");
    await expect(page.getByTestId("studio-content")).toBeVisible();
    expectNone(await sweep(page, "collections"));
    await page.getByTestId("studio-content-collection-authors").click();
    await expect(page.getByTestId("studio-content-list")).toBeVisible();
    expectNone(await sweep(page, "a collection's entries"));
    await page.getByTestId("studio-content-item-mara-ellison").click();
    await expect(page.getByTestId("studio-content-field-name")).toBeVisible();
    expectNone(await sweep(page, "an entry open"));
    await page.getByTestId("studio-content-back").click();
    await page.getByTestId("studio-content-up").click();
    await page.getByTestId("studio-content-close").click();
  });
});

test("the menu bar is one row, collapses into the menu button's sheet on a phone, and comes back; the connect help folds on select", async ({
  page,
}) => {
  await page.goto("/");
  await expect(home(page).getByTestId("book-card")).toHaveCount(2);
  // The connect help is open until something is selected, then one line,
  // so it never pushes the inspector's controls down.
  await expect(page.getByTestId("studio-connect-claude")).toBeVisible();
  await home(page).getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  await expect(page.getByTestId("studio-connect-claude")).toBeHidden();
  await expect(page.getByTestId("studio-connect-summary")).toBeVisible();
  const menubar = page.getByTestId("studio-menubar");
  const button = page.getByTestId("studio-header-menu-button");

  // Wide: the menus, the zoom readout and the panel button, no menu button.
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect(button).toBeHidden();
  await expect(menubar.getByRole("menuitem")).toHaveText([
    "Edit",
    "View",
    "Insert",
    "Site",
  ]);
  await expect(page.getByTestId("studio-zoom")).toBeVisible();
  await expect(page.getByTestId("studio-panel-toggle")).toBeVisible();

  // A phone: the brand and the menu button; the menus are sections of its
  // sheet, which stays inside the window.
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(menubar).toBeHidden();
  await expect(button).toBeVisible();
  await expect(button).toHaveAccessibleName("Menu");
  await button.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByTestId("studio-header-account-menu");
  await expect(sheet).toBeVisible();
  await expect(
    page.getByTestId("studio-header-menu-sections").locator("summary"),
  ).toHaveText(["Edit", "View", "Insert", "Site"]);
  const inside = await sheet.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return (
      box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
    );
  });
  expect(inside).toBe(true);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  // Choosing an item runs it and closes the sheet: index.html has one
  // frame, so Remove this frame says why it stays.
  await choose(page, "view", "remove-frame");
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId("studio-canvas-status")).toContainText(
    "only frame of index.html",
  );

  // Wide again: the menu bar is back.
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect(button).toBeHidden();
  await expect(menubar.getByRole("menuitem")).toHaveCount(4);
});

test("the style section shows what the rule sets, one field per property, and adds the rest one at a time", async ({
  page,
}) => {
  await page.goto("/");
  await expect(home(page).getByTestId("book-card")).toHaveCount(2);
  await home(page).getByText("Grace Lin").dblclick();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<p>");
  const before = read(CARD);

  // The author's rule sets margin and color: two rows, in the rule's order,
  // nothing else.
  await expect(page.getByTestId("studio-inspector-style-name")).toHaveText([
    "margin",
    "color",
  ]);
  // Each row is one field: the token choice inside the value's border.
  const combo = await page
    .getByTestId("studio-inspector-color")
    .evaluate((input) => {
      const field = input.parentElement!.getBoundingClientRect();
      const token = input.parentElement!.querySelector("select")!;
      const at = token.getBoundingClientRect();
      return (
        at.left >= field.left &&
        at.right <= field.right &&
        at.top >= field.top &&
        at.bottom <= field.bottom &&
        getComputedStyle(input.parentElement!).borderTopStyle === "solid"
      );
    });
  expect(combo).toBe(true);
  await expect(
    page.getByRole("button", { name: "Remove color" }),
  ).toBeVisible();

  // "Add a style" offers the rest, adds a row, and gives it the keyboard.
  const add = page.getByTestId("studio-inspector-add-style");
  await expect(add.locator("option", { hasText: "color" })).toHaveCount(0);
  await add.selectOption("padding");
  await expect(page.getByTestId("studio-inspector-style-name")).toHaveText([
    "margin",
    "color",
    "padding",
  ]);
  await expect(page.getByTestId("studio-inspector-padding")).toBeFocused();
  await expect(add.locator("option", { hasText: "padding" })).toHaveCount(0);
  // A row only added writes nothing, and its remove takes just the row.
  await page.getByRole("button", { name: "Remove padding" }).click();
  await expect(page.getByTestId("studio-inspector-style-name")).toHaveText([
    "margin",
    "color",
  ]);
  expect(read(CARD)).toBe(before);
  // A row the rule sets: its remove takes the declaration out of the file.
  try {
    await page.getByRole("button", { name: "Remove margin" }).click();
    await expect(page.getByTestId("studio-inspector-style-name")).toHaveText([
      "color",
    ]);
    expect(read(CARD)).toBe(before.replace("    margin: 0.25rem 0 0;\n", ""));
  } finally {
    writeFileSync(CARD, before);
  }
});
