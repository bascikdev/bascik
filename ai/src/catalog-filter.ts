/**
 * Narrowing a catalog for one audience. Kept apart from `catalog.ts`, which
 * reads the file system, so the renderer can use it anywhere it runs.
 */
import type { Catalog, CatalogEntry } from "./catalog.ts";

/**
 * Which of a catalog's components one audience gets: `only` keeps just the
 * named ones, `except` leaves the named ones out (after `only`). The prompt
 * and the renderer take the same object, so they stay in step.
 */
export interface CatalogFilter {
  only?: readonly string[];
  except?: readonly string[];
}

/** The catalog with only the components `filter` lets through, in order. */
export function filterCatalog(
  catalog: Catalog,
  filter: CatalogFilter = {},
): Catalog {
  if (!filter.only && !filter.except?.length) return catalog;
  const only = filter.only ? new Set(filter.only) : null;
  const except = new Set(filter.except ?? []);
  const kept = new Map<string, CatalogEntry>();
  for (const [name, entry] of catalog) {
    if (only && !only.has(name)) continue;
    if (except.has(name)) continue;
    kept.set(name, entry);
  }
  return kept;
}
