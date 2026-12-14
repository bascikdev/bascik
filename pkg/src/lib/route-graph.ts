/**
 * @module route-graph
 *
 * The route graph: one JSON document that says what a project is made of,
 * for a tool that reads a site without compiling it (an editor, an agent, a
 * script in CI). Printed by `bascik --graph --json` and served by the dev
 * server at `GET /__bascik/graph.json`; both build it here, from the same
 * inputs, so the two documents agree. The schema is documented in
 * `docs/content/cli.md` ("Route graph"); a change to it raises
 * {@link ROUTE_GRAPH_VERSION}.
 *
 * - Pages are the `.html` files under `directory.pages`, read from disk.
 * - A `[param]` template's pages come from its routes script: run once per
 *   template by the CLI, recorded by the dev server when it expanded the
 *   template (`templateRoutesForGraph` in `processing.ts`), never run again
 *   for the graph.
 * - Component uses are the component start tags written in a page's source
 *   and, transitively, in the source of the components it uses (the scan
 *   `bascik --check` runs). A tag a build or server script prints is output,
 *   not source, so it is not counted.
 * - API routes are the files under `directory.api`. Their methods are not
 *   listed: the only exact way to know them is to import the module, which
 *   runs its top-level code.
 * - Exec entries are `pipeline.exec` as configured, without `env` and
 *   `args`, which may hold secrets. Bascik does not know what an exec
 *   script writes (the config declares no outputs), so the graph lists the
 *   entries, not their outputs.
 *
 * Failures that leave the rest of the graph meaningful are reported inside
 * it (a template's `error`, the top-level `errors`); only a pages directory
 * that cannot be read throws.
 *
 * Cost: one read of each page file (16 at a time), the component list
 * (for the endpoint, the dev server's; loaded at most once per component
 * change), one scan of each page and component source (linear in its size),
 * and, per page, a walk of the component graph: O(P·(C + E)) for P pages, C
 * components and E component-to-component uses, plus O(I) for I generated
 * pages. Nothing is cached here: the dev endpoint recomputes per request.
 */

import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { BascikConfig } from "./config.ts";
import { getHttpPath } from "./paths.ts";
import { withBasePath } from "./base-path.ts";
import { getRelativePath, listPages } from "./file-system.ts";
import { withOpenFileSlot } from "./open-file-limit.ts";
import {
  extractCustomTagOccurrences,
  extractUnhyphenatedTagOccurrences,
  maskPreservedSubtrees,
} from "./check.ts";
import { buildApiRouteTree, scanApiRouteFiles } from "./api-routes.ts";
import {
  extractPageRouteParamNames,
  isDynamicPagePath,
  resolveRoutePath,
} from "./routes.ts";
import type { TemplateRoutes } from "./template-routes.ts";
import type { ComponentList, ExecEntry, ExecPhase } from "./types.ts";

/** The schema version of the route graph document. */
export const ROUTE_GRAPH_VERSION = 1;

export interface RouteGraphInstance {
  /** The page's URL, with `base`. */
  url: string;
  /** The params the routes script returned for it. */
  params: Record<string, string | number>;
}

export interface RouteGraphPage {
  /** The page's source file, project-relative. */
  file: string;
  /** Its URL with `base`; a template's keeps its `[param]` segments. */
  route: string;
  /** True for a `[param]` template. */
  dynamic: boolean;
  /** Every component the page uses, directly or through another component, sorted. */
  components: string[];
  /** Why the page could not be read, or why a template generated no pages. */
  error: string | null;
  /** Templates only: the param names, in path order. */
  params?: string[];
  /** Templates only: `ok`, `error`, or `pending` (dev server, not expanded yet). */
  status?: TemplateRoutes["status"];
  /** Templates only: the pages generated from it, in the routes script's order. */
  instances?: RouteGraphInstance[];
  /** Templates only: entries the routes script returned that were skipped, each with its reason. */
  rejected?: string[];
}

export interface RouteGraphComponent {
  /** The tag name. */
  tag: string;
  /** Its `.html` file, project-relative. */
  file: string;
  /** The components its own source uses, sorted. */
  uses: string[];
}

export interface RouteGraphApiRoute {
  /** The route, with `base` (`/api/users/[id]`). */
  route: string;
  /** The route file, project-relative. */
  file: string;
  /** Param names, in path order. */
  params: string[];
}

export interface RouteGraphExec {
  /** The script path, as configured. */
  script: string;
  phase: ExecPhase;
  /** Its `watch` globs (none when it is not set). */
  watch: string[];
}

export interface RouteGraphError {
  /** Which part of the graph is missing: the component list or the API routes. */
  source: "components" | "api";
  message: string;
}

export interface RouteGraph {
  version: typeof ROUTE_GRAPH_VERSION;
  base: string;
  pages: RouteGraphPage[];
  components: RouteGraphComponent[];
  apiRoutes: RouteGraphApiRoute[];
  exec: RouteGraphExec[];
  errors: RouteGraphError[];
}

/** Everything the graph is built from, gathered by {@link collectRouteGraph}. */
export interface RouteGraphInput {
  projectRoot: string;
  base: string;
  /** Page files (absolute), with their source, or the reason it could not be read. */
  pages: (
    { path: string; html: string } | { path: string; readError: string }
  )[];
  /** Component tag → absolute file and source. */
  components: { tag: string; path: string; html: string }[];
  /** The routes of a template (absolute page path). */
  templateRoutes: (pagePath: string) => TemplateRoutes;
  apiRoutes: { path: string; filePath: string; paramNames: string[] }[];
  exec: ExecEntry[];
  errors: RouteGraphError[];
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The components written in `html`, by name, among `names`. */
const componentTagsIn = (html: string, names: Set<string>): Set<string> => {
  const masked = maskPreservedSubtrees(html);
  const found = new Set<string>();
  for (const { tag } of extractCustomTagOccurrences(masked))
    if (names.has(tag)) found.add(tag);
  for (const { tag } of extractUnhyphenatedTagOccurrences(masked, names))
    found.add(tag);
  return found;
};

/** Builds the graph document from gathered inputs. Pure: reads nothing. */
export const buildRouteGraph = (input: RouteGraphInput): RouteGraph => {
  const toProjectPath = (path: string) =>
    relative(input.projectRoot, path).replace(/\\/g, "/");
  const names = new Set(input.components.map((c) => c.tag));

  // Each component's direct uses, scanned once: O(component source).
  const usesOf = new Map<string, Set<string>>();
  for (const { tag, html } of input.components) {
    const uses = componentTagsIn(html, names);
    uses.delete(tag);
    usesOf.set(tag, uses);
  }

  // A page's direct uses and everything they use, walked breadth first.
  // Each component is visited once per page: O(C + E). A cycle (an error
  // the compiler reports) stops at the visited set.
  const closure = (direct: Set<string>): string[] => {
    const seen = new Set(direct);
    const queue = [...direct];
    for (let i = 0; i < queue.length; i++)
      for (const next of usesOf.get(queue[i]) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    return [...seen].sort();
  };

  const urlFor = (relativePagePath: string) =>
    withBasePath(getHttpPath(relativePagePath), input.base);

  const pages: RouteGraphPage[] = [];
  const sortedPages = [...input.pages].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  for (const page of sortedPages) {
    const relativePagePath = getRelativePath(page.path, "pages");
    const readError = "readError" in page ? page.readError : null;
    const entry: RouteGraphPage = {
      file: toProjectPath(page.path),
      route: urlFor(relativePagePath),
      dynamic: isDynamicPagePath(page.path),
      components:
        "html" in page ? closure(componentTagsIn(page.html, names)) : [],
      error: readError,
    };
    if (entry.dynamic) {
      const routes: TemplateRoutes = readError
        ? { status: "error", error: readError, rejected: [] }
        : input.templateRoutes(page.path);
      entry.params = extractPageRouteParamNames(page.path);
      entry.status = routes.status;
      entry.instances =
        routes.status === "ok"
          ? routes.routes.map((params) => ({
              url: urlFor(resolveRoutePath(relativePagePath, params)),
              params,
            }))
          : [];
      entry.rejected = routes.status === "pending" ? [] : routes.rejected;
      if (routes.status === "error") entry.error = routes.error;
    }
    pages.push(entry);
  }

  return {
    version: ROUTE_GRAPH_VERSION,
    base: input.base,
    pages,
    components: input.components
      .map(({ tag, path }) => ({
        tag,
        file: toProjectPath(path),
        uses: [...(usesOf.get(tag) ?? [])].sort(),
      }))
      .sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0)),
    apiRoutes: input.apiRoutes.map((route) => ({
      route: route.path,
      file: toProjectPath(route.filePath),
      params: route.paramNames,
    })),
    exec: input.exec.map((entry) => ({
      script: entry.script,
      phase: entry.phase ?? "pre",
      watch:
        entry.watch === undefined
          ? []
          : Array.isArray(entry.watch)
            ? entry.watch
            : [entry.watch],
    })),
    errors: input.errors,
  };
};

/**
 * Gathers the inputs from disk and config and builds the graph.
 * `templateRoutes` says how a template's routes are known: run now
 * (`bascik --graph`) or read from what the dev server recorded. Throws only
 * when the pages directory cannot be read.
 */
export const collectRouteGraph = async (options: {
  templateRoutes: (pagePath: string) => Promise<TemplateRoutes>;
  /** The component list: loaded by the CLI, the dev server's current one for the endpoint. */
  componentList: () => Promise<ComponentList>;
}): Promise<RouteGraph> => {
  const projectRoot = process.cwd();
  const errors: RouteGraphError[] = [];

  // Absolute paths, so the graph names a page the same way wherever the
  // pages directory is configured.
  const pagePaths = (await listPages()).map((path) =>
    resolve(projectRoot, path),
  );
  // O(P) reads, at most OPEN_FILE_SLOTS (16) files open at once, shared
  // with everything else the process reads.
  const pages: RouteGraphInput["pages"] = await Promise.all(
    pagePaths.map((path) =>
      withOpenFileSlot(() => readFile(path, "utf8")).then(
        (html) => ({ path, html }),
        // Listed, then deleted or unreadable before this read.
        (error: unknown) => ({ path, readError: messageOf(error) }),
      ),
    ),
  );
  // One template at a time: for the CLI each is a routes script in a child
  // process, and it runs at most one.
  const routesByPage = new Map<string, TemplateRoutes>();
  for (const page of pages)
    if ("html" in page && isDynamicPagePath(page.path))
      routesByPage.set(page.path, await options.templateRoutes(page.path));

  let components: RouteGraphInput["components"] = [];
  try {
    components = Object.entries(await options.componentList()).map(
      ([tag, component]) => ({
        tag,
        path: resolve(projectRoot, component.fileName ?? ""),
        // The file as written: `fileContent` may be minified.
        html: component.scriptDependenciesContent ?? component.fileContent,
      }),
    );
  } catch (error) {
    // Two files with one tag name, an unreadable root: no component is known.
    errors.push({ source: "components", message: messageOf(error) });
  }

  let apiRoutes: RouteGraphInput["apiRoutes"] = [];
  try {
    const apiDir = resolve(projectRoot, BascikConfig.directory.api);
    apiRoutes = buildApiRouteTree(
      await scanApiRouteFiles(apiDir),
      apiDir,
      BascikConfig.base,
    );
  } catch (error) {
    // Two files for one route, an ambiguous catch-all: the server refuses them too.
    errors.push({ source: "api", message: messageOf(error) });
  }

  return buildRouteGraph({
    projectRoot,
    base: BascikConfig.base,
    pages,
    components,
    templateRoutes: (path) => routesByPage.get(path) ?? { status: "pending" },
    apiRoutes,
    exec: BascikConfig.pipeline.exec ?? [],
    errors,
  });
};
