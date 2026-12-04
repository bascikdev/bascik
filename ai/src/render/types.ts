/**
 * The types the streaming renderer is built from: the renderer itself, its
 * options and component budget, and the opening tag the tag reader hands to
 * the renderer.
 */
import type { CatalogEntry } from "../catalog.ts";
import type { CatalogFilter } from "../catalog-filter.ts";

export interface OpenTag {
  entry: CatalogEntry;
  /** The opening tag as Bascik will read it. */
  html: string;
  selfClosed: boolean;
  /** Index just past the tag in the source. */
  end: number;
  /**
   * The app's resolver returned null for it: the element and everything in
   * it are left out, with no note (`RendererOptions.resolve`).
   */
  dropped?: boolean;
}

export interface Renderer {
  /** Add a slice of model output; returns the HTML that is now complete (possibly ""). */
  push(delta: string): string;
  /** The stream is over: returns what was still waiting, rendered as it stands. */
  end(): string;
}

/**
 * Draws the content of a finished code fence. It is given the model's own
 * text, which is untrusted, and returns HTML that is sent as is: the function
 * is responsible for what it returns. Null (or a throw) means the content
 * could not be drawn, and the fence is shown as code.
 */
export type FenceRenderer = (source: string) => string | null;

/**
 * The app's say on one component tag the model wrote. It gets the props the
 * model wrote (declared props only, as written, before escaping) and returns
 * values for the component's app props, which the model can never write:
 * an iframe's address, a signed URL, where a form posts. Null drops the tag
 * and everything inside it; a throw counts as null. A returned key that is
 * not one of the component's app props is ignored.
 */
export type PropResolver = (
  props: Readonly<Record<string, string>>,
) => Readonly<Record<string, string>> | null | undefined;

/**
 * One page a `frame-view` may show, registered by the app under a name. The
 * model writes only the name; everything here is the app's.
 */
export interface FrameOptions {
  /**
   * The address to load: a fixed one, or one made from the props the model
   * wrote on the tag (`name`, `title`, and any prop your copy of
   * `frame-view` adds). Null or "" drops the tag.
   */
  src:
    | string
    | ((props: Readonly<Record<string, string>>) => string | null | undefined);
  /** The frame's `allow` (permissions policy), such as `"autoplay"`. Default none. */
  allow?: string;
  /**
   * The frame's `sandbox` tokens. Default `"allow-scripts"`: the page runs
   * its script with an opaque origin, so it cannot reach the chat page, its
   * cookies or its storage. `""` is the strictest. Add `allow-same-origin`
   * only for a page on another origin that needs its own (its storage, or a
   * frame channel, which needs a real origin): a same-origin page given both
   * tokens can lift its own sandbox and script the chat page.
   */
  sandbox?: string;
  /** The frame's height in CSS pixels, 80 to 4000. Default 360. */
  height?: number;
  /** Load at once, not when the reader asks (still within the page's frame limit). Default false. */
  eager?: boolean;
  /** What the model is told the frame shows, in the catalog prompt. */
  description?: string;
}

/**
 * The sandbox a frame gets when its registration names none: scripts, with
 * an opaque origin and nothing else.
 */
export const DEFAULT_FRAME_SANDBOX = "allow-scripts";

/**
 * `only` and `except` (from `CatalogFilter`) narrow the catalog for one
 * audience: a component they leave out is shown as text, as a tag that is
 * not in the catalog is. Give `catalogPrompt` the same two.
 */
export interface RendererOptions extends CatalogFilter {
  /**
   * The host actions the page handles (`data-bascik-action`, sent to the
   * page as a `bascik:action` event by `components/page/actions.ts`). A
   * component whose markup names an action not listed here is dropped, and
   * so is a tag whose action prop names one. Unset lists none.
   */
  actions?: readonly string[];
  /**
   * The pages `frame-view` may show, by name. A `frame-view` whose name is
   * not here renders nothing, and the address, permissions, sandbox and
   * height of one that is come from here, never from the model. Unset
   * registers none, so every `frame-view` renders nothing.
   */
  frames?: Readonly<Record<string, FrameOptions>>;
  /**
   * Props the app resolves, by component name. The renderer calls a
   * component's resolver for every tag of it that survives the catalog's
   * rules and sets what it returns as app props (see `PropResolver`). A
   * component's app props are those bound to a form's `action` or a
   * button's `formaction`, and those its file lists in an `@app-props`
   * comment. `sendTo` is one such value, given to every form.
   */
  resolve?: Readonly<Record<string, PropResolver>>;
  /**
   * Where the catalog's forms post the reader's answer (an ask-button, a
   * choice-form, an input-form, a choice-pair, a swipe-deck), for a chat
   * whose send route is not `/api/send`. The renderer sets it on every
   * component with a `send-to` app prop; the model never sees or writes it.
   * Unset, the forms post to `/api/send`.
   */
  sendTo?: string;
  /** Names from `SAFE_ELEMENTS` to pass through, for example the table elements. */
  elements?: readonly string[];
  /**
   * Code fences that are drawn instead of shown, by the language named on the
   * opening line: `{ mermaid: mermaidFence() }` turns a ```mermaid fence into
   * a diagram. Such a fence is held back until it closes.
   */
  fences?: Readonly<Record<string, FenceRenderer>>;
  /**
   * The most components one reply may hold (default 300), counted across the
   * whole message, top-level and nested alike. Bascik refuses a script output
   * that expands to more than its own budget, which would lose the whole
   * reply (and, for a stored reply, every message after it on each load), so
   * the renderer stops adding components here and says how many it left out.
   */
  maxComponents?: number;
}

/**
 * How many components renderers have used so far. Renderers given the same
 * budget share `maxComponents`, as the text parts of one message do.
 */
export interface ComponentBudget {
  used: number;
}
