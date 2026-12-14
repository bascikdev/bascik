/**
 * @module template-routes
 *
 * What one `[param]` page template's routes script produced, in the shape the
 * route graph (`route-graph.ts`) reports. `bascik --graph` runs each script
 * once; the dev server records the outcome of its own run as it expands a
 * template (`processing.ts`), so its graph never runs a script again.
 */

import type { ExecuteRoutesResult } from "./routes.ts";

export type TemplateRoutes =
  | {
      /** The script ran: `routes` are the params of each page it generates, in its order. */
      status: "ok";
      routes: Record<string, string | number>[];
      /** Entries it returned that were skipped, each with its reason. */
      rejected: string[];
    }
  | {
      /** The script, or reading the template, failed: no page is generated. */
      status: "error";
      error: string;
      rejected: string[];
    }
  | {
      /** The dev server has not expanded this template yet (a file just added). */
      status: "pending";
    };

/** The outcome of one `executeRoutesScript` call. */
export const templateRoutesFromResult = (
  result: ExecuteRoutesResult,
): TemplateRoutes =>
  result.failure !== undefined
    ? {
        status: "error",
        error: result.failure,
        rejected: result.rejected ?? [],
      }
    : {
        status: "ok",
        routes: (result.routes ?? []).map((route) => route.params),
        rejected: result.rejected ?? [],
      };

/** A template whose script threw (`onRoutesScriptError: 'error'`) or could not be read. */
export const templateRoutesFromError = (error: unknown): TemplateRoutes => ({
  status: "error",
  error: error instanceof Error ? error.message : String(error),
  rejected: [],
});
