/*
 * frame-view in the browser: the card becomes a frame when the reader asks,
 * at most a few frames are live on the page at once, and the address the
 * frame loads is only ever the one the app resolved (`RendererOptions.frames`).
 *
 * The component's markup is inert: its props travel as data attributes, and
 * this module finds everything by data attribute, so it also works on a
 * frame-view that arrived in a fetched fragment, where no script runs. Its
 * own script calls `setupFrameView`; a page that places fragments registers
 * it as an island (`registerIsland(FRAME_VIEW, setupFrameView)`).
 */

/** Every frame-view root carries this. */
export const FRAME_VIEW = "[data-frame-view]";
const SLOT = "[data-frame-slot]";
const LOAD = "[data-frame-load]";
const TITLE = "[data-frame-title]";

/** How many frames are live on the page at once unless `<html data-frame-view-limit>` says otherwise. */
export const FRAME_LIMIT = 3;

/**
 * Least recently loaded first: adding one past the limit gives back the ones
 * to put back to their cards.
 */
export class FrameSlots<T> {
  readonly #live: T[] = [];
  readonly limit: number;
  constructor(limit: number = FRAME_LIMIT) {
    this.limit = limit;
  }
  /** Mark `item` live; returns the items that no longer fit, oldest first. */
  add(item: T): T[] {
    this.remove(item);
    this.#live.push(item);
    const over = Math.max(0, this.#live.length - Math.max(1, this.limit));
    return this.#live.splice(0, over);
  }
  remove(item: T): void {
    const at = this.#live.indexOf(item);
    if (at >= 0) this.#live.splice(at, 1);
  }
  get size(): number {
    return this.#live.length;
  }
}

/**
 * The address a frame may load: http, https, or a path on this site. Anything
 * else (a `javascript:` or `data:` URL, a value that does not parse) is null.
 * The app resolved it, so this is a second check, not the first.
 */
export function frameSource(
  value: string | undefined,
  base: string,
): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return null;
  }
  return url.protocol === "https:" || url.protocol === "http:"
    ? url.href
    : null;
}

/** A height in CSS pixels from the app's `height`, kept to a sane range. */
export function frameHeight(value: string | undefined, fallback = 360): number {
  const number = Number(value);
  return Number.isFinite(number) && number >= 80 && number <= 4000
    ? Math.round(number)
    : fallback;
}

/** The limit a page sets, or the default. */
export function frameLimit(value: string | undefined): number {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 50
    ? number
    : FRAME_LIMIT;
}

interface Card {
  root: HTMLElement;
  frame: HTMLIFrameElement | null;
  load: HTMLButtonElement;
}

interface PageFrames {
  slots: FrameSlots<Card>;
  seen: WeakSet<Element>;
}

/**
 * One record per page, whichever copy of this module set it up: a page can
 * hold this module bundled into several scripts.
 */
const PAGE = Symbol.for("@bascik/ai:frame-view");

function pageFrames(): PageFrames {
  const scope = window as unknown as Record<symbol, PageFrames | undefined>;
  return (scope[PAGE] ??= {
    slots: new FrameSlots<Card>(
      frameLimit(document.documentElement.dataset.frameViewLimit),
    ),
    seen: new WeakSet(),
  });
}

function unload(card: Card): void {
  pageFrames().slots.remove(card);
  card.frame?.remove();
  card.frame = null;
  const slot = card.root.querySelector<HTMLElement>(SLOT);
  if (slot) slot.hidden = true;
  card.load.hidden = false;
  delete card.root.dataset.frameLive;
}

function load(card: Card): void {
  if (card.frame) return;
  const { dataset } = card.root;
  const src = frameSource(dataset.src, location.href);
  const slot = card.root.querySelector<HTMLElement>(SLOT);
  if (!src || !slot) return;
  for (const old of pageFrames().slots.add(card)) unload(old);
  const frame = document.createElement("iframe");
  frame.src = src;
  frame.title =
    card.root.querySelector(TITLE)?.textContent?.trim() ||
    dataset.name ||
    "Embedded page";
  frame.referrerPolicy = "no-referrer";
  frame.loading = "lazy";
  frame.height = String(frameHeight(dataset.height));
  frame.setAttribute("data-testid", "frame-view-frame");
  if (dataset.allow) frame.allow = dataset.allow;
  // Unset means the strictest sandbox; the app widens it per frame.
  frame.setAttribute("sandbox", dataset.sandbox ?? "");
  slot.replaceChildren(frame);
  slot.hidden = false;
  card.load.hidden = true;
  card.root.dataset.frameLive = "";
  card.root.dispatchEvent(
    new CustomEvent("bascik:frame-load", {
      bubbles: true,
      detail: { name: dataset.name ?? "", frame },
    }),
  );
}

/**
 * Bring one frame-view to life: a button that loads its frame, or the frame
 * at once when the app marked it `eager`. Safe to call twice.
 */
export function setupFrameView(root: Element): void {
  if (!(root instanceof HTMLElement)) return;
  const page = pageFrames();
  if (page.seen.has(root)) return;
  page.seen.add(root);
  const button = root.querySelector<HTMLButtonElement>(LOAD);
  if (!button || !frameSource(root.dataset.src, location.href)) return;
  const card: Card = { root, frame: null, load: button };
  button.hidden = false;
  button.addEventListener("click", () => load(card));
  if (root.dataset.eager !== undefined && root.dataset.eager !== "") load(card);
}
