import { frameUrl } from "./frame-url.ts";
import {
  focusFrame,
  layoutOf,
  offersPhone,
  PANEL_KEY,
  preferred,
  restingOpen,
} from "./narrow.ts";
import {
  fitView,
  fitWidth,
  MIN_READABLE,
  parseView,
  zoomAt,
  type View,
} from "./view.ts";

interface Frame {
  id: string;
  page: string;
  route: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** An element selected in a frame, by its mark. */
interface Pick {
  frame: string;
  at: string;
  version?: string;
  /** Its ancestors' marks and its own, outermost first. */
  path: { at: string; tag: string }[];
}

const REFRESH_MS = 1500;
const VIEW_KEY = "bascik-studio-view";
const PHONE = { width: 375, height: 812 };
const TABLET = { width: 768, height: 1024 };

const byId = <T extends HTMLElement>(element: HTMLElement | null): T => {
  if (!element) throw new Error("studio-canvas: a part of it is missing.");
  return element as T;
};
const canvas = byId<HTMLElement>(document.getElementById("canvas"));
const world = byId<HTMLElement>(document.getElementById("world"));
const template = byId<HTMLTemplateElement>(document.getElementById("frame"));
const bar = byId<HTMLElement>(document.getElementById("bar"));
const status = byId<HTMLElement>(document.getElementById("status"));
const fitButton = byId<HTMLButtonElement>(document.getElementById("fit"));
const zoomIn = byId<HTMLButtonElement>(document.getElementById("zoom-in"));
const zoomOut = byId<HTMLButtonElement>(document.getElementById("zoom-out"));
const mode = byId<HTMLButtonElement>(document.getElementById("mode"));
const copy = byId<HTMLButtonElement>(document.getElementById("copy"));
const review = byId<HTMLButtonElement>(document.getElementById("review"));
const phone = byId<HTMLButtonElement>(document.getElementById("phone"));
const tablet = byId<HTMLButtonElement>(document.getElementById("tablet"));
const edit = byId<HTMLButtonElement>(document.getElementById("edit"));
const remove = byId<HTMLButtonElement>(document.getElementById("remove"));
const source = byId<HTMLDialogElement>(document.getElementById("source"));
const sourceTitle = byId<HTMLElement>(document.getElementById("source-title"));
const code = byId<HTMLTextAreaElement>(document.getElementById("code"));
const save = byId<HTMLButtonElement>(document.getElementById("save"));
const cancel = byId<HTMLButtonElement>(document.getElementById("cancel"));
const more = byId<HTMLButtonElement>(document.getElementById("more"));
const menu = byId<HTMLElement>(document.getElementById("menu"));
const actionsRule = byId<HTMLElement>(document.getElementById("actions-rule"));
const switcher = byId<HTMLSelectElement>(document.getElementById("frames"));
const panel = byId<HTMLButtonElement>(document.getElementById("panel"));
const offer = byId<HTMLElement>(document.getElementById("offer"));
const offerText = byId<HTMLElement>(document.getElementById("offer-text"));
const offerPhone = byId<HTMLButtonElement>(
  document.getElementById("offer-phone"),
);

/* ---- The toolbar: one row, and a More menu for what does not fit ---- */

/** The controls that can go to the More menu, in the toolbar's order. */
const OVERFLOW: HTMLElement[] = [
  switcher,
  review,
  phone,
  tablet,
  copy,
  edit,
  remove,
];
/** The toolbar's distance from each side of the canvas. */
const BAR_INSET = 8;

/**
 * Put every action in the toolbar, then, while it is wider than the canvas
 * leaves it, move the rightmost into the More menu. Zoom and Select always
 * stay. Measured, not set by breakpoints, so it is right at every width.
 * O(actions).
 */
function layoutBar(): void {
  if (menu.matches(":popover-open")) menu.hidePopover();
  for (const button of OVERFLOW) bar.insertBefore(button, more);
  more.hidden = true;
  actionsRule.hidden = false;
  const room = canvas.clientWidth - 2 * BAR_INSET;
  if (bar.offsetWidth <= room) return;
  more.hidden = false;
  for (const button of [...OVERFLOW].reverse()) {
    if (bar.offsetWidth <= room) break;
    menu.prepend(button);
  }
  actionsRule.hidden = menu.children.length === OVERFLOW.length;
}
new ResizeObserver(layoutBar).observe(canvas);

// The menu opens under its button, right edges lined up. More is the
// toolbar's last button and the menu is narrower than the toolbar's
// smallest form (zoom, Select, More), so it stays inside the window.
menu.addEventListener("beforetoggle", (event) => {
  if ((event as ToggleEvent).newState !== "open") return;
  const at = more.getBoundingClientRect();
  menu.style.top = `${at.bottom + 4}px`;
  menu.style.right = `${document.documentElement.clientWidth - at.right}px`;
});
// Choosing an action closes the menu; the action's own handler runs first.
menu.addEventListener("click", (event) => {
  if ((event.target as Element).closest("button")) menu.hidePopover();
});
menu.addEventListener("change", () => menu.hidePopover());

/** Each frame on the canvas with its element, by id. */
const shown = new Map<
  string,
  {
    frame: Frame;
    element: HTMLElement;
    ready: boolean;
    pathname?: string;
    /** The origin this frame's page is served from, and speaks from. */
    origin: string;
  }
>();
let view: View = parseView(sessionStorage.getItem(VIEW_KEY)) ?? {
  x: 48,
  y: 72,
  scale: 1,
};
/** True until the first frames arrive with no stored view: then fit them. */
let fitOnLoad = sessionStorage.getItem(VIEW_KEY) === null;
let selected: string | null = null;
/** The frame being moved or resized: the server's place for it waits. */
let held: string | null = null;
let picked: Pick | null = null;
/** True while a click in a frame selects; false while the page is used. */
let design = true;
/** Where the frames' pages are served: an origin, `{n}` for the frame's number. */
let frameOrigin = "";
/** The most frames the canvas holds, as the studio says. */
let maxFrames = 100;
/** The frame an agent changed last, since the canvas was opened. */
let lastChanged: string | null = null;
/** The frame the view was last fitted to by its width; null after "every frame". */
let focused: string | null = null;

/* ---- The inspector panel: the canvas gets the room (narrow.ts) ---- */

let panelOpen = restingOpen(
  layoutOf(innerWidth),
  localStorage.getItem(PANEL_KEY),
);
/** True while the panel is open only because something was selected. */
let openedForSelection = false;
let layoutNow = layoutOf(innerWidth);

/** The panel's state is the page's: style.css hides the inspector. */
function drawPanel(): void {
  document.documentElement.dataset.panel = panelOpen ? "open" : "closed";
  panel.setAttribute("aria-expanded", String(panelOpen));
  drawOffer();
}
panel.addEventListener("click", () => {
  panelOpen = !panelOpen;
  openedForSelection = false;
  // Remembered beside the canvas only: a narrow window always starts with
  // the canvas given the room.
  if (layoutOf(innerWidth) === "side") {
    localStorage.setItem(PANEL_KEY, panelOpen ? "open" : "closed");
  }
  drawPanel();
});
/** Something to show in the panel (a selection, a review): open it. */
function openForSelection(): void {
  if (panelOpen) return;
  panelOpen = true;
  openedForSelection = true;
  drawPanel();
}
/** Nothing selected any more: a panel the selection opened closes again. */
function closeAfterSelection(): void {
  if (!openedForSelection) return;
  openedForSelection = false;
  panelOpen = false;
  drawPanel();
}
// Crossing 1024 changes the layout: with nothing selected, the panel takes
// that layout's resting state.
addEventListener("resize", () => {
  const now = layoutOf(innerWidth);
  if (now === layoutNow) return;
  layoutNow = now;
  if (picked === null) {
    openedForSelection = false;
    panelOpen = restingOpen(now, localStorage.getItem(PANEL_KEY));
    drawPanel();
  }
  drawOffer();
});
drawPanel();

const part = <T extends HTMLElement>(element: HTMLElement, name: string): T =>
  byId<T>(element.querySelector<HTMLElement>(`[data-part="${name}"]`));

function drawView(): void {
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  // A frame's title is drawn in the world, so it would shrink with it.
  world.style.fontSize = `${0.8125 / view.scale}rem`;
  canvas.style.backgroundPosition = `${view.x}px ${view.y}px`;
  fitButton.textContent = `${Math.round(view.scale * 100)}%`;
  sessionStorage.setItem(VIEW_KEY, JSON.stringify(view));
  // The titles' font follows the zoom, so what fits in them changes.
  for (const { frame, element } of shown.values()) fitTitle(frame, element);
  drawSwitcher();
  drawOffer();
}

function drawFrame(frame: Frame, element: HTMLElement): void {
  element.style.left = `${frame.x}px`;
  element.style.top = `${frame.y}px`;
  element.style.width = `${frame.width}px`;
  // The title sits above the page, so the page itself is `height` tall.
  part(element, "view").style.height = `${frame.height}px`;
  fitTitle(frame, element);
}

/**
 * A frame's title is "name · W × H" when that fits the frame's drawn width;
 * otherwise the name alone, the size dropped whole (and a name too long
 * for even that ends in an ellipsis, from CSS). The full title is always
 * the button's accessible name and tooltip. Measured, so it is right at
 * every zoom. O(1) per frame.
 */
function fitTitle(frame: Frame, element: HTMLElement): void {
  const title = part(element, "title");
  const changed = element.dataset.changed !== undefined ? "changed · " : "";
  const full = `${changed}${frame.page} · ${frame.width} × ${frame.height}`;
  title.title = full;
  title.setAttribute("aria-label", full);
  title.textContent = full;
  if (title.scrollWidth > title.clientWidth) {
    title.textContent = `${changed}${frame.page}`;
  }
}

/* ---- What an agent changed: brought into view and marked ---- */

/** How long a changed frame's title says so. */
const CHANGED_MS = 4000;
/** The last change seen; undefined until the first read of the canvas. */
let lastChangeId: string | null | undefined;

/** Mark a frame's title "changed" for CHANGED_MS; a newer change restarts it. */
function markChanged(id: string): void {
  const entry = shown.get(id);
  if (!entry) return;
  entry.element.dataset.changed = String(Date.now());
  const mark = entry.element.dataset.changed;
  fitTitle(entry.frame, entry.element);
  setTimeout(() => {
    const now = shown.get(id);
    if (!now || now.element.dataset.changed !== mark) return;
    delete now.element.dataset.changed;
    fitTitle(now.frame, now.element);
  }, CHANGED_MS);
}

/** The part of the canvas under the toolbar, on screen. */
const room = () => {
  const { width, height } = canvas.getBoundingClientRect();
  const top = bar.offsetTop + bar.offsetHeight;
  return { top, width, height: height - top };
};

/**
 * True when at least half of a frame is on screen (or, for a frame larger
 * than the canvas, when it covers at least half of the canvas).
 */
function inView(frame: Frame): boolean {
  const area = room();
  const left = view.x + frame.x * view.scale;
  const top = view.y + frame.y * view.scale;
  const width = frame.width * view.scale;
  const height = frame.height * view.scale;
  const across = Math.min(left + width, area.width) - Math.max(left, 0);
  const down =
    Math.min(top + height, area.top + area.height) - Math.max(top, area.top);
  const seen = Math.max(0, across) * Math.max(0, down);
  return seen >= 0.5 * Math.min(width * height, area.width * area.height);
}

/**
 * Show the person what an agent changed. The rule: every frame of a
 * changed page is marked, and the changed frame fills the canvas (fitted by
 * its width, fitOne), unless one of the changed frames is already in view
 * at a readable zoom (50% or more). The view never moves while the person
 * drags (a frame, a resize or the background) or has a frame or element
 * selected in a frame that did not change. Which changed frame: the one
 * already fitted, else the home page's, else the first. A change from
 * before the canvas was opened is not shown.
 */
function showChange(change: { id: string; pages: string[] } | null): void {
  if (lastChangeId === undefined) {
    lastChangeId = change?.id ?? null;
    return;
  }
  if (change === null || change.id === lastChangeId) return;
  lastChangeId = change.id;
  const changed = [...shown.values()].filter((entry) =>
    change.pages.includes(entry.frame.page),
  );
  for (const entry of changed) markChanged(entry.frame.id);
  if (changed.length === 0) return;
  const frames = changed.map((entry) => entry.frame);
  const target =
    frames.find((frame) => frame.id === focused) ?? preferred(frames)!;
  lastChanged = target.id;
  const busy =
    held !== null ||
    canvas.classList.contains("dragging") ||
    (selected !== null && !frames.some((frame) => frame.id === selected));
  const readable =
    view.scale >= MIN_READABLE && frames.some((frame) => inView(frame));
  if (busy || readable) return;
  fitOne(target);
}

/** True while a review runs: one at a time. */
let reviewing = false;

function select(id: string | null): void {
  selected = id !== null && shown.has(id) ? id : null;
  for (const [frameId, { element }] of shown) {
    element.classList.toggle("selected", frameId === selected);
  }
  for (const button of [phone, tablet, copy, edit, remove]) {
    button.disabled = selected === null;
  }
  review.disabled = selected === null || reviewing;
  drawOffer();
}

/** What went wrong with the last change, and with the last read. */
const problems = { change: "", read: "" };
function say(kind: keyof typeof problems, message: string): void {
  problems[kind] = message;
  status.textContent = problems.change || problems.read;
}

/**
 * Send a change. Its error is shown, and the canvas is read again. Answers
 * with what the studio answered, or null when the change failed.
 */
async function send(
  method: string,
  route: string,
  body: object,
): Promise<Record<string, unknown> | null> {
  let problem = "";
  let ok = false;
  let data: Record<string, unknown> = {};
  try {
    const response = await fetch(route, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    ok = response.ok;
    if (!ok) {
      problem =
        typeof data.error === "string" && data.error
          ? data.error
          : `The studio answered ${response.status}.`;
    } else if (Array.isArray(data.warnings) && data.warnings.length > 0) {
      // Saved, with something the person should know (a save hook failed).
      problem = data.warnings.join(" ");
    }
  } catch {
    problem = "The studio's server is not answering. The change was not saved.";
  }
  say("change", problem);
  await refresh();
  return ok ? data : null;
}

function add(frame: Frame, src: URL): HTMLElement {
  const element = byId<HTMLElement>(
    (template.content.cloneNode(true) as DocumentFragment)
      .firstElementChild as HTMLElement | null,
  );
  element.dataset.frame = frame.id;
  const page = part<HTMLIFrameElement>(element, "view");
  page.title = frame.page;
  page.src = src.href;
  const title = part<HTMLButtonElement>(element, "title");
  title.addEventListener("pointerdown", (event) =>
    drag(event, frame.id, "move"),
  );
  title.addEventListener("keydown", (event) => nudge(event, frame.id));
  title.addEventListener("focus", () => {
    if (selected === frame.id && picked === null) return;
    select(frame.id);
    pick(null);
  });
  part(element, "grip").addEventListener("pointerdown", (event) =>
    drag(event, frame.id, "size"),
  );
  world.append(element);
  return element;
}

/**
 * A frame for a page just written can ask for it before the project's dev
 * server has built it, and get "not found", which never redraws itself. So a
 * frame whose page has not said it is ready is loaded again: after 2
 * seconds, then 4, then every 8.
 */
function loadAgainUntilReady(id: string, delay: number): void {
  setTimeout(() => {
    const entry = shown.get(id);
    if (!entry || entry.ready) return;
    const view = part<HTMLIFrameElement>(entry.element, "view");
    view.src = view.src;
    loadAgainUntilReady(id, Math.min(delay * 2, 8000));
  }, delay);
}

/** Read the canvas and make the page match it. O(frames). */
async function refresh(): Promise<void> {
  let data: {
    frameOrigin: string;
    maxFrames: number;
    frames: Frame[];
    changed?: { id: string; pages: string[] } | null;
    error?: string;
  };
  try {
    const response = await fetch("/api/canvas");
    data = await response.json();
    if (!response.ok) {
      say("read", data.error ?? `The studio answered ${response.status}.`);
      return;
    }
  } catch {
    say(
      "read",
      "The studio's server is not answering. Is bascik-studio still running?",
    );
    return;
  }
  say("read", "");
  frameOrigin = data.frameOrigin;
  maxFrames = data.maxFrames;
  const seen = new Set<string>();
  for (const frame of data.frames) {
    seen.add(frame.id);
    if (frame.id === held) continue;
    const entry = shown.get(frame.id);
    const src = frameUrl(frame, data.frameOrigin);
    const element = entry?.element ?? add(frame, src);
    shown.set(frame.id, {
      frame,
      element,
      ready: entry?.ready ?? false,
      pathname: entry?.pathname,
      origin: entry?.origin ?? src.origin,
    });
    if (!entry) loadAgainUntilReady(frame.id, 2000);
    drawFrame(frame, element);
  }
  for (const [id, { element }] of shown) {
    if (seen.has(id)) continue;
    element.remove();
    shown.delete(id);
    if (picked?.frame === id) pick(null);
  }
  select(selected);
  drawSwitcher();
  if (fitOnLoad && shown.size > 0) {
    fitOnLoad = false;
    fit();
  }
  showChange(data.changed ?? null);
}

/** The frames on the canvas. A function declaration: drawPanel, at start, uses it. */
function frameList(): Frame[] {
  return [...shown.values()].map((entry) => entry.frame);
}

/**
 * "Fit": every frame from 1024 wide up; in a narrower window, one frame's
 * width at a readable zoom (narrow.ts, focusFrame), since every frame at
 * once is unreadable there (six 1280 frames fitted at 7% at 720 wide).
 */
function fit(): void {
  if (layoutOf(innerWidth) === "side") {
    fitAll();
    return;
  }
  const frame = focusFrame(frameList(), selected, lastChanged);
  if (frame) fitOne(frame);
}

/** Fit the view to one frame's width (view.ts, fitWidth), under the toolbar. */
function fitOne(frame: Frame): void {
  const { top, width } = room();
  const fitted = fitWidth(frame, { width });
  view = { ...fitted, y: fitted.y + top };
  focused = frame.id;
  drawView();
}

/**
 * The frame switcher: "All frames", then every frame by page and width.
 * Rebuilt only when the frames change, so an open list is not reset. It
 * shows the frame the view was fitted to, else "All frames". O(frames).
 */
function drawSwitcher(): void {
  const frames = frameList();
  const names = frames.map((frame) => `${frame.page} · ${frame.width}`);
  const key = frames.map((frame, i) => `${frame.id}=${names[i]}`).join("|");
  if (switcher.dataset.key !== key) {
    switcher.dataset.key = key;
    const all = new Option("All frames", "");
    switcher.replaceChildren(
      all,
      ...frames.map((frame, i) => new Option(names[i], frame.id)),
    );
    // The select is as wide as its longest option, so the toolbar is
    // measured again; the canvas's size did not change, so the
    // ResizeObserver would not.
    layoutBar();
  }
  switcher.value = focused !== null && shown.has(focused) ? focused : "";
}
switcher.addEventListener("change", () => {
  const entry = shown.get(switcher.value);
  if (!entry) {
    fitAll();
    return;
  }
  select(entry.frame.id);
  pick(null);
  fitOne(entry.frame);
});

/**
 * Offer "+ Phone" in a narrow window for the page the canvas is about
 * (narrow.ts, offersPhone), since a phone frame is what reads at full size
 * there.
 */
function drawOffer(): void {
  const frames = frameList();
  const focus = focusFrame(frames, selected, focused ?? lastChanged);
  // Not over the open inspector's sheet, where it would cover the frame:
  // the person is working on a selection then.
  const show =
    !panelOpen && offersPhone(frames, focus, layoutOf(innerWidth), maxFrames);
  offer.hidden = !show;
  if (show) offerText.textContent = `${focus!.page} on a phone:`;
  offer.dataset.page = show ? focus!.page : "";
}
offerPhone.addEventListener("click", () => {
  const page = offer.dataset.page;
  if (page) void another(page, PHONE);
});

/**
 * Show every frame, centered in the part of the canvas the toolbar leaves,
 * titles included: a title is drawn above its frame at one size on screen
 * whatever the zoom, so its band is measured on screen and kept out of the
 * room the frames are fitted to.
 */
function fitAll(): void {
  focused = null;
  fitTo([...shown.values()].map(({ frame }) => frame));
}

/** Fit the view to some frames, as fitAll does to every frame. */
function fitTo(frames: Frame[]): void {
  const { top, width, height } = room();
  const first = shown.values().next().value?.element;
  const band = first
    ? part(first, "view").getBoundingClientRect().top -
      part(first, "title").getBoundingClientRect().top
    : 0;
  const fitted = fitView(frames, { width, height: height - band });
  // A frame's place is its title's top, so the frames' boxes start there
  // and the band adds to their height: room for it was kept out above.
  view = { ...fitted, y: fitted.y + top };
  drawView();
}

/** Follow the pointer until it lifts. `done` says whether it moved. */
function follow(
  event: PointerEvent,
  move: (dx: number, dy: number) => void,
  done: (moved: boolean) => void,
): void {
  if (event.button !== 0) return;
  event.preventDefault();
  const target = event.currentTarget as HTMLElement;
  target.setPointerCapture(event.pointerId);
  canvas.classList.add("dragging");
  const start = { x: event.clientX, y: event.clientY };
  let moved = false;
  const onMove = (now: PointerEvent) => {
    moved ||= now.clientX !== start.x || now.clientY !== start.y;
    move(now.clientX - start.x, now.clientY - start.y);
  };
  const onEnd = () => {
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", onEnd);
    target.removeEventListener("pointercancel", onEnd);
    canvas.classList.remove("dragging");
    done(moved);
  };
  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", onEnd);
  target.addEventListener("pointercancel", onEnd);
}

function drag(event: PointerEvent, id: string, kind: "move" | "size"): void {
  const entry = shown.get(id);
  if (!entry) return;
  event.stopPropagation();
  select(id);
  pick(null);
  held = id;
  const from = { ...entry.frame };
  follow(
    event,
    (dx, dy) => {
      const x = Math.round(dx / view.scale);
      const y = Math.round(dy / view.scale);
      entry.frame =
        kind === "move"
          ? { ...from, x: from.x + x, y: from.y + y }
          : {
              ...from,
              width: Math.max(200, from.width + x),
              height: Math.max(200, from.height + y),
            };
      drawFrame(entry.frame, entry.element);
    },
    (moved) => {
      held = null;
      const { x, y, width, height } = entry.frame;
      if (moved) void send("POST", "/api/frame", { id, x, y, width, height });
    },
  );
}

/** The arrow keys move the frame whose title has the keyboard. */
function nudge(event: KeyboardEvent, id: string): void {
  const step = event.shiftKey ? 100 : 10;
  const by: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  };
  const entry = shown.get(id);
  const delta = by[event.key];
  if (!entry || !delta) return;
  event.preventDefault();
  entry.frame = {
    ...entry.frame,
    x: entry.frame.x + delta[0],
    y: entry.frame.y + delta[1],
  };
  drawFrame(entry.frame, entry.element);
  void send("POST", "/api/frame", {
    id,
    x: entry.frame.x,
    y: entry.frame.y,
  });
}

// The background: drag to pan, and a press that does not move clears the
// selection.
canvas.addEventListener("pointerdown", (event) => {
  if (event.target !== canvas && event.target !== world) return;
  const from = { ...view };
  follow(
    event,
    (dx, dy) => {
      view = { ...from, x: from.x + dx, y: from.y + dy };
      drawView();
    },
    (moved) => {
      if (moved) return;
      select(null);
      pick(null);
    },
  );
});

canvas.addEventListener(
  "wheel",
  (event) => {
    if (bar.contains(event.target as Node) || source.open) return;
    if (menu.matches(":popover-open")) menu.hidePopover();
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const box = canvas.getBoundingClientRect();
      view = zoomAt(
        view,
        { x: event.clientX - box.left, y: event.clientY - box.top },
        Math.exp(-event.deltaY / 200),
      );
    } else {
      view = { ...view, x: view.x - event.deltaX, y: view.y - event.deltaY };
    }
    drawView();
  },
  { passive: false },
);

function zoomButton(factor: number): void {
  const { width, height } = canvas.getBoundingClientRect();
  view = zoomAt(view, { x: width / 2, y: height / 2 }, factor);
  drawView();
}
zoomIn.addEventListener("click", () => zoomButton(1.25));
zoomOut.addEventListener("click", () => zoomButton(0.8));
fitButton.addEventListener("click", fit);

const selectedFrame = (): Frame | undefined =>
  selected === null ? undefined : shown.get(selected)?.frame;

/**
 * Select a frame just added and show it as "fit" would: beside the
 * inspector, every frame; in a narrow window, the new frame's width.
 */
function showNew(frame: Frame | undefined): void {
  if (!frame) return;
  select(frame.id);
  pick(null);
  if (layoutOf(innerWidth) === "side") fitAll();
  else fitOne(frame);
}

/** Add a frame of a page at a size; it goes right of every other frame. */
async function another(
  page: string,
  size: { width: number; height: number },
): Promise<void> {
  const added = await send("PUT", "/api/frame", { page, ...size });
  if (typeof added?.id === "string") showNew(shown.get(added.id)?.frame);
}
copy.addEventListener("click", async () => {
  const frame = selectedFrame();
  if (!frame) return;
  const copied = await send("PUT", "/api/page", { page: frame.page });
  if (typeof copied?.page !== "string") return;
  // The draft's frame arrives with the next read of the canvas.
  await refresh();
  showNew(frameList().find((each) => each.page === copied.page));
});
/** Tell the inspector how a review is going. */
const reviewNews = (detail: object) =>
  document.dispatchEvent(new CustomEvent("studio:review", { detail }));

review.addEventListener("click", async () => {
  const frame = selectedFrame();
  if (!frame || reviewing) return;
  reviewing = true;
  select(selected);
  openForSelection();
  reviewNews({ page: frame.page, state: "running" });
  try {
    const response = await fetch("/api/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ page: frame.page }),
    });
    const data = (await response.json()) as { error?: string };
    reviewNews(
      response.ok
        ? { page: frame.page, frame: frame.id, state: "done", review: data }
        : {
            page: frame.page,
            state: "failed",
            error: data.error ?? `The studio answered ${response.status}.`,
          },
    );
  } catch {
    reviewNews({
      page: frame.page,
      state: "failed",
      error: "The studio's server is not answering. The page was not reviewed.",
    });
  } finally {
    reviewing = false;
    select(selected);
  }
});
phone.addEventListener("click", () => {
  const frame = selectedFrame();
  if (frame) void another(frame.page, PHONE);
});
tablet.addEventListener("click", () => {
  const frame = selectedFrame();
  if (frame) void another(frame.page, TABLET);
});
remove.addEventListener("click", () => {
  if (selected !== null) void send("DELETE", "/api/frame", { id: selected });
});

edit.addEventListener("click", async () => {
  const frame = selectedFrame();
  if (!frame) return;
  try {
    const response = await fetch(
      `/api/page?page=${encodeURIComponent(frame.page)}`,
    );
    const data = (await response.json()) as { html?: string; error?: string };
    if (!response.ok || data.html === undefined) {
      say("change", data.error ?? `The studio answered ${response.status}.`);
      return;
    }
    say("change", "");
    sourceTitle.textContent = frame.page;
    code.value = data.html;
    source.dataset.page = frame.page;
    source.showModal();
  } catch {
    say(
      "change",
      "The studio's server is not answering. The page was not opened.",
    );
  }
});
cancel.addEventListener("click", () => source.close());
save.addEventListener("click", async () => {
  // The dialog stays open when the save fails, so nothing typed is lost.
  if (
    await send("POST", "/api/page", {
      page: source.dataset.page,
      html: code.value,
    })
  ) {
    source.close();
  }
});

/* ---- Elements: what is selected inside a frame ---- */

/** Say something to the page in every frame, or in one. */
function tell(
  message: {
    type: string;
    at?: string | null;
    on?: boolean;
    variant?: string | null;
    property?: string;
    value?: string;
  },
  only?: Window,
): void {
  if (frameOrigin === "") return;
  for (const entry of shown.values()) {
    const { element } = entry;
    if (message.type === "select" && !onPage(entry)) continue;
    const page = part<HTMLIFrameElement>(element, "view").contentWindow;
    if (page && (only === undefined || only === page)) {
      page.postMessage({ studio: true, ...message }, entry.origin);
    }
  }
}

/** Remember the selection where an agent can read it. */
function remember(): void {
  void fetch("/api/selection", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      selected === null
        ? {}
        : {
            frame: selected,
            at: picked?.version ? picked.at : null,
            version: picked?.version,
          },
    ),
  })
    .then(async (response) => {
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        say("change", data.error ?? "The selection could not be saved.");
      }
    })
    .catch(() => {
      say(
        "change",
        "The studio's server is not answering. The selection was not saved.",
      );
    });
}

/** Select an element, or none. Every frame shows it, and the inspector. */
function pick(next: Pick | null): void {
  picked = next;
  tell({ type: "select", at: next?.at ?? null });
  document.dispatchEvent(new CustomEvent("studio:pick", { detail: next }));
  if (next) openForSelection();
  else closeAfterSelection();
  remember();
}

const frameOfWindow = (page: MessageEventSource | null): string | null => {
  for (const [id, { element }] of shown) {
    if (part<HTMLIFrameElement>(element, "view").contentWindow === page) {
      return id;
    }
  }
  return null;
};

const isPath = (value: unknown): value is Pick["path"] =>
  Array.isArray(value) &&
  value.every(
    (step) => typeof step?.at === "string" && typeof step?.tag === "string",
  );

const onPage = (entry: { frame: Frame; pathname?: string }): boolean =>
  entry.pathname !== undefined &&
  entry.pathname.replace(/\/$/, "") === entry.frame.route.replace(/\/$/, "");

const navigatedNote =
  "This frame is showing another page. Reload the canvas to select its original page.";

window.addEventListener("message", (event) => {
  // Only a page of the project, in one of the canvas's own frames, speaking
  // from that frame's own origin, is heard.
  if (event.data?.studio !== true) return;
  const frame = frameOfWindow(event.source);
  if (frame === null) return;
  const entry = shown.get(frame)!;
  if (event.origin !== entry.origin) return;
  const message = event.data as Record<string, unknown>;
  if (message.type === "ready") {
    entry.ready = true;
    entry.pathname =
      typeof message.pathname === "string" ? message.pathname : undefined;
    tell({ type: "design", on: design }, event.source as Window);
    if (!onPage(entry)) {
      if (picked?.frame === frame) pick(null);
      say("change", navigatedNote);
      return;
    }
    // A frame that has just drawn (or redrawn after a change) is told the
    // mode and the selection.
    tell({ type: "select", at: picked?.at ?? null }, event.source as Window);
  } else if (!onPage(entry)) {
    if (message.type === "select" || message.type === "move")
      say("change", navigatedNote);
  } else if (
    message.type === "select" &&
    design &&
    typeof message.at === "string" &&
    isPath(message.path)
  ) {
    select(frame);
    pick({ frame, at: message.at, path: message.path });
  } else if (
    message.type === "path" &&
    picked !== null &&
    frame === picked.frame &&
    message.at === picked.at &&
    isPath(message.path) &&
    JSON.stringify(message.path) !== JSON.stringify(picked.path)
  ) {
    // The marks of a changed file are new: the frame sends the path again.
    picked = { ...picked, path: message.path };
    document.dispatchEvent(new CustomEvent("studio:pick", { detail: picked }));
  } else if (
    message.type === "move" &&
    // Only the selected element moves, and only with Select on: a page's
    // own script cannot move anything else by saying so.
    design &&
    frame === picked?.frame &&
    message.at === picked?.at &&
    typeof message.at === "string" &&
    typeof message.target === "string" &&
    (message.where === "before" || message.where === "after")
  ) {
    void change(message.at, {
      op: "move",
      target: message.target,
      where: message.where,
    });
  }
});

/** Change an element in its source. The selection follows it. */
async function change(at: string, body: object): Promise<void> {
  const version = picked?.at === at ? picked.version : undefined;
  if (!version) {
    say("change", "Select the element again before moving it.");
    return;
  }
  let problem = "";
  try {
    const response = await fetch("/api/element", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ at, version, ...body }),
    });
    const data = (await response.json()) as {
      at?: string | null;
      version: string;
      error?: string;
    };
    if (!response.ok) {
      problem = data.error ?? `The studio answered ${response.status}.`;
    } else if (picked?.at === at) {
      pick(
        data.at
          ? { ...picked, at: data.at, version: data.version, path: [] }
          : null,
      );
    }
  } catch {
    problem = "The studio's server is not answering. The change was not saved.";
  }
  say("change", problem);
}

document.addEventListener("studio:changed", (event) => {
  const { from, at, version } = (
    event as CustomEvent<{ from: string; at: string | null; version: string }>
  ).detail;
  // The answer to a change of an element that is no longer the selected
  // one (the person clicked another meanwhile) does not take the selection.
  if (picked?.at !== from) return;
  pick(at === null ? null : { ...picked, at, version, path: [] });
});
document.addEventListener("studio:described", (event) => {
  const { frame, at, version } = (
    event as CustomEvent<{ frame: string; at: string; version: string }>
  ).detail;
  if (picked?.frame !== frame || picked.at !== at) return;
  picked = { ...picked, version };
  remember();
});
document.addEventListener("studio:repick", (event) => {
  const at = (event as CustomEvent<{ at: string }>).detail.at;
  if (picked) {
    const sameFile =
      at.replace(/:\d+:\d+$/, "") === picked.at.replace(/:\d+:\d+$/, "");
    pick({ ...picked, at, version: sameFile ? picked.version : undefined });
  }
});

// A color being picked in the inspector is shown in every frame before it
// is saved (in-frame.js `preview` states the rules); null clears it.
document.addEventListener("studio:preview", (event) => {
  const detail = (
    event as CustomEvent<{
      at: string;
      variant: string | null;
      property: string;
      value: string;
    } | null>
  ).detail;
  tell({ type: "preview", ...detail });
});

// A review finding selects its element by its source position. The frame
// draws the selection and sends its path when it has the element.
document.addEventListener("studio:select", (event) => {
  const { frame, at } = (event as CustomEvent<{ frame: string; at: string }>)
    .detail;
  if (!shown.has(frame)) {
    say("change", "That frame is no longer on the canvas.");
    return;
  }
  select(frame);
  pick({ frame, at, path: [] });
});

// A frame that slides out from under a still pointer (frames are laid out
// again after one is added) is never told the pointer left it. So when the
// pointer is over the studio itself, no frame has a hover.
document.addEventListener("pointerover", () => tell({ type: "unhover" }));

mode.addEventListener("click", () => {
  design = !design;
  mode.setAttribute("aria-pressed", String(design));
  tell({ type: "design", on: design });
  if (!design) pick(null);
});

drawView();
void refresh();
setInterval(() => {
  if (!document.hidden) void refresh();
}, REFRESH_MS);
