---
name: bascik-verify-page-publication
metadata:
  internal: true
description: "Checks dev page publication ordering by running the real pageProcessing, processPageBatch, selectivelyProcessPages, processAllPages and removePage in pkg/src/lib/processing.ts (with mem.ts, page-transpile.ts, coalesced-run.ts, compilation-events.ts and a mirror of the watch.ts page and component watchers) under every order in which their awaited I/O can finish, so that memory, reloads and dist/ never go back to older content and a deleted page is never stored again. Use when a change touches page generations, claims, isCurrentGeneration, an await between a generation check and mem.storePage, queueTranspiledPageWrite, removePage, coalesceRuns, withCompilationPublisher, or the pageProcessing, removePage, rebuildAllPages and selectivelyProcessPages calls in watch.ts."
---

# Verify Dev Page Publication Ordering

The dev server rebuilds a page from several jobs at once: a save (`pageProcessing`), a component rebuild (`selectivelyProcessPages` into `processPageBatch`), a full rebuild (`processAllPages`, serial or with page workers), a delete (`removePage`), and the boot compile. Their I/O finishes in any order. Generations (`processing.ts:526-561`) decide which job may publish. Unit tests pick a few orders by hand. This check runs **every** order.

The check is `pkg/src/lib/processing-publication.interleavings.test.ts`, a Vitest file that drives the real code with the explorer in `pkg/src/lib/interleavings.test-helper.ts`. There is no hand model: every I/O boundary the jobs await is a gate, one step releases one gate with one outcome (or fires one watcher action), and the explorer walks every schedule depth first, replaying each prefix from a fresh setup. It is TypeScript on purpose: the code itself is checked, the repo needs no Java, and the run is one Vitest command.

## What is verified

**The promise.** After you save or delete a page in dev, the page the dev server holds in memory, the reload it sends, and the file in dist/ never go back to content older than your newest save, and a deleted page is never stored again, whatever order the rebuild jobs finish in (`processing.ts:528-534`, `556-557`, `569-571`, `1463-1467`, `1567-1569`).

"Older" means built from an earlier page save, an earlier site-nav save, or without the site-footer after it was added. Each rule's exact sentence is in the `Rule` objects of the check (`NoStepBack` and the rest).

Checked after every step:

- **NoStepBack.** Memory never moves to content older than it holds for the page, and no reload announces content older than an earlier reload did. Harm if broken: the dev server and the open tab go back to a version you already replaced.
- **NothingStaleAfterEvent.** Once the watcher has reported a page save or a component edit, memory and the reload stream never take content built from an older page save or site-nav save. Harm if broken: right after you save, the tab reloads into what you had before.
- **DistNoStepBack.** The file in dist/ never moves to content older than it holds. Harm if broken: dist/ ends up older than memory, so `post` exec scripts and anything else that reads dist/ see stale output.
- **DeletedStaysDeleted.** After a delete, nothing stores or reloads the page with content from before the delete, and with no later save nothing stores or reloads it at all. Harm if broken: a page you deleted is served and reloaded again.
- **DistDeletedStaysDeleted.** Once a delete has removed the file from dist/, no write puts back content from before the delete, and with no later save no write puts the file back at all. Harm if broken: a deleted page stays in dist/.

Checked when nothing is pending:

- **SettlesFresh.** Memory and dist/ hold the newest saved content built with the newest component files, or nothing if the last page event was a delete. Harm if broken: the dev server stays on stale content until your next edit.
- **MemoryMatchesDist.** Memory and dist/ agree. Harm if broken: the browser shows one page while dist/ holds another.
- **LastReloadIsCurrent.** When memory holds content a job stored, a reload was sent after that store and announced it. Harm if broken: the open tab never reloads into the newest content.

**Bounds.** One page: a static `index.html`, an `index.html` whose saves keep, add or remove a `data-bascik-server` script, or a `[slug].html` route template with one route. At most two page saves, one delete (or a delete during boot), two edits of one component (site-nav), one component add (site-footer, which the page already uses), a re-create after the delete, and the boot compile. Serial and page-worker paths. With and without a component that has a build script (build-stamp), which is what opens the manifest wait. 40 scenarios, 10,560 schedules; every schedule runs to the end and nothing is pruned.

**Scenarios** (keys in `SCENARIOS`; the file header lists them by group):

- A save vs a component rebuild: `staticVsComponentRebuild`, `serverVsComponentRebuild`, `serverRemovedVsComponentRebuild` and `serverAddedVsComponentRebuild` (each `...Plain` is the control without a component build script), `templateVsComponentRebuild`, `staticTwoSavesVsComponentRebuild`, `staticTwoComponentEdits`.
- Two saves: `staticTwoSaves`, `templateTwoSaves`, `serverAddedTwoSaves`.
- A full rebuild: `staticVsFullRebuildSerial`, `staticVsFullRebuildWorkers`, `serverRemovedVsFullRebuildSerial` and `serverRemovedVsFullRebuildWorkers` (with `...Plain` controls), `componentEditVsFullRebuildSerial`, `componentEditVsFullRebuildWorkers`.
- Deletes: `staticSaveVsDelete` and `templateSaveVsDelete` (each with a re-create), `serverSaveVsDelete`, `serverDeleteVsComponentRebuild` (and `...Plain`), `staticDeleteVsFullRebuildSerial`, `templateFullRebuildVsDeleteSerial`, `templateFullRebuildVsDeleteWorkers`, `staticDeleteAddRecreate`.
- Boot: `staticBootSerial`, `staticBootWorkers`, `staticBootSaveSerial`, `templateVsBootSaveSerial`, `templateVsBootSaveWorkers`, `staticBootDeleteSerial`, `templateVsBootDeleteSerial`, `templateVsBootDeleteWorkers`.
- Three jobs, restricted with `when` to the orders that reach one guard or finding: `staticSaveComponentEditThenDelete`, `staticTwoSavesVsFullRebuildWorkers`, `componentEditVsFullRebuildThenSave`, `staticDeleteAddRecreate`.

**Not covered.**

- Pairs not explored: a delete vs a component rebuild of a static page or template; a static page delete vs a full rebuild on the worker path; a template save vs a full rebuild after boot; a save or delete during boot of a static page with workers; a component edit or add during boot; two deletes; a delete with two saves; a re-create of a server page; every other three-job mix.
- Several pages; templates whose routes change; a template with a server script; page build scripts, build-once scripts, inline stylesheets, `pipeline.watchPaths`, `processPagesDependentOnFile` and `processPagesImportingStylesheet`; the exec source observer (`watch-source.ts`) and boot failure recovery; compile errors and worker crashes (harness errors here); several worker jobs at once; path aliases (`processing-build.test.ts` covers them); the open-page and home-page lanes; what the browser fetches after a reload.
- Timing. Gates carry no time, and a file landing and its watcher event are one step. A real watcher reports a change or add only after the file has been stable 100 ms, and an unlink 100 ms after it (`watch.ts:199-202`). So every counterexample needs one job's wait to outlast about 100 ms, and each one prints that wait under "Timing:". Schedule counts are not probabilities.
- A component list load is one snapshot of the component files, and a page read returns one whole version.

**A pass covers these 40 scenarios at these bounds only.** It means every order satisfies every rule, except the breaks the known findings below explain, with their exact schedule and violation counts pinned.

## Run it

From the repo root, with the `.nvmrc` Node (26.13.0):

```sh
(cd pkg && yarn vitest run --project unit src/lib/processing-publication.interleavings.test.ts)
```

Expected: `Tests  59 passed (59)` in about 7 s: 40 scenarios, 17 replays of the known findings, the mirror check and the `INTERLEAVINGS_ONLY` check (plus an `INTERLEAVINGS_MUTANT` check when that variable is set). It also runs in `yarn pkg:unit` and CI, because the `unit` project includes it. Add `--silent=false` to see one line per scenario, such as `staticVsComponentRebuild: 25 schedules, 166 steps, longest 7, 32 ms; unexplained: none; findings: none`, and each known finding's counterexample.

Options (environment variables):

- `INTERLEAVINGS_ONLY=<part of a scenario key>` runs matching scenarios; a part that matches none fails.
- `INTERLEAVINGS_TRACE=1` prints every schedule with its final state.
- `INTERLEAVINGS_DISCOVER=1` with `--silent=false` credits every violation to any finding and prints `[schedules, violations]` per finding, to rewrite the ledger after a deliberate change.
- `INTERLEAVINGS_MUTANT=<id>` runs the suite against one mutation.

Guard re-run (about 6 minutes; mutated copies go to the OS temp folder and nothing under `pkg/src` is touched):

```sh
node pkg/src/lib/processing-publication.mutations.test-helper.ts            # all 48 mutations
node pkg/src/lib/processing-publication.mutations.test-helper.ts direct-check write-recheck
```

It ends with `every mutation as expected` and exit 0. An id that names no mutation fails at once, before the baseline runs. Each run writes to its own temp folder, so runs from several worktrees can overlap. `MUTATIONS_RECORD=1` prints what each mutation is caught by instead of judging it.

**Reading a failure.** The test name ends with the scenario key in brackets. The message is one of:

- `unexpected violation of <Rule> (<n> schedules)`: a break no known finding explains. This is a new bug or a harness gap (see below). It prints the rule's sentence, `What went wrong`, the shortest counterexample as numbered steps (`1. You save the site-nav component; the components watcher calls selectivelyProcessPages (watch.ts:477-486)`, `2. The component rebuild finishes loading component list L2 ...`), `State after the last step` (source, memory, dist/, reloads sent, what is still pending), and `Timing:` (which wait must outlast 100 ms).
- `known finding <id> breaks <Rule> in <a> schedules (<b> violations), but the ledger expects [x, y]`: a partial fix, a new variant of the bug, or a harness change. Re-read the printed counterexample before you touch the counts.
- `known finding <id> no longer breaks <Rule>: fixed? remove the knownFinding marker`: see "When a finding is fixed".
- `action ... never fired`, `gate kind ... was never released`, `witness ... was never reached`, `only <n> schedules ran`: the step that could break a rule, or a good outcome, stopped happening. A rule that holds this way proves nothing.
- `harness problem in "<scenario>": ...` (`replay diverged ... Some I/O on this path is not a gate`, an unexpected read, a compile or manifest still running when a step settled, a `console.warn`, a `build-error` event): the code now does something the harness does not gate or expect.
- The test `the code this check mirrors or fakes is unchanged` names the `watch.ts`, `transpile.ts` or `components.ts` excerpt (`MIRRORED`) that changed.

## Coverage record

**Last confirmed against the code at commit 09580bee.**

Covered files (the diff set): `pkg/src/lib/processing.ts`, `pkg/src/lib/page-transpile.ts`, `pkg/src/lib/component-manifest.ts`, `pkg/src/lib/mem.ts`, `pkg/src/lib/page-worker.ts`, `pkg/src/lib/coalesced-run.ts`, `pkg/src/lib/compilation-events.ts`, `pkg/src/lib/watch.ts`, `pkg/src/transpile.ts`, `pkg/src/lib/components.ts`, `pkg/src/lib/routes.ts`, `pkg/src/lib/build-scripts.ts`, `pkg/src/lib/worker-pool.ts`, `pkg/src/lib/file-system.ts`.

- **Run for real:** processing.ts 214-227, 257-313, 337-366, 388-413, 421-424, 526-561, 563-592, 644-707, 719-762, 803-832, 903-925, 1127-1245, 1246-1331, 1364-1401 (without the open-page lane), 1403-1420, 1458-1562, 1564-1586; page-transpile.ts 127-174 and 181-747; component-manifest.ts 574-591 and 829-866; mem.ts 116-290 and 310-329; page-worker.ts 52-228; coalesced-run.ts; compilation-events.ts 20-77.
- **Synced, not exercised:** `pageWriteIdle` (606-621, setup only); the open-page and home-page lanes (764-801, 1372-1377); failure branches (such as 1334-1362); `fitPagePool` growth; `isBuild` branches; zero-route expansion (367-386), build-once (394-397) and route pruning (414-419); `startManifestForServerPage`.
- **Gated (faked at the I/O boundary):** `node:fs/promises` `readFile`, `writeFile`, `rm` (`mkdir` resolves at once); `listPages`; `listComponents` and `invalidateComponentListCache` (a fake cache with the real rules: a new list per load, set when a load ends, no sharing of a load in flight); `executeRoutesScript` (one route); `executeBuildScripts` (a page's HTML unchanged; build-stamp's script runs inside the manifest gate), `collectAllScriptDeps` (`[]`); `WorkerPool` (the real worker listener on this thread). `config.ts` is a fixed dev config.
- **Mirrored, not run, and checked by the `MIRRORED` excerpt test:** watch.ts 133-136, 199-202, 367-378, 395-398, 404-405, 409-413, 434-435, 470-471, 481-483; transpile.ts 356-367; components.ts 276-278, 1105, 1424-1426. `PublicationWorld` in the check is the mirror.

### Steps

Each step is the code between two awaits. Actions are the watcher events, fired by the mirror as `watch.ts` would (their names are what `actionNames` and the vacuity messages use):

| Action (name in the scenario) | File and function                                                                                                  | Runs from the event to the next gate                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| save                          | watch.ts:400-406 `change` calls processing.ts `pageProcessing`                                                     | claim at 1467, queue entry at 1559; the job waits on the page queue (1468-1470), then `listComponents()` (1485) or the page read                                     |
| delete, delete during boot    | watch.ts:407-413 `unlink` calls `removePage` (1564-1586)                                                           | bump at 1570, `mem.removePage` at 1574, then the dist delete (1580 or 1584); during boot the path also goes into `pagesRemovedDuringBoot`                            |
| component edit                | watch.ts:477-486 `change` calls `selectivelyProcessPages` (903-924) and `processPageBatch`                         | cache cleared at 904, claim at 657-672, then the component list load at 674                                                                                          |
| component add, re-create      | watch.ts:467-476 and 391-399 `add` call `rebuildAllPages` (`coalesceRuns`, watch.ts:133-136) and `processAllPages` | cache cleared at 1130, then the pages listing (1145) and the component list load (1171-1175); a request during a run joins one trailing run (coalesced-run.ts:36-41) |
| boot                          | transpile.ts:356-363 `withCompilationPublisher` around watch.ts:367-378 `compileInitialSources`                    | `Promise.all([copyStaticAssets(), processAllPages()])`; reloads are held and emitted at transpile.ts:365-366                                                         |

Gates are one I/O completion each:

| Gate kind             | Await (file:line)                                                                            | Runs after it resolves, up to the next gate                                                                                                                                                                                                                    |
| --------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| page read             | page-transpile.ts:240 `readFile` in `transpilePage`; processing.ts:354 in `expandPageToJobs` | the rest of `transpilePage`, the check (731 batch, 1495 direct), `await devManifestForPage` (748, 1512), `mem.storePage` (741, 1505), the write queued (753-759, 1518-1524), the reload (761, 1525). A template read runs to `await executeRoutesScript` (366) |
| server-script scan    | processing.ts:220 `readFile(..., "utf8")` in `pageSourcesHaveServerScripts`                  | the early dev manifest start (1199-1204); touches nothing the rules observe                                                                                                                                                                                    |
| pages listing         | processing.ts:1145 `listPages`                                                               | the page list and the worker pool start (1145-1162)                                                                                                                                                                                                            |
| component list load   | components.ts:1101-1427 `listComponents` on a cache miss                                     | the cache set (1424-1426), then the caller: `processAllPages` expands every page (1216-1227) and claims (serial 1411 into 657-672) or captures (workers 1259-1267); `processPageBatch` and `pageProcessing` go on to the page read                             |
| routes script         | processing.ts:366 `executeRoutesScript`                                                      | jobs carry the template text as `preCleanedHtml` (407), routes recorded (421), then the caller's claim or capture                                                                                                                                              |
| manifest build script | component-manifest.ts:574-591 (build-stamp's script; build-scripts.ts:812-821)               | `devComponentManifest` resolves (281-286), then the waiting stores (741, 1311, 1505) with no second check, their writes and reloads                                                                                                                            |
| worker result         | processing.ts:1278 `pool.run`                                                                | the check at 1282, `mem.storePage` (1311, manifest at 1318), the write (1323-1329), the reload (1331)                                                                                                                                                          |
| dist write            | page-transpile.ts:149 `writeFile` (with the `mkdir` at 132)                                  | the rest of `writeTranspiledPage`, queue cleanup (583-587), then the next queued write's re-check (572-577)                                                                                                                                                    |
| dist delete           | file-system.ts:765 `rm` via `deleteDistFile`                                                 | the rest of `removePage`; after boot, the unlink handler's `rebuildAllPages` (watch.ts:411-413)                                                                                                                                                                |
| static assets copy    | watch.ts:368-370 `copyStaticAssets`                                                          | the end of boot: `removePage` for pages deleted during boot (372-377), the trailing rebuild, then the held reloads (transpile.ts:365-366)                                                                                                                      |

**Why each step is atomic.** Node runs each I/O completion as its own macrotask and drains every microtask it starts before the next one. The explorer releases one gate and waits one `setImmediate` turn, so when the turn returns every job is blocked on a gate or done. On these paths nothing between two gates does other I/O: `transpilePage` returns early for these pages (page-typescript.ts:112-113, typescript.ts:1121-1125, `inlineStyles` off at page-minification.ts:67-69, build-scripts.ts:801-804); `mem.storePage` has no await before the store; `withOpenFileSlot` and `coalesceRuns` use microtasks only; nothing between `mkdir` and `writeFile` touches shared state. The harness enforces this rather than assuming it: a stray macrotask makes a replay diverge, and a compile still between its read and its check, or a manifest still running in a scenario without a component build script, when a step settles is a harness problem. Two waits are not gates: `releasePagePool` waiting for worker threads (1053-1067, 1384-1388), and the `post` exec phase before the boot flush (a reload is judged by what memory holds when it is sent).

### Guards

Each row is one mutation in `processing-publication.mutations.test-helper.ts`, removing that guard alone. "Fails" is what the runner requires to fail (a rule that breaks with no finding to explain it, unless noted).

| Mutation                         | Guard (code)                                                                | Fails when removed                                                                                                                    |
| -------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `batch-check`                    | batch stores only while current, processing.ts:731                          | NothingStaleAfterEvent in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                          |
| `worker-check`                   | worker result stored only while current, 1282                               | NothingStaleAfterEvent in `staticVsFullRebuildWorkers`, `staticTwoSavesVsFullRebuildWorkers`                                          |
| `direct-check`                   | save stored only while current, 1495                                        | DeletedStaysDeleted in `staticSaveVsDelete`; NothingStaleAfterEvent in `staticVsComponentRebuild`                                     |
| `write-recheck`                  | queued write dropped when superseded, 572-577                               | DistDeletedStaysDeleted in `staticSaveComponentEditThenDelete`; DistNoStepBack in `serverRemovedVsComponentRebuild`                   |
| `batch-write-no-generation`      | batch write carries its claimed generation, 758                             | DistNoStepBack in `serverRemovedVsComponentRebuild`; DistDeletedStaysDeleted in `serverDeleteVsComponentRebuild` (1)                  |
| `worker-write-no-generation`     | worker write carries its captured generation, 1323-1329                     | DistNoStepBack in `serverRemovedVsFullRebuildWorkers` (1)                                                                             |
| `direct-write-no-generation`     | save write carries its enqueue generation, 1518-1524                        | DistNoStepBack in `serverAddedVsComponentRebuild`; DistDeletedStaysDeleted in `serverSaveVsDelete` (1)                                |
| `claim-dropped`                  | `processPageBatch` claims at all, 657-672                                   | SettlesFresh in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                                    |
| `claim-after-read`               | batch claims before reading, 657-672                                        | NoStepBack and NothingStaleAfterEvent in `staticVsComponentRebuild`                                                                   |
| `claim-at-dispatch`              | batch claims at entry, not in `runJob` (comment 651-656)                    | NoStepBack in `templateVsComponentRebuild`, `staticTwoComponentEdits`                                                                 |
| `claim-after-prereqs`            | batch claims before loading components and styles, 657-672 before 674-676   | NoStepBack in `staticTwoComponentEdits`; NothingStaleAfterEvent in `staticVsComponentRebuild`                                         |
| `direct-claim-at-dispatch`       | save claims when enqueued, 1463-1467                                        | NothingStaleAfterEvent in `staticTwoSavesVsComponentRebuild`, `staticTwoSaves`                                                        |
| `direct-claim-after-read`        | save claims before its read, 1467 before 1486                               | NothingStaleAfterEvent in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                          |
| `worker-capture-after-result`    | worker pass captures before dispatch, 1259-1267 before 1278                 | NothingStaleAfterEvent in `staticVsFullRebuildWorkers`, `staticTwoSavesVsFullRebuildWorkers`                                          |
| `worker-capture-unclaimed`       | an unclaimed page counts as generation 0, 1264                              | SettlesFresh in `staticBootWorkers`                                                                                                   |
| `direct-no-chain`                | save waits for the page queue, 1468                                         | DistNoStepBack in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                                  |
| `direct-no-register`             | save registers on the page queue, 1559                                      | NoStepBack in `templateTwoSaves`                                                                                                      |
| `write-no-chain`                 | write waits for the page queue, 565                                         | DistNoStepBack in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                                  |
| `write-no-register`              | write registers on the page queue, 589                                      | DistNoStepBack in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                                  |
| `direct-cleanup-unconditional`   | save removes only its own queue entry, 1555                                 | DistNoStepBack in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                                  |
| `write-cleanup-unconditional`    | write removes only its own queue entry, 585                                 | DistNoStepBack in `staticTwoSavesVsComponentRebuild`, `staticTwoSavesVsFullRebuildWorkers`                                            |
| `manifest-no-memo`               | one manifest promise per component list, 257-298                            | NoStepBack in `serverVsComponentRebuild` (1)                                                                                          |
| `component-edit-no-invalidate`   | a component edit clears the list cache, 904                                 | NothingStaleAfterEvent in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                          |
| `full-rebuild-no-invalidate`     | a full rebuild clears the list cache, 1130                                  | SettlesFresh in `staticDeleteAddRecreate`, `staticVsFullRebuildSerial`                                                                |
| `component-pages-not-selected`   | a component edit rebuilds the pages using it, 914                           | SettlesFresh in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                                    |
| `delete-bump`                    | `removePage` bumps the generation, 1570                                     | DeletedStaysDeleted in `staticSaveVsDelete`, `serverDeleteVsComponentRebuildPlain`                                                    |
| `delete-bump-late`               | the bump comes before any removal, 1570 before 1573-1585                    | DeletedStaysDeleted in `staticSaveVsDelete`, `serverDeleteVsComponentRebuildPlain`                                                    |
| `delete-memory`                  | `removePage` clears memory, 1573-1575                                       | SettlesFresh in `staticSaveVsDelete`, `staticDeleteAddRecreate`                                                                       |
| `delete-memory-late`             | memory is cleared before the rm await, 1573-1575 before 1577-1585           | DeletedStaysDeleted in `staticBootDeleteSerial`, `templateVsBootDeleteSerial`                                                         |
| `delete-no-rm`                   | `removePage` deletes the static page's file, 1584                           | SettlesFresh in `staticSaveVsDelete`, `staticDeleteAddRecreate`                                                                       |
| `delete-ignores-template-routes` | `removePage` deletes a template's recorded routes, 1577-1582                | SettlesFresh in `templateSaveVsDelete`, `templateVsBootDeleteSerial`                                                                  |
| `expansion-no-route-record`      | expansion records a template's routes, 421                                  | SettlesFresh in `templateSaveVsDelete`, `templateVsBootDeleteSerial`                                                                  |
| `batch-no-publish`               | batch reloads what it stored, 761                                           | LastReloadIsCurrent in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                             |
| `worker-no-publish`              | worker pass reloads what it stored, 1331                                    | LastReloadIsCurrent in `staticBootWorkers`, `staticVsFullRebuildWorkers`                                                              |
| `direct-no-publish`              | save reloads what it stored, 1525                                           | LastReloadIsCurrent in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                             |
| `batch-publish-outside-check`    | batch reloads only when current, 761 inside 731                             | NothingStaleAfterEvent in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                          |
| `worker-publish-outside-check`   | worker reloads only when current, 1331 inside 1282                          | NothingStaleAfterEvent in `staticVsFullRebuildWorkers`, `staticTwoSavesVsFullRebuildWorkers`                                          |
| `direct-publish-outside-check`   | save reloads only when current, 1525 inside 1495                            | NothingStaleAfterEvent in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                          |
| `direct-publish-always`          | a superseded save sends no reload, 1529-1531                                | NothingStaleAfterEvent in `staticVsComponentRebuild`, `serverRemovedVsComponentRebuildPlain`                                          |
| `coalesce-no-trailing`           | a request during a full rebuild gets a trailing run, coalesced-run.ts:37-41 | SettlesFresh in `staticSaveVsDelete`, `templateSaveVsDelete`                                                                          |
| `coalesce-no-trailing-reset`     | a request during the trailing run queues another, coalesced-run.ts:38       | SettlesFresh in `staticDeleteAddRecreate`                                                                                             |
| `mirror-end-of-boot-removal`     | end of boot removes pages deleted during boot, watch.ts:372-377 (mirror)    | weak guard: witness "end of boot removes what the boot compile stored" in `templateVsBootDeleteSerial`, `templateVsBootDeleteWorkers` |
| `watch-end-of-boot-removal`      | the same, in the real watch.ts:374                                          | weak guard: the `MIRRORED` excerpt test (watch.ts is mirrored, not run)                                                               |

(1) Caught only through `manifest-await-between-check-and-store`: no other await sits between those checks and the write's queueing. Once that finding is fixed, the runner's own text says these become `survives`.

Not guards, each stated in the runner: `worker-claims` (a fix of `worker-pass-shares-an-older-generation` that recounts `component-list-loaded-before-claim`), `fix1` (a scratch fix of `manifest-await-between-check-and-store`: re-check after the manifest await, with no unexplained break), `delete-keeps-template-routes` (1582; only recounts `dist-write-lands-after-delete`), `canonical-key` (540-541; survives because every path here is `src/pages/...`, and `processing-build.test.ts` catches it), `coalesce-no-running-reset` (coalesced-run.ts:29-31; survives, `coalesced-run.test.ts` catches it).

When these mutations were confirmed, `processing.test.ts` and `processing-build.test.ts` (and `coalesced-run.test.ts` for coalesced-run.ts) passed with `direct-check`, `write-recheck`, `delete-bump-late`, `delete-no-rm`, `direct-claim-at-dispatch`, `worker-capture-unclaimed`, `direct-no-chain`, `direct-no-register`, `write-no-chain`, `direct-cleanup-unconditional`, `write-cleanup-unconditional`, the three `*-write-no-generation` mutations, `worker-publish-outside-check`, `direct-publish-always` and `coalesce-no-trailing-reset`. This check is the only test of those guards.

## Known findings

The current code breaks the promise in these ways. Each is pinned in `LEDGER` with exact `[schedules, violations]` per rule and has at least one case in `REPLAYS`. They are bugs to report or fix, never rules to loosen. Product code was not changed to make the check pass.

1. **`manifest-await-between-check-and-store`** (since d6eea45c). Rules: NoStepBack, NothingStaleAfterEvent, DeletedStaysDeleted, SettlesFresh, MemoryMatchesDist. Steps: you edit site-nav; the component rebuild loads the new list and reads the page (v0, with a server script); its check at processing.ts:731 passes and it awaits `devManifestForPage` at 748. You save v1 without the script: the save claims, reads, passes 1495, needs no manifest, and stores and reloads v1. The manifest finishes, and the rebuild stores v0 at 741 with no second check and reloads at 761; its write is dropped by 572-577. Memory holds v0 and dist/ holds v1. The same gap is at 1282 to 1318 (worker) and 1495 to 1512 (a save's own manifest, against a second save or a delete). Harm: an older job stores and reloads older content over a newer save, stores a page you just deleted, or the old components after a component edit; memory disagrees with dist/ until the next save. Needs a component with a build script anywhere in the project and a page that has, or had, a server script; without one the `...Plain` controls pass. Timing: the read plus the manifest build must outlast about 100 ms, which in practice takes a cold or uncached build-script run or a backed-up libuv pool. Scenarios: `serverVsComponentRebuild`, `serverRemovedVsComponentRebuild`, `serverAddedVsComponentRebuild`, `serverDeleteVsComponentRebuild`, `serverSaveVsDelete`, `serverAddedTwoSaves`, `serverRemovedVsFullRebuildSerial`, `serverRemovedVsFullRebuildWorkers`.
2. **`template-read-before-claim`** (since e433165d). Rules: NoStepBack, NothingStaleAfterEvent, DistNoStepBack, SettlesFresh on a save; DeletedStaysDeleted, DistDeletedStaysDeleted, SettlesFresh, MemoryMatchesDist on a delete. Steps: a full rebuild, the boot compile or an earlier template save expands the template before it claims: `expandPageToJobs` reads v0 (354) and awaits the routes script (366). You save v1, or delete the template. The routes script ends and the job keeps v0 as `preCleanedHtml` (407); the serial path then claims above your event (1411 into 657-672), compiles v0 without a re-read (page-transpile.ts:236-237), passes its check, and stores, writes and reloads it. The worker path's capture (1259-1267) takes your generation. A template save claims a second time in its batch (1539 into 657-672), so with two saves the first is stored after the second. Harm: the saved template is overwritten with the older one, or a deleted template's routes come back in memory and dist/ until a restart. Timing: the routes script must outlast about 100 ms after the read; plausible, since it always does real I/O (routes.ts:483-491). Scenarios: every `template...` scenario except `templateVsComponentRebuild`.
3. **`component-list-loaded-before-claim`** (since e433165d). Rules: NothingStaleAfterEvent, NoStepBack, DistNoStepBack, SettlesFresh. Steps: a full rebuild clears the cache (1130) and starts its list load (1171-1175). You edit site-nav during that load: the edit's rebuild claims and loads a new list. The full rebuild's load ends with the old site-nav; serially, `processPageBatch(allJobs)` claims above the edit and stores the old component, and the edit's rebuild then fails 731; with workers, both share a generation and the last to land wins. Harm: the page keeps the old component until your next edit. Timing: the full rebuild's list load must take about 100 ms. Scenarios: `componentEditVsFullRebuildSerial`, `componentEditVsFullRebuildWorkers`, `componentEditVsFullRebuildThenSave`.
4. **`worker-pass-shares-an-older-generation`** (since e433165d). Rules: NoStepBack, DistNoStepBack, SettlesFresh. Steps: you save v1 and the save claims (1467) with the cached list (no site-footer). You add site-footer: the worker pass loads a list with it and captures the save's generation without claiming (1259-1267). Its result passes 1282 and is stored. The save's read lands, passes 1495, and stores v1 without the footer; its write chains behind the pass's and lands last. Harm: the component you just added disappears for good. Timing: as shown, practically unreachable (the save's single read would have to lose to every later I/O of the pass on libuv's FIFO pool); a realistic variant needs the older job's own list load, begun before the add, to outlast the pass. Scenarios: `staticVsFullRebuildWorkers`, `staticTwoSavesVsFullRebuildWorkers`, `serverRemovedVsFullRebuildWorkers` (and `...Plain`), `componentEditVsFullRebuildWorkers`.
5. **`component-list-cache-keeps-an-older-load`** (long-standing in components.ts). Rules: SettlesFresh, NothingStaleAfterEvent. Steps: a full rebuild starts list load L2. You edit site-nav: the cache is cleared (904) and load L3 starts, ends and is cached. L2 ends after it and overwrites the cache with the old site-nav, because components.ts:1424-1426 sets the cache whenever a load ends. A later page save takes the cached L2 (1485). Harm: every save publishes, and reloads, the old component until the next component edit. Timing: L2 must outlast about 100 ms plus L3. Scenario: `componentEditVsFullRebuildThenSave`.
6. **`dist-write-lands-after-delete`** (since 3b7529f7). Rules: DistDeletedStaysDeleted, SettlesFresh, MemoryMatchesDist. Steps: a save, full rebuild or boot compile stores the page and queues its write; the re-check (572-577) passes and `mkdir` and `writeFile` start. You delete the page: `removePage` bumps, clears memory and calls `rm` without waiting for the page queue (1564-1586). The `rm` lands, then the write lands and re-creates the file. Harm: the deleted page stays in dist/ while memory is empty, until the next build. Timing: from the job's read to `writeFile`'s open must exceed about 100 ms (a backed-up pool); the end-of-boot variant is a narrow race. Scenarios: `staticSaveVsDelete`, `templateSaveVsDelete`, `serverSaveVsDelete`, `serverDeleteVsComponentRebuild` (and `...Plain`), `staticDeleteVsFullRebuildSerial`, `templateFullRebuildVsDeleteSerial`, `templateFullRebuildVsDeleteWorkers`, `staticSaveComponentEditThenDelete`, `staticBootDeleteSerial`, `templateVsBootDeleteSerial`, `templateVsBootDeleteWorkers`.
7. **`boot-reload-sent-after-a-newer-save`** (since 24ba84c8, kept by c5a5ab17). Rule: NothingStaleAfterEvent. Steps: the boot compile stores v0 and calls `publishTranspiled`; the boot's publisher holds the reload (compilation-events.ts:71-77). You save v1; the save's job runs outside the publisher. Boot ends and transpile.ts:365-366 emits the held reload with no second check, while memory still holds v0. Then the save stores v1 and reloads. Harm: one reload into the old page after your save was reported (memory and dist/ are fine), against processing.ts:528-534. Timing: the save's compile must still run when boot ends; a long static assets copy makes it easy. Scenarios: `staticBootSaveSerial`, `templateVsBootSaveSerial`, `templateVsBootSaveWorkers`.

**When a finding is fixed**, the run fails with `known finding <id> no longer breaks <Rule>: fixed? remove the knownFinding marker`. Then, in the same change as the fix:

1. Remove that finding's entries from `LEDGER` in every scenario, and its constant and `faulty` predicate once nothing uses them.
2. Delete its cases in `REPLAYS`; their rules no longer break.
3. Remove its paragraph in the test file header and its entry in this list, and update the "Monotonic Publication" note in `docs/content/internals/server.md`.
4. Re-run the mutation runner. Mutations whose text depends on the finding change kind: after `manifest-await-between-check-and-store` is fixed, `batch-write-no-generation`, `worker-write-no-generation`, `direct-write-no-generation` and `manifest-no-memo` become `survives` and `fix1` goes; after `worker-pass-shares-an-older-generation` is fixed, `worker-claims` goes. Record each new kind with its `why`.
5. A partial fix shows as changed counts instead of "fixed?". Read the printed counterexample, then update the counts with `INTERLEAVINGS_DISCOVER=1`.

## When a change touches the covered code

1. See what changed since the sync commit:

   ```sh
   git diff 09580bee -- pkg/src/lib/processing.ts pkg/src/lib/page-transpile.ts pkg/src/lib/component-manifest.ts pkg/src/lib/mem.ts pkg/src/lib/page-worker.ts pkg/src/lib/coalesced-run.ts pkg/src/lib/compilation-events.ts pkg/src/lib/watch.ts pkg/src/transpile.ts pkg/src/lib/components.ts pkg/src/lib/routes.ts pkg/src/lib/build-scripts.ts pkg/src/lib/worker-pool.ts pkg/src/lib/file-system.ts
   git log --oneline 09580bee..HEAD -- pkg/src/lib/processing.ts pkg/src/lib/watch.ts pkg/src/lib/mem.ts pkg/src/lib/page-transpile.ts
   ```

   Also look for moved code: a covered function renamed, split or moved is still covered, and a new function that bumps or checks `pageGenerations`, calls `mem.storePage`, or queues a dev write is in scope.

2. Update the gates and actions so that each step still equals the code between two awaits. A new await on an explored path needs a gate (or a stated reason it cannot change what the rules observe); a new watcher call needs the mirror in `PublicationWorld` and its excerpt in `MIRRORED`; a moved line needs the line numbers in the header, the excerpts, the rule sentences and the mutation `edits` (each `find` text must occur exactly once).
3. Run the check (above). If it changed a covered path, run the mutation runner too.
4. On a failure, replay the printed steps against the real code, one at a time. The check runs real code, so decide which it is:
   - **Harness gap:** a step cannot happen in the code, or the code now awaits or calls something the harness does not gate or mirror (`replay diverged`, a harness problem, a changed excerpt). Fix the harness and say what was wrong.
   - **Real bug:** every step can happen. If your change introduced it, fix your change. If it was already there, report it as a finding: the steps in the code's words, the harm in one sentence, the commit that introduced it, and the wait that must outlast 100 ms. Then add it to `LEDGER` with exact counts and to `REPLAYS`, so the run stays strict while the bug is open.
5. Never weaken a rule, drop a scenario, lower `minSchedules`, or remove a witness to get a pass, and never change product code to make the check pass unless the change is the fix.
6. Move the sync commit (the bold line above and the "Coverage record" in the test header) only after you have confirmed that the check describes the code at the new commit: every changed line reviewed, gates and mirror updated, check and mutations as expected.

For changes that skipped this skill (merges, refactors, drift over many commits), use the pstack `/maintain-formal-verification-skill` as the upkeep loop.

## Changing the promise on purpose

When a change means the promise itself should change (for example, publishing a page before its generation check is intended, or a delete may leave dist/ until the next build):

1. Cite the evidence that it is intended: the doc comment in processing.ts, the tests, `CHANGELOG.md`, or the commit message.
2. Change the rule's `sentence` and its `check` in the test file together, and write the old wording, the new wording and the evidence in the change description. Keep the bounds unless the change makes them wrong; say so if you reduce one.
3. Re-run the check and the mutation runner, and break the new behavior once (a scratch edit, or a new entry in `MUTATIONS`) to show the changed rule can still fail.
4. Update this skill, the test header, the "Generation Ownership" section in `docs/content/internals/transpilation-pipeline.md`, and the "Monotonic Publication" bullet in `docs/content/internals/server.md`.
