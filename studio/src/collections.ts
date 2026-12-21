/**
 * Content kept as Markdown in folders under `content/`: each folder is a
 * collection (team, products, events) and each `.md` file in it an entry
 * with front matter and words. An entry's fields are taken from what its
 * file already has, so a site's own content shape needs no setting up.
 * `content/posts` is the site's articles, which have fields and rules of
 * their own (posts.ts): it is not a collection here, so an article is never
 * saved without them.
 *
 * The rules:
 * - A collection is a folder directly in `content/`, and an entry a `.md`
 *   file directly in it, each named with lowercase letters and digits
 *   joined by single hyphens (at most 80 characters). Links are not
 *   followed: content belongs to this project only.
 * - A field is a front matter line `key: value` whose value is one line:
 *   text, a number, true or false, a date (YYYY-MM-DD), or a list written
 *   `[a, b]` or as `- item` lines of one-line values. Its kind is read
 *   from how it is written.
 * - Every other line of the front matter (a comment, a blank line, a
 *   nested map, text over several lines) is kept exactly as written and is
 *   not a field: it is edited in the file.
 * - A save changes only the lines of the fields whose value changed; every
 *   other line, the order and the file's line endings stay as they are. A
 *   field keeps its kind: a date stays a real date, a number a number.
 *   Fields are not added or removed here.
 * - A save names the version it read; when the file changed since, it is
 *   refused and nothing is written.
 * - A new entry takes the field names of the collection's first entry (by
 *   file name), each empty for its kind (a date is today), with its `title`
 *   (or `name`, when the collection has no title) set; a collection with
 *   no entry yet starts with `title`. Its file is named from the title.
 */
import { lstatSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeIfUnchanged, type Project } from "./project.ts";
import { saved } from "./saves.ts";
import { textHash } from "./source.ts";

export type FieldKind = "text" | "number" | "switch" | "date" | "list";
export type FieldValue = string | number | boolean | string[];

export interface Field {
  key: string;
  kind: FieldKind;
  value: FieldValue;
}

export interface Entry {
  collection: string;
  slug: string;
  fields: Field[];
  body: string;
  version: string;
}

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME = 80;
const MAX_TEXT = 2000;
const MAX_ITEMS = 100;
const MAX_BODY = 512 * 1024;
const STALE =
  "This entry changed since you opened it. Copy your changes, close it and open it again.";

const named = (what: string, name: unknown): string => {
  if (typeof name !== "string" || name.length > MAX_NAME || !NAME.test(name)) {
    throw new Error(
      `${what} is named with at most ${MAX_NAME} characters: lowercase letters and digits joined by single hyphens.`,
    );
  }
  return name;
};

/** `content/`, when it is a real folder of this project. */
function contentFolder(project: Project): string | null {
  const path = join(project.root, "content");
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory()
    ? path
    : null;
}

/** The articles' folder: posts.ts reads and writes it. */
const ARTICLES = "posts";

function collectionFolder(project: Project, collection: string): string {
  if (collection === ARTICLES) {
    throw new Error(
      "content/posts holds the site's articles: use Articles (list_posts, read_post, write_post, new_post).",
    );
  }
  const content = contentFolder(project);
  const path = content && join(content, named("A collection", collection));
  if (!path || !lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`This project has no content/${collection} folder.`);
  }
  return path;
}

async function source(folder: string, slug: string) {
  const path = join(folder, `${named("An entry's file", slug)}.md`);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) throw new Error(`There is no entry named ${slug}.`);
  if (!entry.isFile()) throw new Error(`${slug}.md must be a regular file.`);
  return { path, text: await readFile(path, "utf8") };
}

/** A real date: Date accepts February 30 and rolls it into March. */
function isDate(value: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const date = new Date(value);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
  );
}

/** One written value, as the starter reads it. */
function scalar(raw: string): string | number | boolean {
  const value = raw.trim();
  if (/^".*"$/.test(value)) {
    try {
      const read: unknown = JSON.parse(value);
      if (typeof read === "string") return read;
    } catch {
      // Not a JSON string: the text as written.
    }
    return value;
  }
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  if (value === "true" || value === "false") return value === "true";
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

/** A value's start that makes it more than one line, or not a plain value. */
const NOT_ONE_LINE = /^[|>&*!{]/;

/** A front matter line or run of lines: a field, or lines kept as written. */
type Segment =
  { field: Field; raw: string; dashes: boolean } | { field: null; raw: string };

interface Parsed {
  segments: Segment[];
  body: string;
  /** The front matter's opening line with its line ending. */
  eol: string;
}

function parse(text: string): Parsed {
  const block = /^---(\r?\n)([\s\S]*?\r?\n)?---(?:\r?\n|$)/.exec(text);
  if (!block) {
    throw new Error("The entry needs front matter between two --- lines.");
  }
  const lines = (block[2] ?? "").split(/(?<=\n)/).filter(Boolean);
  const segments: Segment[] = [];
  const keep = (raw: string) => {
    const last = segments.at(-1);
    if (last && last.field === null) last.raw += raw;
    else segments.push({ field: null, raw });
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.replace(/\r?\n$/, "");
    const pair = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(line);
    if (!pair) {
      keep(raw);
      continue;
    }
    const key = pair[1]!;
    const written = (pair[2] ?? "").trim();
    // The lines that belong to this key: indented, or dash items.
    let j = i + 1;
    while (j < lines.length && /^(\s+\S|-\s)/.test(lines[j]!)) j++;
    const under = lines.slice(i + 1, j);
    const whole = raw + under.join("");
    const duplicate = segments.some((each) => each.field?.key === key);
    let field: Field | null = null;
    let dashes = false;
    if (duplicate || NOT_ONE_LINE.test(written)) {
      // A key written twice, or a value this does not read: kept.
    } else if (written === "" && under.length > 0) {
      const items = under.map((each) => /^\s*-\s+(.*?)\r?\n?$/.exec(each));
      if (
        items.every(
          (item) =>
            item && !NOT_ONE_LINE.test(item[1]!) && !/:\s/.test(item[1]!),
        )
      ) {
        field = {
          key,
          kind: "list",
          value: items.map((item) => String(scalar(item![1]!))),
        };
        dashes = true;
      }
    } else if (under.length === 0) {
      if (/^\[.*\]$/.test(written)) {
        const inner = written.slice(1, -1).trim();
        field = {
          key,
          kind: "list",
          value: inner
            ? inner.split(",").map((part) => String(scalar(part)))
            : [],
        };
      } else {
        const value = written === "" ? "" : scalar(written);
        field =
          typeof value === "boolean"
            ? { key, kind: "switch", value }
            : typeof value === "number"
              ? { key, kind: "number", value }
              : // Quoted, it is text whatever it looks like.
                !/^["']/.test(written) && isDate(value)
                ? { key, kind: "date", value }
                : { key, kind: "text", value };
      }
    }
    if (field) segments.push({ field, raw: whole, dashes });
    else keep(whole);
    i = j - 1;
  }
  return {
    segments,
    body: text.slice(block[0].length),
    eol: block[1]!,
  };
}

/** Text as YAML and the starter both read back as the same string. */
function written(value: string): string {
  return /^[A-Za-z]([A-Za-z0-9 .,'!?()&/-]*[A-Za-z0-9.,'!?()&/-])?$/.test(
    value,
  ) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(value)
    ? value
    : JSON.stringify(value);
}

function line(field: Field, dashes: boolean, eol: string): string {
  const { key, kind, value } = field;
  if (kind === "list") {
    const items = value as string[];
    if (dashes && items.length > 0) {
      return `${key}:${eol}${items.map((item) => `  - ${written(item)}${eol}`).join("")}`;
    }
    return `${key}: [${items.map(written).join(", ")}]${eol}`;
  }
  if (kind === "text") {
    return `${key}:${value === "" ? "" : ` ${written(value as string)}`}${eol}`;
  }
  return `${key}: ${String(value)}${eol}`;
}

/** Check a value against its field's kind, with the field's name in the reason. */
function checked(field: Field, value: unknown): FieldValue {
  const { key, kind } = field;
  const oneLine = (text: unknown, most: number): text is string =>
    typeof text === "string" &&
    text.length <= most &&
    !/[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text);
  switch (kind) {
    case "switch":
      if (typeof value === "boolean") return value;
      throw new Error(`${key} is true or false.`);
    case "number":
      if (typeof value === "number" && Number.isFinite(value)) return value;
      throw new Error(`${key} is a number.`);
    case "date":
      if (typeof value === "string" && isDate(value)) return value;
      throw new Error(`${key} is a real date written YYYY-MM-DD.`);
    case "list":
      if (
        Array.isArray(value) &&
        value.length <= MAX_ITEMS &&
        value.every(
          (item) =>
            oneLine(item, 200) && item.trim() !== "" && !item.includes(","),
        )
      ) {
        return value.map((item: string) => item.trim());
      }
      throw new Error(
        `${key} is a list of at most ${MAX_ITEMS} items, each one line of at most 200 characters with no comma.`,
      );
    case "text":
      if (oneLine(value, MAX_TEXT)) return value.trim();
      throw new Error(
        `${key} is one line of at most ${MAX_TEXT} characters. Longer text goes in the entry's words.`,
      );
  }
}

const same = (a: FieldValue, b: FieldValue): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((item, index) => item === b[index])
    : a === b;

const unchanged = (given: unknown, value: FieldValue): boolean =>
  Array.isArray(given) && Array.isArray(value)
    ? given.length === value.length &&
      given.every((item, index) => item === value[index])
    : given === value;

/** The words an entry is listed by: its title, else its name, else none. */
function titleOf(fields: Field[]): string | null {
  for (const key of ["title", "name"]) {
    const field = fields.find((each) => each.key === key);
    if (field?.kind === "text" && field.value !== "") {
      return field.value as string;
    }
  }
  return null;
}

/** The collections of the project, by name, with how many entries each has. */
export async function listCollections(
  project: Project,
): Promise<{ collection: string; entries: number }[]> {
  const content = contentFolder(project);
  if (!content) return [];
  const found: { collection: string; entries: number }[] = [];
  for (const folder of await readdir(content, { withFileTypes: true })) {
    if (!folder.isDirectory() || !NAME.test(folder.name)) continue;
    if (folder.name.length > MAX_NAME || folder.name === ARTICLES) continue;
    const files = await readdir(join(content, folder.name), {
      withFileTypes: true,
    });
    found.push({
      collection: folder.name,
      entries: files.filter(
        (file) =>
          file.isFile() &&
          file.name.endsWith(".md") &&
          NAME.test(file.name.slice(0, -3)),
      ).length,
    });
  }
  return found.sort((a, b) => a.collection.localeCompare(b.collection));
}

export type EntryListing =
  | { slug: string; title: string | null; draft: boolean; problem?: never }
  | { slug: string; title: null; problem: string };

/** A collection's entries by file name; one that cannot be read says why. */
export async function listEntries(
  project: Project,
  collection: string,
): Promise<EntryListing[]> {
  const folder = collectionFolder(project, collection);
  const entries: EntryListing[] = [];
  for (const file of await readdir(folder, { withFileTypes: true })) {
    if (!file.isFile() || !file.name.endsWith(".md")) continue;
    const slug = file.name.slice(0, -3);
    if (!NAME.test(slug) || slug.length > MAX_NAME) continue;
    try {
      const fields = parse((await source(folder, slug)).text).segments.flatMap(
        (each) => (each.field ? [each.field] : []),
      );
      entries.push({
        slug,
        title: titleOf(fields),
        draft: fields.some(
          (field) => field.key === "draft" && field.value === true,
        ),
      });
    } catch (error) {
      entries.push({
        slug,
        title: null,
        problem: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return entries.sort((a, b) => a.slug.localeCompare(b.slug));
}

export async function readEntry(
  project: Project,
  collection: string,
  slug: string,
): Promise<Entry> {
  const { text } = await source(collectionFolder(project, collection), slug);
  const { segments, body } = parse(text);
  return {
    collection,
    slug,
    fields: segments.flatMap((each) => (each.field ? [each.field] : [])),
    body,
    version: textHash(text),
  };
}

/**
 * Save an entry's fields and words over the version that was read. `fields`
 * holds the values to set, by key; a key left out keeps its value, and a key
 * the entry does not have is refused.
 */
export async function saveEntry(
  project: Project,
  collection: string,
  slug: string,
  change: { fields: Record<string, unknown>; body?: unknown },
  version: string,
): Promise<{ collection: string; slug: string; version: string }> {
  const { path, text } = await source(
    collectionFolder(project, collection),
    slug,
  );
  if (textHash(text) !== version) throw new Error(STALE);
  const { segments, body, eol } = parse(text);
  const known = new Set(segments.flatMap((each) => each.field?.key ?? []));
  for (const key of Object.keys(change.fields)) {
    if (!known.has(key)) {
      throw new Error(
        `This entry has no field "${key}". Its fields: ${[...known].join(", ") || "none"}. A field is added in the file.`,
      );
    }
  }
  const next = change.body ?? body;
  if (typeof next !== "string" || Buffer.byteLength(next) > MAX_BODY) {
    throw new Error("The words must be Markdown text no larger than 512 KiB.");
  }
  let front = "";
  for (const segment of segments) {
    const { field } = segment;
    if (!field || !Object.hasOwn(change.fields, field.key)) {
      front += segment.raw;
      continue;
    }
    // A value sent back as it was read is not checked or rewritten: what
    // the file holds stays, even where it is more than this would write.
    const given = change.fields[field.key];
    if (unchanged(given, field.value)) {
      front += segment.raw;
      continue;
    }
    const value = checked(field, given);
    front += same(value, field.value)
      ? segment.raw
      : line({ ...field, value }, segment.dashes, eol);
  }
  const after = `---${eol}${front}---${eol}${next}`;
  if (after === text) return { collection, slug, version };
  await writeIfUnchanged(path, text, after, STALE);
  return { collection, slug, version: textHash(after) };
}

const emptyFor = (field: Field, today: string): FieldValue =>
  field.kind === "list"
    ? []
    : field.kind === "switch"
      ? false
      : field.kind === "number"
        ? 0
        : field.kind === "date"
          ? today
          : "";

/** Start an entry from its title, with the collection's own fields. */
export async function newEntry(
  project: Project,
  collection: string,
  title: unknown,
  today: string,
): Promise<{ collection: string; slug: string; version: string }> {
  const folder = collectionFolder(project, collection);
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 200 ||
    /[\r\n]/.test(title)
  ) {
    throw new Error("The title is one line of 1 to 200 characters.");
  }
  const full = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (!full) {
    throw new Error(
      "The title needs a letter from A to Z or a digit, to name the entry's file.",
    );
  }
  const boundary = full.lastIndexOf("-", 60);
  const base = full.slice(0, full.length > 60 && boundary > 0 ? boundary : 60);
  // The shape of the first entry that can be read, by file name.
  let shape: Field[] = [];
  for (const listed of await listEntries(project, collection)) {
    if (listed.problem !== undefined) continue;
    shape = (await readEntry(project, collection, listed.slug)).fields;
    break;
  }
  const titled =
    shape.find((field) => field.key === "title" && field.kind === "text") ??
    shape.find((field) => field.key === "name" && field.kind === "text");
  const fields: Field[] =
    shape.length === 0
      ? [{ key: "title", kind: "text", value: title.trim() }]
      : shape.map((field) => ({
          ...field,
          value: field === titled ? title.trim() : emptyFor(field, today),
        }));
  // A collection whose entries have neither: the title is still kept.
  if (shape.length > 0 && !titled) {
    fields.unshift({ key: "title", kind: "text", value: title.trim() });
  }
  // A new entry is not shown on the site until it is ready, where the
  // collection has a draft switch.
  for (const field of fields) {
    if (field.key === "draft" && field.kind === "switch") field.value = true;
  }
  const text = `---\n${fields.map((field) => line(field, false, "\n")).join("")}---\n\n`;
  for (let attempt = 1; attempt <= 50; attempt++) {
    const slug = attempt === 1 ? base : `${base}-${attempt}`;
    const path = join(folder, `${slug}.md`);
    try {
      await writeFile(path, text, { flag: "wx" });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST")
        continue;
      throw error;
    }
    await saved(path, null, text);
    return { collection, slug, version: textHash(text) };
  }
  throw new Error("All 50 file names are taken. Choose a different title.");
}
