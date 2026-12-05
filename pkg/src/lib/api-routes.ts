/**
 * @module api-routes
 *
 * File-based API Routing Engine
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Scans and matches routes in `directory.api` (default 'src/api').
 * Route paths map to `/api/...`, respecting `base` prefix if set.
 * Dynamic segments use the same `[param]` syntax as page routes.
 * A final `[...name]` segment is a required catch-all (one or more remaining
 * segments, captured as `string[]`).
 * Precedence: static, then `[param]`, then catch-all.
 * Duplicate route definitions, malformed catch-alls, and ambiguous catch-all
 * pairs throw an explicit error naming the files involved.
 */

import { readdir } from "node:fs/promises";
import { join, relative, extname } from "node:path";
import { existsSync } from "node:fs";
import { withBasePath } from "./base-path.ts";
import { shouldLog } from "./log-level.ts";
import type { LoggingOptions } from "./types.ts";
import { trimSlashes } from "./slashes.ts";
import {
  extractApiRouteParamNames,
  findApiRoutePatternProblems,
  InvalidApiPathError,
  isDynamicRoute,
  matchApiRoute,
  normalizeApiRouteDefinition,
  sortApiRoutes,
  type ApiRouteDefinition,
  type ApiRouteMatch,
  type ApiRouteParams,
} from "./route-matching.ts";

// The matcher itself is host-neutral and lives in `route-matching.ts` so a
// serverless function can run it without this module's filesystem imports.
export {
  matchApiRoute,
  normalizeApiRouteDefinition,
  sortApiRoutes,
  findApiRoutePatternProblems,
  InvalidApiPathError,
};
export type { ApiRouteDefinition, ApiRouteMatch, ApiRouteParams };

/**
 * Normalizes an API route file path relative to the api directory into a route path.
 * e.g.
 * - 'health.ts' -> '/api/health'
 * - 'users/index.ts' -> '/api/users'
 * - 'users/[id].ts' -> '/api/users/[id]'
 * - '[...path].ts' -> '/api/[...path]'
 * - 'index.ts' -> '/api'
 */
export const fileToApiRoutePath = (relPath: string, basePath = "/"): string => {
  const normalized = relPath.replace(/\\/g, "/");
  const withoutExt = normalized.replace(/\.[a-zA-Z0-9]+$/, "");

  let routeSegment: string;
  if (withoutExt === "index" || withoutExt === "") {
    routeSegment = "/api";
  } else if (withoutExt.endsWith("/index")) {
    routeSegment = `/api/${withoutExt.slice(0, -"/index".length)}`;
  } else {
    routeSegment = `/api/${withoutExt}`;
  }

  // Ensure clean leading slash and no trailing slash except root
  routeSegment = "/" + trimSlashes(routeSegment);
  return withBasePath(routeSegment, basePath);
};

/**
 * Builds the list of sorted API route definitions from a list of absolute file paths.
 * Throws an error if duplicate routes resolve to the same route path.
 */
export const buildApiRouteTree = (
  filePaths: string[],
  apiDir: string,
  basePath = "/",
): ApiRouteDefinition[] => {
  const routesByPath = new Map<
    string,
    { route: ApiRouteDefinition; filePaths: string[] }
  >();
  // Normalize apiDir with forward slashes for relative pathing
  const normalizedApiDir = apiDir.replace(/\\/g, "/");

  for (const filePath of filePaths) {
    const normalizedFilePath = filePath.replace(/\\/g, "/");
    let rel: string;
    if (normalizedFilePath.startsWith(normalizedApiDir + "/")) {
      rel = normalizedFilePath.slice(normalizedApiDir.length + 1);
    } else {
      rel = relative(apiDir, filePath);
    }

    const routePath = fileToApiRoutePath(rel, basePath);

    const isDynamic = isDynamicRoute(routePath);
    const paramNames = isDynamic ? extractApiRouteParamNames(routePath) : [];

    const routeDef: ApiRouteDefinition = {
      path: routePath,
      filePath,
      paramNames,
      isDynamic,
    };

    const existing = routesByPath.get(routePath);
    if (existing) {
      existing.filePaths.push(filePath);
    } else {
      routesByPath.set(routePath, { route: routeDef, filePaths: [filePath] });
    }
  }

  // Check for duplicates
  for (const [routePath, entry] of routesByPath.entries()) {
    if (entry.filePaths.length > 1) {
      const fileList = entry.filePaths.map((f) => `  - ${f}`).join("\n");
      throw new Error(
        `Duplicate API route "${routePath}" declared in multiple files:\n${fileList}`,
      );
    }
  }

  const routes = Array.from(routesByPath.values()).map((e) => e.route);

  // Catch-all validity and ambiguity are checked on the whole table so the
  // error is the same regardless of discovery order.
  const problems = findApiRoutePatternProblems(routes);
  if (problems.length > 0) {
    const detail = problems
      .map(
        (p) => `${p.message}\n${p.filePaths.map((f) => `  - ${f}`).join("\n")}`,
      )
      .join("\n");
    throw new Error(`Invalid API route patterns:\n${detail}`);
  }

  return sortApiRoutes(routes);
};

/**
 * The file extensions an API route may use: the same script extensions
 * components and `bascik.config.*` accept. Node strips types from `.ts` and
 * `.mts` natively, so both load without a build step.
 */
export const API_ROUTE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs"] as const;

/**
 * A script file in the API folder that is never a route: a type declaration
 * (`types.d.ts`) or a test beside its route (`contact.test.ts`,
 * `contact.spec.mts`), the same files the page-script watcher skips.
 */
const isNonRouteScript = (name: string): boolean =>
  /\.d\.[cm]?ts$/i.test(name) || /\.(?:test|spec)\.[a-z]+$/i.test(name);

/**
 * Recursively scans directory for API route source files (.ts, .mts, .js,
 * .mjs), skipping declaration and test files (`isNonRouteScript`).
 */
export const scanApiRouteFiles = async (dir: string): Promise<string[]> => {
  if (!existsSync(dir)) {
    return [];
  }

  const results: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await scanApiRouteFiles(fullPath)));
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      if (
        (API_ROUTE_EXTENSIONS as readonly string[]).includes(ext) &&
        !isNonRouteScript(entry.name)
      ) {
        results.push(fullPath);
      }
    }
  }

  return results.sort();
};

/**
 * Whether `bascik --build` should print the static-build API route warning.
 * It is a warning, so `--quiet` (level `warn`) keeps it; `--log-level error`
 * or `silent` hides it, and `logging.staticApiRouteWarning: false` turns it
 * off for a project that only runs with `bascik --server`.
 */
export const shouldWarnStaticApiRoutes = (
  logging: Partial<LoggingOptions> | undefined,
): boolean =>
  logging?.staticApiRouteWarning !== false && shouldLog(logging?.level, "warn");

/**
 * Whether a base-relative pathname is in the `/api` URL space that API routes
 * are served under (`/api` itself or anything below it).
 */
export const isApiPathname = (baseRelativePathname: string): boolean =>
  baseRelativePathname === "/api" || baseRelativePathname.startsWith("/api/");

/**
 * Format warning for static builds when API routes are present in src/api.
 */
export const formatApiRouteWarning = (
  routes: string[],
  apiDir = "src/api",
): string => {
  const count = routes.length;
  const routeList = routes.join(", ");
  return (
    `warning: ${count} API route${count === 1 ? "" : "s"} found in ${apiDir}/ but static builds cannot serve them.\n` +
    `  Deploy with \`bascik --server\`, build a serverless bundle with \`bascik --build --target <name>\`, or port them to your host's function runtime.\n` +
    `  Set \`logging.staticApiRouteWarning: false\` if this project only runs with \`bascik --server\`.\n` +
    `  Routes: ${routeList}`
  );
};
