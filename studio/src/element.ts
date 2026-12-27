/**
 * One element of the project, named by the mark it is drawn with: what the
 * inspector shows for it, and the changes the canvas makes to it. Every
 * change is made to the author's file, and only when that file still has the
 * version the change carries (the one the page it was seen on was drawn from,
 * or an agent read); otherwise it is refused, never guessed.
 *
 * `person`, given by the canvas's own requests and never by an agent's, is
 * who makes the change ("" when the studio knows no names). Their own changes
 * since that version are not someone else's: the element is followed through
 * them (own-changes.ts), and every other change is still refused.
 */
import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import {
  addRule,
  readRule,
  readScoped,
  setRule,
  setScoped,
  styleBlock,
  VARIANT_ATTRIBUTE,
  VARIANT_NAME,
  variantBase,
  variantSelector,
  variantsOf,
} from "./css.ts";
import { blockOrigin, type BlockOrigin } from "./origin.ts";
import { checkedSetting, settingsOf, type Setting } from "./settings.ts";
import { pagesUsing } from "./review/scope.ts";
import { articleTemplate, routeCounts } from "./routes.ts";
import { isTemplate } from "./page-order.ts";
import {
  addComponent,
  componentFile,
  editableRoot,
  editableUtf8,
  listSitePages,
  inheritsAttributes,
  listComponents,
  readComponent,
  removeAddedFiles,
  whyNot,
  writeIfUnchanged,
  type Project,
} from "./project.ts";
import {
  followPlace,
  oursSince,
  placed,
  rememberChange,
  textAt,
  type Arrange,
} from "./own-changes.ts";
import {
  duplicateElement,
  editableText,
  declaredProps,
  elementAt,
  filledProps,
  insertAfter,
  extractComponent,
  moveElement,
  parseSource,
  UNMARKED,
  offsetOf,
  positionOf,
  readMark,
  removeElement,
  setAttribute,
  setText,
  textHash,
  writeMark,
  type Mark,
  type SourceElement,
} from "./source.ts";
import {
  readPieces,
  setWords,
  wordsIn,
  type NewWords,
  type StartOf,
  type Words,
  type WrittenWords,
} from "./words.ts";

interface Template {
  path: string;
  html: string;
  /** The version it has (textHash). */
  version: string;
  /** Whether the file is a page or a component's template. */
  kind: "page" | "component";
  /** True when the file is in a component root outside the project. */
  shared: boolean;
}

interface Located extends Template {
  mark: Mark;
  element: SourceElement;
}

const NOT_EDITABLE =
  "That is not an element of this project: it is not in its pages folder or one of its component roots.";

/** What a person is told when the file is not as it was drawn. An agent is
    told what it can do instead (tools.ts). */
export const SELECT_AGAIN = "Select the element again.";

/** The files that were written again while the studio's own write of them was
 * announced (by a save hook that formats them, or someone else): the version
 * that made, and the version that was saved before it, by whom. */
const rewritten = new Map<
  string,
  { now: string; saved: string; person?: string }
>();
const WRITTEN_AGAIN = "by a save hook that formats files or by someone else";

/** Read a page or a component's template, named as marks name it: from the
 * project's folder, with `/`; a component root outside the project gives
 * `../`. */
async function readTemplate(project: Project, file: string): Promise<Template> {
  if (!file.endsWith(".html") || file.includes("\\")) {
    throw new Error(NOT_EDITABLE);
  }
  const path = resolve(project.root, file);
  if (!existsSync(path)) {
    throw new Error(
      editableRoot(project, path)
        ? `${file} is no longer there. ${SELECT_AGAIN}`
        : NOT_EDITABLE,
    );
  }
  // Only the real path counts: a file is editable when it really is in the
  // pages folder or in one of the component roots, whatever links led to it.
  const real = await realpath(path);
  const owner = editableRoot(project, real);
  if (!owner) throw new Error(NOT_EDITABLE);
  const html = editableUtf8(await readFile(path), file);
  return {
    path,
    html,
    version: textHash(html),
    kind: owner.kind,
    shared: !real.startsWith(project.root + sep),
  };
}

/** Where the element that `mark` names in a version of a file is now, or null
 * when that cannot be told or it is gone. */
function markNow(
  mark: Mark,
  { path, version: now }: Template,
  version?: string,
  person?: string,
): Mark | null {
  const drawnAt = `${mark.line}:${mark.column}`;
  const place =
    version !== undefined && person !== undefined
      ? followPlace(person, path, drawnAt, version, now)
      : version === undefined || version === now
        ? drawnAt
        : null;
  return place === null ? null : readMark(`${mark.file}:${place}`);
}

/** Why a file is not as it was drawn. `reading`: read again after the
 * person's own change, when only the selection is lost. */
function changedSince(
  file: string,
  { path, version: now }: Template,
  version?: string,
  person?: string,
  reading = false,
): string {
  const last = rewritten.get(path);
  const again = last?.now === now ? last : undefined;
  const wasSaved =
    reading &&
    person !== undefined &&
    again?.person === person &&
    again.saved === version;
  return wasSaved
    ? `Your change was saved. ${file} was then written again, ${WRITTEN_AGAIN}. ${SELECT_AGAIN}`
    : `${file} changed since this was drawn${again ? `: it was written again while your change was being saved, ${WRITTEN_AGAIN}` : ""}. ${SELECT_AGAIN}`;
}

async function locate(
  project: Project,
  at: string,
  version?: string,
  person?: string,
  reading = false,
): Promise<Located> {
  const drawn = readMark(at);
  const template = await readTemplate(project, drawn.file);
  const { html } = template;
  const mark = markNow(drawn, template, version, person);
  const stale = changedSince(drawn.file, template, version, person, reading);
  if (mark === null) throw new Error(stale);
  const start = offsetOf(html, mark);
  if (start === -1) throw new Error(stale);
  let element: SourceElement;
  try {
    element = elementAt(html, start);
  } catch {
    throw new Error(stale);
  }
  return { ...template, mark, element };
}

/** What can be typed over in a file, by mark (words.ts), in one version of
 * it; or why that cannot be said. `stale`: someone else changed the file since
 * that version. */
export type FileWords =
  | { version: string; words: Record<string, Words> }
  | { error: string; stale?: true };

/** The words of the files a page is drawn from, by file. One that is not the
 * site's own to change does not keep the others from being typed in. `drawn`:
 * the version of each the page was drawn from, when that is asked for: one
 * from before the person's own changes is as good as the file's own now. */
export async function wordsOf(
  project: Project,
  files: string[],
  drawn: Record<string, string> = {},
  person = "",
): Promise<Record<string, FileWords>> {
  const read = async (file: string): Promise<FileWords> => {
    try {
      const template = await readTemplate(project, file);
      const { path, html: now, version: current, kind } = template;
      const version = drawn[file] ?? current;
      const html =
        version === current ? now : textAt(person, path, version, current);
      if (html === null)
        return { error: changedSince(file, template), stale: true };
      return { version, words: wordsIn(html, file, kind) };
    } catch (error) {
      return { error: (error as Error).message };
    }
  };
  return Object.fromEntries(
    await Promise.all(
      [...new Set(files)].map(async (file) => [file, await read(file)]),
    ),
  );
}

const PROP = "data-bascik-prop-";
/** The most of an element's source that is shown or sent to a model. */
const MAX_SNIPPET = 4000;

export interface ElementDetails {
  /**
   * For a component's tag: the component's template file (from the
   * project's folder, as marks name files) and its slots ("default" for an
   * unnamed `data-bascik-slot`), so the person can go into it. Null for
   * anything else, or a component the project does not have.
   */
  component: { name: string; file: string; slots: string[] } | null;
  at: string;
  version: string;
  tag: string;
  file: string;
  /** The line the element starts on, from 1. */
  line: number;
  /** Its text, when it holds only text; null when it holds elements. */
  text: string | null;
  /** The props given on it, an empty one too: `title` for
   * `data-bascik-prop-title="…"`. One without a value gives nothing. */
  props: Record<string, string>;
  /**
   * What this kind of element is set to do (settings.ts): a link's address,
   * an image's picture and description, a field's name. Empty for an
   * element that has none.
   */
  settings: Setting[];
  /**
   * For a component's tag: every prop the component's template declares,
   * with what shows when it is not written (declaredProps).
   */
  defaults: Record<string, string>;
  /** Whether it is written in a page or in a component's template. */
  kind: "page" | "component";
  /**
   * True when its file is in a component root outside the project: other
   * sites that use that folder change too.
   */
  shared: boolean;
  /**
   * For an element of a component: its rule in the component's scoped style
   * block, shared by every use of the component. Null for an element of a
   * page: styles live in components, never on a page's elements.
   */
  style: Record<string, string> | null;
  /** Why its component styles cannot be changed here, when they cannot. */
  styleProblem: string | null;
  /**
   * For a component's tag: the variants the component defines and the one
   * this tag picks. Null for any other element.
   */
  variant: VariantDetails | null;
  /** Its source, cut short when long. */
  source: string;
  /** What made it, in plain words and a developer's (origin.ts). */
  origin: BlockOrigin;
}

export interface VariantDetails {
  component: string;
  /** The component's file, relative to the project. */
  file: string;
  /** The component file's version: a change to a variant gives it back. */
  version: string;
  /** True when the component is in a folder outside the project. */
  shared: boolean;
  /** The variants the component defines, in the order written. */
  names: string[];
  /** The variant this tag picks (its `data-variant`), or null. */
  current: string | null;
  /** The picked variant's rule; null when none is picked or it is not defined. */
  style: Record<string, string> | null;
  /** Why this component cannot take a variant, when it cannot. */
  problem: string | null;
}

export async function describeElement(
  project: Project,
  at: string,
  version?: string,
  person?: string,
): Promise<ElementDetails> {
  const located = await locate(project, at, version, person, true);
  const { mark, html, element } = located;
  const source = html.slice(element.start, element.end);
  return {
    at: writeMark(mark),
    version: textHash(html),
    tag: element.tag,
    file: mark.file,
    line: html.slice(0, element.start).split("\n").length,
    text: editableText(html, element),
    props: Object.fromEntries(
      element.attributes
        .filter(({ name, hasValue }) => name.startsWith(PROP) && hasValue)
        .map((attribute) => [
          attribute.name.slice(PROP.length),
          attribute.value,
        ]),
    ),
    settings: settingsOf(element),
    defaults: await defaultsOf(project, element.tag),
    component: await componentOf(project, element.tag),
    kind: located.kind,
    shared: located.shared,
    ...stylesOf(located),
    variant: await variantOf(project, element),
    source:
      source.length > MAX_SNIPPET ? `${source.slice(0, MAX_SNIPPET)}…` : source,
    origin: await originOf(project, located, source),
  };
}

/**
 * What made the element (origin.ts states the rules). Where components are
 * used is read only when the answer needs it: O(size of the site) then.
 */
async function originOf(
  project: Project,
  located: Located,
  source: string,
): Promise<BlockOrigin> {
  const { mark, html, element, kind } = located;
  const component = await componentOf(project, element.tag);
  let using: Map<string, Set<string>> | null = null;
  if (component || kind === "component") using = await pagesUsing(project);
  const page =
    kind === "page" && mark.file.startsWith("src/pages/")
      ? mark.file.slice("src/pages/".length)
      : null;
  let routes: number | null = null;
  let articles = false;
  if (page && isTemplate(page)) {
    const all = await listSitePages(project);
    articles = articleTemplate(project, all) === page;
    const counted = await routeCounts(project, all.filter(isTemplate));
    routes = counted.built ? (counted.counts.get(page) ?? 0) : null;
  }
  return blockOrigin({
    file: mark.file,
    line: html.slice(0, element.start).split("\n").length,
    tag: element.tag,
    source,
    kind,
    component: component
      ? { name: component.name, file: component.file }
      : null,
    usedOn: (name) => using?.get(name)?.size ?? 0,
    page,
    articles,
    routes,
  });
}

/** The slots a component's template declares, in order, once each; "default"
 * is the one without a name. */
export function slotsOf(template: string): string[] {
  const names = [
    ...template.matchAll(
      /\sdata-bascik-slot(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/g,
    ),
  ]
    // With an empty name it is no slot: Bascik draws the element as it is.
    .map((match) =>
      match[0].includes("=")
        ? (match[1] ?? match[2] ?? match[3] ?? "").trim()
        : "default",
    )
    .filter((name) => name !== "");
  return [...new Set(names)];
}

async function componentOf(
  project: Project,
  tag: string,
): Promise<ElementDetails["component"]> {
  if (!tag.includes("-")) return null;
  const found = (await listComponents(project)).find(
    (each) => each.name === tag,
  );
  if (!found) return null;
  try {
    return {
      name: tag,
      file: found.path,
      slots: slotsOf(await readComponent(project, tag)),
    };
  } catch {
    return null;
  }
}

async function defaultsOf(
  project: Project,
  tag: string,
): Promise<Record<string, string>> {
  if (!tag.includes("-")) return {};
  try {
    return declaredProps(await readComponent(project, tag));
  } catch {
    // Not one of the project's components (a custom element, say).
    return {};
  }
}

interface VariantComponent {
  path: string;
  file: string;
  html: string;
  /** The root's selector the variants are written under. */
  base: string;
  shared: boolean;
}

/**
 * The component a tag names, read for its variants, or null when the tag is
 * not one of the project's components. Throws, with the reason, when the
 * component cannot take a variant.
 */
async function variantComponent(
  project: Project,
  tag: string,
): Promise<VariantComponent | null> {
  if (!tag.includes("-")) return null;
  const path = await componentFile(project, tag);
  if (!existsSync(path)) return null;
  const file = relative(project.root, path).split(sep).join("/");
  if (existsSync(path.replace(/\.html$/, ".css"))) {
    throw new Error(
      `<${tag}> keeps its CSS in ${file.replace(/\.html$/, ".css")}, and the studio edits a component's <style> block only. Write the variant there in the source.`,
    );
  }
  if (!(await inheritsAttributes(project.root))) {
    throw new Error(
      `This project turns attribute inheritance off (scoping.inheritAttributes: false), so ${VARIANT_ATTRIBUTE} on a tag never reaches the component's root. Variants need it on.`,
    );
  }
  const html = await readFile(path, "utf8");
  return {
    path,
    file,
    html,
    base: variantBase(html, tag),
    shared: !path.startsWith(project.root + sep),
  };
}

const currentVariant = (element: SourceElement): string | null =>
  element.attributes.find((each) => each.name === VARIANT_ATTRIBUTE)?.value ??
  null;

async function variantOf(
  project: Project,
  element: SourceElement,
): Promise<VariantDetails | null> {
  const current = currentVariant(element);
  try {
    const component = await variantComponent(project, element.tag);
    if (!component) return null;
    const names = variantsOf(component.html, component.base);
    return {
      component: element.tag,
      file: component.file,
      version: textHash(component.html),
      shared: component.shared,
      names,
      current,
      style:
        current !== null && names.includes(current)
          ? readRule(component.html, variantSelector(component.base, current))
          : null,
      problem: null,
    };
  } catch (error) {
    return {
      component: element.tag,
      file: "",
      version: "",
      shared: false,
      names: [],
      current,
      style: null,
      problem: (error as Error).message,
    };
  }
}

function stylesOf(
  located: Located,
): Pick<ElementDetails, "style" | "styleProblem"> {
  if (located.kind === "page") return { style: null, styleProblem: null };
  try {
    return {
      style: readScoped(located.html, located.element),
      styleProblem: null,
    };
  } catch (error) {
    return { style: {}, styleProblem: (error as Error).message };
  }
}

/** Why a page's element takes no style, said where a style change is refused. */
export const PAGE_STYLE_REFUSED =
  "Styles live in components, not on a page's elements. Make this markup a component, or double-click into the component to change its styles.";

export type ElementChange =
  | { op: "text"; text: string }
  /** The words typed on the page, links and line breaks among them. */
  | ({ op: "words" } & NewWords)
  | { op: "prop"; name: string; value: string | null }
  | { op: "style"; property: string; value: string | null }
  /** One of the element's settings (settings.ts); null takes it off. */
  | { op: "setting"; name: string; value: string | null }
  | { op: "remove" }
  | { op: "duplicate" }
  /** Put a component's tag after it. */
  | { op: "insert"; name: string }
  /** Make a component of it, with this name, and put its tag in its place. */
  | { op: "extract"; name: string }
  | { op: "move"; target: string; where: "before" | "after" }
  /** Past the sibling before it (-1) or after it (1). */
  | { op: "step"; by: -1 | 1 }
  /** Pick one of the component's variants for this tag, or none (null). */
  | { op: "variant"; name: string | null }
  /** Add an empty variant to the component, and pick it for this tag. */
  | { op: "new-variant"; name: string; componentVersion?: string }
  /** Set a property of the variant this tag picks, in the component. */
  | {
      op: "variant-style";
      /** The variant it was asked for: refused when the tag picks another. */
      variant?: string;
      property: string;
      value: string | null;
      /** Set only when the component's file is this version, or, given `was`,
          when the property still has that value ("" for not set), or had it
          before changes of the same person's alone (own-changes.ts). */
      componentVersion?: string;
      was?: string;
    };

/** What Bascik takes as a prop's name, lowercase as a tag's attributes are read. */
const PROP_NAME = /^[a-z0-9_-]+$/;
const isText = (value: unknown): value is string => typeof value === "string";
const textOrNull = (value: unknown): value is string | null =>
  value === null || isText(value);

/** A change as the canvas sent it, checked. */
export function readChange(body: Record<string, unknown>): ElementChange {
  const { op } = body;
  if (op === "text" && isText(body.text)) return { op, text: body.text };
  if (
    op === "words" &&
    (body.prop === undefined ||
      (isText(body.prop) && PROP_NAME.test(body.prop)))
  ) {
    return {
      op,
      pieces: readPieces(body.pieces),
      asWritten: body.asWritten === true,
      ...(body.prop === undefined ? {} : { prop: body.prop }),
      ...(Array.isArray(body.was) ? { was: body.was.filter(isText) } : {}),
      ...(body.from === undefined ? {} : { from: readPieces(body.from) }),
    };
  }
  if (
    op === "prop" &&
    isText(body.name) &&
    PROP_NAME.test(body.name) &&
    textOrNull(body.value)
  ) {
    return { op, name: body.name, value: body.value };
  }
  if (
    op === "setting" &&
    isText(body.name) &&
    PROP_NAME.test(body.name) &&
    textOrNull(body.value)
  ) {
    return { op, name: body.name, value: body.value };
  }
  if (op === "style" && isText(body.property) && textOrNull(body.value)) {
    return { op, property: body.property, value: body.value };
  }
  if (op === "remove" || op === "duplicate") return { op };
  if ((op === "extract" || op === "insert") && isText(body.name)) {
    return { op, name: body.name };
  }
  if (
    op === "move" &&
    isText(body.target) &&
    (body.where === "before" || body.where === "after")
  ) {
    return { op, target: body.target, where: body.where };
  }
  if (op === "step" && (body.by === -1 || body.by === 1)) {
    return { op, by: body.by };
  }
  if (op === "variant" && textOrNull(body.name)) {
    return { op, name: body.name };
  }
  if (
    op === "new-variant" &&
    isText(body.name) &&
    (body.componentVersion === undefined || isText(body.componentVersion))
  ) {
    return {
      op,
      name: body.name,
      ...(body.componentVersion === undefined
        ? {}
        : { componentVersion: body.componentVersion }),
    };
  }
  if (
    op === "variant-style" &&
    isText(body.property) &&
    textOrNull(body.value) &&
    (isText(body.componentVersion) || isText(body.was)) &&
    (body.variant === undefined || isText(body.variant))
  ) {
    return {
      op,
      ...(body.variant === undefined ? {} : { variant: body.variant }),
      property: body.property,
      value: body.value,
      ...(isText(body.componentVersion)
        ? { componentVersion: body.componentVersion }
        : {}),
      ...(isText(body.was) ? { was: body.was } : {}),
    };
  }
  throw new Error("That is not a change the studio makes.");
}

/** What a change that writes a component and then the page has done when it
 * comes to the page: the page's new text, and how to take back what it wrote
 * in the component, which throws when it cannot. */
interface FirstOfTwo {
  html: string;
  wrote: string;
  takeBack: () => Promise<void>;
}

/**
 * Write the new component's file, and return the page with its tag where
 * the element was. The component is written first: if the page then cannot
 * be written and the component cannot be taken back, what is left is a
 * component nothing uses yet, not a page that names a component that is not
 * there.
 */
async function extract(
  project: Project,
  located: Located,
  name: string,
): Promise<FirstOfTwo> {
  if (located.kind === "component") {
    throw new Error(
      "This is inside a component already. A component is made from a part of a page.",
    );
  }
  if (!name.includes("-")) {
    throw new Error(
      `"${name}" needs two words joined by a hyphen (for example book-card), so it is never an HTML element's name.`,
    );
  }
  if ((await listComponents(project)).some((each) => each.name === name)) {
    throw new Error(`There is already a component <${name}>.`);
  }
  const { template, tag } = extractComponent(
    located.html,
    located.element,
    name,
  );
  const file = await addComponent(project, name, template);
  return {
    html:
      located.html.slice(0, located.element.start) +
      tag +
      located.html.slice(located.element.end),
    wrote: `The component <${name}> was made`,
    takeBack: async () => {
      const left = await removeAddedFiles([{ file, source: template }]);
      if (left.length > 0) throw new Error(`${file} was not removed.`);
    },
  };
}

/**
 * Add an empty variant to a component: the rule
 * `<root rule>[data-variant="<variant>"]` at the end of its style block (a
 * style block is made when it has none). With `version`, only when the
 * component's file still has that version. Returns the rule's selector, and
 * the component's file with its text before and after.
 */
export async function createVariant(
  project: Project,
  name: string,
  variant: string,
  version?: string,
  person?: string,
): Promise<{
  selector: string;
  path: string;
  file: string;
  before: string;
  after: string;
}> {
  const component = await variantComponent(project, name);
  if (!component) throw new Error(`There is no component <${name}>.`);
  if (version !== undefined && textHash(component.html) !== version) {
    throw new Error(
      `${component.file} changed since this was drawn. ${SELECT_AGAIN}`,
    );
  }
  if (!VARIANT_NAME.test(variant)) {
    throw new Error(
      `"${variant}" is not a variant name. Use lowercase letters and digits, words joined by hyphens (for example featured or on-sale).`,
    );
  }
  if (variantsOf(component.html, component.base).includes(variant)) {
    throw new Error(
      `<${name}> already has the variant "${variant}". Pick it from the list.`,
    );
  }
  const selector = variantSelector(component.base, variant);
  const { path, file, html: before } = component;
  const after = addRule(before, selector);
  await writeChecked(path, file, before, after, person);
  return { selector, path, file, before, after };
}

/** The variants a component defines, or why it cannot take one. */
export async function componentVariants(
  project: Project,
  name: string,
): Promise<{ variants: string[]; variantProblem: string | null }> {
  try {
    const component = await variantComponent(project, name);
    return {
      variants: component ? variantsOf(component.html, component.base) : [],
      variantProblem: null,
    };
  } catch (error) {
    return { variants: [], variantProblem: (error as Error).message };
  }
}

/** The component of the tag selected, whose variants are changed. */
async function taggedComponent(project: Project, tag: string) {
  const component = await variantComponent(project, tag);
  if (component) return component;
  throw new Error(
    `<${tag}> is not one of the project's components, so it has no variants.`,
  );
}

/**
 * Pick or make a variant: return the page with the tag's `data-variant` as
 * it is to be, and write a new variant's rule in the component. A new
 * variant's rule is written first: if the page then cannot be written and
 * the rule cannot be taken back, what is left is a variant nothing picks yet,
 * never a tag that picks a variant that is not there.
 */
async function variantChange(
  project: Project,
  located: Located,
  change: Extract<ElementChange, { op: "variant" | "new-variant" }>,
  person?: string,
): Promise<string | FirstOfTwo> {
  const { element, html } = located;
  const component = await taggedComponent(project, element.tag);
  const names = variantsOf(component.html, component.base);
  const tag = `<${element.tag}>`;
  if (change.op === "variant") {
    if (change.name !== null && !names.includes(change.name)) {
      throw new Error(
        `${tag} has no variant "${change.name}". Make it with New variant first.`,
      );
    }
    return setAttribute(html, element, VARIANT_ATTRIBUTE, change.name);
  }
  const picked = setAttribute(html, element, VARIANT_ATTRIBUTE, change.name);
  const made = await createVariant(
    project,
    element.tag,
    change.name,
    change.componentVersion,
    person,
  );
  const { path, file, before, after } = made;
  return {
    html: picked,
    wrote: `The variant "${change.name}" of ${tag} was made`,
    takeBack: () => writeChecked(path, file, after, before, person),
  };
}

/** Set a style of the variant a tag picks, in its component's file. Returns
 * that file's version as written, never as someone else changed it since, and
 * the value the style has in it now: a save hook that formats the file may
 * have written it another way. */
async function variantStyle(
  project: Project,
  { element }: Located,
  change: Extract<ElementChange, { op: "variant-style" }>,
  person?: string,
): Promise<{ componentVersion: string; value: string }> {
  const component = await taggedComponent(project, element.tag);
  const names = variantsOf(component.html, component.base);
  const tag = `<${element.tag}>`;
  const stale = `${component.file} changed since this was drawn. ${SELECT_AGAIN}`;
  if (
    change.componentVersion !== undefined &&
    textHash(component.html) !== change.componentVersion
  ) {
    throw new Error(stale);
  }
  const current = currentVariant(element);
  if (current === null || !names.includes(current)) {
    throw new Error(
      current === null
        ? `This ${tag} picks no variant. Pick or make one first.`
        : `${tag} has no variant "${current}". Make it with New variant first.`,
    );
  }
  if (change.variant !== undefined && change.variant !== current) {
    throw new Error(
      `This ${tag} now picks the variant "${current}", not "${change.variant}". The change was not made.`,
    );
  }
  const selector = variantSelector(component.base, current);
  // The value it is set over: the one it has, or had before changes of the
  // person's own (another one they waited for, an Undo).
  const had = (html: string) =>
    (readRule(html, selector)[change.property] ?? "") === change.was?.trim();
  if (
    change.was !== undefined &&
    !had(component.html) &&
    !(
      person !== undefined &&
      oursSince(person, component.path, textHash(component.html), had)
    )
  ) {
    throw new Error(stale);
  }
  const after = setRule(
    component.html,
    selector,
    change.property,
    change.value,
  );
  await writeChecked(
    component.path,
    component.file,
    component.html,
    after,
    person,
  );
  const now = await readFile(component.path, "utf8");
  return {
    componentVersion: textHash(after),
    value: readRule(now, selector)[change.property] ?? "",
  };
}

function apply(located: Located, change: ElementChange): string {
  const { html, element } = located;
  switch (change.op) {
    case "text":
      return setText(html, element, change.text);
    case "prop":
      return setAttribute(html, element, PROP + change.name, change.value);
    case "setting": {
      const value = checkedSetting(element, change.name, change.value);
      // Unchanged: the file is not written again.
      const written =
        element.attributes.find((each) => each.name === change.name)?.value ??
        null;
      return value === written
        ? html
        : setAttribute(html, element, change.name, value);
    }
    case "style":
      if (located.kind === "page") throw new Error(PAGE_STYLE_REFUSED);
      return setScoped(html, element, change.property, change.value);
    case "words":
      throw new Error("Words are written by setWords().");
    case "extract":
      throw new Error("A component is made by extract().");
    case "variant":
    case "new-variant":
    case "variant-style":
      throw new Error("A variant is changed by variantChange().");
    case "insert":
      return insertAfter(html, element, `<${change.name} />`);
    case "remove":
      return removeElement(html, element);
    case "duplicate":
      return duplicateElement(html, element);
    case "move":
    case "step":
      throw new Error("A move is made beside what besideOf() finds.");
  }
}

/** What a move or a step goes beside: a step's is the sibling next to it. */
async function besideOf(
  project: Project,
  located: Located,
  change: ElementChange,
  version: string,
  person?: string,
): Promise<{ target: SourceElement; where: "before" | "after" } | null> {
  if (change.op === "move") {
    if (readMark(change.target).file !== located.mark.file) {
      throw new Error("An element moves only within its own file.");
    }
    const target = await locate(project, change.target, version, person);
    return { target: target.element, where: change.where };
  }
  if (change.op !== "step") return null;
  const { element, html } = located;
  // Scripts and styles beside it are not places on the page.
  const siblings = (
    element.parent ? element.parent.children : parseSource(html)
  ).filter((each) => each.start === element.start || !UNMARKED.has(each.tag));
  const target =
    siblings[
      siblings.findIndex((each) => each.start === element.start) + change.by
    ];
  if (!target) {
    throw new Error(
      change.by < 0 ? "It is already the first." : "It is already the last.",
    );
  }
  return { target, where: change.by < 0 ? "before" : "after" };
}

/** Where a change puts the elements of its file (own-changes.ts): every one
 * it does not add, move or take out stays in its order. The elements given
 * are read from the same text as the change's own, but are other objects:
 * one is known by where it starts. O(elements). */
function arrangedBy(
  { element }: Located,
  change: ElementChange,
  beside: Awaited<ReturnType<typeof besideOf>>,
  words: WrittenWords | null,
): Arrange {
  const within = (outer: SourceElement) => (each: SourceElement) =>
    each.start >= outer.start && each.end <= outer.end;
  return (old) => {
    if (words) {
      const { element: around, starts } = words;
      const byStart = new Map(old.map((each) => [each.start, each]));
      return [
        ...old.filter((each) => each.start <= around.start),
        ...starts.map((start) => (start === null ? null : byStart.get(start)!)),
        ...old.filter((each) => each.start >= around.end),
      ];
    }
    const own = old.filter(within(element));
    const first = old.findIndex(within(element));
    const before = old.slice(0, first);
    const after = old.slice(first + own.length);
    if (beside) {
      const rest = [...before, ...after];
      const at =
        beside.where === "before"
          ? rest.findIndex(within(beside.target))
          : rest.findLastIndex(within(beside.target)) + 1;
      return rest.toSpliced(at, 0, ...own);
    }
    if (change.op === "remove") return [...before, ...after];
    // The component's tag has the element's place; what was in it is in the
    // component's file now.
    if (change.op === "extract") return [...before, own[0]!, ...after];
    if (change.op === "insert") return [...before, ...own, null, ...after];
    if (change.op === "duplicate")
      return [...before, ...own, ...own.map(() => null), ...after];
    return old;
  };
}

/** Says where the element starts now that a mark names in a version of a
 * file. `located` was found from that version, so one that was not is gone by
 * the person's own change. O(length) once, then a look at each. */
function startsNow(
  located: Located,
  version: string,
  person?: string,
): StartOf {
  const { file } = located.mark;
  const starts = new Map(
    placed(located.html).map(({ element, place }) => [
      `${file}:${place}`,
      element.start,
    ]),
  );
  return (at) => {
    const now = markNow(readMark(at), located, version, person);
    return now && (starts.get(writeMark(now)) ?? -1);
  };
}

/** What a change left: the element's new mark and its file's version. */
interface Changed {
  at: string | null;
  version: string;
  /** When a style of a variant was set: its component file's version as
      written, and the value the style has there now. */
  componentVersion?: string;
  value?: string;
}

/**
 * Make a change. Returns the element's new mark, for the canvas to keep it
 * selected once the frame redraws, or null when the element is gone.
 */
export function changeElement(
  project: Project,
  at: string,
  version: string,
  change: ElementChange,
  person?: string,
): Promise<Changed> {
  // One change at a time: two at once would both pass the check that the
  // file is as it was drawn, and the second would undo the first.
  const mine = turn.then(() => changeNow(project, at, version, change, person));
  turn = mine.catch(() => undefined);
  return mine;
}

let turn: Promise<unknown> = Promise.resolve();

async function changeNow(
  project: Project,
  at: string,
  version: string,
  change: ElementChange,
  person?: string,
): Promise<Changed> {
  if (typeof version !== "string" || !/^[0-9a-f]{10}$/.test(version)) {
    throw new Error(`The file changed since this was drawn. ${SELECT_AGAIN}`);
  }
  const located = await locate(project, at, version, person);
  const beside = await besideOf(project, located, change, version, person);
  if (
    change.op === "insert" &&
    !(await listComponents(project)).some((each) => each.name === change.name)
  ) {
    throw new Error(`There is no component <${change.name}>.`);
  }
  // The element where it is now, in its file as it is.
  const same = {
    at: writeMark(located.mark),
    version: textHash(located.html),
  };
  if (change.op === "variant-style")
    return {
      ...same,
      ...(await variantStyle(project, located, change, person)),
    };
  const prop =
    change.op === "prop"
      ? change.name
      : change.op === "words"
        ? change.prop
        : undefined;
  if (
    prop !== undefined &&
    located.kind === "component" &&
    filledProps(located.element).includes(prop)
  ) {
    throw new Error(
      `This shows the "${prop}" of the component it is in. Change it where that component is used, or in the source.`,
    );
  }
  const words =
    change.op === "words"
      ? setWords(
          located.html,
          located.kind,
          located.element.start,
          change,
          startsNow(located, version, person),
        )
      : null;
  const next = words
    ? words.html
    : change.op === "extract"
      ? await extract(project, located, change.name)
      : change.op === "variant" || change.op === "new-variant"
        ? await variantChange(project, located, change, person)
        : beside
          ? moveElement(
              located.html,
              located.element,
              beside.target,
              beside.where,
            )
          : apply(located, change);
  const first = typeof next === "string" ? null : next;
  const html = typeof next === "string" ? next : next.html;
  if (html === located.html) return same;
  try {
    await writeChecked(
      located.path,
      located.mark.file,
      located.html,
      html,
      person,
      arrangedBy(located, change, beside, words),
    );
  } catch (error) {
    try {
      await first?.takeBack();
    } catch {
      throw new Error(
        `${whyNot(error)} ${first!.wrote} before that and is still there, since it could not be taken back or was changed meanwhile. Its name is taken: use it, or take it out before you try again.`,
      );
    }
    throw error;
  }
  return {
    at: words
      ? words.start === null
        ? null
        : positionOf(html, located.mark.file, words.start)
      : markAfter(located, change, html),
    version: textHash(html),
  };
}

/** `writeIfUnchanged`, for a change drawn from a selection. A person's own is
 * remembered, with what it does to the file's elements. */
async function writeChecked(
  path: string,
  file: string,
  before: string,
  after: string,
  person?: string,
  arrange: Arrange = (old) => old,
): Promise<void> {
  if (person !== undefined)
    rememberChange(person, path, before, after, arrange);
  await writeIfUnchanged(
    path,
    before,
    after,
    `${file} changed since this was drawn. ${SELECT_AGAIN}`,
  );
  // (Deleted meanwhile, it was not written again.)
  const now = await readFile(path, "utf8").catch(() => after);
  if (now !== after)
    rewritten.set(path, {
      now: textHash(now),
      saved: textHash(after),
      person,
    });
}

/**
 * Where the changed element is in the new text. A change to its own start
 * tag or content leaves its start where it was. A move or a step is found
 * by its text, which is the same; when that text is there more than once,
 * the selection is dropped rather than put on the wrong one.
 */
function markAfter(
  located: Located,
  change: ElementChange,
  html: string,
): string | null {
  const { mark, element } = located;
  const next = (start: number) => positionOf(html, mark.file, start);
  if (change.op === "remove") return null;
  if (change.op === "style") {
    // The style block changed, not the element. Text added or taken away
    // before the element moves its start by that much.
    const block = styleBlock(located.html);
    const before = block === undefined || block.start < element.start;
    return next(
      element.start + (before ? html.length - located.html.length : 0),
    );
  }
  if (change.op !== "move" && change.op !== "step") return next(element.start);
  const text = located.html.slice(element.start, element.end);
  const first = html.indexOf(text);
  return first !== -1 && html.indexOf(text, first + 1) === -1
    ? next(first)
    : null;
}
