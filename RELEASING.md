# Releasing

## Release checklist

Every release goes through one pull request and then `yarn release`:

1. **Changelog.** Move the bullets under `## [Unreleased]` in `CHANGELOG.md` to a new
   `## [<version>] - <YYYY-MM-DD>` section and add the comparison link at the bottom
   (`[<version>]: https://github.com/bascikdev/bascik/compare/v<previous>...v<version>`;
   the first release links its tag). The `/releases` docs page renders this file, so an
   empty or missing section shows on bascik.dev. Packages that did not change get no
   section of their own; their bullets name the package. A release with no new
   `@bascik/bascik` version gets a section named for its package, such as
   `## [create-bascik 1.1.1] - 2026-11-22`, with a comparison link between that
   package's tags (`[create-bascik 1.1.1]: .../compare/create-v1.1.0...create-v1.1.1`).
   Remove the `## [Unreleased]` heading when nothing is left under it.
   `yarn release` uses this section as the GitHub Release notes and refuses to push
   any tag when it is missing. The VS Code extension's own section is named
   `## [VS Code extension <version>]`.
2. **Versions and ranges.** Each package that changed should already have a new
   `version` from the pull request that changed it; `yarn check:versions` lists any
   package whose released version no longer matches what it ships. Packages that did
   not change keep their version and are not released. Then the ranges: every
   first-party range (`pkg/package.json` peer `@bascik/language-server`, both
   adapters' and `ai/`'s peer and dev `@bascik/bascik`, `BASCIK_RANGE` and
   `LANGUAGE_SERVER_RANGE` in `create/src/scaffold.ts`, `examples/starter-site/package.json`) states the oldest
   version the dependent needs, since npm installs the newest one it admits. A caret
   range such as `^1.0.0` already admits a new minor or patch, so leave it alone
   unless the dependent now needs the newer version, which makes the dependent a
   changed package too. Only a new major needs
   every range raised. A prerelease (such as `1.2.0-rc.1`) is not admitted by
   `^1.0.0` either, so a dependent that ships against one needs a range that names
   it, such as `^1.2.0-rc.1` (see `docs/content/internals/ci-cd.md`, "Release
   candidates"). `pkg/e2e/scripts/release-manifests.test.ts` fails when a range
   excludes a version. The `adapter-core-floor` CI job (stage 4) proves the adapters'
   floor: it runs both adapters' tests against the oldest `@bascik/bascik` their peer
   range admits, installed from npm (`yarn adapter:core-floor`). When it fails, the
   adapter uses something newer than its floor: raise the peer range to the release
   that added it. A release can also raise the floor to its own version, as 1.2.0 did
   for its security fixes; until that version is on npm, the job tests the workspace
   core packed with `npm pack` instead.
   The VS Code extension is the exception to "leave it alone": it compiles `lsp/src`
   into its VSIX instead of depending on `@bascik/language-server`, so a language
   server release that changes `lsp/src` comes with an extension release.
   Extension versions are plain `x.y.z`: an even minor publishes to the stable
   Marketplace channel (`ext-v`), an odd minor to pre-release (`ext-pre-v`).
3. **Docs sweep.** `grep -rn '<old version>' docs/content skills README.md pkg/README.md
create/README.md adapters/*/README.md` and fix what the bump left behind (install
   commands, example ranges, the `#v<tag>` the skills install from). The docs, READMEs,
   scaffold and skills always name the stable install commands (`npm create bascik`,
   `npm install @bascik/bascik`); a prerelease does not change them. Mention `@rc` only
   in the prerelease's own changelog section.
4. **Validate.** `yarn check:format`, `yarn check:spelling`, `yarn typecheck:all`,
   `yarn test:all`, and the `pre-push` skill (`.github/skills/pre-push/SKILL.md`), which
   regenerates the coverage JSON files. When the code has already passed CI and only the
   coverage files changed, commit them with `[skip ci]` (see the skill for the caveats).
5. **Merge into `main`** through a pull request. CI must be green on the branch; the
   merge deploys the docs and the demo Worker, so the site already shows the new version
   and release notes before the packages exist on npm. Keep that window short.
6. **Publish** with `yarn release` (below).
7. **After publishing**, see "After publishing".

## Release

Update package versions and dependent ranges, pass CI, and merge into `main`.
Then, with the `.nvmrc` Node, Git, and an authenticated GitHub CLI:

```sh
yarn release                       # Publish all seven artifacts
yarn release pkg lsp               # Publish only selected packages
yarn release create cloudflare netlify ai
yarn release extension             # Marketplace stable
yarn release extension --extension-pre
yarn release --latest               # Print npm dist-tag commands; does not release
yarn release pkg create --latest    # Print commands for selected npm packages
yarn release --dry-run             # Print tag-push commands without publishing
yarn release pkg --github-release  # Only create a missing GitHub Release for a pushed tag
```

1.0.0 bumps six artifacts, so the plain `yarn release` is its command, and `@bascik/ai`
(experimental, versioned from 0.1.0) joins it only once its version is on `main`. The
script refuses a tag that already exists, so a later release that leaves a package's
version alone must name the packages it does ship (for the first ai release alone:
`yarn release ai`).

Versions come from fetched `origin/main`, not your working tree. One pinned
commit ships in stages:

1. Language server + Bascik.
2. Scaffold + Cloudflare and Netlify adapters + generative UI (`@bascik/ai`).
3. VS Code extension.

The script waits for successful Actions runs and npm availability between stages.
Failures stop later stages. After the last stage it creates the GitHub Release from the
changelog section, since the release workflow only publishes the packages:

- When `@bascik/bascik` ships, one release, `Bascik <version>`, from `## [<version>]`.
  It becomes the repository's Latest release (a prerelease version is marked as a
  prerelease instead).
- Otherwise one release per package with its own section (`create-bascik 1.1.1`,
  `@bascik/ai 0.1.0`, `VS Code extension 1.0.3`). These never take Latest. A package whose bullets sit in
  a Bascik section ships inside that release's notes.

If creating the GitHub Release fails after the packages are out, rerun with the same
packages and `--github-release`: it pushes nothing and creates only the releases that
are missing for tags already on origin. `--dry-run` fetches `main` and prints commands without
pushing. CI independently rejects off-main tags with `.github/scripts/release-on-main.mjs`.

Existing tags are never replaced. Select only unreleased packages; their
dependencies must already be published or selected in an earlier stage.

Stable versions publish under the `latest` dist-tag, so `npm create bascik` and a plain
`npm install @bascik/bascik` get them. A prerelease (`1.1.0-rc.1`, `1.1.0-beta.1`)
publishes under the dist-tag named by its identifier (`rc`, `beta`), never `latest`, and
is installed on request with `@rc` or `@beta`. `--latest` is a command-generation
mode: it prints `npm dist-tag add <package>@<version> latest` commands for the
selected npm packages using versions from `origin/main`, and does not create
release tags or run npm. With no package selection, it prints commands for all
six npm packages and skips the Marketplace extension. Run the printed commands
locally to update the tags; this lets npm handle any interactive 2FA prompt.
Pointing `latest` at a prerelease means a plain `npm install` can install it, so only do
that on purpose.
Extension versions must be plain `x.y.z`; `--extension-pre` uses
`ext-pre-v<version>`. Use distinct versions for stable and pre-release uploads.

## After publishing

1. **GitHub Release.** `yarn release` created it; check that
   [Releases](https://github.com/bascikdev/bascik/releases) shows it, with Latest on
   the newest Bascik version. When it is missing, run `yarn release <packages> --github-release`.

2. **Prerelease dist-tags.** When a stable version follows a prerelease channel, point
   that channel at the stable version so old install commands keep working. Before 1.0.0,
   `npm create bascik@rc` and `@bascik/bascik@rc` were the documented commands for weeks,
   so 1.0.0 needs this once:

   ```sh
   for p in @bascik/bascik create-bascik @bascik/adapter-cloudflare @bascik/adapter-netlify @bascik/language-server; do
     npm dist-tag add "$p@1.0.0" rc
   done
   ```

3. **Verify as a user.** In an empty directory on the floor Node version
   (`nvm use 24.21.0`): `npm create bascik my-site -y -- --no-dev`, then `npm run lint`,
   `npm run build` with `BASCIK_SITE_URL` set, and `npm run e2e`. Check
   `npm view @bascik/bascik dist-tags` shows `latest` at the new version, and that the
   Marketplace stable channel lists the extension version (the pre-release toggle in VS
   Code must not be needed).
4. **Site.** The merge already deployed `/releases`; confirm it shows the new section and
   that the home page badge reads the new version.
5. **Stale artifacts.** `npm deprecate <pkg>@<version> "<reason>"` for any accidental
   publish. The `@bascik/adapter-netlify@0.0.0-stage` test publish must be deprecated
   once 1.0.0 is out (a maintainer with publish rights runs it; deprecating a version
   that is not `latest` leaves installs of newer versions alone):

   ```sh
   npm deprecate @bascik/adapter-netlify@0.0.0-stage "Test publish. Use @bascik/adapter-netlify@1."
   npm view @bascik/adapter-netlify dist-tags deprecated --json
   ```

## Repository settings (by hand, once)

Two GitHub rulesets live outside the repository files, so changes to them are commands a
maintainer runs. Both need an authenticated `gh` with admin rights, and `jq`.

**Protect the Netlify adapter tag.** The "Tag Rules" ruleset (id 24332486) lists every
release tag pattern except `adapter-netlify-v*`, so that tag can still be moved or
deleted. Add it:

```sh
gh api repos/bascikdev/bascik/rulesets/24332486 \
  | jq '.conditions.ref_name.include += ["refs/tags/adapter-netlify-v*"]
        | {name, target, enforcement, conditions, rules, bypass_actors}' \
  | gh api -X PUT repos/bascikdev/bascik/rulesets/24332486 --input -
```

**Protect the generative UI tag.** The same ruleset needs `ai-v*` as well. Run it
once (after the Netlify command above, if that one is still pending):

```sh
gh api repos/bascikdev/bascik/rulesets/24332486 \
  | jq '.conditions.ref_name.include += ["refs/tags/ai-v*"]
        | {name, target, enforcement, conditions, rules, bypass_actors}' \
  | gh api -X PUT repos/bascikdev/bascik/rulesets/24332486 --input -
```

**Require CI on `main`.** The "Protect Main" ruleset (id 20648919) has a required status
checks rule with an empty list, so a red CI run does not block a merge. Name the two gate
jobs. They report one result for all the suites that ran, and a skipped suite does not
fail them. Confirm the names first with
`gh api repos/bascikdev/bascik/commits/main/check-runs --jq '.check_runs[].name'`:

```sh
gh api repos/bascikdev/bascik/rulesets/20648919 \
  | jq '(.rules[] | select(.type == "required_status_checks") | .parameters.required_status_checks)
          = [{"context": "Verify Selected Unit and Integration Suites"},
             {"context": "Verify Selected End-to-End Suites"}]
        | {name, target, enforcement, conditions, rules, bypass_actors}' \
  | gh api -X PUT repos/bascikdev/bascik/rulesets/20648919 --input -
```

Read `DEPLOYMENT.md` ("One test run per commit") before adding any other required check:
a skipped job of the same name passes.

## First release of `@bascik/ai` (by hand, once)

The release workflow can publish `@bascik/ai`, but the package does not exist on npm yet,
and trusted publishing is configured per existing package. A maintainer with publish rights
does these steps once; none can be done from a checkout:

- [ ] **First publish.** From `ai/` on the merged commit, with the `.nvmrc` Node and an
      npm login that can publish under `@bascik`: `yarn pack --out /tmp/bascik-ai.tgz`
      (npm ignores `publishConfig.exports`, so never run a bare `npm publish` here), then
      `npm publish /tmp/bascik-ai.tgz --access public`. This is a manual publish of
      0.1.0 without provenance. The release script skips a version that is already on npm,
      so the `ai-v0.1.0` tag, if pushed afterwards, still succeeds.
- [ ] **Trusted publisher.** On npmjs.com, open `@bascik/ai` > Settings > Trusted
      publisher and add GitHub Actions: organization `bascikdev`, repository `bascik`,
      workflow filename `release.yml`, no environment. Later releases (0.1.1 and on)
      publish from CI with provenance.
- [ ] **Tag rule.** Add `ai-v*` to the "Tag Rules" ruleset (command under "Repository
      settings").
- [ ] **Verify.** `npm view @bascik/ai dist-tags` shows `latest`, and an empty project
      with `@bascik/bascik` installed runs `npm install @bascik/ai` then
      `npx bascik add @bascik/ai`.

## Failed releases

Inspect the failed run before retrying. Rerunning a job uses the workflow from
its original tagged commit, not current `main`. A failed tag can be deleted and
recreated on updated `main` **only if its version was never published**.
Published versions are immutable: bump the version instead.

For npm authentication failures, check the trusted-publisher fields and the
`npm publish` permission. Don't restore an expired token.
