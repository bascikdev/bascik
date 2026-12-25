/**
 * Where a review finding comes from, so an agent knows whose job it is.
 *
 * - "this page": the element is in the page's own file, or in a component
 *   that only this page uses (directly or through other components). A
 *   finding with no source position (the page scrolls sideways) is the
 *   page's too.
 * - "shared": the element is in a component that other pages use too, in
 *   one of the component folders the project's config names, inside the
 *   project's folder or not (`../components`): those are the project's own,
 *   so the fix goes in the component and every page using it improves (the
 *   owner's rule, 11 Dec 2026). `usedByPages` says how many pages use it.
 * - "outside the project": the element's file is outside the project's
 *   folder and outside every component folder its config names (a package's
 *   file, say): shared with other sites, so an agent asks before changing it.
 *
 * A file inside the project that is neither the page nor in a component
 * folder is "shared" (`usedByPages` null): the studio cannot tell who else
 * uses it.
 */
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
  listComponents,
  listSitePages,
  sitePageFile,
  type Project,
} from "../project.ts";
import { withoutComments } from "../source.ts";

export type Scope = "this page" | "shared" | "outside the project";

/** A component tag: lowercase words joined by hyphens, at least two. */
const TAG = /<([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/g;

/**
 * The component tags a file uses. A tag in a comment is a note, not a use.
 * One in a script counts: a build script returns the tags it draws.
 */
const tagsIn = (source: string): Set<string> =>
  new Set([...withoutComments(source).matchAll(TAG)].map((match) => match[1]!));

/**
 * For each component, the pages that use it, directly or through other
 * components. O(size of every page and component + pages × components).
 */
export async function pagesUsing(
  project: Project,
): Promise<Map<string, Set<string>>> {
  const components = await listComponents(project);
  const uses = new Map<string, Set<string>>();
  for (const component of components) {
    uses.set(
      component.name,
      tagsIn(await readFile(join(project.root, component.path), "utf8")),
    );
  }
  const result = new Map<string, Set<string>>();
  for (const name of uses.keys()) result.set(name, new Set());
  // Dynamic route templates count as pages: a block in blog/[slug] is on
  // every post.
  for (const page of await listSitePages(project)) {
    const seen = new Set<string>();
    const stack = [
      ...tagsIn(await readFile(sitePageFile(project, page), "utf8")),
    ];
    while (stack.length > 0) {
      const name = stack.pop()!;
      if (seen.has(name) || !uses.has(name)) continue;
      seen.add(name);
      result.get(name)!.add(page);
      stack.push(...uses.get(name)!);
    }
  }
  return result;
}

const inside = (dir: string, path: string): boolean =>
  path === dir || path.startsWith(dir + sep);

/**
 * The scope of a finding's file (from the project's folder, as review
 * positions write it) for a review of `page`.
 */
export function scopeOf(
  project: Project,
  page: string,
  file: string | null,
  using: Map<string, Set<string>>,
): { scope: Scope; usedByPages: number | null } {
  if (file === null) return { scope: "this page", usedByPages: null };
  const path = resolve(project.root, file);
  if (inside(project.pagesDir, path)) {
    return { scope: "this page", usedByPages: null };
  }
  const root = project.componentRoots.find((each) => inside(each, path));
  if (!root) {
    return inside(project.root, path)
      ? { scope: "shared", usedByPages: null }
      : { scope: "outside the project", usedByPages: null };
  }
  const name = path.slice(path.lastIndexOf(sep) + 1, -".html".length);
  const pages = using.get(name) ?? new Set<string>();
  const others = [...pages].filter((each) => each !== page);
  return others.length === 0
    ? { scope: "this page", usedByPages: pages.size }
    : { scope: "shared", usedByPages: pages.size };
}
