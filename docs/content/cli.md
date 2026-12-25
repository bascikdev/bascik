# Command Line Interface (CLI)

Bascik features a simple, fast, and highly informative CLI for both development and production building.

## Scaffold a new project

Browse the [Create Bascik template gallery](/templates) to choose a starting point.

```sh
npm create bascik
# or: npm create bascik my-project
# or: npm create bascik my-project -- --adapter cloudflare
```

Scaffolds a complete starter project in a new directory. Prompts for a project name if not passed as an argument.

The name is a folder under the current one (`.`, `..`, absolute paths and spaces are refused), and a folder that already has one of the starter's files, such as `package.json`, is refused before anything is written; use [`bascik init`](#set-up-an-existing-project-with-bascik-init) for an existing project.

Adapters add to the same starter:

- `--adapter cloudflare` adds the [Cloudflare adapter](/deployment/cloudflare), Wrangler, and an edge demo page.
- `--adapter netlify` adds the [Netlify adapter](/deployment/netlify), a `netlify.toml`, and the same demo.

> **npm flags.** The `--adapter` flag goes after `--` because npm keeps flags placed before it for itself.

Creates:

```text
my-project/
  package.json
  vite.config.ts
  .gitignore
  .vscode/
    launch.json
    extensions.json
    settings.json
  AGENTS.md              project brief for coding assistants
  CLAUDE.md              imports AGENTS.md for Claude Code
  .agents/skills/        Bascik agent skills, when you answer Y to the skills question
  .claude/skills/        the same skills for Claude Code
  skills-lock.json       where the skills came from
  e2e/
    playwright.config.ts
    app.spec.ts
  src/
    pages/
      favicon.ico
      assets/
        favicon-32x32.png
        favicon.svg
        apple-touch-icon.png
      css/
        styles.css
      index.html
      about.html
      contact.html
      404.html
    components/
      site-meta/
        site-meta.html
        site-meta.test.ts
      site-header/
        site-header.html
        site-header.test.ts
      site-footer/
        site-footer.html
        site-footer.test.ts
      feature-card/
        feature-card.html
        feature-card.test.ts
      my-counter/
        my-counter.html
        my-counter.test.ts
      contact-form/
        contact-form.html
        contact-form.test.ts
```

Every scaffolded project includes co-located unit tests for its components, Playwright E2E browser tests in `e2e/`, Vitest configuration in `vite.config.ts`, and pre-configured test scripts (`npm test`, `npm run test:watch`, `npm run test:coverage`, and `npm run e2e`).

After scaffolding, the tool prompts you interactively:

```sh
✓ Scaffolded my-project/

Install the Bascik agent skills for coding assistants (Claude Code, Copilot, Cursor, Codex...)? (Y/n)
Install dependencies now? (Y/n)
Start the dev server after install? (Y/n)
```

Select **Y** for all three and you're live at `http://localhost:8080`.

- **Skills:** the first question installs the [agent skills](/agent-skills#new-projects) with the skills CLI; when that fails, such as offline, the project is still created and the command to run later is printed.
- **Install and dev server:** the dev server question is skipped when you decline the install, and the dev server starts only once `npm install` succeeds; otherwise the next steps are printed.

`npm run dev` is the Bascik dev server in every template. The Cloudflare and Netlify templates add `npm run dev:cloudflare` (`http://127.0.0.1:8787`) and `npm run dev:netlify` (`http://127.0.0.1:8888`), which run the same site in the real platform runtime with source watching and browser live reload.

| Flag                | Description                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `-y`, `--yes`       | Answer every question with its default: the default template, no adapter, and yes to the skills, the install and the dev server    |
| `--no-skills`       | Do not install the agent skills                                                                                                    |
| `--no-install`      | Do not run `npm install`, nor start the dev server, which needs it                                                                 |
| `--no-dev`          | Do not start the dev server                                                                                                        |
| `--adapter <name>`  | Add a deploy adapter to the starter: `cloudflare`, `netlify`, or `none` (the default). New in `create-bascik` 1.1.0                |
| `--template <name>` | The kind of site, from the table below. Default: `default`. `cloudflare` and `netlify` still work and mean the same as `--adapter` |

| Template    | What you get                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `default`   | A small multi-page site: home, about, contact, and a 404 page. Alias: `static`                                                                                   |
| `blog`      | A blog: Markdown posts in `content/posts/`, a post list, tag pages, an Atom feed, SEO tags for every post, an about page, and a 404 page                         |
| `docs`      | A documentation site: one page per Markdown file in `content/docs/`, sidebar navigation, an on-page table of contents, and previous and next links               |
| `landing`   | A product landing page: hero, features, steps, testimonials, pricing, FAQ, and a sign-up form. With an adapter, the form posts to an API route that validates it |
| `portfolio` | A creator portfolio: featured work, a project index, a page per Markdown entry in `content/projects/`, about, contact, and a 404 page                            |
| `corporate` | A company site: services, about, careers, news, and contact pages                                                                                                |
| `shop`      | A shop: a product catalog, product pages, a cart, and a demo checkout                                                                                            |
| `reports`   | A reporting site: SQLite/D1 data, SVG charts, CSV downloads, and print styles; Netlify renders at build time                                                     |
| `dashboard` | A dashboard: stat tiles, SVG charts, a sortable data table, and a settings page. Built as static pages, with one tile rendered per request where a server runs   |

Any template takes any adapter: `npm create bascik my-site -- --template default --adapter netlify`.

- A `--no-*` flag wins over `-y` and skips its question.
- An unknown flag, such as `--no-skill`, is refused with the flag it most likely meant.
- Without a terminal, such as in CI, answers piped to the command are used in order, and every question after the input ends takes its default.

## Set up an existing project with `bascik init`

```sh
bascik init
bascik init -y           # install the agent skills without asking
bascik init --no-skills  # skip the agent skills
```

`bascik init` adds what Bascik needs to the folder it runs in. It adds to files you already have and never replaces them:

- creates `src/pages/index.html` and `src/components/`
- adds `node_modules/`, `dist/`, `node_modules/.cache/bascik/`, and the generated TLS files `bascik-privkey.pem` and `bascik-cert.pem` to `.gitignore`, keeping the file's line endings
- adds `"type": "module"`, the `dev` and `build` scripts, and the `@bascik/bascik` dependency to `package.json`; the dependency is a caret range on the running version (such as `^1.3.0`) and is skipped when `dependencies` or `devDependencies` already lists it
- sets up VS Code and writes the `AGENTS.md` and `CLAUDE.md` [project brief](/agent-skills#project-brief)
- asks whether to install the [agent skills](/agent-skills#new-projects) at the installed Bascik version

Bascik config files use ESM syntax, so `init` needs `"type": "module"`. `npm init -y` writes `"type": "commonjs"` since npm 11.

When the project has no `.js` or `.ts` file outside `node_modules`, as right after `npm init -y`, `init` changes it to `"module"`, which cannot break anything (a `.cjs` file is CommonJS under either setting, so it does not count).

A project with such a file may rely on CommonJS, so `init` stops before it writes anything and names one of the files.

Run Bascik from the project's own install (`npm run dev`, `npx bascik`).

> **Global installs.** A global install (`npm install -g @bascik/bascik`) can run `bascik init`, but the project still needs `@bascik/bascik` in its own `node_modules`: `init` adds it to `package.json`, and Node resolves `import { defineConfig } from "@bascik/bascik"` in `bascik.config.ts` from the project folder, never from the global copy.

## CLI reference

```sh
bascik           # dev: transpile, start plaintext HTTP dev server, watch
bascik --target cloudflare # dev: workerd via Wrangler, watch, browser live reload (port 8787)
bascik --target netlify    # dev: Netlify Dev, watch, browser live reload (port 8888)
bascik --build   # production: transpile to dist/ only
bascik --server  # production server: serve a pre-built dist/ over HTTP/1.1
                 # (HTTP/2 when http.tls.enabled is set)
bascik --check   # static analysis: validate pages, components, and config without building
bascik --graph --json # print the route graph: pages, generated pages, components, API routes
bascik add <pkg> # copy components from an installed npm package into src/components/
```

| Flag                     | Description                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--log [path]`           | Also write build output to a log file. Only valid with `--build`. Default: `.bascik/build.log`                                                                                                                                                                                                                                                                |
| `--only <glob>`          | Only transpile pages matching the glob pattern (relative to `directory.pages`). Repeatable. Only valid with `--build`                                                                                                                                                                                                                                         |
| `--target <name>`        | With `--build`, emit a serverless deployment bundle under `dist/.bascik/<name>/`; accepts an official name (`cloudflare`, `cloudflare-workers`, `cloudflare-pages`, `netlify`), an adapter package (`@acme/adapter-foo`), or a local path. Without `--build`, `cloudflare` and `netlify` start watched platform development. Cannot be combined with `--only` |
| `--fix`                  | Apply deterministic fixes during `--check` (for example, a missing `data-bascik-prop-` prefix), then report the findings that remain                                                                                                                                                                                                                          |
| `--typescript`           | Also report TypeScript errors in `type="text/typescript"` scripts during `--check`, with the project's own `typescript` (5 or 6), else one the language server can resolve                                                                                                                                                                                    |
| `--strict`               | Treat warnings as errors during `--check` (exits with code 1 if warnings are found)                                                                                                                                                                                                                                                                           |
| `--graph`                | Print the [route graph](#route-graph-with-bascik-graph) as one JSON document and exit. Needs `--json`; cannot be combined with `--build`, `--server`, `--check`, `--port` or `--host`                                                                                                                                                                         |
| `--json`                 | Emit findings as a structured JSON document during `--check`, or the route graph with `--graph`                                                                                                                                                                                                                                                               |
| `--force`                | Overwrite locally modified components during `bascik add`                                                                                                                                                                                                                                                                                                     |
| `--yes`, `-y`            | Skip interactive confirmation during `bascik add`, and install the agent skills without asking during `bascik init`                                                                                                                                                                                                                                           |
| `--no-skills`            | Do not ask about or install the agent skills during `bascik init`                                                                                                                                                                                                                                                                                             |
| `--dry-run`              | List what `bascik add` would do without writing files to disk                                                                                                                                                                                                                                                                                                 |
| `--events <path\|->`     | Append machine-readable events, one JSON object per line, to a file, or to stdout with `-`. Valid for the dev server and `--build`. The same as `BASCIK_EVENTS=<path\|->`. See [Machine-readable events](#machine-readable-events-events)                                                                                                                     |
| `--port <n>`             | Override the server port (overrides `BASCIK_SERVER_PORT` and `http.port`); also sets the public adapter development proxy port                                                                                                                                                                                                                                |
| `--host <name>`          | Override the server hostname (overrides `BASCIK_SERVER_HOST` and `http.hostname`); also sets the public adapter development proxy hostname                                                                                                                                                                                                                    |
| `--allowed-hosts <list>` | Answer only these hosts, comma-separated, such as `local,preview.example.com`, for the dev server or `--server`. Replaces [`http.allowedHosts`](/configuration#http) for this run and overrides `BASCIK_ALLOWED_HOSTS`; an invalid entry is an error                                                                                                          |
| `--log-level <level>`    | Override `logging.level`: `silent`, `error`, `warn`, `info`, or `debug` (overrides `BASCIK_LOG_LEVEL`)                                                                                                                                                                                                                                                        |
| `--quiet`, `-q`          | The same as `--log-level warn`: hide the per-page, copy, request, and script progress lines. The server address and the transpile summary still print. Cannot be combined with `--log-level`                                                                                                                                                                  |
| `--no-pin`               | Do not pin the server address to the top row of the terminal. Only valid for the dev server. The same as `BASCIK_PIN_SERVER_URL=0`                                                                                                                                                                                                                            |
| `--site-url <url>`       | Set the site URL for this run (overrides `BASCIK_SITE_URL` and `.env`)                                                                                                                                                                                                                                                                                        |
| `--env-file <path>`      | Load env vars from a file (repeatable; later files win)                                                                                                                                                                                                                                                                                                       |
| `--config <path>`        | Load the config from a specific file instead of `./bascik.config.js`, `.mjs`, or `.ts`                                                                                                                                                                                                                                                                        |
| `-h`, `--help`           | Show the help text                                                                                                                                                                                                                                                                                                                                            |
| `-v`, `--version`        | Show the installed Bascik version                                                                                                                                                                                                                                                                                                                             |

Every value-taking flag accepts both forms:

```sh
bascik --build --port 4321
bascik --build --port=4321
```

Rules the parser enforces:

- `--build` and `--server` cannot be combined. Run the build first, then serve the output.
- Unknown flags are rejected, as are positional arguments other than `init` and `add`. `bascik build` (no dashes) is an error with a `Did you mean "--build"?` suggestion, not a silent dev server. Position does not matter: `bascik --quite --check` is refused with `Did you mean "--quiet"?` too.
- A Node option written before the first Bascik flag, such as `bascik --max-old-space-size=4096 --build`, does nothing, because Node reads its own options before the script name. Bascik runs the command and prints a warning that names the option and says to pass it with `NODE_OPTIONS="--max-old-space-size=4096" bascik --build`.
- `--host` takes a hostname like `localhost` or `0.0.0.0`, or a bare IPv6 address such as `::1` or `fe80::1%en0`, by the same rule as `http.hostname`; a URL such as `http://0.0.0.0`, a host with a port, or a bracketed `[::1]` is an error.
- A flag that takes a value requires one (`--config` with no path is an error); a flag that takes none rejects one (`--build=yes` is an error).
- Repeating a boolean flag is a no-op. For value flags the last occurrence wins; `--env-file` appends.
- A flag always beats the matching environment variable, which beats the config file. See [Configuration](/configuration#configuration-precedence) for the full precedence chain.

Unrecognized flags that appear before the first Bascik flag are treated as Node.js runtime flags and ignored, so profilers and wrappers (`0x`, `clinic`, `--inspect`) never break the CLI.

### Watched platform development

`bascik --target cloudflare` and `bascik --target netlify` perform full production adapter builds, start Wrangler or Netlify Dev, and serve the platform runtime through a local HTTP proxy. Source changes rebuild the bundle and reload connected browsers.

Use `--port` and `--host` to change the public address; defaults are `http://127.0.0.1:8787` for Cloudflare and `http://127.0.0.1:8888` for Netlify. `BASCIK_SERVER_HOST` can also set the proxy hostname; `BASCIK_SERVER_PORT` and `http.port` do not set its port.

- The proxy is HTTP only, even when the Node server's TLS setting is enabled.
- Requests may receive 503 while rebuilding or after a failed build; the watcher remains alive and retries after the next edit.
- Live reload is injected by the local proxy, not included in production artifacts.

Bare `bascik` remains the Node development server. `bascik --build --target ...` still builds once without a development proxy; the generated templates' `preview`, `build`, and `deploy` scripts remain production workflows. See [Cloudflare](/deployment/cloudflare#develop-locally) and [Netlify](/deployment/netlify#develop-locally) for setup.

## Adding components with `bascik add`

`bascik add` copies components from an installed npm package directly into `src/components/`:

```sh
# Copy all components from a package
bascik add @acme/ui

# Copy a single component
bascik add @acme/ui/card

# Copy only the components in one folder of the package
bascik add @acme/ui/forms

# Preview what would be copied without writing files
bascik add @acme/ui --dry-run

# Overwrite locally modified components
bascik add @acme/ui --force
```

A target after the package name is a component (`card`, matched by its tag name or its path in the package) or a folder (`forms`), which copies every file below that folder and nothing else. See [Sharing Components](/how-to/sharing-components).

The package is looked up the way Node resolves a dependency: `node_modules/<package>` in the project folder, then in each parent folder, so a package a workspace hoisted to the repository root is found from a site in `packages/site`. The package's `exports` map does not need to list `package.json`.

### The `bascik-lock.json` lockfile

`bascik add` maintains a `bascik-lock.json` file in your project root. Unlike build artifacts in `.bascik/dist/`, `bascik-lock.json` is committed project state that tracks:

- Installed component packages and versions
- The list of copied files
- Per-file SHA-256 content hashes

When re-running `bascik add`:

- Unmodified files are updated cleanly to newer package versions.
- If a copied file was customized locally, `bascik add` detects the content hash mismatch and refuses to overwrite it without `--force`.

> **Broken lockfile.** If `bascik-lock.json` exists but is not valid JSON (for example, after a merge left conflict markers in it), `bascik add` stops before copying anything and names the file. It does not replace the file, because that would drop the records of every other package. Fix the file or delete it to start over.

## Environment files and the site URL

Bascik loads `./.env` automatically when it exists and skips it silently when it does not. Pass `--env-file <path>` to load additional or alternative files:

```sh
bascik --build --env-file .env.staging
bascik --build --env-file .env.base --env-file .env.staging  # later files win
```

Node itself checks `--env-file` before Bascik starts, so a missing file stops the command with `node: <file>: not found` (exit code 9); use `--env-file-if-exists` for an optional file.

An explicitly passed `--env-file` that does not exist is an error, mirroring Node's own `--env-file` versus `--env-file-if-exists` distinction. A real environment variable always beats a value from any file.

Env files often hold secrets, so keep them out of git. A project made with `npm create bascik` already ignores `.env` and `.env.*` in its `.gitignore`, except `.env.example`.

The site URL (used for `sitemap.xml`, `robots.txt`, and `BASCIK_SITE_URL` in build scripts) follows the precedence chain:

```text
--site-url flag  >  BASCIK_SITE_URL env var  >  .env file
```

See [Configuration](/configuration#configuration-precedence) for details.

## Build logs

Use `--log` when you want a captured copy of the build output for debugging or CI investigation. The default path is `.bascik/build.log`, and you can override it with any custom path:

```sh
bascik --build --log
bascik --build --log ./logs/build.log
```

`--log` is only valid together with `--build`; passing it to the dev server or `--server` is an error.

The terminal output still stays as the primary log, and the file is an optional diagnostic artifact. If you do not pass `--log`, Bascik does not create a build log file. The log file never contains color codes.

### Terminal colors

Build and dev output is colored when the terminal supports it: green for finished work, yellow for warnings, red for errors, and dim for labels and timings.

Piped output and CI logs without a terminal stay plain. Set `NO_COLOR=1` to turn color off, or `FORCE_COLOR=1` to keep it when output is piped.

## Machine-readable events (`--events`)

An editor, a CI step, or any tool that drives Bascik can follow what it does without reading the terminal. `--events` appends one JSON object per line (NDJSON) to a file:

```sh
bascik --events .bascik/events.ndjson
bascik --build --events .bascik/events.ndjson
bascik --build --events - | my-tool   # events on stdout
```

With `-`, stdout carries only events and everything Bascik prints for people goes to stderr, including the output of `pipeline.exec` scripts, so the stream stays valid. The server address is not pinned to the terminal then, and that output is colored only when stdout is a terminal too, which a pipe is not: set `FORCE_COLOR=1` to keep color on stderr. `BASCIK_EVENTS=<path|->` does the same as the flag, and the flag wins when both are set.

Rules:

- **Dev server and `--build` only.** `--events` with `--server`, `--check`, `--graph`, `bascik add`, or adapter development (`--target` without `--build`) is an error. `bascik --server` and adapter development ignore a `BASCIK_EVENTS` in their environment with a warning; the other commands do not read it.
- **The file is appended to.** Each run starts with a `hello` line, so one file can hold several runs, and a missing folder is created, as for `--log`. A `--build` run ends with a `done` line that says whether the build succeeded.
- **A path that cannot be opened stops the command before any work**, with a message that names the problem, such as a path that is a folder or a folder that cannot be created because a file is in the way.
- **A write that fails later** (a full disk, a closed pipe) prints one warning, stops writing events, and lets the build or the dev server carry on. Events are written synchronously, so none is lost when the process exits. A reader of `-` that stops reading without closing the pipe holds Bascik up for about one second, once; that write then counts as failed.
- `pipeline.exec` scripts and build scripts do not inherit `BASCIK_EVENTS`, so a script that runs Bascik again does not write into the same stream.

The dev server also serves the same events to a browser or tool at `GET /__bascik/events`, with or without `--events`. Every event, its fields, and that endpoint are described in [Development Server](/development-server#machine-readable-events).

## Targeted builds (`--only`)

Use `--only <glob>` to selectively rebuild a subset of pages without compiling the entire site:

```sh
bascik --build --only "blog/**"
bascik --build --only "blog/**" --only "about.html"
bascik --build --only="internals/*"
```

Important rules for targeted builds:

- The glob is matched relative to `directory.pages`: `internals/*` builds `src/pages/internals/*.html`. A glob that starts with the pages folder itself (`src/pages/internals/*`) matches nothing, and the error names the glob to use instead.
- Multiple `--only` flags union together.
- `--only` is only valid with `--build`. Passing `--only` without `--build` is an error.
- A glob that matches zero pages produces an error. Pages named in [`pages.excludeFromBuild`](/configuration#pagesexcludefrombuild) never match.
- **The output directory is not cleaned:** existing pages in `dist/` are preserved so a targeted build does not destroy the rest of your site.
- **Pages only:** `--only` scopes page transpilation, not static assets. Static assets are still copied and verified.
- **Production base:** targeted builds require an existing successful full production build. Run `bascik --build` before the first targeted build.
- **Sitemap and robots:** `sitemap.xml` and `robots.txt` generation is skipped with a warning during targeted builds to prevent delisting pages that were not rebuilt. Run a full `bascik --build` to regenerate whole-site sitemaps.
- **Owned artifact transactions:** `manifest.json`, `csp-hashes.json`, and `server-scripts.json` are reconciled from a durable source-to-output ownership inventory (`.bascik/dist/ownership.json`). See [How Targeted Builds Update the Manifests](#how-targeted-builds-update-the-manifests) below.

### How Targeted Builds Update the Manifests

- **Pages you rebuild** are exactly replaced.
- **Pages you do not rebuild** are retained untouched (for example, an untouched page's server script keeps resolving).
- **Outputs a rebuilt page no longer produces** (such as a removed dynamic route) are pruned.

All of this happens in one staged transaction, so a failed targeted build never corrupts the previous valid artifact set.

Rebuilt-only pruning means a source page deleted without a later targeted build is pruned by a full build.

## Serverless bundles (`--target`)

Use `--target <name>` to emit a deployment bundle for a serverless host in addition to the normal static output:

```sh
bascik --build --target cloudflare-pages
bascik --build --target cloudflare-workers
bascik --build --target netlify
```

`--target <name>` accepts:

- an official target name,
- an installed adapter package, or
- a local file path: an absolute path, or one starting with `./` or `../` (on Windows also `.\` or `..\`, as PowerShell completes it).

Anything else is read as a package name.

The target is checked before anything is transpiled: a typo of an official target, such as `cloudfare`, fails with `Did you mean --target cloudflare?`, and a missing local adapter file fails with `adapter file not found at <path>`.

The default `dist/` is unchanged. The bundle lands in `dist/.bascik/<name>/` with a `public/` upload tree, the compiled request-time code, and a `build-info.json` describing the release.

> **One release.** It is rejected together with `--only`, because a deployment bundle must describe one complete release.

See the [Cloudflare Adapter](/deployment/cloudflare) and [Netlify Adapter](/deployment/netlify) guides for the full workflows.

## Starting the dev server

When you run `bascik`, Bascik transpiles your pages, starts the built-in HTTP server, and begins watching for changes.

By default, it runs over unencrypted plaintext HTTP on port `8080` for zero-friction setup.

Typical output:

```terminal
transpiled: pages/getting-started.html in 0.4ms
transpiled: pages/index.html in 0.6ms
transpiled: pages/about.html in 0.3ms

✓ 3 pages transpiled in 45ms
Server running at http://localhost:8080
```

If port `8080` is already in use, Bascik automatically tries the next available port:

```terminal
Port 8080 is in use, trying 8081…
Server running at http://localhost:8081
```

The dev server answers:

- local names (`localhost`, `127.0.0.1`, `[::1]`),
- any IP address, such as `http://192.168.1.20:8080` from a phone on your network, and
- the machine's own name.

A request for another name, such as a tunnel's, gets `403 Forbidden`, and the terminal names the host with the config that allows it.

To allow it, add it to [`http.allowedHosts`](/configuration#http), or set `allowedHosts: "*"` to answer any host.

To allow a name for one run without editing the config, pass `--allowed-hosts local,my-app.ngrok.app` or set `BASCIK_ALLOWED_HOSTS`; the list replaces the configured one, so keep `local` in it.

This stops a web page from reaching your dev server through DNS rebinding.

If you explicitly configure the server to run with TLS (`http.tls.enabled: true` in `bascik.config.ts`), Bascik will serve over HTTPS (default port `8443`) and generate local TLS certificates if needed via `mkcert` or `openssl` fallback.

## Watching for file changes

While the dev server is active, Bascik incrementally updates your build as files are added, updated, or removed.

- **Modifying or adding pages** rebuilds just that page:
  ```terminal
  transpiled: pages/about.html in 0.3ms
  ```
- **Modifying components** rebuilds only the pages that use that component:
  ```terminal
  transpiled: pages/index.html in 0.5ms
  transpiled: pages/about.html in 0.3ms
  ```
- **Open-page prioritization** rebuilds active browser tabs first:
  When a change impacts multiple pages (such as an inlined stylesheet or shared component), Bascik checks active live-reload connections and compiles currently open pages first so your visible browser window refreshes immediately before background pages are processed. The home page compiles next, then the rest. The same order applies when the server starts. See [Compile Order](/development-server#compile-order).
- **Static assets** are copied into `dist/`:
  ```terminal
  copied: pages/css/custom.css
  ```
- **Deleting pages** removes the compiled output:
  ```terminal
  deleted file: pages/old-page.html
  ```

> **Automatic Reconnection on Tab Focus:** If the dev server is restarted while editing code, returning focus to your browser window immediately attempts an instant reconnect and updates the page automatically with zero manual refreshes required.

## Transpilation and build errors

Development and production builds handle page failures differently.

The dev server logs a failed page, finishes booting, and continues serving every page that compiled successfully. Saving a fix retries that page without requiring a server restart.

`bascik --build` treats these as hard errors:

- missing or unreadable configured directories (except a missing default `src/components/`, which means no components)
- a folder inside one, or a component file, stylesheet, or script, that cannot be read (`could not read folder "src/pages/drafts"`, `could not read component file "src/components/book-card.html"`)
- pages without a non-empty `<body>`
- runaway component expansion (a page over the [`components.expansionLimits`](/configuration#componentsexpansionlimits) of 10,000 component instances or 50 Mi characters)
- output directory or file write failures

It checks that it can write the output directory and the private build folder beside it (`.bascik/dist`) before compiling, so a read-only folder stops the build at once with `[bascik] error: cannot write the private build folder ".bascik/dist" (EACCES)`.

Under the default [`scripts.onBuildScriptError: "error"`](/configuration#scripts), the first build-script failure stops the build at once; other page failures are collected and reported together as `Build failed with N page error(s)`, each with its project-relative path.

A build, routes, or server script error prints itself as it happens, so the summary leaves it out and counts it, as in `Build failed with 3 page errors (1 printed above):`. The build then exits nonzero and does not print `Build complete`.

```terminal
Build failed with 2 page errors:
  src/pages/about.html
    validate markup: Page does not contain a non-empty <body> element
  src/pages/blog/post.html
    write output: EACCES: permission denied
```

Unresolved component tags remain transpilation warnings and never fail a build.

`bascik --check` lists them as warnings (exit code 0); pass `--strict` to make them fail, which turns that command into the CI gate for component references.

Tags that belong to a custom element or library can be declared in [`components.external`](/configuration#componentsexternal) so neither the build warning nor `--check` reports them, which is what lets `--check --strict` pass on a site that uses them.

Component transpilation failure:

```terminal
[bascik] Transpilation failed for component <site-nav> during css-scoping in "pages/about.html" at (line 22, column 8)
  Defined in component template: "components/site-nav/site-nav.html"
  Error: ParseError: CSS Selector is invalid or could not be parsed.
```

Build script failure:

```terminal
[bascik] build script error in "src/pages/index.html" at (line 12, column 5):
ReferenceError: marked is not defined
```

Unknown component tag:

```terminal
[bascik] Unresolved component tag in "pages/about.html": <my-mistyped> - no matching component file found. Run `bascik --check` for a full report.
```

## Custom 404 Page

Create a `404.html` file in your pages directory (e.g. `src/pages/404.html`) and the dev server will automatically serve it as a fallback for any non-existent route with a `404` status code.

When you build for production (`bascik --build`), this file is compiled to `dist/404.html`, which is the standard location recognized by most static hosting providers (GitHub Pages, Netlify, Vercel, Cloudflare Pages) to serve custom 404 pages.

## Static analysis with `bascik --check`

Run `bascik --check` from your project root to validate the project without starting the dev server or writing any output files:

```sh
bascik --check
```

`bascik --check` is one command with two halves, and each rule lives in exactly one of them:

- **Project checks** need the whole project: the config, every page and component, the route table. Duplicate routes, unused components, and unmatched tags are examples. `bascik` runs these itself.
- **Per-file checks** need one file: an attribute typo, CSS that cannot be scoped, an API route with no handler. These are the same checks your editor shows as you type, and `bascik --check` runs them through [`@bascik/language-server`](/tools/linter) when it is installed.

Projects created with `npm create bascik` have the language server installed. In a project without it, the project checks still run, and the report says what was skipped:

```terminal
ℹ  per-file checks skipped: install @bascik/language-server to run them (npm install --save-dev @bascik/language-server)
```

The language server also works on its own, with no `bascik` involved, as `npx bascik-language-server --check`.

That is the right tool for a shared component library that has no site of its own. See [Linter](/tools/linter) for what it covers and how to suppress a finding.

Findings are grouped by category with every location listed, brief explanations, and near-match suggestions:

```terminal
bascik --check

Components with no matching file (3)
  These are either typos, or third-party web components. Bascik does not
  transpile them; they are passed through to the browser unchanged.
  Declare intentional ones in components.external to hide them.

  <model-viewer>     src/pages/gallery.html:42
  <ion-icon>         src/components/nav/nav.html:8, src/pages/index.html:14
  <my-crd>           src/pages/about.html:31
                     did you mean <my-card>?

Unused components (1)
  Never written as a tag in a page, a component, a build, server or stream
  script, or a local module one imports. Safe to delete, unless a script
  builds the tag name in code, which this check cannot follow (a note says
  where one does).

  src/components/legacy-banner/legacy-banner.html

Per-file checks (2)
  Reported by @bascik/language-server, the engine the editor uses. Run it on its own
  with `npx bascik-language-server --check`.

  src/components/nav/nav.html:3:12 - warning: (unknown-bascik-attribute) Unknown attribute "data-bascik-slott"…
  src/components/nav/nav.html:9:1 - warning: (component-structure-order) Component template convention: place <script> blocks after HTML markup.

✓ 0 errors, 6 warnings
✓ 31 files checked by @bascik/language-server
```

Project-level findings (missing site URL, config validation, pages directory) cite the config file in use, such as `bascik.config.ts`, or `no bascik.config file, defaults in use` when the project has none.

`dist/` spec violations are reported as `file:line:col`, and the summary reads `1 of 3 dist/ HTML files fail WHATWG spec (parse5)` when any fail. If a failing file contains a tag listed under components with no matching file, the finding says that tag probably caused it.

### Check Reference

`bascik --check` runs the following validations. The first table is the project checks, which `bascik` runs itself. The second is the per-file checks, which come from the language server:

| Check                                                                                                  | Category                       | Severity |
| ------------------------------------------------------------------------------------------------------ | ------------------------------ | -------- |
| Configuration key and value validation                                                                 | `config-validation`            | Error    |
| Missing `BASCIK_SITE_URL` when `generate.sitemap` or `generate.robots` is enabled (the build fails)    | `missing-site-url`             | Warning  |
| Pages directory unreadable or empty                                                                    | `pages-directory`              | Error    |
| Duplicate component tag names                                                                          | `duplicate-component-name`     | Error    |
| Circular component references                                                                          | `circular-component-reference` | Error    |
| Duplicate route resolution from page paths                                                             | `duplicate-route-resolution`   | Error    |
| Multiple API route files resolving to one URL, or ambiguous catch-all pairs                            | `route-collision`              | Error    |
| Malformed or non-final API catch-all (`[...]`, `x[...a]`, `[...a]/b.ts`)                               | `invalid-catch-all`            | Error    |
| Unmatched or misspelled component tag                                                                  | `unmatched-tag`                | Warning  |
| A stylesheet `<link>` to a file `assets.inlineStyles` or `pages.excludeFromBuild` keeps out of `dist/` | `inlined-stylesheet-link`      | Warning  |
| Unused component file                                                                                  | `unused-component`             | Warning  |
| WHATWG HTML5 parse errors in compiled `dist/` HTML files                                               | `dist-html-spec`               | Error    |
| Components a server or stream script cannot return (read from the last build)                          | `request-render-unsupported`   | Warning  |
| Components whose request-time CSS or scripts `csp-hashes.json` cannot cover, with `generate.cspHashes` | `request-render-csp-unstable`  | Warning  |

The per-file checks, from `@bascik/language-server`:

| Check                                                                                               | Rule id                                | Severity                           |
| --------------------------------------------------------------------------------------------------- | -------------------------------------- | ---------------------------------- |
| Unknown `data-bascik-*` attributes                                                                  | `unknown-bascik-attribute`             | Warning                            |
| A script tag with two directives, such as `data-bascik-build` and `data-bascik-server`              | `script-mode-conflict`                 | Error                              |
| A value on `data-bascik-build` or `data-bascik-build-once` (`data-bascik-build="page"`)             | `unknown-directive-value`              | Warning                            |
| A declared component prop passed without the `data-bascik-prop-` prefix (auto-fixable with `--fix`) | `missing-prop-prefix`                  | Warning                            |
| API route file with no recognized method export and no default export                               | `missing-method-handler`               | Error                              |
| Method-like API export with wrong casing (`get`, `Post`)                                            | `invalid-method-case`                  | Warning                            |
| A `_middleware.ts` file in the API folder                                                           | `middleware-unsupported`               | Error                              |
| Component template convention (`<style>` above markup, `<script>` below markup)                     | `component-structure-order`            | Warning                            |
| An inline build, routes, server or stream script with no `export default`                           | `server-script-missing-default-export` | Error                              |
| A server or stream script that imports `@bascik/bascik` other than `@bascik/bascik/html`            | `server-script-bascik-import`          | Error                              |
| An unclosed `{` or a stray `}` in a stylesheet or a `<style>` block                                 | `css-unbalanced-braces`                | Error in a component, else warning |
| CSS or JavaScript in a component that cannot be scoped                                              | `css-*`, `js-*`                        | Error or warning by rule           |

The language server knows more rules than these, such as undeclared props and slots and unsafe patterns in server scripts. They are all reported by `bascik --check` too. See [Linter](/tools/linter) for the full list and how to suppress one by its rule id.

Hints, which are advice for the editor, are not reported by `--check`, so they never fail a CI run.

#### When a Component Counts as Used

A component counts as used when its start tag is written anywhere `bascik --check` reads markup:

- a page or another component
- the body of a build, server or stream script, or the `src=` module of one
- a local module (`./`, `../` or `@/`) any of those import, followed through their own imports

A tag counts whether it sits on one line or its attributes start on the next (`<cta-band` then a line break), the way a browser reads it, and a tag written in a template literal counts too. A tag in a client-side `<script>`, or in a package, does not.

What the check cannot see is a tag name built in code, such as `` `<card-${kind}>` `` or `"<" + tag`: when any script does that, each unused component carries a note that names the file and line, because it may be used there:

```text
Unused components (1)
  ...
  src/components/pick-b/pick-b.html
      may be used: a script builds a tag name in code at src/lib/pick.ts:2, which this check cannot follow
```

The same note is the `note` field of the finding in `--json` output.

Some components are never written as a tag in source at all, because they are written at request time: the catalog a model draws on for generative UI, for example. List their folders in [`components.runtime`](/configuration#componentsruntime) and `--check` leaves them out of "Unused components", so `--check --strict` passes:

```ts
export default defineConfig({
  components: { runtime: ["src/components/catalog"] },
});
```

#### Spec and Configuration Findings

The `dist-html-spec` check requires [parse5](https://parse5.js.org/), the reference WHATWG HTML5 parser, to be installed as a dev dependency.

When parse5 is present, `--check` parses every compiled HTML file in `dist/` and reports any spec violation with a `file:line:col [error-code]` location. When parse5 is not installed, `--check` prints a one-line hint but does not fail:

```sh
npm install --save-dev parse5
```

> **Removed rule.** `missing-required-prop` is intentionally not emitted. The cheap whole-project heuristic (template has a `data-bascik-prop-*` placeholder, no usage appears to supply it) produced noisy false positives across conditional markup and dynamic content injection paths, so it was removed rather than made misleading.

Every configuration validation finding is an error, because each one also stops `bascik` and `bascik --build` at startup: a missing `pipeline.exec[].script`, an unreadable `http.tls.keyFile` or `http.tls.certFile`, and a missing `pipeline.watchPaths[]` or `assets.inlineStyles[]` path alike. A project that passes `bascik --check` starts without a configuration error.

The rest of the check runs with the configuration minus the rejected settings: a mistyped `http.port` leaves `directory.pages` and every other valid setting in place, so pages and components are checked in the folders you configured. A rejected `directory.pages` is reported once, as a configuration error.

Success exits with code `0` when no errors are found.

### Misspelled Component Names

A hyphenated tag in a page or a component with no component file is always reported. Two others are reported only when they are one slip from a component's name, that is one letter added, missing or changed, or two neighbors swapped:

- a tag without a hyphen that is no HTML, SVG or MathML element, such as `<crad>` for `card`
- a hyphenated tag of five characters or more in a build, server or stream script, or a local module one imports

If such a tag is right, list it in [`components.external`](/configuration#componentsexternal).

### Failing CI on warnings with `--strict`

By default, warnings do not fail the command. Pass `--strict` to treat warnings as errors and exit with code 1:

```sh
bascik --check --strict
```

### TypeScript errors with `--typescript`

Pass `--typescript` to also report TypeScript errors in `<script type="text/typescript">` blocks, checked as the [VS Code extension](/tools/vscode-extension#typescript-errors-in-script-tags) checks them: each block in the scope it runs in, browser blocks with the DOM, server-side blocks with Node.js, `@/` resolved against `scripts.importRoot`, and the project's `tsconfig.json` as the base:

```sh
bascik --check --typescript
```

Each error is a per-file finding at its line and column, with TypeScript's error number as its category, such as `TS2322`, and makes the command exit with code 1.

#### Which TypeScript It Uses

TypeScript is not a dependency of Bascik. The check uses:

1. the project's own `typescript` package, or,
2. when the project cannot resolve one, a `typescript` the language server package `@bascik/language-server` can resolve from where it is installed (a pnpm strict layout or a global install, for example).

It must be TypeScript 5 or 6 (`npm install --save-dev typescript@6`). TypeScript 7 publishes no language service for other programs, and TypeScript 4 cannot resolve `.ts` imports as Bascik does, so both are skipped.

Without a usable TypeScript, the report has one line saying why, the rest of the check runs, and the exit code is unchanged.

Without `--typescript`, TypeScript errors are never reported, so an existing project's check does not start failing.

### Auto-fixing with `--fix`

Pass `--fix` to rewrite the findings that have exactly one correct fix, then report what remains.

> **Language server.** Fixes are applied by the language server, so `--fix` needs it installed: without it, `bascik --check --fix` exits with code 1 and changes nothing.

Two rules are fixable:

- `missing-prop-prefix`: a declared prop passed as a plain attribute becomes a `data-bascik-prop-*` attribute.
- `prefer-self-closing-component`: `<my-card></my-card>` becomes `<my-card />` when the component has no slots.

```sh
bascik --check --fix
```

```html
<!-- before -->
<my-card title="Hello"></my-card>
<!-- after -->
<my-card data-bascik-prop-title="Hello"></my-card>
```

`--fix` edits only the tags that `--check` reports. Component-like text inside comments, `<script>`, `<style>`, and `<textarea>` is left alone.

### JSON output with `--json`

Pass `--json` to emit findings using a stable, documented JSON schema for CI/CD status integrations:

```sh
bascik --check --json
```

Schema:

```json
{
  "errors": 0,
  "warnings": 1,
  "pagesChecked": 8,
  "componentsChecked": 12,
  "distHtmlChecked": 8,
  "distHtmlSpecHintNeeded": false,
  "perFileChecked": 31,
  "perFileHintNeeded": false,
  "perFileNotes": [],
  "fixedFiles": [],
  "findings": [
    {
      "category": "unmatched-tag",
      "severity": "warning",
      "message": "<model-viewer>",
      "locations": [
        {
          "filePath": "src/pages/gallery.html",
          "line": 42
        }
      ],
      "suggestion": "my-viewer"
    },
    {
      "category": "unknown-bascik-attribute",
      "severity": "warning",
      "message": "Unknown attribute \"data-bascik-slott\"…",
      "locations": [
        {
          "filePath": "src/components/nav/nav.html",
          "line": 3,
          "column": 12
        }
      ],
      "source": "language-server"
    }
  ]
}
```

The fields:

- `distHtmlChecked` is the number of `dist/` HTML files parse5 validated, or `null` when `dist/` does not exist or parse5 is not installed.
- `distHtmlSpecHintNeeded` is `true` when `dist/` has HTML files but parse5 is absent.
- `perFileChecked` is the number of files the language server checked, or `null` when it is not installed or too old, in which case `perFileHintNeeded` is `true`.
- `perFileNotes` holds one line for each thing the per-file checks could not do, such as `--typescript` without a usable TypeScript.
- `fixedFiles` lists the files `--fix` rewrote.

A finding from the language server has `"source": "language-server"` and a `column`; its `category` is the rule id. An `unused-component` finding has a `note` when a script builds a tag name in code (see [Static analysis](#static-analysis-with-bascik-check) above).

`bascik --check` exits with code `1` when errors are found (or warnings under `--strict`), which makes it suitable for CI:

```sh
bascik --check && bascik --build
```

> **Syntax.** `bascik --check` does **not** validate CSS or JavaScript syntax. Use those tools immediately around it rather than treating them as a separate, later concern:

| Tool                                  | What it catches                                                             | How to use                                                                                                                                                           |
| ------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **VS Code built-in CSS**              | CSS syntax errors in `.css` files                                           | Enabled by default                                                                                                                                                   |
| **[Stylelint](https://stylelint.io)** | CSS syntax errors, invalid properties, custom conventions                   | `npm install -D stylelint && npx stylelint "**/*.css"`                                                                                                               |
| **[parse5](https://parse5.js.org/)**  | WHATWG HTML5 parse errors in compiled `dist/` output                        | `npm install -D parse5` then `bascik --check`                                                                                                                        |
| **[HTMLHint](https://htmlhint.com)**  | HTML structure errors in page and component `.html` files                   | `npm install -D htmlhint && npx htmlhint "src/**/*.html"` (with the [source exceptions](/testing/linting#other-editor-linters))                                      |
| **[Webhint](https://webhint.io)**     | Optional web standards, ARIA accessibility, and cross-browser compatibility | Copy the [optional config](/testing/linting#optional-webhint-configuration), then `npx hint -c .hintrc.dist.json $(find dist -name '*.html')` after `bascik --build` |
| **[ESLint](https://eslint.org)**      | JavaScript syntax and logic errors in `.js` files                           | `npm install -D eslint && npx eslint "src/**/*.js"`                                                                                                                  |

For most teams, the most useful CI command sequence is:

```sh
npx stylelint "src/**/*.css" && bascik --check && bascik --build
```

## Route graph with `bascik --graph`

`bascik --graph --json` prints one JSON document that says what the project is made of: every page and its URL, the pages each `[slug]` template generates, the components each page uses, the API routes, and the `pipeline.exec` scripts. It is for tools that read a site without compiling it, such as an editor, an agent, or a CI script. The dev server serves the same document at [`/__bascik/graph.json`](/development-server#route-graph-endpoint).

```sh
bascik --graph --json > graph.json
```

It compiles no page and writes nothing to the output directory, and it starts no server (so `--port` and `--host` are refused). It does load the config as the dev server does, which runs it, and runs each template's [routes script](/scripts/dynamic-routes) once, one at a time, so a template's pages are the ones `bascik` would serve. A routes script runs as it does in a build: whatever it does (read files, call an API) it does here too, and Bascik writes its prepared module and Node's compile cache under `node_modules/.cache/bascik`. Anything the config or a routes script prints goes to stderr; stdout holds only the document.

### Schema

The document has a `version` field, `1` today. A change that removes or renames a field, or changes what one means, raises it; new fields can appear without a new version.

```json
{
  "version": 1,
  "base": "/",
  "pages": [
    {
      "file": "src/pages/index.html",
      "route": "/",
      "dynamic": false,
      "components": ["book-card", "book-shelf"],
      "error": null
    },
    {
      "file": "src/pages/authors/[slug].html",
      "route": "/authors/[slug]",
      "dynamic": true,
      "components": ["book-card"],
      "error": null,
      "params": ["slug"],
      "status": "ok",
      "instances": [
        { "url": "/authors/ada-reyes", "params": { "slug": "ada-reyes" } },
        { "url": "/authors/ben-okafor", "params": { "slug": "ben-okafor" } }
      ],
      "rejected": [
        "Route item at index 2 contains illegal path traversal characters in param \"slug\": \"bad/slug\""
      ]
    }
  ],
  "components": [
    { "tag": "book-card", "file": "src/components/book-card.html", "uses": [] },
    {
      "tag": "book-shelf",
      "file": "src/components/book-shelf.html",
      "uses": ["book-card"]
    }
  ],
  "apiRoutes": [
    {
      "route": "/api/books/[id]",
      "file": "src/api/books/[id].ts",
      "params": ["id"]
    }
  ],
  "exec": [
    { "script": "scripts/books.ts", "phase": "pre", "watch": ["data/**"] }
  ],
  "errors": []
}
```

| Field                | Meaning                                                                                                                                                                                                                                                                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `base`               | The configured [`base`](/configuration#base). Every `route` and `url` includes it                                                                                                                                                                                                                                                   |
| `pages`              | Every `.html` file under `directory.pages`, sorted by `file`. Paths are relative to the project root                                                                                                                                                                                                                                |
| `pages[].route`      | The page's URL. A template keeps its `[param]` segments                                                                                                                                                                                                                                                                             |
| `pages[].components` | Every component the page uses, directly or through another component, sorted. These are the start tags written in source; a tag a build or server script prints is output, so it is not listed. Tags in comments, `<script>`, `<style>`, `<textarea>`, `scoping.preserve` elements and `data-bascik-preserve` subtrees do not count |
| `pages[].error`      | Why the page could not be read, or why a template generated no pages; otherwise `null`                                                                                                                                                                                                                                              |
| `pages[].params`     | Templates only: the param names, in path order                                                                                                                                                                                                                                                                                      |
| `pages[].status`     | Templates only: `ok` (the routes script ran), `error` (it threw, returned something other than an array, or the template has no routes script), or `pending` (the dev server has not run it yet, for a file just added)                                                                                                             |
| `pages[].instances`  | Templates only: each page the routes script returned, in its order, with its `url` and `params`                                                                                                                                                                                                                                     |
| `pages[].rejected`   | Templates only: the entries the routes script returned that were skipped (a missing or invalid param, a duplicate path), each with the reason the build warning gives                                                                                                                                                               |
| `components`         | Every component, sorted by `tag`, with its file and the components its own source uses                                                                                                                                                                                                                                              |
| `apiRoutes`          | Every [API route](/api-routes) file, with its route and param names. Methods are not listed: knowing them means importing the module, which runs its code                                                                                                                                                                           |
| `exec`               | The `pipeline.exec` entries, with `phase` (default `pre`) and `watch` globs. Bascik does not know what an exec script writes (the config declares no outputs), so the graph lists the scripts, not their outputs. `env` and `args` are never included; they may hold secrets                                                        |
| `errors`             | Parts of the graph that could not be read, each with `source` (`components` or `api`) and `message`: two component files with one tag name leave `components` empty; an invalid API route file leaves `apiRoutes` empty                                                                                                             |

### Exit codes and failures

A failure that leaves the rest of the graph useful is reported inside it, and the command exits `0`: a routes script that throws is its template's `error`, whatever `scripts.onRoutesScriptError` says, and the other pages are still listed. The command exits `1`, prints the reason on stderr and nothing on stdout, only when there is no graph to print: the pages directory is missing or unreadable, or the config does not load. The document is written whole before the command exits, so a pipe (`bascik --graph --json | jq`) gets all of it. A reader that stops early (`| head`) ends the command with `0` and no message; any other failure to write the document is printed on stderr and exits `1`. A tool should check `errors` and each template's `status`.

`--graph` without `--json` is an error: there is no human listing.

## Production builds

Run `bascik --build` to write deployment-ready files to `dist/`:

```sh
bascik --build
```

The output uses root-relative asset paths (for example `/css/styles.css`) and must be served by an HTTP server.

> **`file://`.** Opening files directly with `file://` will break stylesheet and script loading.

For guidance on deploying to static hosts or running the production server, see [Deployment Overview](/deployment).

## Production server

`bascik --server` starts the HTTP server pointed at a pre-built output directory. Run `--build` first, then `--server`:

```sh
bascik --build && bascik --server
```

The production server:

- Serves pre-compiled pages from `dist/` without watching for source changes.
- Has no live-reload SSE endpoint.
- Executes `data-bascik-server` script blocks on every request.

### Configuring the server

Use the `http` key in `bascik.config.ts` to customize the server:

```ts
// bascik.config.ts
export default {
  http: {
    port: 8080,
    hostname: "0.0.0.0", // bind all interfaces (needed in containers)
    tls: {
      enabled: false, // set to true to run over encrypted HTTP/2 (HTTPS)
    },
  },
};
```

| Option         | Default                        | Description                                    |
| -------------- | ------------------------------ | ---------------------------------------------- |
| `port`         | `8080` (HTTP) / `8443` (HTTPS) | TCP port to listen on                          |
| `hostname`     | `"localhost"`                  | Hostname or IP to bind to                      |
| `tls.enabled`  | `false`                        | Enable TLS (HTTPS) and serve over HTTP/2.      |
| `tls.keyFile`  | auto-generated                 | Path to a PEM private key when TLS is enabled. |
| `tls.certFile` | auto-generated                 | Path to a PEM certificate when TLS is enabled. |

When `tls.enabled` is true and `tls.keyFile` / `tls.certFile` are omitted, Bascik generates certificates automatically using `mkcert` (if installed) or `openssl` as a fallback.

To preview the production build locally with Bascik's built-in production server:

```sh
bascik --server
```

Or with any third-party HTTP server:

```sh
npx http-server dist
```

Then open the URL printed by `http-server` (default: `http://127.0.0.1:8080`).

## Editor setup and output inspection

### VS Code False Positives

VS Code's built-in HTML checker joins every classic `<script>` (one without `type="module"`) in a file into one JavaScript file, so two Bascik scripts that each `export default` show "A module cannot have multiple default exports."

Bascik runs each build and server script on its own, and wraps each component script in its own scope, so that error is false. Plain `<script>` blocks in a page still share the browser's global scope, so the same top-level `const` in two page scripts is a real error.

`npm create bascik` and `bascik init` turn this check off in `.vscode/settings.json`, and the [Bascik extension](/tools/vscode-extension#several-scripts-in-one-file) offers to add it in a Bascik workspace that has no value set. For other projects, add this to `.vscode/settings.json`:

```json
{
  "html.validate.scripts": false
}
```

### Linter Warnings About the Page Head

webhint, axe, html-validate, and similar editor linters read source files, so they report a missing charset, viewport, or `<title>` that a head component or build script adds at build time.

Third-party linters are opt-in: `npm create bascik` and `bascik init` do not install them or create or modify their config files.

Check the built page in `dist/` before changing a source page; [Editor Linters Read Source](/testing/linting#editor-linters-read-source) lists every such warning and has copyable settings.

### Inspect `dist/` Directly

Both the dev server and `bascik --build` write compiled HTML to `dist/` on disk. This is the fastest way to confirm what Bascik emitted:

- custom component tags should be gone
- scoped class names should be present where component CSS applies
- the page `<head>` should contain injected styles
- build-script output should already be inlined

> **MDN reference.** The CLI helps you build and inspect output, but the resulting HTML, CSS, and JavaScript are still standard web platform files. Keep [MDN's documentation](https://developer.mozilla.org/) close by when you need the canonical reference.
