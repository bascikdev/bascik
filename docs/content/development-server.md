# Development Server

Bascik includes a built-in local development server with file watching, incremental re-transpilation, Server-Sent Events (SSE) live reload, and an interactive browser error overlay.

## Starting the Dev Server

Run `bascik` or `npm run dev` in your project root:

```sh
# Start development server
npx bascik
# or if configured in package.json
npm run dev
```

When started, Bascik:

1. Loads your project configuration from `bascik.config.ts`.
2. Cleans the output directory (`dist/`) to remove stale artifacts.
3. Starts filesystem watchers across pages, components, the import root, API routes, and custom `pipeline.watchPaths`. Every watcher finishes its first scan before the next step, so an edit made while the site compiles is not lost: it is applied by one more rebuild when the first compile ends.
4. Transpiles all pages and components into memory and disk. Pages open in your browser compile first, then the home page, then the rest (see [Compile Order](#compile-order)).
5. Starts an HTTP development server with live reload on port 8080.

With the default `http.hostname: "localhost"`, Bascik listens on both loopback addresses, `127.0.0.1` and `[::1]`, so either URL works, and a port already taken on either one counts as in use.

`Server running at` (or `All tasks completed`, when the URL is pinned to the top of the terminal) is printed only once every watcher has finished its first scan, so a file written at that moment, by you or by a tool, is always picked up.

This is the real output of a new project, recorded from the starter site on one machine. Startup takes a fraction of a second, and saving a page afterward rebuilds only that page:

![A terminal running bascik. The line Server running at localhost:8080 stays pinned to the top row while the output below it lists four pages transpiled in under a quarter of a second. After a file is saved, the server reports a rebuild of only pages/index.html in a few milliseconds](/assets/demos/dev-terminal@2x.webp)

## Compile Order

On a large site, the page you are looking at should not wait for the whole site to compile.

Whenever the dev server compiles many pages at once, at startup and after a change to a shared component or stylesheet, it works through them in this order:

1. **Pages open in a browser tab.** Each tab's live-reload connection tells the server which page it shows. These pages compile first and reload as soon as they are ready. (With a watched `pipeline.exec` entry, an edit's reloads wait for that cycle's `post` scripts; see [Exec Scripts](/exec-scripts).)
2. **The home page (`/`).** It is the page most often opened next, so it compiles right after the open pages. Other directory indexes such as `blog/index.html` are ordinary pages.
3. **Every other page,** in file order.

The order is checked again each time a page finishes, not once at the start. A tab that connects after compilation began, such as a tab reconnecting after you restarted the server, moves its page to the front of the pages that have not started yet.

### During the First Compile

While the first compile is still running, the browser shows a short startup page and reloads into your page the moment that page is in memory, before the rest of the site and any `post` scripts finish.

Once they finish, the page reloads one more time so it picks up anything the `post` scripts produced.

> **Build order.** `bascik --build` does not reorder pages.

## Linked Static Assets

For projects with many large static assets, enable development-only asset links instead of copies:

```ts
export default defineConfig({
  assets: {
    symlink: true,
  },
});
```

- **Linked:** unchanged page assets such as images, SVGs, PDFs, fonts, media, JSON, and XML. Bascik links them into `dist/`, then reports `linked:` in the console.
- **Copied:** files Bascik transforms, including configured CSS, JavaScript, and web manifest output, continue to be copied.
- **Production builds** always emit regular files, never symlinks.

> **Windows.** If a Windows environment does not allow symlink creation, Bascik warns once and falls back to copying. Enable Windows Developer Mode or grant symlink permission to use linked assets there.

## CLI Flags

| Flag                     | Description                                                     | Default                              |
| :----------------------- | :-------------------------------------------------------------- | :----------------------------------- |
| `--port <number>`        | Port to listen on                                               | `8080`                               |
| `--host <name>`          | Interface to bind                                               | `localhost`                          |
| `--allowed-hosts <list>` | Hosts to answer, comma-separated (replaces `http.allowedHosts`) | local names and IP addresses         |
| `--config <path>`        | Path to explicit config file                                    | `bascik.config.js`, `.mjs`, or `.ts` |
| `--env-file <path>`      | Custom environment file path                                    | `./.env`                             |
| `--site-url <url>`       | Override canonical site URL                                     | `process.env.BASCIK_SITE_URL`        |

```sh
# Start dev server on custom port
bascik --port 3000
```

## Live Reload via Server-Sent Events (SSE)

Bascik injects a lightweight, zero-dependency SSE client into HTML pages served during development.

- When an HTML, CSS, or JavaScript file is saved, Bascik re-transpiles only affected pages and notifies connected browsers via an SSE event stream (`/bascik-live-reload`).
- Browsers reload seamlessly without requiring browser extensions or external polling tools.
- A page still loading when a file changed reloads too: it reloads when the server holds a newer version of it, or when a static file (a stylesheet, script or image under the pages folder) changed after it began loading.
- Your own `404.html` or `500.html`, shown for a missing or failed page, reloads when you edit it and when you mend the page. An edit to a component both use can load it twice.
- Live reload scripts are completely stripped from production builds (`bascik --build`).

Here it is on a new project. The first edit changes a page. The second changes the `feature-card` component, and every card on the page updates because they all use it:

![An editor above a browser. A heading edited in the editor and saved changes in the browser. A border color edited in a component and saved changes on every card](/assets/demos/live-reload-stacked@2x.webp)

## Browser Error Overlay

The browser gives a build error 150 ms before opening the overlay. A reload during that time cancels it, so you can fix a short-lived error without seeing it flash on the page. The terminal and event stream still report the failure immediately.

- **Source Line Remapping:** Displays the original HTML template file, line number, and column.
- **Detailed Stack Traces:** Strips internal V8 and Node runtime frames to highlight your authored code.
- **Auto-Dismiss on Fix:** As soon as you correct the error and save the file, the dev server re-transpiles the page and dismisses the overlay instantly.
- **Errors at Startup:** If a component fails to compile when the dev server starts, the server keeps running and the error overlay names the file and line; save a fix and the page loads.
- **Keyboard and Screen Readers:** The overlay is a modal alert dialog named "Bascik Build Error". It moves focus to its Dismiss button, Escape closes it, and focus returns to where it was. The next error opens it again. While the connection is down, the reconnect banner is a polite status message, so screen readers announce it without moving focus.

A typo in a build script raises a `ReferenceError`; saving the fix dismisses the overlay:

![An editor above a browser. A typo in a build script, String changed to Strin, is saved and the browser shows a Bascik Build Error overlay naming the file and the ReferenceError. Restoring the letter and saving dismisses the overlay](/assets/demos/error-overlay@2x.webp)

## Automatic Watching & Invalidation

When you save a file, Bascik checks its size and modification time again and starts work immediately if they match and the file has content. It gives an empty file or a write still in progress up to 320 ms. A replacement within 100 ms of deletion counts as a change.

Nearby saves share a rebuild. The first save can start a build right away. Later saves gather for at most 150 ms and wait for any running build to finish. When you edit a component, its style and its script together, Bascik builds each affected page once per batch.

If a tool pauses between writes, a nonempty part of a page can look complete and reach the browser. To keep intermediate versions out of the browser, write a temporary file outside the watched folders and rename it into place.

The development server watches:

- **`src/pages/`:** Adding or editing pages immediately creates or updates the corresponding route.
- **`src/components/` (and all `directory.components` roots):** Editing a component automatically re-transpiles every page that uses that component tag. Fixing a component that broke a page (a cycle or a throwing build script) rebuilds that page without restarting the dev server.
- **`src/` (or `scripts.importRoot`):** Only request-time modules are reloaded from here. See [Shared Helpers in the Import Root](#shared-helpers-in-the-import-root) below.
- **`pipeline.watchPaths`:** Custom content directories or JSON data files trigger re-compilation according to your configured globs.
- **The root config file (`bascik.config.js`, `.mjs`, or `.ts`):** An edit is not applied. The server prints `[bascik] Config file changed: <path>. Restart the server to apply configuration changes.` and keeps running with the configuration it booted with. See [My config changes have no effect](/testing/troubleshooting#my-config-changes-have-no-effect).

### Shared Helpers in the Import Root

When an edited helper in the import root takes effect depends on who imports it:

- **Imported by a build script:** its pages re-render only when its folder is in `pipeline.watchPaths` (or inside `directory.pages` or `directory.components`); then the edit invalidates dependent build script caches and re-renders the affected pages.
- **Imported at request time by a `src=` server script or API route, at any depth:** it is reloaded on the next request together with every module that imports it; no restart and no edit to the importing file is needed.
- **Imported by an inline `data-bascik-server` script:** it is picked up when its page recompiles (or after a restart), because the inline module is a `data:` URL the module graph cannot record an importer edge for.

## Machine-Readable Events

An editor or tool that drives the dev server can follow what it does: when it is ready, which files a save rebuilt, how long each script took, and what failed. It gets the same events two ways:

- **A file or stdout:** `bascik --events .bascik/events.ndjson` appends one JSON object per line, and `--events -` writes them to stdout. `bascik --build --events ...` reports a build the same way. The flag's rules are in [CLI](/cli#machine-readable-events-events).
- **Server-sent events:** `GET /__bascik/events` streams each event as `data: <json>`, with or without `--events`. A new connection first gets the `hello` event, then the latest `ready` event (kept even after newer events pushed it out), then the most recent 500 events, oldest first, so a tool that connects late still sees where the site is served and the latest failures. Then it gets each new event as it happens.
- **No event twice:** every SSE event but `hello` has an `id:` (`<run>-<number>`). A client that reconnects with the last id it saw in `Last-Event-ID`, as a browser's `EventSource` does by itself, gets only newer events. The run part changes each time the dev server starts, so an id from before a restart replays everything kept.

```sh
curl -N http://localhost:8080/__bascik/events
```

Every event has `kind` and `time` (an ISO 8601 timestamp). The kinds:

| `kind`    | Fields                                                          | When                                                                                                                                                                |
| --------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`   | `version`, `bascik`, `mode`                                     | First, on every run and every connection. `version` is the event format's version (now `1`), `bascik` the installed Bascik version, `mode` `"dev"` or `"build"`     |
| `ready`   | `url`                                                           | The dev server has compiled the site and serves it at `url`, the port it really bound (Bascik moves to a free port when the configured one is taken)                |
| `rebuild` | `files`, `ms`, `waitMs`, and `more` when the list was shortened | The work a change started has ended, failed or not. `files` are the changed files, relative to the project folder; `more` counts the files left out of a long list  |
| `script`  | `type`, `file`, `ms`, `ok`                                      | A script ran. `type` is `build`, `build-once`, `routes`, `server` or `stream`; `ok` is `false` when it threw or timed out                                           |
| `error`   | `code`, `message`, and `file`, `line` and `column` when known   | Something failed. `code` is one of `build-script`, `routes-script`, `server-script`, `component-syntax`, `component-css-syntax`, `page`, `exec`, `watch` or `other` |
| `exec`    | `name`, `ms`, `exitCode`                                        | A `pipeline.exec` script ended. `exitCode` is `null` when it could not start or was stopped for running too long                                                    |
| `done`    | `ok`, `ms`                                                      | `bascik --build` only, last: the build ended, and `ok` says whether it succeeded                                                                                    |

Branch on `kind` and `code`; `message` is for people and its wording may change. A field may be added to an event in a later release without a new `version`; a changed or removed field gets a new `version`. In dev, an `error` event goes out for every failure the [browser error overlay](#browser-error-overlay) shows, and for a failure that stops the server from starting, including a `pipeline.exec` script that fails before the server starts. A server or stream script that fails while answering a request sends an `error` event with code `server-script`, at the line in your file the failure names, besides its `script` event with `ok: false`. `bascik --build` sends an `error` event for each failure that ends the build, and with `pipeline.onExecError: "warn"` also for each exec script failure it carries on past.

For a rebuild, `ms` measures the work. Add `waitMs` for the time from the first watcher notification through the end of the work. That wait includes file checks, gathering and time behind another build. It cannot include time before the watcher reported the change or the browser reload. Older versions omit `waitMs`.

A `rebuild` event says the work a change started has ended, not whether it succeeded. Its `error` events are sent before it, and they may name another file than the one changed: a component save can break the pages that use it. No event says that an earlier failure is fixed, so do not infer it from a quiet `rebuild`. In a build, `done` says how it ended.

A change made while the dev server starts is applied by the one rebuild after the first compile, so its `rebuild` event comes when that rebuild ends, after the first compile, not when the change was seen.

What is left out, and why:

- **API routes** (`src/api/`) send no `script` events.
- **A build script whose result came from the cache** did not run, so it sends no `script` event.

Limits:

- An event takes at most **2 KiB** of JSON. A longer one is shortened: a long `message`, `file`, `url` or `name` is cut and ends in `… (truncated)`, and a long `files` list keeps its first entries.
- The server keeps the most recent **500 events** for new connections; older ones are dropped.
- At most **20 connections** at once. One more gets `503`.
- A connection that stops reading is closed once more than **1 MiB** of new events waits for it, beyond what its replay left waiting (at most about 1 MB), so a stuck tool cannot hold the server's memory. Reconnect with `Last-Event-ID` to get what it missed, while the server still keeps it.
- The endpoint answers only on the dev server and only to the hosts the dev server accepts. `bascik --server` answers `404`.

## Route Graph Endpoint

`GET /__bascik/graph.json` answers with the project's route graph: every page and its URL, the pages each `[slug]` template generates, the components each page uses, the API routes, and the `pipeline.exec` scripts. It is the document `bascik --graph --json` prints; its fields are described under [Route graph](/cli#route-graph-with-bascik-graph). A tool driving the dev server can read it after each save instead of compiling the site itself.

```sh
curl http://localhost:3000/__bascik/graph.json
```

- **Current after every save.** The graph is built again for each request (`Cache-Control: no-store`), from the files on disk. A template's pages are the ones its routes script returned when the dev server last expanded it for its newest save, rebuild or delete; the endpoint never runs a script itself. That record is made as the template expands, before its pages compile, so a generated page whose compile fails is still listed (its error is on the overlay). A template added since then has `"status": "pending"` until the dev server has expanded it.
- **Cost.** Each request lists the pages directory, reads every page file (16 at a time), scans each page and component once against the component list the dev server holds, then walks the components each page uses: in the order of pages × components, plus the generated pages. Measured on 1,501 page files, 50 components and a template that generates 3,000 pages (a 690 KB document): 0.11 to 0.31 seconds per request, median 0.18 seconds, over 12 requests with `curl` on an Apple M5 Max with Node 26 while other work ran on the machine.
- **When it answers 503.** While the site first builds, the endpoint answers `503` with `Retry-After: 1`: until each template has run its routes script, the graph would list fewer pages than the site has. If the first build fails, it answers with what it knows. After a component edit that rebuilt no page, the first request loads the component list (and prints its warnings) once; the next requests reuse it. A component list that cannot load (two files for one tag name) is reported in the graph's `errors`, as `bascik --graph` reports it, and is not tried again until a component changes. A pages directory that cannot be read is a `500` with the reason as JSON.
- **Under `base`**, the path is `<base>__bascik/graph.json`, as `/bascik-live-reload` is. It is checked against [`http.allowedHosts`](/configuration#http) like every other dev response.
- **Development only.** `bascik --server` answers `404`, and a [serverless bundle](/cli#serverless-bundles-target) has no such route.

## Information for Editors and Agents

A tool that drives the dev server, such as a visual editor or a coding agent, can ask it to record what it knows about each page in the page itself. Each setting is off by default, applies only to the dev server, and leaves `bascik --build` and `bascik --server` output unchanged:

- [`sourcePositions`](/configuration#sourcepositions): the file, line and column each element was written at.
- [`originMarkers`](/configuration#originmarkers): what produced each element: a component, a slot, or a build, server or stream script, with its file and line. Server and stream script output is marked on each request.
- [`sourceHashes`](/configuration#sourcehashes): the source files a page was compiled from, with the hash of each.
- [`devScripts`](/configuration#devscripts): the tool's own scripts, loaded on every page.

## This Website's Build: A Real-World Example

The figures below describe **this docs website, the one you are reading now**, not a typical project.

- **Median page:** how long one page takes to transpile in a warm production build on one worker without competition from other pages.
- **Dev Markdown edit:** a save of this site's getting-started content through to the updated page on disk, including watching and rebuilding but **not** the browser reload.

Neither figure is the whole-site build time.

A page open in your browser is prioritized when many pages need compiling; a one-page edit needs only its affected page unless shared inputs invalidate more.

The cold/warm charts show the site's full production build (`bascik --build`), not dev-server startup. This large site has many pages, components, and build scripts that render Markdown, generate images, and write the search index.

The Pages phase includes transpiling and scoping each page as well as its build-script work; it is not a component/CSS-only benchmark. The breakdown lists each build phase, and the per-page figures show the spread between a typical page and the slowest one.

The build runs your Node.js build scripts in isolated child processes, a few at a time, and caches each result. The first build pays for every script. After that, only scripts whose inputs changed run again.

The page and component counts are counted live on every build. The timings come from measured builds and name the machine and date they were taken on.

## Next Steps

See [Watch Paths](/watch-paths) to configure custom watch directories, or explore [Production Server](/production-server) to learn about production runtime hosting.
