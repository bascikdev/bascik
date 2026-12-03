/**
 * Reads one opening tag from model output. A tag survives only when its name
 * is in the catalog, and only the props its component declares are kept, as
 * escaped `data-bascik-prop-*` values. Anything else means the `<` is text.
 */
import { esc } from "@bascik/bascik/html";
import type { Catalog, CatalogEntry } from "../catalog.ts";
import type { OpenTag } from "./types.ts";

/** A tag is not all here yet: wait for more of the stream. */
export const WAIT = Symbol("wait");

const NAME = /<([a-z][a-z0-9-]*)/y;
const ATTRIBUTE = /[A-Za-z_][-\w:.]*/y;
const BARE_VALUE = /[^\s>]+/y;

function skipSpace(source: string, at: number): number {
  while (at < source.length && /\s/.test(source[at]!)) at++;
  return at;
}

/** Values the app gives a tag's app props, by prop name. Never from the model. */
export type AppPropValues = Readonly<Record<string, string>>;

/**
 * What the app gives one tag, from the props the model wrote for it: values
 * for its app props, or null to drop the tag (`RendererOptions.resolve`).
 */
export type TagResolver = (
  entry: CatalogEntry,
  props: Readonly<Record<string, string>>,
) => AppPropValues | null;

/** The props the model wrote, declared ones only, as a plain object. */
function writtenProps(
  entry: CatalogEntry,
  props: Map<string, string>,
): Record<string, string> {
  const written: Record<string, string> = Object.create(null);
  for (const prop of entry.props) {
    const value = props.get(prop);
    if (value !== undefined) written[prop] = value;
  }
  return written;
}

export function openTagHtml(
  entry: CatalogEntry,
  props: Map<string, string>,
  appValues: AppPropValues,
): string {
  let tag = `<${entry.name}`;
  for (const prop of entry.props) {
    const value = props.get(prop);
    if (value !== undefined) {
      tag += ` data-bascik-prop-${prop}="${esc(value)}"`;
    }
  }
  // An app prop is not in `entry.props`, so a value the model wrote for one
  // was dropped above; only the app's own value is set.
  for (const prop of entry.appProps ?? []) {
    const value = Object.hasOwn(appValues, prop) ? appValues[prop] : undefined;
    if (value !== undefined) {
      tag += ` data-bascik-prop-${prop}="${esc(value)}"`;
    }
  }
  return `${tag}>`;
}

/**
 * Parse the opening tag at the start of `source`, which begins with `<`.
 * Null means this is not a catalog tag and the `<` is text.
 */
export function parseOpenTag(
  catalog: Catalog,
  source: string,
  app: AppPropValues | TagResolver = {},
): OpenTag | typeof WAIT | null {
  /** The tag as it is sent, or dropped when the app's resolver says so. */
  const finish = (
    entry: CatalogEntry,
    props: Map<string, string>,
    selfClosed: boolean,
    end: number,
  ): OpenTag => {
    const values =
      typeof app === "function" ? app(entry, writtenProps(entry, props)) : app;
    if (values === null) {
      return { entry, html: "", selfClosed, end, dropped: true };
    }
    return { entry, html: openTagHtml(entry, props, values), selfClosed, end };
  };
  NAME.lastIndex = 0;
  const named = NAME.exec(source);
  if (!named) return null;
  let position = NAME.lastIndex;
  if (position >= source.length) return WAIT;
  const entry = catalog.get(named[1]!);
  if (!entry || !/[\s/>]/.test(source[position]!)) return null;

  const props = new Map<string, string>();
  for (;;) {
    position = skipSpace(source, position);
    if (position >= source.length) return WAIT;
    if (source[position] === ">") {
      return finish(entry, props, false, position + 1);
    }
    if (source[position] === "/") {
      if (position + 1 >= source.length) return WAIT;
      if (source[position + 1] !== ">") return null;
      return finish(entry, props, true, position + 2);
    }
    ATTRIBUTE.lastIndex = position;
    const attribute = ATTRIBUTE.exec(source);
    if (!attribute) return null;
    position = skipSpace(source, ATTRIBUTE.lastIndex);
    if (position >= source.length) return WAIT;
    let value = "";
    if (source[position] === "=") {
      position = skipSpace(source, position + 1);
      if (position >= source.length) return WAIT;
      const quote = source[position]!;
      if (quote === '"' || quote === "'") {
        const close = source.indexOf(quote, position + 1);
        if (close < 0) return WAIT;
        value = source.slice(position + 1, close);
        position = close + 1;
      } else {
        BARE_VALUE.lastIndex = position;
        const bare = BARE_VALUE.exec(source);
        if (!bare) return null;
        if (BARE_VALUE.lastIndex >= source.length) return WAIT;
        value = bare[0];
        position = BARE_VALUE.lastIndex;
      }
    }
    props.set(attribute[0].toLowerCase(), value);
  }
}
