// The journal's posts: Markdown files in content/posts, each with a title,
// a date, a summary and tags in its front matter. Read at build time by the
// journal's pages.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Post {
  slug: string;
  title: string;
  date: string;
  summary: string;
  tags: string[];
  body: string;
}

const FOLDER = join(process.cwd(), "content", "posts");

/** Every post, newest first. */
export function posts(): Post[] {
  return readdirSync(FOLDER)
    .filter((file) => file.endsWith(".md"))
    .map((file) => {
      const text = readFileSync(join(FOLDER, file), "utf8");
      const [, head = "", body = ""] =
        /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
      const field = (name: string) =>
        new RegExp(`^${name}: (.*)$`, "m").exec(head)?.[1]?.trim() ?? "";
      return {
        slug: file.replace(/\.md$/, ""),
        title: field("title"),
        date: field("date"),
        summary: field("description"),
        tags: field("tags")
          .replace(/^\[|\]$/g, "")
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        body: body.trim(),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}
