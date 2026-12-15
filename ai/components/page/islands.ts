/*
 * Fragments under a strict Content-Security-Policy. A page that fetches
 * rendered HTML (a reply, a task's result) and puts it in place gets markup
 * whose scripts never run: a `script-src` without `'unsafe-inline'` refuses
 * them, and `innerHTML` never runs a script anyway. So components used
 * through fragments are inert markup, with their props as data attributes,
 * and the page brings them to life from its own script: it registers an
 * island (a selector and a setup function) once, and every matching element
 * gets its setup, now and whenever one is added later.
 *
 * import { placeFragment, registerIsland } from "@/components/page/islands.ts";
 * import { FRAME_VIEW, setupFrameView } from "@/components/catalog/frame-view/frames.ts";
 * registerIsland(FRAME_VIEW, setupFrameView);
 * placeFragment(thread, await (await fetch("/fragment/entry?id=7")).text());
 */

/** Sets up one element an island's selector matched. Called once per element. */
export type IslandSetup = (element: HTMLElement) => void;

interface Island {
  selector: string;
  setup: IslandSetup;
  seen: WeakSet<Element>;
}

interface Islands {
  list: Island[];
  observer: MutationObserver | null;
}

/** One registry per page, whichever copy of this module set it up. */
const ISLANDS = Symbol.for("@bascik/ai:islands");

function islands(): Islands {
  const scope = window as unknown as Record<symbol, Islands | undefined>;
  return (scope[ISLANDS] ??= { list: [], observer: null });
}

function run(island: Island, root: ParentNode): void {
  const found: Element[] = [];
  if (root instanceof Element && root.matches(island.selector))
    found.push(root);
  found.push(...root.querySelectorAll(island.selector));
  for (const element of found) {
    if (!(element instanceof HTMLElement) || island.seen.has(element)) continue;
    island.seen.add(element);
    try {
      island.setup(element);
    } catch (error) {
      // One island that fails leaves the others, and the page, working.
      console.error(`bascik: the island for ${island.selector} failed`, error);
    }
  }
}

/** Run every island on what was added under `root`. */
export function hydrate(root: ParentNode = document): void {
  for (const island of islands().list) run(island, root);
}

/**
 * Run `setup` for every element that matches `selector`: each one on the page
 * now, and each one added later, by any means (`placeFragment`, a stream,
 * your own code). An element is set up once per island, however often it is
 * seen. Returns a function that stops setting up new ones.
 */
export function registerIsland(
  selector: string,
  setup: IslandSetup,
): () => void {
  // Throws now, on a selector that is not one, rather than on every change.
  document.createDocumentFragment().querySelector(selector);
  const page = islands();
  const island: Island = { selector, setup, seen: new WeakSet() };
  page.list.push(island);
  if (!page.observer) {
    page.observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element) hydrate(node);
        }
      }
    });
    page.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }
  run(island, document);
  return () => {
    const at = page.list.indexOf(island);
    if (at >= 0) page.list.splice(at, 1);
    if (!page.list.length) {
      page.observer?.disconnect();
      page.observer = null;
    }
  };
}

/** Script types that are data, not code: kept in a fragment. */
const DATA_SCRIPTS = new Set(["application/json", "application/ld+json"]);

/**
 * Elements a fragment never keeps: they load another document or plugin
 * (`object`, `embed`, `frame`), or change the page itself rather than their
 * place in it (`base` retargets every relative URL on the page, including
 * the chat's forms; `meta` can refresh it to another address).
 */
const DROPPED = "object, embed, applet, frame, frameset, portal, base, meta";

/** Attributes that hold a URL the browser may load or navigate to. */
const URL_ATTRIBUTES = new Set([
  "href",
  "xlink:href",
  "src",
  "action",
  "formaction",
  "data",
  "poster",
  "background",
  "ping",
  "codebase",
  "cite",
]);

/** SVG animation elements, which can set any attribute, a link's `href` among them. */
const ANIMATIONS =
  "set, animate, animateMotion, animateTransform, animateColor";

/** Attributes that only ever load an image, where a `data:image/` URL is safe. */
const IMAGE_ATTRIBUTES = new Set(["src", "poster", "background"]);

/** Elements whose `src` loads only an image (or a video's frames). */
const IMAGE_ELEMENTS = new Set(["img", "input", "video", "image", "source"]);

/**
 * True when a URL could run script, read as the browser's URL parser reads
 * it, which drops tabs and newlines anywhere and leading and trailing control
 * characters and spaces (`java&#9;script:`, `&#1;javascript:`): any
 * `javascript:` or `vbscript:` URL, and a `data:` URL unless it is an image
 * that an image element's image attribute loads. Without the attribute and
 * element, every `data:` URL counts.
 */
export function runsScript(
  url: string,
  attribute?: string,
  element?: string,
): boolean {
  const read = url
    .replace(/[\t\n\r]/g, "")
    .replace(/^[\u0000-\u0020]+/, "")
    .toLowerCase();
  if (read.startsWith("javascript:") || read.startsWith("vbscript:"))
    return true;
  if (!read.startsWith("data:")) return false;
  // An image element never runs script from what it loads, even SVG, so
  // any `data:image/` URL is safe in its image attribute.
  return !(
    read.startsWith("data:image/") &&
    attribute !== undefined &&
    IMAGE_ATTRIBUTES.has(attribute) &&
    element !== undefined &&
    IMAGE_ELEMENTS.has(element)
  );
}

/**
 * A frame a fragment may keep: one sandboxed without `allow-same-origin`,
 * as the `sandbox` fence renders, which cannot reach the page. Any other can
 * (a `srcdoc` or a same-origin `src` shares the page's origin), so it goes.
 */
function isolatedFrame(frame: Element): boolean {
  const sandbox = frame.getAttribute("sandbox");
  if (sandbox === null) return false;
  return !sandbox.toLowerCase().split(/\s+/).includes("allow-same-origin");
}

/**
 * Remove what could run, or change the page, from a parsed fragment:
 * scripts (JSON data blocks stay), event handler attributes, `javascript:`,
 * `vbscript:` and non-image `data:` URLs however they are spelled, frames that could reach the page, plugins
 * (`object`, `embed`), `base` and `meta`, and SVG animations that set a URL.
 * Template contents are cleaned too, since a setup may clone them.
 */
export function inert(root: ParentNode): void {
  for (const script of root.querySelectorAll("script")) {
    const type = (script.getAttribute("type") ?? "").trim().toLowerCase();
    if (!DATA_SCRIPTS.has(type)) script.remove();
  }
  for (const element of root.querySelectorAll(DROPPED)) element.remove();
  for (const frame of root.querySelectorAll("iframe")) {
    if (!isolatedFrame(frame)) frame.remove();
  }
  for (const animation of root.querySelectorAll(ANIMATIONS)) {
    const target = (animation.getAttribute("attributeName") ?? "")
      .trim()
      .toLowerCase();
    if (URL_ATTRIBUTES.has(target)) animation.remove();
  }
  for (const element of root.querySelectorAll("*")) {
    for (const { name, value } of [...element.attributes]) {
      const lower = name.toLowerCase();
      if (lower.startsWith("on")) element.removeAttribute(name);
      else if (
        URL_ATTRIBUTES.has(lower) &&
        runsScript(value, lower, element.localName.toLowerCase())
      ) {
        element.removeAttribute(name);
      }
    }
  }
  for (const template of root.querySelectorAll("template")) {
    inert(template.content);
  }
}

export interface PlaceOptions {
  /** `append` (the default) adds after what the target holds; `replace` takes its place. */
  mode?: "append" | "replace";
  /**
   * The page's CSP nonce for styles, when its `style-src` allows inline
   * styles by nonce: each moved `<style>` gets it.
   */
  styleNonce?: string;
}

/** A style already on the page, by its text, so a component's CSS is added once. */
const sameStyle = (style: HTMLStyleElement): boolean => {
  const text = style.textContent ?? "";
  for (const other of document.head.querySelectorAll("style")) {
    if (other.textContent === text) return true;
  }
  return false;
};

/**
 * Put rendered HTML in place under a strict CSP: parse it without running
 * anything, drop its scripts (`inert`), move its component styles to
 * `<head>` (each once), put its nodes in `target`, and run the registered
 * islands on them. Returns the nodes placed.
 */
export function placeFragment(
  target: Element,
  html: string,
  options: PlaceOptions = {},
): Node[] {
  const parsed = new DOMParser().parseFromString(
    `<!doctype html><body>${html}`,
    "text/html",
  );
  const body = parsed.body;
  // Styles the parser put in <head> (a fragment that starts with one) and
  // those in the body alike.
  const styles = [
    ...parsed.head.querySelectorAll("style"),
    ...body.querySelectorAll("style"),
  ];
  inert(body);
  for (const style of styles) {
    style.remove();
    if (sameStyle(style)) continue;
    const moved = document.createElement("style");
    moved.textContent = style.textContent;
    if (options.styleNonce) moved.nonce = options.styleNonce;
    document.head.append(moved);
  }
  const nodes = [...body.childNodes].map((node) =>
    document.importNode(node, true),
  );
  if (options.mode === "replace") target.replaceChildren(...nodes);
  else target.append(...nodes);
  // The observer would see them too, a little later: running them now means
  // a caller can use the islands as soon as this returns.
  for (const node of nodes) if (node instanceof Element) hydrate(node);
  return nodes;
}
