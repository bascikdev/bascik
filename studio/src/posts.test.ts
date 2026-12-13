import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { invalidToolInput } from "./mcp.ts";
import {
  articleRoute,
  listPosts,
  newPost,
  readPost,
  savePost,
  type Post,
} from "./posts.ts";
import { openProject, watchingWrites, type Project } from "./project.ts";
import { textHash } from "./source.ts";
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
