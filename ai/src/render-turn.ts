import { esc } from "@bascik/bascik/html";
/**
 * Message parts as HTML: a live turn as it streams, and a stored message.
 *
 * Text parts go through the renderer, the trust boundary for what a model
 * writes. A tool part is drawn by the app: its `view` returns HTML for the
 * part's state (a progress line, an approval form, a result). Every tool part
 * is wrapped in `<div class="part" data-state="…">`, and a part whose state
 * changes while the reply streams is sent again, so CSS can hide the running
 * version once the finished one follows it:
 *
 *   .part[data-state="running"]:has(~ .part:not([data-state="running"])) { display: none }
 */
import type { Catalog } from "./catalog.ts";
import {
  partsOf,
  type ChatMessage,
  type ComponentPart,
  type AnyTool,
  type ToolPart,
} from "./model.ts";
import {
  createRenderer,
  type ComponentBudget,
  renderComponent,
  renderText,
  type RendererOptions,
} from "./render.ts";
import type { TurnEvent } from "./turn.ts";

export interface TurnRenderOptions extends RendererOptions {
  /** The tools, for the `note` each call is shown as when `view` draws nothing. */
  tools?: readonly AnyTool[];
  /**
   * Draw a tool part in its current state. The result is sent as HTML, so
   * build it with an escaping helper; null or undefined falls back to the
   * tool's `note`.
   */
  view?: (part: ToolPart) => { toString(): string } | string | null | undefined;
}

/**
 * One tool part in its wrapper. A `budget` shared with the message's text
 * parts counts the note's components against the same `maxComponents`.
 */
export function renderToolPart(
  part: ToolPart,
  catalog: Catalog,
  options: TurnRenderOptions = {},
  budget?: ComponentBudget,
): string {
  const drawn = options.view?.(part);
  let inner: string;
  if (drawn !== null && drawn !== undefined) {
    inner = String(drawn);
  } else {
    const note = options.tools
      ?.find((tool) => tool.name === part.name)
      ?.note?.(part.input);
    inner = note ? renderText(note, catalog, options, budget) : "";
  }
  return `<div class="part" data-part="${esc(part.id)}" data-tool="${esc(part.name)}" data-state="${part.state}">${inner}</div>`;
}

/**
 * A stored message. Every part is drawn once, in the state it was stored in.
 * The whole message shares one `maxComponents` budget, so it stays one
 * script output Bascik can render however many components the model wrote.
 */
export function renderMessage(
  message: ChatMessage,
  catalog: Catalog,
  options: TurnRenderOptions = {},
): string {
  const budget: ComponentBudget = { used: 0 };
  const parts = partsOf(message);
  const drawn = parts
    .map((part) =>
      part.type === "file" || part.type === "component"
        ? "" // an attachment is drawn by the thread; a component after the text
        : part.type === "tool"
          ? renderToolPart(part, catalog, options, budget)
          : part.spoken
            ? `<p class="spoken" data-spoken>${esc(part.text)}</p>`
            : renderText(part.text, catalog, options, budget),
    )
    .join("");
  return (
    drawn +
    parts
      .filter((part): part is ComponentPart => part.type === "component")
      .map((part) => renderComponentPart(part, catalog, options, budget))
      .join("")
  );
}

/**
 * A component part the app wrote, through the catalog's rules
 * (`renderComponent`). A part that is not one, as from a store that was
 * edited (no name, or props that are not an object), is drawn as
 * nothing.
 */
export function renderComponentPart(
  part: ComponentPart,
  catalog: Catalog,
  options: RendererOptions = {},
  budget?: ComponentBudget,
): string {
  const props: unknown = part.props;
  if (
    typeof part.name !== "string" ||
    typeof props !== "object" ||
    props === null ||
    Array.isArray(props)
  )
    return "";
  return renderComponent(
    catalog,
    part.name,
    props as ComponentPart["props"],
    options,
    budget,
  );
}

/**
 * A turn as it happens. Every value this yields is complete HTML, so a
 * `data-bascik-stream` script can `yield*` it as is.
 */
export async function* renderTurn(
  events: AsyncIterable<TurnEvent>,
  catalog: Catalog,
  options: TurnRenderOptions = {},
): AsyncGenerator<string, void, undefined> {
  // One budget for the turn's text and tool notes, as `renderMessage` has for
  // the stored message, so the reply shows the same components live and on
  // reload.
  const budget: ComponentBudget = { used: 0 };
  // A tool part is sent again each time its state changes, and every sending
  // stays on the page, so the budget holds every sending still in view. The
  // CSS above hides only a running sending, and only once a part that is not
  // running follows it, so that is the one charge ever given back: a sending
  // that is not running stays charged, whatever is sent after it. In a real
  // turn calls that run side by side are sent running, then each once as it
  // ended; the first ended one hides every running one, so each ended one
  // draws from what the ones before it left, as on reload.
  let shownRunning = 0;
  let renderer = createRenderer(catalog, options, budget);
  /** Components the app showed: drawn after the text, as on reload. */
  const components: ComponentPart[] = [];
  for await (const event of events) {
    if (event.type === "text") {
      const html = renderer.push(event.delta);
      if (html) yield html;
      continue;
    }
    if (event.view) components.push(event.view);
    // A tool call ends the text before it: what follows is a new part.
    const rest = renderer.end();
    renderer = createRenderer(catalog, options, budget);
    const running = event.part.state === "running";
    if (!running) {
      budget.used -= shownRunning;
      shownRunning = 0;
    }
    const before = budget.used;
    const html = renderToolPart(event.part, catalog, options, budget);
    if (running) shownRunning += budget.used - before;
    yield rest + html;
  }
  const rest =
    renderer.end() +
    components
      .map((part) => renderComponentPart(part, catalog, options, budget))
      .join("");
  if (rest) yield rest;
}
