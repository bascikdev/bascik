import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { answer, invalidToolInput } from "./mcp.ts";
import {
  articleRoute,
  deletePost,
  listPosts,
  newPost,
  readPost,
  savePost,
  type Post,
} from "./posts.ts";
import { rememberUndo } from "./own-changes.ts";
import { openProject, watchingWrites, type Project } from "./project.ts";
import { saved, setSaveHook, withSaves, type SaveEvent } from "./saves.ts";
import { textHash } from "./source.ts";
import { History, type FileChange } from "./undo.ts";
import { studioTools } from "./tools.ts";

let root: string;
let project: Project;
let folder: string;
const file = (slug: string) => join(folder, `${slug}.md`);
const today = "2026-02-28";
const book = `---
title: "Ink: A Novel"
description: 'Mira Vale''s first book.'
date: 2026-01-15
updated: 2026-02-01
tags: [fiction, "book-review"]
---

## Chapter one
`;
const draft = `---
title: The Last Shelf
description: A novel by Jules Leaf.
date: ${today}
tags:
  - fiction
  - 'new-books'
draft: true
---
Meet the author.
`;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "studio-posts-"));
  await mkdir(join(root, "src/pages"), { recursive: true });
  project = openProject(root);
  folder = join(project.root, "content/posts");
  await mkdir(folder, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("reads both starter list forms and hashes the entire source", async () => {
  await writeFile(file("ink"), book);
  await writeFile(file("shelf"), draft);
  expect(await readPost(project, "ink")).toEqual({
    slug: "ink",
    title: "Ink: A Novel",
    description: "Mira Vale's first book.",
    date: "2026-01-15",
    updated: "2026-02-01",
    tags: ["fiction", "book-review"],
    draft: false,
    body: "\n## Chapter one\n",
    version: textHash(book),
  });
  expect(await readPost(project, "shelf")).toEqual({
    slug: "shelf",
    title: "The Last Shelf",
    description: "A novel by Jules Leaf.",
    date: today,
    updated: null,
    tags: ["fiction", "new-books"],
    draft: true,
    body: "Meet the author.\n",
    version: textHash(draft),
  });
});

test("lists drafts and published books by descending date then slug and retains broken articles", async () => {
  await writeFile(file("ink"), book);
  await writeFile(file("shelf"), draft);
  await writeFile(file("author"), draft);
  await writeFile(file("notes"), "Missing front matter");
  await writeFile(join(folder, "books.txt"), book);
  expect(await listPosts(project)).toEqual({
    folder: true,
    posts: [
      { slug: "author", title: "The Last Shelf", date: today, draft: true },
      { slug: "shelf", title: "The Last Shelf", date: today, draft: true },
      { slug: "ink", title: "Ink: A Novel", date: "2026-01-15", draft: false },
      { slug: "notes", title: null, problem: expect.any(String) },
    ],
  });
});

test("saves known fields in order without rewriting custom lines or Markdown", async () => {
  const author = `author:   "Jules Leaf"  \r\n`;
  const series = "series:\n  - 'Shelf Tales'\n";
  const body = "\r\n## Books  \r\n---\nNo final newline";
  await writeFile(
    file("shelf"),
    draft
      .replace("title:", author + "title:")
      .replace("tags:", series + "tags:")
      .replace("Meet the author.\n", body),
  );
  const post = await readPost(project, "shelf");
  const edited = { ...post, updated: "2026-03-01", draft: false };
  const result = await savePost(project, "shelf", edited, post.version);
  const expected = `---
title: The Last Shelf
description: A novel by Jules Leaf.
date: ${today}
updated: 2026-03-01
tags: [fiction, new-books]
${author}${series}---
${body}`;
  expect(await readFile(file("shelf"), "utf8")).toBe(expected);
  expect(result).toEqual({ slug: "shelf", version: textHash(expected) });
  expect(await readPost(project, "shelf")).toEqual({
    ...edited,
    body,
    version: result.version,
  });
});

test.each([
  "Ink: A Novel",
  "true",
  "#Books",
  "  Ink  ",
  "123",
  "Last\nShelf",
  "~",
  ".inf",
  "? Ink",
  "- Ink",
  "No",
  "Ink: it's here",
])("quotes %j without changing its value", async (title) => {
  await writeFile(file("ink"), book);
  const post = await readPost(project, "ink");
  await savePost(project, "ink", { ...post, title }, post.version);
  expect(await readFile(file("ink"), "utf8")).toContain(
    `title: ${JSON.stringify(title)}\n`,
  );
  expect((await readPost(project, "ink")).title).toBe(title);
});

test.each(["../x", "a/b", "Ink", "a--b", "ink.md", "", "a".repeat(81)])(
  "refuses slug %j",
  async (slug) => {
    await expect(readPost(project, slug)).rejects.toThrow(
      "An article's file name is at most 80 characters",
    );
  },
);

test("does not follow a link to another file", async () => {
  await writeFile(join(root, "book.md"), book);
  await symlink(join(root, "book.md"), file("ink"));
  await expect(readPost(project, "ink")).rejects.toThrow("regular file");
});

test("reports each broken rule and leaves the article alone", async () => {
  await writeFile(file("ink"), book);
  const post = await readPost(project, "ink");
  for (const [change, message] of [
    [{ title: "" }, "The title"],
    [{ title: "a".repeat(201) }, "The title"],
    [{ description: "  " }, "The description"],
    [{ description: "a".repeat(301) }, "The description"],
    [{ date: "2026-02-30" }, "The date"],
    [{ updated: "2026-02-29" }, "The updated date"],
    [{ tags: ["Book review"] }, "Each tag"],
    [{ tags: ["a".repeat(41)] }, "Each tag"],
    [{ tags: Array(21).fill("books") }, "The tags"],
    [{ body: "é".repeat(256 * 1024 + 1) }, "The body"],
  ] satisfies [Partial<Post>, string][]) {
    await expect(
      savePost(project, "ink", { ...post, ...change }, post.version),
    ).rejects.toThrow(message);
  }
  await expect(
    savePost(
      project,
      "ink",
      { ...post, title: "", description: "" },
      post.version,
    ),
  ).rejects.toThrow(/The title.*The description/);
  await writeFile(file("ink"), book.replace("title:", "author:"));
  await expect(readPost(project, "ink")).rejects.toThrow("The title");
  await writeFile(file("ink"), book.replace("tags:", 'draft: "true"\ntags:'));
  await expect(readPost(project, "ink")).rejects.toThrow("The draft");
});

test("rejects changes both before saving and during the write", async () => {
  await writeFile(file("ink"), book);
  const post = await readPost(project, "ink");
  const save = () =>
    savePost(project, "ink", { ...post, title: "New Ink" }, post.version);
  const message =
    "This article changed since you opened it. Copy your changes, close it and open it again.";
  await expect(
    watchingWrites((path) => writeFile(path, draft), save),
  ).rejects.toThrow(message);
  await expect(save()).rejects.toThrow(message);
  expect(await readFile(file("ink"), "utf8")).toBe(draft);
});

test("a person's save is made after they took back their own, and never over anyone else's or another window's", async () => {
  const me = "mara@example.com";
  await writeFile(file("ink"), book);
  const post = await readPost(project, "ink");
  const save = (title: string, version: string, person?: string) =>
    savePost(project, "ink", { ...post, title }, version, person);
  const stale = "This article changed since you opened it.";
  const { version } = await save("First", post.version, me);
  const first = await readFile(file("ink"), "utf8");
  // Another window of theirs still shows the article without that save.
  await expect(save("Other window", post.version, me)).rejects.toThrow(stale);
  await writeFile(file("ink"), book);
  rememberUndo(me, file("ink"), first, book);
  await expect(save("Again", version)).rejects.toThrow(stale);
  await expect(save("Again", version, "sam@example.com")).rejects.toThrow(
    stale,
  );
  // Made again (Redo) after another window opened it: not a text that shows.
  await writeFile(file("ink"), first);
  rememberUndo(me, file("ink"), book, first);
  await expect(save("Other window", post.version, me)).rejects.toThrow(stale);
  await writeFile(file("ink"), book);
  rememberUndo(me, file("ink"), first, book);
  const again = await save("Again", version, me);
  expect((await readPost(project, "ink")).title).toBe("Again");
  // The same text put back, and not by their Undo.
  await writeFile(file("ink"), book);
  await expect(save("More", again.version, me)).rejects.toThrow(stale);
  expect(await readFile(file("ink"), "utf8")).toBe(book);
});

test("a person deletes an article after they took back their own save of it, and never one anyone else changed", async () => {
  const me = "mara@example.com";
  await writeFile(file("ink"), book);
  const post = await readPost(project, "ink");
  const change = { ...post, title: "First" };
  const { version } = await savePost(project, "ink", change, post.version, me);
  const first = await readFile(file("ink"), "utf8");
  await writeFile(file("ink"), book);
  rememberUndo(me, file("ink"), first, book);
  for (const other of [undefined, "sam@example.com"])
    await expect(deletePost(project, "ink", version, other)).rejects.toThrow(
      "changed since",
    );
  await writeFile(file("ink"), draft);
  await expect(deletePost(project, "ink", version, me)).rejects.toThrow(
    "changed since",
  );
  await writeFile(file("ink"), book);
  const again = await savePost(project, "ink", change, post.version, me);
  await writeFile(file("ink"), book);
  rememberUndo(me, file("ink"), first, book);
  await deletePost(project, "ink", again.version, me);
  await expect(readFile(file("ink"))).rejects.toThrow("ENOENT");
});

test("creates unique drafts without replacing the first book", async () => {
  await expect(newPost(project, " ", today)).rejects.toThrow("The title");
  const first = await newPost(project, "Ink & Paper!", today);
  expect(first.slug).toBe("ink-paper");
  expect((await newPost(project, "Ink: Paper", today)).slug).toBe(
    "ink-paper-2",
  );
  expect(await readPost(project, first.slug)).toEqual({
    ...first,
    title: "Ink & Paper!",
    description: "Ink & Paper!",
    date: today,
    updated: null,
    tags: [],
    draft: true,
    body: "\n",
  });
  const prefix = "books-".repeat(9) + "ink";
  expect((await newPost(project, `${prefix} Paper`, today)).slug).toBe(prefix);
});

test("stops after 50 occupied names", async () => {
  for (let i = 1; i <= 50; i++)
    await writeFile(file(i === 1 ? "ink" : `ink-${i}`), book);
  await expect(newPost(project, "Ink", today)).rejects.toThrow("50");
});

test("does not create a blog for a project without one", async () => {
  await rm(folder, { recursive: true });
  expect(await listPosts(project)).toEqual({ folder: false, posts: [] });
  await expect(readPost(project, "ink")).rejects.toThrow(
    "no content/posts folder",
  );
  await expect(newPost(project, "Ink", today)).rejects.toThrow(
    "no content/posts folder",
  );
  await expect(
    savePost(
      project,
      "ink",
      {
        title: "Ink",
        description: "Ink",
        date: today,
        updated: null,
        tags: [],
        draft: true,
        body: "",
      },
      "",
    ),
  ).rejects.toThrow("no content/posts folder");
});

test("MCP accepts a complete article and returns the saved version", async () => {
  const tools = studioTools(project);
  async function run(name: string, input: Record<string, unknown>) {
    const tool = tools.find((tool) => tool.name === name)!;
    expect(invalidToolInput(tool.inputSchema, input)).toBeNull();
    const result = await tool.run(input);
    if (typeof result !== "string") throw new Error("Expected a text answer.");
    return JSON.parse(result);
  }
  const { slug } = await run("new_post", { title: "The Last Shelf" });
  const post = await run("read_post", { slug });
  const saved = await run("write_post", {
    ...post,
    updated: "",
    tags: "fiction, books",
    draft: false,
  });
  expect(await run("read_post", { slug })).toMatchObject({
    ...saved,
    tags: ["fiction", "books"],
    updated: null,
    draft: false,
  });
  expect((await run("list_posts", {})).posts).toMatchObject([
    { slug, draft: false },
  ]);
});

test("an article's page is the one [slug] page, or none", async () => {
  const pages = join(root, "src", "pages");
  const at = { ...project, pagesDir: pages };
  await mkdir(join(pages, "blog", "[slug]"), { recursive: true });
  await writeFile(join(pages, "index.html"), "<!doctype html>");
  expect(await articleRoute(at, "ink")).toBeNull();
  await writeFile(
    join(pages, "blog", "[slug]", "index.html"),
    "<!doctype html>",
  );
  expect(await articleRoute(at, "ink")).toBe("/blog/ink/");
  // Two pages that could show articles: the studio does not guess.
  await writeFile(join(pages, "[slug].html"), "<!doctype html>");
  expect(await articleRoute(at, "ink")).toBeNull();
});

test.each(["Ink", "Ink's shelf", "Six books, for now.", "Ada & Grace"])(
  "writes %j bare, and reads it back the same",
  async (title) => {
    await writeFile(file("ink"), book);
    const post = await readPost(project, "ink");
    await savePost(project, "ink", { ...post, title }, post.version);
    expect(await readFile(file("ink"), "utf8")).toContain(`title: ${title}\n`);
    expect((await readPost(project, "ink")).title).toBe(title);
  },
);

test("a file written with \\r\\n keeps \\r\\n on every line it saves", async () => {
  await writeFile(file("ink"), book.replace(/\n/g, "\r\n"));
  const post = await readPost(project, "ink");
  await savePost(project, "ink", { ...post, title: "Ink" }, post.version);
  const saved = await readFile(file("ink"), "utf8");
  expect(saved.replace(/\r\n/g, "")).not.toContain("\n");
});

test("an article is deleted at the version read, and undo writes back every byte", async () => {
  // A byte order mark, mixed line endings, no final newline, words outside ASCII.
  const text =
    `\uFEFF${book}`.replace("\n\n", "\r\n\n") + "Caf\u00e9 \u{1F4DA}";
  await writeFile(file("ink"), text);
  await writeFile(file("shelf"), draft);
  const history = new History();
  const files: FileChange[] = [];
  await withSaves(
    "DELETE /api/posts",
    undefined,
    () => deletePost(project, "ink", textHash(text)),
    (file) => files.push(file),
  );
  await expect(readFile(file("ink"))).rejects.toThrow("ENOENT");
  expect(await readFile(file("shelf"), "utf8")).toBe(draft);
  history.record("delete of an article", files);
  await history.undo(project.root, saved);
  expect((await readFile(file("ink"))).equals(Buffer.from(text))).toBe(true);
});

test("deletes nothing when the article changed, is not there, or could not be brought back", async () => {
  await writeFile(file("ink"), book);
  const { version } = await readPost(project, "ink");
  await writeFile(file("ink"), draft);
  await expect(deletePost(project, "ink", version)).rejects.toThrow(
    "This article changed since you opened it, so it was not deleted. Open it again to see what changed, then delete it.",
  );
  await expect(deletePost(project, "ink", "")).rejects.toThrow("changed since");
  expect(await readFile(file("ink"), "utf8")).toBe(draft);
  await expect(deletePost(project, "gone", version)).rejects.toThrow(
    "There is no article named gone.",
  );
  // Latin-1: as text it would come back with other bytes.
  const latin = Buffer.concat([Buffer.from(book), Buffer.from([0xe9])]);
  await writeFile(file("ink"), latin);
  await expect(
    deletePost(project, "ink", (await readPost(project, "ink")).version),
  ).rejects.toThrow("not UTF-8 text");
  expect((await readFile(file("ink"))).equals(latin)).toBe(true);
  await rm(folder, { recursive: true });
  await expect(deletePost(project, "ink", version)).rejects.toThrow(
    "no content/posts folder",
  );
});

test("a delete never leaves content/posts, by name or by link", async () => {
  const outside = join(root, "book.md");
  await writeFile(outside, book);
  const version = textHash(book);
  for (const slug of ["../../book", "..", "", "/book", "a\\b", "Ink", "ink.md"])
    await expect(deletePost(project, slug, version)).rejects.toThrow(
      "file name",
    );
  await symlink(outside, file("ink"));
  await expect(deletePost(project, "ink", version)).rejects.toThrow(
    "regular file",
  );
  await mkdir(file("shelf"));
  await expect(deletePost(project, "shelf", version)).rejects.toThrow(
    "regular file",
  );
  // The folder itself a link to one elsewhere.
  await rm(folder, { recursive: true });
  await mkdir(join(root, "elsewhere"));
  await writeFile(join(root, "elsewhere/ink.md"), book);
  await symlink(join(root, "elsewhere"), folder);
  await expect(deletePost(project, "ink", version)).rejects.toThrow(
    "no content/posts folder",
  );
  expect(await readFile(outside, "utf8")).toBe(book);
  expect(await readFile(join(root, "elsewhere/ink.md"), "utf8")).toBe(book);
});

test("delete_post deletes over MCP, and the save hook hears the file is gone", async () => {
  await writeFile(file("ink"), book);
  const events: SaveEvent[] = [];
  setSaveHook((event) => void events.push(event), project.root);
  const call = async (version: string) =>
    (await answer(
      studioTools(project),
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "delete_post", arguments: { slug: "ink", version } },
      },
      { name: "x", version: "1" },
      "ada",
    )) as { result: { isError: boolean; content: { text: string }[] } };
  try {
    const refused = await call("old");
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0]!.text).toContain("was not deleted");
    expect(events).toEqual([]);
    const done = await call(textHash(book));
    expect(done.result).toEqual({
      isError: false,
      content: [{ type: "text", text: "Deleted content/posts/ink.md." }],
    });
  } finally {
    setSaveHook(null, "/");
  }
  expect(events).toEqual([
    {
      file: "content/posts/ink.md",
      before: book,
      after: null,
      tool: "delete_post",
      user: "ada",
    },
  ]);
  expect((await listPosts(project)).posts).toEqual([]);
});

test("what delete_post tells an agent to do brings the article back exactly", async () => {
  const tools = studioTools(project);
  const run = (name: string, input: Record<string, unknown>) =>
    tools.find((tool) => tool.name === name)!.run(input);
  await writeFile(file("ink"), book.replace(/\n/g, "\r\n"));
  const path = "content/posts/ink.md";
  const { text: source } = (await run("read_file", { path })) as {
    text: string;
  };
  const { version } = await readPost(project, "ink");
  await run("delete_post", { slug: "ink", version });
  await run("write_file", { path, source });
  expect(await readFile(file("ink"), "utf8")).toBe(book.replace(/\n/g, "\r\n"));
});

test("a save and a delete at once: one is refused, and nothing is left behind", async () => {
  for (let i = 0; i < 50; i++) {
    await writeFile(file("ink"), book);
    const post = await readPost(project, "ink");
    const edited = { ...post, title: "New Ink" };
    const jobs = [
      () => savePost(project, "ink", edited, post.version),
      () => deletePost(project, "ink", post.version),
      () => deletePost(project, "ink", post.version),
    ];
    if (i % 2) jobs.reverse();
    const results = await Promise.allSettled(jobs.map((job) => job()));
    expect(results.filter((each) => each.status === "fulfilled")).toHaveLength(
      1,
    );
    for (const each of results)
      if (each.status === "rejected")
        expect(each.reason.message).toMatch(
          /^(This article changed since|There is no article named ink\.$)/,
        );
    // Whichever came first is what the disk holds, with no .tmp beside it.
    const saved =
      results[i % 2 ? results.length - 1 : 0]!.status === "fulfilled";
    expect(await readdir(folder)).toEqual(saved ? ["ink.md"] : []);
    if (saved)
      expect(await readFile(file("ink"), "utf8")).toContain("title: New Ink");
    await rm(file("ink"), { force: true });
  }
});

test("a save whose article was deleted while it was worked out is refused in plain words, and leaves no file", async () => {
  await writeFile(file("ink"), book);
  const post = await readPost(project, "ink");
  await expect(
    watchingWrites(
      (path) => rm(path),
      () =>
        savePost(project, "ink", { ...post, title: "New Ink" }, post.version),
    ),
  ).rejects.toThrow("This article changed since you opened it.");
  expect(await readdir(folder)).toEqual([]);
});

test("a name in another case is not the article, even on a disk that ignores case", async () => {
  await writeFile(file("Shelf"), draft);
  const none = "There is no article named shelf.";
  await expect(readPost(project, "shelf")).rejects.toThrow(none);
  await expect(deletePost(project, "shelf", textHash(draft))).rejects.toThrow(
    none,
  );
  expect(await readdir(folder)).toEqual(["Shelf.md"]);
});

test("delete_post says how to delete an article read_post cannot read", async () => {
  const { description } = studioTools(project).find(
    (tool) => tool.name === "delete_post",
  )!;
  expect(description).toContain("repair its front matter with write_file");
});
