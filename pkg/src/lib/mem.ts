import zlib from "node:zlib";
import { relative, resolve } from "node:path";
import { getHttpPath } from "./paths.ts";
import { eventEmitter } from "./events.ts";
import {
  htmlHasServerScripts,
  planServerScripts,
  prepareServerScriptPlan,
} from "./server-scripts.ts";
import { BascikConfig } from "./config.ts";
import { epochNow } from "./live-reload.ts";
import { makeEtag } from "./names.ts";
import type { ComponentManifest } from "./component-manifest-file.ts";
import type { StoredPage } from "./stored-page.ts";
import type { SseBuildError } from "./sse.ts";

export const getBrotliQuality = (
  config: { isBuild?: boolean; isProdServer?: boolean } = BascikConfig,
): number => {
  return config.isBuild || config.isProdServer
    ? zlib.constants.BROTLI_MAX_QUALITY
    : zlib.constants.BROTLI_MIN_QUALITY;
};

/** Gzip level mirrors the brotli policy: best compression in prod and build, fastest in dev. */
export const getGzipLevel = (
  config: { isBuild?: boolean; isProdServer?: boolean } = BascikConfig,
): number => {
  return config.isBuild || config.isProdServer
    ? zlib.constants.Z_BEST_COMPRESSION
    : zlib.constants.Z_BEST_SPEED;
};

interface StorePageArgs {
  relativePagePath: string;
  absolutePagePath: string;
  pageContent: string | Buffer;
  usedComponentsNames?: string[];
  fileDependencies?: string[];
  /** The manifest of the publication storing the page (prompt 157); see `StoredPage.componentManifest`. */
  componentManifest?: ComponentManifest | null;
  /** The content's inline script and style hashes; see `StoredPage.cspHashes`. */
  cspHashes?: StoredPage["cspHashes"];
}

class MemoryStore {
  #files: Map<string, StoredPage>;
  #components: Map<string, Set<string>>;
  #fileDependencies: Map<string, Set<string>>;
  /** Reverse index of dependencies a failed compilation *attempted* to read, so a
   * later add/change of that missing helper rebuilds the page without needing a
   * full rebuild. Keyed by dep path -> set of absolute page paths. */
  #failedDependencies: Map<string, Set<string>>;
  /** Pages whose last dev build failed (finding 40), keyed by resolved path. `pagePath` is the path
   * the job used, so a rebuild names the page as the other indexes do. A page that fails
   * during component expansion is never stored, so no component index names it; a component
   * edit rebuilds these instead. `buildError` is what a tab that opens the page is shown. */
  #failedPages: Map<string, { pagePath: string; buildError?: SseBuildError }>;
  /** HTTP paths of pages with an active SSE live-reload connection, with connection counts. */
  #openPages: Map<string, number>;
  #dirtyPages: Set<string>;
  #pageWaiters: Map<string, ((page: StoredPage | undefined) => void)[]>;

  constructor() {
    this.#files = new Map();
    this.#components = new Map();
    this.#fileDependencies = new Map();
    this.#failedDependencies = new Map();
    this.#failedPages = new Map();
    this.#openPages = new Map();
    this.#dirtyPages = new Set();
    this.#pageWaiters = new Map();
  }

  markDirty(pagePathOrHttpPath: string): void {
    const key = pagePathOrHttpPath;
    const httpPath = getHttpPath(pagePathOrHttpPath);
    this.#dirtyPages.add(key);
    this.#dirtyPages.add(httpPath);
  }

  isDirty(pagePathOrHttpPath: string): boolean {
    const key = pagePathOrHttpPath;
    const httpPath = getHttpPath(pagePathOrHttpPath);
    return this.#dirtyPages.has(key) || this.#dirtyPages.has(httpPath);
  }

  async waitForFreshPage(
    pagePathOrHttpPath: string,
  ): Promise<StoredPage | undefined> {
    if (!this.isDirty(pagePathOrHttpPath)) {
      return (
        this.getPageExact(getHttpPath(pagePathOrHttpPath)) ??
        this.getPage(pagePathOrHttpPath)
      );
    }
    const key = pagePathOrHttpPath;
    const httpPath = getHttpPath(pagePathOrHttpPath);
    return new Promise<StoredPage | undefined>((resolve) => {
      let waiters = this.#pageWaiters.get(key);
      if (!waiters) {
        waiters = [];
        this.#pageWaiters.set(key, waiters);
      }
      waiters.push(resolve);

      if (httpPath !== key) {
        let httpWaiters = this.#pageWaiters.get(httpPath);
        if (!httpWaiters) {
          httpWaiters = [];
          this.#pageWaiters.set(httpPath, httpWaiters);
        }
        httpWaiters.push(resolve);
      }
    });
  }

  async storePage({
    relativePagePath,
    absolutePagePath,
    pageContent,
    usedComponentsNames = [],
    fileDependencies = [],
    componentManifest,
    cspHashes,
  }: StorePageArgs): Promise<void> {
    const httpPath = getHttpPath(relativePagePath);

    const buffer = Buffer.isBuffer(pageContent)
      ? pageContent
      : Buffer.from(pageContent, "utf8");

    const usedComponentsSet = new Set(usedComponentsNames);
    const fileDependenciesSet = new Set(
      fileDependencies.map((dep) =>
        relative(process.cwd(), resolve(process.cwd(), dep)).replace(
          /\\/g,
          "/",
        ),
      ),
    );

    const originalUsedComponentSet = new Set(
      this.#files.get(httpPath)?.usedComponentsSet,
    );
    const originalFileDependenciesSet = new Set(
      this.#files.get(httpPath)?.fileDependenciesSet,
    );

    // The server-script plan is computed exactly once here, off the request
    // path. Pages without scripts pay only a Buffer `includes` pre-filter.
    // Planner errors are stored, not thrown: in dev the page must still be
    // stored so the overlay can show the error, and in production boot one
    // bad page must not stop the others from loading. Production readiness
    // validation surfaces stored `{ error }` plans before the socket binds.
    let serverScriptPlan: StoredPage["serverScriptPlan"];
    if (htmlHasServerScripts(buffer)) {
      try {
        const plan = planServerScripts(
          buffer.toString("utf8"),
          absolutePagePath,
          relativePagePath,
        );
        // The byte pre-filter above is loose on purpose: it matches any page that merely contains the
        // directive's name, such as documentation or a blog post about server scripts. The exact scan
        // then finds no script, and a plan with no script in it is not a plan. Keeping it would make
        // the server treat the page as personalized (`private, no-store`, no ETag, no compression) when
        // nothing on it runs per request. Pages with a real script, including a sidecar placeholder,
        // always have a script segment, so they keep their plan.
        if (plan.segments.some((segment) => segment.kind === "script"))
          serverScriptPlan = plan;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        console.error(
          `[bascik] server-script plan failed for "${relativePagePath}": ${error.message}`,
        );
        serverScriptPlan = { error };
      }
    }

    // Off the request path too: the renderer's per-page work, so the first
    // request to this route does not pay for it (prompt 157). Outside the
    // planner's catch: a failure here is not a plan error of the page.
    if (serverScriptPlan && !("error" in serverScriptPlan) && componentManifest)
      prepareServerScriptPlan(serverScriptPlan, componentManifest);

    const storedPage: StoredPage = {
      relativePagePath,
      absolutePagePath,
      content: buffer,
      storedAt: epochNow(),
      etag: makeEtag(buffer),
      compressedContent: undefined,
      usedComponentsSet,
      fileDependenciesSet,
      serverScriptPlan,
      // Attached only with a plan: a page that never runs a script at request
      // time has no use for it, and a static site keeps paying nothing.
      ...(serverScriptPlan && componentManifest ? { componentManifest } : {}),
      ...(cspHashes ? { cspHashes } : {}),
    };

    // Store the raw content immediately so the page is servable right away.
    // Brotli compression (quality 11 is CPU-heavy) is computed in the
    // background below and does not block "page ready" — the server falls
    // back to uncompressed content until compression finishes.
    this.#files.set(httpPath, storedPage);

    // Clear dirty flags
    this.#dirtyPages.delete(relativePagePath);
    this.#dirtyPages.delete(absolutePagePath);
    this.#dirtyPages.delete(httpPath);

    // Resolve any waiters
    const waitersToNotify: ((page: StoredPage | undefined) => void)[] = [];
    const keysToCheck = [relativePagePath, absolutePagePath, httpPath];
    for (const k of keysToCheck) {
      const waiters = this.#pageWaiters.get(k);
      if (waiters) {
        waitersToNotify.push(...waiters);
        this.#pageWaiters.delete(k);
      }
    }
    for (const resolveWaiter of waitersToNotify) {
      resolveWaiter(storedPage);
    }

    // Invert map for reverse lookup to efficiently know what files to update
    // Create entries in the map for each component name,
    // and add this file to a Set associated with the component.
    usedComponentsSet.forEach((componentName: string) => {
      if (!this.#components.has(componentName)) {
        this.#components.set(componentName, new Set());
      }
      this.#components.get(componentName)!.add(absolutePagePath);
    });

    // If a page no longer has component, remove that page from the component's set.
    //  ex: pageA has tag1 and tag2. then tag2 is removed from pageA.
    // tag2 should remove pageA from it's set.
    originalUsedComponentSet
      .difference(usedComponentsSet)
      .forEach((unusedComponent: string) => {
        this.#components.get(unusedComponent)?.delete(absolutePagePath);
      });

    fileDependenciesSet.forEach((depPath: string) => {
      if (!this.#fileDependencies.has(depPath)) {
        this.#fileDependencies.set(depPath, new Set());
      }
      this.#fileDependencies.get(depPath)!.add(absolutePagePath);
    });

    originalFileDependenciesSet
      .difference(fileDependenciesSet)
      .forEach((unusedDep: string) => {
        this.#fileDependencies.get(unusedDep)?.delete(absolutePagePath);
      });

    // Fire-and-forget: compress in the background and attach the result once
    // done. In dev mode, quality 1 (min) is 200x faster than quality 11 (max)
    // and avoids queuing heavy zlib tasks that delay dev server shutdown.
    // The `content === buffer` identity check drops a stale result if the
    // page was re-stored while compression was still running.
    const quality = getBrotliQuality();
    zlib.brotliCompress(
      buffer,
      { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality } },
      (err, compressed) => {
        if (err) return;
        const current = this.#files.get(httpPath);
        if (current && current.content === buffer) {
          current.compressedContent = compressed;
        }
      },
    );
    // Gzip fallback for clients that do not accept br. Same background and
    // staleness rules as brotli above.
    zlib.gzip(buffer, { level: getGzipLevel() }, (err, gzipped) => {
      if (err) return;
      const current = this.#files.get(httpPath);
      if (current && current.content === buffer) {
        current.gzipContent = gzipped;
      }
    });

    // Announce that the page is now servable from memory. Unlike `transpiled`,
    // which a boot or edit-cycle publication scope holds back until the post
    // phase has run, this fires at once: it exists so a browser tab waiting on
    // the boot page for THIS page can reload the moment a request would get
    // the real page, which is what a manual refresh already shows.
    eventEmitter.emit("page-stored", { relativePagePath });
  }

  getPage(httpPath: string): StoredPage | undefined {
    return this.#files.get(httpPath) || this.#files.get("/404");
  }

  /**
   * Exact lookup only — no 404 fallback. Lets the HTTP layer try path
   * normalizations (`/blog` vs `/blog/`) before falling back to the 404 page.
   */
  getPageExact(httpPath: string): StoredPage | undefined {
    const page = this.#files.get(httpPath);
    if (page) return page;

    if (httpPath.length > 1 && httpPath.endsWith("/")) {
      return this.#files.get(httpPath.slice(0, -1));
    }
    return this.#files.get(`${httpPath}/`);
  }

  removePage(absolutePagePath: string): void {
    const toDelete: string[] = [];
    for (const [httpPath, page] of this.#files.entries()) {
      if (page.absolutePagePath === absolutePagePath) {
        page.usedComponentsSet.forEach((componentName: string) => {
          this.#components.get(componentName)?.delete(absolutePagePath);
        });
        page.fileDependenciesSet?.forEach((depPath: string) => {
          this.#fileDependencies.get(depPath)?.delete(absolutePagePath);
        });
        toDelete.push(httpPath);
      }
    }
    for (const httpPath of toDelete) {
      this.#files.delete(httpPath);
    }
    // A deleted page must no longer own any failed-dependency entries.
    this.clearFailedDependencies(absolutePagePath);
    this.#failedPages.delete(resolve(absolutePagePath));
    // End the missing-page check for this deletion now. The browser's
    // file-removed event waits for the rebuild and any post script.
    eventEmitter.emit("page-removed", absolutePagePath);
  }

  removeByRelativePath(relativePagePath: string): void {
    const httpPath = getHttpPath(relativePagePath);
    const page = this.#files.get(httpPath);
    if (!page) return;
    page.usedComponentsSet.forEach((componentName: string) => {
      this.#components.get(componentName)?.delete(page.absolutePagePath);
    });
    page.fileDependenciesSet?.forEach((depPath: string) => {
      this.#fileDependencies.get(depPath)?.delete(page.absolutePagePath);
    });
    this.#files.delete(httpPath);
    this.clearFailedDependencies(page.absolutePagePath);
  }

  /**
   * Records that a dev build of the page failed, so a component edit rebuilds it. Without a
   * `buildError` (a newer job has the page) the error already recorded, if any, stays.
   */
  recordFailedPage(pagePath: string, buildError?: SseBuildError): void {
    const key = resolve(pagePath);
    this.#failedPages.set(key, {
      pagePath,
      buildError: buildError ?? this.#failedPages.get(key)?.buildError,
    });
  }

  /** A build of the page's file has ended well, all of its pages stored: nothing is left to mend. */
  forgetFailedPage(pagePath: string): void {
    this.#failedPages.delete(resolve(pagePath));
  }

  /** Whether the page's last error still waits to be mended. */
  hasBuildError(pagePath: string): boolean {
    return this.#failedPages.get(resolve(pagePath))?.buildError !== undefined;
  }

  /** The pages whose last build failed and that have not been removed since. */
  pagesWhoseLastBuildFailed(): string[] {
    return [...this.#failedPages.values()].map(({ pagePath }) => pagePath);
  }

  /** The error each failed page is waiting to have mended, by the page's source file. */
  buildErrors(): [pagePath: string, buildError: SseBuildError][] {
    return [...this.#failedPages.values()].flatMap(
      ({ pagePath, buildError }): [string, SseBuildError][] =>
        buildError ? [[pagePath, buildError]] : [],
    );
  }

  pagesThisComponentIsUsedOn(componentName: string): string[] {
    const pagesSet = this.#components.get(componentName);
    if (pagesSet) return [...pagesSet];
    return [];
  }

  pagesDependentOnFile(changedPath: string): string[] {
    if (!changedPath) return [];
    const normalized = relative(
      process.cwd(),
      resolve(process.cwd(), changedPath),
    ).replace(/\\/g, "/");
    const pagesSet = this.#fileDependencies.get(normalized);
    const failedSet = this.#failedDependencies.get(normalized);
    if (!pagesSet && !failedSet) return [];
    const result = new Set<string>(pagesSet ?? []);
    for (const page of failedSet ?? []) result.add(page);
    return [...result];
  }

  /**
   * Records the dependencies a page *attempted* to read even though its build
   * failed. These are kept separate from successful dependencies: they let the
   * configured compilation watcher rebuild the page when a missing helper is
   * created, changed, or removed. They are reclaimed when the page later
   * succeeds, changes imports, or is deleted.
   */
  recordFailedDependencies(
    absolutePagePath: string,
    attemptedDeps: string[],
  ): void {
    const deps = new Set(
      attemptedDeps.map((dep) =>
        relative(process.cwd(), resolve(process.cwd(), dep)).replace(
          /\\/g,
          "/",
        ),
      ),
    );
    // Replace this page's previous failed entries wholesale: a changed page has
    // a new import set, so stale failed deps must not linger.
    for (const [depPath, pages] of this.#failedDependencies) {
      pages.delete(absolutePagePath);
      if (pages.size === 0) this.#failedDependencies.delete(depPath);
    }
    for (const dep of deps) {
      if (!this.#failedDependencies.has(dep)) {
        this.#failedDependencies.set(dep, new Set());
      }
      this.#failedDependencies.get(dep)!.add(absolutePagePath);
    }
  }

  /** Removes this page's failed-dependency entries, e.g. when it rebuilds successfully. */
  /**
   * The missing dependencies recorded for a page (project-relative). A page
   * worker reads its own store with this after a failed compile and sends the
   * list to the main thread, whose store the watchers consult.
   */
  failedDependenciesOf(absolutePagePath: string): string[] {
    const deps: string[] = [];
    for (const [depPath, pages] of this.#failedDependencies)
      if (pages.has(absolutePagePath)) deps.push(depPath);
    return deps.sort();
  }

  clearFailedDependencies(absolutePagePath: string): void {
    for (const [depPath, pages] of this.#failedDependencies) {
      pages.delete(absolutePagePath);
      if (pages.size === 0) this.#failedDependencies.delete(depPath);
    }
  }

  /**
   * Every stored page, used by the production boot boundary to validate that
   * required server-script artifacts resolve before readiness is advertised.
   */
  pages(): StoredPage[] {
    return [...this.#files.values()];
  }

  /**
   * The source paths of every stored page with a server-script plan (prompt
   * 157). Their scripts render component tags at request time with the
   * manifest they were stored with, so a component input change (a component
   * file, a stylesheet a component imports) rebuilds them (every one, open or
   * not: a tab that opens later must not render the old component) and the
   * open ones reload like any rebuilt page.
   */
  pagesWithServerScriptPlan(): string[] {
    return [...this.#files.values()]
      .filter((page) => page.serverScriptPlan !== undefined)
      .map((page) => page.absolutePagePath);
  }

  trackOpenPage(httpPath: string): void {
    this.#openPages.set(httpPath, (this.#openPages.get(httpPath) ?? 0) + 1);
  }

  untrackOpenPage(httpPath: string): void {
    const count = this.#openPages.get(httpPath);
    if (count === undefined) return;
    if (count <= 1) {
      this.#openPages.delete(httpPath);
    } else {
      this.#openPages.set(httpPath, count - 1);
    }
  }

  get openPages(): string[] {
    return [...this.#openPages.keys()];
  }

  #isBooting = true;
  /** True until the initial full-page scan completes on dev server startup. */
  get isBooting(): boolean {
    return this.#isBooting;
  }
  setBootingDone(): void {
    this.#isBooting = false;
  }
}

export const mem = new MemoryStore();
