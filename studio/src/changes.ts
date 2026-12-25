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
import { changedMarks } from "./changed-marks.ts";
import { writtenSoFar } from "./saves.ts";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pagesUsing } from "./review/scope.ts";
import { pagesLinking } from "./tokens.ts";
import { temporaryName, type Project } from "./project.ts";
import { loadCanvas, openPage } from "./canvas.ts";
import { isTemplate, sortPages } from "./page-order.ts";
import { loadSelection } from "./selection.ts";

export interface Change {
  /** Different for every change: the canvas acts once per id. */
  id: string;
  at: string;
  /** The pages it changed, as page names (index.html). */
  pages: string[];
  /**
   * Where on those pages: the source positions of the elements it touched
   * (changed-marks.ts), at most MAX_MARKS a file and MAX_CHANGE_MARKS in
   * all. Empty when the tool's writes were not kept, or touched no element.
   */
  marks: string[];
}

/** The most positions one change names. */
export const MAX_CHANGE_MARKS = 24;

/** The positions the running tool's writes touched, in the files' order. */
function marksOf(project: Project): string[] {
  const marks: string[] = [];
  for (const { path, before, after } of writtenSoFar()) {
    if (!path.endsWith(".html") || before === null || after === null) continue;
    try {
      marks.push(
        ...changedMarks(
          before,
          after,
          relative(project.root, path).split(sep).join("/"),
        ),
      );
    } catch {
      // A source that cannot be read as HTML has no positions: the frame's
      // title still says the page changed.
    }
  }
  return [...new Set(marks)].slice(0, MAX_CHANGE_MARKS);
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
  await openIfNoneShown(project, pages);
  const change: Change = {
    id: `${Date.now()}-${process.pid}-${count++}`,
    at: new Date().toISOString(),
    pages,
    marks: marksOf(project),
  };
  const file = changeFile(project);
  await mkdir(dirname(file), { recursive: true });
  const temporary = temporaryName(file);
  await writeFile(temporary, JSON.stringify(change));
  await rename(temporary, file);
}

/**
 * Under R2 (src/canvas.ts) most pages have no frame, so a change could
 * land out of sight. The rule: when no frame shows any changed page and
 * the person has nothing selected, the first changed page in R1 order
 * (src/page-order.ts) is opened (its frame added and saved). A template is
 * many pages, and which to show is not known, so it is never the one opened.
 * Never more than one frame per change.
 */
async function openIfNoneShown(
  project: Project,
  pages: readonly string[],
): Promise<void> {
  const shown = new Set((await loadCanvas(project)).map((frame) => frame.page));
  if (pages.some((page) => shown.has(page))) return;
  const selection = await loadSelection(project).catch(() => null);
  if (selection?.at) return;
  const first = sortPages(pages).find((page) => !isTemplate(page));
  if (first) await openPage(project, first);
}

/** The last change, or null when there is none or it cannot be read. */
export async function lastChange(project: Project): Promise<Change | null> {
  const file = changeFile(project);
  if (!existsSync(file)) return null;
  try {
    const change = JSON.parse(await readFile(file, "utf8")) as Change;
    if (typeof change.id !== "string" || !Array.isArray(change.pages)) {
      return null;
    }
    // A file from before marks were kept has none.
    const marks = Array.isArray(change.marks)
      ? change.marks.filter((each): each is string => typeof each === "string")
      : [];
    return { ...change, marks: marks.slice(0, MAX_CHANGE_MARKS) };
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

/**
 * A request to show the person a frame (open_page): the canvas fits its
 * view to the frame once per id, as it shows a change once per id. Kept in
 * `.bascik/studio/opened.json`, written whole.
 */
export interface OpenRequest {
  id: string;
  frame: string;
}

const openFile = (project: Project): string =>
  join(project.root, ".bascik", "studio", "opened.json");

export async function noteOpen(project: Project, frame: string): Promise<void> {
  const request: OpenRequest = {
    id: `${Date.now()}-${process.pid}-${count++}`,
    frame,
  };
  const file = openFile(project);
  await mkdir(dirname(file), { recursive: true });
  const temporary = temporaryName(file);
  await writeFile(temporary, JSON.stringify(request));
  await rename(temporary, file);
}

/** The last open request, or null when there is none or it cannot be read. */
export async function lastOpen(project: Project): Promise<OpenRequest | null> {
  const file = openFile(project);
  if (!existsSync(file)) return null;
  try {
    const request = JSON.parse(await readFile(file, "utf8")) as OpenRequest;
    return typeof request.id === "string" && typeof request.frame === "string"
      ? request
      : null;
  } catch {
    return null;
  }
}
