# Server Architecture

Bascik's server infrastructure powers both local development (`bascik`) and per-request production serving (`bascik --server`). Designed as a modular 4-tier pipeline, the server handles request routing, static file serving, `data-bascik-server` request script execution, live reload SSE streams, in-memory caching, port environment overrides, and security hardening.

## Modular Architecture (`server.ts`, `http.ts`, `http2.ts`, `pki.ts`)

Bascik separates protocol management from request routing using a 4-tier architecture:

```text
  [server-dev.ts (Dev) / server-prod.ts (Prod)]
                          │
                          ▼ (startServer)
                 [server.ts Orchestrator]
                          │
                 ┌────────┴────────┐
                 │ (tls.enabled:   │ (tls.enabled:
                 │  false)         │  true)
                 ▼                 ▼
             [http.ts]          [pki.ts Cert Gen]
          (HTTP/1.1 Server)        │
                 │                 ▼
                 │             [http2.ts]
                 │          (HTTP/2 Server)
                 │                 │
                 └────────┬────────┘
                          ▼
           [server.ts: createRequestHandler]
                          │
         ┌────────────────┴────────────────┐
         ▼ (HTML pages, both modes)         ▼ (non-HTML static assets, both modes)
  [In-Memory Store (mem.ts)]        [Disk Filesystem (dist/ or on-the-fly)]
         │                                 │
         └────────────────┬────────────────┘
                          ▼
         [data-bascik-server Execution]
                          │
                          ▼
                  [HTTP Response]
```

1. **`server.ts`**: Central server orchestrator. Defines the unified `createRequestHandler()` routing pipeline, `startServerInstance()` port binder, rate limiter, security header handler, and top-level `startServer()` dispatcher.
2. **`http.ts`**: Plaintext HTTP/1.1 server (`node:http`). Wraps `http.IncomingMessage` and `http.ServerResponse` into Bascik's request context.
3. **`http2.ts`**: Opt-in encrypted HTTP/2 server (`node:http2`). Wraps `ServerHttp2Stream` into Bascik's request context.
4. **`pki.ts`**: Generates TLS certificates when `http.tls.enabled: true` is configured and certificate files are missing on disk.

## Plaintext HTTP/1.1 Default vs HTTP/2 TLS

Plaintext HTTP/1.1 is active by default because it works instantly across all local development tools and integrated browsers without untrusted certificate warnings or platform trust setup.

For production HTTP/2 protocol parity during local development, enable TLS in `bascik.config.ts`:

```ts
export default {
  http: {
    tls: {
      enabled: true, // Server boots over https://localhost:8443 (HTTP/2)
    },
  },
};
```

When `http.tls.enabled: true` is active, `pki.ts` looks for local `bascik-cert.pem` and `bascik-privkey.pem` files. If missing, it attempts to generate CA-trusted certificates using `mkcert` (if available) or falls back to OpenSSL self-signed certificates. Present files are parsed with `X509Certificate`: an expired or not-yet-valid default certificate is regenerated with a warning, and a configured `certFile` in that state is kept and warned about, never replaced.

## Adapter Development Mode (`bascik --target`)

`bascik --target cloudflare` and `bascik --target netlify` use a separate development path from the in-memory Node server below:

1. Run a complete production compilation and adapter build, rather than a selective in-memory page update.
2. Start the real platform runtime: Wrangler's local workerd for Cloudflare, or Netlify Dev from the project root after installing the Netlify output. Each start listens on a freshly allocated loopback port, so a restart never depends on the previous runtime's port still being free.
3. Expose a local HTTP proxy at `http://127.0.0.1:8787` for Cloudflare or `http://127.0.0.1:8888` for Netlify, with `--port` and `--host` overrides.
4. Watch source changes, rebuild the complete adapter bundle, and notify connected browsers to reload. Live-reload code is injected into local HTML responses, not written to the emitted production artifacts.

Request-time scripts and API routes run in the platform runtime, not the Node server's script registry. The proxy is HTTP only; `http.tls.enabled` applies to the Node server, not this proxy. Requests may receive 503 while rebuilding or after a failed build. The watcher survives compilation failures and retries on the next source edit; it does not guarantee last-good serving.

Cloudflare local bindings persist under the project's `.wrangler/state/`, not the generated adapter output. Rebuilding source files therefore preserves local KV, D1, R2, and Durable Object state.

When no site URL is configured, adapter development uses the local proxy origin for sitemap, robots, and canonical URL generation. An explicit site URL, including one in `.env`, takes precedence. Production builds still require a configured site URL when those generators are enabled.

Bare `bascik` keeps its existing in-memory authoring path. `bascik --build --target ...` remains a one-shot production build with no watcher, proxy, or live-reload injection. Direct Wrangler and Netlify previews of that output remain production acceptance paths.

Platform child processes inherit terminal output, but not input: Bascik owns the development session and Ctrl+C shutdown. Platform-specific interactive exit hotkeys are disabled.
On shutdown, the adapter launcher stops the active build and runtime alongside the watcher and proxy. Repeated Ctrl+C presses, including interrupts forwarded by npm, wait for that same shutdown instead of leaving a detached runtime running.
If the platform runtime exits successfully, the development session closes without a retry error. Unexpected unsuccessful runtime exits are reported and can be retried by saving a source file.

## Development Server Mode (`bascik`)

During local development, `bascik` compiles pages into memory and starts the watch and live-reload systems.

### In-memory page store (`mem.ts`)

The `MemoryStore` class manages rendered pages during development without writing intermediate files to disk on every edit:

- `#files`: Maps HTTP paths (such as `/getting-started`) to `StoredPage` objects containing raw HTML buffers, pre-compressed Brotli and Gzip buffers, and component usage lists. `getPageExact` performs `O(1)` exact lookups and handles trailing-slash path resolution (`/blog` vs `/blog/`) directly without redundant Map queries.
- `#components`: Inverted index mapping each component name to the `Set<string>` of page paths using it. This index enables selective re-transpilation when a single component changes. A stylesheet imported by component CSS reaches this index through `componentsImportingStylesheet` in `components.ts`, which maps the imported path to the importing component names; every dev watcher that sees the file (components, pages assets, or the combined source observer) rebuilds those pages before reloading.
- `#openPages`: Tracks active SSE live-reload connections by HTTP path. Pages currently open in a browser tab are transpiled first during batch rebuilds (`processPageBatch` and `processAllPages`) so visible tabs refresh immediately without waiting for background pages. The boot page opens its `/bascik-live-reload?boot=1` stream with its address as `at`, so a page requested while the first compile is still running is tracked as open.

With [`contentSecurityPolicy`](/configuration#contentsecuritypolicy) set, a `StoredPage` also holds the hashes of its own inline scripts and styles (`cspHashes`), computed from the same bytes, and the dev server builds each response's `Content-Security-Policy` header from them (`csp-header-node.ts`). A page becomes servable, and its live-reload event goes out, before its queued disk write records the route in the CSP hash collector, so a header built from the collector would describe the previous build of the page, or no build at all, and the browser would block the scripts of the page it was just told to load.

Brotli compression during development uses minimum quality (`BROTLI_MIN_QUALITY = 1`) for instant background compression without clogging Node.js C++ threadpool workers. Under `--build` and `--server`, Brotli compression uses maximum quality (`BROTLI_MAX_QUALITY = 11`) to ensure optimal payload sizes.

Every stored page is also gzip-compressed in the background (`Z_BEST_SPEED` in dev, `Z_BEST_COMPRESSION` in build and production) as a fallback for clients whose `Accept-Encoding` does not include `br`: older browsers, some corporate proxies, and many crawlers.

On each request the server picks the best encoding the client accepts that is already computed: `br`, then `gzip`, then identity. A page is servable immediately after store; if a client asks for `br` before the Brotli job finishes, it receives gzip (if ready) or the raw bytes rather than waiting.

Each background job checks that the page has not been re-stored in the meantime before attaching its result, so a stale compression result never shadows newer content.

### Error page handling

Custom 404 and 500 error pages are supported by filesystem convention:

- `/404`: Rendered from `src/pages/404.html`.
- `/500`: Rendered from `src/pages/500.html`. When an unhandled error occurs during request processing, `onError` serves `/500` with status 500. If missing, it falls back to a clean built-in HTML document. Server stack traces are sent to stderr only and never leaked to response payloads.

### Boot page during startup (`boot-page.ts`)

The development server binds its port immediately while page transpilation runs asynchronously. Requests arriving before a page finishes transpiling receive a lightweight boot page displaying a spinner and status message. The message is a `role="status"` paragraph inside `<main>`, and the spinner stops under `prefers-reduced-motion: reduce`.

Without a `404.html`, it also answers for a page that has never built, with status 500 and "This page did not build". While a component that could not load at boot is still broken, each address with no built page is answered as during startup, with status 200 and "Building site…", and shows the component's error in the overlay.

#### How the boot page reloads

The boot page connects to `/bascik-live-reload?boot=1` with its own address (`&at=<path>`). It does not wait for the `"transpiled"` event: during boot that event is buffered by the boot publication scope until the `post` phase has run (see `compilation-events.ts` below).

Instead `mem.storePage` emits a never-buffered `"page-stored"` event the moment a page is in memory. The SSE handler reloads a boot client when that event names its page, or immediately on connect when the page is already stored. That reload is sent once and retires every other reload listener on the boot connection, which the browser closes as it navigates.

The real page then opens an ordinary live-reload connection, and that connection reloads once more at boot end: the boot publication scope flushes the buffered `"transpiled"` event for its page after `post`, so the tab picks up post outputs.

- The handler does not wire `boot-done` for a connection whose page is already in memory, because it fires milliseconds after that flush and would reload the same tab a second time.
- `boot-done` still reloads a boot client whose page never compiled (it lands on the 404 page) or whose connection carries no address.

#### A component that fails at boot

A component that fails to load at boot (a TypeScript syntax error in its `<script>`, for example) does not end the process. `watch.ts` prints the located message, records it in `boot-failure.ts`, and finishes boot.

While that failure stands, unmatched page requests still get the boot page, and a boot live-reload connection with no page in memory receives the failure as a `build-error` event, so the overlay names the file instead of a 404. The next change or deletion in a components root rebuilds every page and clears the failure (or records the next one).

This applies to the watcher branch without watched exec entries; with them, the source observer publishes the error as before.

Once `watchFiles()` completes the initial build, the `isBooting` flag is cleared and unmatched paths fall through to 404 handling. The boot page is never used in production mode.

#### Terminal output at startup

> **Startup logging:** After the awaited `pre` phase, `startServer()` binds while page compilation runs.
>
> - **Interactive terminal:** the server URL is pinned to the top row as soon as the port is bound (`lib/pinned-banner.ts`, turned off by `--no-pin` or `BASCIK_PIN_SERVER_URL=0`; there is deliberately no config key, because it is a per-terminal choice).
> - **Piped output and CI:** the URL is printed after the initial compilation and `post` phase finish.
>
> Parallel exec tasks are not awaited in dev and may log completion later.
>
> The banner ends with one written space after the URL. VS Code's terminal can treat the second half of a wrapped log line as a continuation of the pinned row once the first half scrolls away, and without the space its link detection glued that text onto the URL.
>
> The banner is followed by this run's output and nothing else, in two steps:
>
> 1. When the dev server starts, before anything is printed and before `pre` exec scripts run, `scrollEarlierOutputAway` asks the terminal where the cursor is and scrolls the screen until the line above the cursor, normally the command that started the server, is the top row. What an earlier command left on screen goes into the terminal's scrollback; without this it stayed under the new banner and read as part of the new run.
> 2. When the port is bound, `pinServerUrl` inserts one blank line at the top so everything this run has printed moves down a row, draws the banner there, and sets a scroll region from row 2 down. Only a completely full screen loses a line to the scrollback, exactly one.
>
> The scroll is done at the start, and not when the banner is drawn, so that what a `pre` script printed is never taken for older output.
>
> In VS Code's integrated terminal with shell integration on (`TERM_PROGRAM=vscode` and `VSCODE_INJECTION` set), the scrollback is also erased, the way `clear` does it. That terminal draws the command line of whichever command owns the top visible row as a sticky overlay across that row, as soon as that command's line has scrolled out of view. Any scrollback above the screen belongs to earlier commands, so the overlay would cover the banner. It stays hidden only while nothing above the screen can own the top row. Other terminals have no such overlay and keep their scrollback.

### Watch system (`watch.ts`)

Both paths use chokidar with `alwaysStat` and a 100 ms `atomic` hold on file removal. Replacing the file cancels the removal immediately. There is no fixed stability delay for a save. Chokidar 6 holds an empty add or change for up to 10 ms and can replay the last change to the same file after 50 ms.

`edit-queue.ts` compares each source notification with a fresh stat. If the size or modification time moved, it checks again in 60 ms, after that replay. A missing file gets another look in 100 ms. An empty one gets up to 320 ms to fill. A newer event takes over the check, keeping the original start time. The checks stop after 320 ms. Two writes can have the same size and timestamps. Bascik uses those values only to decide when to check again. A repeated notification joins a pending batch or starts another build, even if the file appears unchanged. There is no background polling for edits.

The queue starts the first batch in a microtask. A new batch within 60 ms of the previous edit waits for 6 ms of quiet for up to three paths. Further arrivals double that to 12 and then 24 ms. Consecutive changes to the same file within 60 ms get 60 ms of quiet to include the next replay. Gathering ends 150 ms after that batch's first edit, even in a continuous stream. A running build must finish first. Its time counts toward the gather. Repeated paths take one slot.

A batch of page, component and watched input changes shares one page pass. Bascik collects the pages each edit reaches and claims them all before loading components or reading any page. An edit to a component also retries failed pages and refreshes pages with server script plans. If no page uses the edited components, Bascik still checks that the components load. It records the edits so a page that starts using a file during a build can catch up. Adding a page or component, or changing a watched input with no known readers, still rebuilds all pages.

Without watched exec entries, separate native filesystem watchers (chokidar) handle source file updates:

1. **Static assets watcher:** Copies non-HTML files in `pages/` to `dist/` on `add` or `change`, deletes them on `unlink`, and triggers a live-reload event.
2. **Page HTML watcher:** Listens for `.html` file changes in `pages/`. Triggers full or single-page transpilation and updates `MemoryStore`.
   - Before it does, a change, deletion, or later addition of a page drops that page from the build-script caches (`clearBuildScriptCaches(path)`), as the component and page script source watchers do for their files. A build script that reads `BASCIK_PAGE_FILE` or `BASCIK_SOURCE_FILE` folds the page's content into its cache key through the memoized file contents, so without the clear it would keep the output from before the edit.
   - Page workers need no clear: each full rebuild starts a fresh pool, and a single-page edit compiles on the main thread.
   - Its `ready` fires before the boot compile starts, so a page added or deleted in between (and an inline stylesheet edited in between, from the static assets watcher) is recorded instead of starting a full rebuild alongside the boot compile. When the boot compile finishes, deleted pages are removed again (the boot compile may have stored them) and one coalesced full rebuild runs before boot completes, so the new page is served when `boot-done` fires.
   - A page can disappear between watcher scans. A rebuild that something else started may have stored the page by then. A page that is a link brings no event here either when only the file it leads to is deleted. So `watchForGonePages` (`gone-pages.ts`), here and in the source observer, looks for the file of each known page 0.5 s after a build of pages ends, of one page or of many (`pages-built`; plus `CHOKIDAR_INTERVAL`, when set). If the file is missing at both checks, Bascik handles it as a deletion unless it already removed that page from memory during the checks. That removal ends the first absence. A new page at the same path gets its own checks, even if it disappears before the second check. The checks are asynchronous, 16 at a time. Builds that end meanwhile share one more look, and shutdown cancels the wait.
3. **Component watcher:** Listens for changes in every configured `directory.components` root.
   - It is armed before the boot compile, like the page HTML watcher: a component added, edited, or deleted while the boot compile runs may have been read before the change, so it is recorded and handled by the same one coalesced full rebuild after the boot compile (and, when the boot compile failed on a component, by the recovery rebuild that a later component edit would start).
   - This is the only watcher with `followSymlinks: true`, so a symlinked directory inside a root triggers rebuilds; chokidar reports the link path, which is what the inverted component index expects.
   - On change or deletion, uses the inverted component index (`#components`) to selectively rebuild only affected pages, plus the pages whose scripts imported the changed file (`pagesDependentOnFile`): a module colocated in a component folder, such as `faq-list/faqs.ts`, names no component, so only its importers link it to a page.
4. **Import-root watcher:** Listens under `scripts.importRoot` and advances request-time module identities so an edited `src=` server script reloads on the next request. It does not compile pages. `directory.pages` and every `directory.components` root are excluded when nested inside it.

**Ready means watched.** A file written while a watcher is still starting can be missed with no event at all: a chokidar watcher with `ignoreInitial` takes a file written before its first scan reaches it as already there and reports nothing, and a component written before the components watcher existed had no watcher at all. So a write in that window got no rebuild, while the same bytes written a second later did. Adding no watcher after startup is also a precaution on macOS, where Node runs all of a process's folder watches through one FSEvents stream and restarts it whenever a watch is added: a probe with chokidar alone, writing a file just as a second watcher started, missed the write in 4 of 800 attempts (0 of 400 with no second watcher), too few to call it a proven cause.

`watchFiles` therefore adds every watcher (static assets, page HTML, components, `pipeline.watchPaths`, import root, API routes, config file) and waits for each one's `ready` before the boot compile starts, and adds none during or after it. `Server running at` (or `All tasks completed`, when the URL is pinned to the top of the terminal, since the pinned URL is drawn when the port is bound) is printed after the boot compile, so a file written the moment the dev server says it is ready, or the moment it first serves a compiled page, is always reported.

An edit made while the boot compile runs is recorded and applied by the one full rebuild after it, since the dependency graph does not yet know which pages read the file. With watched exec entries, the source observer is added (and its `ready` awaited) after the import-root, API and config watchers and before its own boot compile. `dev-watch-boot-window.integration.test.ts` writes a page, a component and a static asset once, at offsets from 0 to 500 ms after the ready line and after the first compiled page is served, and checks that every write is served.

#### Watch errors

Every watcher has an `error` listener. Chokidar 6 reports a folder it cannot read or watch (`EACCES`, `EMFILE`) as an `error` event, and an `error` event with no listener would end the process.

- A failure before the page HTML watcher (or the single source observer) is ready fails startup with that error.
- A failure in any other watcher before its first scan ends is logged, and startup waits for that scan as usual: chokidar 6 still emits `ready` after an error.
- Later failures are logged as `[bascik] watch error:` (or published as a build error by the source observer) and the dev server keeps running.
- An error that already carries its location (its message starts with `[bascik]`, or it is marked `located`, as a TypeScript transform error is) is logged as its message alone, the same lines `bascik --build` prints.
- A page that fails on save, such as one saved before its `<body>` is written, is a `PageProcessingError`. It is logged as `Build failed with 1 page error:` with the page's project-relative path and the reason, as the boot compile logs it.
- Only an unexpected error type keeps its stack.

#### Removing the pages folder

Removing the whole pages folder (`rm -rf src/pages`) is not an error. The dev server logs `[bascik] warning: pages folder "src/pages" (directory.pages) was removed` once, drops every stored page and copied static asset whose source is gone, skips the rebuilds that would fail on the missing folder, and builds the pages and their static files again when the folder comes back.

Removing a folder above it (`rm -rf src`), or putting it back with one rename, can reach chokidar as no event at all, so the owner of the pages folder (the page watchers, or the source observer) also checks for it once a second; one tracker per process keeps the warning to one line.

The folder itself maps to the output root, so it is never passed to the directory delete that refuses paths outside a subfolder of the output.

#### Watched exec entries

With watched exec entries, `watch-source.ts` replaces the asset, page, component, and extra-path observers with one source observer. It watches the union of source roots and literal roots extracted from globs, filters events using the configured patterns, and excludes `directory.out`. Runtime import-root and API observers remain separate. Overlapping page, content, and exec watches therefore cannot race into duplicate compilation. A deleted folder waits 100 ms for the watcher to report its files. Removals start with the 6 ms gather so the folder and files can share one cycle.

`source-cycle.ts` gathers source paths into one serialized phase cycle:

- Matching pre scripts run sequentially before compilation.
- Matching parallel scripts start alongside compilation.
- Matching post scripts run after compilation and disk writes finish.

The dependency graph and component index select a deduplicated page batch.

External inputs with no known dependents fall back to all pages, but never rerun unmatched exec entries. Edits received during a cycle or initial compilation are retained. Failed paths are retried on a later source edit, not automatically in a loop.

#### Publication scopes (`compilation-events.ts`)

`compilation-events.ts` uses async-local publication scopes to hold page reloads and join dev disk writes through post. Each scope retires only its own store, so nested or overlapping compilations cannot disable one another's buffered writes, reloads, or page-error policy.

In dev boot, that scope wraps only the initial compile callback. The watchers are armed before the compile. Edits to components and watched paths during boot set a flag for a full rebuild at the end of that callback.

The `watch-source.ts` path retains the same startup safety through its deferred source queue. Subsequent edits publish directly from the legacy watchers or through a fresh per-edit scope in `source-cycle.ts`.

Like the source observer, the legacy `pipeline.watchPaths` watcher observes each glob's literal root and ignores events for files no pattern matches, because chokidar does not expand globs. Both watchers take their `ignored` function from `createSourceWatchIgnore` (`watch-root.ts`):

- The output directory and its private `.bascik` folder are never watched.
- Neither is a `node_modules` or `.git` folder below a watch root, so a root-level glob such as `**/*.md` does not walk installed packages.
- A root named inside `node_modules` is still watched.

When no `post` script matches the edit, `source-cycle.ts` does not hold the reload of a page open in a browser. `watch-source.ts` passes `publishEarly`, and each `transpiled` event for an open page is emitted the moment that page is stored, ahead of the pages still compiling, so editing a component used on every page still reloads the open tab after one page's compile.

Every other page's reload waits for the cycle to succeed. A matching `post` script holds every reload until it succeeds. When another edit is queued, completed publications can wait for the next cycle. After 150 ms the next successful cycle releases current publications even if more edits are waiting.

A pre, compile, write, or post failure reports a build-error and discards the held success reloads for that cycle. Boot page errors are published to the overlay instead of exiting the dev process, while build mode and edit cycles still throw honestly.

Memory pages are not transactionally rolled back. A manual request may see newly compiled HTML before post finishes, and a boot page reloads on `page-stored` at that same moment, so post outputs may still be pending when it first renders; the flushed `transpiled` event reloads it again once they exist.

Exec completion never schedules another compilation. Build helpers and external inlined stylesheets need `pipeline.watchPaths` or exec input patterns; neither `scripts.importRoot` nor `assets.inlineStyles` adds a compilation watch.

> **Exec artifacts must go only to `dist/`, never source or watched paths.** Do not watch generated files. Chokidar events do not identify the writer, so distinguishing a legitimate edit from an accidental exec write is unsafe. No time-window, self-script, or repeat-count suppression hides edits; scripts that write watched sources can still loop and must be corrected.

#### Missing helpers

When a page's build fails because a helper does not exist yet, Bascik records that dependency in a failed-dependency index. If a compilation watch covers the helper, creating or repairing it routes through that index so the page can recover.

The index selects pages but does not create watchers. It is drained on deletion and when the page's import set changes. A page that fails inside a page worker (`pipeline.workers: true`) sends its missing helpers back with the failure, and the main thread records them, since the watchers read the main thread's index, never a worker's.

### Live reload (`live-reload.ts`, `sse.ts`)

Live reload uses Server-Sent Events (SSE) via `GET /bascik-live-reload`. Bascik injects a lightweight SSE client script into HTML pages in development mode.

`page-transpile.ts` appends configured [`devScripts`](/configuration#devscripts) after the live-reload script, in order, on every author-compiled dev page, including custom `/404` and `/500` pages. A visual editor can frame and edit those pages like any other page.

- The "Building site" placeholder (`boot-page.ts`) retains live reload but gets no dev scripts.
- Built-in error responses add neither.
- Builds and the production server never add dev scripts.

With a CSP configured, `csp-header-node.ts` adds their origins (or `'self'` for root-relative paths) to the dev header's script source lists without changing the configured policy or production headers.

The browser handles reload messages immediately. It holds the latest build error for 150 ms from the first failure and cancels it on reload. This leaves server diagnostics, failed-path retries and exec failure handling synchronous with the build.

The SSE system features:

- **Monotonic Generation Counter:** Reload events include an incrementing integer generation counter (`data: reload <gen>`). The client-side script tracks `lastGeneration` and ignores stale, duplicate, or out-of-order reload messages.
- **Source Hashes:** With [`sourceHashes`](/configuration#sourcehashes) on, the live-reload script of each compiled dev page also carries `data-bascik-source-hashes`: a JSON object of the page's source files, each with the SHA-256 of the bytes the compile read (`source-hashes.ts`).

  A version says a page was compiled again; the hashes say from which bytes, so a tool that wrote a file can tell a compile that holds its write from one that began before it.

  A hash is recorded at the read whose bytes the compile uses: the page file in `page-transpile.ts` (in `expandPageToJobs` for a dynamic route's template, carried on the page job, also to a page worker), and a component's `.html`, companion stylesheet and companion scripts in `listComponents`, kept on the component (`sourceHashes`) so the cached component list and the copy sent to page workers carry them. A page lists its own file and the files of the components expanded into it.

  Nothing is stored beside the page: the hashes are part of the page's HTML, so the page a browser or tool gets and its hashes are always one compile. Builds and the production server record none, and with the setting off nothing is hashed.

- **Origin Markers:** With [`originMarkers`](/configuration#originmarkers) on, each element a component, a slot or a script produced carries `data-bascik-origin="<kind> <source>"` (`element-origin.ts` for the grammar and marking, `dev-origin-markers.ts` for the dev-only gate).

  Each element is marked once, by what wrote it, where that text enters the page: a component's elements when `listComponents` reads its file (`component <file>:<line>`, beside `sourcePositions`, so an instance costs nothing more and the component manifest carries them to request-time rendering), slot content when expansion fills the slot (`slot <component>`, skipping elements already marked by a component or script and replacing a slot further out, unless the usage tag itself came from a component or script (`slotMarkingFor`): then forwarded page text keeps the slot the page wrote). A page file's own `data-bascik-origin`, written first on an element, is moved one space off the tag name when the file is read (`withPageOrigins` in `page-transpile.ts` and `processing.ts`), because slot marking reads an origin only right after the tag name and would otherwise take the author's value for one Bascik recorded, build and build-once output in the `executeBuildScripts` splice after the output scope and `removeOutputDirectives`, and server and stream output in `runServerScriptJobOutput`, before the request renderer expands components in it.

  Script lines come only from the `data-bascik-source-file` and `data-bascik-source-line` recorded on the tag (or its sidecar entry) when the file was read, never from a position measured later. A `server` script's chunks are joined before marking, as the renderer joins them; a `stream` script's are marked one by one, and once a chunk does not end in ordinary content (`scanStampedTags`'s `endsInContent`) the rest of that stream is left unmarked. Every element is marked, not only the outermost, because the outermost elements of a fragment depend on the browser's implied end tags (`<p>a<p>b`).

  Each mark is one scan of the text it marks: a component file once per read, slot content once per nesting level, script output once. The marker is inserted right after the tag name (ending the name at HTML whitespace only, as the browser does), so a marked tag is found without reading its attributes. Builds and the production server mark nothing, and `origin-markers.integration.test.ts` checks that a build is byte-identical with the setting on and off.

- **Page Versions:** Each compiled page's live-reload script carries a version (`data-bascik-live-reload-version`), and a connecting page receives the stored page's version (`data: connected <version>`) and reloads when the two differ, which catches a tab that loaded the old page just before its rebuild's reload went out. A version is unique in the process across threads: it is the compiling thread's `threadId` times 2^32 plus that thread's own count, so a page re-stamped by a fresh worker pool (every full dev rebuild starts one) never gets the version it had.
- **Page Names:** Each compiled page's live-reload script also carries the page's own path (`data-bascik-live-reload-page="/blog/post"`), and the page connects with it: `/bascik-live-reload?page=<its path>&at=<location.pathname>&served=<ms>`. The server sends the version of the page named there. It does not read the `Referer` header, which can name another page: an error page is shown at the failed page's URL, and the referrer policies `origin` and `strict-origin` send only the site's origin. A page sent another page's version reloads without end. The names come from the network, so they are only keys to look up a stored page: never a path to read, and never logged. A connection that names nothing gets every reload.
- **Error Pages:** A custom `/404` or `/500` page is shown at another page's address, so it reloads when it is rebuilt and when the page the server now answers that address with is. A `/500` page at an address with no page stands in for a failed `404.html`, so it also reloads when `404.html` is rebuilt. An error page that connected too late to hear of the mended page is told how long ago that page was stored (`StoredPage.storedAt`), in the `assets` message below. For a `/500` page, `onError` writes when the request arrived on the live-reload script (`stampServedAt`, the `served` value above), and the message goes out only when the failed page was stored after that, so an edit that still fails loads it once. A `/404` page needs no such time: a page at its address was always stored later. An edit to a component that both the failed page and `500.html` use rebuilds two pages and can load the tab twice; waiting for the second would delay every reload.
- **Static Asset Changes:** A page's version covers its HTML, not the stylesheets, scripts and images it loads from the pages folder. Those are copied to the output folder and announced with `asset-changed`, whose `reload` reaches only the pages connected at that moment. A page whose stylesheet request was answered before the copy landed, but whose connection opened after that reload went out, would keep the old file. So `server-dev.ts` records, on the process's monotonic clock, when `asset-changed` was last emitted (`recordStaticAssetChange` in `sse.ts`, a listener prepended before the watcher starts, so it runs before any tab is told to reload), and the dev HTML response includes that value as the description of the `bascik-assets` Server Timing metric. The browser echoes it in the `assets` query parameter on the live reload connection. If it matches, the document already has the latest assets. Otherwise, including on browsers without Server Timing, the server sends the age of the last change rounded down to whole milliseconds (`data: assets <ms>`). The client reloads if that age is less than the age of the document. The exact match avoids a second reload caused by rounding and network time. `dev-static-asset-reload.integration.test.ts` drives the window with a real dev server and Chromium.
- **Reload Coordination:** Reload notifications from asset updates, explicitly watched paths, and page transpilation use SSE generation tracking. Exec completion never requests a reload.
- **Phase-ordered Exec Lifecycle:** `pipeline.exec[].watch` selects matching scripts for the source-owned cycle described above. `transpile.ts` starts parallel tasks without awaiting them in dev; `startExecDev` observes each outcome. `exec-publication.ts` maps startup parallel failures to located build-errors, with no completion listener.

  The source cycle reports watched failures directly, and a cycle fails only for a build-error raised by its own work (its pre, parallel and post scripts and its compile, tracked with an `AsyncLocalStorage` scope). It never fails for one from a parallel script an earlier cycle started, a startup parallel script or a watcher error that happens to land while it compiles.

  `exec-policy.ts` owns `pipeline.onExecError`: under the dev default (`'warn'`) every failure, at startup or in a cycle, stays a build-error and the server keeps running; under `'error'` startup failures reject the boot, and later ones (cycle, parallel) run the shutdown handlers and exit 1. A build defaults to `'error'`.

  Parallel completion never requests a reload and cannot retract reloads already delivered before a later failure. Build runs parallel alongside compilation and joins both branches before reporting success.

- **Monotonic Publication:** Every compilation entrypoint claims a monotonic generation for the page before it reads anything for it, and only applies side effects (memory, disk, dependency index, sidecar, reload event) if that generation is still latest when it does.

  A stale batch that finishes after a newer direct edit cannot overwrite it; a deleted page cannot be resurrected by late work, in memory or in `dist/`; and a reload held until boot ends is dropped once a newer save claims its page. See [Generation Ownership](/internals/transpilation-pipeline#generation-ownership-monotonic-dev-publication).

  The page publication check (`processing-publication.interleavings.test.ts`, see [Exhaustive Interleaving Checks](/internals/testing#exhaustive-interleaving-checks)) runs every order in which these jobs' I/O can finish, within its bounds, and finds none that breaks this.

- **Periodic Heartbeats:** Sends `: ping\n\n` comments every 20 seconds, preventing proxy/VPN idle disconnection.
- **Bounded Backpressure:** Honors `res.write()` return values. Each connection owns exactly one drain subscription, so a burst of backpressured writes cannot accumulate listeners; writes stop until the watcher drains, and the single listener is removed on client removal or manager destroy. Persistently wedged clients are terminated after a heartbeat threshold.
- **Connection Cap & Cleanup:** Bounded at 200 concurrent SSE streams (`DEFAULT_MAX_SSE_CONNECTIONS`). The handler checks the cap before it commits the `200` event-stream headers, so a connection over the cap gets `503 Too Many SSE Connections` and the client's retry and offline banner take over; open-page tracking starts only once a client is registered. Stream close immediately removes the client from the manager and keeps open-page tracking balanced, rather than waiting for the next heartbeat.
- **Build Error Overlay:** The `SseManager` owns exactly one `build-error` subscription on the event bus and routes a located failure (file, line, column) to each client it concerns exactly once, so N connections never produce N broadcasts. A failed job publishes its error only while its generation is still the latest for the page: the overlay leaves a page only when the page loads again, so an error that arrived after that would stay.

  So a tab shows only the errors of its own page, the page an error page stands in for, or, at an address with no page yet, any page file that could serve it. Another page's error would cover a working page, and mending it would not reload that tab. An error belongs to a page's source file and stands until a build of that file has ended well, all of its pages stored; only then is it forgotten, and every tab that shows it reloads once (`file-built`). When the file is deleted, its error ends with it: each tab that shows it reloads once the other pages are built again, whether or not they built well (`file-removed`), and gets the ordinary "not found". A tab whose own page was stored by a build that then fails reloads when that build ends, and gets the error again. A matching `post` script holds both reloads: after a failed cycle, a tab keeps its overlay and its older page until a cycle succeeds. A component that fails to load fails every page being built; when no page uses it, only the terminal names it. An error that is not about pages, such as a failing exec script, goes to every tab.

  In the browser the overlay is a native `<dialog>` with `role="alertdialog"`, opened with `showModal()`: it sits in the top layer above any dialog or popover the page has open, moves focus to Dismiss, closes on Escape, and returns focus when it closes. A later error updates the open overlay in place, or opens a new one after a dismissal. Its text is set with `textContent` and its styles through `element.style`, so an error message never becomes markup.

  Because production has no SSE bus or browser overlay, this channel never leaks into `--build` or `--server` output.

- **Auto-reconnection:** After a dropped connection the client retries five times, one second apart, showing a "Reconnecting" banner, then shows "Dev server offline" and keeps retrying every five seconds, so a tab that stays focused reconnects (and reloads) once the server restarts. Focus or a visibility change reconnects at once, and streams close cleanly on page unload. The banner is a `role="status"` region (`aria-live="polite"`, `aria-atomic="true"`) that stays in place while its text changes, so each new message is announced.
- **HEAD Handling:** Responds to `HEAD /bascik-live-reload` with headers only and terminates without holding an open stream.
- **Production Guard:** Never injected into `--build` output, returns `404` on `--server`, and runtime-stripped in `server-prod.ts` as defense in depth.

  The injected `<script>` carries a `data-bascik-live-reload` attribute, and the production strip removes only elements whose own open tag carries that attribute. It never identifies the script by scanning page content for `/bascik-live-reload`, so ordinary client scripts, prose, and code samples that mention the SSE path are served unchanged.

  The strip finds script elements the way a browser parses the page, so markup that only looks like a live-reload script stays as it is, and removing a script never joins the text around it into new markup.

### Machine-readable events (`event-stream.ts`)

`--events <path|->` (or `BASCIK_EVENTS`) and the dev endpoint `GET /__bascik/events` carry the events described in [Development Server](/development-server#machine-readable-events). One module owns them:

- **One writer per process.** `setupEventStream` in `index.ts` opens the target before any work (its folder created, then `openSync(path, "a")`; a target it cannot open stops the command with its reason) and writes `hello` first. `emitEvent` is a no-op when nothing records. Each event is written with `fs.writeSync`, so nothing is lost when the process exits right after a failure; a stdout pipe that answers `EAGAIN` is waited on in 1 ms steps for up to `EVENT_PIPE_STALL_LIMIT_MS` (1 s) without progress, then counts as a failed write. The wait blocks the event loop, so a reader that stops reading costs that one second once. `boundEvent` keeps every event within `EVENT_MAX_BYTES` (2 KiB of JSON) by halving the `files` list and then long strings, marking each cut. The first failed write prints one warning, closes the sink and stops writing; the build or dev server carries on.
- **Page workers relay.** A page worker has no sink: when the main thread records events (`WorkerPool` adds `recordEvents` to the worker data), `installEventRelay` posts each event to the main thread as `{ "bascik:event": event }`, and `WorkerPool` hands it to `acceptRelayedEvent` before it looks at job results. The port is ordered, so a worker's events arrive before its page result.
- **Stdout mode.** With `-`, `moveHumanOutputToStderr` points `process.stdout.write` at stderr (worker output is piped through it), `pipeline.exec` children get stderr as their stdout, and the server address is not pinned. Exec children and build-script children never inherit `BASCIK_EVENTS`.
- **Rebuild timing.** The optional `waitMs` counts from the first notification Bascik received to the start of work. It includes the write check and time in the queue. The existing `ms` counts work. Neither includes time inside the filesystem watcher or browser.
- **Sources.** `timeScript` wraps build, build-once and routes script runs (`build-scripts.ts`, `routes.ts`); `runServerScriptJobOutput` times server and stream scripts, a stream when its body ends, and a failed one also sends an `error` event with the description and the first line of the script's file it names; `index.ts` ends `--build` with `done`; `source-cycle.ts` reports `rebuild` for each exec-watch cycle; `exec.ts` reports each exec entry once, whichever of exit, spawn error or timeout ends it; the page, component and asset watchers report `rebuild` when the work a change started settles (`watch.ts`); `transpile.ts` reports `ready` with the bound URL after boot. Every dev `build-error` on the event bus, the one the browser overlay shows, carries a stable `code` and becomes an `error` event through `forwardBuildErrorsAsEvents`, installed by `setupEventStream` before the first exec phase so a pre-phase failure is not missed (a failure without a `code` takes the one its message header names); a build with `onExecError: "warn"` records a tolerated exec failure directly (`exec-policy.ts`); `errorEventsOf` turns a failure that ends a build or boot into one `error` event per located cause.
- **Backlog and clients.** The dev server keeps a fixed ring of `EVENT_BACKLOG_LIMIT` (500) events, O(1) per event. `attachEventStreamClient` writes `hello`, the latest `ready` when the ring no longer holds it, and the backlog, then each new event. The replay is not checked against the buffer limit (it is at most 502 events of 2 KiB, about 1 MB, by construction), and what it left waiting is allowed on top of the limit for live events. Each recorded event gets a number in the run; frames carry `id: <run>-<n>`, and a `Last-Event-ID` of the same run skips the events the client had. The route sits behind the host guard, answers `404` on `--server`, `503` past `MAX_EVENT_STREAM_CLIENTS` (20), and headers only for `HEAD`. A client is dropped when its socket is destroyed, a write throws (`ECONNRESET`, `EPIPE`), or, after a live event, more than `EVENT_CLIENT_BUFFER_LIMIT_BYTES` (1 MiB) waits in its buffer; a close removes its subscription. One shared, unref'd heartbeat (`: ping` every 20 s) runs while a client is connected, and shutdown closes every client. The endpoint is not written to the access log.

### Route graph endpoint (`route-graph-dev.ts`, `route-graph.ts`)

`GET /__bascik/graph.json` (below `base`) serves the [route graph](/cli#route-graph-with-bascik-graph), the document `bascik --graph --json` prints. `server.ts` matches the path after the host guard and the method guard (so `allowedHosts` applies and a `POST` gets `405`), and before the static asset lookup, which would otherwise answer a `.json` path. Under `--server` it answers `404`.

Both callers build the document with `collectRouteGraph` in `route-graph.ts`; they differ in how a template's pages and the component list are known. `bascik --graph` runs each routes script once (`runTemplateRoutes` in `processing.ts`) and loads the components (`listComponents`). The dev server does neither for the graph:

- **Template routes.** `expandPageToJobs` records each template's outcome as it expands it (`templateRoutesForGraph`, keyed like `templateToGeneratedRelativePaths`, never written by a build), including a script that threw and the entries `validateRouteList` and `dedupeRoutes` skipped. Each caller passes the generation it claimed for the page, and the record is written only while that generation is current: an older expansion that finishes after a newer save, rebuild or delete writes nothing, and `removePage` (which claims a new generation) drops the record. The record is made before the template's pages compile. A template with no record yet reports `"status": "pending"`. The record holds one params object per generated page, so its size is that of the route list the dev server already keeps.
- **Component list.** `sharedComponentList()` in `components.ts` returns the cached list, or else starts one `listComponents()` load that every caller shares until the next invalidation. A listing runs component build scripts, bundles browser scripts and prints its warnings, so it must not run per request. A rebuild after a component edit usually loads the list first, but an edit to a component no page uses rebuilds nothing, and only this load brings the list back. A load that fails stays failed (the same rejection, so no new load and no repeated warnings) until a component changes; `collectRouteGraph` reports it in `errors` with `source: "components"`, as the CLI does.

Nothing is cached: each request lists the pages directory, reads each page file (through `withOpenFileSlot`, 16 at a time), scans each page and component source for component tags once, and walks the component graph for each page, O(P·(C + E)) for P pages, C components and E component-to-component uses, plus O(I) for the I generated pages. Recomputing per request avoids an invalidation rule for every watcher. The page list, page sources and API routes are read from disk for each request; template routes are the last completed expansion of the newest claim, and the component list is the cached one, so a file saved while its rebuild runs shows in the graph once that rebuild has finished. On 1,501 page files, 50 components and a 3,000-page template (a 690 KB document) a request took 0.11 to 0.31 seconds (median 0.18, 12 requests, Apple M5 Max, Node 26, a loaded machine). While `mem.isBooting` (and no boot failure is recorded) it answers `503` with `Retry-After: 1`; a failure to list the pages directory is a `500` with a JSON `error`. `devRouteGraphResponse` never rejects.

`bascik --graph` sends everything else that would reach stdout (a `console.log` in the config, which loads when `route-graph.ts` is first imported, or in a routes script) to stderr until the document is ready, then writes the document and waits for the write's callback before it exits: a pipe takes it in chunks, and exiting first would cut it at the pipe buffer. A reader that closes the pipe early (EPIPE) ends the command with `0` and no message; any other write error is printed on stderr and exits `1`.

### Open-page priority transpilation (`partitionByOpenPages`)

When multiple pages must be re-transpiled at once (for example, when modifying a shared component used across many pages, editing an inlined stylesheet, or running `processAllPages()`), compiling every page sequentially before notifying the browser could introduce visible latency on large sites.

Bascik solves this with open-page priority batching (`partitionByOpenPages` in `processing.ts`):

1. **Active tab tracking:** Each active browser tab connected to `GET /bascik-live-reload` registers its normalized HTTP route in `mem.openPages` (the page it names, and the page its address asks for).
2. **Queue partitioning:** When a batch transpilation begins, the page list is split into `openPages` (pages currently open in at least one browser tab) and `restPages` (all other pages).
3. **Immediate reload emission:** The dev server transpiles all `openPages` first, commits them into `MemoryStore`, and emits the `"transpiled"` event immediately. Connected browser tabs reload in milliseconds.
4. **Home page next:** The home page (`/`) is the page most often opened next, so it is the first of the remaining pages. Directory indexes such as `blog/index.html` are not the home page. `--build` skips this step and keeps the listing order, so build order never depends on dev behavior.
5. **Background completion:** The remaining pages are transpiled and cached in file order.

On the main thread the three groups run as consecutive batches. With `WorkerPool` (`pipeline.workers: true`), the open pages run first, then the remaining pages are pulled from a queue by lanes (two per worker) that pick the next page when a lane is free, not once up front.

- A tab that connects after the batch started (for example one reconnecting after a restart, while the first compile is still running) therefore moves its page ahead of every page that has not begun.
- Two lanes per worker keep each worker busy while the main thread stores the previous result, so the bound costs no measurable throughput.
- A `WorkerPool` slot that takes a queued task leaves the idle list at that moment. Submitting a task to a slot that is already busy would replace its pending job, which would never settle.

This prioritization otherwise operates identically on the main thread and across workers.

In single-threaded execution, per-page durations approximate synchronous page work by excluding time parked at Bascik's explicit await boundaries. They are not total CPU-time measurements and exclude asynchronous callee continuations that run while a page is paused.

The largest excluded cost, the child processes that run the page's build scripts, is printed after the duration as `(+<time> in N build scripts[, M cached])`, and the `pages transpiled` summary carries the site-wide ran/cached counts; see [When every script runs again](/scripts/build#when-every-script-runs-again).

In dev mode, transpiling at least 20 page jobs in 2.0s or longer on a machine with 4 or more CPU cores emits an advisory suggesting `pipeline.workers: true`. This does not change configuration automatically.

Lifecycle publication scopes preserve compilation priority but defer reload delivery through post. Both main-thread and worker results join their disk writes before post scripts inspect `dist/`.

## Production Server Mode (`bascik --server`)

When launched with `bascik --server`, Bascik runs as a production HTTP server (`server-prod.ts`). Only the flag selects that server: `BASCIK_SERVER=1` on a bare `bascik` still starts the dev server, but with the `server` mode configuration, because `config.ts` reads the variable while `index.ts` dispatches on the parsed command line. Use `bascik --server`. It is the same `server.ts` core that dev mode uses; `server-prod.ts` only adds the boot-time `dist/` load, and `server-dev.ts` only adds watching, live reload, and the boot page.

### Boot-Time Loading: Pages in Memory, Assets on Disk

Production mode skips file watchers and live-reload injection, but it does **not** skip in-memory page storage. `server-prod.ts#loadDistIntoMemory` walks the built `dist/` directory at boot and reads every `.html` file into the same `MemoryStore` (`mem.ts`) that dev mode uses, so page lookups and `data-bascik-server` execution are served from memory on every request, identical to dev mode.

Only non-HTML static assets, images, fonts, favicons, the webmanifest, and any other file copied verbatim from `src/pages/`, are read from the `dist/` filesystem per request. Component CSS and JavaScript are always inlined into the HTML at build time, so they are already in memory as part of the page buffer; there is no separate in-memory cache for them to miss.

#### Static representation snapshot integrity

A static response is one selected representation delivered as an immutable owner. The server acquires the file bytes once, then derives the body, `Content-Length`, and ETag from that exact buffer, so a response never advertises a validator that describes different bytes.

It does not separately `stat`, hash, and re-open the pathname across independent acquisition lifetimes, and it does not stream a second read whose bytes could drift from the hashed ones after an atomic rename or in-place write.

Precompressed `.br`/`.gz` sidecars are bound to verified raw content identity: a sidecar is served only when its provenance stamp matches the current raw content hash and it decompresses cleanly at representation creation, so stale or corrupt sidecars are never served under the current asset's ETag.

A sidecar's provenance is a sibling `.br.bmeta` or `.gz.bmeta` JSON file recording `{"rawHash": "<quoted content-hash etag>"}`; without it a sidecar is treated as unverified and ignored. On-demand compression otherwise follows the bounded asynchronous representation owner (section below).

**Delivery is two-tier, decided by file size.** `getStaticDelivery` in `caching.ts` is the single owner of that decision, and the bound is the constant `MAX_BUFFERED_ASSET_BYTES` (2 MiB, equal to `MAX_CACHED_REPRESENTATION_BYTES` so "buffered" and "cacheable" describe the same set of assets). It is not configurable.

- **At or under the bound: buffered immutable representation.** One read produces one buffer; the strong content-hash ETag, `Content-Length`, and body all derive from that buffer. This tier is compressible (Brotli or gzip by negotiation) and retained in the bounded representation cache. It guarantees that validator and body describe the same bytes, and that a `304` means the client already holds exactly those bytes.
- **Above the bound: streamed identity.** The file is opened once with `fs.promises.open`; `fstat` on that handle supplies `Content-Length` and the validator, and the body is `fd.createReadStream()` piped to the transport, so memory per in-flight request is bounded by the stream's high-water mark rather than the file size.
  - The validator is deliberately weak, `W/"<size>-<mtimeMs>-<ino>"` in base36, because the bytes are never hashed before they are sent and a strong validator would be a claim the server cannot back. Body and validator still describe the same inode and length: the pathname is not re-opened between deciding what to advertise and reading what to send.
  - This tier is never compressed and never cached. `HEAD` and a matching weak `If-None-Match` are answered before any read stream exists.
  - A read error before headers is a `500`; a read error after headers destroys the transport rather than leaving a truncated body that looks complete. The handle is closed on every path, including client abort.

What the streamed tier does not guarantee: a weak validator cannot distinguish two in-place writes that preserve size, mtime, and inode, so a `304` on this tier means "probably unchanged", per the HTTP definition of weak validators. Immutable release directories (below) make this moot in production. Operational guidance still applies: very large media (video, large archives) is better served from a CDN or object store, but a large asset in `dist/` behind `bascik --server` no longer costs a full copy per request.

**Precompressed sidecars require a provenance stamp, and the build can produce them.** A `.br` or `.gz` file next to an asset is served only when a sibling `.bmeta` file records the current raw content hash.

With `http.precompress: true`, `bascik --build` emits `<asset>.br`, `<asset>.br.bmeta`, `<asset>.gz`, and `<asset>.gz.bmeta` for every compressible static asset it produced whose size is at least `COMPRESSION_MIN_BYTES` (512 bytes). Pages, `.bascik/*` metadata, already-compressed formats, and files already carrying a sidecar suffix are skipped.

The emitter (`precompress.ts`) runs inside `finalizeOwnedArtifacts`:

1. reads each asset once, and derives the hash, both encodings (Brotli max quality, gzip level 9), and both stamps from that single read;
2. writes each file to a temp sibling and renames it into place;
3. records every emitted file in the build manifest.

The hash written to `.bmeta` is `getContentHashEtag(rawBytes)`, the same function the server compares against, so a sidecar produced by the build can never be served under an ETag describing different bytes. The option is off by default because it costs two max-quality codec passes per asset at build time and roughly doubles the on-disk footprint of compressible assets.

The `.bmeta` format is a stable external interface: an external pipeline that produces its own sidecars must write `<asset>.br.bmeta` / `<asset>.gz.bmeta` containing `{"rawHash": "<quoted SHA-256 hex of the raw bytes>"}` (the same string the server sends as the identity ETag, including the surrounding double quotes). Sidecars without a matching stamp are ignored and the server compresses on the fly.

The operational default for production is immutable release directories: `dist/` contents are not rewritten in place while being served. This lets the server rely on single-read snapshot consistency. Mutable-dev behavior is explicit and also safe: dev serves the in-memory page buffers produced by the transpiler, and static assets are re-read through the same single-ownership path on every change, so validator and body always agree even when files are written in place during development.

#### Server-script sidecar at boot

At boot time, `server-prod.ts` also checks for `.bascik/dist/server-scripts.json`.

- A missing sidecar is optional only when no stored page references a server script; a genuinely static release with no server scripts and no placeholders remains valid and is served normally. If any page carries a `data-bascik-server-id` placeholder and the sidecar is absent, startup fails (see readiness validation below).
- Only a missing file counts as missing. A regular file where the `.bascik/` folder or its output folder belongs is a broken layout, and startup fails naming that file. Windows reports this case as `ENOENT` rather than `ENOTDIR`, so before reading `ENOENT` as "no sidecar" the server checks the path's nearest existing ancestor (`fileInPlaceOfFolder` in `fs-errors.ts`).
- When present, it is parsed and validated before the socket binds; a malformed, schema-incompatible, or stale sidecar aborts startup with an actionable rebuild message.

Each entry retains the authored HTML source path alongside the script source and optional external module path. Page HTML templates in `dist/` contain inert placeholder script tags (`<script type="text/bascik-server" data-bascik-server-id="..."></script>`) that reference these entries.

A page runs only the placeholders its own build staged:

- `mem.storePage` passes the stored page's path to `planServerScripts`, which refuses a `server_script_*` id staged for another page (ids are the hex of `pages/<file>::<n>`, so they are predictable) and an id that appears twice.
- The adapters' site graph makes the same check (`assertPageOwnsPlaceholders` in `readSiteGraph`), and `splitDistPageIntoSegments` honors a placeholder only where the planner's grammar (`scanRequestScripts`) reads the same element.
- Build script output never carries a placeholder: `removeOutputDirectives` drops every printed one.

On each incoming request, `executeServerScripts` resolves each placeholder by ID, rewrites relative imports from the authored source directory and import-root (`@/`) imports from `scripts.importRoot`, runs the corresponding script with the request context in-process via `ScriptRegistry`, and injects the returned markup into the response.

#### Settling script output

What a settled script becomes is decided in one place, `settleScriptOutput` (`script-output-policy.ts`), a portable module in the runtime that `runServerScriptJob`, the Cloudflare Worker's job runner and the Netlify function's all call. It prints the value, strips ANSI escapes, applies a component's output scope, refuses a value that is not markup, and applies `scripts.onServerScriptError` to a failure.

Each host passes a `ScriptOutputPolicy` naming only what is its own: its log, how it describes a failure (Node maps the stack to the authored file; a function names the owner the build recorded), the error class it throws, and how it remembers a script's first refused value. `scriptJobOutput` wraps it for a whole invocation, including a script that yields.

What a returned value prints is decided by `serverScriptOutput` (`server-script-output.ts`), which that function calls, so every host prints the same bytes:

- a string as it is;
- an `html` or `raw()` value as its markup;
- an array joined with no separator (nested arrays flattened up to 1000 levels, `null`, `undefined` and `false` items empty);
- a number, bigint or `true` as text;
- an object with its own `toString` as that text.

A plain object, a `Map`, a `Response`, an `Error` (whatever its `toString`, since its text may be an internal message), a function, a symbol, or an array holding a Promise is refused with `serverScriptOutputErrorMessage`, in the `server script error at "<path>"` frame and naming the script (`The server script in src/pages/x.html:12 returned ...`).

`runServerScriptJob` then applies it by mode:

- **Development (`bascik`):** it is a failure under `scripts.onServerScriptError` like a throw (a `ServerScriptError` under `'error'`, so a `server` job is a 500 before commit and a `stream` job an empty slot with the error logged).
- **Production (`bascik --server`):** it never fails the page. The slot is empty and the message is a `console.warn` once per script start position for the life of the process, nothing under `'ignore'`.
- **The Worker** always behaves as production, once per job per isolate; its page jobs carry no owner in the graph, so its message names the script's kind where Node names the file and line.

A throw from the author's own `toString` while printing is the script failing, under the policy.

#### Component manifest at boot

When the sidecar has page-owned entries, boot also reads `.bascik/dist/components.json` (`readComponentManifest` in `component-manifest-file.ts`, which the server imports instead of the builder in `component-manifest.ts`, so boot never loads the build pipeline).

It is a required runtime artifact for such a release: missing, of another schema, malformed, or naming a component script the sidecar does not stage, it aborts startup before the socket binds, with a message that says to run `bascik --build`.

`loadComponentJobs` (`request-render-node.ts`) then builds one `ScriptJob` per component script, shared by every request. When the store keeps a page with a plan and a manifest:

- `prepareServerScriptPlan` (`server-scripts.ts`) builds the page's portable plan;
- `prepareRenderer` (`request-render.ts`) builds the renderer's per-page work: the component list, its compiled tag search, the plan's script modes, and under `minify.html` the page scan.

Each is cached on the plan or the manifest, so the first request to a server or stream route does not pay for them. A static release has no sidecar entries and no manifest, and boots exactly as before.

#### Readiness validation (`/_health/ready`)

Boot is one production readiness boundary. Before `bascik --server` advertises readiness, every stored page's precomputed server-script plan must resolve.

A stored `{ error }` plan (an unresolvable or stale placeholder ID, a stale `stream`/`server` mode marker, or a conflicting directive) proves the release's required runtime artifacts cannot be resolved, so startup fails with an actionable diagnostic rather than binding a socket that would return 200 on `/_health/ready` and 500 on the page.

- The check runs regardless of sidecar presence: a placeholder page with no sidecar records an unresolvable plan and fails startup with a message naming the missing sidecar.
- Only a release with no sidecar and no placeholders skips this check and is always ready at boot.
- Liveness (`/_health/live`) stays a process-up signal and remains distinct from readiness.
- If validation or binding fails, readiness state resets to `booting` so a later probe never observes a stale ready answer.

### Per-request `data-bascik-server` and `data-bascik-stream` execution (`server-scripts.ts`)

During memory store indexing (`mem.ts#storePage`), Bascik precomputes a `serverScriptPlan` containing alternating static byte chunks and script segment descriptors with their configured execution mode (`server` or `stream`).

In production boot, `loadSidecar` runs before the store loop so sidecar metadata (schema version 3: script `mode`, the `outputScope` of scripts inside components, and the `component_script_*` entries for scripts inside components under the owner `components`) is registered in memory. A stored `{ error }` plan is surfaced by the readiness boundary before the socket binds, so a required runtime artifact that cannot be resolved never becomes a per-request 500 behind a ready health check.

A page has a plan only if it contains at least one script segment. The store first runs a loose byte pre-filter for the directive names, then the exact scan.

- **A page that merely talks about a directive**, such as documentation, a blog post, or an escaped code sample, passes the pre-filter but contains no script. It gets no plan and is served like any static page: with an ETag, `304` support, and Brotli or gzip.
- **A page with a real script**, including a sidecar placeholder, always has a script segment. It keeps its plan and is sent `private, no-store`, because its output can differ on every request.
- **An unresolvable placeholder** is still stored as an `{ error }` plan, so a broken release still fails the readiness boundary.

When a request arrives:

1. **Plan evaluation and buffered path:** If the page plan contains no script segments, or only `server` scripts, or if the HTTP method is `HEAD`, the request handler takes the buffered execution path.
   - All `server` scripts execute concurrently in-process via `ScriptRegistry`.
   - If any script throws under `scripts.onServerScriptError: 'error'`, execution halts and the server responds with an HTTP 500 error page.
   - When all scripts resolve, the full document is assembled, headers (including `Content-Length` and `ETag`) are set, compression is applied if eligible, and the complete buffered response is sent.
   - A client that disconnects before the buffered page is ready (`close` event) aborts every pending script's `signal`, and no response is sent.
2. **Two-phase stream execution:** If the plan contains at least one `stream` script segment and the method is not `HEAD`:
   - **Phase 1 (Server script resolution):** All `server` scripts on the page resolve first via `ScriptRegistry`. If any `server` script fails under `scripts.onServerScriptError: 'error'`, the response aborts with an HTTP 500 before any byte reaches the network.
   - **Phase 2 (Header commit and ordered chunk delivery):** Once all `server` scripts succeed, the server commits response headers (`transfer-encoding: chunked` on HTTP/1.1 or DATA frames on HTTP/2, `cache-control: private, no-store`, without `Content-Length`, `ETag`, or Brotli `Content-Encoding`). Static HTML bytes prior to the first stream tag are flushed immediately.

     `stream` script jobs are dispatched through a bounded lookahead window (`STREAM_LOOKAHEAD = 1`): the job the write cursor is waiting on plus the next adjacent stream job may run concurrently, and later jobs start only as the cursor advances. Resulting chunks are written to the response sink in exact source document order.

     A `stream` script that is a generator gives the scheduler an async iterable instead of a string: each yielded value is its own chunk, written as it arrives, and the next value is pulled only after that write resolved. A generator dispatched ahead of the write cursor is pulled once (it runs to its first `yield`) and holds that one chunk until its turn. On the buffered path, and for a `server` script, the yielded values are joined into one string.
3. **Backpressure and disconnect handling:** Chunk writes check the return value of `res.write()`. If a write returns `false`, production pauses until the underlying socket emits `drain`.

   Because job dispatch is tied to the write cursor, a stalled socket also stops new `stream` jobs from starting, so unwritten script output held in heap per connection stays bounded by the lookahead window rather than growing with the number of stream tags on the page.

   If the client disconnects before streaming completes (`close` event), all pending script jobs are aborted immediately via their passed `AbortSignal` (`{ signal }`), and `res.end()` is never called on a destroyed stream. A generator that is part-way through, or was dispatched ahead and never reached, has its `return()` called, so its `finally` blocks run.

4. **Post-commit errors:** Because response headers are already committed before `stream` output begins, a runtime error in a `data-bascik-stream` script cannot return an HTTP 500. Instead, the error is logged at the configured severity (`scripts.onServerScriptError`), an empty string is emitted for that slot, and the rest of the document streams to completion. The author's placeholder markup remains in the DOM.

   A generator that fails part-way keeps the chunks already written and ends its slot there. Its `scripts.timeout` budget is charged only while a pull is pending (`invokeLoadedWithDeadline` with `chunks: true` pauses the deadline between pulls), so the time a slow client takes to accept a chunk is not the script's.

5. **Error reports:** Each script failure is reported once. `ScriptRegistry` returns a failure without logging it, and `runServerScriptJob` alone decides whether it is reported, from `scripts.onServerScriptError`, so `'ignore'` prints nothing.
   - **Under `'error'`** it throws a `ServerScriptError` whose message is the whole report: `[bascik] server script error at "<path>":` and the user's stack, mapped to the line and column in the file the script was written in.
   - **A thrown value that is not an `Error`** has no stack: `toThrownError` (`thrown-value.ts`, shared by every host and by the build and routes script runner) describes it in an `Error` whose stack is only that sentence, so no report shows Bascik's frames, and the Node host adds `in the script that starts at <file>:<line>:<column>`.
   - **The reason a call was stopped with** (a deadline, a client that went away, an upstream `abort(reason)`) is not something the script threw: `invokeLoadedWithDeadline` keeps its own message (`toAbortReasonError`), an `Error` reason as itself and any other value as its text.
   - The request handler's `onError` and the stream path print that message alone, never the error's own stack, which would add Bascik's request-handling frames.
   - The production server reads the line and column from the sidecar (`sourceLine`, `sourceColumn`), so its reports match the dev server's.

#### Host-neutral execution core (`request-execution.ts`)

The scheduler described above is not Node code. `pkg/src/lib/request-execution.ts` implements, against Web platform primitives only (`Uint8Array`, `ReadableStream`, `AbortController`, `Request`, and `Response`):

- buffered composition (`composeBufferedResponse`);
- the two-phase streamer with its bounded lookahead (`streamComposedResponse`);
- deadline-bounded invocation (`invokeWithDeadline`, which with `chunks: true` turns a returned generator into a `ScriptChunkSource` pulled under the same deadline and signal);
- the adapter from that source to a job's chunked output (`scriptChunkOutput`);
- API method dispatch (`dispatchApiHandler`: a named method export, then `HEAD` derived from `GET`, then the route's default export; with `maxBodySize`, a `413` for a larger request body).

It never imports `node:*`, the config, the filesystem, or the module registry; `serverless-contract.test.ts` bundles it for `platform: "browser"` and fails on any Node resolution error.

Hosts adapt onto it:

- The Node server (`server-scripts.ts`, `api-runtime.ts`) supplies a `ScriptJobRunner` that resolves each job through `ScriptRegistry`, a `StreamWriter` over the backpressure-aware response sink, and a `classifyError` hook that maps Node transport failures (`PayloadTooLargeError` to 413 once the body limit has tripped, socket resets to 499) before the generic 500. The pure route matcher lives in `route-matching.ts`; `api-routes.ts` re-exports it and adds only the filesystem scanner.
- The Cloudflare adapter (`adapters/cloudflare/src/runtime.ts`) supplies a runner over the compiled module graph, returns `streamComposedResponse(...).toReadableStream()` as a `Response` body before the body completes (the stream is demand-gated, so returning early is required, not optional), and maps `env` and `ctx.waitUntil` onto `context.platform`.

Every handler receives `context.platform` (`{ name: "node" }` on the built-in server; `{ name: "cloudflare", env, waitUntil }` in a Worker). It is additive: a handler that never reads it runs unchanged on both.

#### Request-time component rendering (`request-render.ts`)

A server or stream script may return component tags. The build records every component as a `ScopingTemplate` in `.bascik/dist/components.json` (`component-manifest.ts`) whenever the reconciled sidecar has page-owned entries: the scoping pipeline run once on a sentinel instance id, with the component's build scripts already run into it and its server and stream scripts staged in the sidecar as `component_script_*` jobs. A component the template cannot reproduce is recorded with an `unsupported` reason instead.

The manifest:

- is regenerated on every build that has entries, full or targeted, deleted when the last page script goes, and written with sorted keys so two builds are byte-identical;
- is started while the pages compile, as soon as a page source has a server or stream script element or a compiled page has one, building up to eight components at a time;

While it builds, each component's console output is held and printed in component order where a manifest built after the pages would print it (`ordered-output.ts`).

A component build script the page build already ran without reading its page context is answered from that run's cache record.

At request time `toExecution` (`server-scripts.ts`) wraps the page's job runner with `wrapRunner` when the stored page carries a manifest. `wrapRunner` is host-neutral (no `node:*`; `serverless-contract.test.ts` bundles it for the Web) and returns the runner itself when the manifest has nothing to render. Otherwise, for each job output that contains `<`, it:

1. Runs the compiler's own expansion loop (`expandComponents`, `component-expansion-core.ts`) over the output with only the supported manifest entries, so unsupported and unknown tags pass through as written.

   `expandByUsage` hands the loop one usage at a time, and the loop hands each filled instance back to be expanded in its own text (`ExpandOptions.expandInstance`, followed 32 instances deep), so a usage costs its own length however many the output, or one slot, holds: the build's loop splices each instance into the page and searches again from there, which copied a list component's whole slot once per item. Expansion order, instance ids and the instance limit are the loop's.

   Each instance's template is instantiated for a fresh request id (`r` plus 7 hex digits, disjoint from the build's 8-hex ids) by replaying the recorded name hashes (`instantiateTemplate`, `scoping-instantiate.ts`). Props bound with `data-bascik-attr-*` are injected after scoping, with id references mapped through the instance's scoped ids. Each instance is then minified (when `minify.html` was on) and base-rewritten.

2. Replaces each staged script placeholder in an instance with a request-local marker. Only markers the renderer minted are dispatched, so a placeholder or directive script an author returns stays inert text. Nested jobs run through the host's `runComponentJob` with the runner's `AbortSignal` and the parent's remaining budget, and their output is rendered again, by default at most 4 levels deep and 64 nested jobs per response (`scripts.renderLimits`).
3. Prepends each used component's `<style>` block, once per response per mode, decided in dispatch order through a per-mode promise chain, so the first instance in document order gets the block whatever order jobs finish in.

Budget, depth, and stage failures throw `RequestRenderError`, naming the route and the component file. The page job's wrapper catches it and hands it to the host's `onRenderError`, which applies `scripts.onServerScriptError` the way the host's runner does for a script that throws, with the same `server script error at "<path>"` frame (`renderFailureMessage`) and no stack:

- under `'error'` it throws (Node: a `ServerScriptError`), so a `server` job rejects `ready` (a 500 before commit) and a `stream` job is logged and absorbed into an empty slot;
- under `'warn'` it logs and the job's slot is empty;
- under `'ignore'` the slot is empty.

The whole page job's slot is emptied, never a partial render.

- A nested job's own failure has already been through the policy in `runComponentJob`.
- Nested jobs run under the wrapper's own `AbortSignal`, linked to the request's: when the render fails, the wrapper aborts it, so sibling nested scripts still running stop and log nothing for a slot already decided.
- The Cloudflare host does the same with its graph's policy and log.

**The Node host** (`request-render-node.ts`) supplies a bounded name hasher per manifest (`createNameHasher` over `node:crypto` SHA-256, the same algorithm as `getAttributeNameHash` without its process-wide cache) or identity for names, `node:crypto` for ids, and, in development, `warnOnce`.

Every render message names a component file by the manifest's `filePath`, which the build records in the form `bascik --check` prints (`components/...`), so the dev server, `bascik --server` and the Worker name it alike.

In development the manifest is built once per compile publication and attached to each `StoredPage` with a plan, so a request never mixes two versions. `runServerScriptJob` applies a job's `outputScope` with `applyOutputScope`, so markup returned by a script inside a component gets the component's class mapping and element classes whether the component was placed on a page or returned by a script.

#### Serverless adapter contract and runtime exports

`bascik --build --target <name>` orchestrates hosting adapter builds through a typed contract (`HostingAdapter` in `@bascik/bascik/adapter`). Core exposes two dedicated package exports:

- `@bascik/bascik/runtime`: the host-neutral request execution engine (`request-execution.ts`, `web-response.ts`, `route-matching.ts`), the request-time component renderer (`request-render.ts`, `component-expansion-core.ts`, `scoping-instantiate.ts`, `output-scope.ts`, `name-hash.ts`), and the return-value rule (`server-script-output.ts`). It is the same code the built-in Node server runs, bundled with zero Node builtins.
- `@bascik/bascik/adapter`: the adapter contract (`SiteGraph`, `AdapterBuildContext`, `AdapterBuildResult`, `defineAdapter`, and `readSiteGraph`).

Core reads the finalized `dist/` output, sidecar, and component manifest into a `SiteGraph` (the manifest and the component scripts as `SiteGraph.components`), stages inline scripts with module specifiers rewritten, resolves the target to an adapter package or local module, and calls `adapter.build(context)`. Core validates that all outputs stay within `dist/.bascik/<target>/`, writes `build-info.json`, and removes staging files. `--target` is rejected with `--only` because a deployment bundle must describe one consistent release.

#### Why stream pages skip ETag, Brotli, and `content-length`

HTTP chunked streaming delivers bytes incrementally as they are produced. Calculating a `Content-Length` or `ETag` requires buffering the entire response in memory first, which defeats the purpose of early flushing. Similarly, max-quality Brotli compression (`BROTLI_MAX_QUALITY = 11`) requires large sliding lookahead buffers that prevent immediate chunk delivery. Consequently, pages with active `stream` scripts omit `Content-Length`, `ETag`, and Brotli `Content-Encoding` headers and emit `Cache-Control: private, no-store`.

### Caching and performance (`http.httpCache`)

Production mode enables `http.httpCache: true` by default:

- **ETag support:** Generates strong ETag hashes for static assets and buffered HTML responses (pages without `data-bascik-stream` scripts), returning `304 Not Modified` when the client's `if-none-match` header matches.
- **Cache-Control headers:** Adds `Cache-Control: public, max-age=3600` to static assets.
- **Byte ranges:** Static assets advertise `Accept-Ranges: bytes`.
  - A `GET` with a single `Range` (`bytes=a-b`, `bytes=a-` or `bytes=-n`, parsed by `byte-range.ts`) gets `206 Partial Content` with `Content-Range`, served from the buffered representation or as a ranged file stream for a large asset.
  - A range past the end gets `416` with `Content-Range: bytes */<size>`.
  - A ranged request always gets the identity representation, so the offsets name the file's own bytes.
  - `If-Range` is honored with a strong ETag (or a date that matches `Last-Modified`); anything else, including a weak ETag, serves the whole asset with `200`.
  - A multi-range request is answered with the whole asset. Pages are not ranged.
- **Max-quality Brotli compression with Gzip fallback:** Uses `BROTLI_MAX_QUALITY = 11` for static assets and buffered HTML responses for optimal bandwidth savings. Clients that do not advertise `br` in `Accept-Encoding` receive `Z_BEST_COMPRESSION` Gzip instead, with its own `"hash-gzip"` ETag variant. Streaming responses bypass compression to preserve real-time chunk delivery.

### Production rate limiting

Production mode enforces a sliding-window rate limit per IP address (by default **500 requests per 10-second window**). Clients exceeding the limit receive `429 Too Many Requests` with a `Retry-After` header naming the configured `http.rateLimit.window` in whole seconds (`10` by default), by which time every request counted against the client has left the window.

- **Sliding Sub-Windows:** Uses a ring of 10 sub-buckets per window to smooth boundary bursts and prevent double-budget attacks at window edges.
- **Trust Proxy Support:** When `http.trustProxy: true` is configured, client IP derivation reads the rightmost entry of `X-Forwarded-For` (the address appended by the immediate trusted proxy), request URL origin reconstruction reads the rightmost entries of `X-Forwarded-Proto` and `X-Forwarded-Host` (safely validating syntax and falling back to local transport parameters), and HSTS checks the rightmost `X-Forwarded-Proto`. When `false` (default), forwarded headers are strictly ignored to prevent spoofing.
- **Request Origin Authorities:** Authority validation uses the WHATWG URL parser after rejecting URI delimiters and invalid ports. Valid bracketed IPv6 addresses, including IPv4-mapped IPv6, and trailing-dot domain names are supported. An invalid forwarded authority falls back to the local `Host` or HTTP/2 `:authority`; an invalid local authority falls back to `localhost`.
- **Bounded Tracking Map & Expiry Lifecycle:** The internal IP tracking Map is capped (`MAX_TRACKED_IPS = 10_000`, or `http.rateLimit.maxTrackedIps`) and kept in least-recently-seen order: every request deletes and reinserts its identity.
  - When a newcomer arrives at a full table, the limiter first drops expired identities from the old end, then evicts the least recently seen live identity, whose count starts over if it returns.
  - A full table never refuses a request (the bounded-zone behavior of nginx `limit_req` and CDN limiters), so a flood of fresh addresses can reset other clients' counters but cannot deny them; the work per newcomer is amortized O(1), not a scan.
  - Evicting a live identity logs `[bascik] rate limiter table full: N identities, evicting the least recently seen; raise http.rateLimit.maxTrackedIps or rate limit at the CDN` through `console.warn`, at most once per window and only when `logging.level` allows `warn`.
  - An identity is the client IP for IPv4 and the `/64` prefix for IPv6 (`rateLimitKey` in `rate-limit.ts`; an IPv4-mapped address counts as its IPv4 address), so one sender rotating through its own IPv6 prefix occupies one slot.
  - A background sweep timer periodically cleans up stale identities during active server operation and shuts down cleanly during server exit.
- **Configurable:** Accepts `boolean` or `{ window?: number, max?: number, maxTrackedIps?: number }` in `bascik.config.ts`.
- **SSE Streams:** Excluded from page rate limit checks.
- **Development Mode:** Rate limiting is inactive during development mode.

## Development vs Production Comparison

| Capability                           | Development (`bascik`)               | Production (`bascik --server`)                     |
| ------------------------------------ | ------------------------------------ | -------------------------------------------------- |
| Entry Module                         | `transpile.ts` via `server-dev.ts`   | `server-prod.ts`                                   |
| Shared Core                          | `server.ts`                          | `server.ts`                                        |
| Page Storage                         | `MemoryStore` in memory (`mem.ts`)   | `dist/` HTML loaded into `MemoryStore` at boot     |
| Brotli Quality                       | `BROTLI_MIN_QUALITY = 1`             | `BROTLI_MAX_QUALITY = 11`                          |
| HTTP Caching                         | Disabled (`http.httpCache: false`)   | Enabled (`http.httpCache: true` with ETags & 304s) |
| Rate Limiting                        | Disabled                             | Active (500 req / 10s per IP)                      |
| Live Reload SSE                      | Injected & active                    | Stripped & inactive                                |
| Event Stream (`/__bascik/events`)    | Active                               | `404`                                              |
| File Watchers                        | Active for assets, pages, components | Inactive                                           |
| Boot Page                            | Active during initial build          | Disabled                                           |
| Route Graph (`/__bascik/graph.json`) | Served                               | `404`                                              |
| `data-bascik-server` Execution       | On-demand per request                | Per request                                        |

## Shared Security & Reliability

Both development and production server modes share core security and lifecycle mechanisms:

### Request routing and path normalization

Every incoming request (`req.path`) passes through a deterministic normalization sequence before reaching the static asset or in-memory page resolver:

1. **URL Decomposition (`?` and `#` stripping):** The raw request URI is split on `?` and `#` (`req.path.split(/[?#]/)[0]`) so query parameters and fragments never alter static asset paths or page lookup keys. For example, `/style.css?v=1` or `/about#section` resolve directly to `/style.css` and `/about`.
2. **Percent-Encoding and Control Character Sanitation:** Paths are decoded using `decodeURIComponent()`. Malformed percent-encoding, null bytes (`%00`), control characters (`\r`, `\n`, `\t`), or paths containing `..` traversal patterns immediately yield a `400 Bad Request` with `content-type: text/plain; charset=utf-8`.
3. **Allowed Hosts (`http.allowedHosts`):** After the `/_health` check and before any other routing, `checkAllowedHostDetail` (`host-guard.ts`) reads the addressed host (`X-Forwarded-Host` behind `trustProxy`, else `:authority` or `Host`). It answers `403` when it is missing or not allowed, and when a `POST`, `PUT`, `PATCH` or `DELETE` carries an `Origin` that is not an allowed host. The live-reload event stream is behind it like every other route; the dev server has no WebSocket endpoint.

   `effectiveAllowedHosts` picks what is checked:
   - a configured value, always;
   - unset, nothing under `bascik --server` (a reverse proxy may pass any public name);
   - unset, under the dev server, `devDefaultHosts`: `"local"`, `os.hostname()` and `<name>.local`, the `http.hostname` it is bound to when that is a name, and any IP address (`net.isIP`), since DNS rebinding needs a name.

   The default lets a request with no `Host` through (browsers always send one) and allows an IP address as `Origin` only when it equals the addressed host. `"*"`, alone or in a list, skips both checks.

   The 403 body never echoes the refused value; the dev server instead prints the refused hostname, already validated as an authority, with the config that allows it, once per hostname and for at most 20 hostnames per process (`createRefusedHostWarner`), and never the path or query. It closes DNS rebinding for a server bound to localhost, which the bound address alone does not.

4. **Dot-Segment Rejection:** After decoding and traversal validation, any path segment beginning with `.` yields `404 Not Found` before static file lookup. It protects internal output directories such as the `dist/.bascik/<target>/` deployment folders.
   - This catches literal and encoded paths such as `/.env`, `/.git/config`, and `/%2Egit/config`, and splits segments on `\` as well as `/`, because Windows `path.resolve` treats a backslash as a separator (`/a%5C.env` would otherwise open `dist\a\.env` there).
   - The static branch applies the same rule again to the resolved file path, segment by segment on the platform separator, so the file actually opened is checked whatever spelling reached it.
   - The one exception is RFC 8615 `.well-known` as the first segment below the site root (below `base` when it is not `/`), so `/.well-known/security.txt` reaches the static resolver. The match is exact and case-sensitive, never applies deeper in the path, and dot segments inside it (`/.well-known/.env`) are still rejected.

   The rule is `hasHiddenSegment(pathname, base)` in `route-matching.ts`, shared by this guard, static asset copying (`asset-filter.ts`), adapter upload filtering (`isPublicAssetPath`), and the Cloudflare Worker.

5. **Base Prefix Stripping:** After security guards pass, the normalized `base` prefix is removed before static assets, live reload, or pages are resolved. Requests outside a non-root base return `404`.
   - **Trailing slash:** a path with a non-HTML extension is a static asset only when it does not end in `/`. `/style.css/` names a directory, so it skips the file read and falls through to page lookup, which answers `404` unless a dotted directory page (`pages/v1.2/index.html`) exists, matching static hosts and the Cloudflare asset layer.
   - A page name can hold a dot as well (`pages/release-1.0.html`, a `[version]` route whose value is `v2.0`), and its URL (`/release-1.0`, the one the sitemap lists) looks like a file with an extension. The static file wins when it exists; when no file has the path, or the path is a folder in the output directory (`/v1.2`), and a page has exactly that path, the request goes on to page lookup instead of answering `404`.
   - While the dev server's first compile runs (or a boot failure stands), a dotted path with no file whose extension is not a known file type goes on to page lookup too, so a page that is not in memory yet gets the boot page; a missing `.png` or `.css` still answers `404`.
6. **API Route Dispatching:** Matching requests are dispatched to in-process WHATWG `Request`/`Response` handlers loaded via the `ScriptRegistry` before the GET/HEAD method guard.
   - Unexported methods, and any method outside `ALLOWED_METHODS` even when the module exports a function of that name, return `405` with `Allow` (`dispatchApiHandler` in `request-execution.ts`; the early `413` for a declared body over the limit applies only to a method that would be dispatched). So do `TRACE`, `TRACK` and `CONNECT`, which the fetch `Request` constructor refuses, answered from the loaded module's `Allow` before a `Request` is built.
   - The handler's `request.url` takes its host from the request origin and appends the request-target, so a target starting with `//` stays in the pathname instead of being read as a scheme-relative host.
   - The matcher (`route-matching.ts`) receives both the decoded pathname and the raw, undecoded one. Exact routes use the decoded path as before, while `[param]` routes and a `[...name]` catch-all split the raw path on `/` and decode each segment once, so an encoded separator can never forge a boundary and a value is never decoded twice.

     The most specific match wins (static, `[param]`, catch-all) independent of table order, and an unsafe `[param]` or catch-all capture (an encoded `/` or `\`, a dot segment, a control character) answers `400` before any handler loads.

     The Cloudflare Worker calls the same `matchApiRoute` with `url.pathname` as the raw path.

   - When the project has API routes and none matches, a method other than `GET` or `HEAD` on `/api` or a path below it answers `404` before the page method guard, so it never gets the page `405`. The Cloudflare Worker answers the same way instead of passing the request to its asset layer, and the Netlify function already answers `404` when no page matches.
7. **Page Names for SSE Open-Page Tracking:** A live-reload connection says which page the tab holds (`page`, already a page path) and the address it is shown at (`at`). The server percent-decodes the address, strips the base, and resolves it with `findPage`, the lookup page requests use. The `Referer` header is not read.
8. **Page Route Resolution Order:** For page requests, lookup follows a strict priority chain:
   - Exact literal path match (`mem.getPageExact(pathname)`)
   - Strip `.html` extension if present
   - Alternate trailing-slash variant (`/blog` vs `/blog/`)
   - Fallback to full `mem.getPage()` lookup (which returns `/404` if unmapped)
9. **Access Logging Lifecycle:** A request logs once, when the request handler returns (its `finally` block).
   - For a buffered page or asset that is when the body has been handed to the transport with `res.end`, so the duration covers routing, lookup and any server scripts but not the time the client takes to receive the bytes. For a streamed asset or a streamed response the handler awaits the stream, so the duration includes the transfer.
   - Static asset requests and page responses log status and elapsed duration; `/_health` probes and SSE pings are excluded from access logs.
   - The logged path never includes the query string. `accessLogPath` in `server.ts` prints `/api/events?…` for `/api/events?token=abc`, so a credential passed in the URL (an `EventSource` cannot set headers) is not written to the terminal or a log file. The fragment, which browsers never send, is dropped too.
   - A buffered page-script failure logs the error response status, such as `500`, rather than the page's initially selected `200`. Errors after headers are committed retain the committed status; client disconnects use `499`.

### Security response headers

Every response includes these security headers, resolved once from `security.headers` by `resolveResponseSecurity` in `web-response.ts` (the builder the Worker shares) and re-resolved only when the config object changes:

| Header                         | Value                             |
| ------------------------------ | --------------------------------- |
| `x-content-type-options`       | `nosniff`                         |
| `x-frame-options`              | `SAMEORIGIN`                      |
| `referrer-policy`              | `strict-origin-when-cross-origin` |
| `cross-origin-opener-policy`   | `same-origin-allow-popups`        |
| `cross-origin-resource-policy` | `cross-origin`                    |

Over HTTPS (a TLS server, a `:scheme` of `https`, or `x-forwarded-proto: https` under `http.trustProxy`) the server adds `strict-transport-security` with the value from `security.hsts`, `max-age=31536000` by default. Pages with server or stream scripts get `cache-control: private, no-store` unless `security.privateDynamicPages` is `false`. A path with a dot segment is answered 404 by `isPrivatePathname` (route-matching.ts) before any lookup; with `security.hideDotfiles: false` only a first `.bascik` segment is, and a dotfile name is served as a static file. See [`security`](/configuration#security).

### Graceful shutdown sequence and health checks

When receiving `SIGTERM`, `SIGINT` or `SIGHUP`, or on POSIX `SIGQUIT` or `SIGUSR2` (`STOP_SIGNALS` in `exit-stoppers.ts`; a supervisor or IDE that stops the server with `SIGHUP`, a Ctrl+\, or nodemon's `SIGUSR2` restart gets the same graceful stop, and `pipeline.exec` children are stopped rather than orphaned):

1. Server health state changes to `draining`, causing `/_health` readiness checks to immediately return `503 Service Unavailable` while `/_health/live` continues returning `200 OK`.
2. Idle keepalive connections are closed with `closeIdleConnections()`, and HTTP/2 sessions receive `session.close()` (GOAWAY) to prevent new streams without resetting active work.
3. The server stops accepting new TCP connections and drains in-flight requests during `http.timeouts.drain` (default 5000 ms).
   - Live-reload SSE streams are closed by the SSE manager's registered shutdown handler at signal time, so an open browser tab never holds the process to the drain deadline.
   - Streamed API responses get the same treatment: `streamApiResponse` (`server-api.ts`) tracks each one while it is being written, and the shutdown handler `endActiveApiStreams` cancels each body (the route's `ReadableStream` `cancel()` gets `Error: server shutting down`) and ends its response cleanly rather than truncating it.
   - Over HTTP/1.1 a keep-alive connection whose response finishes during the drain is closed right after (`closeIdleConnections` on the next turn), because the one call at the start of the drain only reached connections idle at that moment.
4. Registered shutdown handlers (watchers, SSE manager, rate limiter) and the exit stoppers (page worker pools, `pipeline.exec` child processes) are executed concurrently and awaited; errors are caught and recorded. Details follow this list.
5. When the server has closed (every in-flight request has finished), the app's `hooks.shutdown` runs and is awaited (`afterServerClose` in `createGracefulShutdownHandler`), still under the drain deadline; a failure makes the exit code 1. `hooks.start` runs in `startServer`, before the port is bound.
6. Once all in-flight requests finish and shutdown handlers settle, the process exits cleanly with code 0. If the combined barrier exceeds the drain deadline, remaining active sockets and sessions are forcibly destroyed and the process exits with code 1.

#### Stopping page worker pools

A page worker pool stops each worker once it has loaded by posting it a stop message and waiting for the thread to end itself (it stops its nested syntax checker, closes its port and lets its event loop drain). It terminates only a worker that has not exited after 3 s, so no worker is cut off in the middle of a build script or a module evaluation.

> **Why not terminate.** A worker terminated, or a process exiting, while a worker evaluates a module that waited for a top-level await aborts Node 24 with `Check failed: (location_) != nullptr` and Node 26 with `Check failed: !is_null()`.

A worker still loading past the 10 s ready grace is waited for while it is evaluating (a slow `bascik.config.ts`), and terminated only once its event loop shows it waiting rather than running.

On Node 24 the pool has also turned off V8's wasm code GC before its first worker started, because a thread ending while another strips TypeScript types (Amaro is wasm) can otherwise abort the process with `Check failed: jit_page.has_value()`, however the thread ends.

On Node 26 on arm64 it holds wasm wrapper tier-up off, which otherwise lets several workers stripping types at once crash with SIGILL (see [Architecture](/internals/architecture)).

The exit stoppers have no deadline, since exiting while a worker evaluates is exactly what aborts. Past 3 s, a crash or failed build that is still waiting for a loading page worker says so on stderr (`Waiting for a page worker to finish loading before exiting`), and a Ctrl-C during that wait ends the process at once.

**On a signal**, this shutdown waits for the exec children in full but for the page worker pools only 1 s (`SIGNAL_EXIT_TEARDOWN_WAIT_MS`). `endProcess` then exits with the shutdown's code, or, while a pool stop is still running (a worker still loading), sends the process the same signal with no listener left. So a Ctrl-C is never held up by a slow `bascik.config.ts` and never aborts (a shell then sees 130 or 143 rather than 0).

The pools are registered as `teardownOnly` stoppers for this: they exist only so `process.exit()` does not abort, and a death by signal runs no exit teardown. The drain timeout's forced exit goes through `endProcess` too.

#### Stopping exec children

An exec child and every process it started get `SIGTERM`, then `SIGKILL` after 200 ms; a started process that outlived its script still gets it, and the stop waits for that deadline.

- Before any `SIGKILL`, the descendants listed at `SIGTERM` are matched by start time in a fresh `ps` snapshot, so a reused process ID is not signaled.
- **No start time column** (the BusyBox `ps -o pid,ppid` fallback): a descendant is confirmed only when its parent chain up to the exec child is unchanged and the child itself has not exited; any other is left alone and named in a warning, printed once per script.
- Each `ps` snapshot blocks the main thread (tens of milliseconds on a busy machine), so a stop shares them: one before `SIGTERM` for every child's tree and the pending leftovers, and one at the deadline for every child's re-check.
- **Windows:** `taskkill /pid <pid> /T /F` ends the tree instead, run only while the exec child has not exited (after that its pid may name another tree); a `taskkill` that cannot run is a single warning, and the child itself is still stopped.
- A timed-out script's leftovers waiting for their `SIGKILL` get it at once when Bascik exits.

The exit stoppers also run on exits that skip the drain (`exitAfterStopping`: a failed build or dev boot, a dev bind failure, the crash net), so no exit leaves an exec script running.

`runShutdownHandlers` first marks the process as exiting (`markShutdownStarted`, read through `isExitInProgress`), so a script it stops is not reported as a failure: no `exec error` line, no build-error overlay, no `Continuing because pipeline.onExecError is 'warn'`, and no next phase. A page phase that finishes after that prints no `✓ N pages transpiled` line, so `Received SIGTERM, shutting down gracefully…` stays the last line.

#### Signals before the server exists

A build has no server, and a dev boot has none until its `pre` scripts have finished, so the CLI installs its own `SIGINT`, `SIGTERM` and `SIGHUP` listeners for that time (`exitOnSignalsAfterStopping` in `exit-stoppers.ts`).

- The first signal stops the exec children the same way, then the process sends itself the same signal with no listener left, so it still ends as killed by that signal (a shell sees 130, 143 or 129).
- It does not wait for the page worker pools, since a process that dies of a signal runs no exit teardown, and a second signal during the wait ends it at once.

While any exit waits (`isExitInProgress`), no exec script is started and a failed one is never tolerated under `pipeline.onExecError: 'warn'`. The page compile is not stopped by the signal, and without this a run would carry on into its next exec phase (dev's `parallel` scripts after a stopped `pre` script, a build's `post` scripts once the pages finish) and start a script the process then leaves behind.

The server removes those listeners (`handOverSignals`) right before it installs the graceful shutdown above.

### Port conflict policy

Under `bascik --server`, binding to an occupied port (`EADDRINUSE`) is a fatal error that exits immediately to prevent serving from an unexpected port. Under development mode (`bascik`), port conflicts increment automatically up to 20 attempts. The hostname comes from `--host`, `BASCIK_SERVER_HOST` or `http.hostname`, checked by `server-address.ts` (a DNS name, an IPv4 address, or a bare IPv6 address with an optional `%zone`), and the URL the server prints and returns brackets an IPv6 host (`formatServerOrigin`: `http://[::1]:8080`, a zone written `%25`).

With the hostname `localhost` (the default) the server listens on both loopbacks. `listen(port, "localhost")` alone binds only the first address the resolver returns, `::1` on macOS with Node 24, which refused `http://127.0.0.1:<port>` and let another program already on `127.0.0.1:<port>` go unnoticed.

`startServerInstance` first binds the other loopback family (from the same `dns.lookup("localhost")` that `listen` uses) with a small `net.Server` that hands each socket to the real server through its `connection` event, which the HTTP/1.1, HTTPS and HTTP/2 servers all accept; then it binds the server itself.

- A port held by another program on either address is a port conflict (the next port in development, a fatal error under `--server`).
- A host without the other address family is served on the one it has.
- The server's `close()` stops both listeners and calls back once the connections of both have ended, so the drain covers either family.
- An explicit `127.0.0.1`, `::1` or other hostname binds exactly that address.

### Path traversal protection

Static asset requests are normalized and validated to ensure the resolved path remains strictly within the `dist/` directory. Requests attempting path traversal via `/../` receive an immediate `400 Bad Request` response before file I/O occurs.

The decision is `isSameOrInside` in `path-containment.ts`. Right before the `stat`, the handler repeats it as a `startsWith` on the resolved path against the output folder with one trailing separator (`folderPrefix`), the shape CodeQL's path-injection query recognizes, and a unit test pins that both give the same answer.

A lookup whose path names no file answers `404`: the file does not exist (`ENOENT`), a component of the path is a regular file (`ENOTDIR`, as in `/robots.txt/x.png`), or a name is over the filesystem limit (`ENAMETOOLONG`). Other filesystem errors (`EACCES`, `EIO`) are server faults and answer `500`.

### Content-Hash ETags and Caching Layer

Static assets and dynamic pages use deterministic SHA-256 content hashes for ETags rather than fragile timestamp-based or mtime-based ETags. Strong validators are derived from the exact bytes of the selected representation, so the advertised ETag and `Content-Length` always describe the delivered body. Distinct ETags are emitted for compressed representations (`"hash-br"`, `"hash-gzip"`), so a `304` is only returned when the client's cached representation matches the encoding it would receive now. The in-memory `STATIC_CACHE_METADATA` cache keys ETags per file path and invalidates on file metadata change.

Compression negotiation follows RFC 9110 Section 12.5.3, parsing quality weights (`q`), wildcards (`*`), and explicit exclusions (`q=0`) to select between Brotli (`br`), Gzip (`gzip`), and uncompressed (`identity`) representations.

- **Static assets** respect a size threshold and skip already-compressed formats (images, videos, WOFF2); assets above `MAX_BUFFERED_ASSET_BYTES` are streamed as identity with a weak validator and are never compressed (see "Static representation snapshot integrity" above).
- **On-demand static compression** uses a shared single-flight representation owner with bounded in-memory caching, so concurrent requests for the same un-precompressed asset share one asynchronous compression task without blocking the event loop or duplicating work.
- **In-memory representations** are bounded per item and by cache size, and are invalidated immediately when underlying file metadata changes.
- **Precompressed `.br`/`.gz` sidecars** are served only when justified by the representation owner: their provenance must match the raw content's current hash and they must decompress correctly at creation, which prevents stale or corrupt bytes from being labeled as the current content.

Conditional requests (`If-None-Match`) support comma-separated validator lists and weak comparison according to RFC 9110 Section 13.1.2 and RFC 9111. 304 Not Modified responses preserve `Vary` and `Cache-Control` headers for downstream proxy compliance.

### Crash Net & Stream Error Handling

Both HTTP/1.1 and HTTP/2 adapters register stream error handlers that identify client disconnects and network resets via `isNetworkResetError`. Errors such as `ECONNRESET`, `EPIPE`, `ECANCELED`, `ERR_HTTP2_STREAM_CANCEL`, `ERR_HTTP2_INVALID_STREAM`, `ERR_HTTP2_INVALID_SESSION`, `ERR_STREAM_WRITE_AFTER_END`, `ERR_STREAM_DESTROYED`, and `ERR_STREAM_ALREADY_FINISHED` are filtered out so client disconnects do not trigger spurious error logs or unhandled stream errors. On HTTP/2, an `ERR_HTTP2_STREAM_ERROR` after the response has ended is the peer resetting a finished stream (curl does it when it is still sending an oversize body after its `413`) and is not logged either.

Process-level handlers for `unhandledRejection` and `uncaughtException` log full error context and exit with a non-zero code (`1`) to allow external process supervisors (systemd, Docker container restart policies) to restart the process cleanly.

A running server can opt out for rejections only: `startServer` passes `onUnhandledRejection` from the config to `setUnhandledRejectionPolicy`.

- Under `"log"` the rejection is printed and the server keeps serving.
- A function receives the reason instead (if it throws or rejects, the process exits as before).

A build never calls `startServer`, so it always exits, and an uncaught exception always exits, because the process state after one is undefined.

A write to stderr that fails (`EPIPE`: the terminal closed, a CI step was killed, `2>&1 | head` stopped reading) is not a crash and has nowhere to be reported. The crash net keeps an `error` listener on `process.stderr` that ignores it. Without that listener Node raises the failure as an uncaught exception, the handler prints it to the same broken stream, and that write fails again from inside the `process.nextTick` queue, so the bounded exit's timer never runs and the process spins until it is killed.

A write to stdout that fails is not a crash either: the reader of the log went away (`bascik --build | head -1`, `| grep -q`, a log collector that stopped), not the work. The crash net keeps the same `error` listener on `process.stdout`, so a build runs to the end and exits with the code its result deserves (it used to stop halfway with `Fatal uncaught exception: Error: write EPIPE`, leaving a partial output directory), and a dev or production server keeps serving instead of exiting on its next access log line. What is printed after the reader left is lost; errors still go to stderr.

### API response stream and disconnect ownership

API route execution (`server-api.ts`) enforces strict backpressure and lifecycle ownership across WHATWG `Response` streams and underlying network sockets:

- **Socket capacity gates consumption:** Streamed response bodies are consumed chunk-by-chunk using a response sink. When `res.write()` returns `false`, reading from the stream pauses until the underlying transport emits `drain`. Socket backpressure governs chunk consumption rather than buffering unbounded chunks in memory.
- **Request-lifetime abort ownership:** Each dispatch creates a request-lifetime `AbortController` connected to transport close events (`close`). If a client disconnects while a handler or stream read is pending, the controller immediately aborts. Disconnect propagates into the handler's `signal` option and cancels active WHATWG body readers.
- **Independent settlement and resource cleanup:** Reader cancellation and handler settlement resolve independently so cleanup never hangs on noncooperative user code. On clean completion, stream error, or client disconnect, reader locks and drain/close listeners are released exactly once.
- **Distinct producer failure vs. network cancellation:** If a producer stream fails before headers are committed, the server sends a 500 error response. If a producer stream fails after headers have already been committed, the transport is destroyed immediately as truncated rather than ended as a successful complete response, preventing silent corruption and never emitting duplicate headers.
- **Deadline status:** `http.apiTimeout` starts before the handler runs, so a handler that reads its body spends the upload time against it. When the deadline fires while the handler has started reading a body the client has not finished sending (`isBodyPending`: the web `Request` body is in use and the transport stream has not ended), the answer is `408 Request Timeout` with `Connection: close` and a log line that names the slow upload; otherwise it is `504 Gateway Timeout` for a handler that ran too long.

### In-Process Script Module Registry

Dynamic server-side execution (`data-bascik-server` scripts and API routes) uses an in-process module registry (`pkg/src/lib/script-registry.ts`) powered by native dynamic `import()`.

#### Rationale: In-Process vs. Child Process vs. Worker Threads

- **Rejected: Child process per request.** Spawning a fresh Node interpreter plus disk I/O per request per script block incurs 30 to 80 ms of overhead, eliminates caching, and risks fork-bomb resource exhaustion under concurrent load.
- **Rejected: Worker threads pool.** A worker pool requires structured-clone serialization of every request and payload, introduces pool lifecycle overhead, and complicates response streaming without solving event-loop starvation within workers.
- **Adopted: In-process module cache.** Dynamic `import()` leverages Node's native module cache and V8 optimizations, executing request handlers with sub-millisecond dispatch overhead.

#### Module Identity

Every specifier the registry receives is canonicalized to one identity key before loading:

- A filesystem path (absolute or relative to the project root) is resolved, realpath'd when the file exists, and converted with `pathToFileURL`, which percent-encodes spaces, `#`, `%`, and non-ASCII characters correctly.
- A `file:` URL is parsed as a URL, never re-encoded as a path, and its filesystem path is realpath'd the same way. An authored query string or fragment is part of the identity on purpose: Node treats `mod.ts?variant=a` and `mod.ts?variant=b` as distinct modules, and the registry preserves that distinction.
- Inline source uses a `data:` URL. Its load state belongs to the page's script job, through a weak owner, rather than a permanent registry entry for each historical source. In development, the URL also reflects the generations of its literal file imports. Node cannot resolve a package name or a `#` import from a `data:` parent, so a resolve hook (`project-packages-hook.ts`) resolves both from the project root. It does the same for an `import` in a file outside the project when no `node_modules` above that file has the package.

The identity key is the URL without the framework's own generation marker, so a path, its `file:` URL, a symlinked spelling, and a relative form of the same file all share one module instance. The realpath rule matters because Node's resolver reports realpaths (on macOS, for example, a file under `/tmp` resolves to `/private/tmp`), and the development module graph below is keyed by what the resolver reports.

#### Mode Ownership

The process-wide registry decides its mode once, at construction, from the frozen configuration: `bascik --build` and `bascik --server` are production, everything else is development. `config.ts` imports only the user config, environment, and CLI parser, so reading it from the registry creates no import cycle, and because the mode is fixed there is no mutable global to reconfigure or race against. Tests construct their own `ScriptRegistry` instances with an explicit mode.

#### Caching and Invalidation

- **Production (`bascik --server`):** Modules load once on first request and the loaded identity is retained for the lifetime of the process. `invalidate()` is a deliberate no-op: editing a source file under a running production server changes nothing until the next deploy.
- **Development (`bascik`):** Generations live in the module graph described under Dependency Generations below; the registry and the resolve hook share that one owner. `invalidate()` advances the generation of the identity and of every module that transitively imports it, and unpublishes each advanced entry; the next load imports the entry under `?bascik-gen=N`, which is a new module identity for Node's ESM loader. Stack traces from any generation remap to the authored source. A generation exists only for identities the registry has loaded or attempted, or that the hook has resolved, so watcher events for unrelated files allocate nothing.
- **What invalidation does not do:** It never evicts anything from Node's module cache. Clearing the registry's own maps does not reclaim a loaded module; a previous generation stays in memory until the process exits. A request that already holds an entry finishes on that generation, and a load that completes after a newer invalidation is handed to its caller but never published, so no later request observes a superseded module.
- **Error Containment:** A module that throws during load is never published. Node caches the failed evaluation under that URL, so in development the attempt is recorded and the fixed file is imported under a fresh generation; in production the next request retries the same identity.

#### Watcher Ownership of Runtime Modules

Request-time modules (API routes, `src=` server scripts, and the helpers they import at any depth) are imported by the runtime registry, not by the build, so the page dependency graph knows nothing about them. Inline scripts consult the generations of their literal file imports on invocation. The watchers advance runtime identities directly:

- The API route watcher calls `apiRouteRegistry.invalidateFile`, which invalidates the module identity and rescans the route table before `api-route-changed` is emitted. It is installed in dev whether or not `directory.api` exists at start (chokidar reports a watched path that appears later), so a folder created while the server runs registers its routes on the first file added.
- The components watcher reports `.html`, `.css`, `.js`, `.mjs`, `.ts`, and `.mts` files under every component root (`COMPONENT_FILE_RE` in `components.ts`) and advances the runtime identity of each changed path before deciding which pages to rebuild.
- The import-root watcher applies no extension filter: it passes every added, changed, or removed file under `scripts.importRoot` to the registry, except files under `directory.pages` or a component root (their own watchers own them) and stylesheets inlined through `assets.inlineStyles`. Only an identity the registry or the resolve hook has already seen advances, so an edit to a file no runtime module loaded allocates nothing.
- The pages asset watcher treats `.ts`, `.mts`, `.cts`, `.mjs`, and `.cjs` files under `directory.pages` as script sources (excluding `.d.ts` declarations and `.test.*`/`.spec.*` files; `isPageScriptSource` in `watch.ts`). One that is not a published static asset advances its runtime identity and recompiles the pages that read it. A `.js` file there is a static asset: it is copied to the output, not invalidated. The pages compile watcher observes only `.html` files.
- When the changed file is a helper, the module graph advances every entry that imports it, and the log line names them: `module invalidated: src/lib/helper.ts (reloads src/lib/src-script.ts)`.

**Helpers outside the watched folders:** the folder watchers observe `directory.pages`, `directory.components`, `scripts.importRoot`, `directory.api`, and `pipeline.watchPaths`. A request-time helper outside all of them, such as a root-level `lib/` beside `src/`, is watched by itself: the module graph tells the watcher about each file the first time the resolve hook records it (`moduleGraph.onNewKey`), and the watcher adds that one file unless it lies under a watched folder or under `directory.out`. An edit or deletion then invalidates it like a file under the import root, and the log names the entries it reloads. The cost is one watched file per helper a route or `src=` script imported, added once. A `pipeline.watchPaths` edit also invalidates its runtime module, so a helper there reloads the routes that import it as well as rebuilding the pages that depend on it.

#### Dependency Generations

A generation query on an entry module gives Node a new entry identity, but the `import "./helper.ts"` specifier inside it is unchanged text: Node resolves it to the same `file:` URL already in its module map and reuses the evaluated helper. The registry cannot reach dependencies by rewriting the entry URL alone, so development installs a resolve hook that owns generations for the whole import graph (`module-graph.ts`).

- **The hook.** `startDevServer` calls `installModuleGraphHook` before the port is bound. It registers a synchronous, in-thread `node:module` `registerHooks({ resolve })` hook exactly once per process; a second call returns the existing handle. The function is a no-op outside development: `bascik --server` and `bascik --build` never install it, and `server-prod.ts` does not reference the module. `?bascik-gen` therefore never appears in production URLs or logs.
- **Edges.** On every resolution the hook calls the default resolver first, then records `child -> Set<parent>` from `context.parentURL` for resolved `file:` URLs in scope. Keys are the generation-stripped resolved href, which is a realpath because that is what Node's resolver returns; watcher paths are realpath'd through the same identity rule before they are looked up.
- **Generation URLs.** When a child's generation is above 0 the hook returns the resolved URL with `?bascik-gen=<generation>` appended (authored query parameters are preserved). A generation-0 child is returned untouched, so first loads have clean URLs and stack traces. A URL that already carries the marker is left alone: the registry imports an entry under the exact generation it decided on, and an in-flight request finishes on the generation it started with.
- **Invalidation.** `invalidateModule(key)` advances the key's generation and, transitively, every recorded parent's, with a visited set guarding import cycles. It returns the advanced keys and the registry unpublishes each of them. The next request re-imports the entry under its new generation; Node resolves `./helper.ts` from it, the hook hands back the helper's new generation URL, and the edited helper is evaluated fresh. Only invalidated generations change: every other module keeps its identity and its module-level state.
- **Scope.** Only resolved `file:` URLs whose realpath is under the project root, `scripts.importRoot`, a `directory.components` root, or a `pipeline.watchPaths` folder (each of which may lie outside the project, for example a shared folder in a monorepo), and not under any `node_modules` segment, are tracked. Bare package specifiers, `node:` builtins, `data:` URLs, and files outside every tracked root pass through unchanged and are never recorded. A key the hook has never seen allocates nothing, so a watcher event for an unrelated file does not grow the graph.
- **Inline scripts.** Inline `server` and `stream` jobs include the generations of literal file imports in their development module identity. An edit to a tracked transitive helper advances its direct importer's generation, so the next invocation loads a fresh inline module even when the inline body is unchanged or reverted. Unrelated helper edits do not reset that module's singleton state. The graph does not retain `data:` parent edges. Computed import expressions cannot be identified by this literal-import analysis and do not gain the same inline reload guarantee. Watcher coverage and tracked-root limits still apply.
- **What still does not reload.**
  - Bare packages (`import x from "pkg"`) keep their identity until restart.
  - Files outside the tracked roots are not tracked: a helper in a shared folder beside the project reloads only when that folder is listed in `pipeline.watchPaths` (or is the import root or a component root).
  - Node's module map is never evicted: every previous generation, including its module-level state (connection pools, memoized caches, timers it started), stays alive until the process exits, so a long dev session that edits a stateful module many times accumulates those instances.
  - A reloaded helper's `import.meta.url` carries the `?bascik-gen=N` marker in development, so code that derives paths from it should strip the query (or use `import.meta.dirname` / `import.meta.filename`).
  - Build-time scripts (`data-bascik-build`) are unaffected by all of this; they run in a child process that starts with an empty module map.

#### Module Lifetime

Request handlers run in-process. Node retains evaluated ESM identities, including earlier development generations, until the process exits. Clearing framework caches does not evict Node's loader state. Memory is therefore not bounded by the current page count during unlimited request-module edits.

Inline load promises are cached under weak script-job owners. Replacing a page does not keep its old inline sources in a global history map. Accepted requests retain their existing plan and can finish suspended handlers or start delayed stream jobs after a replacement; those old jobs cannot publish loads into the current page or the global registry. File and API modules retain their existing registry cache behavior.

Module-level state, timers, and resources belong to the authored module. Keep request-specific data in handler arguments and release resources explicitly. Matching source bytes alone do not establish that an earlier evaluated module is safe to reuse: its linked dependencies and singleton state may differ.

Production uses stable module identities and immutable releases. Bascik does not automatically restart the process or migrate request handlers into workers to reclaim development generations.

#### Concurrency and State Isolation

Because modules run in-process, handlers receive request data via an explicit context argument rather than process-global state like `process.env`. Concurrently running requests execute asynchronously without leaking per-request context.

#### Timeout, Cancellation, and Limitations

- **Cancellation and Deadline Ordering:** Invocations accept an optional upstream `AbortSignal` and a configurable timeout deadline. Cancellation is observed at each execution boundary: before module load, during deferred module loading, and before handler invocation. If an upstream signal is already aborted or the deadline expires before a handler starts, the handler is never called.
- **Single Settlement State:** Each invocation settles exactly once across success, load failure, handler failure, upstream abort, or deadline timeout. Once settled, subsequent timer firings, late rejections, or late handler resolutions cannot mutate the result or trigger unhandled rejections.
- **A Fired Deadline Wins:** Once the deadline fires or the upstream aborts, that is the outcome, even when the handler settles afterwards, including synchronously inside its own abort listener. `createAbortGate` in `request-execution.ts` decides this by microtask order: its abort listener is registered before the handler can add one and queues the abort decision first, so a settlement that happened before the abort queued its reaction earlier and keeps its value, while one made during or after the abort loses. `invokeWithDeadline`, `ScriptRegistry.invoke`, `executeApiRoute` and the Cloudflare Worker all settle through it, so every host classifies the same handler the same way.
- **Deadline Boundary:** The invocation deadline timer starts before module loading begins, ensuring that sluggish module imports or cold-start disk I/O cannot exceed the configured time budget. While native `import()` cannot be preempted synchronously mid-flight, a deadline expired during import aborts invocation immediately upon import completion and prevents handler execution.
- **Upstream Cancellation Independence:** Upstream transport cancellation (client disconnect) operates independently of whether a deadline timeout is configured. In API routes, client disconnect resolves cleanly to a 499 Client Closed Request status rather than being treated as a handler defect or unhandled error.
- **Cleanup:** Timeout handles, internal race listeners, and upstream abort listeners are always removed on every completion path (success, failure, abort, or deadline).
- **Synchronous CPU Limitation:** In Node's single-threaded event loop, synchronous blocking loops (such as `while(true)`) cannot be forcibly preempted by an in-process timer. Authors must structure long-running tasks asynchronously.

For the full cross-subsystem time model, ownership boundaries, and deterministic testing strategy, see [Time Boundaries](/internals/time-boundaries).

### Graceful shutdown

The server registers signal handlers for `SIGTERM`, `SIGINT` and `SIGHUP`, plus `SIGQUIT` and `SIGUSR2` outside Windows (the `--target` dev proxy handles the same set). A build, and a dev boot before its server is up, stop the `pipeline.exec` children on the same signals and then end with that signal (`exitOnSignalsAfterStopping`).

Upon receiving a signal, it:

1. marks readiness as draining;
2. stops accepting new connections, closes idle keepalive sockets, and initiates graceful close on HTTP/2 sessions;
3. awaits registered cleanup handlers for resources such as watchers, exec children, and the SSE live-reload manager.

Live-reload SSE streams are terminated immediately at signal time so open browser tabs do not delay shutdown. If all requests drain and cleanup succeeds before `http.timeouts.drain` (default 5000 ms), the process exits with code 0. If the deadline expires, Bascik force-destroys remaining sockets and sessions and exits with code 1.

## E2E Server Testing

Server behavior is validated through Playwright E2E suites across five environment configurations (the `pkg/e2e/` configs, plus the adapter's own):

- `playwright.dev.config.ts`: Dev server (`bascik`) live reload, watchers, and boot page.
- `playwright.server.config.ts`: Production server (`bascik --server`) over HTTP/1.1.
- `playwright.server-http2.config.ts`: Production server over encrypted HTTP/2 (HTTPS).
- `playwright.config.ts`: Static build output serving.
- `adapters/cloudflare/e2e/playwright.config.ts`: The emitted Cloudflare Pages bundle running in local workerd (Miniflare) with the asset layer in front, including a paint-order test with JavaScript disabled.

The exec lifecycle has its own lanes (`playwright.dev-exec.config.ts`, `playwright.dev-exec-gated.config.ts`, `playwright.exec-build.config.ts`, `playwright.exec-policy.config.ts`).

Request-level parity between the Node server and the Worker is covered by `adapters/cloudflare/src/serverless-parity.integration.test.ts`, which serves one build both ways and compares pages, streams, APIs, methods, cookies, errors, and source leakage. Deliberate platform differences are enumerated in that test rather than excluded silently.
