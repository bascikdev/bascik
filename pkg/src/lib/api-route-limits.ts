/**
 * @module api-route-limits
 *
 * The body and time limits the config sets for API routes. The Node server
 * reads them on each request; `readSiteGraph` writes the body limit into each
 * route of the graph, for a host that has no config at request time.
 */

import { withBasePath } from "./base-path.ts";
import { BascikConfig } from "./config.ts";
import type { ApiRouteLimits } from "./types.ts";

/**
 * The `http.apiRoutes` entry for a route, by its path as the route table
 * holds it (with `base`). Keys are written without `base`.
 */
export const apiRouteLimits = (
  routePath: string,
  base = BascikConfig.base,
): ApiRouteLimits => {
  const map = BascikConfig.http?.apiRoutes;
  if (!map) return {};
  for (const [route, limits] of Object.entries(map)) {
    if (withBasePath(route, base) === routePath) return limits ?? {};
  }
  return {};
};

/**
 * The effective `http.maxBodySize`; 0 means unlimited. Config validation
 * rejects anything but a whole number of bytes; a value that reaches here
 * anyway keeps the 1 MB default, since a string or NaN compares false both
 * ways and would turn the limit off.
 */
export const resolveMaxBodySize = (): number => {
  const configured: unknown = BascikConfig.http?.maxBodySize;
  return typeof configured === "number" && !Number.isNaN(configured)
    ? configured
    : 1048576;
};
