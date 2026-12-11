/**
 * The last change an agent made through a tool, kept in a file so the
 * canvas (another process) can show the person where it landed: the frames
 * of the pages it changed come into view and their titles say "changed".
 *
 * Which pages a file change affects: a page file is that page; a file in a
 * component folder (the template or a file beside it, such as links.ts) is
 * every page that uses that component, directly or through other
 * components (`pagesUsing`); a stylesheet in the pages folder is every page
 * that links it, itself or through a component (`pagesLinking`, so a token
 * change shows on the pages it restyles). Any other file (a shared script)
 * names no page: the canvas shows nothing for it.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pagesUsing } from "./review/scope.ts";
import { pagesLinking } from "./tokens.ts";
import { temporaryName, type Project } from "./project.ts";

export interface Change {
  /** Different for every change: the canvas acts once per id. */
  id: string;
  at: string;
  /** The pages it changed, as page names (index.html). */
  pages: string[];
}

const changeFile = (project: Project): string =>
  join(project.root, ".bascik", "studio", "changed.json");

let count = 0;

/** The pages that `files` (absolute, or from the project's folder) affect. */
export async function pagesOf(
  project: Project,
  files: readonly string[],
): Promise<string[]> {
  const pages = new Set<string>();
  let using: Map<string, Set<string>> | null = null;
  const inside = (dir: string, path: string) => path.startsWith(dir + sep);
  for (const file of files) {
    const path = resolve(project.root, file);
    if (inside(project.pagesDir, path)) {
      if (path.endsWith(".html")) {
        pages.add(relative(project.pagesDir, path).split(sep).join("/"));
      } else if (path.endsWith(".css")) {
        for (const page of await pagesLinking(project, path)) pages.add(page);
      }
      continue;
    }
    const root = project.componentRoots.find((each) => inside(each, path));
    if (!root) continue;
    // A template is named for its component; a file beside it is in its
    // folder, the first folder under the root.
    const name = path.endsWith(".html")
      ? basename(path, ".html")
      : relative(root, path).split(sep)[0]!;
    using ??= await pagesUsing(project);
    for (const page of using.get(name) ?? []) pages.add(page);
  }
  return [...pages].sort();
}

/** Record that an agent changed `files`. Nothing is written when no page is affected. */
export async function noteChange(
  project: Project,
  files: readonly string[],
): Promise<void> {
  const pages = await pagesOf(project, files);
  if (pages.length === 0) return;
  const change: Change = {
    id: `${Date.now()}-${process.pid}-${count++}`,
    at: new Date().toISOString(),
    pages,
  };
  const file = changeFile(project);
  await mkdir(dirname(file), { recursive: true });
  const temporary = temporaryName(file);
  await writeFile(temporary, JSON.stringify(change));
  await rename(temporary, file);
}

/** The last change, or null when there is none or it cannot be read. */
export async function lastChange(project: Project): Promise<Change | null> {
  const file = changeFile(project);
  if (!existsSync(file)) return null;
  try {
    const change = JSON.parse(await readFile(file, "utf8")) as Change;
    return typeof change.id === "string" && Array.isArray(change.pages)
      ? change
      : null;
  } catch {
    return null;
  }
}

/**
 * `answer`, after telling the canvas about `files`. A failure to tell it
 * does not undo the change or hide it: the answer says the change was made
 * and the canvas was not told.
 */
export async function told(
  project: Project,
  files: readonly string[],
  answer: string,
): Promise<string> {
  try {
    await noteChange(project, files);
    return answer;
  } catch (error) {
    return `${answer}\n(The canvas was not told, so it will not bring the frame into view: ${(error as Error).message})`;
  }
}
