# Bascik: Copilot Instructions

Repository-wide instructions are labeled accordingly.

**Docs work:** the rules for creating or editing anything under `/docs/` live in `.github/instructions/docs.instructions.md` (scoped with `applyTo: "docs/**"`). Read that file before touching docs pages, `docs/content/*.md`, the public agent skills in `skills/`, or any docs image or diagram.

## House Rules for Examples, Skills, Scaffolds, and Docs

Before changing the starter or a template in `create/src/scaffold.ts` or `create/src/templates/`, read `create/TEMPLATE-DESIGN.md`. It records the shared visual system, approved interaction details, rejected treatments, and template validation requirements.

- **TypeScript by default.** New code in docs examples, skills, scaffolds, and examples is TypeScript: `.ts` companions, `type="text/typescript"` blocks, `.ts` helpers and exec scripts. Keep TypeScript as TypeScript in refactors. JavaScript only when a page is about JavaScript or the user asks.
- **Component-first pages.** A page reads like a list of component tags, not big blocks of HTML. Balance it: no tiny single-use wrappers and no props passed through components that do not use them.
- **Semantic HTML.** Pick the element the HTML standard defines for the job; a component's root is that element, not a wrapper `<div>`.
- **`data-testid`** on every component root (`<name>`) and interactive part (`<name>-<part>`); carry existing test hooks over when refactoring.
- **Demo data:** use books and authors for demo data (titles, authors, ratings), such as the `book-card` component, and check sample names against app names.

## Keeping the Changelog Up to Date

`CHANGELOG.md` at the repository root is the release notes for every package and the source of the `/releases` docs page (`docs/src/pages/releases.html` renders it at build time). From 1.0.0 on it is maintained in every pull request: **whenever you add a feature, fix a bug, or make any user-visible change** to `pkg/src/`, `create/`, `adapters/`, `lsp/`, the extension, or the public skills, add one bullet under `## [Unreleased]` (create the section at the top when it is absent), grouped under `### Added`, `### Changed`, `### Fixed`, or `### Removed`, naming the package when it is not `@bascik/bascik`. Write for a user of the package, not a contributor: what changed and what to do about it, with a docs link when one exists. Internal refactors, test-only changes, and docs-only changes get no entry. A release moves the `[Unreleased]` bullets under `## [<version>] - <date>` and adds the comparison link at the bottom (see `RELEASING.md`, "Release checklist"). A release without a new `@bascik/bascik` version uses a section named for its package, such as `## [create-bascik 1.1.1] - 2026-11-22`. Never rewrite a released version's section.

## Keeping Package Versions Up to Date

A published package (`@bascik/bascik`, `@bascik/language-server`, `create-bascik`, both adapters, the VS Code extension) gets a new `version` in the **same pull request** that changes what it ships: its non-test source and build config, or a manifest field an installer reads (`dependencies`, `peerDependencies`, `exports`, `bin`, `engines`, and so on). Pair it with the `CHANGELOG.md` bullet that names that version. README, docs, test, fixture, `devDependencies` and `scripts` changes need no new version. The VS Code extension compiles `lsp/src` into its VSIX (`extensions/vscode-bascik/build.mjs`) and has no npm dependency on `@bascik/language-server`, so no range carries a language server release to it: a change under `lsp/src` bumps both `@bascik/language-server` and the extension, even when the extension's own diff is only its `version`.

`yarn check:versions` (`.github/scripts/version-bumps.mjs`, CI stage 1) enforces this: it fails when a package's version is already released (its release tag is on origin) and what it ships changed since that tag. Its `SHIPPED` list names each package's shipped paths; a new published package gets an entry there and in `PACKAGES` in `.github/scripts/release.mjs`.

**Ranges between first-party packages state the oldest version the dependent needs, as a caret range.** A new minor or patch of a package needs no change to the packages that depend on it, and no release of them: `^1.0.0` already admits 1.1.0, and npm installs the newest matching version. So:

- Do not raise a dependent's range just because the package it depends on released. Raise it only when the dependent starts relying on something the newer version added or fixed; that changes what the dependent ships, so it gets a new version and a changelog bullet in the same pull request.
- A release that fixes a security issue is the other reason: the maintainers can raise every dependent's floor to it so no install keeps the vulnerable version (1.2.0 did this for both adapters, `BASCIK_RANGE`, and the starter site). Each dependent then gets a new version and a changelog bullet, as above.
- A new major falls outside `^1`, so it needs a range change and a release of each dependent. So does shipping against a prerelease (such as `1.2.0-rc.1`): `^1.0.0` does not admit one, so the dependent needs a range that names it, such as `^1.2.0-rc.1` (`docs/content/internals/ci-cd.md`, "Release candidates").
- This holds for what new projects start from too: `BASCIK_RANGE` (`@bascik/bascik`, `^1.4.0` since the starter sets `pages.excludeFromBuild`) and `LANGUAGE_SERVER_RANGE` (`@bascik/language-server`, `^1.0.0`) in `create/src/scaffold.ts`, and `examples/starter-site/package.json`, name the oldest release a new project should run. npm installs the newest release a range admits, so a new project starts on the newest 1.x without them naming it, and a Bascik release needs no `create-bascik` release. `create-bascik` installs the agent skills from the tag of the newest release `BASCIK_RANGE` admits, which it looks up on the npm registry when it creates the project, so they match what npm installs; it falls back to the default branch when the lookup fails.

Tests check that each range admits the current workspace version (`pkg/e2e/scripts/release-manifests.test.ts`, `create/src/scaffold.test.ts`), never that it equals it. Every other adapter job runs against the workspace core, so the `adapter-core-floor` CI job (stage 4, `yarn adapter:core-floor`, `.github/scripts/adapter-core-floor.mjs`) runs both adapters' tests against the oldest `@bascik/bascik` their peer range admits (semver `minVersion`), installed from npm into a temporary tree with no link to the workspace core. While that floor is not on npm yet (a release branch that raises it to the version it is about to publish), the job installs the workspace core packed with `npm pack` instead, the tarball `npm publish` would upload, and says so; any other unpublished floor fails the job. When it fails, the adapter relies on something newer than its floor: raise its peer range (and its version) rather than working around the job. `RELEASING.md`, "Versions and ranges", is the release-time checklist.

## Keeping the Compatibility Doc Up to Date

`docs/content/compatibility.md` tracks which CSS and JavaScript patterns Bascik's scoping engine handles. **Whenever a CSS or JS scoping capability is added, changed, or fixed**, update the relevant table row (or add a new one) in that file before finishing the task.

- Use only the page's legend in the Status column: ✓ supported, △ partial, ✕ intentionally unsupported, – not yet supported.
- New capability: add a row with ✓ and a concise Notes entry.
- Fixed or improved: update the Status and/or Notes of the existing row.
- Intentionally unsupported: add a row with ✕ and an explanation.
- If the change affects a rule summarized in `skills/bascik-compatibility/SKILL.md` (its list of surprises and its lint rule table), update the skill too. A new rule in `compatibility-rules.json` must get a row in the skill's lint rule table; `skills-tests/tests/skill-compat-monorepo.test.ts` fails otherwise. The skill's `lookup.mjs` parses the built `/compatibility` page, and `docs/e2e/skill-compat-lookup.spec.ts` fails if the page's table markup changes in a way the script cannot read.

After editing `compatibility.md`, do not run the `pre-push` skill (`.github/skills/pre-push/SKILL.md`) or pre-push scripts automatically. The user handles running pre-push steps.

## Keeping Docs in Sync with the Package

The repo uses **Yarn workspaces**. `node_modules/@bascik/bascik` is a symlink to `pkg/`, so the docs always resolve the live source, with no pack, copy, or lock-file deletion needed.

Whenever `pkg/src/` is changed, propagate the change to the docs in two steps:

### 1. Rebuild the package

```sh
yarn pkg:build
```

### 2. Rebuild and check the docs

```sh
yarn docs:build
```

Then inspect the relevant `docs/dist/` output to confirm the pkg change has the intended effect.

## Deploying the Docs and the Adapter Demo

Both Workers deploy from CI stage 5 in `.github/workflows/ci.yml`: a push to `main` (a merged pull request, already tested on its branch) skips stages 1 to 4 and runs `wrangler deploy` for each (only when the commit came from a pull request merged into `main`, checked by `.github/scripts/merged-pull-request.mjs`; a direct push to `main` deploys nothing), and a push to any other branch of this repo uploads, after every test stage passes, a Preview version of each under a per-branch alias, lists the URLs in the run summary, and writes them in the one preview comment of the branch's open pull request, if it has one. `shop.yml` writes the test shop's row in the same comment. Closing the pull request starts `preview-cleanup.yml`, which removes the previews. Every job that writes the comment uses the concurrency group `preview-comment`; a new site gets a row there, never a comment of its own, and its removal in `.github/scripts/preview-cleanup.mts`. `DEPLOYMENT.md` is the runbook (credentials, manual emergency deploys, read-only checks, the one-time dashboard steps). Each Worker is defined by a committed config: `docs/wrangler.jsonc` (the docs, an assets-only Worker) and `adapters/cloudflare/e2e/fixture/wrangler.jsonc` (the demo, carried into the generated config by the adapter). Change deployment settings there, not in the dashboard. A hostname added to a config's `routes` is taken over on the next `main` deploy without a prompt (CI runs Wrangler non-interactively). Never run `wrangler deploy` (without `--dry-run`), `wrangler versions upload` or `wrangler preview` from an agent session. The deploy helpers in `.github/scripts/` are tested by `pkg/e2e/scripts/ci-deploy.test.ts`, which also checks the five-stage job graph; a new stage 4 job must be added to the `needs` of both deploy jobs.

## Keeping Docs Visuals in Sync

Docs visuals have three kinds, each with one home. Do not add a second mechanism for the same job.

- **Recordings** (real editor, browser, or terminal) are WebP or animated WebP produced by the single script `docs/scripts/capture-demos.ts`, and shown as Markdown images. Run from `docs/`: `node scripts/capture-demos.ts <scene>`. Use the `.nvmrc` Node (`nvm use` first, or run `"$(nvm which 26)" scripts/capture-demos.ts <scene>`). Images are only for things that must be a picture of a real program.
- **Diagrams** (flows, file trees, "you write / Bascik emits" comparisons) are the `diagram-*` Bascik components placed in the page shell. Their code lives in `<!-- demo:id -->` blocks in `docs/src/diagrams/<page>.md`, not in `docs/content/`.
- **Live examples** that must run in the page are `<component-demo>` blocks.

**Whenever you change behavior or wording that a diagram or recording restates**, update it in the same task: the diagram's props or its demo blocks in `docs/src/diagrams/`, or re-render the recording scene. A diagram that disagrees with the prose is worse than none. Examples: exec phases, stream ordering, preserve reference rules, scoped output names, the `Allow` header in the API routes recording. Full rules, including where a diagram goes in a shell, are in `.github/instructions/docs.instructions.md` under "Visuals".

## Tests and Coverage

**When adding, removing, or significantly changing tests in `pkg/src/` or `pkg/e2e/`:**

- The testing docs (`docs/content/internals/testing.md`) describe the test approach, not an enumerated list of files. The "Unit Test Files" and "E2E Test Files" sections link to GitHub, which is always current. You only need to update the prose if the testing _patterns_ change (e.g. a new mock strategy, a new test runner, new helpers, or a new E2E server mode).
- `pkg/` has three Vitest projects configured in `pkg/vite.config.js`: `unit` (fast, excludes `*.integration.test.ts` and `*.linear-time.test.ts`), `integration` (only `*.integration.test.ts`), and `linear-time` (only `*.linear-time.test.ts`). Integration tests spawn real processes, servers, and worker threads, so they run in their own project, their own command (`yarn pkg:integration`), and their own CI job. Run `yarn integration:all` (`pkg`, `docs`, and `skills-tests`) when a change touches a real process, server, or worker boundary. The `pkg` integration project fails a run that leaves a process running (`pkg/vitest.leak-guard-setup.ts` names each one, then kills it): a test that spawns a process ends it in `afterEach`, `onTestFinished`, or a `finally`, and waits for its exit.
- A test that measures growth with `pkg/src/lib/linear-time.test-helper.ts` (`expectLinearTime` and `expectLinearTimeAsync`, with `LINEAR_TIME_TIMEOUT_MS`) goes in a sibling `<module>.linear-time.test.ts`, never in a unit test file: CPU-time sampling takes seconds per check on Windows. The helper throws in the `unit` project. Run them with `yarn pkg:linear-time` (or `yarn linear-time:all`); CI runs them once, on Linux, next to integration. Component expansion work is counted, not timed (`pkg/src/lib/expansion-work.test-helper.ts`): it sees only passes that have a counter in `component-scan-stats.ts`, so every pass over the whole text in `expandComponents` or `expandUsages` needs one, or its reason in that helper's list of exceptions. `skills-tests` uses the same helper in its own `linear-time` project (`yarn skills:linear-time`), and `lsp` has its own (`growthOf` in `lsp/src/linear-time.test.util.ts`, `yarn lsp:linear-time`), under the same rule.
- E2E tests support four Bascik server modes: static production (`playwright.config.ts`), HTTP/1.1 production server (`playwright.server.config.ts`), HTTP/2 production server (`playwright.server-http2.config.ts` via `yarn pkg:e2e:prod`), and live dev server (`playwright.dev.config.ts` via `yarn pkg:e2e:dev`). Three exec lanes run outside `pkg:e2e:all` (CI runs each; run them by hand when you change exec): `playwright.dev-exec.config.ts` plus `playwright.dev-exec-gated.config.ts` (via `yarn pkg:e2e:dev:exec`) cover dev-server exec lifecycle ownership, `playwright.exec-build.config.ts` (via `yarn pkg:e2e:exec:build`) covers pre/parallel/post ordering and failure in `bascik --build`, and `playwright.exec-policy.config.ts` (via `yarn pkg:e2e:exec:policy`) covers `pipeline.onExecError`. The last two spawn the CLI in temporary projects. Both adapter browser lanes live in their own workspaces, not in `pkg/e2e/`: `yarn adapter:cf:e2e` uses local workerd; `yarn adapter:nf:e2e` builds the fixture workspace and uses offline Netlify Dev on ports 9877/9878. `netlify-cli` is patched (`.yarn/patches/netlify-cli-*.patch`) so Netlify Dev finds a git worktree's own root (its `.git` is a file) instead of the main checkout's, where it finds no functions and answers 404; when a netlify-cli update stops the patch applying, re-create it with `yarn patch netlify-cli`. `yarn adapter:nf:demo:test` runs the same suite against the dedicated Netlify project, including its hosted-only exact 403 assertion (Netlify Dev retries 403s as static 404s). The Netlify parity test (`yarn adapter:nf:test:ci`) separately compares a real CLI build, called in-process, with `bascik --server`. Netlify deploys explicitly target only the dedicated fixture project; never reuse an application's Identity users, secrets, or database. `yarn pkg:e2e:all [lane ...] [playwright args]` runs the four main lanes in parallel through `pkg/e2e/scripts/run-lanes.ts` (`yarn pkg:e2e:all:serial` keeps the old chain). Each lane has its own ports and builds into its own `BASCIK_E2E_OUT` directory (`pkg/e2e/dist-<lane>`), so specs read output only through `pkg/e2e/tests/helpers/out-dir.ts`, never a literal `dist/`.
- The coverage table on the testing page reads every coverage JSON file listed under "Coverage JSON Files" below at docs build time (`docs/src/lib/coverage-table.ts`). `pkg/test-coverage.json` is generated from the `unit` project only, so it must never include integration coverage. Do not run the `pre-push` skill or pre-push scripts automatically after adding tests. The user handles running pre-push steps.

**The VS Code extension is a thin client of `@bascik/language-server`** (`extensions/vscode-bascik/build.mjs` bundles the server from `lsp/src` into the VSIX). Every diagnostic, completion, hover, and definition is implemented once, in `lsp/src/`; never add analysis code to the extension. When you change `lsp/src/server.ts` (project discovery, file watching, workspace folders, publishing), also run `yarn ext:unit` (starts the real server bundle) and `yarn ext:e2e` (real VS Code); fakes do not reproduce editor timing. See the `bascik-vscode-extension` skill.

**When changing server components in `pkg/src/lib/` (or adding to the live-reload / SSE / watch / request script systems):**
Update `docs/content/internals/server.md` to reflect the change. This page is the source of truth for how the server architecture works across dev and production modes.

**When changing dev page publication** (in `pkg/src/lib/processing.ts`: page generations, claims and `isCurrentGeneration`, any await between a generation check and `mem.storePage`, `queueTranspiledPageWrite`, `removePage`; or the `pageProcessing`, `removePage`, `rebuildAllPages` and `selectivelyProcessPages` calls of the page and component watchers in `pkg/src/lib/watch.ts`), follow the `bascik-verify-page-publication` skill (`.github/skills/bascik-verify-page-publication/SKILL.md`). Its check, `pkg/src/lib/processing-publication.interleavings.test.ts`, runs the real code under every order in which those jobs' I/O can finish. Keep its gates, watcher mirror and coverage record in step with the code, and treat a failure as a bug or a harness gap, never as a rule to loosen.

**When adding code that recognizes directive scripts or sidecar placeholders in HTML** (a regex, `scriptDirectiveFinder`, `scanRequestScripts`, a `type="text/bascik-server"` test, or a tokenizer scan, in `pkg/src/` or an adapter): add it to the oracle of the printed-directives check (`pkg/src/lib/output-directives-reassembly.test.ts`), as `.github/skills/bascik-verify-printed-directives/SKILL.md` describes. Only a reader that never sees build output, or acts on nothing, stays out, listed with its reason under "Readers outside the oracle" in that skill. A recognizer the check does not ask can act on printed CMS or API HTML that `removeOutputDirectives` left, and run it at build time or on the server. Run that skill's check, too, after any change to the removal, the output splice, component expansion seams, base paths, the minifier or TypeScript guards, the sidecar, the planner, or the site graph.

**The docs publish their Markdown** as `/assets/docs/<route>.md` (`docs/scripts/publish-markdown.ts`), which `skills/bascik/scripts/read-doc.mjs` prints. Its `markdownSection` finds a section by the anchor the site gives the heading, so a change to `docs/src/lib/heading-slug.ts` needs the same change to `headingId` in that script; `docs/scripts/docs-markdown.test.ts` fails otherwise.

**General principle:** the files that must stay in sync are `llms.txt`, the public agent skills in `skills/`, the relevant `docs/content/internals/*.md`, and the coverage JSON files. The copilot-instructions file is the enforcement mechanism: add notes here when a new sync relationship is created.

### Coverage JSON Files

Eight coverage files are generated. The testing page (`docs/src/pages/internals/testing.html`) shows all eight in one table, read at docs build time by `docs/src/lib/coverage-table.ts` in the order of the root `README.md` coverage table (its test fails when the two orders differ). A new coverage file needs a row in both tables and an entry in `pipeline.watchPaths` in `docs/bascik.config.ts`:

| File                                          | Generated by                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| `pkg/test-coverage.json`                      | `yarn pkg:coverage` (unit project only)                                |
| `pkg/e2e-test-coverage.json`                  | `yarn pkg:coverage` (E2E build-step coverage)                          |
| `create/test-coverage.json`                   | `yarn create:coverage`                                                 |
| `extensions/vscode-bascik/test-coverage.json` | `yarn ext:coverage`                                                    |
| `adapters/cloudflare/test-coverage.json`      | `yarn adapter:cf:coverage`                                             |
| `lsp/test-coverage.json`                      | `yarn lsp:coverage`                                                    |
| `docs/test-coverage.json`                     | `yarn docs:coverage`                                                   |
| `skills-tests/test-coverage.json`             | `yarn skills:coverage` (unit project only, measures `skills/**/*.mjs`) |

`yarn coverage:all` regenerates all eight. `pkg/test-coverage.json` is generated from the `unit` project only, so it must never include integration coverage.

### Public Agent Skills (`skills/`)

The repo-root `skills/` folder is the source of truth for the user-facing agent skills (`bascik`, `bascik-components`, `bascik-compatibility`, `bascik-scripts`, `bascik-seo`, `bascik-config`, `bascik-images`, `bascik-testing`, `bascik-migrate`, and the opt-in `bascik-refactor`) and their `scripts/`. Skills hold rules and route to docs pages; they hold no reference copies of the docs. Example code lives once, in the repo-root `examples/` folder, rendered on `/example-components/*` docs pages and published as `/assets/examples.json` for `skills/bascik/scripts/add-example.mjs` (see `.github/instructions/docs.instructions.md`, "Examples"). It is distributed these ways: `npx skills add bascikdev/bascik` (reads GitHub), `npx skills add https://bascik.dev` (reads `/.well-known/agent-skills/index.json`), `https://bascik.dev/assets/skills.tar.gz` and `https://bascik.dev/assets/SKILL.md` (all three published by `docs/scripts/publish-agent-skill.ts`), and `npm create bascik` / `bascik init`, which run the skills CLI on GitHub at the matching release tag.

- `create-bascik` bundles no copy of the skills. `PROJECT_SKILLS` in `create/src/agent-setup.ts` (identical copy at `pkg/src/lib/agent-setup.ts`) names the skills new projects get: every `skills/` folder minus the opt-in `bascik-refactor`, enforced by `create/src/agent-setup.test.ts`. When you add or rename a skill, update that list in both copies. Readers install `bascik-refactor` with `npx skills add bascikdev/bascik --skill bascik-refactor`.
- The skills' tests and fixtures live in the `skills-tests/` workspace (`bascik-skills-tests`: `yarn skills:unit`, `yarn skills:integration`, `yarn skills:typecheck`), not in `skills/` (it ships to users) and not in `docs/`. Every `bascik-refactor` script has a `skills-tests/tests/refactor-<script>.test.ts`; the parity check browser tests (`*.integration.test.ts`, Chromium) read `skills-tests/tests/fixtures/refactor-parity/`. Only tests of how the docs site publishes the skills (`docs/scripts/skill-bundle.test.ts`, `docs/scripts/publish-agent-skill.test.ts`) and the docs e2e specs stay in `docs/`.
- `pkg/src/lib/agent-skill-config-defaults.test.ts` checks the defaults table in `skills/bascik-config/scripts/audit-config.mjs` against `pkg/src/lib/config.ts`. When a config default changes, update that table.
- When a `pkg/src/` change alters user-facing behavior that a skill describes, update the skill in the same task. Authoring rules are in `.github/instructions/docs.instructions.md` under "Updating the Agent Skills".

### Testing Philosophy & Bug Prevention

High unit test coverage numbers can create false confidence if tests only exercise happy-path functions in isolation with ideal inputs. Bascik's testing philosophy focuses on real-world system boundaries, environment parity, and edge-case resilience:

1. **Test Boundaries, Not Just Isolated Functions (Coverage ≠ Resilience):**
   - High line coverage does not prove system resilience. Bugs hide at boundary intersections: Main Thread ↔ Worker Thread, Dev Server SSE ↔ Browser EventSource, and Build Scripts ↔ Disk Cache.
   - Always pair unit tests with E2E integration tests running against active dev (`bascik`), production HTTP/2 (`bascik --server`), and static build output (`bascik --build`).

2. **Test the Full Real-World Input Spectrum:**
   - Functions rarely receive clean ideal inputs in production. Test path utilities, route lookups, and watchers against the full spectrum of environment inputs: absolute filesystem paths (`/abs/.../src/pages/x.html`), relative paths (`src/pages/x.html`, `pages/x.html`), bare filenames (`x.html`), subfolder routes, Windows backslashes, and trailing slash URL variants.
   - Test string replacements with special regex tokens (`$1`, `$2`, `$&`, ``$` ``) such as SQL parameter placeholders or JSON strings containing HTML tags. Core pipeline replacements must use function replacements `() => value` to prevent infinite loops and process OOMs.

3. **Enforce Environment Parity in Tests:**
   - Worker threads (`worker-pool.ts`, `page-worker.ts`) do not inherit `process.argv` from the main thread. Always test worker execution explicitly and verify that disk side-effects (`dist/` outputs) occur as expected, not just in-memory return values.
   - Identifier minification in production (`bascik --build` with `minify.identifiers: true`) hashes and compresses scoped element IDs and class names. Split assertions by intent:
     - **Compiler tests (`pkg/e2e/`)** deliberately target the exact scoped output (for example `.bascik__scope-test__wrapper` or `[id$="__btn"]`) to prove the scoping and transpilation engine actually rewrote the markup. Do not replace these with `data-testid`, which would bypass the behavior under test. The `pkg/e2e` fixture keeps `minify.identifiers: false` so these names stay readable.
     - **Application and site tests (`docs/e2e/`, `create/`, `extensions/`)** must use explicit `data-testid` attributes located with Playwright's native `page.getByTestId(...)` API, because production builds hash raw classes and IDs.
   - Never use fragile relative DOM traversal (`.nth(N)` or `.locator('../..')`) to reach a target element.

4. **Resilience & Fault Tolerance by Design:**
   - Test recovery from invalid user input, syntax errors, rapid file edits, and unexpected client disconnects (`ECONNRESET`, `EPIPE`, `ERR_HTTP2_STREAM_CANCEL`). The watcher and server must stay alive and recover automatically.
   - Unit tests must be strictly isolated: never mutate package source directories or leave un-gitignored files on disk (`bascik.config.js`, `pages/index.html`). Run filesystem tests in isolated temp directories or mock system calls cleanly.

## License Source of Truth

All first-party Bascik packages are licensed under MIT. The root `LICENSE` is the source of truth for `@bascik/bascik`, `@bascik/adapter-cloudflare`, and `@bascik/adapter-netlify`; their committed package `LICENSE` files are copies for npm tarballs. `create-bascik`, `@bascik/language-server`, and the VS Code extension keep their own committed MIT `LICENSE` files.

- `docs/content/license.md`: the web-formatted MIT license rendered at `https://bascik.dev/license`
- `LICENSE` (repo root): plain-text MIT license; **required** for GitHub license detection and as the `prepack` source
- `pkg/LICENSE`, `adapters/cloudflare/LICENSE`, and `adapters/netlify/LICENSE`: copies for npm tarballs; synced automatically on publish via the `prepack` script in each `package.json`

**When updating the license terms:**

1. Update the root `LICENSE` and mirror the terms in `docs/content/license.md`
2. Run `cp LICENSE pkg/LICENSE && cp LICENSE adapters/cloudflare/LICENSE && cp LICENSE adapters/netlify/LICENSE` to sync the package copies immediately

Do **not** delete the root `LICENSE`: GitHub reads it for repo-level license detection. Do not edit `pkg/LICENSE`, `adapters/cloudflare/LICENSE`, or `adapters/netlify/LICENSE` directly; they are derived files.

## Node 24: Native TypeScript Support

This project is developed and tested on **Node 26** (the current LTS, pinned in `.nvmrc`) and on Node 24; the published packages support Node 24.21 and newer. Node natively strips TypeScript types, with no transpiler or extra flags needed for erasable syntax.

- `node example.ts` works directly (Node 24.21+ with only erasable syntax, no flags required).
- Erasable syntax: type annotations, interfaces, type aliases, `import type`. These are stripped at runtime.
- Non-erasable syntax (`enum`, parameter properties, namespaces with runtime code) is **not** supported: a separate transpile step is required for those.
- Node does **not** type-check. Run `npx tsc --noEmit` separately for type checking.
- No `tsconfig.json` is needed for Node to run `.ts` files.

**Practical implication:** `data-bascik-build` and `data-bascik-server` scripts can import `.ts` helper files and Node handles them natively. Bascik does not need to add its own type-stripping layer for server-side or build-time scripts.

## Agent Environment Notes

### Branch Names

Name a branch for what it changes, in lowercase kebab-case, ending with the date the work started: `request-render-nested-linear-2026-11-24`, `repo-rules-versions-previews-2026-11-29`. No tool or agent prefix (`claude/`, `copilot/`, `codex/`) and no slash: the Shop workflow's `shop-preview` environment admits only branch names without one, so a slashed name fails its deploy job. To fix a badly named branch, push it under a good name, open the pull request from that one, and close the old pull request.

### Finding Code in pkg

When locating behavior or tracing dependencies in `pkg/`, use the `bascik-code-navigation` skill before repeated broad searches. `yarn pkg:build` refreshes a gitignored module map in the background at `.code-map/pkg.json`. Run `yarn pkg:map` to refresh it synchronously when missing or after imports change; run `yarn pkg:map <path-fragment>` to print matching modules with their imports and importers. The map includes source tests, not function calls or runtime worker/script connections. Use it to choose nearby implementation and tests, then read those files.

### Customization Surface

This repo ships its own agent customizations. Know which is which before editing:

- `.github/copilot-instructions.md` (this file): repo-wide rules, always loaded.
- `.github/skills/<name>/SKILL.md`: Use the project skills (Bascik-specific domain knowledge such as `bascik-css-scoping`, `bascik-server-architecture`, `bascik-playwright-e2e`). These are authored in-repo and safe to edit.
- `.github/agents/*.agent.md`: 8 agent definitions (developer, docs, planner, PR reviewer, pre-push, profiler, regression, supervisor).
- `.agents/skills/<name>/SKILL.md`: 4 externally sourced skills (`modern-web-guidance`, `playwright-cli`, `specmap`, `vitest`) tracked by `skills-lock.json` with a `computedHash`. Do not hand-edit these; the lock file records their upstream source and hash.
- `skills/<name>/SKILL.md`: 10 public, user-facing skills (9 installed by `create-bascik`, plus the opt-in `bascik-refactor`) for people building with Bascik (not for working on this repo). See "Public Agent Skills" above.
- Contributor skills in `.github/skills/` carry `metadata: internal: true` so `npx skills add bascikdev/bascik` does not offer them. Keep that on any new contributor skill.
- `create/` installs the public skills, except `bascik-refactor`, into a new project at `.agents/skills/` and `.claude/skills/` by running the skills CLI against the matching release tag.

When a skill's guidance conflicts with this file, this file wins. When you change a skill, check whether the corresponding `docs/content/*.md` page needs the same change.

### Use Root Scripts or `yarn workspace <pkg> <script>`

Commands can be run directly from the root using helper scripts (`yarn test:all`, `yarn unit:all`, `yarn typecheck:all`, `yarn pkg:build`, `yarn docs:dev`, etc.) or using `yarn workspace <pkg> <script>`.

The repo uses **Modern Yarn 4** (`yarn@4.18.0`) with `nodeLinker: node-modules`. Ctrl+C on interactive watch mode commands exits cleanly with code 0/130 and zero `ELIFECYCLE` error messages.

The root `package.json` is private and defines **no bare `test`, `dev`, or `build` scripts**. Always use a namespaced root script or `yarn workspace <pkg> <script>`:

```sh
yarn pkg:test        # vitest watch mode (@bascik/bascik)
yarn pkg:unit:watch  # unit project watch mode
yarn docs:dev        # docs dev server (bascik-docs)
```

Root script prefixes map to workspaces:

| Prefix        | Workspace                    |
| ------------- | ---------------------------- |
| `pkg:`        | `@bascik/bascik`             |
| `create:`     | `create-bascik`              |
| `docs:`       | `bascik-docs`                |
| `ext:`        | `bascik-vscode`              |
| `adapter:cf:` | `@bascik/adapter-cloudflare` |
| `adapter:nf:` | `@bascik/adapter-netlify`    |
| `lsp:`        | `@bascik/language-server`    |
| `skills:`     | `bascik-skills-tests`        |
| `newsletter:` | `bascik-newsletter`          |

Aggregators (`unit:all`, `integration:all`, `linear-time:all`, `e2e:all`, `coverage:all`, `typecheck:all`, `check:all`, `test:all`) fan out across all workspaces.

### Formatting (Prettier)

The repo is formatted with Prettier, using its default options (no config file). `yarn format` rewrites every file, `yarn check:format` fails on any unformatted file, and CI runs the check. `.prettierignore` lists the files Prettier must not touch (hash-locked external skills and fixtures Prettier's HTML parser rejects). The root `.vscode/settings.json` formats on save with the Prettier extension (`esbenp.prettier-vscode`), so VS Code may apply formatting shortly after an agent edits or creates a file.

Users format their components with Prettier too, so **Bascik must accept anything Prettier writes**: attributes wrapped one per line, `>` moved onto the next line, `<docs-logo\n/>`, lowercase `<!doctype html>`, `<br />`, double quotes, and selectors split across lines. When Prettier output breaks a build or changes rendered output, fix Bascik, not the formatting. A test that compares source text must not depend on quote style, line wrapping, or doctype case; read the expected value from the fixture or match with a pattern.

- Treat formatter output in files intentionally touched for the current task as part of that task. Do not repeatedly restore those files to the agent's preformatted layout.
- Before final validation, run `npx prettier --write <touched files>` (or `yarn format`), then `yarn check:format`.
- A Markdown code sample that is not valid in its fence language (Svelte or JSX in an `html` fence, front matter after a comment in an `md` fence) gets `<!-- prettier-ignore -->` on the line above the fence, or Prettier rewrites it.
- Inspect `git diff` after formatting. Confirm that formatter changes are mechanical, preserve the intended behavior, and do not include unrelated files.
- Run the task's focused validation after formatting, so tests and typechecks exercise the exact bytes that will be committed.
- Immediately before committing, run `git status --short` and `git diff --check` again. Do not commit until the touched-file diff remains stable after formatting and validation.
- Immediately after committing, run `git status --short`. If a delayed formatter write changed a file from that completed task, inspect it and include the mechanical formatting in that same task before starting the next prompt. Never let known formatter residue drift into a later task's commit.

### VS Code Sandbox and Command Permissions

The agent can run all project commands, including commands that bind to ports or make outbound connections, such as Playwright E2E tests, `yarn docs:dev`, and `curl`.

If one of these commands hangs or cannot access the required resource, the command may be running with sandbox restrictions instead of full permissions. Stop the command and ask the user for permission to rerun it with the required access. Do not retry the same command or minor variations inside the sandbox.

### Token-Efficient Test Execution & Output Parsing

- **Unit tests, typechecks, checks, E2E, and Lighthouse**: To run all tests across all monorepo packages (`pkg`, `docs`, `create`, `extensions/vscode-bascik`, `adapters/cloudflare`, `adapters/netlify`, `lsp`, `skills-tests`), use `yarn test:all`. For unit tests only, use `yarn unit:all`. For the long-running integration suite, use `yarn integration:all` (`pkg`, `docs`, and `skills-tests`). For the linear-time checks, use `yarn linear-time:all` (`pkg`, `lsp`, and `skills-tests`).
- **E2E tests**: Playwright E2E tests are configured in package scripts (`yarn pkg:e2e`, `yarn pkg:e2e:dev`, `yarn pkg:e2e:prod`, `yarn adapter:cf:e2e`, `yarn e2e:all`) with `--reporter=line` output to preserve context tokens. `yarn e2e:all` includes static build, live dev server, production HTTP/1.1, production HTTP/2, docs, and Cloudflare adapter configurations.
- **Efficient output parsing**:
  - Always check the overall status first: **Did it pass or fail?**
  - If all tests pass, stop immediately: do NOT read or print out lists of passing test names.
  - If a test fails, parse and inspect ONLY the specific failure stack trace, expected vs received values, and error line numbers. Ignore all preceding passing output.

### Repeatable Benchmarking & Compiler Comparisons (`pkg/bench/`)

When optimizing the compiler or measuring before-and-after speed differences, use the harness in `pkg/bench/` (documented publicly at `docs/content/internals/benchmarking.md` and internally at `pkg/bench/README.md`):

- **Never use `git stash` to compare against a baseline.** Build an immutable baseline compiler snapshot in a detached `git worktree` under a mode-`0700` `/private/tmp` directory, then remove the worktree.
- **Same-path paired builds are required for HTML byte parity:** `deriveInstanceId` hashes absolute source paths, so comparing two separate fixture directories changes instance IDs. Use `yarn workspace @bascik/bascik profile:compare` to alternate `baseline` and `candidate` compilers on the **same** private fixture path while verifying `byteIdentical: true` across all emitted HTML files.
- **Standard three-tier benchmark matrix:**
  1. **Dedicated pipeline fixture (`--fixture pipeline`):** `yarn workspace @bascik/bascik profile:compare --fixture pipeline --baseline <baseline>/pkg --candidate <candidate>/pkg --mode build --rounds 5 --site-url https://example.com --report-dir "$REPORT_DIR"`. Generates a 25-page, 10-component, 1,000-instance site exercising IDs, element/`#id` CSS rules, `aria-*`/`href="#..."` references, `data-bascik-attr-*`/`data-bascik-prop-*` bindings, and external package build scripts (`marked`).
  2. **Starter site (`create-bascik`):** Scaffold into `/private/tmp` with `node create/dist/index.js starter-site -y --no-install --no-dev`, link workspace `node_modules` entries (keeping `.cache` private and `@bascik/bascik` as a symlink), and run `profile:compare --project <starter-site> --rounds 5`.
  3. **Full `docs` site (build and live dev edits):** Run `yarn workspace @bascik/bascik profile:compiler --tools control --modes dev --edits --seed-cache --rounds 3 --compiler <compiler>/pkg --report-dir "$REPORT_DIR"` for dev live-edit latency (`diskMs`), or `profile:compare` on a private `docs` copy for cold/warm multi-worker builds.
- **Microbenchmarks:** Run `yarn pkg:bench` (`pkg/bench/transpile.bench.ts`) for isolated throughput benchmarks, or import baseline and candidate `dist/lib/*.js` modules into a single Node process for direct interleaved function comparisons.
- **Differential and profile inspection tools:** Use `yarn workspace @bascik/bascik profile:fuzz --baseline <built-pkg>` for seeded, shrinking baseline-versus-candidate checks, and `profile:summary <capture.cpuprofile>` for read-only CPU self/inclusive and hot-line summaries. Keep their options and limitations in `pkg/bench/README.md` rather than duplicating them here.
- **Clean up private directories:** Always remove temporary `/private/tmp` benchmark roots and detached worktrees once measurements are recorded.

### Test Framework: Vitest 5

The project uses **Vitest 5** (`"vitest": "^5.0.3"`). Behavior that affects how tests are written here:

- `clearMocks` defaults to `true`: call history is cleared before every test (implementations are kept). Never assert on calls recorded in a `beforeAll`, a setup file, or at module top level.
- `vi.mock()`, `vi.unmock()`, and `vi.hoisted()` must be at module top level; nested calls throw. Use `vi.doMock()` when a mock must be registered inside a test.
- Unawaited `.resolves` / `.rejects` assertions fail the test. Always `await` them.
- `-t` matches the `>`-joined full name (`-t 'suite > test'`), not a space-joined one.
- Inline projects inherit the root config (arrays merge). `pkg/vite.config.js` excludes `bench/**` from the `integration` and `linear-time` projects' benchmarks for this reason.
- `vite` is a peer of `vitest` and Yarn does not install peers, so every workspace that runs Vitest lists `vite` in `devDependencies`.
- Benchmarks use the `bench` test-context fixture: `test("name", async ({ bench }) => { await bench.compare(bench("a", fn), bench("b", fn)); })`. The top-level `bench()` import is gone.

These mock rules (from Vitest 4) still apply:

- `vi.clearAllMocks()`, `vi.resetAllMocks()`, and `vi.restoreAllMocks()` also clear/reset/restore **module-level mocks** created via `vi.mock()`.
- If `vi.mock()` factories return `vi.fn()` created inline (e.g. `() => ({ exec: vi.fn() })`), those instances are recreated on each reset, severing the reference stored in test-file variables like `const mockExec = exec`.
- The fix is `vi.hoisted()`: declare shared `vi.fn()` instances there, then reference them in both the factory and the test body. The `vi.hoisted()` callback runs before the hoisted `vi.mock()` factories, so the same instance is always used.
- When mocking a module whose functions are captured via `promisify()` (or any closure), the mock must use `vi.hoisted()` so the promisified wrapper always closes over the same `vi.fn()` instance, not a stale one from a previous factory run.
- Use `mfn.mockReset()` in `beforeEach` instead of `vi.clearAllMocks()` / `vi.resetAllMocks()` to avoid module-mock recreation.
- Read the Vitest 5 migration guide before writing or debugging tests: https://vitest.dev/guide/migration

## Naming Conventions

Always choose clear, unambiguous names. When something could be confused with another concept, add the disambiguating word rather than abbreviating. Examples:

- `isProdServer` (there is both a dev server and a prod server)
- `BASCIK_PROD_SERVER` (the env var mirrors the concept)
- Prefer the full word over a contraction when the shorter form is ambiguous in context

## TypeScript Type Checking

```sh
npx --prefix pkg tsc -p pkg/tsconfig.json --noEmit
```

`create/`, `docs/`, `extensions/vscode-bascik/`, `adapters/cloudflare/`, `adapters/netlify/`, and `lsp/` have their own tsconfigs; check them when editing files in those packages (or run that workspace's `typecheck` script):

```sh
npx --prefix create tsc -p create/tsconfig.json --noEmit
npx --prefix pkg tsc -p docs/tsconfig.json --noEmit
npx --prefix extensions/vscode-bascik tsc -p extensions/vscode-bascik/tsconfig.json --noEmit
npx --prefix adapters/cloudflare tsc -p adapters/cloudflare/tsconfig.json --noEmit
npx --prefix adapters/netlify tsc -p adapters/netlify/tsconfig.json --noEmit
npx --prefix lsp tsc -p lsp/tsconfig.json --noEmit
```

Fix all errors before finishing. Do not suppress errors with `// @ts-ignore` or `as any` when a proper type fix is straightforward.

## Spelling and Quality Check Extensions

- This repository uses standard **American English** spelling rather than British English spelling (e.g., use `color`, `behavior`, `initialize`, `recognize`, `defense`, `gray`, `centered`, etc.).
- Maintain clean source code and documentation by running `codespell` to check for spelling errors.
- Web standards are checked using `webhint`.
- Recommended extensions are configured in `.vscode/extensions.json`. Install both `Codespell.ai` (`codespellai.codespellai-vscode`) and `webhint` (`webhint.vscode-webhint`) in VS Code for automated spelling and web quality checks.
- Code spelling, quality, and static analysis checks are integrated into the pre-push workspace checklist, the `pre-push` skill (`.github/skills/pre-push/SKILL.md`). Running `yarn check:spelling` (`codespell`), `yarn check:standards` (`webhint`), and static analysis (Jelly and Semgrep if installed) via CLI is part of the required pre-push routine.
- `yarn check:spelling` covers `pkg/src`, `docs/content`, `docs/src`, and `create/src` only. It does **not** scan `extensions/vscode-bascik/`, `adapters/cloudflare/`, `adapters/netlify/`, `lsp/`, or `skills/`; run codespell directly on those paths if you edit them.
