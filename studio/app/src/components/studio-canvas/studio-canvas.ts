import { frameUrl } from "./frame-url.ts";
import { notReadyNote, reloadDelay } from "./ready.ts";
import { zoomKey } from "./zoom.ts";
import { ARROW, markFile, movesFor } from "../../lib/moves.ts";
import {
  deviceName,
  elementName,
  frameName,
  humanize,
  pageName,
} from "../../lib/names.ts";
import { mode as wordsMode, say as words } from "../../lib/words.ts";
import { FIELD, writes } from "../../lib/keys.ts";
import type { FileWords } from "../../../../src/element.ts";
import type { Words } from "../../../../src/words.ts";
import {
  fetchInPlace,
  inLine,
  inTurn,
  isLast,
  NO_ANSWER,
  SAVED,
  sendChange,
  sendInPlace,
  someUnsent,
} from "../../lib/saved.ts";
import { LEFT_UNSAVED } from "../../lib/leaving.ts";
import {
  PAGE_STALE,
  SEVERAL_TEXTS,
  withTyped,
  type Command,
  type Drawn,
  type MenuState,
  type Texts,
  type ViewSize,
} from "../../lib/menu.ts";
import {
  oneAtATime,
  READ_LIMIT_MS,
  readWithin,
  REFRESH_MS,
  repeatAfterEach,
} from "./reads.ts";
import { missing, SIZES, storedView, visible, VIEW_SIZE_KEY } from "./sizes.ts";
import {
  focusFrame,
  layoutOf,
  offersPhone,
  PANEL_KEY,
  preferred,
  restingOpen,
} from "./narrow.ts";
import {
  fitRows,
  fitWidth,
  MIN_READABLE,
  parseView,
  rowSteps,
  zoomAt,
  type View,
} from "./view.ts";

interface Frame {
  id: string;
  page: string;
  route: string;
  /** A template's page's heading, from the last build (src/routes.ts). */
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** An element of a page as a path names it. */
interface Step extends Drawn {
  tag: string;
  holdsPage: boolean;
}

/** An element selected in a frame, as its page was drawn. */
interface Pick extends Drawn {
  frame: string;
  /** True for the same element, followed through a change or a redraw. */
  follows?: true;
  /** Where it was before the person's own changes, newest first (places). */
  before?: Drawn[];
  /** Its ancestors' marks and its own, outermost first. */
  path: Step[];
  /** Its own step says it is the page's main content, or holds it. */
  holdsPage: boolean;
  /** How it sits among its siblings (in-frame.js `placeOf`), or null. */
  place?: Place | null;
  /** For a component's tag: the component's own root mark, or null. */
  inner?: string | null;
  /** How many texts it is, or holds, that can be typed over (in-frame.js). */
  texts?: Texts;
  /** The text in it that was typed in last, as its page says it. */
  lastText?: unknown;
}

/** Across a row or down a column, and whether it is first or last. */
interface Place {
  axis: "row" | "row-rtl" | "column";
  first: boolean;
  last: boolean;
}

/** Something for a frame's page to do, once: to the selected element, or
 * (`pick`) select the one a list names, which the page then says as a click
 * does, with the version it was drawn from. */
type ToPage =
  | { type: "edit-text" | "reload" }
  | { type: "enter"; ask: number }
  | { type: "pick"; ask: number; at: string };

/** True while a state for the menu bar is waiting to be sent (publish). */
let publishing = false;
const VIEW_KEY = "bascik-studio-view";

const byId = <T extends HTMLElement>(element: HTMLElement | null): T => {
  if (!element) throw new Error("studio-canvas: a part of it is missing.");
  return element as T;
};
const canvas = byId<HTMLElement>(document.getElementById("canvas"));
const world = byId<HTMLElement>(document.getElementById("world"));
const template = byId<HTMLTemplateElement>(document.getElementById("frame"));
const status = byId<HTMLElement>(document.getElementById("status"));
const context = byId<HTMLElement>(document.getElementById("context"));
const offer = byId<HTMLElement>(document.getElementById("offer"));
const offerText = byId<HTMLElement>(document.getElementById("offer-text"));
const offerPhone = byId<HTMLButtonElement>(
  document.getElementById("offer-phone"),
);
const newPage = byId<HTMLDialogElement>(document.getElementById("new-page"));
const newPageForm = byId<HTMLFormElement>(
  document.getElementById("new-page-form"),
);
const newPageName = byId<HTMLInputElement>(
  document.getElementById("new-page-name"),
);
const newPageError = byId<HTMLElement>(
  document.getElementById("new-page-error"),
);
const newPageCancel = byId<HTMLButtonElement>(
  document.getElementById("new-page-cancel"),
);

/** Each frame on the canvas with its element, by id. */
const shown = new Map<
  string,
  {
    frame: Frame;
    element: HTMLElement;
    ready: boolean;
    /** True when it was loaded again RELOAD_TRIES times and is still not ready. */
    gaveUp?: boolean;
    pathname?: string;
    /** What its page is told once it is ready (tellPage). */
    pending?: ToPage;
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
  drawOffer();
  publish();
}
/** View, Show panel (and the header's panel button). */
function togglePanel(): void {
  panelOpen = !panelOpen;
  openedForSelection = false;
  // Remembered beside the canvas only: a narrow window always starts with
  // the canvas given the room.
  if (layoutOf(innerWidth) === "side") {
    localStorage.setItem(PANEL_KEY, panelOpen ? "open" : "closed");
  }
  drawPanel();
}
/** Something to show in the panel (a selection, a review): open it. */
function openForSelection(): void {
  if (panelOpen) return;
  panelOpen = true;
  openedForSelection = true;
  drawPanel();
}
/** Open the panel for the person's own asking: it stays open. */
function openPanel(): void {
  openedForSelection = false;
  if (panelOpen) return;
  panelOpen = true;
  drawPanel();
}

// Site, Articles: offered only when the project keeps articles
// (content/posts, as the articles panel finds them); the panel's articles
// view does the rest (studio-articles). A store's products would be found
// and offered the same way.
let content: MenuState["content"] = [];
function openArticles(): void {
  openPanel();
  document.dispatchEvent(new CustomEvent("studio:articles"));
}
// Site, Content: offered when content/ has a folder of entries other than
// the articles (studio-content does the rest).
function openContent(): void {
  openPanel();
  document.dispatchEvent(new CustomEvent("studio:content"));
}
/** One kind of content, kept in the menu's order whichever answers first. */
function keeps(kind: MenuState["content"][number], has: boolean): void {
  const kinds = new Set(content);
  if (has) kinds.add(kind);
  else kinds.delete(kind);
  content = (["articles", "collections"] as const).filter((each) =>
    kinds.has(each),
  );
  publish();
}
void fetch("/api/posts")
  .then((response) => response.json())
  .then((data: { folder?: boolean }) => keeps("articles", data.folder === true))
  .catch(() => {
    // No answer: no Articles item; the canvas says the server is down.
  });
void fetch("/api/content")
  .then((response) => response.json())
  .then((data: { collections?: unknown[] }) =>
    keeps("collections", (data.collections?.length ?? 0) > 0),
  )
  .catch(() => {
    // No answer: no Content item.
  });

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

// The words changed (Simple or Advanced): titles are written again in
// them.
document.addEventListener("studio:mode", () => {
  drawView();
  drawOffer();
  publish();
});

const part = <T extends HTMLElement>(element: HTMLElement, name: string): T =>
  byId<T>(element.querySelector<HTMLElement>(`[data-part="${name}"]`));

function drawView(): void {
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  if (toldScale !== view.scale) tellScale();
  // A frame's title is drawn in the world, so it would shrink with it.
  world.style.fontSize = `${0.8125 / view.scale}rem`;
  // The titles' height in the world follows the zoom, so the rows move.
  if (view.scale !== placedAt) placeFrames();
  canvas.style.backgroundPosition = `${view.x}px ${view.y}px`;
  // The frame fitted by its width, for a test or a screen reader's script
  // to read; empty after every frame was fitted.
  canvas.dataset.focused = focused ?? "";
  sessionStorage.setItem(VIEW_KEY, JSON.stringify(view));
  // The titles' font follows the zoom, so what fits in them changes.
  for (const { frame, element } of shown.values()) fitTitle(frame, element);
  drawOffer();
  publish();
}

/** Draw a frame's size and place across; placeFrames sets its place down. */
function drawFrame(frame: Frame, element: HTMLElement): void {
  element.style.left = `${frame.x}px`;
  element.style.width = `${frame.width}px`;
  // The title sits above the page, so the page itself is `height` tall.
  part(element, "view").style.height = `${frame.height}px`;
  fitTitle(frame, element);
}

/** The title band's height on screen, in px, the same for every frame. */
let band = 0;
/** How many bands each frame is drawn below its place (view.ts, rowSteps). */
let steps = new Map<string, number>();
/** The zoom the frames were last placed at. */
let placedAt = 0;

/**
 * Place every frame down the canvas: at its own place, pushed down by the
 * title bands of the rows above it (view.ts, rowSteps), so a frame never
 * overlaps another at any zoom. The band is measured from a drawn frame:
 * its height less its page's. O(frames squared).
 */
function placeFrames(): void {
  placedAt = view.scale;
  const entries = [...shown.values()].filter((entry) => !entry.element.hidden);
  const first = entries[0];
  if (first) {
    band =
      Math.max(0, first.element.offsetHeight - first.frame.height) * view.scale;
  }
  const counts = rowSteps(entries.map((entry) => entry.frame));
  steps = new Map(entries.map((entry, i) => [entry.frame.id, counts[i]]));
  for (const { frame, element } of entries) {
    element.style.top = `${drawnTop(frame)}px`;
  }
}

// A title's font arriving late changes the band's height: place again.
void document.fonts.ready.then(placeFrames);

/** Where a frame's title starts down the world, as drawn. */
const drawnTop = (frame: Frame): number =>
  frame.y + ((steps.get(frame.id) ?? 0) * band) / view.scale;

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
  // Simple words: "Home · Phone"; advanced: "index.html · 375 × 812".
  const named = frameName(frame);
  const name = words(named.plain, named.advanced);
  const size = words(
    deviceName(frame.width),
    `${frame.width} × ${frame.height}`,
  );
  const full = `${changed}${name} · ${size}`;
  title.title = full;
  title.setAttribute("aria-label", full);
  title.textContent = full;
  if (title.scrollWidth > title.clientWidth) {
    title.textContent = `${changed}${name}`;
  }
}

/* ---- What an agent changed: brought into view and marked ---- */

/** How long a changed frame's title says so. */
const CHANGED_MS = 4000;
/** The last change seen; undefined until the first read of the canvas. */
let lastChangeId: string | null | undefined;

/** The elements an agent just changed, and until when they are shown. */
let flagged: { marks: string[]; until: number } | null = null;
function tellFlagged(only?: Window): void {
  const ms = flagged ? flagged.until - Date.now() : 0;
  if (flagged && ms > 0)
    tell({ type: "changed", marks: flagged.marks, ms }, only);
}

/** The zoom the pages were last told. They size the "AI" tag for it, and
 * measure on the screen how far beside a text a press is. */
let toldScale = 0;
function tellScale(only?: Window): void {
  toldScale = view.scale;
  tell({ type: "scale", scale: view.scale }, only);
}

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

/** The part of the canvas frames are fitted to, on screen: all of it
    (the menus are in the header's row, not over the canvas). */
const room = () => {
  const { width, height } = canvas.getBoundingClientRect();
  return { top: 0, width, height };
};

/**
 * True when at least half of a frame is on screen (or, for a frame larger
 * than the canvas, when it covers at least half of the canvas).
 */
function inView(frame: Frame): boolean {
  const area = room();
  const left = view.x + frame.x * view.scale;
  // The page, under its title.
  const top = view.y + drawnTop(frame) * view.scale + band;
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
function showChange(
  change: { id: string; pages: string[]; marks?: string[] } | null,
): void {
  if (lastChangeId === undefined) {
    lastChangeId = change?.id ?? null;
    return;
  }
  if (change === null || change.id === lastChangeId) return;
  lastChangeId = change.id;
  recompare();
  // Only frames shown at the view's size are brought into view.
  const changed = [...shown.values()].filter(
    (entry) => !entry.element.hidden && change.pages.includes(entry.frame.page),
  );
  for (const entry of changed) markChanged(entry.frame.id);
  // Where on those pages: the elements it touched are outlined and tagged
  // in the frames, for as long as the titles say "changed". A frame that
  // loads again in that time (every save ends in a reload) is told the
  // rest when it is ready.
  flagged =
    Array.isArray(change.marks) && change.marks.length > 0
      ? { marks: change.marks, until: Date.now() + CHANGED_MS }
      : null;
  tellFlagged();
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
  drawOffer();
  publish();
}

/** The person chose a frame, or nothing, by a press or the keyboard: no
 * element, and none a list asked for that is still on its way. */
function chooseFrame(id: string | null): void {
  handTo("elsewhere");
  if (id !== null && selected === id && picked === null) return;
  select(id);
  pick(null);
}

/** The note for frames that gave up loading, or "" when none did. */
const stuck = (): string => {
  const pages = [...shown.values()]
    .filter((entry) => !entry.ready && entry.gaveUp)
    .map((entry) => entry.frame.page);
  return pages.length === 0 ? "" : notReadyNote(pages.join(", "));
};

/** What Undo waits for, what went wrong with the last change, the words typed
 * on the page that were not saved, and what went wrong with the last read: the
 * first there is, is shown, and the words after what the change came to. */
const problems = { undo: "", change: "", typed: "", read: "" };
/** When the last change's note was said. */
let saidAt = 0;
function say(kind: "undo" | "change" | "read", message: string): void {
  problems[kind] = message;
  if (kind === "change") {
    saidAt = performance.now();
    // Words that still hold Undo back stay said: they are nowhere else.
    if (!("unsaved" in status.dataset)) problems.typed = "";
  }
  status.textContent =
    problems.undo ||
    `${problems.change} ${problems.typed}`.trim() ||
    problems.read;
}
/** Words typed on the page that were not saved, by why. */
const lostWords = new Map<string, string>();
/** Say that words typed on the page, asked for then, were not saved, and why.
 * The newest of those hold Undo back (undoAgain), whatever is said after them.
 * While they do, more words are said beside them, a line each. */
function sayUnsaved(why: string, words = "", asked = performance.now()): void {
  if (!("unsaved" in status.dataset)) lostWords.clear();
  const before = lostWords.get(why);
  lostWords.set(
    why,
    before === undefined
      ? withTyped(why, words)
      : `${before}\n${withTyped("", words).trim()}`.trim(),
  );
  problems.typed = [...lostWords.values()].join("\n");
  status.dataset.unsaved = String(
    Math.max(asked, Number(status.dataset.unsaved ?? 0)),
  );
  say("change", "");
}
/** Say what a request asked for at a time came to. One with nothing to say
 * takes back only what was said before it, and no hint: a press on a page still
 * loading also saves the words just typed, and what it says is about the
 * press. (Words not saved stay said by themselves: say.) */
function answered(asked: number, problem: string): void {
  const stays = saidAt > asked || isHint(problems.change);
  if (problem !== "" || !stays) say("change", problem);
}
/** Requests that move or open frames: they change the canvas, not the site. */
const OF_THE_CANVAS = ["/api/frame", "/api/open"];

/**
 * Send a change. Its error is shown, and the canvas is read again. Answers
 * with what the studio answered, or null when the change failed.
 */
async function send(
  method: string,
  route: string,
  body: object,
): Promise<Record<string, unknown> | null> {
  const asked = performance.now();
  let problem = "";
  let ok = false;
  let data: Record<string, unknown> = {};
  try {
    const request = OF_THE_CANVAS.includes(route) ? fetch : sendChange;
    const response = await request(route, {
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
    problem =
      "The studio's server did not answer, so the change may not be saved.";
  }
  answered(asked, problem);
  await refresh();
  if (ok) recompare();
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
  title.addEventListener("focus", () => chooseFrame(frame.id));
  part(element, "grip").addEventListener("pointerdown", (event) =>
    drag(event, frame.id, "size"),
  );
  world.append(element);
  return element;
}

/**
 * A frame for a page just written can ask for it before the project's dev
 * server has built it, and get "not found", which never redraws itself. So a
 * frame whose page has not said it is ready is loaded again (ready.ts,
 * `reloadDelay`: after 2 seconds, 4, then 8, at most RELOAD_TRIES times).
 * A page that is still not ready then is left as it is, and the status says
 * so: a frame never reloads on its own forever. A page that is loaded again
 * later starts over, and the wait before it is forgotten.
 */
const loadTimers = new Map<string, ReturnType<typeof setTimeout>>();
function loadAgainUntilReady(id: string, tries = 0): void {
  clearTimeout(loadTimers.get(id));
  const delay = reloadDelay(tries);
  if (delay === null) {
    const entry = shown.get(id);
    if (entry && !entry.ready) {
      entry.gaveUp = true;
      say("read", stuck());
    }
    return;
  }
  const timer = setTimeout(() => {
    const entry = shown.get(id);
    if (!entry || entry.ready) return;
    const view = part<HTMLIFrameElement>(entry.element, "view");
    view.src = view.src;
    loadAgainUntilReady(id, tries + 1);
  }, delay);
  loadTimers.set(id, timer);
}

/**
 * Until a frame's page says it is ready, in-frame.js is not running in it:
 * the page cannot catch a pinch or Ctrl+wheel, a click would follow a link
 * and a right click would open the browser's own menu. So the frame takes no
 * pointer (`data-waiting`), and the canvas under it zooms instead of the
 * browser. A page that loads again says so before it goes ("going", below).
 */
function waitForPage(id: string, element: HTMLElement): void {
  element.dataset.waiting = "";
  loadAgainUntilReady(id);
}

/**
 * Read the canvas and make the page match it, one read at a time
 * (reads.ts states the rules). O(frames).
 */
const refresh = oneAtATime(readCanvas);

/** True while reads fail, so a run of failures is logged once. */
let readFailing = false;

async function readCanvas(): Promise<void> {
  let data: {
    frameOrigin: string;
    maxFrames: number;
    frames: Frame[];
    changed?: { id: string; pages: string[] } | null;
    opened?: { id: string; frame: string } | null;
    stamp?: string;
    built?: string;
    history?: { undo: string | null; redo: string | null };
    error?: string;
  };
  try {
    const response = await readWithin("/api/canvas", READ_LIMIT_MS);
    data = JSON.parse(response.body);
    if (!response.ok) {
      say("read", data.error ?? `The studio answered ${response.status}.`);
      return;
    }
  } catch (error) {
    if (!readFailing) {
      console.warn("studio-canvas: reading the canvas failed:", error);
    }
    readFailing = true;
    say(
      "read",
      "The studio's server is not answering. Is bascik-studio still running?",
    );
    return;
  }
  readFailing = false;
  say("read", stuck());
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
      gaveUp: entry?.gaveUp,
      pathname: entry?.pathname,
      pending: entry?.pending,
      origin: entry?.origin ?? src.origin,
    });
    if (!entry) waitForPage(frame.id, element);
    drawFrame(frame, element);
  }
  for (const [id, { element }] of shown) {
    // A frame being typed in goes once the words are finished.
    if (seen.has(id) || typing.has(id)) continue;
    element.remove();
    shown.delete(id);
    drawnWords.delete(id);
    if (picked?.frame === id) pick(null);
  }
  showSizes();
  select(selected);
  if (fitOnLoad && shown.size > 0) {
    fitOnLoad = false;
    fit();
  }
  showChange(data.changed ?? null);
  showOpened(data.opened ?? null);
  // The navigator reads the site again when any of these is new.
  document.dispatchEvent(
    new CustomEvent("studio:canvas-read", {
      detail: {
        stamp: data.stamp ?? "",
        built: data.built ?? "",
        change: data.changed?.id ?? "",
        pages: JSON.stringify(
          data.frames.map((frame) => [frame.page, frame.route]),
        ),
      },
    }),
  );
  if (data.history) setHistory(data.history);
}

/* ---- A page opened from the navigator, All pages or an agent ---- */

/** The last open_page an agent asked for; undefined until the first read. */
let lastOpenedId: string | null | undefined;

/**
 * Bring a frame into view, fitted by its width (fitOne), at the view's
 * size: when the view shows one size and the frame is another, the frame
 * at the view's size is added first (setView does that for every page).
 */
async function showFrame(id: string): Promise<void> {
  let entry = shown.get(id);
  if (!entry) {
    await refresh();
    entry = shown.get(id);
  }
  if (!entry) return;
  if (entry.element.hidden) {
    await setView(viewSize);
    const same = [...shown.values()].find(
      (each) =>
        !each.element.hidden &&
        each.frame.page === entry!.frame.page &&
        each.frame.route === entry!.frame.route,
    );
    if (same) entry = same;
  }
  focused = entry.frame.id;
  fitOne(entry.frame);
  // Fitted again once its title's band is measured.
  requestAnimationFrame(() => {
    const now = shown.get(entry!.frame.id);
    if (now && focused === now.frame.id) fitOne(now.frame);
  });
}

/**
 * An agent's open_page: the frame it opened comes into view, unless the
 * person is busy (dragging, or working in another frame), as for a change.
 * One from before the canvas was opened is not shown.
 */
function showOpened(opened: { id: string; frame: string } | null): void {
  if (lastOpenedId === undefined) {
    lastOpenedId = opened?.id ?? null;
    return;
  }
  if (opened === null || opened.id === lastOpenedId) return;
  lastOpenedId = opened.id;
  const busy =
    held !== null ||
    canvas.classList.contains("dragging") ||
    (selected !== null && selected !== opened.frame);
  if (!busy) void showFrame(opened.frame);
}
document.addEventListener("studio:show-frame", (event) => {
  void showFrame((event as CustomEvent<{ id: string }>).detail.id);
});

/**
 * View > Close other pages: the canvas keeps only the page the selected
 * frame shows (else the one in view), so a canvas grown by opening pages
 * is one page again. src/canvas.ts, closeOtherPages, states what stays.
 */
async function closeOthers(): Promise<void> {
  const keep = selectedFrame() ?? pageFrame();
  if (!keep) return;
  await send("POST", "/api/open", { closeOthers: keep.id });
  fit();
}

/** The frames shown at the view's size (sizes.ts). A function
    declaration: drawPanel, at start, uses it. */
function frameList(): Frame[] {
  return [...shown.values()]
    .filter((entry) => !entry.element.hidden)
    .map((entry) => entry.frame);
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

/** Fit the view to one frame's width (view.ts, fitWidth), 16px under the canvas's top. */
function fitOne(frame: Frame): void {
  const { top, width } = room();
  const fitted = fitWidth(frame, { width });
  // Its title's top at the margin: pushed down its bands, on screen.
  const pushed = (steps.get(frame.id) ?? 0) * band;
  view = { ...fitted, y: fitted.y + top - pushed };
  focused = frame.id;
  drawView();
}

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
  if (show) {
    offerText.textContent = `${words(pageName(focus!.page), focus!.page)} on a phone:`;
  }
  offer.dataset.page = show ? focus!.page : "";
}
// The offer is View as phone, from the bottom of the canvas.
offerPhone.addEventListener("click", () => void setView("phone"));

/**
 * Show every frame, centered in the canvas,
 * titles included: a title is drawn above its frame at one size on screen
 * whatever the zoom, so its band is measured on screen and kept out of the
 * room the frames are fitted to.
 */
function fitAll(): void {
  focused = null;
  fitTo(frameList());
}

/** Fit the view to some frames, as fitAll does to every frame. */
function fitTo(frames: Frame[]): void {
  const { top, width, height } = room();
  // The titles and the rows they push down are kept in the room (view.ts).
  const fitted = fitRows(
    frames,
    frames.map((frame) => steps.get(frame.id) ?? 0),
    band,
    { width, height },
  );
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
  chooseFrame(id);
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
      placeFrames();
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
  placeFrames();
  void send("POST", "/api/frame", {
    id,
    x: entry.frame.x,
    y: entry.frame.y,
  });
}

/** Frames whose page was handed a press as it was about to go. */
const handed = new Set<string>();

// A press on a frame that takes none (waitForPage). It was not meant for the
// element still selected, so no key acts on that one. Its page may only be
// about to load again ("going", below): it is handed the press, and stays for
// it. A page that is gone does not hear it, and says it left instead.
// A right press is its `contextmenu`, which some systems send at the release.
// Where the page has nothing to select, neither press selects anything, and it
// is not said: the same as on a page that is ready.
for (const type of ["mousedown", "contextmenu"] as const)
  canvas.addEventListener(type, pressOnWaiting);
function pressOnWaiting(event: MouseEvent): void {
  const [id, waiting] =
    [...shown].find(([, { element }]) => element === event.target) ?? [];
  if (!id || !waiting || !("waiting" in waiting.element.dataset)) return;
  if (waiting.gaveUp) return;
  handTo("elsewhere");
  const menu = event.type === "contextmenu";
  if (menu) event.preventDefault();
  else if (event.button === 2) return;
  if (!waiting.ready || (!menu && event.button !== 0)) return pressLost(id);
  handed.add(id);
  const { x, y } = onPageOf(id, event.clientX, event.clientY);
  const page = part<HTMLIFrameElement>(waiting.element, "view").contentWindow;
  if (page) tell({ type: "press", x, y, detail: event.detail, menu }, page);
}
/** No page had the press: nothing is selected, and it is said. It is not made
 * later: another element may be at that point once the page is drawn. */
function pressLost(id: string): void {
  handed.delete(id);
  handTo("elsewhere");
  pick(null);
  hint(CLICK_NOT_USED);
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
      chooseFrame(null);
    },
  );
});

/* ---- Zoom: every zoom gesture over the studio zooms the canvas ---- */

/** Zoom the canvas by a factor around a point on screen (client pixels). */
function zoomAround(clientX: number, clientY: number, factor: number): void {
  const box = canvas.getBoundingClientRect();
  view = zoomAt(view, { x: clientX - box.left, y: clientY - box.top }, factor);
  drawView();
}

/** The canvas's middle, on screen: where a zoom from the keyboard or a panel centers. */
const middle = () => {
  const box = canvas.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};

/** A point in a frame's page, on screen: the frame's place plus the zoom. */
function onScreen(id: string, x: number, y: number) {
  const view = shown.get(id);
  if (!view) return middle();
  const box = part(view.element, "view").getBoundingClientRect();
  const scale = box.width / view.frame.width;
  return { x: box.left + x * scale, y: box.top + y * scale };
}

/** A point on screen, in a frame's page: onScreen the other way. */
function onPageOf(id: string, clientX: number, clientY: number) {
  const from = onScreen(id, 0, 0);
  const to = onScreen(id, 1, 1);
  return {
    x: (clientX - from.x) / (to.x - from.x),
    y: (clientY - from.y) / (to.y - from.y),
  };
}

/** The factor a wheel's deltaY zooms by: smooth, and the same both ways. */
const wheelFactor = (deltaY: number) =>
  Math.exp(-Math.max(-100, Math.min(100, deltaY)) / 200);

function zoomFromKey(key: string, at = middle()): boolean {
  const action = zoomKey(key);
  if (action === null) return false;
  if (action === "reset") {
    view = zoomAt(
      view,
      {
        x: at.x - canvas.getBoundingClientRect().left,
        y: at.y - canvas.getBoundingClientRect().top,
      },
      1 / view.scale,
    );
    drawView();
  } else zoomAround(at.x, at.y, action === "in" ? 1.25 : 0.8);
  return true;
}

// Ctrl or Cmd with the wheel (a trackpad pinch in Chrome, Edge and Firefox)
// anywhere in the studio, header and panel included, zooms the canvas: the
// browser's own page zoom would push the header and panel out of the
// window. Over the canvas it zooms around the pointer, elsewhere around the
// canvas's middle. A plain wheel over the canvas pans it; elsewhere it
// scrolls as usual. Over a frame the frame's page says so (in-frame.js).
document.addEventListener(
  "wheel",
  (event) => {
    const zoom = event.ctrlKey || event.metaKey;
    const overCanvas = canvas.contains(event.target as Node);
    // A note too long to show whole scrolls by itself.
    const longNote =
      status.contains(event.target as Node) &&
      status.scrollHeight > status.clientHeight;
    if (!zoom && (!overCanvas || longNote)) return;
    event.preventDefault();
    if (context.matches(":popover-open")) context.hidePopover();
    if (zoom) {
      const at = overCanvas ? { x: event.clientX, y: event.clientY } : middle();
      zoomAround(at.x, at.y, wheelFactor(event.deltaY));
      return;
    }
    view = { ...view, x: view.x - event.deltaX, y: view.y - event.deltaY };
    drawView();
  },
  { passive: false, capture: true },
);
// Safari's pinch is a gesture, not a wheel.
let pinchFrom = 1;
for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
  document.addEventListener(
    type,
    (event) => {
      event.preventDefault();
      const gesture = event as Event & {
        scale: number;
        clientX: number;
        clientY: number;
      };
      if (type === "gesturestart") pinchFrom = 1;
      if (type !== "gesturechange") return;
      zoomAround(gesture.clientX, gesture.clientY, gesture.scale / pinchFrom);
      pinchFrom = gesture.scale;
    },
    { passive: false, capture: true },
  );
}
// Ctrl or Cmd with + - 0 zooms the canvas, not the page.
document.addEventListener(
  "keydown",
  (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    if (zoomFromKey(event.key)) event.preventDefault();
  },
  true,
);

function zoomButton(factor: number): void {
  const { width, height } = canvas.getBoundingClientRect();
  view = zoomAt(view, { x: width / 2, y: height / 2 }, factor);
  drawView();
}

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
/** The frame the page commands act on: the selected one, else the one
    the canvas is about (narrow.ts, focusFrame). */
const pageFrame = (): Frame | undefined =>
  selectedFrame() ?? focusFrame(frameList(), selected, focused ?? lastChanged);

/** Site, Try changes on a copy. */
async function copyPage(): Promise<void> {
  const frame = pageFrame();
  if (!frame) return;
  const copied = await send("PUT", "/api/page", { page: frame.page });
  if (typeof copied?.page !== "string") return;
  // The draft's frame arrives with the next read of the canvas.
  await refresh();
  showNew(frameList().find((each) => each.page === copied.page));
}
/**
 * Site, See what a copy changes: ask the server what the draft changes
 * against the page it was made from and show it in the panel. A change in
 * the list selects its block, in the draft's frame, or the page's when the
 * block is only there.
 */
async function comparePage(): Promise<void> {
  const frame = pageFrame();
  if (!frame) return;
  if (!(await showComparison(frame.page, true))) return;
  select(frame.id);
  openForSelection();
}

/** The draft whose comparison the panel shows, or null. */
let comparing: string | null = null;
/** Where that comparison's changes are in the draft: outlined in its frames. */
let comparedAt: string[] = [];
/**
 * Outline the blocks the comparison on show lists, in the draft's frames,
 * and nothing in any other frame. Told again when a frame is ready, since
 * every change ends in a reload.
 */
function tellMarked(): void {
  for (const entry of shown.values()) {
    const page = part<HTMLIFrameElement>(entry.element, "view").contentWindow;
    if (!page) continue;
    tell(
      {
        type: "marked",
        marks: entry.frame.page === comparing ? comparedAt : [],
      },
      page,
    );
  }
}
/** Counts comparisons asked for: only the newest one's answer is shown. */
let comparisons = 0;
const closeComparison = () => {
  comparing = null;
  comparedAt = [];
  tellMarked();
  document.dispatchEvent(new CustomEvent("studio:compare-done"));
};

/**
 * Read what `draft` changes and give it to the panel. `asked` is true when
 * the person asked: a failure is then said. A comparison read again after a
 * change (so the list is never older than the pages) closes quietly when it
 * can no longer be made, such as when the draft was deleted.
 */
async function showComparison(draft: string, asked: boolean): Promise<boolean> {
  const turn = ++comparisons;
  let data: Record<string, unknown> = {};
  let problem = "";
  try {
    const response = await fetch(
      `/api/compare?page=${encodeURIComponent(draft)}`,
    );
    data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      problem =
        typeof data.error === "string" && data.error
          ? data.error
          : `The studio answered ${response.status}.`;
    } else if (data.page === null) {
      problem = words(
        "The studio does not know which page this is a copy of, so there is nothing to compare it with.",
        `${draft} is not a copy of a page the studio knows of, so there is nothing to compare it with.`,
      );
    }
  } catch {
    problem = "The studio's server is not answering.";
  }
  // An answer that is not the newest, or for a comparison the person has
  // hidden or replaced since it was asked for, is dropped.
  if (turn !== comparisons || (!asked && comparing !== draft)) return false;
  if (problem) {
    if (asked) say("change", problem);
    else closeComparison();
    return false;
  }
  if (asked) say("change", "");
  comparing = draft;
  comparedAt = (Array.isArray(data.changes) ? data.changes : [])
    .map((each) => (each as { at?: unknown }).at)
    .filter((at): at is string => typeof at === "string");
  tellMarked();
  const frames = frameList();
  document.dispatchEvent(
    new CustomEvent("studio:compare", {
      detail: {
        ...data,
        draftFrame: frames.find((each) => each.page === draft)?.id ?? null,
        pageFrame: frames.find((each) => each.page === data.page)?.id ?? null,
        draftName: pageName(draft),
        pageName: pageName(String(data.page)),
      },
    }),
  );
  return true;
}

/** After any change: the comparison on show is read again. */
const recompare = () => {
  if (comparing !== null) void showComparison(comparing, false);
};
document.addEventListener("studio:compare-hidden", closeComparison);

/** The panel's Use this version: the draft becomes the page. */
document.addEventListener("studio:use-draft", (event) => {
  const { draft } = (event as CustomEvent<{ draft: string }>).detail;
  void (async () => {
    // Closed first: the draft is gone once it is used.
    comparing = null;
    const used = await send("POST", "/api/compare", { draft });
    if (typeof used?.page !== "string") {
      // Not used (the error is shown): the list, and its button, come back.
      comparing = draft;
      void showComparison(draft, false);
      return;
    }
    closeComparison();
    await refresh();
    const now = frameList().find((each) => each.page === used.page);
    if (now) select(now.id);
  })();
});

/** Tell the inspector how a review is going. */
const reviewNews = (detail: object) =>
  document.dispatchEvent(new CustomEvent("studio:review", { detail }));

/** Site, Check all widths. */
async function checkWidths(): Promise<void> {
  const frame = pageFrame();
  if (!frame || reviewing) return;
  reviewing = true;
  select(frame.id);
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
}

/* ---- What the keys are for ----
 * Backspace, Delete and the copy act on the selected element only while the
 * person's hand is on it: they chose it (a click on it that did not move, a
 * choice in the studio) and have not typed or turned to something else since.
 * A drag, a double click, typing, Escape out of it and a click on words a
 * script made turn to something else: words, or a move. Typing is a key that
 * writes, pressed anywhere, where a field takes it or nowhere (keys.ts), and
 * asking to type on the page. Something else is any part of the studio but the
 * header, the canvas and the buttons about the element (`data-about-element`):
 * the site's pages, a file, or a field, a list too, which is also where the
 * panel puts the keyboard when the control that had it is gone. Then the keys
 * are not the element's until they choose one again, whatever loads, fails,
 * closes or is mended meanwhile: so this is kept here, where only what the
 * person does changes it.
 * Undo and Redo act on the last saved change, so they work after typing too.
 * They wait only when typed words were not saved (`data-unsaved` on the note
 * that says so, with when saving them was asked for, lib/saved.ts), until an
 * element is chosen or a change asked for after them is saved: the change
 * before those words is not what was meant, and the note may hold them.
 */
let hand:
  | "element"
  | "elsewhere"
  /** On words a script made: not the element's, however often clicked. */
  | "scripted"
  /** On the element asked for under this number (ask), once its page says. */
  | number = "elsewhere";
function handTo(next: typeof hand): void {
  hand = next;
  clearHint();
  if (next === "element") undoAgain();
}
/** Words asked for by then, and not saved, no longer hold Undo back. */
function undoAgain(by = performance.now()): void {
  for (const note of document.querySelectorAll<HTMLElement>("[data-unsaved]"))
    if (Number(note.dataset.unsaved) <= by) delete note.dataset.unsaved;
}
document.addEventListener(SAVED, (event) => {
  const asked = (event as CustomEvent<number>).detail;
  undoAgain(asked);
  // What the note has of them goes too, wherever the change was made.
  if (saidAt > asked) return;
  problems.typed = "";
  say("read", problems.read);
});
for (const type of ["pointerdown", "focusin", "input", "keydown"])
  document.addEventListener(
    type,
    (event) => {
      const at = event.target as Element;
      // The keyboard's place is not only the person's doing: the site's pages,
      // drawn again, take it back.
      if (type !== "focusin") clearHint();
      if (
        event instanceof KeyboardEvent
          ? writes(event)
          : !at.closest("[data-about-element]") || at.matches(FIELD)
      )
        hand = "elsewhere";
    },
    true,
  );
/** Whether words not saved hold Undo's and Redo's keys back, by the rule
 * above. */
const undoIsHeld = (): boolean =>
  document.querySelector("[data-unsaved]") !== null;

/* ---- Elements: what is selected inside a frame ---- */

/** How many choices each frame's page has told of: what it is told goes with
 * the number, so nothing said of an earlier choice undoes a later one that is
 * on its way (in-frame.js, `turn`). */
const turns = new Map<string, number>();

/** Say something to the page in every frame, or in one. */
function tell(
  message: {
    type: string;
    at?: string | null;
    places?: Drawn[];
    on?: boolean;
    variant?: string | null;
    property?: string;
    value?: string;
    marks?: string[];
    ms?: number;
    scale?: number;
    x?: number;
    y?: number;
    detail?: number;
    words?: Record<string, Words> | null;
    emptied?: string[];
    lastText?: unknown;
    menu?: boolean;
  },
  only?: Window,
): void {
  if (frameOrigin === "") return;
  for (const [id, entry] of shown) {
    const { element } = entry;
    if (message.type === "select" && !onPage(entry)) continue;
    const page = part<HTMLIFrameElement>(element, "view").contentWindow;
    if (page && (only === undefined || only === page)) {
      const turn = turns.get(id) ?? 0;
      page.postMessage({ studio: true, turn, ...message }, entry.origin);
    }
  }
}

/** Counts what is remembered: only the last one's answer is said. */
let remembering = 0;
/** What `remember` said, or "". */
let notRemembered = "";
/** Remember the selection where an agent can read it: the element once the
 * inspector has read it (`read`), and until then its frame. Why it was not
 * goes with the next one that is, and never takes the place of what a change
 * or an Undo came to, or of typed words (hint). */
function remember(read: boolean): void {
  const mine = ++remembering;
  const cameTo = (problem: string): void => {
    if (mine !== remembering) return;
    if (notRemembered !== "" && problems.change === notRemembered)
      say("change", "");
    notRemembered = problem;
    if (problem !== "") hint(problem);
  };
  void fetch("/api/selection", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      selected === null
        ? {}
        : {
            frame: selected,
            at: read && picked ? picked.at : null,
            version: picked?.version,
          },
    ),
  })
    .then(async (response) => {
      const data = (await response.json()) as { error?: string };
      cameTo(
        response.ok ? "" : (data.error ?? "The selection could not be saved."),
      );
    })
    .catch(() =>
      cameTo(
        "The studio's server is not answering. The selection was not saved.",
      ),
    );
}

/**
 * Every place the selected element has had since it was selected, newest
 * first, each in the version of its file it was there in. The person's own
 * changes move it on at once, and each frame is drawn again a moment later:
 * until then a page finds the element by the place it had in that page's own
 * version, and what the page says of it is known here by the same place. No
 * other change to the file moves it on, so another element is never meant.
 */
const places = (): Drawn[] =>
  picked
    ? [{ at: picked.at, version: picked.version }, ...(picked.before ?? [])]
    : [];
const isPicked = (at: unknown, version: string): boolean =>
  places().some((each) => each.at === at && each.version === version);
/** A frame is one redraw behind, or a few when changes come fast. */
const MAX_PLACES = 20;
/** The selected element is somewhere else now, in its file's new version. */
function moveOn(at: string, version: string): void {
  if (!picked || (picked.at === at && picked.version === version)) return;
  const before = places().slice(0, MAX_PLACES);
  picked = { ...picked, at, version, before };
}

/** Tell every frame, or one, which element is selected. */
const tellSelected = (only?: Window): void =>
  tell({ type: "select", places: places(), lastText: picked?.lastText }, only);

/** Select an element, or none. Every frame shows it, and the inspector.
 * What was asked for the one before, a menu open on it too, goes with it. */
function pick(next: Pick | null): void {
  picked = next;
  if (!next?.follows) {
    if (next) {
      handTo("element");
      wentOn = performance.now();
    }
    for (const entry of shown.values())
      if (entry.pending?.type !== "pick") entry.pending = undefined;
    if (context.matches(":popover-open")) context.hidePopover();
  }
  tellSelected();
  document.dispatchEvent(new CustomEvent("studio:pick", { detail: next }));
  if (next) openForSelection();
  else closeAfterSelection();
  remember(next?.follows === true);
  publish();
}

/**
 * The frame a message came from. A page's last words (typed words, that it
 * is leaving) can arrive once it is gone, and then name no window: they are
 * taken by the address the page was served from, when one frame alone has it.
 */
const frameOf = (page: MessageEventSource | null, origin: string) => {
  if (page === null) {
    const [only, ...others] = [...shown].filter(
      ([, entry]) => entry.origin === origin,
    );
    return only && others.length === 0 ? only[0] : null;
  }
  for (const [id, { element }] of shown) {
    if (part<HTMLIFrameElement>(element, "view").contentWindow === page) {
      return id;
    }
  }
  return null;
};

/** The Delete key leaves these: what holds the page, and anything in the file
 * of a layout that several pages share (`[slug]`). The Edit menu does not. */
const isKeptFromKey = ({ at, holdsPage }: Pick): boolean =>
  holdsPage || at.includes("[");

const isPath = (value: unknown): value is Pick["path"] =>
  Array.isArray(value) &&
  value.every(
    (step) =>
      typeof step?.at === "string" &&
      typeof step?.version === "string" &&
      typeof step?.tag === "string" &&
      typeof step?.holdsPage === "boolean",
  );

/** A frame's word on where the element sits, checked. */
function placeOf(value: unknown): Place | null {
  const place = value as Place | null;
  return place &&
    ["row", "row-rtl", "column"].includes(place.axis) &&
    typeof place.first === "boolean" &&
    typeof place.last === "boolean"
    ? { axis: place.axis, first: place.first, last: place.last }
    : null;
}

/** A frame's word on how many texts can be typed over, checked. */
const textsIn = (value: unknown): Texts =>
  value === "one" || value === "some" ? value : "none";

const onPage = (entry: { frame: Frame; pathname?: string }): boolean =>
  entry.pathname !== undefined &&
  entry.pathname.replace(/\/$/, "") === entry.frame.route.replace(/\/$/, "");

const navigatedNote =
  "This frame is showing another page. Reload the canvas to select its original page.";

window.addEventListener("message", (event) => {
  // Only a page of the project, in one of the canvas's own frames, speaking
  // from that frame's own origin, is heard.
  if (event.data?.studio !== true) return;
  const frame = frameOf(event.source, event.origin);
  if (frame === null) return;
  const entry = shown.get(frame)!;
  if (event.origin !== entry.origin) return;
  const message = event.data as Record<string, unknown>;
  // The version its page was drawn from; "" is refused by the server.
  const version = typeof message.version === "string" ? message.version : "";
  const number = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  if (message.type === "select") turns.set(frame, number(message.turn) ?? 0);
  // Zooms come from any page in a frame, even one it navigated to.
  if (message.type === "zoom" || message.type === "pinch") {
    const x = number(message.x);
    const y = number(message.y);
    const by =
      message.type === "zoom"
        ? wheelFactor(number(message.deltaY) ?? 0)
        : number(message.by);
    if (x === null || y === null || by === null || by <= 0) return;
    const at = onScreen(frame, x, y);
    zoomAround(at.x, at.y, Math.max(0.5, Math.min(2, by)));
    return;
  }
  if (message.type === "save-key") {
    document.dispatchEvent(new CustomEvent("studio:save-key"));
    return;
  }
  if (message.type === "zoom-key") {
    if (typeof message.key === "string") zoomFromKey(message.key);
    return;
  }
  if (message.type === "keys-off") {
    handTo(message.scripted === true ? "scripted" : "elsewhere");
    return;
  }
  if (message.type === "words-wanted") {
    if (message.on === false) {
      wanted = null;
      clearHint();
      return;
    }
    wanted = frame;
    hint(OPENING);
    const drawn = drawnWords.get(frame);
    if (drawn?.files === null) void readWords(frame, drawn.from);
    return;
  }
  if (message.type === "words-refused") {
    hint(whyNotTyped(frame, String(message.at)));
    if (message.again === true) flash();
    return;
  }
  if (message.type === "press-enter") {
    hint(message.texts === "some" ? SEVERAL_TEXTS : PRESS_ENTER);
    return;
  }
  if (message.type === "choose-none") {
    clearHint();
    pick(null);
    return;
  }
  if (message.type === "to-panel") {
    openForSelection();
    document.dispatchEvent(new CustomEvent("studio:focus-inspector"));
    return;
  }
  // A menu shortcut pressed in the page (Undo, Delete): the menu bar runs
  // it, by the same rules as a key pressed outside a frame (lib/menu.ts).
  if (message.type === "menu-key") {
    if (!design || typeof message.key !== "string") return;
    clearHint();
    document.dispatchEvent(
      new CustomEvent("studio:menu-key", {
        detail: {
          key: message.key,
          metaKey: message.metaKey === true,
          ctrlKey: message.ctrlKey === true,
          shiftKey: message.shiftKey === true,
          altKey: message.altKey === true,
        },
      }),
    );
    return;
  }
  // Its page is about to load again, and does once the frame takes no pointer
  // (in-frame.js, "no press is lost"): two frames on, that is what the browser
  // goes by. A hidden tab draws none, and nobody presses there.
  if (message.type === "going") {
    if (design) entry.element.dataset.waiting = "";
    const go = () => tell({ type: "go" }, event.source as Window);
    if (document.hidden) go();
    else requestAnimationFrame(() => requestAnimationFrame(go));
    return;
  }
  if (message.type === "staying") {
    handed.delete(frame);
    if (entry.ready) delete entry.element.dataset.waiting;
    return;
  }
  // Its page is being loaded again (every save ends in a reload). With
  // Select off the person may have followed a link anywhere, so the frame is
  // left alone.
  if (message.type === "leaving") {
    if (!entry.ready || !design) return;
    entry.ready = false;
    waitForPage(frame, entry.element);
    if (handed.has(frame)) pressLost(frame);
    return;
  }
  if (message.type === "typing-interrupted" && typing.has(frame)) {
    interruptTyping(frame, String(message.text ?? ""));
    return;
  }
  if (message.type === "changed-since") {
    say("change", PAGE_STALE);
    return;
  }
  if (message.type === "ready") {
    // The page before this one left while it was typed in, and which frame
    // its last words came from could not be told (frameOf).
    if (typing.has(frame)) interruptTyping(frame, "");
    if (handed.has(frame)) pressLost(frame);
    turns.delete(frame);
    void readWords(frame, message.files);
    entry.ready = true;
    entry.gaveUp = false;
    delete entry.element.dataset.waiting;
    entry.pathname =
      typeof message.pathname === "string" ? message.pathname : undefined;
    tell({ type: "design", on: design }, event.source as Window);
    tell({ type: "colors", ...pickColors() }, event.source as Window);
    tellScale(event.source as Window);
    tellFlagged(event.source as Window);
    tellMarked();
    const { pending } = entry;
    entry.pending = undefined;
    // A color picked and not saved yet is shown again on the new page.
    if (previewed !== null) {
      tell({ type: "preview", ...previewed }, event.source as Window);
    }
    if (!onPage(entry)) {
      if (picked?.frame === frame) pick(null);
      say("change", navigatedNote);
      return;
    }
    // A frame that has just drawn (or redrawn after a change) is told the
    // mode and the selection.
    tellSelected(event.source as Window);
    if (pending) tellPage(frame, pending);
  } else if (!onPage(entry)) {
    if (message.type === "select" || message.type === "move")
      say("change", navigatedNote);
  } else if (typeof message.ask === "number" && message.ask !== hand) {
    // The answer to an earlier choice: the person has made another, typed or
    // turned to something else since. The page shows what is selected.
    tellSelected(event.source as Window);
  } else if (
    message.type === "select" &&
    typeof message.at === "string" &&
    // A click selects with Select on; what the studio asked for, always.
    (design || typeof message.ask === "number") &&
    isPath(message.path)
  ) {
    select(frame);
    pick({
      frame,
      at: message.at,
      version,
      path: message.path,
      holdsPage:
        message.path.find((step) => step.at === message.at)?.holdsPage === true,
      place: placeOf(message.place),
      inner: typeof message.inner === "string" ? message.inner : null,
      texts: textsIn(message.texts),
    });
  } else if (
    message.type === "menu" &&
    design &&
    picked?.frame === frame &&
    message.at === picked.at
  ) {
    const x = number(message.x);
    const y = number(message.y);
    if (x !== null && y !== null) {
      const at = onScreen(frame, x, y);
      openContext(at.x, at.y);
    }
  } else if (
    message.type === "path" &&
    picked !== null &&
    frame === picked.frame &&
    message.at === picked.at &&
    version === picked.version &&
    isPath(message.path)
  ) {
    // The marks of a changed file are new: the frame sends the path again.
    // The panel is drawn again only when what it shows of it changed, not
    // for a step's new version alone: a field may be being typed in.
    const shows = ({ path, place, inner }: Pick) =>
      JSON.stringify([path.map(({ at, tag }) => [at, tag]), place, inner]);
    const before = shows(picked);
    picked = {
      ...picked,
      follows: true,
      path: message.path,
      place: placeOf(message.place),
      inner: typeof message.inner === "string" ? message.inner : null,
      texts: textsIn(message.texts),
    };
    publish();
    if (shows(picked) === before) return;
    document.dispatchEvent(new CustomEvent("studio:pick", { detail: picked }));
  } else if (message.type === "editing" && typeof message.at === "string") {
    // Typing starts only with Select on, in words the page was told can be
    // typed over: a page's script cannot write other text. What is typed is
    // kept with the version the page was drawn from, so the words are saved
    // even when the selection moves or Select goes off before they arrive.
    // The frame sends the words before it says typing stopped.
    const file = drawnWords.get(frame)?.files?.[markFile(message.at).file];
    if (
      message.on === true &&
      design &&
      file &&
      "words" in file &&
      file.version === version &&
      message.at in file.words
    ) {
      if (picked?.frame === frame)
        picked = { ...picked, lastText: message.lastText };
      startTyping(
        frame,
        { at: message.at, version },
        number(message.uses) ?? 1,
      );
    } else stopTyping(frame);
  } else if (message.type === "text" && typeof message.text === "string") {
    const from = typing.get(frame);
    const words = message.text;
    stopTyping(frame);
    if (typeof message.emptied === "string") emptied.add(message.emptied);
    // Not saved (typing was not started here, the file changed, the server
    // is down): the page is loaded again (when what is being done on it now
    // is finished, in-frame.js), so it shows the words the file holds, not
    // words that were never saved. A page not ready is loading already. The
    // note says why, with the words.
    const asked = performance.now();
    const notSaved = (why: string) => {
      sayUnsaved(why, words.slice(0, 10_000), asked);
      if (shown.get(frame)?.ready) tellPage(frame, { type: "reload" });
    };
    if (from === undefined || from.at !== message.at) notSaved(PAGE_STALE);
    else if (words.length > 10_000) sayUnsaved(TOO_LONG, "", asked);
    else
      void change(from, {
        op: "words",
        pieces: message.pieces,
        prop: message.prop,
        asWritten: message.asWritten,
        was: message.was,
        from: message.from,
      }).then((problem) => {
        if (problem !== "") notSaved(problem);
        else tell({ type: "saved" }, event.source as Window);
      });
  } else if (message.type === "text-too-long" && typing.has(frame)) {
    stopTyping(frame);
    sayUnsaved(TOO_LONG);
  } else if (
    message.type === "move" &&
    // Only the selected element moves, and only with Select on: a page's
    // own script cannot move anything else by saying so.
    design &&
    typeof message.at === "string" &&
    isPicked(message.at, version) &&
    typeof message.target === "string" &&
    (message.where === "before" || message.where === "after")
  ) {
    void change(
      { at: message.at, version },
      { op: "move", target: message.target, where: message.where },
    );
  }
});

/* ---- The context menu: a right click on an element in a frame ---- */

const SVG = "http://www.w3.org/2000/svg";
/** Each item's icon, a path in a 16 × 16 box. */
const ICONS = {
  edit: "M3 13h3l7-7-3-3-7 7v3ZM9 4l3 3",
  inside: "M2.5 2.5h11v11h-11zM5.5 5.5h5v5h-5z",
  source: "M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4",
  duplicate: "M5.25 5.25h8.5v8.5h-8.5zM10.5 3V2.25H2.25v8.25H3",
  delete: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.75 9h5.5l.75-9",
  add: "M8 3v10M3 8h10",
};

function icon(path: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.classList.add("glyph");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(SVG, "path");
  line.setAttribute("d", path);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", "1.5");
  svg.append(line);
  return svg;
}

/* ---- Typing on the page (in-frame.js states the rules) ---- */

/** The words that can be typed over in each frame's page (src/words.ts), by the
 * files it was drawn from. They are asked for as the page is drawn, and `files`
 * is null when the studio did not say: asked again when they are wanted. */
const drawnWords = new Map<
  string,
  { from: unknown; files?: Record<string, FileWords> | null }
>();
/** The texts whose words were taken out, as their pages name them (in-frame.js,
 * `emptied`): drawn again, each still has a place to click. */
const emptied = new Set<string>();
/** How long the studio has to say. */
const WORDS_LIMIT_MS = 3000;
/** The frame whose page waits for them, to type in some. */
let wanted: string | null = null;
async function readWords(frame: string, from: unknown): Promise<void> {
  const drawn: { from: unknown; files?: Record<string, FileWords> | null } = {
    from,
  };
  drawnWords.set(frame, drawn);
  const asked = new URLSearchParams();
  for (const [file, version] of Array.isArray(from) ? from : []) {
    asked.append("file", String(file));
    asked.append("version", String(version));
  }
  let files: typeof drawn.files = asked.size === 0 ? {} : null;
  if (files === null)
    try {
      const read = await readWithin(`/api/words?${asked}`, WORDS_LIMIT_MS);
      if (read.ok) files = JSON.parse(read.body).files;
    } catch {
      // Said when they are wanted, below.
    }
  // The page was loaded again meanwhile, and asked for its own.
  if (drawnWords.get(frame) !== drawn) return;
  drawn.files = files;
  if (wanted === frame) {
    wanted = null;
    clearHint();
    if (files === null) hint(NOT_OPENED);
  }
  const words =
    files &&
    Object.assign(
      {},
      ...Object.values(files).map((each) =>
        "words" in each ? each.words : {},
      ),
    );
  const page = part<HTMLIFrameElement>(shown.get(frame)!.element, "view");
  tell({ type: "words", words, emptied: [...emptied] }, page.contentWindow!);
}
/** Why words cannot be typed on their page: a script made them, someone else
 * changed their file since the page was drawn, or they are more than a text. */
function whyNotTyped(frame: string, at: string): string {
  if (at === "") return SCRIPTED;
  const file = drawnWords.get(frame)?.files?.[markFile(at).file];
  return file && "stale" in file ? CHANGED : NOT_TYPED;
}
/** Show that a line already there was said again. */
function flash(): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  status.animate([{ opacity: 0.2 }, { opacity: 1 }], 300);
}

/** What was said of the words being typed in, or "". */
let sharedNote = "";
/** Say so when words that are being typed in are on several pages, or drawn
 * several times on this one (`uses`). */
async function sayShared(
  frame: string,
  words: Drawn,
  uses: number,
): Promise<void> {
  const { at, version } = words;
  const isLayout = at.includes("[");
  if (at.startsWith("src/pages/") && !isLayout) return;
  try {
    const read = await readWithin(
      `/api/element?${new URLSearchParams({ at, version })}`,
      READ_LIMIT_MS,
    );
    const pages = Number(JSON.parse(read.body).origin?.pages);
    const everywhere =
      pages > 1
        ? `all ${pages} pages that use it`
        : `all ${uses} places that use it on this page`;
    if (typing.get(frame) !== words || !(pages > 1 || uses > 1)) return;
    const block = humanize(markFile(at).file.split("/").at(-1)!);
    sharedNote = isLayout
      ? `These words are in a layout. Changing them changes ${everywhere}.`
      : `These words are part of the ${block} block. Changing them changes ${everywhere}.`;
    hint(sharedNote);
  } catch {
    // Not known: the words can be typed over all the same.
  }
}

/** The element being typed into in each frame, as its page was drawn: set
    when the frame says typing started, used once by its words. A click in
    another frame can start there before this one's words arrive. */
const typing = new Map<string, Drawn>();
/** The frame being typed in carries `data-typing` while it lasts, so a test
    can wait until the canvas knows. */
function startTyping(frame: string, element: Drawn, uses: number): void {
  handTo("elsewhere");
  wentOn = performance.now();
  typing.set(frame, element);
  shown.get(frame)!.element.dataset.typing = "";
  void sayShared(frame, element, uses);
}
function stopTyping(frame: string): void {
  if (!typing.delete(frame)) return;
  delete shown.get(frame)?.element.dataset.typing;
  if (sharedNote !== "" && problems.change === sharedNote) say("change", "");
}
/** A frame's page was loaded again while it was typed in. */
function interruptTyping(frame: string, words: string): void {
  stopTyping(frame);
  sayUnsaved(TYPING_INTERRUPTED, words.slice(0, 10_000));
}
const TYPING_INTERRUPTED =
  "The page was loaded again while you typed, so your words were not saved. Click the text to type again.";
const CLICK_NOT_USED =
  "That page was still loading, so nothing was selected. Click it again.";
const KEY_NOT_USED = "Click the element first, then press the key again.";
const SCRIPTED =
  "Your site puts these words together, so they can't be typed here. Ask your assistant to change them.";
const NOT_TYPED =
  "These words can't be typed here. Ask your assistant to change them.";
const CHANGED =
  "Someone else changed this page, so it is being drawn again. Click these words once more.";
const OPENING = "Opening these words…";
const NOT_OPENED =
  "The studio is not answering, so these words can't be opened yet.";
const PRESS_ENTER = "Press Enter to type in these words.";
/** As the server says it (src/undo.ts). */
const NOTHING_TO = ["undo", "redo"].map(
  (action) => `There is nothing to ${action}.`,
);
const PAGE_KEPT =
  "The Delete key leaves the main content alone, because it holds the page. To remove it, choose Delete in the Edit menu.";
/** Undo's or Redo's key did nothing (undoIsHeld). */
const undoHeld = (action: "undo" | "redo"): string =>
  `Nothing was ${action === "undo" ? "undone" : "made again"}: what you typed before was not saved. Click an element, then press the key again.`;
/** Why a press or a key did nothing: said until the person does the next thing
 * (a press or a key, wherever), whatever is saved, read or drawn meanwhile, and
 * never over what went wrong with a change, or beside words not saved. */
const HINTS = [
  CLICK_NOT_USED,
  KEY_NOT_USED,
  SCRIPTED,
  NOT_TYPED,
  OPENING,
  NOT_OPENED,
  PRESS_ENTER,
  SEVERAL_TEXTS,
  CHANGED,
  PAGE_KEPT,
  undoHeld("undo"),
  undoHeld("redo"),
  ...NOTHING_TO,
];
const isHint = (message: string): boolean =>
  HINTS.includes(message) || (message !== "" && message === sharedNote);
const clearHint = (): void => {
  if (isHint(problems.change)) say("change", "");
};
document.addEventListener(LEFT_UNSAVED, (event) =>
  say("change", (event as CustomEvent<string>).detail),
);
function hint(message: string): void {
  if (
    problems.typed === "" &&
    (problems.change === "" || isHint(problems.change))
  )
    say("change", message);
}
// Reloading or closing the studio while words are being typed on the page, or
// a change waits to be sent, asks first: they go with it, and are not saved.
addEventListener("beforeunload", (event) => {
  if (typing.size > 0 || someUnsent()) event.preventDefault();
});
const TOO_LONG =
  "Those words are over 10,000 characters, so they were not saved. Put long text in the source.";
// The panel has something to say: it is opened, so a change that was refused
// once its element was left is not said out of sight.
document.addEventListener("studio:noted", openForSelection);

/** Tell the inspector to do something to the selected element. */
const act = (change: object) =>
  document.dispatchEvent(new CustomEvent("studio:act", { detail: change }));

/** Show the panel's list of blocks to add below the selected element. */
function focusInsert(): void {
  openForSelection();
  document.dispatchEvent(new CustomEvent("studio:focus-insert"));
}

/** Open a file in the side panel's source editor, at a line. */
function openSource(at: string): void {
  openForSelection();
  document.dispatchEvent(
    new CustomEvent("studio:source", { detail: markFile(at) }),
  );
}

// A file opened from the navigator (a page, a block, a setting): the
// panel opens for it, as the person asked, and stays open.
document.addEventListener("studio:open-file", (event) => {
  openPanel();
  const { file, line } = (event as CustomEvent<{ file: string; line?: number }>)
    .detail;
  document.dispatchEvent(
    new CustomEvent("studio:source", { detail: { file, line: line ?? 0 } }),
  );
});

/** Ask a frame's page to do something once: `enter` selects a component's
 * own root, as a double click would; `edit-text` starts typing; `pick`
 * selects an element; `reload` loads the page again. A page
 * that is loading is asked when it is ready, so it is never lost. */
function tellPage(frame: string, message: ToPage): void {
  const entry = shown.get(frame);
  if (!entry) return;
  if (!entry.ready) {
    entry.pending = message;
    return;
  }
  part<HTMLIFrameElement>(entry.element, "view").contentWindow?.postMessage(
    { studio: true, places: places(), ...message },
    entry.origin,
  );
}
const tellPicked = (message: ToPage): void => {
  if (picked) tellPage(picked.frame, message);
};
/** Type on the page. The keys are text from here on, and not once typing has
 * started: its page may be loading. */
function typeOnPage(): void {
  handTo("elsewhere");
  tellPicked({ type: "edit-text" });
}
/** How many choices were asked for: each has its number, which its page's
 * answer repeats, so only the answer to the latest one counts (hand). */
let asks = 0;
function ask(): number {
  handTo(++asks);
  return asks;
}
const enterPicked = () => tellPicked({ type: "enter", ask: ask() });
document.addEventListener("studio:enter", enterPicked);

/**
 * The menu for the selected element, at a point on screen: edit it in the
 * inspector; for a component's tag, go inside it or open its source; view
 * the element's source; move it (named for where it goes, moves.ts),
 * duplicate it, delete it. A move it cannot make is shown, off, with why.
 *
 * The rule: the menu stays open while its page is loaded again and closes
 * when anything else is selected (pick), so its items always act on the
 * element it was opened on, which is the selection, as the menu bar and the
 * keys do (lib/menu.ts, Drawn, says when that is refused). View and Open
 * source only open a file.
 */
function openContext(x: number, y: number): void {
  if (!picked) return;
  const { at } = picked;
  const inner = picked.inner ?? null;
  // The selected element's own step of the path (the path goes on to what
  // was under the pointer, inside it).
  const name = picked.path.find((step) => step.at === at)?.tag ?? "element";
  const items: (HTMLElement | null)[] = [];
  const item = (
    label: string,
    path: string,
    run: () => void,
    testid: string,
    blocked = "",
  ) => {
    const button = document.createElement("button");
    // Written out here: Bascik scopes a class name written as a literal.
    button.className = "item";
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.dataset.testid = `studio-context-${testid}`;
    button.append(icon(path), label);
    if (blocked) {
      button.disabled = true;
      button.title = blocked;
    }
    button.addEventListener("click", () => {
      context.hidePopover();
      run();
    });
    items.push(button);
  };
  const rule = () => {
    const line = document.createElement("hr");
    line.className = "line";
    items.push(line);
  };
  item(
    words("Edit", "Edit in the inspector"),
    ICONS.edit,
    () => {
      openForSelection();
      document.dispatchEvent(new CustomEvent("studio:focus-inspector"));
    },
    "edit",
  );
  if (picked.texts === "one") {
    item(
      words("Type on the page", "Edit text in place"),
      ICONS.edit,
      typeOnPage,
      "edit-text",
    );
  }
  if (inner) {
    item(
      words(`Edit the parts of ${humanize(name)}`, `Edit inside <${name}>`),
      ICONS.inside,
      enterPicked,
      "inside",
    );
    // The code is a developer's: in simple words it is not offered.
    if (wordsMode() === "advanced") {
      item(
        `Open <${name}>'s source`,
        ICONS.source,
        () => openSource(inner),
        "component-source",
      );
    }
  }
  if (wordsMode() === "advanced") {
    item("View source", ICONS.source, () => openSource(at), "source");
  }
  rule();
  for (const move of movesFor(picked.place)) {
    item(
      move.label,
      ARROW[move.arrow],
      () => act({ op: "step", by: move.by }),
      `move-${move.by < 0 ? "back" : "ahead"}`,
      move.blocked,
    );
  }
  item(
    words("Add a block below", "Add a component after"),
    ICONS.add,
    () => focusInsert(),
    "insert",
  );
  item(
    words("Make a copy", "Duplicate"),
    ICONS.duplicate,
    () => act({ op: "duplicate" }),
    "duplicate",
  );
  item("Delete", ICONS.delete, () => act({ op: "remove" }), "delete");
  context.replaceChildren(...(items as HTMLElement[]));
  context.showPopover();
  // At the pointer, kept inside the window.
  const { width, height } = context.getBoundingClientRect();
  const left = Math.max(4, Math.min(x, innerWidth - width - 4));
  const top = Math.max(4, Math.min(y, innerHeight - height - 4));
  context.style.left = `${left}px`;
  context.style.top = `${top}px`;
  context.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
}
// The arrow keys walk the menu's items.
context.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const buttons = [
    ...context.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
  ];
  const now = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    (now + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
    buttons.length;
  buttons[next]?.focus();
});

/**
 * The selection outline's two colors in a frame, from the studio's tokens
 * (`--pick`, `--pick-edge`, so a theme sets them). The frame takes six-digit
 * hex only and keeps its own otherwise.
 */
const pickColors = (): { fill: string; edge: string } => {
  const root = getComputedStyle(document.documentElement);
  return {
    fill: root.getPropertyValue("--pick").trim(),
    edge: root.getPropertyValue("--pick-edge").trim(),
  };
};

/** Change an element in its source, as its page was drawn, in its turn. The
    selection follows it. Answers with why it was not made, or "", and says so;
    why typed words were not saved is said with them (sayUnsaved). */
const change = (
  { at, version }: Drawn,
  body: { op: string } & Record<string, unknown>,
): Promise<string> =>
  inTurn(async (place) => {
    let problem = "";
    try {
      const response = await sendInPlace(place, "/api/element", {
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
      } else {
        followed({ at, version }, data.at ?? null, data.version);
      }
    } catch {
      problem = NO_ANSWER;
    }
    if (problem === "" || body.op !== "words") answered(place.asked, problem);
    return problem;
  });

/** The person's change to `was` is made: when that is still the selected
 * element, the selection goes to its new place and version, or to none when
 * it is gone. Another one selected meanwhile is read again, which says where
 * the change put it (studio:described). */
function followed(was: Drawn, at: string | null, version: string): void {
  if (!picked) return;
  if (!isPicked(was.at, was.version)) return pick({ ...picked, follows: true });
  if (at === null) return pick(null);
  moveOn(at, version);
  pick({ ...picked, path: [], follows: true });
}

document.addEventListener("studio:changed", (event) => {
  recompare();
  const { from, was, at, version } = (
    event as CustomEvent<{
      from: string;
      was: string;
      at: string | null;
      version: string;
    }>
  ).detail;
  followed({ at: from, version: was }, at, version);
});
document.addEventListener("studio:described", (event) => {
  // The element was selected as `was`; the person's own changes since its
  // page was drawn have put it at `now`.
  const { was, now } = (event as CustomEvent<{ was: Drawn; now: Drawn }>)
    .detail;
  if (!isPicked(was.at, was.version)) return;
  moveOn(now.at, now.version);
  tellSelected();
  remember(true);
});
document.addEventListener("studio:repick", (event) => {
  const at = (event as CustomEvent<{ at: string }>).detail.at;
  if (!picked) return;
  const step = picked.path.find((each) => each.at === at);
  // The path was read from a page that is drawn again since.
  if (!step) return say("change", PAGE_STALE);
  pick({
    ...picked,
    at,
    version: step.version,
    holdsPage: step.holdsPage,
    follows: undefined,
    before: undefined,
  });
});

type Preview = {
  at: string;
  variant: string | null;
  property: string;
  value: string;
};

/** The color being picked and not yet saved, if any: a frame that loads
 * again while it is picked (a reload from an earlier save that lands late)
 * is told it on `ready`, so the color does not drop out mid-pick. */
let previewed: Preview | null = null;

// A color being picked in the inspector is shown in every frame before it
// is saved (in-frame.js `preview` states the rules); null clears it.
document.addEventListener("studio:preview", (event) => {
  previewed = (event as CustomEvent<Preview | null>).detail;
  tell({ type: "preview", ...previewed });
});

// The picked color is being saved: the frames' reload draws it from the
// file, so it is not told again to a frame that loads from here on.
document.addEventListener("studio:preview-saved", () => {
  previewed = null;
});

// A review finding selects its element by its source position: the frame's
// page selects what it shows there and says which, as for a click, so the
// panel reads the element the person sees outlined.
document.addEventListener("studio:select", (event) => {
  const { frame, at } = (event as CustomEvent<{ frame: string; at: string }>)
    .detail;
  if (!shown.has(frame)) {
    say("change", "That frame is no longer on the canvas.");
    return;
  }
  const entry = shown.get(frame)!;
  if (entry.ready && !onPage(entry)) {
    say("change", navigatedNote);
    return;
  }
  select(frame);
  tellPage(frame, { type: "pick", ask: ask(), at });
});

// A frame that slides out from under a still pointer (frames are laid out
// again after one is added) is never told the pointer left it. So when the
// pointer is over the studio itself, no frame has a hover.
document.addEventListener("pointerover", () => tell({ type: "unhover" }));

/** Edit, Click to edit: on, a click in a frame selects; off, pages are used. */
function toggleDesign(): void {
  design = !design;
  tell({ type: "design", on: design });
  if (!design) pick(null);
  publish();
}

/* ---- View as desktop, tablet, phone or all sizes (sizes.ts) ---- */

let viewSize: ViewSize = storedView(localStorage.getItem(VIEW_SIZE_KEY));

/** Show the frames of the view's size; the others are hidden. O(frames). */
function showSizes(): void {
  const entries = [...shown.values()];
  const shownNow = new Set(
    visible(
      entries.map((entry) => entry.frame),
      viewSize,
    ).map((frame) => frame.id),
  );
  for (const { frame, element } of entries) {
    element.hidden = !shownNow.has(frame.id);
  }
  if (selected !== null && !shownNow.has(selected)) {
    select(null);
    pick(null);
  }
  placeFrames();
}

/**
 * View as a size: every page gets a frame at that size (each size, for all
 * sizes) where it has none, then the canvas shows those frames and fits
 * them. A frame that cannot be added (the canvas is full) is said, and the
 * page shows the frames it has.
 */
async function setView(next: ViewSize): Promise<void> {
  viewSize = next;
  localStorage.setItem(VIEW_SIZE_KEY, next);
  publish();
  const all = [...shown.values()].map((entry) => entry.frame);
  for (const { page, route, size } of missing(all, next)) {
    if (shown.size >= maxFrames) {
      say(
        "change",
        `The canvas holds at most ${maxFrames} frames, so some pages show at another size. Remove a frame first.`,
      );
      break;
    }
    const added = await send("PUT", "/api/frame", {
      page,
      ...(route ? { route } : {}),
      ...SIZES[size],
    });
    if (added === null) break;
  }
  showSizes();
  fit();
}

/* ---- Edit, Undo and Redo (src/undo.ts states the rules) ---- */

let history: { undo: string | null; redo: string | null } = {
  undo: null,
  redo: null,
};
function setHistory(next: typeof history): void {
  if (next.undo === history.undo && next.redo === history.redo) return;
  history = next;
  publish();
}

/** When the person last went on with something: chose an element, typed, or
    went to a field to type in it. */
let wentOn = 0;
for (const type of ["input", "pointerdown", "keydown"])
  document.addEventListener(
    type,
    (event) => {
      const goesOn =
        event instanceof KeyboardEvent
          ? event.key === "Tab"
          : type === "input" || (event.target as Element).matches(FIELD);
      if (goesOn) wentOn = performance.now();
    },
    true,
  );

/** What is said while Undo and Redo wait for the changes before them, in order. */
const undosWaiting: string[] = [];

/**
 * Undo or redo a step, in its turn (lib/saved.ts): the last change asked for
 * before it, on a page or in the panel, is the one meant, and those asked for
 * after it wait for its answer. The frames show it through the project's live
 * reload.
 *
 * The selection goes, for its element may be gone. When the person has gone
 * on meanwhile, or asked for something else, it stays, and is read again: a
 * selection is never taken from under their hands.
 *
 * When words asked for before it were not saved, and nothing was saved after
 * them, its key does nothing (undoIsHeld), and the canvas says so. That is
 * known in its turn only: a change before it may still be on its way.
 */
async function undoOrRedo(
  action: "undo" | "redo",
  byKey: boolean,
): Promise<void> {
  // Words being typed on the page are kept first, as Enter would.
  if (typing.size > 0) {
    say("change", "Finish typing (Enter) before you undo.");
    return;
  }
  const waits = `${action === "undo" ? "Undoing" : "Redoing"} as soon as your changes are saved…`;
  const mustWait = inLine() > 0;
  if (mustWait) undosWaiting.push(waits);
  say("undo", undosWaiting[0] ?? "");
  await inTurn(async (place) => {
    if (byKey && undoIsHeld()) {
      if (!mustWait) return hint(undoHeld(action));
      // It was said to wait: before what else the last change came to.
      const came = HINTS.reduce(
        (all, each) => all.replace(each, ""),
        problems.change,
      );
      say("change", `${undoHeld(action)} ${came.trim()}`.trim());
      return;
    }
    let problem = "";
    try {
      const response = await fetchInPlace(place, "/api/undo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = (await response.json()) as {
        error?: string;
        history?: typeof history;
        warnings?: string[];
      };
      if (data.history) setHistory(data.history);
      if (!response.ok)
        problem = data.error ?? `The studio answered ${response.status}.`;
      else {
        problem = data.warnings?.join(" ") ?? "";
        if (isLast(place) && wentOn <= place.asked) pick(null);
        else if (picked) pick({ ...picked, follows: true });
      }
    } catch {
      problem = `The studio's server did not answer, so the last change may not be ${action === "undo" ? "undone" : "made again"}.`;
    }
    // What a change before it, or anything since, came to stays said.
    answered(place.asked, problem);
    // A panel that lists files reads them again.
    document.dispatchEvent(new CustomEvent("studio:undone"));
    void refresh();
  });
  if (mustWait) undosWaiting.shift();
  say("undo", undosWaiting[0] ?? "");
}

/* ---- Insert, New page ---- */

function openNewPage(): void {
  newPageError.textContent = "";
  newPageName.value = "";
  newPage.showModal();
  newPageName.focus();
}
newPageCancel.addEventListener("click", () => newPage.close());
newPageForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = newPageName.value.trim();
  if (title === "") {
    newPageError.textContent = "Give the page a name.";
    return;
  }
  newPageError.textContent = "";
  let made: { page?: string; note?: string; error?: string } = {};
  try {
    const response = await sendChange("/api/new-page", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, from: pageFrame()?.page }),
    });
    made = await response.json();
    if (!response.ok) {
      newPageError.textContent =
        made.error ?? `The studio answered ${response.status}.`;
      return;
    }
  } catch {
    newPageError.textContent =
      "The studio's server did not answer, so the page may not be made.";
    return;
  }
  newPage.close();
  say("change", made.note ?? "");
  // Its frame arrives with the next read of the canvas, at the view's size.
  await refresh();
  if (viewSize !== "all" && viewSize !== "desktop") await setView(viewSize);
  showNew(frameList().find((each) => each.page === made.page));
});

/* ---- The menu bar: what it shows, and what it asks for ---- */

/** True when the inspector can add a block below the selection. */
let insertable = false;
document.addEventListener("studio:insertable", (event) => {
  insertable = (event as CustomEvent<boolean>).detail;
  publish();
});

/** What the selected element is called, in the words the studio speaks. */
const pickedName = ({ at, path }: Pick): string => {
  const tag = path.find((step) => step.at === at)?.tag ?? "element";
  return words(elementName(tag, tag.includes("-")), `<${tag}>`);
};

/** Tell the menu bar what it needs to know (lib/menu.ts, MenuState),
    once per turn of the event loop however often something changed (and
    only after this script has run to its end). */
function publish(): void {
  if (publishing) return;
  publishing = true;
  queueMicrotask(() => {
    publishing = false;
    sendState();
  });
}
function sendState(): void {
  const page = pageFrame();
  const moves = picked ? movesFor(picked.place) : null;
  const state: Partial<MenuState> = {
    undo: history.undo,
    redo: history.redo,
    block:
      picked && moves
        ? {
            moves: [
              { label: moves[0].label, blocked: moves[0].blocked },
              { label: moves[1].label, blocked: moves[1].blocked },
            ],
            name: pickedName(picked),
            texts: picked.texts ?? "none",
            canAddBelow: insertable,
          }
        : null,
    page: page ? words(pageName(page.page), page.page) : null,
    draft:
      page !== null && page !== undefined && page.page.startsWith("drafts/"),
    view: viewSize,
    zoom: view.scale,
    panelOpen,
    clickToEdit: design,
    content,
    reviewing,
    frameSelected: selected !== null,
    pagesOnCanvas: new Set(
      [...shown.values()].map(({ frame }) =>
        JSON.stringify([frame.page, frame.route]),
      ),
    ).size,
  };
  document.dispatchEvent(
    new CustomEvent("studio:menu-state", { detail: state }),
  );
}
document.addEventListener("studio:menu-ask", publish);

/** Zoom by a factor around the canvas's middle. */
const zoomBy = (factor: number) => zoomButton(factor);

const COMMANDS: Record<Command, (byKey: boolean) => void> = {
  undo: (byKey) => void undoOrRedo("undo", byKey),
  redo: (byKey) => void undoOrRedo("redo", byKey),
  duplicate: () => act({ op: "duplicate" }),
  delete: () => act({ op: "remove" }),
  "move-back": () => act({ op: "step", by: -1 }),
  "move-ahead": () => act({ op: "step", by: 1 }),
  "type-text": typeOnPage,
  "click-to-edit": toggleDesign,
  "view-source": () => {
    if (picked) openSource(picked.at);
  },
  "view-desktop": () => void setView("desktop"),
  "view-tablet": () => void setView("tablet"),
  "view-phone": () => void setView("phone"),
  "view-all": () => void setView("all"),
  "zoom-in": () => zoomBy(1.25),
  "zoom-out": () => zoomBy(0.8),
  "zoom-fit": fit,
  "zoom-selection": () => {
    const frame = selectedFrame();
    if (frame) fitOne(frame);
  },
  "zoom-100": () => zoomBy(1 / view.scale),
  panel: togglePanel,
  // The header carries this one out itself.
  "advanced-mode": () => undefined,
  "remove-frame": () => {
    if (selected !== null) void send("DELETE", "/api/frame", { id: selected });
  },
  "new-page": openNewPage,
  "insert-block": () => focusInsert(),
  "check-widths": () => void checkWidths(),
  "copy-page": () => void copyPage(),
  "compare-page": () => void comparePage(),
  articles: openArticles,
  content: openContent,
  "close-others": () => void closeOthers(),
  // The navigator carries these out itself (studio-navigator.ts).
  navigator: () => undefined,
  "all-pages": () => undefined,
};
document.addEventListener("studio:command", (event) => {
  const { command, byKey } = (
    event as CustomEvent<{ command: Command; byKey: boolean }>
  ).detail;
  // First, since a click would not give the key what is kept from it.
  if (byKey && command === "delete" && picked && isKeptFromKey(picked)) {
    hint(PAGE_KEPT);
    return;
  }
  if (
    byKey &&
    (command === "delete" || command === "duplicate") &&
    hand !== "element"
  ) {
    hint(hand === "scripted" ? SCRIPTED : KEY_NOT_USED);
    return;
  }
  COMMANDS[command]?.(byKey);
});

drawView();
publish();
void refresh();
repeatAfterEach(refresh, REFRESH_MS, () => !document.hidden);
