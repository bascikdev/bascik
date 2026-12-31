import { humanize } from "../../lib/names.ts";
import { mode, say } from "../../lib/words.ts";
import type { MenuState } from "../../lib/menu.ts";
import { allBefore } from "../../lib/saved.ts";

// The navigator (studio-navigator.html says what it is). The rules:
// - Open: from OPEN_FROM wide it is a column, open unless the person
//   closed it (kept in this browser); under it a drawer, closed until
//   asked for (View > Show navigator, the header's button, Ctrl/Cmd+\),
//   closed again when a page is opened from it, Escape, or a click on the
//   canvas. OPEN_FROM = 288 (the navigator, 18rem) + 1024 (the canvas and
//   the inspector beside it, studio-canvas/narrow.ts), so opening it never
//   takes a desktop frame below its readable zoom.
// - Pages are read from /api/pages (src/navigator.ts states the order and
//   the names), PAGE_ROWS at a time; a route's pages from /api/routes, 50
//   at a time; a search asks the server (name, address and file).
// - It reads again when the canvas reads a new site stamp, a new build, a
//   new change or another set of pages on the canvas
//   (`studio:canvas-read`), keeping
//   what is open, so an agent's work shows without a click.
// - Keyboard (a tree, as WAI-ARIA's tree pattern): Up and Down move, Home
//   and End go to the ends, Right opens a route or folder (or goes to its
//   first page), Left closes it (or goes to its folder), Enter opens.

interface Row {
  page: string;
  route: string;
  name: string;
  kind: "home" | "page" | "template" | "error" | "folder";
  depth: number;
  live: ("server" | "stream")[];
  routes?: number | null;
  articles?: boolean;
  onCanvas: boolean;
  changed: boolean;
}

interface Tree {
  total: number;
  offset: number;
  rows: Row[];
  built: { from: string; folder: string; at: string } | null;
}

interface Routes {
  total: number;
  offset: number;
  routes: { url: string; name: string }[];
  built: Tree["built"];
}

const OPEN_FROM = 1312;
const PAGE_ROWS = 100;
const OPEN_KEY = "bascik-studio-navigator";
/** All pages: pictures on one page of the grid. */
const CARDS = 24;

const byId = <T extends HTMLElement>(element: HTMLElement | null): T => {
  if (!element) throw new Error("studio-navigator: a part of it is missing.");
  return element as T;
};
const root = byId<HTMLElement>(document.getElementById("navigator"));
const close = byId<HTMLButtonElement>(
  document.getElementById("navigator-close"),
);
const find = byId<HTMLInputElement>(document.getElementById("find"));
const pagesNote = byId<HTMLElement>(document.getElementById("pages-note"));
const tree = byId<HTMLUListElement>(document.getElementById("tree"));
const more = byId<HTMLButtonElement>(document.getElementById("more"));
const keyCanvas = byId<HTMLElement>(document.getElementById("key-canvas"));
const keyChanged = byId<HTMLElement>(document.getElementById("key-changed"));
const allOpen = byId<HTMLButtonElement>(document.getElementById("all-open"));
const blocksNote = byId<HTMLElement>(document.getElementById("blocks-note"));
const blocksList = byId<HTMLElement>(document.getElementById("blocks-list"));
const filesNote = byId<HTMLElement>(document.getElementById("files-note"));
const filesList = byId<HTMLElement>(document.getElementById("files-list"));
const rowTemplate = byId<HTMLTemplateElement>(
  document.getElementById("row-template"),
);
const inlineTemplate = byId<HTMLTemplateElement>(
  document.getElementById("inline-template"),
);
const blockTemplate = byId<HTMLTemplateElement>(
  document.getElementById("block-template"),
);
const linkTemplate = byId<HTMLTemplateElement>(
  document.getElementById("link-template"),
);
const groupTemplate = byId<HTMLTemplateElement>(
  document.getElementById("group-template"),
);
const listTemplate = byId<HTMLTemplateElement>(
  document.getElementById("list-template"),
);
const all = byId<HTMLDialogElement>(document.getElementById("all"));
const allClose = byId<HTMLButtonElement>(document.getElementById("all-close"));
const allBody = byId<HTMLElement>(document.getElementById("all-body"));
const allNote = byId<HTMLElement>(document.getElementById("all-note"));
const allBack = byId<HTMLButtonElement>(document.getElementById("all-back"));
const allNext = byId<HTMLButtonElement>(document.getElementById("all-next"));
const thumbTemplate = byId<HTMLTemplateElement>(
  document.getElementById("thumb-template"),
);
const cardTemplate = byId<HTMLTemplateElement>(
  document.getElementById("card-template"),
);
const gridTemplate = byId<HTMLTemplateElement>(
  document.getElementById("all-grid-template"),
);
const allGroupTemplate = byId<HTMLTemplateElement>(
  document.getElementById("all-group-template"),
);
const tabs = [
  byId<HTMLButtonElement>(document.getElementById("tab-pages")),
  byId<HTMLButtonElement>(document.getElementById("tab-blocks")),
  byId<HTMLButtonElement>(document.getElementById("tab-files")),
];
const panels: Record<string, HTMLElement> = {
  pages: byId<HTMLElement>(document.getElementById("pages")),
  blocks: byId<HTMLElement>(document.getElementById("blocks")),
  files: byId<HTMLElement>(document.getElementById("files")),
};

const clone = (template: HTMLTemplateElement): HTMLElement =>
  (template.content.cloneNode(true) as DocumentFragment)
    .firstElementChild as HTMLElement;
const part = <T extends HTMLElement>(element: HTMLElement, name: string): T =>
  (element.dataset.part === name
    ? element
    : element.querySelector(`[data-part="${name}"]`)) as T;

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `The studio answered ${response.status}.`);
  }
  return data;
}

async function postJson<T>(url: string, body: object): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `The studio answered ${response.status}.`);
  }
  return data;
}

const chevronTemplate = byId<HTMLTemplateElement>(
  document.getElementById("chevron-template"),
);
/** The open-or-closed chevron of a route or folder (from the template, so
    the component's scoped styles reach it). */
const chevron = (): Element =>
  (chevronTemplate.content.cloneNode(true) as DocumentFragment)
    .firstElementChild!;

/** A row's indent: 0.875rem a level, after the row's own 0.25rem. */
function indent(element: HTMLElement, depth: number): void {
  element.style.paddingInlineStart = `${0.25 + depth * 0.875}rem`;
}

/* ---- Open or closed ---- */

const drawer = () => innerWidth < OPEN_FROM;
let isOpen = !drawer() && localStorage.getItem(OPEN_KEY) !== "closed";

function setOpen(next: boolean, remember: boolean): void {
  isOpen = next;
  root.hidden = !next;
  document.documentElement.dataset.navigator = next ? "open" : "closed";
  if (remember && !drawer()) {
    localStorage.setItem(OPEN_KEY, next ? "open" : "closed");
  }
  publish();
  if (next) void load();
}
function publish(): void {
  document.dispatchEvent(
    new CustomEvent<Partial<MenuState>>("studio:menu-state", {
      detail: { navigatorOpen: isOpen },
    }),
  );
}
document.addEventListener("studio:menu-ask", publish);
document.addEventListener("studio:command", (event) => {
  const { command } = (event as CustomEvent<{ command: string }>).detail;
  if (command === "navigator") {
    if (!isOpen) opener = document.activeElement as HTMLElement | null;
    setOpen(!isOpen, true);
    if (isOpen) focusTree();
  } else if (command === "all-pages") {
    void openAll();
  }
});
close.addEventListener("click", () => setOpen(false, true));
// Crossing OPEN_FROM: the drawer closes; the column takes its kept state.
let wasDrawer = drawer();
addEventListener("resize", () => {
  if (drawer() === wasDrawer) return;
  wasDrawer = drawer();
  setOpen(!wasDrawer && localStorage.getItem(OPEN_KEY) !== "closed", false);
});
/** Where the keyboard was when the drawer opened, to go back to. */
let opener: HTMLElement | null = null;
root.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && drawer() && !all.open) {
    setOpen(false, false);
    opener?.focus();
  }
});
/** True when an event came from the header (its buttons open and close this). */
const fromHeader = (event: Event): boolean =>
  event
    .composedPath()
    .some(
      (target) =>
        target instanceof HTMLElement &&
        target.dataset.testid === "studio-header",
    );
// A press on the canvas closes the drawer: the person went back to it.
document.addEventListener("pointerdown", (event) => {
  if (
    isOpen &&
    drawer() &&
    !root.contains(event.target as Node) &&
    !fromHeader(event)
  ) {
    setOpen(false, false);
  }
});

/* ---- Tabs ---- */

let tab = "pages";
function choose(next: string, focus = false): void {
  tab = next;
  for (const button of tabs) {
    const on = button.dataset.tab === next;
    button.setAttribute("aria-selected", String(on));
    button.tabIndex = on ? 0 : -1;
    if (on && focus) button.focus();
  }
  for (const [name, panel] of Object.entries(panels)) {
    panel.hidden = name !== next;
  }
  find.placeholder = findWords();
  find.setAttribute("aria-label", find.placeholder);
  void load();
}
const findWords = (): string =>
  tab === "pages"
    ? "Find a page"
    : tab === "blocks"
      ? say("Find a block", "Find a component")
      : say("Find a setting", "Find a file");
for (const button of tabs) {
  button.addEventListener("click", () => choose(button.dataset.tab!));
  button.addEventListener("keydown", (event) => {
    const at = tabs.indexOf(button);
    const to =
      event.key === "ArrowRight"
        ? (at + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (at + tabs.length - 1) % tabs.length
          : -1;
    if (to === -1) return;
    event.preventDefault();
    choose(tabs[to]!.dataset.tab!, true);
  });
}
let findTimer: ReturnType<typeof setTimeout> | undefined;
find.addEventListener("input", () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(() => {
    shownRows = PAGE_ROWS;
    void load();
  }, 150);
});
find.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    focusTree();
  }
});

/* ---- Pages ---- */

/** How many rows are listed (grows by PAGE_ROWS with "Show more"). */
let shownRows = PAGE_ROWS;
/** Routes and folders opened, by route; and each route's pages listed. */
const expanded = new Set<string>();
const routeCounts = new Map<string, number>();
let lastTree: Tree | null = null;
/** The page (or route's page) the canvas shows last opened from here. */
let current: string | null = null;
let building = false;
let turn = 0;

async function load(): Promise<void> {
  if (!isOpen) return;
  const mine = ++turn;
  try {
    if (tab === "pages") await loadPages(mine);
    else if (tab === "blocks") await loadBlocks(mine);
    else await loadFiles(mine);
  } catch (error) {
    if (mine !== turn) return;
    const note =
      tab === "pages" ? pagesNote : tab === "blocks" ? blocksNote : filesNote;
    note.hidden = false;
    note.textContent = (error as Error).message;
  }
}

async function loadPages(mine: number): Promise<void> {
  const query = new URLSearchParams({ offset: "0", limit: String(shownRows) });
  const words = find.value.trim();
  if (words) query.set("find", words);
  const data = await getJson<Tree>(`/api/pages?${query}`);
  // A route's pages, for each one open, read in the same turn.
  const lists = new Map<string, Routes>();
  for (const row of data.rows) {
    if (row.kind !== "template" || !expanded.has(row.route)) continue;
    const params = new URLSearchParams({ template: row.page, offset: "0" });
    const first = await getJson<Routes>(`/api/routes?${params}`);
    const wanted = routeCounts.get(row.route) ?? 50;
    const routes = [...first.routes];
    for (
      let offset = routes.length;
      offset < Math.min(wanted, first.total);
      offset += 50
    ) {
      params.set("offset", String(offset));
      routes.push(...(await getJson<Routes>(`/api/routes?${params}`)).routes);
    }
    lists.set(row.route, { ...first, routes });
  }
  if (mine !== turn) return;
  lastTree = data;
  drawPages(data, lists);
}

function drawPages(data: Tree, lists: Map<string, Routes>): void {
  const focusedKey = (document.activeElement as HTMLElement | null)?.dataset
    ?.key;
  const items: HTMLElement[] = [];
  const closedFolders: string[] = [];
  for (const row of data.rows) {
    // Inside a closed folder: not drawn.
    if (closedFolders.some((folder) => row.route.startsWith(folder))) continue;
    const item = drawRow(row);
    items.push(item);
    if (row.kind === "folder" && !expanded.has(`closed:${row.route}`)) {
      // Folders are open unless closed.
    } else if (row.kind === "folder") {
      closedFolders.push(row.route);
    }
    if (row.kind === "template" && expanded.has(row.route)) {
      items.push(...routeRows(row, lists.get(row.route)));
    }
  }
  tree.replaceChildren(...items);
  // The key says what each mark shown means.
  const marks = new Set(
    items.map(
      (item) =>
        (part<HTMLElement>(item, "mark") as HTMLElement | null)?.dataset.on,
    ),
  );
  keyCanvas.hidden = !marks.has("canvas");
  keyChanged.hidden = !marks.has("changed");
  if (data.rows.length === 0) {
    pagesNote.hidden = false;
    pagesNote.textContent = find.value.trim()
      ? `No page matches “${find.value.trim()}”.`
      : "This site has no pages yet.";
  } else {
    pagesNote.hidden = true;
    pagesNote.textContent = "";
  }
  const left = data.total - data.rows.length;
  more.hidden = left <= 0;
  more.textContent = `Show ${Math.min(left, PAGE_ROWS)} more (${data.rows.length} of ${data.total.toLocaleString("en-US")})`;
  // One row takes Tab: the one focused before, else the current, else the first.
  const rows = treeRows();
  const keep =
    rows.find((each) => each.dataset.key === focusedKey) ??
    rows.find((each) => each.getAttribute("aria-current") === "page") ??
    rows[0];
  if (keep) {
    keep.tabIndex = 0;
    if (focusedKey && keep.dataset.key === focusedKey) keep.focus();
  }
}
more.addEventListener("click", () => {
  shownRows += PAGE_ROWS;
  void load();
});

const ROUTE_NOUN = (row: Row): [string, string] =>
  row.articles ? ["post", "posts"] : ["page", "pages"];

function drawRow(row: Row): HTMLElement {
  const item = clone(rowTemplate);
  item.dataset.key = `${row.page}|${row.route}`;
  item.dataset.kind = row.kind;
  indent(item, row.depth);
  item.setAttribute("aria-level", String(row.depth + 1));
  const name = part<HTMLElement>(item, "name");
  const meta = part<HTMLElement>(item, "meta");
  const advanced = mode() === "advanced";
  // Advanced: the address as the name, the file beside it.
  if (advanced && row.kind !== "folder") {
    name.textContent = row.route;
    name.dataset.code = "";
  } else {
    name.textContent = row.name;
    if (advanced) name.dataset.code = "";
  }
  if (row.kind === "folder" && advanced) name.textContent = row.route;
  const twisty = part<HTMLElement>(item, "twisty");
  if (row.kind === "template" || row.kind === "folder") {
    const open =
      row.kind === "template"
        ? expanded.has(row.route)
        : !expanded.has(`closed:${row.route}`);
    item.setAttribute("aria-expanded", String(open));
    twisty.append(chevron());
  }
  if (row.kind === "template") {
    const [one, many] = ROUTE_NOUN(row);
    meta.textContent =
      row.routes == null
        ? advanced
          ? "not built"
          : ""
        : advanced
          ? `${row.routes.toLocaleString("en-US")} route${row.routes === 1 ? "" : "s"}`
          : `${row.routes.toLocaleString("en-US")} ${row.routes === 1 ? one : many}`;
  }
  const live = part<HTMLElement>(item, "live");
  if (row.live.length > 0) {
    live.textContent = advanced ? row.live.join(" · ") : "Live";
    live.title = advanced
      ? `Made on the server for each request (${row.live.map((kind) => `data-bascik-${kind}`).join(", ")}).`
      : "Updates on every visit.";
  }
  const mark = part<HTMLElement>(item, "mark");
  const words: string[] = [];
  if (row.changed) {
    mark.dataset.on = "changed";
    words.push("changed by your AI assistant");
  } else if (row.onCanvas) {
    mark.dataset.on = "canvas";
  }
  if (row.onCanvas) words.push("on the canvas");
  mark.title = words.join(", ");
  const label = [
    row.name,
    advanced ? `${row.route}, ${row.page}` : "",
    meta.textContent && !advanced ? meta.textContent : "",
    row.live.length ? live.title : "",
    ...words,
  ]
    .filter(Boolean)
    .join(", ");
  item.setAttribute("aria-label", label);
  item.title = label;
  if (current === `${row.page}|${row.route}`) {
    item.setAttribute("aria-current", "page");
  }
  item.addEventListener("click", () => {
    // A folder or a route opens and closes its list.
    if (row.kind === "folder" || row.kind === "template") {
      toggle(row);
      return;
    }
    void openPage(row.page, undefined, item.dataset.key!);
  });
  item.addEventListener("dblclick", (event) => {
    // A template's own source, by a double click (Advanced only).
    if (row.kind === "template" && mode() === "advanced") {
      event.preventDefault();
      openFile(`src/pages/${row.page}`);
    }
  });
  return item;
}

/** A route's pages under its row, the note and button when there are none. */
function routeRows(row: Row, list: Routes | undefined): HTMLElement[] {
  const [one, many] = ROUTE_NOUN(row);
  const depth = row.depth + 1;
  if (!list || list.built === null) {
    const inline = clone(inlineTemplate);
    indent(inline, row.depth + 1);
    part<HTMLElement>(inline, "text").textContent = building
      ? "Building the site…"
      : `Build the site to list its ${many}.`;
    const action = part<HTMLButtonElement>(inline, "action");
    action.textContent = building ? "Building…" : "Build";
    action.disabled = building;
    action.dataset.testid = "studio-navigator-build";
    action.addEventListener("click", () => void build());
    return [inline];
  }
  if (list.total === 0) {
    const inline = clone(inlineTemplate);
    indent(inline, row.depth + 1);
    part<HTMLElement>(inline, "text").textContent =
      `No ${many} yet in the last build.`;
    part<HTMLElement>(inline, "action").remove();
    return [inline];
  }
  const items = list.routes.map((route) => {
    const item = clone(rowTemplate);
    item.dataset.key = `${row.page}|${route.url}`;
    item.dataset.kind = "route";
    indent(item, depth);
    item.setAttribute("aria-level", String(depth + 1));
    const name = part<HTMLElement>(item, "name");
    name.textContent = say(route.name, route.url);
    if (mode() === "advanced") name.dataset.code = "";
    item.setAttribute("aria-label", say(route.name, route.url));
    item.title = route.url;
    if (current === item.dataset.key) {
      item.setAttribute("aria-current", "page");
    }
    item.addEventListener(
      "click",
      () => void openPage(row.page, route.url, item.dataset.key!),
    );
    return item;
  });
  if (list.routes.length < list.total) {
    const inline = clone(inlineTemplate);
    indent(inline, row.depth + 1);
    part<HTMLElement>(inline, "text").textContent =
      `${list.routes.length.toLocaleString("en-US")} of ${list.total.toLocaleString("en-US")} ${list.total === 1 ? one : many}`;
    const action = part<HTMLButtonElement>(inline, "action");
    action.textContent = `Show ${Math.min(50, list.total - list.routes.length)} more`;
    action.dataset.testid = "studio-navigator-routes-more";
    action.addEventListener("click", () => {
      routeCounts.set(row.route, list.routes.length + 50);
      void load();
    });
    items.push(inline);
  }
  return items;
}

function toggle(row: Row): void {
  const key = row.kind === "folder" ? `closed:${row.route}` : row.route;
  if (expanded.has(key)) expanded.delete(key);
  else expanded.add(key);
  if (row.kind === "template" && !expanded.has(key)) {
    routeCounts.delete(row.route);
  }
  // The row keeps the keyboard through the redraw.
  const focusNow = document.activeElement as HTMLElement | null;
  if (focusNow?.dataset.key === undefined) {
    treeRows()
      .find((each) => each.dataset.key === `${row.page}|${row.route}`)
      ?.focus();
  }
  void load();
}

async function build(): Promise<void> {
  if (building) return;
  building = true;
  void load();
  try {
    await allBefore();
    const result = await postJson<{ ok: boolean; output: string; ms: number }>(
      "/api/build",
      {},
    );
    pagesNote.hidden = false;
    pagesNote.textContent = result.ok
      ? `Built in ${(result.ms / 1000).toFixed(1)} s.`
      : `The site did not build: ${result.output.split("\n").filter(Boolean).at(-1) ?? "no reason was printed"}. Ask your AI assistant to fix it.`;
  } catch (error) {
    pagesNote.hidden = false;
    pagesNote.textContent = (error as Error).message;
  } finally {
    building = false;
    void load();
  }
}

/** Open a page on the canvas: its frame, or a new one, brought into view. */
async function openPage(
  page: string,
  route: string | undefined,
  key: string,
): Promise<void> {
  try {
    const { frame } = await postJson<{ frame: { id: string } }>(
      "/api/open",
      route ? { page, route } : { page },
    );
    current = key;
    document.dispatchEvent(
      new CustomEvent("studio:show-frame", { detail: { id: frame.id } }),
    );
    if (drawer()) setOpen(false, false);
    else void load();
  } catch (error) {
    pagesNote.hidden = false;
    pagesNote.textContent = (error as Error).message;
  }
}

/** A file in the side panel's code editor (read only in Simple words). */
function openFile(file: string): void {
  document.dispatchEvent(
    // No line: a whole file, opened at its start with nothing selected.
    new CustomEvent("studio:open-file", { detail: { file, line: 0 } }),
  );
  if (drawer()) setOpen(false, false);
}

/* The tree's keyboard (see the rules at the top). */
const treeRows = (): HTMLElement[] =>
  [...tree.children].filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.dataset.part === "row",
  );
function focusTree(): void {
  void Promise.resolve().then(() => {
    const rows = treeRows();
    (rows.find((row) => row.tabIndex === 0) ?? rows[0])?.focus();
  });
}
function moveTo(row: HTMLElement | undefined): void {
  if (!row) return;
  for (const each of treeRows()) each.tabIndex = each === row ? 0 : -1;
  row.focus();
}
tree.addEventListener("keydown", (event) => {
  const rows = treeRows();
  const row = rows.find((each) => each.contains(event.target as Node));
  if (!row) return;
  const at = rows.indexOf(row);
  const level = Number(row.getAttribute("aria-level"));
  const expandedNow = row.getAttribute("aria-expanded");
  switch (event.key) {
    case "ArrowDown":
      moveTo(rows[at + 1]);
      break;
    case "ArrowUp":
      if (at === 0) find.focus();
      else moveTo(rows[at - 1]);
      break;
    case "Home":
      moveTo(rows[0]);
      break;
    case "End":
      moveTo(rows.at(-1));
      break;
    case "ArrowRight":
      if (expandedNow === "false") row.click();
      else if (expandedNow === "true") moveTo(rows[at + 1]);
      break;
    case "ArrowLeft":
      if (expandedNow === "true") {
        // Closing a template is a click; closing a folder too.
        row.click();
      } else {
        moveTo(
          rows
            .slice(0, at)
            .reverse()
            .find((each) => Number(each.getAttribute("aria-level")) < level),
        );
      }
      break;
    case "Enter":
    case " ":
      row.click();
      break;
    default:
      return;
  }
  event.preventDefault();
});

/* ---- Blocks (Components) ---- */

interface Block {
  name: string;
  path: string;
  shared: boolean;
  /** The pages that use it, each with its plain name (src/navigator.ts). */
  pages: { page: string; name: string }[];
}

async function loadBlocks(mine: number): Promise<void> {
  const blocks = await getJson<Block[]>("/api/blocks");
  if (mine !== turn) return;
  const words = find.value.trim().toLowerCase();
  const kept = blocks.filter(
    (block) =>
      !words ||
      block.name.toLowerCase().includes(words) ||
      humanize(block.name).toLowerCase().includes(words),
  );
  // The project's own first, then shared ones; unused last in each.
  const groups: [string, Block[]][] = [
    [say("This site's blocks", "This project"), kept.filter((b) => !b.shared)],
    [
      say("Shared with other sites", "Shared with other sites"),
      kept.filter((b) => b.shared),
    ],
  ];
  const parts: HTMLElement[] = [];
  for (const [title, members] of groups) {
    if (members.length === 0) continue;
    const heading = clone(groupTemplate);
    heading.textContent = title;
    const list = clone(listTemplate);
    for (const block of [...members].sort(
      (a, b) => Number(b.pages.length > 0) - Number(a.pages.length > 0),
    )) {
      list.append(drawBlock(block));
    }
    parts.push(heading, list);
  }
  blocksList.replaceChildren(...parts);
  blocksNote.hidden = kept.length > 0;
  blocksNote.textContent = words
    ? say("No block matches.", "No component matches.")
    : say(
        "This site has no reusable blocks yet. Ask your AI assistant to make one from a part you repeat.",
        "This project has no components yet.",
      );
}

function drawBlock(block: Block): HTMLElement {
  const item = document.createElement("li");
  const details = clone(blockTemplate);
  part<HTMLElement>(details, "name").textContent = say(
    humanize(block.name),
    `<${block.name}>`,
  );
  if (mode() === "advanced") {
    part<HTMLElement>(details, "name").dataset.code = "";
  }
  part<HTMLElement>(details, "meta").textContent =
    block.pages.length === 0
      ? "Not used"
      : `Used on ${block.pages.length} page${block.pages.length === 1 ? "" : "s"}`;
  const uses = part<HTMLElement>(details, "uses");
  if (mode() === "advanced") {
    uses.append(
      link(
        `Open ${block.path.split("/").at(-1)}`,
        () => openFile(block.path),
        `Open ${block.path} in the code editor`,
      ),
    );
  }
  for (const { page, name } of block.pages) {
    uses.append(
      link(
        say(`On ${name}`, `On ${page}`),
        () => void openPage(page, undefined, `${page}|`),
        `Open ${page} on the canvas`,
      ),
    );
  }
  item.append(details);
  return item;
}

function link(text: string, run: () => void, title: string): HTMLElement {
  const item = clone(linkTemplate);
  const button = part<HTMLButtonElement>(item, "link");
  button.textContent = text;
  button.title = title;
  button.addEventListener("click", run);
  return item;
}

/* ---- Settings (Site files) ---- */

/** A file's group, in plain words and a developer's; null: not listed. */
function groupOf(path: string): [string, string] | null {
  if (/^bascik\.config\.[mc]?[jt]s$/.test(path)) {
    return ["Site settings", "Config"];
  }
  // The canvas's own file (studio.json) is the studio's, not the site's.
  if (path === "studio.json") return null;
  if (path === "package.json" || path === "tsconfig.json") {
    return ["Site settings", "Config"];
  }
  if (path.startsWith("scripts/")) return ["Build tasks", "Build scripts"];
  if (path.startsWith("src/api/")) {
    return ["Forms and connections", "API routes"];
  }
  if (path.endsWith(".css")) return ["Styles", "Stylesheets"];
  if (path.startsWith("src/lib/")) return ["Shared code", "Shared code"];
  if (path.startsWith("content/")) return ["Articles", "Content"];
  if (path.startsWith("src/pages/") && path.endsWith(".html")) return null;
  if (path.startsWith("src/components/") || path.startsWith("../")) return null;
  return ["Other files", "Other files"];
}

/** Each file in plain words: its name without folders or extension. */
const plainFile = (path: string): string =>
  /^bascik\.config\./.test(path)
    ? "How the site is built"
    : humanize(
        path
          .split("/")
          .at(-1)!
          .replace(/\.[^.]+$/, ""),
      );

async function loadFiles(mine: number): Promise<void> {
  const files = await getJson<string[]>("/api/files");
  if (mine !== turn) return;
  const words = find.value.trim().toLowerCase();
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const group = groupOf(file);
    if (!group) continue;
    // Articles have their own tool (Site > Articles) in Simple words.
    if (mode() === "simple" && group[0] === "Articles") continue;
    const shown = say(plainFile(file), file);
    if (words && !`${shown}\n${file}`.toLowerCase().includes(words)) continue;
    const title = say(group[0], group[1]);
    groups.set(title, [...(groups.get(title) ?? []), file]);
  }
  const parts: HTMLElement[] = [];
  for (const [title, members] of groups) {
    const heading = clone(groupTemplate);
    heading.textContent = title;
    const list = clone(listTemplate);
    for (const file of members) {
      list.append(link(say(plainFile(file), file), () => openFile(file), file));
      if (mode() === "advanced") {
        part<HTMLElement>(
          list.lastElementChild as HTMLElement,
          "link",
        ).dataset.code = "";
      }
    }
    parts.push(heading, list);
  }
  filesList.replaceChildren(...parts);
  filesNote.hidden = groups.size > 0;
  filesNote.textContent = words
    ? "No file matches."
    : say(
        "This site keeps no settings files beyond its pages and blocks.",
        "No files beyond pages and components.",
      );
}

/* ---- View > All pages ---- */

let allFrom = 0;
let stamp = "";

async function openAll(): Promise<void> {
  if (!all.open) all.showModal();
  await drawAll();
}

async function drawAll(): Promise<void> {
  allNote.textContent = "Reading the pages…";
  let data: Tree;
  try {
    data = await getJson<Tree>(
      `/api/pages?${new URLSearchParams({ offset: String(allFrom), limit: String(CARDS) })}`,
    );
  } catch (error) {
    allNote.textContent = (error as Error).message;
    return;
  }
  const parts: HTMLElement[] = [];
  let grid: HTMLElement | null = null;
  let group = "";
  for (const row of data.rows) {
    // A folder row is a heading, not a card: the cards under it are grouped.
    if (row.kind === "folder") continue;
    const top = row.route.split("/").filter(Boolean);
    const name =
      row.kind === "error"
        ? say("Error pages", "Error pages")
        : row.kind === "home" || top.length <= 1
          ? say("Main pages", "/")
          : say(humanize(top[0]!), `/${top[0]}/`);
    if (name !== group || !grid) {
      group = name;
      const heading = clone(allGroupTemplate);
      heading.textContent = name;
      grid = clone(gridTemplate);
      parts.push(heading, grid);
    }
    grid.append(card(row));
  }
  allBody.replaceChildren(...parts);
  const last = Math.min(allFrom + CARDS, data.total);
  allNote.textContent = `${allFrom + 1}–${last} of ${data.total.toLocaleString("en-US")}`;
  allBack.disabled = allFrom === 0;
  allNext.disabled = last >= data.total;
}

function card(row: Row): HTMLElement {
  const item = clone(cardTemplate);
  const button = part<HTMLButtonElement>(item, "card");
  part<HTMLElement>(item, "name").textContent = say(row.name, row.route);
  const meta = part<HTMLElement>(item, "meta");
  const picture = part<HTMLElement>(item, "picture");
  if (row.kind === "template") {
    const [, many] = ROUTE_NOUN(row);
    meta.textContent =
      row.routes == null
        ? `Build the site to list its ${many}`
        : `${row.routes.toLocaleString("en-US")} ${many}`;
    picture.textContent = say(`${row.name}`, row.page);
    // The picture of its first page, when the last build made one.
    if (row.routes) {
      void getJson<Routes>(
        `/api/routes?${new URLSearchParams({ template: row.page, offset: "0" })}`,
      )
        .then((list) => {
          const first = list.routes[0];
          if (first) picture.replaceChildren(thumb(first.url, picture));
        })
        .catch(() => undefined);
    }
    button.addEventListener("click", () => {
      all.close();
      expanded.add(row.route);
      find.value = "";
      if (tab !== "pages") choose("pages");
      setOpen(true, false);
    });
  } else {
    meta.textContent = say(
      row.live.length ? "Updates on every visit" : "",
      row.page,
    );
    picture.append(thumb(row.route, picture));
    button.addEventListener("click", () => {
      all.close();
      void openPage(row.page, undefined, `${row.page}|${row.route}`);
    });
  }
  button.setAttribute(
    "aria-label",
    `${row.name}${meta.textContent ? `, ${meta.textContent}` : ""}`,
  );
  return item;
}
/** A page's picture (src/thumbs.ts), or words in its place when it fails. */
function thumb(route: string, picture: HTMLElement): HTMLImageElement {
  const image = clone(thumbTemplate) as HTMLImageElement;
  image.src = `/api/thumb?${new URLSearchParams({ route, v: stamp })}`;
  image.addEventListener("error", () => {
    image.remove();
    picture.textContent = "No picture: the page did not load.";
  });
  return image;
}
allClose.addEventListener("click", () => all.close());
allBack.addEventListener("click", () => {
  allFrom = Math.max(0, allFrom - CARDS);
  void drawAll();
});
allNext.addEventListener("click", () => {
  allFrom += CARDS;
  void drawAll();
});
allOpen.addEventListener("click", () => void openAll());

/* ---- Read again when the site or the canvas changes ---- */

let seen = "";
document.addEventListener("studio:canvas-read", (event) => {
  const detail = (
    event as CustomEvent<{
      stamp: string;
      built: string;
      change: string;
      pages: string;
    }>
  ).detail;
  stamp = detail.stamp;
  const now = JSON.stringify([
    detail.stamp,
    detail.built,
    detail.change,
    detail.pages,
  ]);
  if (now === seen) return;
  seen = now;
  void load();
});
document.addEventListener("studio:mode", () => {
  find.placeholder = findWords();
  find.setAttribute("aria-label", find.placeholder);
  void load();
});

setOpen(isOpen, false);
