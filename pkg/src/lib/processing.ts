import {
  hasCompilationPublisher,
  publishFileBuilt,
  publishTranspiled,
  trackCompilationWrite,
} from "./compilation-events.ts";
/**
 * @module processing
 *
 * Bascik Transpilation Pipeline
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Bascik transforms source HTML into deployable HTML by replacing every custom
 * component tag with its resolved, scoped content.  The pipeline runs in two
 * nested phases:
 *
 * ┌─ PAGE PHASE  (pageProcessing) ─────────────────────────────────────────┐
 * │  1. Read source page HTML file.                                        │
 * │  2. Strip comments, collapse whitespace (minifyHtml).                  │
 * │  3. Extract <body> and <head> inner content separately.                │
 * │  4. Run COMPONENT PHASE on each (recursivelyTranspile).                │
 * │  5. Collect all CSS from used components, deduplicate, inject <style>. │
 * │  6. Optionally inject live-reload SSE script (dev mode only).          │
 * │  7. Reassemble full HTML document.                                     │
 * │  8. Filter build-only / dev-only <script> tags.                        │
 * │  9. Store in memory (dev) and write to dist/ (both modes).             │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * ┌─ COMPONENT PHASE  (recursivelyTranspile) ──────────────────────────────┐
 * │  Recurses until no custom component tags remain in the HTML string.    │
 * │                                                                        │
 * │  For each component tag found:                                         │
 * │                                                                        │
 * │  1. SCOPING PIPELINE  (scopeComponentInstance → runScopingPipeline)   │
 * │     Repeated inputs reuse a verified result (scoping-template.ts).    │
 * │     Each step is BascikComponent → BascikComponent:                   │
 * │     a. prefixElementAttribute('id')    — scope id attrs + JS refs     │
 * │     b. prefixElementAttribute('name')  — scope name attrs + JS refs   │
 * │     c. prefixElementAttribute('class') — scope class attrs, CSS       │
 * │        classes, element selectors, @keyframes, custom properties      │
 * │     d. namespaceScriptTags             — wrap scripts in IIFEs         │
 * │     (Each step is skipped if disabled in bascik.config.ts.)           │
 * │                                                                        │
 * │  2. TEMPLATE RESOLUTION                                                │
 * │     a. injectProps          — replace data-bascik-prop-* markers      │
 * │     b. replaceNamedSlots    — fill data-bascik-slot="name" zones      │
 * │     c. default slot         — fill data-bascik-slot element              │
 * │        with inner content or template fallback                         │
 * │     d. mergeAttributesOntoRoot — pass-through attrs (aria-*, data-*)  │
 * │                                                                        │
 * │  3. SUBSTITUTION                                                       │
 * │     Replace the original usage tag with the resolved template HTML.   │
 * │     Recurse until no custom tags remain.                               │
 * └────────────────────────────────────────────────────────────────────────┘
 *
 * All scoped names follow the pattern:
 *   bascik__<componentName>__<instanceId>__<originalName>
 *
 * When `minify.identifiers` is enabled (default in builds), names are
 * hashed to short hex strings (e.g. `bab12cd3`) for smaller output.
 */

import { withOpenFileSlot } from "./open-file-limit.ts";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { cpus } from "node:os";
import { basename, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  deleteDistFile,
  getProjectPath,
  getRelativePath,
  listPages,
} from "./file-system.ts";
import { findSlashVariantRoutes, getHttpPath } from "./paths.ts";
import {
  componentsHaveBuildScripts,
  componentsImportingStylesheet,
  invalidateComponentListCache,
  listComponents,
} from "./components.ts";
import { withElementSources } from "./dev-element-sources.ts";
import { withPageOrigins } from "./dev-origin-markers.ts";
import {
  newSourceHashes,
  recordSourceHash,
  type SourceHashes,
} from "./source-hashes.ts";
import { stampDirectiveSources } from "./directive-source.ts";
import { resetModuleCheckerForBuild } from "./typescript.ts";
import { executeBuildScripts } from "./build-scripts.ts";
import { scriptDirectiveFinder } from "./html-patterns.ts";
import { stdout as colorOut, workerEnvironment } from "./colors.ts";
import { BascikConfig } from "./config.ts";
import { explicitConfigArgv } from "./config-file-names.ts";
import {
  addBuildScriptStats,
  createBuildScriptStats,
  failedPageBuildScriptStats,
  formatBuildScriptSummary,
  type BuildScriptStats,
} from "./build-script-stats.ts";
import { formatDuration } from "./format.ts";
import { logInfo } from "./log.ts";
import { mem } from "./mem.ts";
import { ownershipTracker } from "./ownership.ts";
import { isSameOrInside } from "./path-containment.ts";
import type { PageWorkerResult } from "./page-worker.ts";
import {
  failedDependenciesOf,
  fromPageWorkerFailure,
  type PageWorkerFailure,
} from "./page-worker-errors.ts";
import {
  executeRoutesScript,
  isDynamicPagePath,
  resolveRoutePath,
} from "./routes.ts";
import {
  CHILD_SYSTEM_MAX_VAR,
  CHILD_WORKER_COUNT_VAR,
  SYSTEM_MAX_CHILD_PROCESSES,
} from "./script-runner.ts";
import {
  CHILD_WORKER_COUNT_MESSAGE,
  PAGE_WORKER_INIT_MESSAGE,
  type ChildWorkerCountMessage,
  type PageWorkerInitMessage,
} from "./page-worker-messages.ts";
import {
  serverSidecarRegistry,
  sidecarHasPageEntries,
} from "./server-sidecar.ts";
import {
  pageHasServerScripts,
  sourceHasServerScripts,
} from "./server-scripts.ts";
import {
  buildComponentManifest,
  startComponentManifest,
  type ComponentManifest,
} from "./component-manifest.ts";
import { loadComponentJobs } from "./request-render-node.ts";
import { generateSitemapFiles } from "./sitemap.ts";
import { filterPagesByOnlyGlobs } from "./targeted-build.ts";
import {
  describeLeftOutPages,
  isOutputLeftOutOfBuild,
} from "./build-exclusions.ts";
import type {
  ComponentList,
  RouteEntry,
  TranspilePageResult,
} from "./types.ts";
import { READY_GRACE_MS, WorkerPool } from "./worker-pool.ts";
import type { SseBuildError } from "./sse.ts";
import { isExitInProgress, registerExitStopper } from "./exit-stoppers.ts";

import {
  PageProcessingError,
  describeComponentLoadFailure,
  describePageError,
  normalizePageError,
  publishBuildError,
  reportComponentLoadFailure,
  reportPageErrors,
} from "./page-diagnostics.ts";
import { resolveInlineStylesHtml } from "./page-minification.ts";
import { decodeSource } from "./source-text.ts";
import {
  templateRoutesFromError,
  templateRoutesFromResult,
  type TemplateRoutes,
} from "./template-routes.ts";
import {
  transpilePage,
  writeTranspiledPage,
  type PageWriteInput,
} from "./page-transpile.ts";
export { recursivelyTranspile } from "./component-expansion.ts";
export {
  PageProcessingAggregateError,
  PageProcessingError,
  findActiveSourceFile,
  getDisplayPath,
  getFilePosition,
} from "./page-diagnostics.ts";
export {
  appendSourceUrl,
  resolveInlineStylesHtml,
  splitTrailingSourceUrl,
} from "./page-minification.ts";
export { transpilePage } from "./page-transpile.ts";

export interface PageJob {
  pagePath: string;
  route: RouteEntry | null;
  relativePagePath: string;
  preCleanedHtml?: string;
  /** `preCleanedHtml` with its build-once scripts already run, shared by every route. */
  onceResolvedHtml?: string;
  /** The page file's hash as read for `preCleanedHtml`, when source hashes are recorded. */
  pageSourceHashes?: SourceHashes;
}

// `<script\b${OPEN_TAG_ATTRS}\s${BUILD_ONCE_ATTR_NAME}` (flag `i`), in linear time.
const findBuildOnceScript = scriptDirectiveFinder(["data-bascik-build-once"]);
const hasBuildOnceScript = (html: string): boolean =>
  findBuildOnceScript(html) !== -1;

/**
 * Loads every component for the pages of a job. A failure stops all of them: it is remembered and reported
 * as the failure of each page, so mending the component rebuilds them, and then rethrown, so callers still
 * see it. Dev boot recognizes it (`isComponentLoadFailure`) and keeps the server up so a fixed component
 * recovers; a production build fails.
 *
 * `transpilePage` has its own `listComponents()` call and does not use this. Its callers publish the error
 * themselves (`pageProcessing` reports every failure), so using it there would report each one twice.
 */
const loadComponentList = async (claims: PageClaims) => {
  try {
    return await listComponents();
  } catch (error) {
    const pages = [...claims.generations.keys()];
    const buildError = describeComponentLoadFailure(error);
    await endPageBuilds(
      claims,
      pages.map((pagePath) => ({ pagePath, buildError })),
      (isNewest) => reportComponentLoadFailure(error, pages.filter(isNewest)),
    );
    throw error;
  }
};

/**
 * Loads the components after an edit that reaches no page, so a component that cannot be loaded (an
 * unclosed CSS brace, two files for one tag) is still named, in the terminal, when no page uses it. A
 * mistake that only shows when a page is built with the component (a build script that throws, a component
 * that contains itself) is reported for the first page that uses it.
 */
export const checkComponentsLoad = async (): Promise<void> => {
  await loadComponentList(claimPages([]));
};

/**
 * Whether any page's own source has a server or stream script element, so
 * the build can start the manifest before any page has compiled. A page
 * whose server script comes from a component or a build script is caught by
 * {@link startManifestForServerPage} when its result lands. A false positive
 * (an element inside a comment) costs a manifest that is never taken, so it
 * never prints. Never rejects.
 */
const pageSourcesHaveServerScripts = async (
  pagePaths: string[],
): Promise<boolean> => {
  const found = await Promise.all(
    pagePaths.map(async (pagePath) =>
      sourceHasServerScripts(
        await withOpenFileSlot(() => readFile(pagePath, "utf8")).catch(
          () => "",
        ),
      ),
    ),
  );
  return found.includes(true);
};

/**
 * A build page with a server or stream script makes the site need a
 * component manifest (prompt 157, D1): start it now, beside the pages still
 * compiling, rather than after them. The build collects it when it writes
 * its metadata, and its output is held until then.
 */
const startManifestForServerPage = (
  scripts: Record<string, unknown> | undefined,
  componentList: ComponentList,
): void => {
  if (BascikConfig.isBuild && sidecarHasPageEntries(scripts))
    startComponentManifest(componentList, BascikConfig);
};

// ─── Dev component manifest (prompt 157, D6) ─────────────────────────────────
//
// In dev the request-time renderer needs the same manifest `--build` writes to
// .bascik/dist/components.json, built from the component list of the
// publication that stored the page and attached to the page by reference, so
// a request always renders with the manifest its page was built against and
// never a mix of two component versions. Memoized on the ComponentList object:
// one build per publication (every page of a batch shares the list object),
// and a selective batch under an unchanged list reuses it. Built lazily, on
// the first page with a server or stream script, so a site without one never
// runs the component build scripts twice, and a static page is stored without
// waiting for it. The build stages every component server/stream script in
// `serverSidecarRegistry` under its `component_script_*` id as a side effect,
// which is how a request-rendered instance's nested job resolves.
const devComponentManifests = new WeakMap<
  ComponentList,
  Promise<ComponentManifest>
>();

const devComponentManifest = (
  componentList: ComponentList,
  { early = false }: { early?: boolean } = {},
): Promise<ComponentManifest> => {
  let pending = devComponentManifests.get(componentList);
  if (pending && !early) {
    // Started early, before any page asked: a failure is reported to the
    // first page that does, then retried, as a build started by it would be.
    const started = pending;
    started.catch(() => {
      if (devComponentManifests.get(componentList) === started)
        devComponentManifests.delete(componentList);
    });
  }
  if (!pending) {
    // The jobs are resolved from the registry as soon as the build staged
    // them: the ids are stable across versions (name::ordinal) and the next
    // publication re-stages them in the same registry, so a manifest first
    // used after that would pair this template with the next script.
    pending = buildComponentManifest(componentList, BascikConfig).then(
      (manifest) => {
        loadComponentJobs(manifest);
        return manifest;
      },
    );
    devComponentManifests.set(componentList, pending);
    // A failed build is not kept: the next publication retries and reports
    // it again instead of serving pages against a rejection forever. One
    // started early is kept until a page has been told (above).
    const started = pending;
    started.catch(() => {
      if (!early && devComponentManifests.get(componentList) === started)
        devComponentManifests.delete(componentList);
    });
  }
  return pending;
};

/**
 * The manifest to store with a dev page: the publication's manifest when the
 * page carries a server or stream script, nothing otherwise (a static page
 * never renders at request time, so it never waits for the build). Decided
 * exactly, as the stored page's plan is: a page that only mentions the
 * attribute in its text (the docs) builds no manifest.
 */
const devManifestForPage = async (
  componentList: ComponentList,
  html: string | Buffer,
): Promise<ComponentManifest | undefined> =>
  pageHasServerScripts(html)
    ? await devComponentManifest(componentList)
    : undefined;

/**
 * `pages` plus every stored page with a server-script plan (prompt 157, D6).
 * Such a page renders component tags from its scripts' output with the
 * manifest of the component list it was stored against, and no page depends
 * on a component it only meets in script output, so a component input change
 * (a component file, a stylesheet a component imports) rebuilds them all
 * (open or not: a tab opened later must not render the old component); the
 * rebuild re-stores each with the next manifest and reloads its open tabs
 * like any rebuilt page. So does a watched-path edit when some component has
 * a build script: that script may read the edited file, and only the
 * manifest build ran it for a component met in script output.
 */
const withRequestRenderedPages = (pages: string[]): string[] => [
  ...new Set([...pages, ...mem.pagesWithServerScriptPlan()]),
];

export const templateToGeneratedRelativePaths = pagePathMap<Set<string>>();

/**
 * For the route graph (`GET /__bascik/graph.json`), so the graph never runs
 * a script again: each template's routes-script outcome from the expansion
 * of its newest claim. One entry per template file (the params of its pages,
 * as many as `templateToGeneratedRelativePaths` holds paths); never written
 * by a build.
 */
export const templateRoutesForGraph = pagePathMap<TemplateRoutes>();

/**
 * Records an expansion's outcome only while the job that expanded the
 * template is still its newest claim: a save, rebuild or delete claimed
 * since then owns the record (`removePage` drops it), so an older expansion
 * that finishes later never writes over a newer one or brings a deleted
 * template back. An expansion with no claim records nothing.
 */
const recordTemplateRoutes = (
  pagePath: string,
  generation: number | undefined,
  routes: TemplateRoutes,
) => {
  if (
    !BascikConfig.isBuild &&
    generation !== undefined &&
    isCurrentGeneration(pagePath, generation)
  )
    templateRoutesForGraph.set(pagePath, routes);
};

/**
 * One template's routes, run now, for `bascik --graph`: the page file read as
 * the dev server and the build read it, and its routes script run once. A
 * failure is the template's `error`, never thrown.
 */
export const runTemplateRoutes = async (
  pagePath: string,
): Promise<TemplateRoutes> => {
  try {
    const source = decodeSource(await readFile(pagePath));
    const rawHtml = withElementSources(
      stampDirectiveSources(source, pagePath),
      source,
      pagePath,
    );
    return templateRoutesFromResult(
      await executeRoutesScript(rawHtml, pagePath),
    );
  } catch (error) {
    return templateRoutesFromError(error);
  }
};

export const clearTemplateRoutesCache = (): void => {
  templateToGeneratedRelativePaths.clear();
  templateRoutesForGraph.clear();
};

export const expandPageToJobs = async (
  pagePath: string,
  scriptStats?: BuildScriptStats,
  /** What the caller claimed; see `recordTemplateRoutes` and `setPagesLeft`. */
  claims?: PageClaims,
): Promise<PageJob[]> => {
  const generation = claims?.generations.get(pagePath);
  if (!isDynamicPagePath(pagePath)) {
    if (claims) setPagesLeft(claims, pagePath, 1);
    return [
      {
        pagePath,
        route: null,
        relativePagePath: getRelativePath(pagePath, "pages"),
      },
    ];
  }

  let rawHtml: string;
  const pageSourceHashes = newSourceHashes();
  try {
    const bytes = await readFile(pagePath);
    recordSourceHash(pageSourceHashes, pagePath, bytes);
    const source = decodeSource(bytes);
    rawHtml = withPageOrigins(
      withElementSources(
        stampDirectiveSources(source, pagePath),
        source,
        pagePath,
      ),
    );
  } catch (err) {
    // As in `transpilePage`: a build fails on a page it cannot read.
    if (BascikConfig.isBuild) throw err;
    console.warn(
      `[bascik] warning: Could not read page file "${pagePath}": ${(err as Error).message}`,
    );
    recordTemplateRoutes(pagePath, generation, templateRoutesFromError(err));
    return [];
  }

  let result: Awaited<ReturnType<typeof executeRoutesScript>>;
  try {
    result = await executeRoutesScript(rawHtml, pagePath);
  } catch (err) {
    recordTemplateRoutes(pagePath, generation, templateRoutesFromError(err));
    throw err;
  }
  recordTemplateRoutes(pagePath, generation, templateRoutesFromResult(result));
  if (!result.routes || result.routes.length === 0) {
    const prevGenerated = templateToGeneratedRelativePaths.get(pagePath);
    if (prevGenerated) {
      for (const staleRel of prevGenerated) {
        if (!BascikConfig.isBuild) mem.removeByRelativePath(staleRel);
        await deleteDistFile(staleRel).catch(() => {});
      }
      templateToGeneratedRelativePaths.delete(pagePath);
    }
    if (claims) setPagesLeft(claims, pagePath, 0);
    // Prompt 101: a template that now emits zero routes is an authoritative
    // rebuild of that owner with an empty output set, so a fresh targeted build
    // prunes its prior outputs. Only in build mode where ownership applies.
    if (BascikConfig.isBuild) {
      ownershipTracker.recordOwner(
        pagePath,
        getRelativePath(pagePath, "pages"),
      );
    }
    return [];
  }

  const currentGenerated = new Set<string>();
  const jobs: PageJob[] = [];
  const baseRelativePath = getRelativePath(pagePath, "pages");
  // Build-once output has no route context, so it is the same for every route:
  // run it here, once per template, instead of once per generated page.
  const onceResolvedHtml = hasBuildOnceScript(result.cleanedHtml)
    ? await executeBuildScripts(result.cleanedHtml, pagePath, null, {
        once: true,
        stats: scriptStats,
      })
    : undefined;

  for (const route of result.routes) {
    const relativePagePath = resolveRoutePath(baseRelativePath, route.params);
    currentGenerated.add(relativePagePath);
    jobs.push({
      pagePath,
      route,
      relativePagePath,
      preCleanedHtml: result.cleanedHtml,
      onceResolvedHtml,
      pageSourceHashes,
    });
  }

  const prevGenerated = templateToGeneratedRelativePaths.get(pagePath);
  if (prevGenerated) {
    for (const oldRel of prevGenerated) {
      if (!currentGenerated.has(oldRel)) {
        if (!BascikConfig.isBuild) mem.removeByRelativePath(oldRel);
        await deleteDistFile(oldRel).catch(() => {});
      }
    }
  }
  templateToGeneratedRelativePaths.set(pagePath, currentGenerated);
  if (claims) setPagesLeft(claims, pagePath, jobs.length);

  return jobs;
};

/**
 * Claims `job`'s output path for its source page. Two sources must never
 * write one file (compared case-insensitively, for case-insensitive disks
 * and hosts), so a second claim returns the route conflict error to report
 * and the job must not run. Shared by the serial and worker paths.
 */
const claimOutputPath = (
  pathToSource: Map<string, string>,
  job: PageJob,
): Error | undefined => {
  const outKey = job.relativePagePath.toLowerCase();
  const existing = pathToSource.get(outKey);
  if (existing !== undefined && existing !== job.pagePath) {
    return new Error(
      `Route conflict: "${getProjectPath(existing)}" and "${getProjectPath(job.pagePath)}" both produce output path "${job.relativePagePath}". Rename one of them, or remove the route.`,
    );
  }
  pathToSource.set(outKey, job.pagePath);
  return undefined;
};

/** The route of a page with any trailing slash removed, so `/blog/` and `/blog` compare equal. */
const stripTrailingRouteSlash = (route: string): string =>
  route.replace(/\/$/, "") || "/";

const pageRoute = (item: string | PageJob): string =>
  stripTrailingRouteSlash(
    getHttpPath(
      typeof item === "string"
        ? getRelativePath(item, "pages")
        : item.relativePagePath,
    ),
  );

/** Partitions page paths or PageJobs into [openPages, otherPages] by active SSE connections. */
export const partitionByOpenPages = (
  pageList: (string | PageJob)[],
): [(string | PageJob)[], (string | PageJob)[]] => {
  const openSet = new Set(mem.openPages);
  if (openSet.size === 0) return [[], pageList];
  const openNormalizedSet = new Set([...openSet].map(stripTrailingRouteSlash));
  const open: (string | PageJob)[] = [];
  const rest: (string | PageJob)[] = [];
  for (const item of pageList) {
    (openNormalizedSet.has(pageRoute(item)) ? open : rest).push(item);
  }
  return [open, rest];
};

/**
 * Splits pages into [open, home, rest] for a dev batch. The pages open in a
 * browser come first, then the home page (`/`), which is the page most often
 * opened next. A build keeps its input order, so build output never depends on
 * this.
 */
const partitionByCompilePriority = <T extends string | PageJob>(
  pageList: T[],
): [T[], T[], T[]] => {
  const [open, rest] = partitionByOpenPages(pageList) as [T[], T[]];
  if (BascikConfig.isBuild) return [open, [], rest];
  const homeIndex = rest.findIndex((item) => pageRoute(item) === "/");
  if (homeIndex < 0) return [open, [], rest];
  return [
    open,
    [rest[homeIndex]],
    [...rest.slice(0, homeIndex), ...rest.slice(homeIndex + 1)],
  ];
};

/**
 * A queue that picks each next page when a worker asks for it, not once up
 * front. A browser that connects while a long batch is already running (a tab
 * reconnecting after a restart) therefore still jumps ahead of the pages that
 * have not started. Order: pages open in a browser, then the home page, then
 * the remaining pages in their original order. A build keeps its input order.
 */
const createCompileQueue = <T extends string | PageJob>(items: T[]) => {
  const entries = items.map((item) => ({ item, route: pageRoute(item) }));
  let homeRemains =
    !BascikConfig.isBuild && entries.some((entry) => entry.route === "/");
  return {
    next(): T | undefined {
      if (entries.length === 0) return undefined;
      let index = -1;
      const open = mem.openPages;
      if (open.length > 0) {
        const openRoutes = new Set(open.map(stripTrailingRouteSlash));
        index = entries.findIndex((entry) => openRoutes.has(entry.route));
      }
      if (index < 0 && homeRemains) {
        index = entries.findIndex((entry) => entry.route === "/");
        if (index < 0) homeRemains = false;
      }
      const [picked] = entries.splice(index < 0 ? 0 : index, 1);
      if (picked.route === "/") homeRemains = false;
      return picked.item;
    },
  };
};

const pageProcessingQueues = pagePathMap<Promise<unknown>>();

// ─── Generation ownership ─────────────────────────────────────────────────────
// Every compilation/publication entrypoint for a page claims a monotonically
// increasing generation at enqueue/invalidation time. Side effects (memory
// store, disk write, sidecar record, transpiled reload event) are applied only
// if the job's generation is still the latest for that page. This guarantees a
// stale completion cannot overwrite a newer one, regardless of whether the two
// jobs ran through a batch, the direct page update path, or a worker.
const pageGenerations = new Map<string, number>();

// Canonical ownership key: relative and absolute aliases of the same page must
// share one generation so a stale completion using either form cannot slip past
// a newer one using the other.
const pageGenKey = (absolutePagePath: string): string =>
  resolve(process.cwd(), absolutePagePath);

const nextPageGeneration = (absolutePagePath: string): number => {
  const key = pageGenKey(absolutePagePath);
  const next = (pageGenerations.get(key) ?? 0) + 1;
  pageGenerations.set(key, next);
  return next;
};

const isCurrentGeneration = (
  absolutePagePath: string,
  generation: number,
): boolean =>
  (pageGenerations.get(pageGenKey(absolutePagePath)) ?? 0) === generation;

// Marks a page deleted so any late in-flight work cannot resurrect it. The next
// enqueue claims a fresh generation above the deleted one.
const bumpPageGeneration = (absolutePagePath: string): void => {
  const key = pageGenKey(absolutePagePath);
  pageGenerations.set(key, (pageGenerations.get(key) ?? 0) + 1);
};

/** The generations a job claimed, by page as the job names it, and the edits it may have read. */
interface PageClaims {
  generations: ReadonlyMap<string, number>;
  /** `editCount` when the job claimed its pages. */
  edits: number;
  /** How many pages of each source file are still to be stored, once that is known. */
  pagesLeft: Map<string, number>;
}

const claimPages = (pagePaths: string[]): PageClaims => ({
  generations: new Map(
    pagePaths.map((pagePath) => [pagePath, nextPageGeneration(pagePath)]),
  ),
  edits: editCount,
  pagesLeft: new Map(),
});

/** Whether no newer job has claimed the page since this one did. */
const isNewestJob = (claims: PageClaims, pagePath: string): boolean => {
  const generation = claims.generations.get(pagePath);
  return generation === undefined || isCurrentGeneration(pagePath, generation);
};

/**
 * An error belongs to a page's source file and stands until a build of that
 * file has ended well, all of its pages stored; only then is it forgotten, and
 * every tab that shows it reloads once. A page that fails, cannot be read or
 * was superseded is never stored, so the count of such a build never gets to
 * zero.
 */
const setPagesLeft = (
  claims: PageClaims,
  pagePath: string,
  count: number,
): void => {
  claims.pagesLeft.set(pagePath, count);
  if (count !== 0 || !isNewestJob(claims, pagePath)) return;
  mem.forgetFailedPage(pagePath);
  publishFileBuilt();
};

const countStoredPage = (claims: PageClaims, pagePath: string): void =>
  setPagesLeft(claims, pagePath, claims.pagesLeft.get(pagePath)! - 1);

// Edits the dev server has taken in of files that pages are built from (a
// component, a script helper, an imported stylesheet, a watched path): each
// file's newest one, by its place in the count. At most one entry per file.
let editCount = 0;
const edits = new Map<string, number>();
const recordEdit = (path: string): void => {
  edits.set(path, ++editCount);
};

/** The pages an edited component file reaches, as of the pages' last builds. */
const pagesReachedByComponentFile = (path: string): string[] =>
  withRequestRenderedPages([
    ...mem.pagesThisComponentIsUsedOn(
      basename(path).split(".")[0].toLowerCase(),
    ),
    ...pagesImportingStylesheet(path),
    ...mem.pagesDependentOnFile(path),
    ...mem.pagesWhoseLastBuildFailed(),
  ]);

/**
 * Rebuilds the pages of an ending job that an edit missed: the edit came
 * while the job ran, and only the job's own outcome (stored, or failed) says
 * that the page uses the file. Without this the page keeps what the file held
 * before, or its error, until the next save. Every edit is looked up as a
 * component's: that finds the pages of any other file too. Resolves true when
 * it rebuilt any. Pages a newer job has claimed are left to that job.
 */
const rebuildPagesMissedByEdits = async (
  claims: PageClaims,
): Promise<boolean> => {
  if (claims.edits === editCount) return false;
  const reached = new Set(
    [...edits]
      .filter(([, edit]) => edit > claims.edits)
      .flatMap(([path]) => pagesReachedByComponentFile(path))
      .map(pageGenKey),
  );
  const missed = [...claims.generations.keys()].filter(
    (pagePath) =>
      reached.has(pageGenKey(pagePath)) && isNewestJob(claims, pagePath),
  );
  if (missed.length === 0) return false;
  await processPageBatch(missed);
  return true;
};

const queueTranspiledPageWrite = (result: PageWriteInput): Promise<void> => {
  const pagePath = result.absolutePagePath;
  const current = pageProcessingQueues.get(pagePath) ?? Promise.resolve();
  const queued = current
    .catch(() => {})
    .then(async () => {
      // Never publish a stale generation to disk: a newer edit may already be
      // in flight, and its content must win regardless of completion order.
      // (The queue is dev-only, so a generation is always present here.)
      if (
        result.generation === undefined ||
        !isCurrentGeneration(pagePath, result.generation)
      ) {
        return;
      }
      await writeTranspiledPage(result);
    })
    .catch((error) => {
      if (hasCompilationPublisher()) throw error;
      console.error(`[bascik] Failed to write dev page "${pagePath}":`, error);
    })
    .finally(() => {
      if (pageProcessingQueues.get(pagePath) === queued) {
        pageProcessingQueues.delete(pagePath);
      }
    });
  pageProcessingQueues.set(pagePath, queued);
  trackCompilationWrite(queued);
  return queued;
};

/**
 * Join every queued dev page write for one page.
 *
 * The `transpiled` event is published as soon as the page is in the memory
 * store, before the queued disk write runs. A caller that needs the on-disk
 * bytes to be final (a test asserting exact `dist/` content, or a shutdown that
 * must not truncate a write) awaits this rather than assuming publication
 * implies a finished write. Resolves immediately when nothing is queued.
 *
 * A queued write can chain a successor while we await, so drain until the queue
 * for this page is empty instead of awaiting a single snapshot.
 */
export const pageWriteIdle = async (
  absolutePagePath: string,
): Promise<void> => {
  const key = pageGenKey(absolutePagePath);
  const pendingForPage = (): Promise<unknown>[] =>
    [...pageProcessingQueues.entries()]
      .filter(([queuedPath]) => pageGenKey(queuedPath) === key)
      .map(([, write]) => write);
  for (
    let writes = pendingForPage();
    writes.length;
    writes = pendingForPage()
  ) {
    await Promise.all(writes);
  }
};

/**
 * Ends a job's pages: remembers each one that failed, rebuilds those an edit missed, and calls
 * `report`, which says which pages this job is still the newest for. Resolves true when it rebuilt any.
 *
 * A page that fails during component expansion (a cycle, a component build script that throws) is
 * never stored, so no component index names it; remembering it lets a component edit rebuild it
 * (finding 40). It is recorded first because a compile scope makes the report throw.
 *
 * In dev, the error of a job that a newer one superseded for the page is not reported: the newer job
 * read the newest files and reports for itself. Reported late, it would open the error overlay on a
 * page that has already loaded without the mistake, and nothing would take it away.
 */
const endPageBuilds = async (
  claims: PageClaims,
  failures: { pagePath: string; buildError: SseBuildError }[],
  report: (isNewest: (pagePath: string) => boolean) => void,
): Promise<boolean> => {
  if (BascikConfig.isBuild) {
    report(() => true);
    return false;
  }
  const isNewest = (pagePath: string) => isNewestJob(claims, pagePath);
  for (const { pagePath, buildError } of failures)
    mem.recordFailedPage(pagePath, isNewest(pagePath) ? buildError : undefined);
  // Claims the pages at once, so their errors are then superseded.
  const rebuilt = rebuildPagesMissedByEdits(claims);
  report(isNewest);
  return rebuilt;
};

/** {@link endPageBuilds} for a job whose pages failed one by one, or not at all. */
const endPageBuildsWithErrors = (
  claims: PageClaims,
  pageErrors: PageProcessingError[],
): Promise<boolean> =>
  endPageBuilds(
    claims,
    pageErrors.map((error) => ({
      pagePath: error.pagePath,
      buildError: describePageError(error),
    })),
    (isNewest) =>
      reportPageErrors(pageErrors.filter(({ pagePath }) => isNewest(pagePath))),
  );

export const processPageBatch = async (
  pageInputs: (string | PageJob)[],
  componentList?: ComponentList,
  globalStylesHtml?: string,
  initialPageErrors: PageProcessingError[] = [],
  /** Receives every page's build-script counts, for the boot summary line. */
  scriptStats?: BuildScriptStats,
  /**
   * What the caller claimed for some pages before it read them; those pages
   * are not claimed again here.
   */
  claimed?: PageClaims,
): Promise<string[]> => {
  // A shared syntax checker that stopped in an earlier build gets a fresh start.
  resetModuleCheckerForBuild();
  const pageErrors = [...initialPageErrors];
  if (pageInputs.length === 0) {
    await endPageBuildsWithErrors(claimed ?? claimPages([]), pageErrors);
    return [];
  }

  // Claim generations eagerly at enqueue time, before any file read. A newer
  // concurrent request for the same page claims a higher generation and
  // supersedes this batch's completions, so an older batch can never overwrite
  // a newer edit that already became visible. Claiming at dispatch time (in
  // runJob) would let a deletion or newer request that runs first take a LOWER
  // number and reverse the ordering.
  const pagesClaimed = new Map(claimed?.generations);
  const claims: PageClaims = {
    generations: pagesClaimed,
    edits: claimed?.edits ?? editCount,
    pagesLeft: claimed?.pagesLeft ?? new Map(),
  };
  const claimPage = (pagePath: string): number => {
    let gen = pagesClaimed.get(pagePath);
    if (gen === undefined) {
      gen = nextPageGeneration(pagePath);
      pagesClaimed.set(pagePath, gen);
    }
    return gen;
  };
  for (const input of pageInputs) {
    if (typeof input === "string") {
      claimPage(input);
    } else {
      claimPage(input.pagePath);
    }
  }

  if (!componentList) componentList = await loadComponentList(claims);
  if (globalStylesHtml === undefined)
    globalStylesHtml = await resolveInlineStylesHtml();

  const jobs: PageJob[] = [];
  const pathToSource = new Map<string, string>();

  for (const input of pageInputs) {
    if (typeof input === "string") {
      try {
        const expanded = await expandPageToJobs(input, undefined, claims);
        for (const job of expanded) {
          const conflict = claimOutputPath(pathToSource, job);
          if (conflict) throw conflict;
          jobs.push(job);
        }
      } catch (error) {
        pageErrors.push(normalizePageError(input, error, "expand routes"));
      }
    } else {
      const conflict = claimOutputPath(pathToSource, input);
      if (conflict) {
        pageErrors.push(
          normalizePageError(input.pagePath, conflict, "expand routes"),
        );
      } else {
        jobs.push(input);
      }
    }
  }
  if (jobs.length === 0) {
    await endPageBuildsWithErrors(claims, pageErrors);
    return [];
  }

  const [openJobs, homeJobs, restJobs] = partitionByCompilePriority(jobs);

  const results: (TranspilePageResult | null)[] = [];

  // A failed page returns no result; its error carries what its scripts cost.
  const addFailedPageStats = (error: unknown): void => {
    const failed = failedPageBuildScriptStats(error);
    if (failed && scriptStats) addBuildScriptStats(scriptStats, failed);
  };

  const runJob = async (job: PageJob) => {
    const generation = pagesClaimed.get(job.pagePath)!;
    const result = await transpilePage(
      job.pagePath,
      componentList!,
      globalStylesHtml!,
      job.route,
      job.preCleanedHtml,
      {
        onceResolvedHtml: job.onceResolvedHtml,
        pageSourceHashes: job.pageSourceHashes,
      },
    );
    if (result?.buildScripts && scriptStats)
      addBuildScriptStats(scriptStats, result.buildScripts);
    if (result && isCurrentGeneration(job.pagePath, generation)) {
      if (result.serverScripts) {
        serverSidecarRegistry.recordScripts(result.serverScripts);
        startManifestForServerPage(result.serverScripts, componentList!);
        const relSource = getRelativePath(job.pagePath, "pages");
        for (const id of Object.keys(result.serverScripts)) {
          ownershipTracker.recordScript(job.pagePath, relSource, id);
        }
      }
      if (!BascikConfig.isBuild) {
        const componentManifest = await devManifestForPage(
          componentList!,
          result.distHtml,
        );
        // A newer job may have claimed the page while the manifest built.
        if (!isCurrentGeneration(job.pagePath, generation)) return result;
        await mem.storePage({
          relativePagePath: result.relativePagePath,
          absolutePagePath: result.absolutePagePath,
          pageContent: result.distHtml,
          usedComponentsNames: result.usedComponentsNames,
          fileDependencies: result.fileDependencies,
          cspHashes: result.cspHashes,
          componentManifest,
        });
        void queueTranspiledPageWrite({
          relativePagePath: result.relativePagePath,
          absolutePagePath: result.absolutePagePath,
          distHtml: result.distHtml,
          cspHashes: result.cspHashes,
          generation,
        });
      }
      publishTranspiled({ relativePagePath: result.relativePagePath }, () =>
        isCurrentGeneration(job.pagePath, generation),
      );
      countStoredPage(claims, job.pagePath);
    }
    return result;
  };

  const runJobs = async (batch: PageJob[]): Promise<void> => {
    const batchResults = await Promise.all(
      batch.map(async (job) => {
        try {
          return await runJob(job);
        } catch (error) {
          addFailedPageStats(error);
          pageErrors.push(normalizePageError(job.pagePath, error));
          return null;
        }
      }),
    );
    for (const result of batchResults) {
      if (result) results.push(result);
    }
  };

  // Transpile open pages first, store in memory, and emit transpiled reload event IMMEDIATELY.
  if (openJobs.length > 0) {
    await runJobs(openJobs);
  }

  // The home page is the page most likely to be opened next.
  if (homeJobs.length > 0) {
    await runJobs(homeJobs);
  }

  // The remaining pages are drained through the same pick-time queue as the
  // worker path, not started all at once: each lane takes its next page only
  // when it is free, so a tab that connects while this batch is running (the
  // single-thread boot, and every component or stylesheet rebuild regardless
  // of `pipeline.workers`) still jumps ahead of the pages that have not begun.
  // Real parallelism is already bounded by the build-script child semaphore;
  // two lanes per core keep every permit busy while a lane is between
  // scripts, so throughput matches the previous all-at-once start. Results
  // are kept in input order, not completion order, so a build's output never
  // depends on which lane finished first.
  if (restJobs.length > 0) {
    const restResults: (TranspilePageResult | null)[] = restJobs.map(
      () => null,
    );
    const restIndex = new Map(restJobs.map((job, index) => [job, index]));
    const compileQueue = createCompileQueue(restJobs);
    const lanes = Math.min(restJobs.length, Math.max(1, cpus().length) * 2);
    await Promise.all(
      Array.from({ length: lanes }, async () => {
        for (let job = compileQueue.next(); job; job = compileQueue.next()) {
          try {
            restResults[restIndex.get(job)!] = await runJob(job);
          } catch (error) {
            addFailedPageStats(error);
            pageErrors.push(normalizePageError(job.pagePath, error));
          }
        }
      }),
    );
    for (const result of restResults) {
      if (result) results.push(result);
    }
  }

  await endPageBuildsWithErrors(claims, pageErrors);

  return results
    .map((r) => r?.relativePagePath ?? null)
    .filter((p): p is string => p !== null);
};

export const selectivelyProcessPagesForWatchPath = async (
  changedPath?: string,
): Promise<void> => {
  invalidateComponentListCache();
  if (changedPath) recordEdit(changedPath);
  const dependentPages = changedPath
    ? mem.pagesDependentOnFile(changedPath)
    : [];
  if (dependentPages.length === 0) {
    await processPageBatch((await listPages()) ?? []);
    return;
  }
  // The component list was invalidated above; a component build script may
  // read the edited file, and for a component met only in script output only
  // the manifest build ran it (D6, as in watch-source.ts).
  await processPageBatch(
    componentsHaveBuildScripts()
      ? withRequestRenderedPages(dependentPages)
      : dependentPages,
  );
};

/**
 * Rebuild the pages that depend on `path`, a file no watcher otherwise owns
 * (a page's `.ts` script, a build or server script's `src=` module in the
 * pages directory), including pages whose last build failed while reading
 * it. Does nothing when no page depends on it.
 */
export const processPagesDependentOnFile = async (
  path: string,
): Promise<void> => {
  // Before any page is found: a component no page uses yet may read the file.
  invalidateComponentListCache();
  recordEdit(path);
  const dependentPages = mem.pagesDependentOnFile(path);
  if (dependentPages.length === 0) return;
  await processPageBatch(
    componentsHaveBuildScripts()
      ? withRequestRenderedPages(dependentPages)
      : dependentPages,
  );
};

/** Pages that use a component whose stylesheet imports `path`, as of the last component listing. */
export const pagesImportingStylesheet = (path: string): string[] => [
  ...new Set(
    componentsImportingStylesheet(path).flatMap((name) =>
      mem.pagesThisComponentIsUsedOn(name),
    ),
  ),
];

/**
 * Rebuild the pages that use a component whose stylesheet imports `path`, for a
 * file that is not otherwise a page or component input (a stylesheet under the
 * pages directory). Does nothing when no component imports it.
 */
export const processPagesImportingStylesheet = async (
  path: string,
): Promise<void> => {
  if (componentsImportingStylesheet(path).length === 0) return;
  invalidateComponentListCache();
  recordEdit(path);
  const pagesToTranspile = pagesImportingStylesheet(path);
  if (pagesToTranspile.length === 0) return;
  await processPageBatch(withRequestRenderedPages(pagesToTranspile));
};

export const selectivelyProcessPages = async (path: string): Promise<void> => {
  invalidateComponentListCache();
  const rawFileName = basename(path);
  if (!rawFileName || rawFileName.startsWith(".")) return;
  recordEdit(path);
  // A stylesheet that is not itself a component's companion still reaches the
  // pages of every component that imports it, and a module colocated in a
  // component folder (`faq-list/faqs.ts`, named after no component) reaches
  // every page whose scripts imported it.
  const pagesToTranspile = pagesReachedByComponentFile(path);
  if (pagesToTranspile.length === 0) return checkComponentsLoad();
  // Enter the batch immediately so it claims each affected page generation at
  // the component event boundary. Loading components and global styles inside
  // processPageBatch happens only after those claims. Otherwise a newer direct
  // page event can enqueue while these prerequisites load, then be incorrectly
  // superseded when this older component rebuild claims its generation late.
  await processPageBatch(pagesToTranspile);
};

/**
 * Start the page worker pool for `pageList` as soon as the list is known,
 * before the component list has loaded and before routes are expanded.
 *
 * A worker spends its first few hundred milliseconds starting a thread and
 * loading the compiler's modules. Component loading and expansion (every
 * dynamic route's routes script, mostly waiting on child processes) run on
 * the main thread meanwhile, so starting the workers first overlaps the two
 * instead of paying for them one after the other while the other cores sit
 * idle.
 *
 * The job count is not known yet, so the pool starts at one worker per page
 * (a page yields at least one job unless its routes script finds no routes)
 * and is fitted to the job count after expansion (`fitPagePool`). Starting
 * at that lower bound rather than at the CPU count matters for small sites
 * with a dynamic route: every worker loads the whole compiler, and a worker
 * cannot be stopped until it has loaded (`readySignal`), so surplus workers
 * would cost CPU, memory and the end of the phase for nothing. A dynamic
 * route that expands to more jobs than there are pages grows the pool, and
 * only those extra workers start after expansion, as every worker did before
 * the pool was started early.
 *
 * Every worker thread runs its own child semaphore sized to 1/poolSize of the
 * system child budget, floored at 1 permit. Keeping the pool within that
 * budget (memory-derived, or `BASCIK_MAX_CHILD_PROCESSES`) is what stops a
 * low-memory machine from running cpus().length children at once: with more
 * workers than permits the floor would give each one a child anyway.
 * `cpus()` can be empty on some platforms and containers; at least one
 * worker keeps the build from waiting forever on a pool that can run nothing.
 * A number for `pipeline.workers` caps the pool at that many workers on top
 * of all of this (`maxWorkers`).
 */
type PagePool = WorkerPool<PageJob, PageWorkerResult | null>;

const pagePoolSize = (workCount: number, maxWorkers: number): number =>
  Math.max(
    1,
    Math.min(cpus().length, workCount, SYSTEM_MAX_CHILD_PROCESSES, maxWorkers),
  );

const startPagePool = (pageList: string[], maxWorkers: number): PagePool => {
  const poolSize = pagePoolSize(pageList.length, maxWorkers);
  const workerExt = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
  const workerUrl = new URL(`./page-worker${workerExt}`, import.meta.url);
  return new WorkerPool<PageJob, PageWorkerResult | null>(
    fileURLToPath(workerUrl),
    poolSize,
    // The compile inputs follow as an init message (`processAllPages`); the
    // worker entry only needs truthy `workerData` to know it is a page worker.
    {},
    {
      env: {
        // The `transpiled:` line is printed inside the worker, which cannot tell on its own that it has a terminal.
        ...(workerEnvironment() ?? process.env),
        [CHILD_WORKER_COUNT_VAR]: String(poolSize),
        // Every worker divides the main thread's number instead of measuring
        // memory again, so their shares add up to one consistent budget.
        [CHILD_SYSTEM_MAX_VAR]: String(SYSTEM_MAX_CHILD_PROCESSES),
      },
      // Each worker loads the config itself: without the flag it would
      // discover one, and compile with a different config than this thread.
      argv: explicitConfigArgv(),
      // The pool can now be trimmed or torn down while workers are still
      // loading the compiler; it must wait until each has loaded first.
      readySignal: true,
      // And then ask each to end itself instead of terminating it, so no
      // worker is cut off in the middle of a build script (`stopSignal` in
      // `WorkerPool`).
      stopSignal: true,
      // A worker still loading 10 s in is waited for, never terminated
      // mid-evaluation (that aborts Node); say why the run is waiting.
      onSlowLoad: () =>
        console.warn(
          `[bascik] warning: A page worker is still loading after ${READY_GRACE_MS / 1000} s (usually bascik.config.ts or a module it imports doing work at load time). Waiting for it to finish before stopping it, because stopping a worker in the middle of loading crashes Node.`,
        ),
    },
  );
};

/**
 * Fit an early-started pool to the job count: grow it when a dynamic route
 * expanded to more jobs than there are pages, trim it when some page yielded
 * none, so the pool ends up the size it would have had if it had been sized
 * to the jobs from the start. The workers are told the new count, because
 * each worker's share of the child budget was set from the size at spawn.
 */
const fitPagePool = (
  pool: PagePool,
  pageCount: number,
  jobCount: number,
  maxWorkers: number,
): number => {
  const startSize = pagePoolSize(pageCount, maxWorkers);
  const size = pagePoolSize(jobCount, maxWorkers);
  if (size === startSize) return size;
  if (size > startSize) pool.grow(size);
  // Not awaited: the trimmed workers are out of the pool already, and their
  // threads can take a couple of hundred milliseconds to stop while loading
  // modules, which would only delay the first page. `terminate()` at the end
  // of the phase waits for them.
  else void pool.shrink(size);
  pool.configure({
    kind: CHILD_WORKER_COUNT_MESSAGE,
    workerCount: size,
  } satisfies ChildWorkerCountMessage);
  return size;
};

/**
 * One `processAllPages` call's pool, from before the page list is known
 * (`listed` settles with the pool, or null) until the phase stops it.
 */
interface PagePoolPhase {
  listed: Promise<{ pool: PagePool | null }>;
  stopped?: Promise<void>;
}

const pagePoolPhases = new Set<PagePoolPhase>();

/** Phases released but whose pool has not finished stopping. */
const stoppingPagePools = new Set<Promise<void>>();

/**
 * Stop a phase's pool once, however many paths ask for it. Never rejects: it
 * runs on the way out of a failed build, where a failure to stop a worker
 * must not replace the error that failed the build.
 */
const releasePagePool = (
  phase: PagePoolPhase,
  options: { abandon?: boolean } = {},
): Promise<void> => {
  pagePoolPhases.delete(phase);
  if (!phase.stopped) {
    const stopped = phase.listed
      .then(({ pool }) => pool?.terminate(options))
      .catch(() => {})
      .finally(() => stoppingPagePools.delete(stopped));
    stoppingPagePools.add(stopped);
    phase.stopped = stopped;
  }
  return phase.stopped;
};

/**
 * Warns, naming both files, when `about.html` and `about/index.html` serve
 * `/about` and `/about/` with different bodies; the sitemap lists the route
 * once (audit 159 finding 51).
 */
const warnSlashVariantRoutes = (pageList: string[]): void => {
  const pages = pageList.map((filePath) => ({
    filePath,
    route: getHttpPath(getRelativePath(filePath, "pages")),
  }));
  for (const { route, flatFile, indexFile } of findSlashVariantRoutes(pages)) {
    const show = (file: string) => relative(process.cwd(), file) || file;
    console.warn(
      `[bascik] warning: "${route}" and "${route}/" are served by different pages:\n` +
        `  ${show(flatFile)}\n` +
        `  ${show(indexFile)}\n` +
        `  Keep one of them; the sitemap lists "${route}" only.`,
    );
  }
};

/**
 * Stop every page worker pool a `processAllPages` call has started, or is
 * about to start, and has not stopped yet. For a caller about to exit while
 * a phase is still running: a build runs the phase next to the static asset
 * copy, and when the copy fails first the CLI exits at once. Exiting while a
 * worker is still loading the compiler can abort Node 24 (see `readySignal`
 * in `WorkerPool`); stopping the pool first waits for each worker to load.
 * Never rejects. The abandoned phase keeps running until the process exits,
 * and its jobs fail on the stopped pool, or, with `abandon`, never finish.
 */
export const stopPagePools = async (
  options: { abandon?: boolean } = {},
): Promise<void> => {
  await Promise.all(
    [...pagePoolPhases].map((phase) => releasePagePool(phase, options)),
  );
};

// Every exit path (the crash net, the dev server's signal shutdown, the
// CLI's own exits) stops the page pools first, including one a phase has
// already released but is still stopping: its workers may still be loading.
// The running phase's jobs are abandoned, not failed: the process is exiting
// for its own reason (a crash, a Ctrl-C), and a block of "terminated" page
// errors reported while it waits would bury that reason and blame the pages.
// Teardown only: a process that ends by a signal needs no page pool stopped.
registerExitStopper(
  () =>
    pagePoolPhases.size === 0 && stoppingPagePools.size === 0
      ? null
      : Promise.all([
          stopPagePools({ abandon: true }),
          ...stoppingPagePools,
        ]).then(() => {}),
  { teardownOnly: true },
);

const reportLeftOutPages = (): void => {
  const { count, unmatched } = describeLeftOutPages();
  if (count > 0)
    logInfo(
      `left out of the build: ${count} page${count === 1 ? "" : "s"} (pages.excludeFromBuild)`,
    );
  // A targeted build reads only some templates, so it cannot tell whether an
  // entry names a page another template generates.
  if (BascikConfig.only && BascikConfig.only.length > 0) return;
  // A warning for a wildcard too, though its folder may only be waiting for a
  // first draft: a misspelled "draft/**" looks the same and publishes pages.
  for (const entry of unmatched)
    console.warn(
      `[bascik] warning: pages.excludeFromBuild "${entry}" matches nothing, so it leaves nothing out. ` +
        `Check its spelling and case: it is relative to directory.pages, such as "drafts/**" or "about.html". ` +
        `An empty folder matches nothing either; a README.md in it is enough.`,
    );
};

export const processAllPages = async (options?: { useWorkers?: boolean }) => {
  logInfo(colorOut.dim("Starting transpiling..."));
  resetModuleCheckerForBuild();
  invalidateComponentListCache();
  const workers =
    options?.useWorkers ?? BascikConfig.pipeline?.workers ?? false;
  // `pipeline.workers` is a boolean or a positive integer: a number turns
  // the pool on and is the most page workers it may run.
  const useWorkers = workers !== false && workers !== 0;
  const maxWorkers = typeof workers === "number" ? workers : Infinity;
  const start = performance.now();
  // Summed from every page (and the build-once pass of every route template)
  // so the summary can say how much of the phase was build scripts.
  const scriptStats = createBuildScriptStats();
  // The page list alone sizes the worker pool, so the pool starts as soon as
  // it is known (see `startPagePool`): its workers load the compiler while
  // the component list and global styles are still being read, and while
  // routes expand, instead of after all of it.
  const listed = listPages().then((pages) => {
    let pageList = pages ?? [];
    if (
      BascikConfig.isBuild &&
      BascikConfig.only &&
      BascikConfig.only.length > 0
    ) {
      pageList = filterPagesByOnlyGlobs(
        pageList,
        BascikConfig.only,
        BascikConfig.directory.pages,
      );
    }
    const pool =
      useWorkers && pageList.length > 0
        ? startPagePool(pageList, maxWorkers)
        : null;
    // Each page's generation is claimed as soon as the pages are known,
    // before any of them is read (a route template is read during
    // expansion) and before the component list loads, on both paths. So a
    // save, delete or component edit that comes later supersedes this
    // rebuild for that page, and one that came earlier, whose job may still
    // be compiling what it read then, is superseded by it: this rebuild
    // reads after it.
    return { pageList, pool, claims: claimPages(pageList) };
  });
  const phase: PagePoolPhase = { listed };
  if (useWorkers) pagePoolPhases.add(phase);
  let pageList: string[];
  let pool: PagePool | null;
  let claims: PageClaims;
  let componentList: ComponentList;
  let globalStylesHtml: string;
  try {
    [{ pageList, pool, claims }, componentList, globalStylesHtml] =
      await Promise.all([
        listed,
        // Loaded only once the pages are listed and their generations taken:
        // a component edit that lands while it loads then claims after this
        // rebuild and supersedes it, instead of the rebuild claiming over the
        // edit and storing the old component.
        listed.then(({ claims }) => loadComponentList(claims)),
        resolveInlineStylesHtml(),
      ]);
  } catch (error) {
    // Promise.all rejects on the first failure, which can come before the
    // page list (and so the pool) exists: wait for it, then stop the pool,
    // so a failed component load never leaves worker threads behind.
    await releasePagePool(phase);
    throw error;
  }
  if (BascikConfig.isBuild) warnSlashVariantRoutes(pageList);

  // FIFO on each worker's port, so this arrives before any page job, and
  // the pool replays it to any worker it spawns later. Sent now rather than
  // after the pool is fitted: the pool starts at no more workers than pages,
  // so a worker that receives it and is then trimmed is rare (a routes
  // script that found no routes), while cloning the list now overlaps
  // expansion instead of sitting right in front of the first page.
  pool?.configure({
    kind: PAGE_WORKER_INIT_MESSAGE,
    componentList,
    globalStylesHtml,
  } satisfies PageWorkerInitMessage);

  // Read now, acted on once the pages are handed out: the manifest's own
  // work then fills the time the main thread waits on the page workers
  // instead of delaying them.
  const sourcesNeedManifest = pageSourcesHaveServerScripts(pageList);
  const startManifestFromSources = () =>
    void sourcesNeedManifest.then((needed) => {
      if (!needed) return;
      if (BascikConfig.isBuild)
        startComponentManifest(componentList, BascikConfig);
      // Dev: the publication's manifest, which the first server page stored
      // would otherwise start; its failure is reported to that page.
      else devComponentManifest(componentList, { early: true }).catch(() => {});
    });

  let relativePaths: string[] = [];

  const expansionErrors: PageProcessingError[] = [];
  let jobBatches: PageJob[][];
  try {
    jobBatches = await Promise.all(
      pageList.map(async (pagePath) => {
        try {
          return await expandPageToJobs(pagePath, scriptStats, claims);
        } catch (error) {
          expansionErrors.push(
            normalizePageError(pagePath, error, "expand routes"),
          );
          return [];
        }
      }),
    );
  } catch (error) {
    // Each page's failure is caught above; this covers anything that escapes
    // (an error while recording one), so the early workers never keep the
    // process alive after the build has failed.
    await releasePagePool(phase);
    throw error;
  }
  // Both paths below refuse a second source for one output path, in page
  // list order, before anything is compiled or written.
  const pathToSource = new Map<string, string>();
  const allJobs = jobBatches.flat().filter((job) => {
    // A page a template generates is known only now. Its template is still an
    // owner, so a targeted build prunes the copy an earlier build wrote.
    if (isOutputLeftOutOfBuild(job.relativePagePath)) {
      ownershipTracker.recordOwner(
        job.pagePath,
        getRelativePath(job.pagePath, "pages"),
      );
      return false;
    }
    const conflict = claimOutputPath(pathToSource, job);
    if (!conflict) return true;
    expansionErrors.push(
      normalizePageError(job.pagePath, conflict, "expand routes"),
    );
    return false;
  });

  if (pool && allJobs.length > 0) {
    const [openJobs, restJobs] = partitionByOpenPages(allJobs) as [
      PageJob[],
      PageJob[],
    ];
    const results: PageWorkerResult[] = [];
    const pageErrors: PageProcessingError[] = [...expansionErrors];
    // Apply main-thread side effects for one worker result. The page bytes
    // arrived as a transferred ArrayBuffer (prompt 86); wrap them in a Buffer
    // view (no copy) and hand that view to the store and the disk writer.
    // Nothing on this path needs the HTML as a string.
    const runWorkerJob = async (
      job: PageJob,
    ): Promise<PageWorkerResult | null> => {
      try {
        // Claimed when the pages were listed (above). A worker result is
        // published only if its generation is still the latest when it lands.
        const generation = claims.generations.get(job.pagePath)!;
        const result = await pool.run(job);
        // The worker counted its own scripts; the summary is printed here.
        if (result?.buildScripts)
          addBuildScriptStats(scriptStats, result.buildScripts);
        if (result && isCurrentGeneration(job.pagePath, generation)) {
          if (result.serverScripts) {
            serverSidecarRegistry.recordScripts(result.serverScripts);
            startManifestForServerPage(result.serverScripts, componentList);
            // Prompt 101: attribute each transferred server/stream script to its
            // owning source page so the ownership transaction can prune scripts
            // removed from a rebuilt owner while retaining untouched owners'.
            const relSource = getRelativePath(job.pagePath, "pages");
            for (const id of Object.keys(result.serverScripts)) {
              ownershipTracker.recordScript(job.pagePath, relSource, id);
            }
          }
          const { distHtmlBytes } = result;
          const pageBytes = Buffer.from(
            distHtmlBytes.buffer,
            distHtmlBytes.byteOffset,
            distHtmlBytes.byteLength,
          );
          if (BascikConfig.isBuild) {
            // The worker deferred the disk write; the main thread is the single
            // owner of artifact publication (prompt 100). Writing here records
            // the manifest and CSP from the exact transferred bytes.
            await writeTranspiledPage({
              relativePagePath: result.relativePagePath,
              absolutePagePath: result.absolutePagePath,
              distHtml: pageBytes,
              cspHashes: result.cspHashes,
            });
          } else {
            const componentManifest = await devManifestForPage(
              componentList,
              pageBytes,
            );
            // A newer job may have claimed the page while the manifest built.
            if (!isCurrentGeneration(job.pagePath, generation)) return result;
            await mem.storePage({
              relativePagePath: result.relativePagePath,
              absolutePagePath: result.absolutePagePath,
              pageContent: pageBytes,
              usedComponentsNames: result.usedComponentsNames,
              fileDependencies: result.fileDependencies,
              cspHashes: result.cspHashes,
              componentManifest,
            });
            void queueTranspiledPageWrite({
              relativePagePath: result.relativePagePath,
              absolutePagePath: result.absolutePagePath,
              distHtml: pageBytes,
              cspHashes: result.cspHashes,
              generation,
            });
          }
          publishTranspiled({ relativePagePath: result.relativePagePath }, () =>
            isCurrentGeneration(job.pagePath, generation),
          );
          countStoredPage(claims, job.pagePath);
        }
        return result;
      } catch (error) {
        // A failure the worker described (F053, F054): rebuild the error the
        // serial path would have seen, so the overlay names the build
        // script's file and line and the stage reads the same, and record
        // the helpers it could not import in THIS thread's store, the one
        // the watchers read. A worker crash keeps the "worker transpile"
        // stage.
        // `WorkerTaskError.detail` (worker-pool.ts), read by shape.
        const detail =
          typeof error === "object" && error !== null && "detail" in error
            ? (error as { detail: unknown }).detail
            : undefined;
        // The worker counted the failed page's scripts too.
        const failedStats = (detail as PageWorkerFailure | undefined)
          ?.buildScripts;
        if (failedStats) addBuildScriptStats(scriptStats, failedStats);
        const restored = fromPageWorkerFailure(job.pagePath, detail);
        const failedDependencies = failedDependenciesOf(detail);
        if (!BascikConfig.isBuild && failedDependencies.length > 0)
          mem.recordFailedDependencies(job.pagePath, failedDependencies);
        pageErrors.push(
          restored
            ? normalizePageError(job.pagePath, restored)
            : normalizePageError(job.pagePath, error, "worker transpile"),
        );
        return null;
      }
    };

    try {
      const poolSize = fitPagePool(
        pool,
        pageList.length,
        allJobs.length,
        maxWorkers,
      );
      // Pages already open in a browser finish first, so their reload is not
      // delayed by anything else.
      if (openJobs.length > 0) {
        for (const result of await Promise.all(openJobs.map(runWorkerJob))) {
          if (result) results.push(result);
        }
      }

      // Each lane takes its next page from the queue only when it is free, so
      // the home page is picked before the rest, and a page opened after this
      // batch started still jumps ahead of every page that has not begun. Two
      // jobs per worker keep each worker busy while the main thread stores the
      // previous result.
      const compileQueue = createCompileQueue(restJobs);
      const lanes = Math.min(restJobs.length, poolSize * 2);
      const compiled = Promise.all(
        Array.from({ length: lanes }, async () => {
          for (let job = compileQueue.next(); job; job = compileQueue.next()) {
            const result = await runWorkerJob(job);
            if (result) results.push(result);
          }
        }),
      );
      startManifestFromSources();
      await compiled;

      await endPageBuildsWithErrors(claims, pageErrors);
    } finally {
      // Always terminate — otherwise a rejected job leaves worker threads
      // alive and the CLI hangs on exit instead of reporting the failure.
      await releasePagePool(phase);
    }

    relativePaths = results
      .map((r) => r?.relativePagePath ?? null)
      .filter((p): p is string => p !== null);
  } else {
    // No job to hand out (every expansion failed or produced no routes):
    // release the early workers now instead of keeping them for the phase.
    await releasePagePool(phase);
    startManifestFromSources();
    relativePaths = await processPageBatch(
      allJobs,
      componentList,
      globalStylesHtml,
      expansionErrors,
      scriptStats,
      claims,
    );
  }

  const count = relativePaths.length;
  const elapsed = performance.now() - start;

  if (BascikConfig.isBuild) {
    await generateSitemapFiles(relativePaths);
    reportLeftOutPages();
  }

  // The wall time covers every build-script child process, which no page line
  // includes, so the counts after it are what explain a long phase: all ran
  // means a cold cache (the first dev boot after a build, or a shared helper
  // edited), all cached means the time went elsewhere. Painted only when
  // present: `styleText` wraps even an empty string in escape codes on a TTY.
  // A shutdown that began while the last pages finished (a Ctrl-C or SIGTERM
  // during the first dev build) is the last thing the terminal says: a
  // success line after "shutting down" would read as the server carrying on.
  const scriptSummary = formatBuildScriptSummary(scriptStats);
  if (!isExitInProgress())
    console.log(
      `\n${colorOut.green(`✓ ${count} page${count !== 1 ? "s" : ""} transpiled`)} in ${colorOut.bold(formatDuration(elapsed))}${scriptSummary ? colorOut.dim(scriptSummary) : ""}`,
    );

  if (
    !useWorkers &&
    !BascikConfig.isBuild &&
    elapsed >= 2000 &&
    allJobs.length >= 20 &&
    cpus().length >= 4
  ) {
    logInfo(
      colorOut.yellow(
        `💡 Boot transpilation took ${formatDuration(elapsed)} on a single thread. Consider setting pipeline.workers: true in bascik.config.ts to parallelize across CPU cores.`,
      ),
    );
  }

  return relativePaths;
};

export const pageProcessing = (
  pagePath: string,
  componentList?: ComponentList,
  globalStylesHtml?: string,
): Promise<string | undefined> => {
  // Claim this direct source edit when it is enqueued, before it waits on an
  // older page write or reads source. A broad component rebuild that was
  // observed earlier must not claim ownership after this newer page event and
  // publish stale source over it merely because the direct job was queued.
  const claims = claimPages([pagePath]);
  const generation = claims.generations.get(pagePath)!;
  const current = pageProcessingQueues.get(pagePath) ?? Promise.resolve();
  let resolveAvailable!: (relativePagePath: string | undefined) => void;
  let rejectAvailable!: (error: unknown) => void;
  const available = new Promise<string | undefined>(
    (resolvePromise, rejectPromise) => {
      resolveAvailable = resolvePromise;
      rejectAvailable = rejectPromise;
    },
  );
  const next = current
    .catch(() => {})
    .then(async () => {
      try {
        if (!isDynamicPagePath(pagePath)) {
          // Resolved here rather than inside transpilePage so the dev
          // manifest (prompt 157) is built from the same list object the
          // page is; a failure reaches the same catch below either way.
          if (!componentList) componentList = await listComponents();
          const result = await transpilePage(
            pagePath,
            componentList,
            globalStylesHtml,
          );
          if (!result) {
            resolveAvailable(undefined);
            return undefined;
          }
          if (isCurrentGeneration(pagePath, generation)) {
            const {
              relativePagePath,
              absolutePagePath,
              distHtml,
              usedComponentsNames,
              fileDependencies,
              cspHashes,
            } = result;
            if (!BascikConfig.isBuild) {
              const componentManifest = await devManifestForPage(
                componentList,
                distHtml,
              );
              // A newer job may have claimed the page while the manifest
              // built.
              if (!isCurrentGeneration(pagePath, generation)) {
                resolveAvailable(undefined);
                return undefined;
              }
              await mem.storePage({
                relativePagePath,
                absolutePagePath,
                pageContent: distHtml,
                usedComponentsNames,
                fileDependencies,
                cspHashes,
                componentManifest,
              });
              void queueTranspiledPageWrite({
                relativePagePath,
                absolutePagePath,
                distHtml,
                cspHashes,
                generation,
              });
            }
            publishTranspiled({ relativePagePath }, () =>
              isCurrentGeneration(pagePath, generation),
            );
            setPagesLeft(claims, pagePath, 0);
            await rebuildPagesMissedByEdits(claims);
            resolveAvailable(relativePagePath);
            return relativePagePath;
          }
          // Superseded by a newer generation: do not publish stale state.
          resolveAvailable(undefined);
          return undefined;
        }

        const jobs = await expandPageToJobs(pagePath, undefined, claims);
        if (jobs.length === 0) {
          resolveAvailable(undefined);
          return undefined;
        }
        // The batch publishes under this save's own generation, claimed
        // before the template was read, instead of claiming one after it.
        const relativePaths = await processPageBatch(
          jobs,
          componentList,
          globalStylesHtml,
          [],
          undefined,
          claims,
        );
        resolveAvailable(relativePaths[0]);
        return relativePaths[0];
      } catch (error) {
        let failure = error;
        try {
          // A component mended while this save was building: the page was
          // built again without the mistake, and that build reported for
          // itself.
          const pageError = normalizePageError(pagePath, error);
          const rebuilt = await endPageBuilds(
            claims,
            [{ pagePath, buildError: describePageError(pageError) }],
            (isNewest) => {
              if (!BascikConfig.isBuild && isNewest(pagePath))
                publishBuildError(pageError);
            },
          );
          if (rebuilt) {
            resolveAvailable(undefined);
            return undefined;
          }
        } catch (newerError) {
          failure = newerError;
        }
        rejectAvailable(failure);
        throw failure;
      }
    })
    .finally(() => {
      if (pageProcessingQueues.get(pagePath) === next) {
        pageProcessingQueues.delete(pagePath);
      }
    });
  pageProcessingQueues.set(pagePath, next);
  void next.catch(() => {});
  return available;
};

export const removePage = async (absolutePagePath: string): Promise<void> => {
  const relativePagePath = getRelativePath(absolutePagePath, "pages");

  // A deletion is a new generation so any in-flight build for this page can
  // no longer publish: a completed-but-superseded job must not resurrect the
  // deleted page in memory, disk, or the reload stream.
  bumpPageGeneration(absolutePagePath);

  // Memory
  if (!BascikConfig.isBuild) {
    mem.removePage(absolutePagePath);
    templateRoutesForGraph.delete(absolutePagePath);
  }

  // dist/ is cleared on the page's queue, after the writes already queued for
  // it: one that passed its generation check before the bump may still be
  // landing, and would put the file back after an earlier removal. A write
  // queued later waits for this removal.
  // A template's routes are read now, before that wait: a template re-created
  // meanwhile records its own routes, which are not this deletion's to remove.
  const deletedGeneration = pageGenerations.get(pageGenKey(absolutePagePath));
  removedAtGeneration.set(pageGenKey(absolutePagePath), deletedGeneration!);
  const recordedAtDelete =
    templateToGeneratedRelativePaths.get(absolutePagePath);
  const current =
    pageProcessingQueues.get(absolutePagePath) ?? Promise.resolve();
  const removal = current
    .catch(() => {})
    .then(async () => {
      // Routes recorded while the removal waited are still the deleted
      // template's when no job has claimed the page since the delete (an
      // older job's expansion); after a re-create's claim they are its own.
      const recordedNow =
        templateToGeneratedRelativePaths.get(absolutePagePath);
      const ownsRecordedNow =
        pageGenerations.get(pageGenKey(absolutePagePath)) === deletedGeneration;
      const tracked = new Set([
        ...(recordedAtDelete ?? []),
        ...((ownsRecordedNow && recordedNow) || []),
      ]);
      if (tracked.size > 0) {
        for (const rel of tracked) {
          await deleteDistFile(rel);
        }
        if (ownsRecordedNow || recordedNow === recordedAtDelete) {
          templateToGeneratedRelativePaths.delete(absolutePagePath);
        }
      } else {
        await deleteDistFile(relativePagePath);
      }
    })
    .finally(() => {
      if (pageProcessingQueues.get(absolutePagePath) === removal) {
        pageProcessingQueues.delete(absolutePagePath);
      }
    });
  pageProcessingQueues.set(absolutePagePath, removal);
  await removal;
};

/** The generation at which each deleted page was last deleted, by {@link pageGenKey}. */
const removedAtGeneration = new Map<string, number>();

/**
 * The pages of a deleted folder that nothing has removed yet: a job has
 * claimed them since their last {@link removePage} (they are stored, failed,
 * or still building), and their files are gone. Chokidar reports a deleted
 * folder's files one by one, except a file whose own `add` it still held
 * back: of that one it says nothing. A rebuild that something else started
 * may have built such a page already.
 */
export const pagesGoneFrom = (folder: string): string[] =>
  [...pageGenerations]
    .filter(
      ([page, generation]) =>
        removedAtGeneration.get(page) !== generation &&
        isSameOrInside(page, folder) &&
        !existsSync(page),
    )
    .map(([page]) => page);

/**
 * A map keyed by page path that treats relative and absolute aliases of a page
 * as one key ({@link pageGenKey}), as generation ownership does: a removal
 * through one alias waits for a write queued through the other, and finds the
 * routes a template recorded under either.
 */
function pagePathMap<V>(): Map<string, V> {
  return new (class extends Map<string, V> {
    override get(pagePath: string): V | undefined {
      return super.get(pageGenKey(pagePath));
    }
    override has(pagePath: string): boolean {
      return super.has(pageGenKey(pagePath));
    }
    override set(pagePath: string, value: V): this {
      return super.set(pageGenKey(pagePath), value);
    }
    override delete(pagePath: string): boolean {
      return super.delete(pageGenKey(pagePath));
    }
  })();
}
