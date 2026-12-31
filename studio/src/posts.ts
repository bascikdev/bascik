import { lstatSync } from "node:fs";
import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { onlyUndoneSince, rememberSave } from "./own-changes.ts";
import {
  deleteIfUnchanged,
  isMissing,
  OPEN_AGAIN,
  writeIfUnchanged,
  type Project,
} from "./project.ts";
import { saved } from "./saves.ts";
import { textHash } from "./source.ts";

export interface Post {
  title: string;
  description: string;
  date: string;
  updated: string | null;
  tags: string[];
  draft: boolean;
  body: string;
}

const words = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const stale = `This article changed since you opened it. ${OPEN_AGAIN}`;
const staleDelete =
  "This article changed since you opened it, so it was not deleted. Open it again to see what changed, then delete it.";

// Check both folders without following links: articles belong to this project only.
function postsFolder(project: Project) {
  let path = project.root;
  for (const name of ["content", "posts"]) {
    path = join(path, name);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return null;
  }
  return path;
}

function requireFolder(project: Project) {
  const folder = postsFolder(project);
  if (!folder) throw new Error("This project has no content/posts folder.");
  return folder;
}

const noArticle = (slug: string) => `There is no article named ${slug}.`;

async function source(folder: string, slug: string) {
  // A slug becomes one URL segment and one file name, never a path.
  if (typeof slug !== "string" || slug.length > 80 || !words.test(slug))
    throw new Error(
      "An article's file name is at most 80 characters: lowercase letters and digits joined by single hyphens.",
    );
  const path = join(folder, `${slug}.md`);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) throw new Error(noArticle(slug));
  if (!entry.isFile())
    throw new Error(`The article ${slug} must be a regular file.`);
  try {
    // A disk that ignores case finds Shelf.md as shelf.md: another name, which
    // an undo or a write would bring back wrong.
    if (basename(await realpath(path)) !== `${slug}.md`)
      throw new Error(noArticle(slug));
    return { path, text: await readFile(path, "utf8") };
  } catch (error) {
    // Deleted since the check above.
    throw isMissing(error) ? new Error(noArticle(slug)) : error;
  }
}

// Compare after parsing because Date accepts February 30 and rolls it into March.
function validDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value))
    return false;
  const date = new Date(value);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
  );
}

// Check disk and editor data alike so a save cannot produce an unreadable article.
function validate(
  post: Record<string, unknown>,
): asserts post is Record<string, unknown> & Post {
  const errors: string[] = [];
  const { title, description, date, updated, tags, draft, body } = post;
  if (typeof title !== "string" || !title.trim() || title.length > 200)
    errors.push(
      "The title must contain 1 to 200 characters and cannot be blank.",
    );
  if (
    typeof description !== "string" ||
    !description.trim() ||
    description.length > 300
  )
    errors.push(
      "The description must contain 1 to 300 characters and cannot be blank.",
    );
  if (!validDate(date))
    errors.push("The date must be a real date in YYYY-MM-DD format.");
  if (updated !== null && !validDate(updated))
    errors.push(
      "The updated date must be a real date in YYYY-MM-DD format, or left empty.",
    );
  if (!Array.isArray(tags) || tags.length > 20)
    errors.push("The tags must be a list of at most 20 tags.");
  if (
    Array.isArray(tags) &&
    tags.some(
      (tag) => typeof tag !== "string" || tag.length > 40 || !words.test(tag),
    )
  )
    errors.push(
      "Each tag must be at most 40 characters, with lowercase letters and digits joined by single hyphens.",
    );
  if (typeof draft !== "boolean")
    errors.push("The draft setting must be true or false.");
  if (typeof body !== "string" || Buffer.byteLength(body) > 512 * 1024)
    errors.push("The body must be Markdown text no larger than 512 KiB.");
  if (errors.length) throw new Error(errors.join(" "));
}

// Match the starter's scalar conversions, including doubled single quotes.
function scalar(raw: string): string | boolean | number {
  const value = raw.trim();
  if (/^".*"$/.test(value)) return JSON.parse(value);
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  if (value === "true" || value === "false") return value === "true";
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

const known = new Set([
  "title",
  "description",
  "date",
  "updated",
  "tags",
  "draft",
]);

function parse(text: string) {
  // Consume just the delimiter's newline: blank lines and line endings in Markdown matter.
  const block = /^---\r?\n([\s\S]*?\r?\n)---(?:\r?\n|$)/.exec(text);
  if (!block)
    throw new Error("The article needs front matter between two --- lines.");
  const data: Record<string, unknown> = {
    updated: null,
    tags: [],
    draft: false,
  };
  const kept: string[] = [];
  let list: string[] | undefined;
  let keep = false;
  // Keep unowned lines, including dash items and their original line endings,
  // so Studio never reformats metadata used by another reader.
  for (const raw of block[1].split(/(?<=\n)/)) {
    const line = raw.replace(/\r?\n$/, "");
    if (!line.trim() || line.trimStart().startsWith("#")) {
      kept.push(raw);
      continue;
    }
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && list) {
      if (keep) kept.push(raw);
      else list.push(String(scalar(item[1])));
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!pair) throw new Error(`Unreadable front matter line: ${line}`);
    const [, key, value] = pair;
    keep = !known.has(key);
    list = value === "" ? [] : undefined;
    if (keep) kept.push(raw);
    else if (list) data[key] = list;
    else if (/^\[.*\]$/.test(value.trim())) {
      const inner = value.trim().slice(1, -1).trim();
      data[key] = inner
        ? inner.split(",").map((part) => String(scalar(part)))
        : [];
    } else data[key] = scalar(value);
  }
  const post = { ...data, body: text.slice(block[0].length) };
  validate(post);
  return { post, kept: kept.join("") };
}

// Written bare: a sentence that starts with a letter and holds only
// letters, digits, spaces and . , ' ! ? ( ) & / - (none of which YAML reads
// as anything but text there), and is not a word YAML reads as something
// else (true, null, yes). Anything else (~, .inf, 123, "? x", a colon, a
// #) in double quotes, which YAML and the starter both read back as the
// same string.
function stringValue(value: string) {
  return /^[A-Za-z]([A-Za-z0-9 .,'!?()&/-]*[A-Za-z0-9.,'!?()&/-])?$/.test(
    value,
  ) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(value)
    ? value
    : JSON.stringify(value);
}

/** The front matter in the file's own line ending (`eol`): a file written
    with \r\n keeps \r\n on every line. */
function serialize(post: Post, kept: string, eol = "\n") {
  const lines = [
    "---",
    `title: ${stringValue(post.title)}`,
    `description: ${stringValue(post.description)}`,
    `date: ${post.date}`,
  ];
  if (post.updated) lines.push(`updated: ${post.updated}`);
  if (post.tags.length) lines.push(`tags: [${post.tags.join(", ")}]`);
  if (post.draft) lines.push("draft: true");
  return `${lines.join(eol)}${eol}${kept}---${eol}${post.body}`;
}

type Listing =
  | { slug: string; title: string; date: string; draft: boolean }
  | { slug: string; title: null; problem: string; date?: never };

/** Newest date first, then by name; an article that cannot be read (no
    date) last. A plain sort: O(n log n) for the tens or hundreds of
    articles a site has. */
const ordered = (posts: Listing[]): Listing[] =>
  posts.sort(
    (a, b) =>
      (b.date ?? "").localeCompare(a.date ?? "") ||
      a.slug.localeCompare(b.slug),
  );

export async function listPosts(project: Project) {
  const folder = postsFolder(project);
  if (!folder) return { folder: false, posts: [] };
  const posts: Listing[] = [];
  // Read each article once. A broken file stays visible so it can be fixed.
  for (const file of await readdir(folder, { withFileTypes: true })) {
    if (!file.name.endsWith(".md") || file.isDirectory()) continue;
    const slug = file.name.slice(0, -3);
    try {
      const { title, date, draft } = parse(
        (await source(folder, slug)).text,
      ).post;
      posts.push({ slug, title, date, draft });
    } catch (error) {
      posts.push({
        slug,
        title: null,
        problem: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { folder: true, posts: ordered(posts) };
}

export async function readPost(project: Project, slug: string) {
  const { text } = await source(requireFolder(project), slug);
  return { slug, ...parse(text).post, version: textHash(text) };
}

/**
 * Save an article over the version that was read. A person who took their own
 * save back since (Undo), when nobody else changed the file, still saves what
 * their panel holds, which is the whole article. An agent gives no `person`.
 */
export async function savePost(
  project: Project,
  slug: string,
  post: Post,
  version: string,
  person?: string,
) {
  const { path, text } = await source(requireFolder(project), slug);
  // Check before recovering unknown fields, then again at replacement to catch intervening edits.
  const now = textHash(text);
  if (
    now !== version &&
    !(person !== undefined && onlyUndoneSince(person, path, version, now))
  )
    throw new Error(stale);
  validate({ ...post });
  const eol = /^---\r\n/.test(text) ? "\r\n" : "\n";
  const after = serialize(post, parse(text).kept, eol);
  if (person !== undefined && after !== text)
    rememberSave(person, path, text, after);
  await writeIfUnchanged(path, text, after, stale);
  return { slug, version: textHash(after) };
}

/**
 * Delete an article's file, only over the version that was read, as a save
 * is, with the same of a save the person took back since: an article someone
 * changed since is not deleted. Nothing else changes:
 * links to it on other pages stay as they are (delete_page does the same).
 */
export async function deletePost(
  project: Project,
  slug: string,
  version: string,
  person?: string,
) {
  const { path, text } = await source(requireFolder(project), slug);
  const now = textHash(text);
  if (
    now !== version &&
    !(person !== undefined && onlyUndoneSince(person, path, version, now))
  )
    throw new Error(staleDelete);
  await deleteIfUnchanged(path, text, {
    name: `The article ${slug}`,
    stale: staleDelete,
    gone: noArticle(slug),
  });
  return { slug };
}

export async function newPost(project: Project, title: string, today: string) {
  const folder = requireFolder(project);
  const post = {
    title,
    description: title,
    date: today,
    updated: null,
    tags: [],
    draft: true,
    body: "\n",
  };
  validate(post);
  // Keep whole words when possible, even if the first word alone exceeds the limit.
  const full = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (!full)
    throw new Error(
      "The title needs a letter from A to Z or a digit, to name the article's file.",
    );
  const boundary = full.lastIndexOf("-", 60);
  const base = full.slice(0, full.length > 60 && boundary > 0 ? boundary : 60);
  const text = serialize(post, "");
  for (let attempt = 1; attempt <= 50; attempt++) {
    const slug = attempt === 1 ? base : `${base}-${attempt}`;
    const path = join(folder, `${slug}.md`);
    // Exclusive creation lets two writers choose the same title without overwriting a draft.
    try {
      await writeFile(path, text, { flag: "wx" });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST")
        continue;
      throw error;
    }
    await saved(path, null, text);
    return { slug, version: textHash(text) };
  }
  throw new Error("All 50 article names are taken. Choose a different title.");
}

/**
 * Where an article is shown on the site, for its preview: the one page
 * under src/pages whose path has a `[slug]` folder or file
 * (`blog/[slug]/index.html` gives `/blog/<slug>/`, `[slug].html` gives
 * `/<slug>`). None, or more than one, gives null: the studio does not
 * guess which page shows articles. O(files under src/pages).
 */
export async function articleRoute(
  project: Project,
  slug: string,
): Promise<string | null> {
  const pages = (
    await readdir(project.pagesDir, { recursive: true, withFileTypes: true })
  )
    .filter((entry) => entry.isFile() && entry.name.endsWith(".html"))
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(project.pagesDir.length + 1)
        .split(sep)
        .join("/"),
    )
    .filter((page) => /(^|\/)\[slug\](\/|\.html$)/.test(page));
  if (pages.length !== 1) return null;
  const path = pages[0]
    .replace("[slug]", slug)
    .replace(/(^|\/)index\.html$/, "$1")
    .replace(/\.html$/, "");
  return `/${path}`;
}
