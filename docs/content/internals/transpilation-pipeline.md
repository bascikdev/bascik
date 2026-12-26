# Transpilation Pipeline

Bascik transforms source HTML into deployable HTML by replacing every custom component tag with its resolved, scoped content. The pipeline runs in two nested phases: the page phase and the component phase.

## Overview

Every time a source page or component file changes, `pageProcessing(filePath)` in `processing.ts` is called. This is the top-level entry point for the whole pipeline.

`processing.ts` owns scheduling, generations, and publication queues. The existing `processing.ts` exports remain available. The other responsibilities live in their own modules:

- **Page compilation and artifact accounting:** `page-transpile.ts`
- **Component expansion:** `component-expansion.ts`, the build's wrapper around the host-neutral loop in `component-expansion-core.ts`, which request-time rendering runs too
- **Minifier adapters:** `page-minification.ts`
- **Source locations and error reporting:** `page-diagnostics.ts`
- **Component discovery:** stays in `components.ts`; its markup helpers live in the `component-attribute-scan.ts`, `component-tags.ts`, `component-masking.ts`, `component-props.ts`, `component-slots.ts`, and `component-inheritance.ts` modules

Types and constants specific to each responsibility stay in that module.

Build scripts (`<script data-bascik-build>`) run **first**, before component resolution, so their output can contain component tags. Body HTML is minified _after_ it (see **Minify** below).

## Lifecycle and Pipeline Ordering Guarantee

Bascik guarantees strict, deterministic execution ordering across all compilation phases:

1. **Output Directory Cleaning:** In full builds and dev startup, `directory.out` is wiped cleanly before executing any lifecycle scripts.
2. **Pre-phase Lifecycle Scripts:** All `pipeline.exec` scripts configured with `phase: 'pre'` (or defaulting to `'pre'`) execute sequentially in array order and are fully awaited before any page or component compilation starts. This includes any watched scripts: their startup run is owned by the phase runner, so the later watcher registration does not re-run already-completed work.
3. **Parallel Lifecycle Scripts:** All `pipeline.exec` scripts configured with `phase: 'parallel'` launch alongside page compilation in both dev and build. Build joins all parallel tasks and the compilation/post branch before metadata finalization or success. Dev observes every outcome without blocking startup. Completion never recompiles pages or sends a reload. Later source edits select matching scripts and associated pages through one pre, parallel/compile, post cycle.
4. **Dev Server Initialization (dev mode):** In development mode, the dev HTTP/HTTPS server starts and registers watched exec handlers (`startExecDev`). Registering the watcher does not re-run startup work.
5. **Page and Component Compilation:** File watchers and initial multi-page transpilation (`watchFiles()` / `processAllPages()`) execute, compiling pages, evaluating page-level `<script data-bascik-build>` blocks, resolving components, injecting scoped CSS/JS, and writing output files.
6. **Post-phase Lifecycle Scripts:** All `pipeline.exec` scripts configured with `phase: 'post'` execute sequentially in array order after all page transpilation has completed.
7. **Post-build Artifacts:** Sidecar registration (`server-scripts.json`), CSP hash collection (`csp-hashes.json`), and the build manifest (`manifest.json`) are finalized and written to disk.

This guarantee ensures that `pre` scripts can reliably generate source files or data dependencies needed by build scripts and components, while `post` scripts can safely inspect or transform final compiled assets in `dist/`.

## Pages Left Out of a Build

`pages.excludeFromBuild` is applied in two places, both through `lib/build-exclusions.ts`, and only when `isBuild` is set:

- `readPagesDirectory` (`file-system.ts`) drops the source files an entry names. Page listing, the asset copy, inlined stylesheets and the sitemap all read the pages folder through it.
- `processAllPages` (`processing.ts`) drops the page jobs whose output path an entry names, once route templates are expanded.

A generated page that is left out still records its template as an owner, so a targeted build removes its earlier copy. It warns about any other copy.

## Artifact Accounting Ownership

Artifact accounting has a **single owner**: the main-thread disk writer. Collector state is process-local, so worker-local collectors can never reach the main thread. Every emitted artifact funnels through one owner so serial and worker builds record identical manifest and CSP metadata.

- `transpilePage` computes each page's inline script/style CSP hashes from its **final emitted HTML** (`computePageCspHashes`) before the bytes are transferred. It never records to a global collector itself, because the compiling agent (a worker or the main thread) is not the accounting owner.
- The single owner is `writeTranspiledPage` (in `page-transpile.ts`). It writes the file and, **only after a successful write**, records the page's manifest entry and CSP hashes. A failed write throws before recording, so a failed write is never accounted as emitted.
- In the worker path (`processAllPages` with `pipeline.workers: true`), `page-worker.ts` passes `deferDiskWrite: true` to `transpilePage`, so the worker computes and transfers the bytes but never writes or records. The main thread writes the transferred bytes (a `Buffer` view over the transferred `ArrayBuffer`, no decode) and records manifest and CSP from them.
- Serial builds go through the same `writeTranspiledPage` owner, so both modes produce byte-identical artifact metadata.
- Raw-copied assets (`copyReplicatePath`) are recorded at the **destination** in `dist/` after a successful copy, including hash-equal no-op copies. Recording the source path was the raw-asset defect: the manifest collector rejects paths outside `dist/`, so those assets silently vanished from the manifest. A failed copy throws before recording.
- The manifest, `csp-hashes.json`, `server-scripts.json`, and `ownership.json` remain explicitly excluded from being served and are regenerated each build, so no stale entries survive between builds.

## Targeted Build Owned Artifact Transactions

A `bascik --build --only …` (targeted) build runs in a **fresh CLI process**. Its
process-local collectors and in-memory route caches are empty, so without a
durable source-to-output ownership inventory a targeted build used to silently:

- drop untouched B's server-sidecar entry (the sidecar writer serialized only the
  current process's registry), and
- leave a route removed from a dynamic template behind (the removed-route
  knowledge lived only in the in-memory `templateToGeneratedRelativePaths` map).

Bascik persists a **versioned source-to-output ownership inventory** at
`.bascik/dist/ownership.json` (see `lib/ownership.ts`). Every output file and
server-sidecar script is owned by exactly one source page. The inventory is the
single source of ownership truth; it is never inferred from filename prefixes or
mutable traversal order.

- Rebuilding a page **exactly replaces** that owner's recorded outputs and
  scripts with what the current build produced.
- A source page not in the targeted set is an **untouched owner**: its prior
  outputs and scripts are **retained**. This is what keeps untouched B's server
  script resolvable after A is rebuilt.
- A dynamic template that is rebuilt and now emits fewer routes (down to zero)
  is a rebuilt owner whose shrunken output set prunes the removed routes. A
  template that emits zero routes is recorded as a rebuilt owner with an empty
  set so its prior outputs are pruned too.
- Removed outputs are computed **only for rebuilt owners** from the difference
  between their prior and current output sets, so an obsolete output is never
  deleted based on a filename guess.

### One transaction for HTML, sidecar, manifest, and CSP

`finalizeOwnedArtifacts` (in `lib/ownership.ts`) reconciles the sidecar,
`manifest.json`, and `csp-hashes.json` from the **same** merged ownership
inventory as the HTML prune. Individual collectors no longer implement their own
merge rules; the coordinator is the single merge owner. Non-page files (raw
assets, sitemap, robots) are retained across targeted builds because they are
not owned by a page.

- Manifest and CSP entries for a still-owned page output come from the current
  build or the retained prior entry; entries for a pruned output are removed.
- The sidecar survives only for owned script ids: a rebuilt owner's scripts come
  from this build, an untouched owner's scripts are carried over from the prior
  sidecar.
- A full build cleans `dist/` at startup, so the coordinator publishes the
  current process's state fresh with no merge.

### Staging, validation, and rollback

Metadata commits are **staged and atomic**: the entire reconciled artifact set
(ownership, manifest, CSP, sidecar) is first written to temp siblings and
validated (each staged file must parse back to the intended JSON object), and
only after every artifact staged successfully are the temps renamed over their
targets. Obsolete outputs are deleted **only after** those commits succeed.

- A failure while writing or validating any staged artifact aborts **before any
  rename**, so the previous valid artifact set is left completely untouched.
- A rename failure surfaces and aborts **before** deleting any obsolete output,
  so a failed targeted update never deletes a file the committed metadata still
  references.
- Either failure, or any other step that throws once staging has begun (a
  component build script failing while the component manifest is built),
  removes every temp sibling still on disk before the error surfaces. A
  targeted build never clears the private folder, so leftover
  `.<name>.<pid>.tmp` files would otherwise pile up, one per failed run.
- Corrupt or schema-incompatible `ownership.json` (or a missing one) is treated
  as **no reliable ownership**: the targeted build degrades to the safe additive
  merge, logs a warning, and writes a fresh inventory so future builds are
  correct. This is the explicit safe first-targeted-build behavior. The
  manifest and CSP keep every prior entry, and the sidecar keeps every prior
  page script no rebuilt page claims, under the synthetic `retained-scripts`
  owner, so an untouched page's placeholder still resolves in this build and
  in the next targeted one. A rebuilt page that claims one of those scripts
  takes it back; a full build drops the owner.
- Full removal of a source page is only pruned when that page is rebuilt. A page
  deleted without being in a later targeted build is retained until a full build
  because a targeted build cannot know whether a source was deleted versus merely
  not rebuilt.

### Contract: why global artifacts still need a full build

Whole-site artifacts (`sitemap.xml` and `robots.txt`) are not owned by a single
page, so a targeted build keeps the documented behavior: it **warns and skips**
regenerating them rather than publishing a partial site map. Regenerate them with
a full `bascik --build`. This is a deliberate contract of targeted builds, not a
bug workaround.

## Multi-Page Startup: `processAllPages`

On startup (and whenever a component is added), the watch system calls `processAllPages()` instead of invoking `pageProcessing()` once per file. This avoids redundant I/O:

1. **Hoist shared computation.** `listComponents()` and `resolveInlineStylesHtml()` each run **once**, in parallel, before any page is processed. The results are passed to every page rather than re-computed per page.
2. **Prioritize open pages first.** In dev mode, `partitionByOpenPages()` separates pages into those currently open in active browser tabs and background pages. Active pages are transpiled, committed to `MemoryStore`, and have their `"transpiled"` reload events emitted immediately, so open browser windows update without waiting for the full site to compile. The home page (`/`) is the next page, then the rest in file order. A build keeps the listing order. See [Compile order](server#open-page-priority-transpilation-partitionbyopenpages).
3. **Transpile each page.** By default, pages are transpiled on the main thread via `processPageBatch()`. Main-thread dispatch approximates per-page synchronous work by accumulating execution segments around asynchronous pauses.

   The logged `transpiled: ... in Nms` duration excludes time parked at Bascik's explicit await boundaries, but it is not a measurement of total CPU time and does not include asynchronous callee continuations that run while the page is paused.

   The build-script child processes it excludes are reported separately on the same line as `(+<time> in N build scripts[, M cached])`, and the `pages transpiled` summary totals the scripts that ran and were served from cache (see [When every script runs again](/scripts/build#when-every-script-runs-again)).

   When `pipeline.workers: true` is configured in `bascik.config.ts`, `processAllPages()` uses a worker pool instead (see [CPU-aware worker pool](/internals/architecture#cpu-aware-worker-pool-opt-in)).

   Each page worker loads the config itself, and a worker thread does not inherit `process.argv`, so the pool passes an explicit `--config <path>` on to its workers as a resolved path; without the flag a worker discovers the same file the main thread did.

4. **Apply side effects on the main thread.** As each page finishes transpilation, the main thread runs `mem.storePage()` and emits the `"transpiled"` event. Brotli compression inside `storePage()` runs in the background and does not block the page from being marked ready or served.
5. **Write HTML without delaying dev serving.** Build mode awaits each write to `dist/`. In dev mode, Bascik first commits the page to `MemoryStore`, then starts the `dist/` write asynchronously. The server can return the updated page while that disk write is still pending.
6. **Publish artifacts from the single owner.** In build mode, the main thread is the single owner of disk publication and artifact accounting. A worker transfers the page bytes (UTF-8 `ArrayBuffer`, no structured-clone copy) and the main thread writes them and records the manifest and CSP. See [Artifact Accounting Ownership](#artifact-accounting-ownership).

### Coalesced full rebuilds in dev

In dev mode, several watcher events rebuild every page: a page added or deleted, a component added, and an inlined stylesheet added, changed or deleted. A burst of such events (a `git checkout`, an unzip, a script writing many pages) fires one event per file.

`watch.ts` sends all of them through one `coalesceRuns()` helper (`coalesced-run.ts`): the first event starts `processAllPages()`, and every event that arrives while it runs shares one trailing rebuild that starts when it ends. So a burst costs at most two full rebuilds, not one per file, and the trailing rebuild still sees every file the burst wrote.

A failed rebuild is logged once as a `[bascik] watch error:`, not once per event.

Before this, 300 pages written at once into a 2,000-page site started about 300 overlapping rebuilds; the dev server ran out of file handles (`EMFILE`) and then memory.

## Generation Ownership: Monotonic Dev Publication

Concurrent invalidation entrypoints (`processPageBatch`, `pageProcessing`, and the worker path in `processAllPages`) can race for the same page. Without coordination, an older, slower batch could finish _after_ a newer direct edit and overwrite the newer state in memory, on disk, in the dependency indexes, or in the reload stream.

Bascik assigns every page a monotonically increasing **generation**. A job claims one before it reads anything for the page, carries it, and when it completes applies its side effects (memory store, disk write, sidecar record, `transpiled` event) only if that generation is still the latest for the page:

- `pageProcessing` (a page save) claims a **fresh** generation when the watcher reports the save, before it waits on the page's queue or reads the page. A route template's batch publishes under that same generation instead of claiming another after the template was read.
- `processPageBatch` (a component edit, a watched-path edit) claims a fresh generation for each page when it starts, before it loads the component list or reads a page.
- `processAllPages` (a full rebuild, the boot compile) claims a fresh generation for every page as soon as the pages are listed, before it loads the component list, expands a route template, or reads a page, on the serial and the worker path alike.
- `removePage` bumps the generation, so in-flight work for a deleted page cannot resurrect it.
- Dynamic route templates claim one generation shared by their generated route set, so a route is never dropped by a stale half of a template rebuild.

Because no job reads its inputs before it claims, the job that claimed last read the newest files, so a newer edit always supersedes an older one regardless of completion order. A job checks its generation again after every await before the store, the dev component manifest included, so nothing awaits between that check and the store.

A job that fails follows the same rule: its error reaches the overlay only if its generation is still the latest, because the newer job reports for itself.

An edit of a component or an imported file finds its pages by what their last build used, so it misses a page whose running build is the first to use it. When a job ends, stored or failed, it looks up again the edits that arrived after its claim and rebuilds the pages they missed.

The disk-write queue is versioned:

- A queued write carries its page's generation and is skipped if that generation is superseded.
- `removePage` removes the page's `dist/` file on the same queue, after the writes queued before it.
- The generations, the page queues and the route templates' recorded routes are all keyed by the page's absolute path, so a relative and an absolute path to one page share them.
- A deleted route template's routes are read when it is deleted: a template added back while the removal waits records its own routes, which the removal leaves alone.
- A reload that a compilation holds until it ends (the dev boot, an `exec` source cycle) is sent only if the job that published it is still the newest for its page.

This guarantees the displayed, on-disk, and reloaded content all describe the same newest generation.

## Phase 1: Page Phase (`pageProcessing`)

The page phase prepares the source HTML document and orchestrates the component phase:

For bracket-parameter pages, `<script data-bascik-routes>` runs before page build scripts. Its genuine relative and import-root ESM specifiers are rewritten (relative against the containing page or external routes script file, `@/` against `scripts.importRoot`) before the cached temporary module executes.

1. **Execute build scripts.** Page and per-use component `<script data-bascik-build>` blocks run as Node.js ESM modules.

   `<script data-bascik-build-once>` runs once without page or route context:
   - in a component, during registration, before scoping and expansion, so every use shares it;
   - in a page, before its build scripts;
   - in a dynamic route template, once in `expandPageToJobs`, so every route shares it.

   Relative imports resolve from the script's source, and `@/` uses `scripts.importRoot`; generic data paths use `process.cwd()`. A bare leading `/` is rejected.

   The default export returns replacement HTML; tags in the output resolve in step 4. Output from both directives is disk-cached (see [Build Script Output Cache](#build-script-output-cache-batch-execution) below).

2. **Extract body and head.** The inner content of `<body>` and `<head>` are extracted separately so component injection can happen in both zones independently.
3. **Obtain component list.** On the multi-page startup path (`processAllPages`), the list is pre-computed once and passed in. On a single-page re-transpilation, it is loaded from `src/components/` at this point.
4. **Run component phase.** `recursivelyTranspile` is called on both the body and head HTML strings. Each call returns a `TranspileResult` containing the resolved HTML and the list of components that were used.
5. **Collect and deduplicate CSS.** All CSS from used components is gathered. Since multiple instances of the same component share identical scoped class names, `scoping.deduplicateCss` emits a single `<style>` block regardless of how many times a component appears on the page. Any global stylesheets configured via `assets.inlineStyles` are also injected into `<head>` at this stage.
6. **Rewrite base paths.** When `base` is not `/`, root-relative HTML and CSS URLs receive the normalized prefix. This runs after component ID-reference rewriting, so `href="#id"` and `url(#id)` are already final and remain untouched, and before minification. Markup-like text in comments and raw-text elements is shielded. With the default `/`, the step returns the original bytes immediately.
7. **Inject live-reload script.** In dev mode only, a small `<script>` that opens a Server-Sent Events connection to `/bascik-live-reload` is appended to the body.
8. **Extract server scripts to sidecar.** Any `<script data-bascik-server>` blocks have their source recorded in the server sidecar registry and are replaced with inert placeholders (`<script type="text/bascik-server" data-bascik-server-id="...">`). This keeps server source code out of the emitted HTML.
9. **Minify.** HTML comments are stripped and excess whitespace is collapsed via `minifyHtml`. This runs _after_ component resolution so that whitespace-sensitive content inside resolved components (e.g. `<pre>` blocks from `<code-block>`) is preserved intact.
10. **Reassemble HTML.** The resolved body and head are placed back into the original HTML document structure. An idempotent whole-document base-path pass then covers URL-bearing attributes on the `html`, `head`, and `body` opening tags.
11. **Store and write output.** In build mode, the finished HTML is written to `dist/` before transpilation completes. In dev mode, the result is stored in the in-memory page store first, then written to `dist/` asynchronously so serving never waits for file I/O. Writes for repeated edits to the same page are serialized.
12. **Emit transpiled event.** `eventEmitter.emit("transpiled")` triggers live-reload for any connected browser.

### Printed Output Guards

These apply to step 1. Before a build script's stdout is spliced into the page, `removeOutputDirectives` (`pkg/src/lib/output-directives.ts`) strips every `data-bascik-build`, `data-bascik-build-once`, `data-bascik-server`, `data-bascik-stream`, and `data-bascik-routes` script from it, and the page logs one warning naming them. Without this, the multi-pass loop in `page-transpile.ts` would execute a printed build directive and register a printed server or stream directive, so data printed from a CMS body or an API response could run code. The script cache stores the raw stdout; the removal is reapplied on every use.

A `BASCIK_ROUTE` payload over 32 KB is written to a temporary file and restored into `process.env` by a `--import` preload before the script and its imports run (`spillLargeEnv` in `script-runner.ts`). The OS rejects large environment strings with `E2BIG`: 128 KiB per string on Linux, about 1 MiB in total on macOS.

### Output Directory Lifecycle

Dev and build runs remove `directory.out` before pre-phase lifecycle scripts execute, then repopulate it from the current source tree. This prevents deleted pages, renamed assets, and removed dynamic routes from surviving as stale deployment output. Cleaning happens before pre-phase scripts so files those scripts intentionally generate in `dist/` remain available to the rest of the run. Production server mode (`bascik --server`) reads an existing build and never cleans it.

During a dev session, the active file watcher also removes corresponding output files when it receives deletion events (`unlink` and `unlinkDir`).

## Build Script Output Cache & Batch Execution

Each uncached `<script data-bascik-build>` block runs in its own fresh Node.js child process, which costs a Node startup (about 30 ms) plus the time to load the modules it imports. Warm builds avoid that cost through the disk cache below, for every script whose inputs have not changed.

### Per-Script Execution

When a page contains uncached build scripts:

1. Each script is written to a temporary module and run, one at a time and in document order, in its own child process. Scripts never share a module registry, so a helper's process-local state is never shared between them.
2. Every child starts the same runner file, written once per compiler process (or page worker thread) so Node's compile cache reuses it. The script to run arrives in the environment, and the result travels back in a private result file, separate from stdout and stderr.
3. The runner records whether the script read, tested for, or enumerated `BASCIK_PAGE_PATH`, `BASCIK_PAGE_FILE`, or `BASCIK_ROUTE`. A component script or dynamic route script that did not is stored under a second, page-independent key as well, and other pages reuse that output instead of starting a process (see `sharedKey` in `build-scripts.ts`). Uses of a component on the same page still each run.
4. Outputs are cached on disk and spliced into the page by tag index.

### Location

Cache entries live under `node_modules/.cache/bascik/script-cache/` as individual JSON files named by their cache key:

```text
node_modules/.cache/bascik/script-cache/<sha256>.json
```

Each file contains `{ "v": <version>, "output": "<html>" }`. The `v` field is a hard-coded integer in `build-scripts.ts`; bumping it at the source level immediately invalidates every existing entry across all projects.

### Cache key

The key is the SHA-256 hex digest of:

1. The cache version integer and the installed `@bascik/bascik` version (read once per process by `readVersion()`), so an upgrade never reuses output an older runner produced. The integer still covers changes that keep the version, such as edits in a linked checkout.
2. The authored script content before relative import specifier rewriting.
3. `"1"` or `"0"` for build vs. dev mode (`isBuild`), since the same script may produce different output in each mode via the `BASCIK_BUILD` env var.
4. The source file path (`BASCIK_SOURCE_FILE`).
5. The page file path (`BASCIK_PAGE_FILE`).
6. The page route path (`BASCIK_PAGE_PATH`), so component build scripts that depend on page context use distinct cache entries on different pages.
7. The site URL (`BASCIK_SITE_URL`), since it can influence output and changes rarely.
8. The normalized deployment base (`BASCIK_BASE`), since scripts can emit base-aware output.
9. The absolute path of the pages folder (`BASCIK_PAGES_DIR`).
10. The dynamic route payload (`BASCIK_ROUTE`), if applicable.
11. The normalized path and full content of every detected local dependency. Relative ESM imports are followed recursively from each containing module, while generic quoted data paths are rooted at `process.cwd()`.
12. The resolved package identity for every external (bare, scoped, subpath) package the script or one of its local helpers imports: resolved entry content and manifest, plus the bounded transitive package graph (`package-identity.ts`). A helper's packages resolve from the helper, then from the project. Each importing file's identity is kept until the next `clearBuildScriptCaches()`, not computed per page. A script with no package imports contributes nothing for this item.
13. The content of the source file and page file, only when the script or one of its local dependencies names `BASCIK_SOURCE_FILE` or `BASCIK_PAGE_FILE`. A helper that reads its own page (for example to copy `<title>` into `og:title`) re-runs when that page changes. Both files are recorded as dependencies, so a dev edit drops the memoized output. Scripts that name neither variable keep their key across page edits.
14. The script's language, only when it is TypeScript: `ts` for a `type="text/typescript"` tag or a `.ts` `src=`, `ts-compiler` when `scripts.typescript` names a compiler. The same text runs as different code in each, so a cached TypeScript run never answers the body once its marker is removed. JavaScript contributes nothing, so existing JavaScript entries keep their keys.

File references are extracted by `extractScriptDeps()` (exported from `build-scripts.ts`). It lexically identifies genuine relative and import-root (`@/`) ESM specifiers and path-like string arguments used in code, so editing an alias-imported helper invalidates the cache and triggers a dev rebuild. The following paths are illustrative examples, not an exhaustive list of supported directories or extensions:

```text
'./content/foo.md'          → included in key
'scripts/md-renderer.ts'  → included in key
```

If the script contains no detectable references, items 1 through 9 still contribute to the key.

A script that reads the clock (`readsClock` in `scanScript()`: `new Date()` or `Date()` with no argument, `Date.now`, `Temporal.Now`), itself or through a local module it reaches, gets a key that starts with `clock-`. Its output stays in memory and is never written to disk: pages of one build share it within each page worker, and the next build runs the script again. Every `clearBuildScriptCaches()` call drops it, so in the dev server any edit does, and the script runs again when its page is next compiled. A component's `data-bascik-build-once` output is also held in the component list, so that script runs again when the list is next loaded, after a component is saved. The time is not part of the key because an entry kept for the day, or the year, would still print an old hour or month.

### Invalidation

Because the content of every referenced file is hashed into the key, editing a content file produces a new key for any script that references it, giving a cache miss. Scripts on other pages that do not reference that file keep their old keys and continue to hit the cache.

The resolved package graph is also part of the key. Upgrading an npm package, editing the entry file of a workspace/`file:`-linked package in place, or changing a transitive package a build script imports all produce a new key without any script edit or manual cache clear (see `package-identity.ts`). An edit to another file of a linked package, with its manifest unchanged, does not: only the entry file and the manifest are read. To clear the whole cache, delete its directory:

```sh
rm -rf node_modules/.cache/bascik/script-cache
```

### Interaction with `pipeline.workers`

When `pipeline.workers: true` is set, worker threads share the same filesystem and therefore the same cache directory. On the first (cold) build, multiple workers may independently get a cache miss for the same script, spawn child processes, and write the same entry. Because every worker writes the same content for the same key, the last write wins harmlessly. On subsequent builds all workers benefit from the cached entries.

## Phase 2: Component Phase (`recursivelyTranspile`)

The component phase repeats until no custom component tags remain in the HTML string. On each pass it finds the first component tag, fully resolves it, and substitutes it. It then repeats until no more tags are found. `recursivelyTranspile` (`component-expansion.ts`) plugs the build's scope, instance ids, config and diagnostics into `expandComponents`, the loop in `component-expansion-core.ts`. That module imports nothing from Node, so the request-time renderer runs the same loop on server and stream script output (see [Request-time component rendering](/internals/server#per-request-data-bascik-server-and-data-bascik-stream-execution-server-scriptsts)).

The loop is iterative and stays linear in the page size: everything before the last substitution is already resolved, so the next search resumes at its start, and the raw-text mask is resumed from a checkpoint with the inserted template's mask spliced in rather than re-masking the whole page. `components.expansionLimits` (`maxInstances`, default 10,000, and `maxPageLength`, default 50 MiB) stop a runaway expansion with an error.

### Fast-path string guards and raw-text masking mechanics

Component tags are valid markup only outside of raw-text elements. Text like `<my-card>` inside a `<script>` (for example, a JSON-LD schema string), a `<style>` comment, or a `<textarea>` is content rather than component usage. Resolving tags inside raw-text elements would inject component markup, including stray `</script>` closing tags, into script or style content and corrupt the document.

To prevent corruption while maintaining high performance, every tag search operates on a masked copy of the HTML generated by `maskRawTextContent`:

1. **Fast-path string existence guards:** Before running regex operations, `maskRawTextContent` performs a fast string check (`!htmlString.includes("<!--") && !/<(?:script|style|textarea)[\t\n\f\r />]/i.test(...)`). Pages that do not contain comments or raw-text tags bypass masking regexes entirely. Similarly, DOM selector script rewrites (`prefixElementAttribute`), CSS custom property/layer/container scoping, prop injection, and slot replacements use `.includes()` guards to skip regex execution when target identifiers or markers are absent.
2. **Space-masking and index alignment:** The mask replaces the inner text of `<script>`, `<style>`, and `<textarea>` elements with an equal number of space characters. Because space characters preserve exact string lengths and byte offsets, character indices found in the masked copy (`getFirstComponent`, `findOpenTag`, self-closing fallbacks, and `findMatchingClose` depth counters) match the original string precisely. The compiler slices and splices the original string at those exact indices without allocating secondary offset maps or corrupting raw-text content.
3. **Tag names end where the browser ends them:** The HTML tokenizer reads a tag name up to whitespace, `/`, or `>`. So a raw-text element opens only for the exact name (`<style>`, `<style media="print">`, `<style/>`), and `<style-guide>` or `<script-loader>` is an ordinary custom element whose content stays live markup, even when a real `</style>` follows later. Likewise a component tag matches only when the component name is the whole tag name: `<my-card.foo>`, `<my-card:wide>`, and `<my-card</p>` are other tags to a browser, so they are left as written.
4. **Tags inside other tags are text:** A `<script>`, `<style>` or `<textarea>` written inside another tag opens nothing, so `<p title="Add a <script> tag">` does not hide the page up to the next real `</script>`. That includes an attribute value, an attribute name (`<div <style>>`), and another tag's name (`<p<style>` is one element named `p<style`). The same holds for a component tag: `<p<my-card>`, `</p <my-card>` and a bogus comment such as `<!x<my-card>` or `<?<my-card>` (which runs to the next `>`) are not usages. A comment with no end is the one exception: the browser hides the rest of the page, but the compiler leaves it as text, so tags after it are still expanded.
5. **End tags end where the browser ends them:** A raw-text element or a component ends at `</name` followed by whitespace, `/` or `>`, and then anything up to the next `>`. So `</style/>`, `</style media="x">` and `</my-card >` are end tags, while `</style\v>` (a vertical tab) or `</style` followed by a no-break space is an end tag of another name and ends nothing.
6. **Only `<script>`, `<style>` and `<textarea>` are masked:** A component inside `<title>` is expanded, so a component whose template is plain text can fill a page title (`<title><site-name></site-name> | Docs</title>`). A browser would show the tag itself as text there, so only use one whose output is text.

   Components inside `<noscript>` are expanded too: with scripting off, its content is markup, and that is when it shows. The same goes for the legacy `<xmp>`, `<iframe>`, `<noembed>`, `<noframes>` and `<plaintext>`, whose content a browser reads as text or does not show.

   In the other direction, a `<style>` inside `<svg>` or `<math>` is masked like any other, although a browser reads its content as markup, so a component tag there is left as written.

7. **Unresolved tag scanner:** The unresolved-tag warning scanner uses the same masking approach, stripping raw-text content before checking for leftover hyphenated custom tags.

For each component tag found:

### Step 1: Scoping pipeline

A deterministic `instanceId` (an 8-character hex hash derived from page path, component name, and occurrence ordinal via `deriveInstanceId` in `names.ts`) is generated for this occurrence of the component. An ordered list of transform functions is assembled and applied in a pipeline (each step receives the output of the previous):

1. `prefixElementAttribute(c, "id", instanceId)`: scopes `id` attributes and all corresponding JS DOM selector references.
2. `prefixElementAttribute(c, "name", instanceId)`: scopes `name` attributes and `getElementsByName` calls. Runs only when `scoping.attributes.name` is on; it is off by default, so `name` ships as written.
3. `prefixElementAttribute(c, "class", instanceId)`: scopes class names in HTML attributes, CSS, and JS selector calls.
4. `namespaceScriptTags(c)`: wraps every inline `<script>` in an IIFE, pads it to the source line recorded when the component file was read, and appends a `//# sourceURL` comment for browser DevTools source attribution. The second and later instances of a component get `?instance=N` on that URL after the pipeline runs.

Each step is skipped if disabled in `bascik.config.ts`.

### Step 2: Template resolution

1. **Props.** `injectProps` replaces every `data-bascik-prop-*` placeholder in the component template with the corresponding attribute value from the usage tag.
2. **Named slots.** `replaceNamedSlots` fills each `data-bascik-slot="name"` zone in the template with the matching `<div data-bascik-slot="name">` content from the usage site.
3. **Default slot.** The inner content of the usage tag is placed into the element carrying `data-bascik-slot` (no value). If the usage tag has no inner content, the template's fallback content is preserved. Nested component tags in the template are set aside first so their own content is not mistaken for the template's, but the usage site's default slot content is also applied to a valueless marker written between a nested component's tags. That is how `children` is forwarded to an inner component.
4. **Attribute inheritance.** `mergeAttributesOntoRoot` copies pass-through attributes (`aria-*`, `data-*`, `class`, etc.) from the usage tag onto the component's root element. If the component template contains multiple root elements (or leading comments, `<script>`, or `<style>` blocks), attributes are merged onto the first root HTML element.

### Step 3: Substitution

`replaceTag` replaces the original usage tag in the parent HTML string with the fully resolved component HTML. The outer loop runs again on the updated string. Because component templates can themselves contain other component tags, this naturally handles any depth of nesting.

## Termination

The recursion terminates when `getFirstComponent` no longer finds any custom tag in the HTML string, i.e., when all recognized component names have been replaced with vanilla HTML.

> **Performance note.** Each call to `recursivelyTranspile` uses the same in-memory `ComponentList` built once at the start of the pipeline.
>
> In the multi-page startup path, this list is pre-computed once and sent to every worker in one settings message before its first page (the pool itself starts earlier, while the list is still loading). Components are never re-read from disk per page or per worker.

## Selective Re-transpilation

When a component file changes during dev, Bascik does not reprocess every page. The memory store maintains a reverse index mapping each component name to the set of pages that use it. `selectivelyProcessPages` uses this index to retranspile only the affected pages.

Component stylesheets inline their local `@import` files, so an imported file is an input of every component that imports it. `listComponents` records each imported path (nested imports included, and missing files too, so creating one later is seen) against the importing component names, and `componentsImportingStylesheet(path)` reads that record. The component watcher, the pages-directory asset watcher (`processPagesImportingStylesheet`), and the combined source observer in `watch-source.ts` each add the pages of those components to the rebuild. The record from the last listing is kept across cache invalidation, because the lookup happens before the components are listed again.

Import resolution is idempotent: `@import` text inside comments, strings, and unquoted `url()` tokens is skipped, which includes the `not found` marker a missing import leaves behind. The scoping pass resolves a component's imports once, before it forms the `scopedCssCache` key, so the key holds the imported file contents read on that run and an edited import can never return a stale memo entry.

## Scoped Name Format

All scoped attribute names follow this pattern:

```text
bascik__<componentName>__<instanceId>__<originalName>

# id attributes (and name, with scoping.attributes.name: true) include instanceId for uniqueness:
bascik__my-nav__a1b2c3d4__search-input

# class attributes use component name only (no instanceId):
bascik__my-nav__toggle-btn

# classes generated for element and #id selectors (p { }, #btn { }):
b_el_my-nav_p
b_id_my-nav_btn
```

The generated classes start with `b_el_` and `b_id_` so they never equal an authored class, which always starts with `bascik__`.

When `minify.identifiers` is enabled (the default for builds), each full scoped or generated name is hashed to a short alphanumeric string using SHA-256 with Base62 encoding before being written to the output, e.g. `b2Y4G9eD1K8b`. See [Scoping System](/internals/scoping-system#the-naming-scheme) for full details.
