/**
 * The catalog: the components a model is allowed to write.
 *
 * A Bascik component file already says everything a model needs: its tag name
 * (the file name), what it is for (the `@bascik` comment), its props
 * (`data-bascik-prop-*` receivers and `data-bascik-attr-*` bindings) and
 * whether it takes content (`data-bascik-slot`). So the catalog is read from
 * the component folder; there is no second schema to keep in sync.
 */
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { filterCatalog, type CatalogFilter } from "./catalog-filter.ts";

export { filterCatalog, type CatalogFilter } from "./catalog-filter.ts";

export interface CatalogEntry {
  /** The tag name, for example `book-card`. */
  name: string;
  /** The component's `@bascik` comment: what it is for and when to use it. */
  description: string;
  /** Prop names, in the order the component file first mentions them. */
  props: string[];
  /** True when the component has a default slot, so the tag may hold content. */
  slot: boolean;
  /**
   * Props the app sets and the model never sees or writes: any prop bound to
   * a form's `action` or a button's `formaction`, because where a form posts
   * is the app's to say, and any prop the file names in an `@app-props`
   * comment (`<!-- @app-props src allow -->`), such as an iframe's address.
   * The renderer fills them from its options (`RendererOptions.resolve`, and
   * `RendererOptions.sendTo` for `send-to`).
   */
  appProps?: string[];
  /**
   * The host actions the component's markup names (`data-bascik-action="name"`
   * on an element). The renderer passes the component only when the app
   * lists every one of them in `RendererOptions.actions`.
   */
  actions?: string[];
  /**
   * Props bound to an element's action name
   * (`data-bascik-attr-data-bascik-action="prop"`): a value the model writes
   * for one must be an action the app lists, or the tag is dropped.
   */
  actionProps?: string[];
}

export type Catalog = ReadonlyMap<string, CatalogEntry>;

const TAG_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;
const DESCRIPTION = /^\s*@bascik\b/;
/** A host action named in the markup, not inside a binding's name. */
const ACTION_USE =
  /(?<![\w-])data-bascik-action\s*=\s*["']([a-z][a-z0-9-]*)["']/g;
/** A prop bound to an element's action name. */
const ACTION_PROP_USE =
  /\bdata-bascik-attr-data-bascik-action\s*=\s*["']([a-z][a-z0-9-]*)["']/g;
/** `<!-- @app-props src allow -->`: props only the app sets. */
const APP_PROPS_COMMENT = /^\s*@app-props\s/;
const PROP_NAME = /^[a-z][a-z0-9-]*$/;
/** A prop bound to where a form posts: `data-bascik-attr-formaction="send-to"`. */
const APP_PROP_USE =
  /\bdata-bascik-attr-(?:form)?action\s*=\s*["']([a-z][a-z0-9-]*)["']/g;
const PROP_USE =
  /\bdata-bascik-prop-([a-z][a-z0-9-]*)|\bdata-bascik-attr-[a-z][a-z0-9-]*\s*=\s*["']([a-z][a-z0-9-]*)["']/g;

/**
 * Split a component's source into its comments and the markup around them,
 * with one forward scan (a regular expression over `<!-- ... -->` is quadratic
 * on a file with many unclosed `<!--`).
 */
function splitComments(source: string): { comments: string[]; markup: string } {
  const comments: string[] = [];
  let markup = "";
  let at = 0;
  for (;;) {
    const open = source.indexOf("<!--", at);
    if (open < 0) break;
    const close = source.indexOf("-->", open + 4);
    if (close < 0) break;
    markup += source.slice(at, open);
    comments.push(source.slice(open + 4, close));
    at = close + 3;
  }
  return { comments, markup: markup + source.slice(at) };
}

/** Describe one component from its file name and source text. */
export function describeComponent(
  fileName: string,
  source: string,
): CatalogEntry | null {
  const name = basename(fileName, ".html");
  if (!TAG_NAME.test(name)) return null;
  // Props are read from the markup only: a mention inside the description or
  // any other comment is prose, not a receiver.
  const { comments, markup } = splitComments(source);
  const description = (
    comments.find((comment) => DESCRIPTION.test(comment)) ?? ""
  )
    .replace(DESCRIPTION, "")
    .replace(/\s+/g, " ")
    .trim();
  const appProps: string[] = [];
  for (const match of markup.matchAll(APP_PROP_USE)) {
    if (!appProps.includes(match[1]!)) appProps.push(match[1]!);
  }
  for (const comment of comments) {
    if (!APP_PROPS_COMMENT.test(comment)) continue;
    for (const prop of comment.replace(APP_PROPS_COMMENT, "").split(/\s+/)) {
      if (PROP_NAME.test(prop) && !appProps.includes(prop)) appProps.push(prop);
    }
  }
  const props: string[] = [];
  for (const match of markup.matchAll(PROP_USE)) {
    const prop = match[1] ?? match[2];
    if (prop && !props.includes(prop) && !appProps.includes(prop)) {
      props.push(prop);
    }
  }
  const actions = [
    ...new Set([...markup.matchAll(ACTION_USE)].map((match) => match[1]!)),
  ];
  const actionProps = [
    ...new Set([...markup.matchAll(ACTION_PROP_USE)].map((match) => match[1]!)),
  ].filter((prop) => props.includes(prop));
  return {
    name,
    description,
    props,
    slot: /\bdata-bascik-slot(?![-\w])/.test(markup),
    ...(appProps.length ? { appProps } : {}),
    ...(actions.length ? { actions } : {}),
    ...(actionProps.length ? { actionProps } : {}),
  };
}

/**
 * Read every component in a folder (`<name>.html` or `<name>/<name>.html`),
 * or in several folders: for example the catalog a package brought, and the
 * project's own. Point it at folders that hold only the components a model
 * may write. A later folder's component replaces an earlier one of the same
 * name.
 */
export async function readCatalog(
  directories: string | readonly string[],
): Promise<Catalog> {
  const catalog = new Map<string, CatalogEntry>();
  for (const directory of [directories].flat()) {
    for (const [name, entry] of await readFolder(directory)) {
      catalog.set(name, entry);
    }
  }
  return catalog;
}

async function readFolder(directory: string): Promise<Catalog> {
  const catalog = new Map<string, CatalogEntry>();
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const file = entry.isDirectory()
      ? join(directory, entry.name, `${entry.name}.html`)
      : entry.name.endsWith(".html")
        ? join(directory, entry.name)
        : null;
    if (!file) continue;
    let source: string;
    try {
      source = await readFile(file, "utf8");
    } catch {
      continue;
    }
    const described = describeComponent(file, source);
    if (described) catalog.set(described.name, described);
  }
  return catalog;
}

/** One line a model can copy: `<book-card title="…" author="…">content</book-card>`. */
export function signature(entry: CatalogEntry): string {
  const props = entry.props.map((prop) => ` ${prop}="…"`).join("");
  return entry.slot
    ? `<${entry.name}${props}>content</${entry.name}>`
    : `<${entry.name}${props} />`;
}

/**
 * Components of this package's catalog that hold a passed-through element,
 * with the element they need. Without it, what they hold is shown as text,
 * so the prompt leaves them out.
 */
/** The component that shows a page the app registered (`RendererOptions.frames`). */
const FRAME_VIEW = "frame-view";

const NEEDS_ELEMENT: Readonly<Record<string, string>> = {
  "data-table": "table",
};

/**
 * The part of a system prompt that teaches a model the output format and the
 * catalog. Deterministic for a given catalog, so it caches as a prompt prefix.
 */
export function catalogPrompt(
  catalog: Catalog,
  options: CatalogFilter & {
    elements?: readonly string[];
    /**
     * The sentences that tell the model about the code fences the renderer
     * draws, by language: what each fence may hold and when to use it.
     */
    fencePrompts?: Readonly<Record<string, string>>;
    /**
     * The frames `frame-view` may name (`RendererOptions.frames`): the
     * prompt lists each name, with its `description`. Without any,
     * `frame-view` is left out of the prompt, since it would render nothing.
     */
    frames?: Readonly<Record<string, { description?: string }>>;
    /**
     * The host actions the page handles (`RendererOptions.actions`). A
     * component whose markup names an action not listed here is left out,
     * as the renderer drops it. A prop bound to an action name is listed
     * with these as its values, and a component with such a prop is left
     * out when there are none.
     */
    actions?: readonly string[];
  } = {},
): string {
  const actions = new Set(options.actions ?? []);
  const allowed = new Set(options.elements ?? []);
  const frames = Object.entries(options.frames ?? {});
  const lines = [
    "You answer in a chat interface that renders your reply as it streams.",
    "",
    "Write prose as plain text. You may use **bold**, `code`, lines starting with `# ` for headings, `- ` for bullets, and ``` fences for code. No other Markdown and no HTML: any tag that is not listed below is shown to the reader as literal text.",
    "",
    "When a visual answers better than prose, write one of these components. Each starts on its own line. Attribute values are plain text in double quotes. A component marked `content` may hold text or other listed components.",
    "",
  ];
  for (const entry of filterCatalog(catalog, options).values()) {
    const needs = NEEDS_ELEMENT[entry.name];
    if (needs && !allowed.has(needs)) continue;
    if (entry.name === FRAME_VIEW && !frames.length) continue;
    if (entry.actions?.some((action) => !actions.has(action))) continue;
    // A prop bound to an action name may name only an action the page
    // handles: with none, every value would drop the tag.
    if (entry.actionProps?.length && !actions.size) continue;
    lines.push(signature(entry));
    if (entry.description) lines.push(`  ${entry.description}`);
    for (const prop of entry.actionProps ?? []) {
      lines.push(`  \`${prop}\` is one of: ${[...actions].join(", ")}`);
    }
    if (entry.name === FRAME_VIEW) {
      lines.push("  The frames you may name:");
      for (const [name, frame] of frames) {
        const about = frame.description?.replace(/\s+/g, " ").trim();
        lines.push(`  - ${name}${about ? `: ${about}` : ""}`);
      }
    }
    lines.push("");
  }
  if (options.elements?.length) {
    lines.push(
      `You may also write these HTML elements, with no attributes: ${options.elements
        .map((name) => `<${name}>`)
        .join(" ")}.`,
      "",
    );
  }
  for (const [language, description] of Object.entries(
    options.fencePrompts ?? {},
  )) {
    lines.push(
      `A \`\`\`${language} fence is drawn, not shown as code. ${description}`,
      "",
    );
  }
  // A link can only be shown by a component that takes an href: prose has no
  // link syntax, so a URL written in it is literal text.
  const linked = [...filterCatalog(catalog, options).values()].some((entry) =>
    entry.props.includes("href"),
  );
  lines.push(
    [
      "Use only the attributes shown. Prefer a component over a long list or table of the same information.",
      "A component replaces the prose it covers: introduce it in at most one short sentence, and do not repeat in text what it shows.",
      linked
        ? "You cannot write a link in prose: never write a URL or a path to a page as text, and give a link only through a component that has an href."
        : "You cannot write a link in prose: do not write a URL unless the reader asks for one.",
    ].join(" "),
  );
  return lines.join("\n");
}
