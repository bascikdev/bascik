/**
 * @module route-graph-dev
 *
 * `GET /__bascik/graph.json` on the dev server: the route graph
 * (`route-graph.ts`) from the live dev state. A template's pages are the ones
 * the dev server generated when it last expanded it, so the graph runs no
 * routes script. Recomputed on every request (nothing to invalidate, never
 * stale): one read of each page file plus the scans `route-graph.ts` costs,
 * against the component list the dev server holds (loaded once after a
 * component change when no rebuild has loaded it).
 * The production server answers 404 for the path (`server.ts`).
 */

import { mem } from "./mem.ts";
import { getBootFailure } from "./boot-failure.ts";

/** The endpoint's path, below `base`. */
export const ROUTE_GRAPH_PATH = "/__bascik/graph.json";

export interface RouteGraphResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const json = (
  status: number,
  value: unknown,
  extra: Record<string, string> = {},
): RouteGraphResponse => ({
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    // Always read fresh: the graph changes with every saved file.
    "cache-control": "no-store",
    ...extra,
  },
  body: JSON.stringify(value, null, 2),
});

/**
 * The response for one request. Rules: while the first build runs, 503 with
 * `Retry-After: 1` (the templates are not expanded yet, so the graph would
 * say a site has fewer pages than it has); a pages directory that cannot be
 * read, 500 with the reason; otherwise 200 with the graph. Never rejects.
 */
export const devRouteGraphResponse = async (): Promise<RouteGraphResponse> => {
  if (mem.isBooting && !getBootFailure())
    return json(
      503,
      { error: "The dev server is still building the site. Retry shortly." },
      { "retry-after": "1" },
    );
  try {
    // The dev server's list, or one load shared by every request until the
    // next component change (an edit to a component no page uses rebuilds
    // nothing, so nothing else would load it). A list that fails to load is
    // the graph's `components` error, as in `bascik --graph`.
    const { sharedComponentList } = await import("./components.ts");
    const { collectRouteGraph } = await import("./route-graph.ts");
    const { templateRoutesForGraph } = await import("./processing.ts");
    const graph = await collectRouteGraph({
      templateRoutes: async (pagePath) =>
        templateRoutesForGraph.get(pagePath) ?? { status: "pending" },
      componentList: sharedComponentList,
    });
    return json(200, graph);
  } catch (error) {
    return json(500, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
