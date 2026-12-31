# Deploying bascik.dev and the Adapter Demos

The docs and adapter demo deploy to Cloudflare from CI stage 5 in [.github/workflows/ci.yml](.github/workflows/ci.yml). Each Worker is defined by a `wrangler.jsonc`, and root scripts build, check and preview each one locally. The [template showcase](#template-showcase-workers) and [independent shop](#independent-shop) use separate workflows. Nobody deploys by hand, and Cloudflare Workers Builds is not used.

The user-facing version of the Cloudflare material is [docs/content/deployment/cloudflare.md](docs/content/deployment/cloudflare.md) (rendered at https://bascik.dev/deployment/cloudflare). The independent Netlify acceptance project is described below; it does not deploy through the Cloudflare jobs.

## Template Showcase Workers

[Template Workers](.github/workflows/template-workers.yml) builds from `create-bascik`'s current scaffold source, not a released npm starter. Each slug (`default`, `blog`, `docs`, `landing`, `portfolio`, `corporate`, `shop`, `reports`, `dashboard`) has two Workers:

| Worker                           | URL                                                                 | Deployed by                                                                                |
| -------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `bascik-template-<slug>`         | `https://template-<slug>.bascik.dev` (custom domain)                | Every push to `main` from a merged pull request                                            |
| `bascik-template-<slug>-preview` | `https://bascik-template-<slug>-preview.<account>.workers.dev` only | A manual dispatch from `main` with `lane=preview`; branch Preview versions from CI stage 5 |

The production Worker owns the custom domain, the same way the [adapter demo](#how-deploys-happen) owns `cloudflare-adapter.bascik.dev`; the generated `wrangler.jsonc` declares it with `custom_domain: true` and `workers_dev: false`. The preview Worker declares no routes. The shop template is a simulated checkout with fixture data; it does not use `shop.bascik.dev` or any of the independent shop's secrets, bindings, or services.

**Pull requests** build every registered template and run it in local workerd without Cloudflare credentials.

**A branch push** (CI stage 5, job `deploy-templates` in [ci.yml](.github/workflows/ci.yml)) uploads a Preview of each template the branch changed, under the same `pr-<number>` alias as the docs and adapter demos, and the Preview comment lists one row per template after the sites. The `changes` job picks the templates (`preview-templates`, from `.github/scripts/changed-workspaces.mjs`): a file under `create/src/templates/<slug>.ts` or `create/src/templates/<slug>/` previews that template, `create/src/scaffold.ts`, `create/src/templates.ts`, `create/src/default-icons.ts` or `template-workers.mts` previews all nine, and repo tests (`*.test.ts`), framework and adapter changes preview none. Each upload is `wrangler versions upload --preview-alias` to the template's preview Worker (`preview_urls: true`), at `https://<alias>-bascik-template-<slug>-preview.<account>.workers.dev`, with the preview D1 database for shop and reports; the production Worker and its custom domain are never touched. When the preview Worker does not exist yet, or was deployed before it had Preview URLs, the job runs `wrangler deploy` for it once and uploads again. The alias is computed with `bascik-template-dashboard-preview` reserved, so it fits every template's DNS label.

**A push to `main`** deploys all nine production Workers in a matrix. Each job checks that the commit came from a merged pull request, binds the pre-seeded D1 database (shop and reports), refuses a hostname attached to any other Worker or already present in DNS, checks that the commit is still the tip of `main`, runs `wrangler deploy`, and smoke-tests `https://template-<slug>.bascik.dev`. The first deploy creates the Worker and the custom domain and waits for its certificate, so its smoke test retries for up to five minutes. A commit pushed straight to `main` deploys nothing.

**A manual dispatch** from `main` redeploys one template to either lane:

```sh
gh workflow run template-workers.yml --ref main -f template=default -f lane=preview
```

The preview URL is in the run summary, with crawler access discouraged by `robots.txt`.

**D1.** Shop and reports read a pre-seeded fixture database per lane, bound as `DB`. CI only binds them; it never writes to them, and the templates' APIs only read.

| Database                             | Repository variable                 |
| ------------------------------------ | ----------------------------------- |
| `bascik-template-shop-db`            | `TEMPLATE_SHOP_PRODUCTION_D1_ID`    |
| `bascik-template-shop-preview-db`    | `TEMPLATE_SHOP_PREVIEW_D1_ID`       |
| `bascik-template-reports-db`         | `TEMPLATE_REPORTS_PRODUCTION_D1_ID` |
| `bascik-template-reports-preview-db` | `TEMPLATE_REPORTS_PREVIEW_D1_ID`    |

To reseed one after a template's fixture data changes, build the template (below) and run its seed SQL against the database:

```sh
(cd "$scratch/shop" && node scripts/seed-database.ts --sql) > seed.sql
cf d1 query <database-id> --sql "$(cat seed.sql)"
```

Never reuse the independent commerce shop's databases, secrets, or domain. Local smoke tests seed an isolated local D1 database instead.

For local verification after `yarn install --immutable`:

```sh
yarn pkg:build
yarn adapter:cf:build
yarn workspace create-bascik build
node --test .github/scripts/template-workers.test.mts
scratch="$(mktemp -d)"
node .github/scripts/template-workers.mts build default "$scratch"
node .github/scripts/template-workers.mts local-smoke default "$scratch"
```

## Independent Shop

The independent [shop application](shop/README.md) serves `shop.bascik.dev`.
Its [Shop workflow](.github/workflows/shop.yml) validates the application,
deploys draft-only PR feature environments, and deploys live production after
validated main pushes. The owner approved launch and attached the custom domain.
The baseline production config stays disabled; `package-production.ts --launch`
derives the strictly checked live config with the exact shop domain, enabled
checkout/fulfillment, and indexable public assets. Production resources and secrets
remain separate from docs and adapter demos. Stripe and Printful callbacks stay
at the stable production Workers.dev origin with their existing signing keys.

Production verification covered actual signed provider callbacks, a deployed
email received by the owner, and an Arizona apparel tax calculation, without
charging or manufacturing anything. Explicit redeploys use
`gh workflow run shop.yml --ref main -f deploy_production=true`.
The historical disabled-prelaunch lane must not be used on the active store.
Keep Shopify until legacy orders and rollback needs are resolved; see the
shop runbook for containment that preserves accepted payments and recovery.

Pushes and pull requests that change only `shop/**` run Shop validation, not
the main CI or CodeQL workflows. Mixed changes still run the main workflows.
For a mixed pull request whose latest commit only changes the shop, the
pull-request CI run covers the main checks that the filtered push would skip.
Scheduled CodeQL runs are unchanged.

## Netlify Adapter Acceptance Project

- Site: [netlify-adapter.bascik.dev](https://netlify-adapter.bascik.dev) (also available at [bascik-netlify-adapter.netlify.app](https://bascik-netlify-adapter.netlify.app)).
- Project ID: `268cf8fb-826b-421a-8a34-abd78bf9be1e`.
- Admin: [Netlify project](https://app.netlify.com/projects/bascik-netlify-adapter).
- Source: `adapters/netlify/e2e/fixture/`; configuration: its `netlify.toml`.
- Runtime: Node 26 (`NODE_VERSION` in the fixture `netlify.toml`, the same line as `.nvmrc`). Static output is `publish/`; generated function is
  `.netlify/v1/functions/bascik-pages.mjs`; an authored native function checks coexistence.
- Synthetic data only. No Identity users, database, OAuth providers, billing, or app secrets.
  The cookie is a short-lived transport-test marker, not an authenticated session.
- No Netlify Git repository connection is configured. Local acceptance tests run
  in CI stage 4. After every stage 4 job passes, the `deploy-netlify` job uploads
  a non-production alias deploy (`netlify deploy --alias <alias>`, never `--prod`)
  to `https://<alias>--bascik-netlify-adapter.netlify.app` and smoke-tests it.
  A merge to `main` deploys production (`netlify-adapter.bascik.dev`) with
  `--prod`, after the same merged-pull-request check as the Cloudflare jobs. The
  manual command below is the emergency path.

The PR preview table lists these three previews, all under one alias: `pr-<number>` when the branch has an open pull request in this
repository, so #120 gets `pr-120-bascik`, `pr-120-cloudflare-adapter` and
`pr-120--bascik-netlify-adapter`. A branch without one uses its branch alias.

CI needs the repository secret `NETLIFY_AUTH_TOKEN`, a Netlify personal access
token that can deploy the dedicated project; it reaches only the upload step. CI
uploads with `yarn workspace @bascik/adapter-netlify demo:deploy:preview`, because
`netlify-cli` is a devDependency of that workspace, not of the root.

Run from the monorepo root:

```sh
yarn adapter:nf:e2e
yarn adapter:nf:demo:deploy
yarn adapter:nf:demo:test
yarn adapter:nf:demo:logs
```

The deploy command builds current sources before uploading and pins `--site` to
the project ID above. It never uses an application's `.netlify/state.json`.
Do not substitute an application project ID, copy credentials into the fixture,
or run these commands from an application checkout. Authenticate the local
Netlify CLI as a project maintainer; tokens belong in the CLI's credential store
or a protected `NETLIFY_AUTH_TOKEN`, never in Git.

For local browsing, `yarn adapter:nf:demo:dev` uses offline Netlify Dev on ports
9877/9878 (plus its static server). The fixture is a Yarn workspace, selected with
`--filter` from the repository root. Explicit deploy directories prevent an
incorrectly selected workspace from uploading repository sources. The config
keeps the build base at the repository root and resolves publish/functions paths
from there. Without workspace selection, Netlify may serve static files but fail
to discover the generated/native functions. Generated `publish/`, `dist/` and `.netlify/`
directories are ignored. Do not build/deploy while the local suite owns them.

The same browser suite runs locally and hosted; only the exact cross-origin 403
assertion is hosted-only because Netlify Dev 27.14.2 retries 403 responses as
static paths and changes them to 404. The hosted check must pass before accepting
a release. See the [adapter README](adapters/netlify/README.md#developing-and-testing-this-adapter)
for coverage and preview-origin testing. `/failure`, `/api/failure`,
`/stream-failure`, and `/timeout` deliberately fail so logs and client error
behavior can be checked. Match `x-nf-request-id` to `request.start` and
`script.error`/`request.error` in logs; delivery can be delayed several minutes.

Netlify Database and Identity are not enabled for this fixture. A manual deploy
alias is not a Git branch deploy and does not automatically provision a database
branch. Add separate isolated integrations and provisioning checks if those
services become part of this test project's scope.

## The Two Deployments

| Site                                                                                 | Cloudflare resource                                                  | Defined in                                                                                       | Built by                                                                             |
| :----------------------------------------------------------------------------------- | :------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| Docs, [bascik.dev](https://bascik.dev)                                               | Worker `bascik`, assets only (no `main`)                             | [docs/wrangler.jsonc](docs/wrangler.jsonc)                                                       | `yarn pkg:build && yarn docs:build` into `docs/dist`                                 |
| Adapter demo, [cloudflare-adapter.bascik.dev](https://cloudflare-adapter.bascik.dev) | Worker `cloudflare-adapter`, static assets plus the generated Worker | [adapters/cloudflare/e2e/fixture/wrangler.jsonc](adapters/cloudflare/e2e/fixture/wrangler.jsonc) | `bascik --build --target cloudflare` in the fixture, into `dist/.bascik/cloudflare/` |

Both are in the account's zone `bascik.dev`, which uses Cloudflare nameservers (required for Worker custom domains).

### Docs: `docs/wrangler.jsonc`

- `name` `bascik`, `compatibility_date` `2026-08-23` (the date the Pages project used), no `main`, so no Worker code runs and asset requests are not billed as invocations.
- `assets`: `directory` `./dist` (resolved from the config file, so it is `docs/dist` from any working directory), `html_handling` `auto-trailing-slash`, `not_found_handling` `404-page`.
- `workers_dev: false`: bascik.dev is the only production host.
- `preview_urls: true` and `previews: {}`: Preview URLs for every uploaded version, and the block `wrangler preview` requires.
- The build writes `docs/dist/_headers` and `_redirects` (`docs/scripts/generate-pages-headers.ts`, rules in `docs/src/lib/pages-headers.ts`). Workers static assets reads both with the same syntax as Pages. The headers file includes a `https://:worker.:subdomain.workers.dev/*` rule with `X-Robots-Tag: noindex`. It is not needed: Cloudflare already adds that header to every `workers.dev` Preview and version URL (only Preview URLs on a custom domain lack it, and the docs Worker serves none). It is harmless and can stay. The file also keeps the `https://:project.pages.dev/*` noindex rule until the Pages project is deleted.

### Demo: `adapters/cloudflare/e2e/fixture/wrangler.jsonc`

- `name` `cloudflare-adapter`, `compatibility_date` `2026-08-01`, `compatibility_flags` `["nodejs_compat"]`.
- `routes`: `{ "pattern": "cloudflare-adapter.bascik.dev", "custom_domain": true }`. `wrangler deploy` replaces the Worker's custom domains with this list, so a domain added in the dashboard and not listed here is removed on the next deploy. `wrangler preview` never touches routes or domains.
- `workers_dev: false`, `preview_urls: true`, `previews: {}`.
- No bindings: the adapter adds `ASSETS`, `main: "worker.js"` and the computed `run_worker_first` when it writes `dist/.bascik/cloudflare/wrangler.jsonc`. The merge rules are in the user docs, under "How the build merges your config".
- The adapter E2E lane (`yarn adapter:cf:e2e`) builds the same fixture with `--target cloudflare-pages`, which ignores this file. Both builds write `adapters/cloudflare/e2e/fixture/dist/`, so do not run the demo build and the E2E lane at the same time.

### Scripts

Run from the repo root.

| Script                         | What it does                                                                    |
| :----------------------------- | :------------------------------------------------------------------------------ |
| `yarn docs:cf:dev`             | `wrangler dev` on the current `docs/dist` (build it first)                      |
| `yarn docs:cf:check`           | `wrangler deploy --dry-run` for the docs Worker                                 |
| `yarn docs:cf:preview`         | `wrangler preview`: a Preview named after the git branch                        |
| `yarn docs:cf:deploy`          | `wrangler deploy` to production. CI does this; see "Manual Deploy" below.       |
| `yarn adapter:cf:demo:build`   | builds `pkg`, the adapter, then the fixture with `--target cloudflare`          |
| `yarn adapter:cf:demo:dev`     | build, then `wrangler dev` in local workerd from the generated folder           |
| `yarn adapter:cf:demo:preview` | build, then `wrangler preview` from the generated folder                        |
| `yarn adapter:cf:demo:deploy`  | build, then `wrangler deploy` to production. CI does this; see "Manual Deploy". |

The workspace scripts behind them (`yarn workspace bascik-docs cf:*`, `yarn workspace @bascik/adapter-cloudflare demo:*`) run one step each. `docs:cf:dev` serves `docs/dist`; while `yarn docs:dev` owns that folder, serve a separate build with `npx wrangler dev --assets <dir>` from `docs/`. Run Wrangler from the folder that owns the config, or pass `--config`: `npx` from a folder without a `package.json` runs from the nearest workspace and loads that workspace's config.

## How Deploys Happen

CI runs on every branch push. On a branch other than `main`, it deploys a Preview of both Workers and of the Netlify adapter demo in stage 5, after every static, unit, integration and E2E job of that run has passed; nothing deploys when a test fails. A push to `main` is a merged pull request whose branch was already tested, so it skips stages 1 to 4 and only deploys both Workers and the Netlify adapter demo to production.

**Production deploys come only from pull requests merged into `main`.** Because `main` runs no tests, each deploy job on `main` checks, after its build and before the newest-commit check and Wrangler, that `github.sha` came from a pull request merged into `main`: it runs `gh api repos/<owner>/<repo>/commits/<sha>/pulls` with the job's `github.token` (the deploy jobs have `pull-requests: read` for this) and `.github/scripts/merged-pull-request.mjs` on the answer. While the answer is an empty list (GitHub can take a few seconds to link a fresh merge commit to its pull request), it asks up to three times, 10 s apart. A commit pushed straight to `main`, or one whose pull request merged into another branch, fails both deploy jobs with an error naming the commit, and nothing deploys. To fix it, put the change through a pull request; the next merge deploys everything on `main`. Branch pushes are not affected: their Previews upload as before. The [manual emergency deploy](#manual-deploy-in-an-emergency) is the only bypass.

| Event                                   | What CI does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| :-------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push to `main` (a merged pull request)  | No tests (the branch run tested it). Checks the commit came from a pull request merged into `main`, then `wrangler deploy` for `bascik` (job `deploy-docs`) and `cloudflare-adapter` (job `deploy-demo`) and `netlify deploy --prod` for the Netlify demo (job `deploy-netlify`), then checks `https://bascik.dev/`, `https://cloudflare-adapter.bascik.dev/catalog` and `https://netlify-adapter.bascik.dev/catalog`. Never a Preview.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Push to any other branch of this repo   | `wrangler versions upload --preview-alias <alias>` for both Workers, `netlify deploy --alias <alias>` for the Netlify demo, and a check of each Preview. The `preview-comment` job then writes the URLs to the run's job summary and, when the branch has an open pull request in this repo, writes their rows in the one [preview comment](#the-preview-comment-and-what-closing-removes). A branch without a pull request gets the summary only. A pull request opened after that job ran gets its rows, and its test shop, from [preview-comment.yml](.github/workflows/preview-comment.yml), which reruns those two jobs of the branch's newest push runs (`.github/scripts/preview-comment-on-open.mjs`, `actions: write` only). The shop comes only when the Shop workflow ran for the branch's newest commit; otherwise the next push that starts that workflow deploys it. |
| Pull request from a branch of this repo | Nothing: the stage 1 jobs skip, so every later job skips too. The branch's push run tests it, and its checks show on the pull request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Pull request from a fork                | Stages 1 to 4 test the merge commit. Stage 5 never runs on a `pull_request` event, and a fork's pull request gets no secrets anyway.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Tag push                                | Nothing: the `push` trigger lists only `branches: ["**"]`, which skips tags. `release.yml` handles them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Push in someone's fork of this repo     | Stages 1 to 4 only: the deploy jobs also check `github.repository == 'bascikdev/bascik'`, so a fork with Actions turned on does not fail on missing credentials.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

- **Docs-only pushes.** When every file changed since the branch left `main` is under `docs/content/`, the `changes` job outputs `docs-only: true`. The run then skips `jelly`, `semgrep`, `typecheck` and every test job except `standards`, `unit-docs`, `integration-docs` and `e2e-docs` (a chain, each needing the one before), and `deploy-docs` uploads its Preview once `e2e-docs` has passed. `preview-comment` then writes the docs row; the other sites keep their rows. `deploy-demo` and `deploy-netlify` skip, because their `if` still requires every stage 4 job. Anything else changed makes the run a full one; `ci-deploy.test.ts` covers both.
- **One test run per commit.** Without the stage 1 guard, a push to a branch with an open pull request would run CI twice: once for `push` and once for `pull_request`. The stage 1 jobs (`changes`, `jelly`, `semgrep`, `typecheck`, `standards`) carry `if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name != github.repository`, and every later job needs them directly or through another stage, so on a same-repo `pull_request` event the whole run skips: a job whose `needs` was skipped is skipped, not failed. The push run's check runs are on the branch's head commit, which is the pull request's head commit, so the pull request's Checks list shows them. It also lists the skipped jobs of the `pull_request` run under the same names; GitHub reports a skipped job as successful. The `main` ruleset requires no status checks today; if you add one, pick a check whose result you can confirm comes from the push run, because a skipped job of the same name passes.
- **A branch run tests the branch, not the merge.** The push run builds and tests the branch's own commit (`github.sha`), not `refs/pull/<n>/merge`. A branch that is behind `main` is tested without `main`'s newer commits until it is updated; the ruleset's "branches must be up to date" setting covers this for merges once a required check exists. A fork's pull request is still tested as the merge commit.
- **A Preview never touches production.** `wrangler versions upload` creates a new version with its own URL and leaves the deployed version, routes and custom domains alone. It is the generally available Versions feature, not the open-beta `wrangler preview`. The version message is `Preview <alias> at <sha>`.
- **Each row names the commit that was built**, `github.sha`, and when it was deployed. The `preview-comment` job finds the pull request with `GET /repos/bascikdev/bascik/pulls?head=bascikdev:<branch>&state=open` (a fork's branch of the same name has another owner, so it never matches), and edits only the comment that starts with the hidden marker and was written by `github-actions[bot]`. It is the only job of `ci.yml` with `pull-requests: write`.
- **The alias is per pull request, else per branch** (`.github/scripts/preview-alias.mjs`). When the branch has an open pull request in this repository (looked up with `gh pr list --head`), the name passed in is `pr-<number>`; otherwise it is `github.ref_name`. A branch name that is already lowercase `[a-z0-9-]`, starts with a letter and fits is used as is (`pre-release-20261026`). Any other name is lowercased, each run of other characters becomes one `-`, `b-` is prefixed when it starts with a digit, and a 6-character hash of the full branch name is appended (`collin/Foo` becomes `collin-foo-857f77`). The hash is added only when cleaning changed the name, so `feature/x` and `feature-x` get different aliases (`feature-x-<hash>` and `feature-x`) instead of overwriting each other's Preview, while a clean name stays readable. The alias is also shortened, before the hash, when `<alias>-cloudflare-adapter` would exceed one 63-character DNS label. Every push to the branch moves the same alias, so the URLs are `https://<alias>-bascik.<account-subdomain>.workers.dev` and `https://<alias>-cloudflare-adapter.<account-subdomain>.workers.dev` for the life of the branch. Both configs set `preview_urls: true`; Cloudflare adds `X-Robots-Tag: noindex` on `workers.dev` Preview URLs. The Previews go when the pull request closes. Nothing in CI removes those of a branch that never had one.
- **The URL comes from Wrangler's machine-readable output** (`WRANGLER_OUTPUT_FILE_PATH`, read by `.github/scripts/wrangler-preview-url.mjs`), and the job fails when the upload reports no alias URL. Each deploy job also appends its own URL to the job summary, so one Worker's URL is visible even when the other's upload failed.
- **Smoke checks** (`.github/scripts/smoke-test.mjs`, retried for about a minute): docs Preview `/` 200, `/components` 200, `/components/` 307, `/semantic-html` and `/name-attribute` 301, an unknown path 404; demo Preview and production `/`, `/catalog`, `/catalog-stream` 200; docs production `/`, `/components` 200 and `/semantic-html` 301.
- **A newer push to a branch cancels the older run.** The workflow's concurrency group is per ref, with `cancel-in-progress` on for every ref except `main`, so a second push to a branch cancels the first push's whole run, its Preview upload included. Runs on `main` each get their own group (`ci-main-<run id>`), because a shared group would cancel a pending `main` run whenever a third one queued.
- **Never an older commit over a newer one.** No deploy job has its own concurrency group. On a branch the workflow's group already allows one run at a time. On `main` a shared deploy group would hold only one pending deploy, so an older commit's deploy that queued later would cancel a newer commit's pending one, and the newest commit would never deploy; so `main` deploys never wait for or cancel each other. Runs also finish in any order: if commit X is pushed to `main` before Y but Y's tests finish first, Y deploys and X would deploy later and put older code live. So each deploy job runs `.github/scripts/newest-commit.mjs` right before Wrangler. It compares `github.sha` with the branch tip from `git ls-remote`, and when the branch has moved on, it skips the upload or deploy and the smoke checks with a notice. The newer run deploys instead, and the `preview-comment` job skips because it has no URLs. Two `main` deploys could only overlap if a newer commit were pushed, tested and deployed during the minute between an older run's check and the end of its `wrangler deploy`.
- **CI never asks before taking over a hostname.** Wrangler runs without a terminal in CI, and then `wrangler deploy` sets `override_existing_origin` and `override_existing_dns_record` when it attaches the custom domains in `routes` (Wrangler 4.152.0, `publishCustomDomains`). A hostname in `routes` that another Worker or a DNS record holds is taken over on the next push to `main`, without the prompt a local deploy shows. Add a hostname to a `routes` list only when you mean that.
- **The docs job checks out the full git history** (`fetch-depth: 0`), because `docs/scripts/generate-git-dates.ts` reads it for sitemap `lastmod` and article dates.
- The helpers are tested by `pkg/e2e/scripts/ci-deploy.test.ts` (run by `yarn pkg:unit` and the `unit-pkg` CI job). It also checks the five-stage job graph, and evaluates the workflow's own `if:` conditions for a push to `main`, a branch push, a tag, a same-repo pull request, a fork's pull request and a push in a fork, so a condition that would preview `main`, deploy from a pull request or a tag, or test a same-repo pull request twice fails it, as does a deploy job without the merged pull request check before Wrangler. When you add a stage 4 job, add it to the `needs` of both deploy jobs or that test fails.

## The Preview Comment and What Closing Removes

A pull request has one preview comment: a table with a row for each site, the shop included, with its links, its commit and when it was deployed (UTC).

- **Each workflow writes only its own rows.** `ci.yml` writes the docs, both adapter demos and the templates; `shop.yml` writes the shop. A site that failed or was not deployed keeps its older commit and time. `.github/scripts/preview-comment.mjs` reads the table from the comment, replaces its rows and writes the comment back.
- **One writer at a time.** Two at once could lose a row or post a second comment, so all three jobs that write it share the concurrency group `preview-comment` with `queue: max`, which keeps up to 100 waiting jobs instead of dropping them.
- **Closing a pull request, merged or not, removes what was made for it**: the shop's Worker, database, queues and Stripe sandbox webhook, the Netlify alias deploys, the Cloudflare Preview versions, and the `shop-preview` deployment records of its branch. The comment then says so. `preview-comment.yml` starts [preview-cleanup.yml](.github/workflows/preview-cleanup.yml) on `main`, because a pull request's own run must not hold the secrets. A deploy that ends after the closing starts it again.
- **Production stays.** A Cloudflare version is deleted only when its message is `Preview <alias> at <sha>` for that pull request and no listed deployment serves it. A Netlify deploy is deleted only when it carries that alias and is neither a production deploy nor the published one. Cloudflare has no way to delete an alias itself; its URL stops working when its version is gone.
- **What stays:** the test orders' Stripe sandbox payments and unconfirmed Printful drafts.
- **A step that fails stops no other.** The run ends red and names what is left. The comment names the sites whose removal did not finish, and the command to run it again, which is safe: `gh workflow run preview-cleanup.yml --ref main -f pr=<number>`.
- **Once a day** the same workflow removes leftovers of any closed pull request, such as one closed with a merge conflict, for which GitHub runs no `pull_request` workflow. It finds a pull request by the number in the names of its shop, versions and deploys, then removes what carries its branch's name too. One that left only Previews under the branch's name (made before it opened), or only deployment records, is not found; the command above removes those.
- **A reopened pull request** gets each preview back with that site's next deploy. Not every push deploys every site: a docs-only push deploys only the docs.
- **Until `preview-cleanup.yml` is on `main`**, GitHub cannot start it. Closing a pull request then removes nothing, and the run says so in a warning.

## Credentials

| Name                    | Kind (Settings > Secrets and variables > Actions) | Value                                         |
| :---------------------- | :------------------------------------------------ | :-------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Repository secret                                 | The deploy API token described below          |
| `CLOUDFLARE_ACCOUNT_ID` | Repository variable                               | The Cloudflare account that owns both Workers |
| `NETLIFY_AUTH_TOKEN`    | Repository secret                                 | Netlify token for the Netlify demo's Preview  |

Wrangler reads the first two from the environment. `ci.yml` sets them only on the Wrangler steps, never on the build or install steps, and never prints them. `preview-cleanup.yml` uses the two tokens to delete Previews. Each deploy job starts with a step that fails with a pointer to this file when either is missing.

The token (id `a535972bb41d83efb3d745a817321ea0`) is a custom API token with only:

- Account: **Workers Scripts: Edit** and **Account Settings: Read** on the account.
- Zone: **Workers Routes: Edit** on the zone `bascik.dev` (custom domains and routes on deploy).
- User: **Memberships: Read** and **User Details: Read** (Wrangler checks who it is running as).

It cannot change DNS, Pages, other zones or account members. To rotate it: Cloudflare dashboard > My Profile > API Tokens > the token with that id > Roll, then store the new value with `gh secret set CLOUDFLARE_API_TOKEN` (it prompts, so the value stays out of shell history). Check it with `curl -s -H "Authorization: Bearer $TOKEN" https://api.cloudflare.com/client/v4/user/tokens/verify` (`"status": "active"`). To set the account: `gh variable set CLOUDFLARE_ACCOUNT_ID --body <account-id>`.

## Manual Deploy in an Emergency

Only when CI cannot deploy (an Actions outage, or a broken workflow on `main`) and production must change now. This is the one documented bypass of the merged-pull-request rule above. Deploy from a clean checkout of the commit that should be live, normally `origin/main`, never from a branch with local changes:

```sh
git switch --detach origin/main && git status --short   # must print nothing
corepack enable && yarn install --immutable
export CLOUDFLARE_ACCOUNT_ID=<account-id>
export CLOUDFLARE_API_TOKEN=<token>                     # or run `npx wrangler login` from docs/ instead
yarn pkg:build && yarn docs:build && yarn docs:cf:deploy  # docs, Worker bascik
yarn adapter:cf:demo:deploy                               # demo: builds, then deploys cloudflare-adapter
```

Both use the repo's own Wrangler (`^4.152.0`, a workspace devDependency); do not run a downloaded `npx wrangler@latest`. Then run the read-only checks below, and re-run the failed CI deploy once CI works, so the next deploy again comes from CI.

To roll back instead, pick an earlier version: `npx wrangler deployments list` then `npx wrangler rollback <version-id>` from `docs/` (docs) or `adapters/cloudflare/e2e/fixture/dist/.bascik/cloudflare` after a demo build (demo). A rollback lasts until the next push to `main` deploys again.

## Verify (Read-Only)

None of these change anything:

```sh
cf workers get bascik                         # exists; "subdomain": enabled false, previews_enabled true
cf workers get cloudflare-adapter          # references.domains lists cloudflare-adapter.bascik.dev
cd docs && npx wrangler deployments list      # newest deployment: message "main at <sha>" from CI
npx wrangler versions list                    # Preview versions carry "Preview <alias> at <sha>"
curl -s -o /dev/null -w "%{http_code}\n" https://bascik.dev/                                 # 200
curl -s -o /dev/null -w "%{http_code}\n" https://cloudflare-adapter.bascik.dev/catalog         # 200
curl -s -o /dev/null -w "%{http_code}\n" https://cloudflare-adapter.bascik.dev/catalog-stream  # 200
```

For the demo, run the `wrangler` commands from `adapters/cloudflare` with `--config e2e/fixture/dist/.bascik/cloudflare/wrangler.jsonc` after `yarn adapter:cf:demo:build`. On a branch run, the `Publish Preview URLs` job summary links both Previews, and so does the Preview comment when the branch has a pull request; the `Deploy Docs` and `Deploy Adapter Demo` job logs show each smoke check.

## Setup History (2026-10-30)

Everything below was a one-time account change, done by the maintainer session with its own credentials. It is recorded here for context and rollback; nothing in it needs doing again.

1. **Credentials.** A user API token scoped to Workers Scripts write and Account Settings read on the account, Workers Routes write on zone `bascik.dev`, and Memberships and User Details read was created and stored as the repository secret `CLOUDFLARE_API_TOKEN` (token id `a535972bb41d83efb3d745a817321ea0`), with the repository variable `CLOUDFLARE_ACCOUNT_ID`. See [Credentials](#credentials) to rotate it.
2. **bascik.dev moved from Pages to the Worker `bascik`.** The custom domain was removed from the Pages project, the proxied `CNAME bascik.dev -> bascik.pages.dev` was deleted, and a `wrangler deploy` of `main`'s docs build created the Worker with `bascik.dev` as its custom domain (declared in `docs/wrangler.jsonc`). Downtime was a few seconds. `www.bascik.dev` still answers `301` to `https://bascik.dev` through a zone redirect.
3. **The Pages project `bascik` was deleted**, after deleting its 498 deployments (Cloudflare refuses to delete a project with many). `bascik.pages.dev` no longer resolves.
4. **The demo Worker was recreated as `cloudflare-adapter`**, matching its subdomain. The old Worker `bascik-streaming-test` was deleted, which also removed its Workers Builds Git connection, its build trigger, and its custom domain. A `wrangler deploy` of `main`'s demo build created `cloudflare-adapter` with `cloudflare-adapter.bascik.dev` as its custom domain (declared in `adapters/cloudflare/e2e/fixture/wrangler.jsonc`).

Both production Workers were deployed from `main` at the time, so pages that exist only on unmerged branches (such as `/catalog` on the demo) answer `404` until CI deploys `main` again. From now on only CI stage 5 deploys either Worker; neither is connected to Workers Builds.

**Rollback of the docs to Pages** would mean recreating a Pages project and its `CNAME`, then removing the `routes` entry from `docs/wrangler.jsonc` first, or the next CI deploy takes the hostname back.

## Worker Secrets

Neither Worker has secrets or bindings, and neither build needs a secret. If one ever does, set a runtime secret on the Worker, never in a config file:

```sh
cd docs && npx wrangler secret put <NAME>
cd adapters/cloudflare/e2e/fixture/dist/.bascik/cloudflare && npx wrangler secret put <NAME>
```

A build-time value goes in a GitHub Actions secret, passed to the build step's `env` only. Check runtime secrets with `cf workers secrets list --worker cloudflare-adapter` (or `--worker bascik`).

## Newsletter

The newsletter service (`newsletter.bascik.dev`, the `bascik-newsletter` Worker with a D1 database) is separate from the docs and the shop. It is defined by `newsletter/wrangler.jsonc` and deployed only by the Newsletter workflow from `main`, once the repository variable `NEWSLETTER_DEPLOY` is `true`. It is **not deployed yet**. [newsletter/README.md](newsletter/README.md) has the design, the first-time setup, and how to send a release email. The docs site shows the sign-up form only when `NEWSLETTER_API_URL` in `docs/src/lib/newsletter.ts` names the service, and then `TURNSTILE_SITE_KEY` beside it must name the Turnstile widget (the build fails otherwise).

## Shop Sandbox

The shop remains separate from both existing Workers. Its setup and remaining commerce gates are documented in [shop/README.md](shop/README.md). The authored shop configuration has no domain route and cannot take over the Shopify hostname.

Provisioning created only the `bascik-shop-sandbox` D1 database (`17c831f5-82a4-4094-ad10-5489830c6ae2`), `bascik-shop-sandbox-jobs` processing queue, and `bascik-shop-sandbox-dead` dead-letter queue in the existing Cloudflare account. All three shop migrations have been applied remotely. The GitHub environment `shop-sandbox` allows only `main`. No Worker, email service, or production database was deployed or created. The owner separately created Printful API store `19022802`; sandbox Stripe products/prices and read-only Printful template discovery are recorded in the shop runbook.

The Shop workflow publishes a complete self-contained Worker/assets/migrations artifact. A maintainer can request a disabled-commerce sandbox deployment with:

```sh
gh workflow run shop.yml --ref main -f deploy_sandbox=true
```

This requires the changes on `main` and a dedicated `SHOP_CLOUDFLARE_API_TOKEN` environment secret with Workers Scripts edit, D1 edit, Queues edit, and Account Settings read. The existing docs token is not replaced or reused. Only a successful Shop validation run can deploy, and automatic pushes/PRs never trigger this manual sandbox lane. Checkout, fulfillment, and customer email remain disabled. Production and domain cutover are separate owner-approved work after commerce verification.

The owner-supplied shop token is installed in the `shop-sandbox` GitHub environment. Active-token verification and read-only access checks for Workers Scripts, D1, and Queues succeeded. This disabled-commerce sandbox lane requires the shop changes merged into `main`.

### Shop PR feature environments

The Shop workflow also deploys **draft-only commerce previews** after successful validation on same-repository branch pushes with an open PR. This does not require merging. Pull-request events and forks never deploy or receive preview credentials. The script verifies the PR head is the exact push commit before provisioning anything.

Each PR gets `bascik-shop-pr-<number>` on Workers.dev, a separate `-db` D1 database, and `-jobs` / `-dead` queues. The `shop-preview` GitHub environment holds the dedicated Cloudflare token, Stripe sandbox key, Printful token, and order-token seed. CI imports the owner-prepared product template references, installs per-preview runtime secrets, creates its Stripe webhook, deploys and checks the URL. The next job writes the shop's row in the PR's [preview comment](#the-preview-comment-and-what-closing-removes).

Real Stripe sandbox payments exercise the signed callback and durable payment-to-draft handoff. Printful orders remain unconfirmed: test mode blocks the confirmation endpoint at the provider layer regardless of the fulfillment flag. No merchandise is produced and no customer email is sent. Shipment events are tested with signed v2 fixtures plus simulated provider responses; Printful's simulator does not support v2. See [shop/README.md](shop/README.md) for the exact safety behavior.

## Shop Production Prelaunch

The production D1 database is `bascik-shop-production-db`
(`6789dbf6-f32f-400b-ad4a-d5b590b7438d`), with separate queues
`bascik-shop-production-jobs` and `bascik-shop-production-dead`. All three
migrations and 24 validated mappings are installed; no sandbox customer
orders were copied. GitHub environment `shop-production` accepts only `main`
and holds dedicated live credentials and stable signing secrets.

The checked-in [production configuration](shop/wrangler.production.json)
targets `bascik-shop-production` at its Workers.dev origin, with both commerce
flags false and no custom-domain routes. The email binding restricts the sender
to `no-reply@bascik.dev`. This Worker is **not deployed yet**. After #129
merges, the owner can request:

```sh
gh workflow run shop.yml --ref main -f deploy_production_prelaunch=true
```

The lane validates first, checks live provider identity/prices, packages
isolated production bindings, installs runtime secrets, migrates D1, deploys,
and checks the exact closed-checkout 503 response plus signed no-order probes on both webhook routes. Local deployment is prohibited;
only a dry-run was performed. No route can replace `shop.bascik.dev`.

Live Stripe payments are available and copied apparel products/prices are
verified. Tax is active with **no live registrations**, so applicable
registration obligations remain an owner/adviser determination. Printful
billing was owner-confirmed. The live Stripe webhook is staged but disabled.
Printful v2 callbacks are staged from the previously empty token/app
configuration, with real signing credentials stored securely; its staged URL
cannot receive callbacks before deployment. Original Shopify configuration
was not overwritten. See [the shop runbook](shop/README.md) for safe
rechecks, key permissions, one-config-per-token constraints, and launch gates.

Production webhook delivery and the production email binding remain to be
tested after this disabled deployment. Do not enable commerce, manufacturing,
the Stripe webhook, or cut over the domain as part of this lane.

## Pages and Workers Differ Here

Measured for bascik.dev by comparing the Pages preview of the same commit with `wrangler dev` (the same asset code as production) and the production demo Worker:

- Trailing-slash and `.html` redirects are `307` on Workers; Pages used `308`. No setting changes it.
- Pages sends `Cache-Control: no-store` on every 404. Workers sends the path's `_headers` value (`public, max-age=0, stale-while-revalidate=86400` for page-shaped URLs), because `_headers` cannot match on status.
- Workers sends an `ETag` on HTML; Pages sent none.
- **Open:** every `@2x` image URL in `/assets/demos/` and `/assets/vscode/` (46 files, 87 references on 18 pages) gets a `307` to its `%40` spelling on Workers. Fix in the image helper in `docs/src/lib/md-renderer.ts` (encode the path segment; Pages serves `%40` too) before the cutover.
- `docs/scripts/generate-git-dates.ts` needs the full git history for sitemap `lastmod` and article dates. Pages cloned shallowly, so the script fetched the rest when `CF_PAGES=1`. The CI deploy job checks out the full history (`fetch-depth: 0`), so the dates are right without that.
- Web Analytics is a zone-level automatic setup (`lite` mode) and is injected at the zone edge, so it keeps working on the Worker. Verified on cloudflare-adapter.bascik.dev, a Worker on the same zone. It is not injected on `pages.dev` or `workers.dev`.
- The zone's browser cache TTL override (`max-age=14400` on files such as `robots.txt`) is a zone setting and applies to the Worker as well.
