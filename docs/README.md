# Bascik Docs

The source of [bascik.dev](https://bascik.dev), the Bascik documentation site. It is built with Bascik itself, so it doubles as the largest real project the compiler is tested against. This README is for contributors editing the docs; readers want the site.

## Layout

| Path              | What it holds                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| `content/`        | The Markdown for most pages (`content/slots.md` is `/slots`)                                         |
| `src/pages/`      | One `.html` shell per route; most render a `content/` file with a build script                       |
| `src/components/` | The site's components (`docs-nav`, `docs-sidebar`, `code-block`, `component-demo`, `diagram-*`, ...) |
| `src/diagrams/`   | The demo blocks behind the `diagram-*` components on each page                                       |
| `src/lib/`        | Build-time helpers (Markdown renderer, navigation, headers) and their unit tests                     |
| `scripts/`        | Generators (search index, `llms.txt`, Open Graph images, recordings) and their tests                 |
| `e2e/`            | Playwright tests against a built copy of the site                                                    |
| `lighthouse/`     | Lighthouse CI configs and their own build config                                                     |
| `wrangler.jsonc`  | The Cloudflare Worker that serves bascik.dev (see [Deployment](#deployment))                         |

The writing rules for pages, examples, diagrams, recordings, and the agent skills are in [`.github/instructions/docs.instructions.md`](../.github/instructions/docs.instructions.md). Read them before editing anything here.

## Development

Run `yarn install` from the **repo root** (not this directory). The repo uses Yarn workspaces, so `@bascik/bascik` is symlinked directly to `pkg/`, so no pack step is needed.

```sh
# from repo root
corepack enable
yarn install
yarn pkg:build                       # build the package first
yarn docs:dev                        # dev server at http://localhost:8080
yarn docs:build                      # write dist/
yarn docs:typecheck                  # TypeScript type check
yarn docs:unit                       # Vitest unit tests
yarn docs:e2e                        # Playwright E2E tests
yarn docs:lighthouse                 # Lighthouse CLI audit (core routes)
yarn docs:lighthouse:all             # Lighthouse CLI audit (all routes from nav.ts)
yarn docs:coverage                   # unit and integration tests with coverage report
```

## Testing & Auditing

### Showcase

The `/showcase` page and homepage preview share the site list in
`src/lib/showcase.ts` and descriptions in `content/showcase.md`. The homepage
features Lateral EMDR and Bascik Shop; the full showcase also includes Rinsesoft,
Rinsesoft Racing, WDZ, Sunridge Counseling, Outside The Session, DGCO, and Fraktul.
New submissions arrive through `.github/ISSUE_TEMPLATE/showcase.yml`.

Capture public homepage screenshots with the existing recording script:

```sh
# from docs/, using Node 26
node scripts/capture-demos.ts showcase-rinsesoft showcase-rinsesoft-racing showcase-wdz showcase-sunridge showcase-outside-the-session showcase-dgco showcase-lateral showcase-fraktul showcase-bascik-shop
```

Screenshots are committed WebP images, not fetched during builds. Keep them free
of private account information. A new entry needs a site-list entry, a matching
Markdown heading and description before "Submit your site", and a capture.

The VS Code screenshots in [the extension README](../extensions/vscode-bascik/README.md)
are served from the same immutable-cache folder but are embedded directly by
GitHub. Keep each static preview linked to its matching animation, and keep both
URLs' `?v=` values equal to the first 10 hex characters of that file's SHA-256.
Refresh the hashes whenever either image changes.

The documentation site maintains high quality and prevents regressions through automated tests and audits:

### Unit Tests

```sh
yarn docs:unit         # Run Vitest unit tests
yarn skills:test       # The public agent skills' tests (skills-tests/, not docs/)
yarn docs:coverage     # Run unit and integration tests and generate a coverage report
```

### End-to-End (E2E) Tests

```sh
yarn docs:e2e          # Run Playwright E2E integration tests
```

The E2E run builds and serves its own copy of the site, so it can run while `yarn docs:dev` is up:

|                     | Dev server (`yarn docs:dev`)  | E2E (`yarn docs:e2e`)                                              |
| ------------------- | ----------------------------- | ------------------------------------------------------------------ |
| Config              | `bascik.config.ts`            | `e2e/bascik.config.ts` (the same config, another output directory) |
| Output              | `dist/`                       | `.e2e/dist/`                                                       |
| Private build files | `.bascik/dist/`               | `.e2e/.bascik/dist/`                                               |
| Port                | 8080 (8081, 8082… when taken) | 8099, or `BASCIK_E2E_PORT`                                         |

Specs that read built files import the output directory from `e2e/site.ts`, never `dist/`. The run starts its own server and fails when the port is already taken, rather than testing whatever answers there. To keep a server up between runs, start it with `yarn workspace bascik-docs e2e:serve` and run with `BASCIK_E2E_PORT=8099`: setting the variable is what lets the run reuse a server on that port. CI never reuses one.

Because the documentation site is built in production mode with identifier minification enabled (`minify.identifiers: true`), raw CSS classes and element IDs are hashed and compressed. To prevent brittle tests that break upon minification, E2E tests under `docs/e2e/` must target elements using standard `data-testid` attributes or accessible roles (e.g., `page.getByTestId(...)`, `page.getByRole(...)`).

### Lighthouse Auditing

To catch performance, accessibility, best practices, and SEO regressions locally before deployment, the documentation site includes Lighthouse CI CLI (`@lhci/cli`) pre-configured in `lighthouse/lighthouserc.json`.

The audits build the production bundle, start Bascik's production server (`bascik --server`), and test the documentation routes against strict score thresholds.

Like the E2E run, the audits build and serve their own copy of the site, so they can run while `yarn docs:dev` or `yarn docs:e2e` is up:

|                     | Dev server (`yarn docs:dev`)  | E2E (`yarn docs:e2e`)  | Lighthouse (`yarn docs:lighthouse`)                                       |
| ------------------- | ----------------------------- | ---------------------- | ------------------------------------------------------------------------- |
| Config              | `bascik.config.ts`            | `e2e/bascik.config.ts` | `lighthouse/bascik.config.ts` (the same config, another output directory) |
| Output              | `dist/`                       | `.e2e/dist/`           | `.lighthouse/dist/`                                                       |
| Private build files | `.bascik/dist/`               | `.e2e/.bascik/dist/`   | `.lighthouse/.bascik/dist/`                                               |
| Port                | 8080 (8081, 8082… when taken) | 8099                   | 8097                                                                      |

The port and output directory live in `lighthouse/site.ts`; the `lighthouserc*.json` files repeat the port in their URLs, and `lighthouse/lighthouserc.test.ts` fails when they disagree. Each script first runs `lighthouse/check-port.ts`, which stops the run before building when something already answers on 8097 (often a server left from an earlier run): Lighthouse CI only warns when the server it starts never reports ready, and would then audit whatever answers on the port.

```sh
# Gate: mobile (/, /getting-started, /components, /search, /libraries, /sitemap), then desktop
# (/, /getting-started, /scripts/stream, /sitemap, /search), then light-theme accessibility
yarn docs:lighthouse

# Audit all documentation routes (generated dynamically from nav.ts)
yarn docs:lighthouse:all
```

The gate (`lighthouserc.json` for mobile, `lighthouserc.desktop.json` for desktop) fails on:

- **Performance:** a score under 0.95
- **Accessibility, Best Practices, SEO:** a score under 1.0 (mobile). `/search` is left out of the SEO score: the page is `noindex` on purpose, which fails the crawlability audit and costs it a third of the category. An `assertMatrix` entry whose pattern skips `/search` holds the SEO assertion, so every other route keeps it and `/search` keeps the other categories. The sweep over every route has the same entry, and every config takes the pattern from `SEO_URL_PATTERN` in `lighthouse/site.ts` (`generate-config.ts` writes it; `lighthouserc.test.ts` fails when a hand-written config uses another).
- **Budgets:** more than 4,000 DOM elements (the `dom-size-insight` audit), more than 50 KB of script, a layout shift above 0.01 on /libraries, and a mobile LCP above 2 seconds on /sitemap

`lhci` runs its own bundled Lighthouse (12.6 with `@lhci/cli` 0.15), not the repo's `lighthouse` 13 package, so an assertion must name an audit that version reports. Its `dom-size-insight` has no numeric value, so a budget on it reads NaN on every URL; the classic `dom-size` audit carries the count. `lighthouse/lighthouserc.test.ts` resolves lhci's Lighthouse and fails when an assertion names an audit it lacks or puts a numeric budget on one without a numeric value.

Layout forced by a script before first paint (`forced-reflow-insight`) is a warning. So is `lcp-discovery-insight` on desktop: it asks for `fetchpriority="high"` on the opening demo recording, which the docs leave off because on a phone that recording is not the largest paint and the hint makes its download compete with the text that is. The sweep over every route (`yarn docs:lighthouse:all`) warns on a performance score under 0.95 instead of failing, since it takes one run per page.

Detailed audit reports are saved to `.lighthouseci` locally so you can open full HTML reports in your browser to inspect any flagged issues.

## Package Development (linked source)

```sh
yarn workspace bascik-docs pkg-dev   # watches pkg source directly via --watch-path
```

## Deployment

bascik.dev is the assets-only Cloudflare Worker `bascik`, defined in [`wrangler.jsonc`](wrangler.jsonc). CI deploys it: a push to `main` (a merged pull request, already tested on its branch) deploys straight to production, and a push to any other branch uploads a preview once every test stage passes, whose URL is in the run summary and in a comment on the branch's pull request, if it has one. Nobody deploys by hand. To check the Worker locally, from the repo root:

```sh
yarn pkg:build && yarn docs:build
yarn docs:cf:dev     # wrangler dev on docs/dist
yarn docs:cf:check   # wrangler deploy --dry-run
```

[DEPLOYMENT.md](../DEPLOYMENT.md) is the runbook: credentials, the custom domain, and every deploy script.

## Design

The color tokens live on `:root` in `src/css/styles.css`. The dark theme's core colors:

```text
background:  #18191b
accent:      #d3ff8d
text:        #f0f1f2
text-muted:  #8d929e
```

The layout uses a sidebar on desktop (`docs-layout` CSS grid) that collapses to a single column on mobile.
