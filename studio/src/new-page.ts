/**
 * Insert, New page: a page named in plain words, made from the site's own
 * layout so it has the site's header, footer and styles from the start.
 *
 * The rules:
 * - The name is the page's heading, as typed (trimmed, 1 to 60 characters,
 *   with at least one letter or digit). Its file name is the name in
 *   lowercase words joined by hyphens, accents dropped: "Our Menu" is
 *   `our-menu.html`, "Café hours" is `cafe-hours.html`. A name whose file
 *   is taken is refused, saying which page has it; nothing is replaced.
 * - The layout is a page of the site's: the one the person is looking at
 *   when it is a page with a `<main>`, else the home page (`index.html`).
 *   Everything outside its `<main>` is kept byte for byte (head, header,
 *   footer); the main's attributes are kept and its content becomes one
 *   `<h1>` with the name. A `<title>` holding plain text gets the name too.
 *   Titles a build script writes (an SEO helper) are the script's: they
 *   are kept as they are, and the answer says so, so the person knows to
 *   change them.
 * - A layout page with no `<main>` is refused with what to do: the studio
 *   does not guess where a page's own content starts.
 */
import { addPage, pageExists, readPage, type Project } from "./project.ts";
import { parseSource, walk } from "./source.ts";

export const MAX_TITLE = 60;

/** The file name for a page title, or an error that says what to change. */
export function pageFileName(title: string): string {
  const name = title.trim();
  if (name.length === 0) throw new Error("Give the page a name.");
  if (name.length > MAX_TITLE) {
    throw new Error(
      `A page name is at most ${MAX_TITLE} characters; that one is ${name.length}.`,
    );
  }
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug === "") {
    throw new Error("A page name needs at least one letter or number.");
  }
  return `${slug}.html`;
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The new page's source from a layout page's. Throws when the layout has
 * no `<main>`. `titled` says whether a plain `<title>` took the name.
 */
export function pageFromLayout(
  layout: string,
  layoutName: string,
  title: string,
): { source: string; titled: boolean } {
  const name = title.trim();
  const elements = [...walk(parseSource(layout))];
  const main = elements.find(
    (element) => element.tag === "main" && element.closed === "tag",
  );
  if (!main) {
    throw new Error(
      `${layoutName} has no <main> element, so the studio cannot tell its own content from the site's layout. Open a page that has one, or ask your assistant to make the page.`,
    );
  }
  // The heading is indented one step past the main's own line.
  const lineStart = layout.lastIndexOf("\n", main.start) + 1;
  const indent = /^[ \t]*/.exec(layout.slice(lineStart))![0];
  const step = indent.includes("\t") ? "\t" : "  ";
  const content = `\n${indent}${step}<h1>${escapeHtml(name)}</h1>\n${indent}`;
  let source =
    layout.slice(0, main.startTagEnd) + content + layout.slice(main.contentEnd);
  // A plain <title> (text only) before the main takes the name.
  const titleElement = elements.find(
    (element) =>
      element.tag === "title" &&
      element.closed === "tag" &&
      element.end <= main.start,
  );
  let titled = false;
  if (titleElement) {
    const text = layout.slice(
      titleElement.startTagEnd,
      titleElement.contentEnd,
    );
    if (!/[<&]/.test(text)) {
      source =
        source.slice(0, titleElement.startTagEnd) +
        escapeHtml(name) +
        source.slice(titleElement.contentEnd);
      titled = true;
    }
  }
  return { source, titled };
}

/**
 * Make the page: `from` is the page the person is looking at, used as the
 * layout when it has a `<main>`; else the home page. Answers the new page's
 * name and a note when its search title is a build script's.
 */
export async function createPage(
  project: Project,
  title: string,
  from?: string,
): Promise<{ page: string; layout: string; note: string }> {
  const page = pageFileName(title);
  const taken = `There is already a page ${page}. Give the new page another name.`;
  if (pageExists(project, page)) throw new Error(taken);
  // A name that is not a page's (a dynamic route, a typo) is skipped.
  const exists = (each: string): boolean => {
    try {
      return pageExists(project, each);
    } catch {
      return false;
    }
  };
  const candidates = [from, "index.html"].filter(
    (each): each is string => typeof each === "string" && exists(each),
  );
  if (candidates.length === 0) {
    throw new Error(
      "The site has no home page (index.html) to take its layout from. Ask your assistant to make the page.",
    );
  }
  let made: { source: string; titled: boolean } | null = null;
  let layout = "";
  let problem: Error | null = null;
  for (const candidate of candidates) {
    try {
      made = pageFromLayout(
        await readPage(project, candidate),
        candidate,
        title,
      );
      layout = candidate;
      break;
    } catch (error) {
      problem ??= error as Error;
    }
  }
  if (!made) throw problem!;
  await addPage(project, page, made.source, taken);
  return {
    page,
    layout,
    note: made.titled
      ? ""
      : `Its title in search results is still the one ${layout} has. Ask your assistant to give it its own.`,
  };
}
