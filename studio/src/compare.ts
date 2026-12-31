/**
 * What changed between a draft and the page it was copied from, block by
 * block, in words a person can check before they use the draft: "Try
 * changes on a copy" makes the draft (`duplicate_page`), this says what is
 * different, and `promote_page` makes the draft the real page.
 *
 * The rules:
 * - Which page a draft is compared with: the one it was copied from, noted
 *   when the copy is made (`.bascik/studio/drafts.json`, the studio's own
 *   file). With no note (a draft made by hand, or on another computer), it
 *   is the one page whose file name the draft's is numbered from
 *   (`drafts/about-2.html` is `about.html`); when no page or several have
 *   that name, or a numbered page (`about-2.html`) is there too, there is
 *   nothing to guess and the error says to name the page. A draft's note
 *   is dropped when the draft is used or deleted.
 * - A block is an element directly in `<body>`, or directly in `<main>`:
 *   what a page lists. Blocks are matched in order (longest common run of
 *   blocks whose source is the same but for white space). Between matches,
 *   a block of the draft and one of the page at the same place with the
 *   same tag is one block that changed; any other is added or removed. A
 *   block removed in one place and added, unchanged, in another has moved.
 * - A changed block says what differs: the props or attributes by name,
 *   else its text, else that its contents changed.
 * - The page's title and description are compared too. When the two
 *   sources also differ anywhere else (a script, a style, another line of
 *   the `<head>`, a comment), one more line says so, whatever else
 *   changed: a list never passes over a difference, and "nothing changed"
 *   is only said when the two are the same but for white space.
 * - Components are shared: a draft uses the same components as its page,
 *   so a change made inside a component shows on both and is not a
 *   difference between them. The answer says so.
 * - More than MAX_BLOCKS blocks on either page is refused: no page lists
 *   that many, and matching is O(blocks of one times blocks of the other).
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import {
  deleteIfUnchanged,
  deletePage,
  pageExists,
  pageFile,
  readPage,
  temporaryName,
  writeIfUnchanged,
  type Project,
} from "./project.ts";
import { plainSetting } from "./settings.ts";
import { parseSource, positionOf, walk, type SourceElement } from "./source.ts";

export const MAX_BLOCKS = 1500;

export interface PageChange {
  kind: "added" | "removed" | "changed" | "moved";
  /** The block, as a person would point at it: `<book-card> "Dune"`. */
  what: string;
  /**
   * For a block: its tag and its words (a prop's value, else its text,
   * cut to length; "" when it has none), so the studio can name it in
   * plain words. Absent for the page's title, description and code.
   */
  tag?: string;
  words?: string;
  /** For a changed block: what differs. */
  detail?: string;
  /**
   * The same in plain words, for a person who is not a developer: a prop
   * by its name as words, a setting by what it does ("Goes to"), any other
   * attribute as "a setting in its code". Absent when `detail` is plain.
   */
  plain?: string;
  /** Where it is in the draft (a source position), or null when removed. */
  at: string | null;
  /** Where it was in the page, or null when added. */
  was: string | null;
}

export interface Comparison {
  draft: string;
  page: string;
  /** True when the two are the same but for white space. */
  same: boolean;
  changes: PageChange[];
}

const draftsFile = (project: Project): string =>
  join(project.root, ".bascik", "studio", "drafts.json");

async function notes(project: Project): Promise<Record<string, string>> {
  const file = draftsFile(project);
  if (!existsSync(file)) return {};
  try {
    const read: unknown = JSON.parse(await readFile(file, "utf8"));
    if (typeof read !== "object" || read === null) return {};
    return Object.fromEntries(
      Object.entries(read).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    // A note that cannot be read is no note: the name decides.
    return {};
  }
}

let noting: Promise<unknown> = Promise.resolve();

/**
 * Note that `draft` was copied from `page`. Notes of drafts that are gone
 * are dropped, so the file holds at most one line per draft there is. A
 * note that cannot be written is not an error of the copy: the page was
 * made, and the name still says what it is a draft of.
 */
export function noteDraft(
  project: Project,
  draft: string,
  page: string,
): Promise<void> {
  const run = noting.then(async () => {
    const kept = Object.entries(await notes(project)).filter(
      ([each]) => each !== draft && pageExists(project, each),
    );
    const file = draftsFile(project);
    await mkdir(dirname(file), { recursive: true });
    const temporary = temporaryName(file);
    await writeFile(
      temporary,
      JSON.stringify(Object.fromEntries([...kept, [draft, page]]), null, 2) +
        "\n",
    );
    await rename(temporary, file);
  });
  noting = run.catch(() => undefined);
  return run.catch(() => undefined);
}

/**
 * Drop the note of a draft that is gone (used, or deleted), so a page made
 * later under the same name is never taken for a copy of the old one's
 * page. A note that cannot be rewritten stays: `originalOf` then finds the
 * draft gone or, at worst, compares a page of that name with the noted one.
 */
export function forgetDraft(project: Project, draft: string): Promise<void> {
  const run = noting.then(async () => {
    const all = await notes(project);
    if (!(draft in all)) return;
    const file = draftsFile(project);
    const temporary = temporaryName(file);
    await writeFile(
      temporary,
      JSON.stringify(
        Object.fromEntries(
          Object.entries(all).filter(([each]) => each !== draft),
        ),
        null,
        2,
      ) + "\n",
    );
    await rename(temporary, file);
  });
  noting = run.catch(() => undefined);
  return run.catch(() => undefined);
}

/** `drafts/about-2.html` and `about-2.html` are numbered from `about`. */
const baseOf = (page: string): string =>
  page.slice(page.lastIndexOf("/") + 1, -".html".length).replace(/-\d+$/, "");

/**
 * The page `draft` is a draft of, or null when it is not one: the page
 * noted when it was copied, else the one page its name is numbered from.
 * `pages` is every page of the project.
 */
export async function originalOf(
  project: Project,
  draft: string,
  pages: readonly string[],
): Promise<string | null> {
  const all = await notes(project);
  const noted = Object.hasOwn(all, draft) ? all[draft] : undefined;
  // A note that names no page (or nothing a page can be named) is no note.
  if (noted !== undefined && noted !== draft && pages.includes(noted)) {
    return noted;
  }
  if (!draft.startsWith("drafts/")) return null;
  const base = baseOf(draft);
  const file = (page: string) => page.slice(page.lastIndexOf("/") + 1);
  const outside = pages.filter((page) => !page.startsWith("drafts/"));
  const named = outside.filter((page) => file(page) === `${base}.html`);
  // `drafts/plan-1.html` may be a copy of plan.html or of plan-2.html (a
  // copy's name drops the number): with both there, nothing is guessed.
  const numbered = outside.some(
    (page) => file(page) !== `${base}.html` && baseOf(page) === base,
  );
  return named.length === 1 && !numbered ? named[0]! : null;
}

const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
/** Text as a person reads it: the usual character references, decoded. */
const decoded = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? whole;
    const code =
      name[1]!.toLowerCase() === "x"
        ? parseInt(name.slice(2), 16)
        : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

const cut = (text: string, most = 40): string =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text;

/** The words an element shows, without its tags. */
const wordsOf = (html: string, element: SourceElement): string =>
  squeeze(
    decoded(
      html
        .slice(element.startTagEnd, element.contentEnd)
        .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]*>/g, " "),
    ),
  );

const PROP = "data-bascik-prop-";

/** A block's tag, its words, and the two as a person would point at it. */
function nameOf(
  html: string,
  element: SourceElement,
): { what: string; tag: string; words: string } {
  const prop = element.attributes.find(
    (each) => each.name.startsWith(PROP) && each.value,
  );
  const words = cut(prop?.value ?? wordsOf(html, element));
  return {
    what: words ? `<${element.tag}> "${words}"` : `<${element.tag}>`,
    tag: element.tag,
    words,
  };
}

interface Block {
  element: SourceElement;
  /** Its source, white space squeezed: equal keys are the same block. */
  key: string;
}

/** The blocks a page lists: the children of `<body>`, and of `<main>`. */
export function blocksOf(html: string): Block[] {
  const roots = parseSource(html);
  const body = [...walk(roots)].find((each) => each.tag === "body");
  const listed: SourceElement[] = [];
  for (const child of body ? body.children : roots) {
    if (child.tag === "main") {
      listed.push(...child.children);
    } else {
      listed.push(child);
    }
  }
  return listed
    .filter((each) => each.tag !== "script" && each.tag !== "style")
    .map((element) => ({
      element,
      key: squeeze(html.slice(element.start, element.end)),
    }));
}

/** Pairs (index in a, index in b) of a longest common run of keys. */
function matched(a: Block[], b: Block[]): [number, number][] {
  const rows = a.length + 1;
  const columns = b.length + 1;
  const longest = new Uint16Array(rows * columns);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      longest[i * columns + j] =
        a[i]!.key === b[j]!.key
          ? longest[(i + 1) * columns + j + 1]! + 1
          : Math.max(
              longest[(i + 1) * columns + j]!,
              longest[i * columns + j + 1]!,
            );
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i]!.key === b[j]!.key) pairs.push([i++, j++]);
    else if (longest[(i + 1) * columns + j]! >= longest[i * columns + j + 1]!) {
      i++;
    } else j++;
  }
  return pairs;
}

/** What differs between two blocks with the same tag. */
function detailOf(
  before: string,
  was: SourceElement,
  after: string,
  now: SourceElement,
): { detail: string; plain?: string } {
  const names = new Set(
    [...was.attributes, ...now.attributes].map((each) => each.name),
  );
  // A prop without a value is not given: its default is drawn. With an empty
  // one, nothing is.
  const value = (element: SourceElement, name: string) =>
    element.attributes.find(
      (each) => each.name === name && (each.hasValue || !name.startsWith(PROP)),
    )?.value;
  const differs: string[] = [];
  const plainly: string[] = [];
  const said = (shown: string, old?: string, next?: string) =>
    old === undefined
      ? `${shown} added: "${cut(next ?? "")}"`
      : next === undefined
        ? `${shown} removed (was "${cut(old)}")`
        : `${shown}: "${cut(old)}" is now "${cut(next)}"`;
  for (const name of names) {
    const old = value(was, name);
    const next = value(now, name);
    if (old === next) continue;
    const prop = name.startsWith(PROP) ? name.slice(PROP.length) : null;
    differs.push(said(prop ?? name, old, next));
    plainly.push(
      said(
        prop !== null
          ? words(prop)
          : (plainSetting(now.tag, name) ?? `A setting in its code (${name})`),
        old,
        next,
      ),
    );
  }
  const joined = (list: string[]) => {
    const more = list.length - 3;
    return list.slice(0, 3).join("; ") + (more > 0 ? `; and ${more} more` : "");
  };
  if (differs.length > 0) {
    return { detail: joined(differs), plain: joined(plainly) };
  }
  const old = wordsOf(before, was);
  const next = wordsOf(after, now);
  return old !== next
    ? {
        detail: `text: "${cut(old)}" is now "${cut(next)}"`,
        plain: `Its words: "${cut(old)}" is now "${cut(next)}"`,
      }
    : { detail: "its contents changed" };
}

/** A name written with hyphens or underscores, as words: "Call to action". */
const words = (name: string): string => {
  const text = name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const head = (html: string) => {
  // The page's own: in its <head> (an <svg>'s <title> is not the page's).
  const all =
    [...walk(parseSource(html))].find((each) => each.tag === "head")
      ?.children ?? [];
  const title = all.find((each) => each.tag === "title");
  const description = all.find(
    (each) =>
      each.tag === "meta" &&
      each.attributes.some(
        (attribute) =>
          attribute.name === "name" &&
          attribute.value.toLowerCase() === "description",
      ),
  );
  return {
    title,
    titleText: title ? wordsOf(html, title) : "",
    description,
    descriptionText:
      description?.attributes.find((each) => each.name === "content")?.value ??
      "",
  };
};

/**
 * Compare two page sources. `beforeFile` and `afterFile` are the files'
 * paths from the project's folder, for the positions.
 */
export function compareSources(
  before: string,
  beforeFile: string,
  after: string,
  afterFile: string,
): { same: boolean; changes: PageChange[] } {
  if (squeeze(before) === squeeze(after)) return { same: true, changes: [] };
  const old = blocksOf(before);
  const now = blocksOf(after);
  if (old.length > MAX_BLOCKS || now.length > MAX_BLOCKS) {
    throw new Error(
      `A page with more than ${MAX_BLOCKS} blocks is not compared here (these have ${old.length} and ${now.length}). Compare the two files in your editor.`,
    );
  }
  const wasAt = (block: Block) =>
    positionOf(before, beforeFile, block.element.start);
  const nowAt = (block: Block) =>
    positionOf(after, afterFile, block.element.start);
  const changes: PageChange[] = [];

  const was = head(before);
  const is = head(after);
  if (was.titleText !== is.titleText) {
    changes.push({
      kind: "changed",
      what: "The page's title",
      detail: `"${cut(was.titleText)}" is now "${cut(is.titleText)}"`,
      at: is.title ? positionOf(after, afterFile, is.title.start) : null,
      was: was.title ? positionOf(before, beforeFile, was.title.start) : null,
    });
  }
  if (was.descriptionText !== is.descriptionText) {
    changes.push({
      kind: "changed",
      what: "The page's description",
      detail: `"${cut(was.descriptionText)}" is now "${cut(is.descriptionText)}"`,
      at: is.description
        ? positionOf(after, afterFile, is.description.start)
        : null,
      was: was.description
        ? positionOf(before, beforeFile, was.description.start)
        : null,
    });
  }

  const removed: Block[] = [];
  const added: Block[] = [];
  const between = (
    fromOld: number,
    toOld: number,
    fromNow: number,
    toNow: number,
  ) => {
    let i = fromOld;
    let j = fromNow;
    while (i < toOld && j < toNow) {
      const left = old[i]!;
      const right = now[j]!;
      if (left.element.tag === right.element.tag) {
        changes.push({
          kind: "changed",
          ...nameOf(after, right.element),
          ...detailOf(before, left.element, after, right.element),
          at: nowAt(right),
          was: wasAt(left),
        });
        i++;
        j++;
      } else if (toOld - i > toNow - j) removed.push(old[i++]!);
      else added.push(now[j++]!);
    }
    while (i < toOld) removed.push(old[i++]!);
    while (j < toNow) added.push(now[j++]!);
  };
  let atOld = 0;
  let atNow = 0;
  for (const [i, j] of [
    ...matched(old, now),
    [old.length, now.length] as [number, number],
  ]) {
    between(atOld, i, atNow, j);
    atOld = i + 1;
    atNow = j + 1;
  }
  // The same block gone from one place and new in another has moved.
  for (const block of added) {
    const from = removed.findIndex((each) => each.key === block.key);
    if (from === -1) {
      changes.push({
        kind: "added",
        ...nameOf(after, block.element),
        at: nowAt(block),
        was: null,
      });
      continue;
    }
    const [gone] = removed.splice(from, 1);
    changes.push({
      kind: "moved",
      ...nameOf(after, block.element),
      at: nowAt(block),
      was: wasAt(gone!),
    });
  }
  for (const block of removed) {
    changes.push({
      kind: "removed",
      ...nameOf(before, block.element),
      at: null,
      was: wasAt(block),
    });
  }
  // What none of the above looked at: each source without its blocks, its
  // title and its description. A difference there (a script, a stylesheet
  // link, a robots rule) is said, however many blocks changed too.
  const rest = (
    html: string,
    blocks: Block[],
    parts: { title?: SourceElement; description?: SourceElement },
  ) => {
    const taken = [
      ...blocks.map((block) => block.element),
      ...(parts.title ? [parts.title] : []),
      ...(parts.description ? [parts.description] : []),
    ].sort((a, b) => a.start - b.start);
    let out = "";
    let from = 0;
    for (const element of taken) {
      if (element.start < from) continue;
      out += html.slice(from, element.start);
      from = element.end;
    }
    return squeeze(out + html.slice(from));
  };
  if (rest(before, old, was) !== rest(after, now, is)) {
    changes.push({
      kind: "changed",
      what: "The page's code outside its blocks",
      detail:
        "something else differs, such as a script, a style or a setting in the page's head; open both files to see it",
      at: null,
      was: null,
    });
  }
  return { same: false, changes };
}

const fileOf = (project: Project, page: string): string =>
  relative(project.root, pageFile(project, page)).split(sep).join("/");

/**
 * Compare a draft with the page it is a draft of (or with `page`, when
 * given). `pages` is every page of the project.
 */
export async function comparePage(
  project: Project,
  draft: string,
  pages: readonly string[],
  page?: string,
): Promise<Comparison> {
  const original = page ?? (await originalOf(project, draft, pages));
  if (original === null) {
    throw new Error(
      `${draft} is not a copy of another page that the studio knows of, so there is nothing to compare it with. Name the page to compare it with.`,
    );
  }
  if (original === draft) {
    throw new Error("A page is not compared with itself.");
  }
  const after = await readPage(project, draft);
  const before = await readPage(project, original);
  return {
    draft,
    page: original,
    ...compareSources(
      before,
      fileOf(project, original),
      after,
      fileOf(project, draft),
    ),
  };
}

/** A comparison in sentences, for an agent's answer. */
export function comparisonText(result: Comparison): string {
  if (result.same) {
    return `${result.draft} is the same as ${result.page}.`;
  }
  const lines = result.changes.map((change) => {
    const where = change.at ?? change.was;
    return `- ${change.kind}: ${change.what}${change.detail ? ` (${change.detail})` : ""}${where ? ` at ${where}` : ""}`;
  });
  return [
    `${result.draft} against ${result.page}: ${result.changes.length} ${result.changes.length === 1 ? "difference" : "differences"}.`,
    ...lines,
    "Components are shared by both pages, so a change inside a component is not listed: it shows on both.",
  ].join("\n");
}

/**
 * Make a draft the real page: the page gets the draft's source and the
 * draft is deleted. `page` left out is the page the draft is a draft of.
 * The page is written first, so a failure in between leaves both pages,
 * never neither, and the error says so: the same again only deletes the
 * draft. Gives back the page that was replaced.
 *
 * A change made to the page meanwhile is kept, and nothing is replaced. One
 * made to the draft once it was read is deleted with it for the person, whose
 * Undo brings the draft back as it was then; an agent's change is no step of
 * Undo, so for an `agent` the draft is kept, and it is said.
 */
export async function promoteDraft(
  project: Project,
  draft: string,
  pages: readonly string[],
  page?: string,
  agent = false,
): Promise<string> {
  const original = page ?? (await originalOf(project, draft, pages));
  if (original === null) {
    throw new Error(
      `${draft} is not a copy of another page that the studio knows of. Name the page it replaces.`,
    );
  }
  if (original === draft) {
    throw new Error("The draft and the page are the same.");
  }
  // Only a draft replaces a page: a copy the studio made or noted, or a
  // page kept under drafts/. Any other page named as the draft would be
  // deleted by this, which nobody asking to use a draft means.
  if (
    !draft.startsWith("drafts/") &&
    (await originalOf(project, draft, pages)) === null
  ) {
    throw new Error(
      `${draft} is not a draft (it is not under drafts/ and was not made as a copy), so it does not replace ${original}: using it would delete ${draft}. To put one page's source in another, write the page.`,
    );
  }
  if (!pageExists(project, original)) {
    throw new Error(`There is no page ${original}.`);
  }
  const before = await readPage(project, original);
  const after = await readPage(project, draft);
  await writeIfUnchanged(
    pageFile(project, original),
    before,
    after,
    `${original} changed at the same moment, so nothing was replaced. Compare ${draft} with it again before using it.`,
  );
  try {
    if (agent) {
      await deleteIfUnchanged(pageFile(project, draft), after, {
        name: draft,
        stale: `${draft} changed at the same moment, so it was kept. Compare the two to see what is new in it.`,
        gone: `There is no page ${draft}.`,
      });
    } else await deletePage(project, draft);
  } catch (error) {
    // Deleted by someone else meanwhile, it is gone as was asked.
    if (pageExists(project, draft)) {
      throw new Error(
        `${original} now has what ${draft} had, but ${(error as Error).message}`,
      );
    }
  }
  await forgetDraft(project, draft);
  return original;
}
