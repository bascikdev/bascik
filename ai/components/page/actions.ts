/*
 * Host actions: a catalog component asks the page to do something, with no
 * script of its own. An element marked `data-bascik-action="open-map"` sends,
 * when it is clicked, a `bascik:action` event on `document` with the action's
 * name, the element's data props (its `data-*` attributes, which the component
 * binds from its declared props) and the component it is in. The page decides
 * what happens; the model can only write a component whose actions the app
 * listed (`RendererOptions.actions`), so a name that reaches the page is one
 * the app handles.
 *
 * import { listenForActions } from "@/components/page/actions.ts";
 * listenForActions();
 * document.addEventListener("bascik:action", (event) => { ... });
 */

/** The event a host action is sent as, on `document`. */
export const ACTION_EVENT = "bascik:action";
/** The attribute that names an element's action. */
export const ACTION_ATTRIBUTE = "data-bascik-action";

export interface ActionDetail {
  /** The action's name, as the component's markup gives it. */
  name: string;
  /** The element's data props, by name without `data-`: `{ map: "atlas" }`. */
  props: Record<string, string>;
  /** The component it is in, from its root's `data-testid`; "" when none is found. */
  component: string;
}

const ACTION_NAME = /^[a-z][a-z0-9-]*$/;
const PROP_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * An element's data props: every `data-*` attribute but `data-testid` and
 * Bascik's own `data-bascik-*`, by the name after `data-`.
 */
export function actionProps(
  attributes: Iterable<{ name: string; value: string }>,
): Record<string, string> {
  const props: Record<string, string> = {};
  for (const { name, value } of attributes) {
    if (!name.startsWith("data-")) continue;
    const prop = name.slice("data-".length);
    if (!PROP_NAME.test(prop) || prop === "testid") continue;
    if (prop.startsWith("bascik-")) continue;
    props[prop] = value;
  }
  return props;
}

/**
 * The component an action element is in, from the test ids the house rules
 * put on a component's root (`<name>`) and its parts (`<name>-<part>`):
 * nearest first, starting with the element's own. The first id that the
 * element's own id extends (`map-card` for `map-card-open`) is the root; an
 * element with no id of its own is in the nearest component that has one.
 */
export function componentOf(testIds: readonly (string | undefined)[]): string {
  const [own, ...above] = testIds;
  if (own) {
    for (const id of above) if (id && own.startsWith(`${id}-`)) return id;
    return own;
  }
  return above.find((id) => id) ?? "";
}

/** What a click on `element` (or inside it) sends, or null when it is no action. */
export function actionFor(target: EventTarget | null): {
  element: HTMLElement;
  detail: ActionDetail;
} | null {
  if (!(target instanceof Element)) return null;
  const element = target.closest<HTMLElement>(`[${ACTION_ATTRIBUTE}]`);
  const name = element?.getAttribute(ACTION_ATTRIBUTE) ?? "";
  if (!element || !ACTION_NAME.test(name)) return null;
  // A disabled button is no action, as it is no click.
  if (element.matches(":disabled")) return null;
  const testIds: (string | undefined)[] = [];
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.parentElement
  ) {
    testIds.push(node.dataset.testid);
  }
  return {
    element,
    detail: {
      name,
      props: actionProps(element.attributes),
      component: componentOf(testIds),
    },
  };
}

const LISTENING = Symbol.for("@bascik/ai:actions");

/**
 * Send every click on an action element as a `bascik:action` event on
 * `document`, now and for elements added later. A listener that calls
 * `preventDefault()` on it stops the click's own default too (a link, a
 * submit button). Safe to call more than once: one listener per document.
 * Returns a function that stops listening.
 */
export function listenForActions(root: Document = document): () => void {
  const scope = root as unknown as Record<symbol, (() => void) | undefined>;
  const running = scope[LISTENING];
  if (running) return running;
  const onClick = (event: MouseEvent): void => {
    const found = actionFor(event.target);
    if (!found) return;
    const sent = new CustomEvent<ActionDetail>(ACTION_EVENT, {
      detail: found.detail,
      cancelable: true,
    });
    if (!root.dispatchEvent(sent)) event.preventDefault();
  };
  root.addEventListener("click", onClick);
  const stop = (): void => {
    root.removeEventListener("click", onClick);
    delete scope[LISTENING];
  };
  scope[LISTENING] = stop;
  return stop;
}
