/**
 * Dev page publication ordering, model checked on the REAL processing.ts.
 *
 * Promise: after you save or delete a page in dev, the page the dev server
 * holds in memory, the reload it sends and the file in dist/ never go back
 * to content older than your newest save, and a deleted page is never stored
 * again, whatever order the rebuild jobs finish in (processing.ts:528-534,
 * 556-557, 569-571, 1463-1467, 1567-1569).
 *
 * Run (about 8 s):
 *   (cd pkg && corepack yarn vitest run --project unit src/lib/processing-publication.interleavings.test.ts)
 * INTERLEAVINGS_ONLY=<scenario key part> runs some scenarios (a part that
 * matches none fails), INTERLEAVINGS_TRACE=1 prints every schedule with its
 * final state, INTERLEAVINGS_DISCOVER=1 credits every violation to any
 * finding and prints every counterexample and count instead of checking the
 * ledger (use it, with --silent=false, to update the ledger), and
 * INTERLEAVINGS_MUTANT=<id> runs the suite against a mutation (see "Guards").
 *
 * How it checks
 * ─────────────
 * There is no hand model. Every schedule runs the real `pageProcessing`,
 * `processPageBatch`, `selectivelyProcessPages`, `processAllPages` (serial
 * and worker paths), `removePage`, `transpilePage`, `buildComponentManifest`,
 * the real `MemoryStore` (mem.ts), the real page worker listener
 * (page-worker.ts), the real `coalesceRuns` (coalesced-run.ts) and the real
 * `withCompilationPublisher` (compilation-events.ts). Only the I/O they
 * await is replaced, by gates; interleavings.test-helper.ts explains a step
 * and why one `setImmediate` per step matches Node's event loop. Every
 * schedule runs to the end, and nothing is pruned. The gates, with their
 * fidelity:
 *
 * - page read: `readFile` of the page or template (page-transpile.ts:240,
 *   processing.ts:354). It returns any content the file had while the read
 *   was pending, or ENOENT if it was gone at some point, as a real read can.
 * - server-script scan: `readFile(…, "utf8")` (processing.ts:220), the same
 *   way. When no version of the page has a server script it resolves at
 *   once: every outcome is then `false` and its continuation does nothing.
 * - pages listing: `listPages` (processing.ts:1145) lists the page if it
 *   existed at some moment while the listing was pending.
 * - component list load: `listComponents` on a cache miss
 *   (components.ts:1101-1427) makes a new list object from the component
 *   files as they were at some moment while the load was pending. As in
 *   components.ts, the cache is set when a load ends (:1424-1426), cleared by
 *   `invalidateComponentListCache`, and a load in flight is not shared.
 * - routes script: `executeRoutesScript` (processing.ts:366) always finds
 *   one route (`post`); `cleanedHtml` is the template minus its routes tag,
 *   as routes.ts:389 cuts it.
 * - manifest build script: only in scenarios named "(a component has a
 *   build script)". The component list then also holds build-stamp, a
 *   component the page never uses, with a build script; the real
 *   `buildComponentManifest` runs it (component-manifest.ts:574-591), which
 *   waits on the build-script cache and child process I/O
 *   (build-scripts.ts:812-821), so the manifest ends in a later macrotask.
 *   One gate stands for all of that I/O: nothing the manifest build does
 *   touches what the rules observe until it resolves. Without a component
 *   build script the real manifest build runs at once and finishes within
 *   the step (a manifest still running when a step settles is a harness
 *   error), so the "(no component build script)" scenarios are the control.
 * - worker result: the real `createPageWorkerListener` compiles the page on
 *   this thread (its read is a page-read gate), and the message it posts
 *   reaches `pool.run` (processing.ts:1278) when this gate is released, as
 *   worker-pool.ts:361-362 delivers it.
 * - dist write: `writeFile` (page-transpile.ts:149) lands its bytes when
 *   released. The `mkdir` before it resolves at once: nothing between the
 *   two touches shared state, so the one gate covers both.
 * - dist delete: `rm` (file-system.ts:765), ENOENT when nothing is there.
 * - static assets copy: watch.ts:368-370 ends boot when both
 *   `copyStaticAssets()` and `processAllPages()` are done. The copy touches
 *   no page, so the gate opens when processAllPages returns; releasing it at
 *   once is the schedule in which the copy had already finished.
 *
 * Two waits are not gates. releasePagePool waits for the worker threads to
 * stop before processAllPages returns (processing.ts:1053-1067, 1384-1388):
 * at boot the static assets gate already lets anything happen between the
 * compile's end and the end of boot, and after boot a later return only
 * delays the next coalesced run, whose first reads (listing, list load)
 * are gates that see anything that landed while they were pending. And
 * the page's own `executeBuildScripts` returns its HTML unchanged
 * (build-scripts.ts:801-804; the pages have no build script).
 *
 * A job's generation check is observed where it runs: on the main thread
 * when `transpilePage` resolves (a reaction on the promise its caller
 * awaits, so it runs right before processing.ts:731 and 1495 and delays
 * nothing), and for a worker when its result lands. A compile still running
 * between its read and that moment when a step settles is a harness error,
 * so the compile and its check always share a step.
 *
 * The boot runs inside the real withCompilationPublisher, as transpile.ts:
 * 356-367 does: the boot compile's reloads (and those of the rebuild at the
 * end of boot) are held and sent once boot ends, and its queued writes are
 * joined before it does; jobs started by watcher events run outside it and
 * reload at once.
 *
 * The watcher is not loaded (it needs chokidar). The watcher mirror in
 * `PublicationWorld` calls what watch.ts calls for each event, citing the
 * lines; it is the one hand-written part. MIRRORED holds every excerpt of
 * watch.ts, transpile.ts and components.ts it copies or fakes, and a test
 * fails when one changes, so an edit there cannot pass unseen. Its actions:
 * "save" (change event, pageProcessing), "re-create" (add event after a
 * delete, a full rebuild), "delete" and "delete during boot" (unlink event,
 * removePage), "component edit" (a site-nav change,
 * selectivelyProcessPages), "component add" (site-footer appears, a full
 * rebuild; the page already uses `<site-footer>`, so the added component
 * changes its content), and "boot".
 *
 * Timing: a file landing and its watcher event are one step. A real
 * watcher reports a change or an add only once the file has been unchanged
 * for 100 ms, and an unlink 100 ms after it (awaitWriteFinish, watch.ts:
 * 197-205; chokidar's policy.js). So a job that read or listed something
 * before your event and acts after it must, in a real session, have kept
 * working for about 100 ms or more after its read. Gates carry no time,
 * so the explorer treats these orders as no harder to hit than any other;
 * each counterexample prints the waits it needs ("Timing:"), and each
 * finding below states its own.
 *
 * A failing job is a harness error, not a silent drop: a `build-error`
 * event, a watcher job that rejects, any console.warn or console.error that
 * EXPECTED_CONSOLE does not allow, and a store, reload or write whose
 * content the harness cannot read all fail the run, so a job cannot satisfy
 * a rule or a "drops a stale compile" witness by crashing.
 *
 * Isolation: modules load once. Each schedule has its own page folder
 * (`src/pages/w<n>/`), so processing.ts state keyed by page path
 * (generations, queues, template routes) never meets another schedule's, and
 * its component lists are new objects, so the manifest memo (a WeakMap on
 * the list) never matches another schedule's. Teardown removes the
 * schedule's pages from the shared `mem` and clears the sidecar and
 * ownership registries; a schedule always runs until nothing is pending.
 *
 * Scope
 * ─────
 * Every schedule of each scenario in SCENARIOS is run, and only those
 * combinations; the bounds are one page (static, or a one-route
 * `[slug].html` template), at most two saves, one delete, two component
 * edits, one component add and the boot compile. Explored (scenario keys):
 * - a save vs a component rebuild: static; a server page whose save
 *   removes or adds its script, each with and without a component build
 *   script, or keeps it, with one; template; two saves vs a component
 *   rebuild; two component edits.
 * - two saves: static, template, a page whose first save adds a server
 *   script.
 * - a save vs a full rebuild (a component add): static serial and workers,
 *   server page serial and workers (with and without a build script); a
 *   component edit vs a full rebuild, serial and workers.
 * - deletes: a save vs a delete (static and template, each with a re-create
 *   after the delete; a server page without one); a delete
 *   vs a component rebuild (server page, with and without a build script);
 *   a delete vs a full rebuild (static serial, template serial and
 *   workers); a delete, a component add and a re-create across three
 *   coalesced rebuilds.
 * - boot: the boot compile alone (static, serial and workers); a save
 *   during boot (static serial, template serial and workers); a delete
 *   during boot (static serial, template serial and workers).
 * - three-job scenarios aimed at one guard or finding, restricted with
 *   `when` and named so: a save and a component edit then a delete; two
 *   saves around a worker pass; a component edit during a full rebuild's
 *   list load then a save; the coalesced re-create.
 * Not explored (pairs within the bounds): a delete vs a component rebuild
 * of a static page or template; a delete vs a full rebuild of a static
 * page on the worker path; a template save vs a full rebuild after boot; a
 * save or a delete during boot of a static page on the worker path; a
 * component edit or add during boot; two deletes; a delete with two saves;
 * a re-create of a server page; and every three-job mix not listed above.
 *
 * Rules: NoStepBack, NothingStaleAfterEvent, DistNoStepBack,
 * DeletedStaysDeleted, DistDeletedStaysDeleted (checked after every step),
 * SettlesFresh, MemoryMatchesDist and LastReloadIsCurrent (checked when
 * nothing is pending); each has its sentence below. A rule returns every
 * violation in the history, each naming its culprits (the event that
 * caused it), and keeps being checked after it breaks. The findings ledger
 * credits a violation to a finding only when the finding's own faulty
 * events include every culprit, and a schedule with any violation no
 * finding claims fails the run.
 *
 * Findings (the ledger below keeps each scenario strict)
 * ────────
 * - manifest-await-between-check-and-store (d6eea45c). Needs a component
 *   with a build script anywhere in the project (the manifest covers every
 *   component) and a page that has, or had, a server script. The generation
 *   check runs before `await devManifestForPage(...)` and the store after it
 *   (processing.ts:731 -> 748, 1282 -> 1318, 1495 -> 1512), so a job whose
 *   manifest is still building stores over a newer save, stores a page
 *   deleted meanwhile, stores the old components after a component edit, or
 *   (two saves) stores the first save after the second was reported, and
 *   reloads the tab; memory then disagrees with dist/ until the next save.
 *   Without a component build script the gap never opens (the controls
 *   pass). Timing: the read plus the manifest build must outlast the
 *   watcher's 100 ms. With build-stamp's output cached that build is a few
 *   I/O round trips (two mkdirs per run, build-scripts.ts:812-816; the
 *   cache prune is throttled, script-cache.ts:39, 109), so in practice it
 *   needs a cold or uncached build-script run (a child process) or a libuv
 *   thread pool backed up behind a large rebuild (every mem.storePage
 *   queues brotli and gzip work there, mem.ts:258-277).
 * - template-read-before-claim (e433165d placed the claims after
 *   expansion; the template text is read during it and kept as
 *   preCleanedHtml, processing.ts:354/407, page-transpile.ts:236-237). A
 *   full rebuild or the boot compile expands every page before it claims
 *   (serial :1216-1227 then :1411 -> 657-672) or captures (workers
 *   :1259-1267), and pageProcessing's template branch claims a second time
 *   in processPageBatch (:1539 -> 657-672). A save or delete made during
 *   that expansion is overwritten with the old template (two template
 *   saves: the first is stored after the second was reported), or the
 *   deleted routes come back in memory and dist/. After boot nothing
 *   removes them until a restart; the end of boot runs removePage again
 *   (watch.ts:372-377), which clears memory, but in some orders the boot
 *   compile's write lands after that removal and dist/ keeps the route.
 *   Timing: the routes script, which always does real I/O (a mkdir and a
 *   temporary module, routes.ts:483-491), must outlast the 100 ms after the
 *   template read; plausible.
 * - component-list-loaded-before-claim (since e433165d, which put the claim
 *   after processAllPages' component list load). processAllPages loads the
 *   component list (processing.ts:1171-1175) before it claims (serial,
 *   :1411 -> 657-672) or captures (workers, :1259-1267). A component edit
 *   whose file lands while that load is reading claims first and rebuilds
 *   the page with the new component; the full rebuild then claims above it
 *   (serial: the edit's rebuild is dropped) or shares its generation
 *   (workers: the last to land wins) and stores the page with the old
 *   component, which stays until the next edit. Timing: the full rebuild's
 *   list load (a readdir and a read per component file,
 *   components.ts:1101-1110) must take 100 ms or more.
 * - worker-pass-shares-an-older-generation (e433165d). The worker pass
 *   captures each page's generation without claiming one
 *   (processing.ts:1254-1267), so a save or component rebuild that claimed
 *   before the pass started, and is still compiling with what it read then,
 *   passes its check too (:1495 or :731). When it lands after the pass, it
 *   overwrites newer content (here: the site-footer the user just added)
 *   for good. The comment at :1254-1258 assumes such a job is always the
 *   newer one. Claiming instead of capturing removes every such schedule,
 *   but it also lets the worker pass out-claim a newer component edit, so
 *   component-list-loaded-before-claim then lasts in more schedules
 *   (mutation worker-claims); both want the claim before the inputs load.
 *   Timing: as shown, the save's own read, issued first on libuv's FIFO
 *   thread pool in the change event's own turn, must finish after every
 *   later I/O of the pass (the listing, the list load, the worker's read
 *   and its message): practically unreachable. A realistic variant needs
 *   the older job's own component list load (a cache miss) to begin before
 *   site-footer landed and outlast the whole pass, or a page build script
 *   (not modeled).
 * - component-list-cache-keeps-an-older-load (components.ts:1405-1427). A
 *   component list load sets the cache when it ends, even when an
 *   invalidation came while it was loading. If a full rebuild's load began
 *   before a component edit and ends after the edit's own load, the cache
 *   keeps the old component, and every later page save publishes it (and
 *   reloads it after your component edit was reported) until the next
 *   component edit. Timing: the older load must outlast the watcher's
 *   100 ms and the edit's own load.
 * - dist-write-lands-after-delete (3b7529f7 queued dev writes after
 *   mem.storePage; removePage's `rm` is not on that queue). A queued write
 *   passes its generation re-check (processing.ts:572-577) and then runs
 *   mkdir and writeFile (page-transpile.ts:130-149); a delete in between
 *   bumps the generation, clears memory and removes the file
 *   (processing.ts:1564-1586) without waiting, so the write can re-create
 *   it. A full rebuild's write and a boot compile's write (static and
 *   template) show it as well as a save's. Timing: the job read the file
 *   before it was removed and the watcher holds the unlink 100 ms, so the
 *   time from that read to writeFile's open must exceed about 100 ms: a
 *   backed-up thread pool (many pages, the brotli and gzip work above).
 *   The end-of-boot variant is only a narrow race, since removePage at
 *   watch.ts:374 is not delayed by the watcher. How often it happens is not
 *   measured (schedule counts are not probabilities).
 * - boot-reload-sent-after-a-newer-save (24ba84c8 held the boot's
 *   publications and replays them after the post exec phase; c5a5ab17 kept
 *   that). The boot compile publishes each reload while its generation is
 *   current, but the boot's compilation publisher holds it
 *   (compilation-events.ts:71-77) and transpile.ts:365-366 sends it once
 *   boot ends with no second check, against processing.ts:528-534 ("the
 *   transpiled reload event [is] applied only if the job's generation is
 *   still the latest"). A save made after the boot compile stored the page
 *   and before boot ended makes the tab reload into the old page first, and
 *   into the save once its job stores; memory and dist/ are not affected.
 *   Timing: the save's compile must still be running when boot ends (after
 *   the static assets copy, the end-of-boot rebuild and the boot's writes),
 *   which a long static assets copy makes easy.
 *
 * The faulty-event predicates read what the harness observes (reads,
 * checks, stores, writes, events), not generations or claims, which the
 * harness cannot see. Most pick out their finding's mechanism (a store
 * across a manifest gate, a list load across a component event, a write
 * issued before a removal). template-read-before-claim's cannot see the
 * claim, so it credits any store, by a job that reads the template before
 * it claims, of a version it read that was no longer on disk at its check:
 * in the template scenarios a new bug with that same symptom would be
 * credited to it, and would show only as a change in its pinned counts.
 * For every finding the ledger pins both the schedules and the violations,
 * so such a change fails the run either way.
 *
 * Guards
 * ──────
 * Every guard this check relies on is a mutation in
 * processing-publication.mutations.test-helper.ts, with the exact reasons
 * the suite must fail for when it is removed, or why it cannot:
 *   node pkg/src/lib/processing-publication.mutations.test-helper.ts [id ...]
 * (about 6 minutes; mutated copies go to the OS temp folder, nothing under
 * pkg/src is touched). Each mutation has a kind: a "guard" must make a
 * rule break that no finding explains, a "weak guard" fails only through
 * the witnesses or other checks it lists (with why no rule can), a "fix"
 * must make the ledger say "fixed?" with no unexplained violation, and a
 * "not a guard" or "survives" says what the change does instead.
 *
 * Coverage record (sync commit 09580bee; move it forward only after
 * confirming this file still describes the code at the new commit)
 * - Exercised: processing.ts pageSourcesHaveServerScripts (214-227),
 *   devComponentManifest and devManifestForPage (257-313), expandPageToJobs
 *   (337-366, 388-413, 421-424), generation ownership (526-561),
 *   queueTranspiledPageWrite (563-592), processPageBatch (644-707, 719-762,
 *   803-832: the rest lane), selectivelyProcessPages (903-925),
 *   processAllPages (1127-1245; the worker path 1246-1331 and 1364-1401
 *   without its open-page lane; the serial path 1403-1420), pageProcessing
 *   (1458-1562), removePage (1564-1586); page-transpile.ts transpilePage
 *   (181-747) and writeTranspiledPage (127-174); component-manifest.ts
 *   buildComponentManifest (829-866) and its build-script branch (574-591);
 *   mem.ts storePage (116-290) and removePage (310-329); page-worker.ts
 *   handlePageWorkerMessage and createPageWorkerListener (52-228);
 *   coalesced-run.ts; compilation-events.ts withCompilationPublisher,
 *   trackCompilationWrite and publishTranspiled (20-77).
 * - Synced but not exercised: pageWriteIdle (606-621, setup only); the
 *   open-page and home-page lanes (processing.ts:764-801, 1372-1377); every
 *   failure branch, such as runWorkerJob's (1334-1362), which would be
 *   harness errors; fitPagePool growth; build-mode branches (`isBuild`);
 *   expandPageToJobs' zero-route branch (367-386), build-once scripts
 *   (394-397) and route pruning (414-419); startManifestForServerPage
 *   (build only).
 * - Mirrored, not run, and checked against MIRRORED: watch.ts 133-136,
 *   199-202, 367-378, 395-398, 404-405, 409-413, 434-435, 470-471, 481-483;
 *   transpile.ts 356-367; components.ts 276-278, 1105, 1424-1426.
 *
 * Not covered: several pages, and templates whose routes change; a template
 * with a server script (the manifest gap behind the template gap); build
 * scripts on the page itself, build-once scripts, inline stylesheets,
 * watched paths, processPagesDependentOnFile and
 * processPagesImportingStylesheet; exec watch (watch-source.ts) and boot
 * failure recovery; compile errors and worker crashes; a pool running
 * several jobs at once; path aliases (relative vs absolute, covered in
 * processing-build.test.ts); what the browser fetches after a reload (a
 * reload is judged by what memory holds when it is sent); a job that reads
 * a new file in the 100 ms before its watcher event (see Timing). A
 * component list load is one snapshot of the component files, and a page
 * read returns one whole version: a real load lists the folders and reads
 * each file at its own moment, and an editor's in-place write can be read
 * half done, so a load spanning two component events could mix states
 * (no scenario has one), and a torn read would give a compile error or a
 * broken page rather than older content.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ExplorerContext,
  GateOutcome,
  KnownFinding,
  Rule,
  RuleBreak,
  Scenario,
  Witness,
} from "./interleavings.test-helper.ts";
import type { ComponentList } from "./types.ts";

/** The fakes the module mocks call into: the current schedule's world. */
const hooks = vi.hoisted(() => ({
  current: undefined as undefined | PublicationWorld,
}));

const world = (): PublicationWorld => {
  if (!hooks.current)
    throw new Error("an I/O fake was called outside a schedule");
  return hooks.current;
};

vi.mock("./config.ts", () => ({
  shouldLog: () => false,
  BascikConfig: {
    base: "/",
    scoping: {
      scriptBlocks: false,
      inheritAttributes: true,
      attributes: { class: false, id: false, name: false },
      deduplicateCss: true,
      preserve: ["code"],
    },
    isBuild: false,
    minify: { html: false, css: false, js: false, identifiers: false },
    assets: { inlineStyles: false, exclude: [] },
    directory: {
      pages: "src/pages",
      components: ["src/components"],
      out: "dist",
    },
    pipeline: { watchPaths: [], workers: false },
    logging: {
      level: "error",
      requests: false,
      copies: false,
      deletes: false,
      transpiles: false,
    },
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const fakes = {
    readFile: (path: unknown, options?: unknown) =>
      world().readFile(String(path), options),
    writeFile: (path: unknown, data: unknown) =>
      world().writeFile(String(path), data as string | Uint8Array),
    mkdir: async () => undefined,
    rm: (path: unknown) => world().rm(String(path)),
  };
  return { ...actual, ...fakes, default: { ...actual, ...fakes } };
});

vi.mock("./file-system.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./file-system.ts")>()),
  listPages: () => world().listPages(),
}));

vi.mock("./components.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./components.ts")>()),
  listComponents: () => world().listComponents(),
  invalidateComponentListCache: () => world().invalidateComponentListCache(),
}));

vi.mock("./routes.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./routes.ts")>()),
  executeRoutesScript: (html: string) => world().executeRoutesScript(html),
}));

vi.mock("./component-manifest.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./component-manifest.ts")>();
  return {
    ...actual,
    buildComponentManifest: (
      list: ComponentList,
      config: Parameters<typeof actual.buildComponentManifest>[1],
    ) =>
      world().buildComponentManifest(list, () =>
        actual.buildComponentManifest(list, config),
      ),
  };
});

vi.mock("./build-scripts.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./build-scripts.ts")>()),
  executeBuildScripts: (html: string) => world().executeBuildScripts(html),
  collectAllScriptDeps: async () => [],
  clearBuildScriptCaches: () => {},
}));

// The real transpilePage, observed when it resolves: runJob and
// pageProcessing run their generation check right after that await, with no
// other await between (processing.ts:721-731, 1486-1495). The observer is a
// reaction on the very promise the caller awaits, registered before the
// caller's, so it runs immediately before the check and delays nothing.
vi.mock("./page-transpile.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./page-transpile.ts")>();
  return {
    ...actual,
    transpilePage: (...args: Parameters<typeof actual.transpilePage>) => {
      const compiled = actual.transpilePage(...args);
      void compiled.then(
        (result) => hooks.current?.onCompiled(!!result),
        () => hooks.current?.onCompiled(false),
      );
      return compiled;
    },
  };
});

// INTERLEAVINGS_MUTANT=<id> loads a mutated copy of the product file a
// mutation names (processing-publication.mutations.test-helper.ts).
vi.mock("./processing.ts", async (importOriginal) => {
  const id = process.env.INTERLEAVINGS_MUTANT;
  const { mutantPath } =
    await import("./processing-publication.mutations.test-helper.ts");
  const path = id ? mutantPath(id, "processing.ts") : undefined;
  return path ? import(/* @vite-ignore */ path) : importOriginal();
});

vi.mock("./coalesced-run.ts", async (importOriginal) => {
  const id = process.env.INTERLEAVINGS_MUTANT;
  const { mutantPath } =
    await import("./processing-publication.mutations.test-helper.ts");
  const path = id ? mutantPath(id, "coalesced-run.ts") : undefined;
  return path ? import(/* @vite-ignore */ path) : importOriginal();
});

vi.mock("./worker-pool.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./worker-pool.ts")>()),
  // `new WorkerPool(file, size, …)` returns the schedule's fake pool.
  WorkerPool: function WorkerPool(_file: string, size: number) {
    return world().createPagePool(size);
  },
}));

import {
  explore,
  expectExplored,
  formatViolation,
  replay,
  type Action,
} from "./interleavings.test-helper.ts";
import * as processingModule from "./processing.ts";
import {
  pageProcessing,
  pageWriteIdle,
  processAllPages,
  removePage,
  selectivelyProcessPages,
  templateToGeneratedRelativePaths,
} from "./processing.ts";
import { mem } from "./mem.ts";
import { eventEmitter } from "./events.ts";
import { withCompilationPublisher } from "./compilation-events.ts";
import * as coalescedRunModule from "./coalesced-run.ts";
import { coalesceRuns } from "./coalesced-run.ts";
import {
  MUTATIONS,
  mutantPath,
} from "./processing-publication.mutations.test-helper.ts";
import {
  createPageWorkerListener,
  type PageWorkerMessage,
} from "./page-worker.ts";
import { PAGE_WORKER_INIT_MESSAGE } from "./page-worker-messages.ts";
import { WorkerTaskError } from "./worker-pool.ts";
import { getDistPagePath, getRelativePath } from "./file-system.ts";
import { getHttpPath } from "./paths.ts";
import { serverSidecarRegistry } from "./server-sidecar.ts";
import { ownershipTracker } from "./ownership.ts";
import { BascikConfig } from "./config.ts";

// ─── Page and component content ──────────────────────────────────────────────

/**
 * What a page or a dist file holds: which page save and which site-nav save
 * it was built from, and whether it has the site-footer component, which
 * the page uses and the component add creates.
 */
interface Version {
  readonly page: number;
  readonly component: number;
  readonly footer: boolean;
}

/** The component files on disk. */
interface ComponentState {
  readonly nav: number;
  readonly footer: boolean;
}

const ROUTES_TAG =
  '<script data-bascik-routes>export default () => [{ params: { slug: "post" } }];</script>';
/** `cleanedHtml` as routes.ts:389 makes it: the one routes tag sliced out. */
const withoutRoutesTag = (html: string): string => {
  const at = html.indexOf(ROUTES_TAG);
  return at < 0 ? html : html.slice(0, at) + html.slice(at + ROUTES_TAG.length);
};
const SERVER_SCRIPT =
  '<script data-bascik-server>export default () => "<p>now</p>";</script>';
/** A component the page never uses, with a build script: the component manifest runs it (component-manifest.ts:574-591). */
const BUILD_STAMP =
  '<span class="stamp"><script data-bascik-build>export default () => "built";</script></span>';
const buildScriptPattern = (): RegExp =>
  /<script\b[^>]*\bdata-bascik-build(?![\w-])[^>]*>[\s\S]*?<\/script>/g;

const pageSource = (
  version: number,
  serverScript: boolean,
  template: boolean,
): string =>
  `${template ? ROUTES_TAG : ""}<!DOCTYPE html><html><head></head><body>` +
  `<main data-page-version="${version}">page</main><site-nav></site-nav>` +
  `<site-footer></site-footer>${serverScript ? SERVER_SCRIPT : ""}</body></html>`;

const componentListFor = (
  state: ComponentState,
  buildScript: boolean,
): ComponentList => ({
  "site-nav": {
    fileName: "src/components/site-nav.html",
    fileContent: `<nav data-component-version="${state.nav}">nav</nav>`,
  },
  ...(state.footer
    ? {
        "site-footer": {
          fileName: "src/components/site-footer.html",
          fileContent: '<footer data-footer="added">footer</footer>',
        },
      }
    : {}),
  ...(buildScript
    ? {
        "build-stamp": {
          fileName: "src/components/build-stamp.html",
          fileContent: BUILD_STAMP,
        },
      }
    : {}),
});

const versionOf = (content: string | Uint8Array): Version | undefined => {
  const text =
    typeof content === "string"
      ? content
      : Buffer.from(
          content.buffer,
          content.byteOffset,
          content.byteLength,
        ).toString("utf8");
  const page = /data-page-version="(\d+)"/.exec(text);
  const component = /data-component-version="(\d+)"/.exec(text);
  if (!page || !component) return undefined;
  return {
    page: Number(page[1]),
    component: Number(component[1]),
    footer: text.includes('data-footer="added"'),
  };
};

const showVersion = (version: Version | undefined | null): string =>
  version
    ? `page v${version.page} + site-nav v${version.component}${version.footer ? " + site-footer" : ""}`
    : "nothing";

const showComponents = (state: ComponentState): string =>
  `site-nav v${state.nav}${state.footer ? " and site-footer" : ""}`;

/** Built from older components than `than`: an earlier site-nav save, or no site-footer after it was added. */
const componentsOlder = (
  candidate: Version,
  than: ComponentState | Version,
): boolean =>
  candidate.component < ("nav" in than ? than.nav : than.component) ||
  (than.footer && !candidate.footer);

/** Older in any input: a page save, a site-nav save or the site-footer add behind what was there. */
const isOlder = (candidate: Version, than: Version): boolean =>
  candidate.page < than.page || componentsOlder(candidate, than);

const sameVersion = (
  left: Version | undefined | null,
  right: Version | undefined | null,
): boolean =>
  (!left && !right) ||
  (!!left &&
    !!right &&
    left.page === right.page &&
    left.component === right.component &&
    left.footer === right.footer);

const enoent = (path: string): Error =>
  Object.assign(
    new Error(`ENOENT: no such file or directory, open '${path}'`),
    {
      code: "ENOENT",
    },
  );

const capitalize = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

// ─── One schedule's world ────────────────────────────────────────────────────

interface PageVersionSpec {
  readonly serverScript: boolean;
}

interface PublicationOptions {
  readonly name: string;
  /** A dynamic route template (`[slug].html`) instead of a static page. */
  readonly template: boolean;
  /** `versions[0]` is on disk at the start; save n writes `versions[n]`. */
  readonly versions: readonly PageVersionSpec[];
  readonly saves: number;
  readonly deletes: number;
  readonly componentEdits: number;
  /** At most one: it adds the site-footer component, which the page uses. */
  readonly componentAdds: number;
  /** Start with nothing published: the first step is the dev server's boot compile. */
  readonly boot: boolean;
  /** `pipeline.workers`, which `processAllPages` reads (processing.ts:1131-1135). */
  readonly workers: boolean;
  /**
   * The component list also holds build-stamp, a component the page does
   * not use, with a build script. Building the component manifest then runs
   * that script (component-manifest.ts:574-591, which waits on the
   * build-script cache and child process I/O, build-scripts.ts:812-821), so
   * it ends in a later macrotask than the one that started it. Without it the
   * real manifest build finishes within the same step (no gate).
   */
  readonly componentBuildScript: boolean;
  /**
   * Restricts when the actions may fire, for a scenario aimed at one guard:
   * an action whose name is a key is enabled only while its predicate holds.
   * The scenario's name says so.
   */
  readonly when?: Readonly<
    Record<string, (world: PublicationWorld) => boolean>
  >;
  /** Overrides the action names that must fire (for a scenario that restricts them with `when`). */
  readonly actionNames?: readonly string[];
  readonly gateKinds: readonly string[];
  readonly witnesses: readonly WitnessName[];
  readonly minSchedules: number;
}

/** Where a job's generation check runs: pageProcessing (:1495), processPageBatch.runJob (:731) or runWorkerJob (:1282). */
type Site = "direct" | "batch" | "worker";

/** What happened, in order: the rules and the findings ledger read this log. */
type PublicationEvent =
  | { kind: "save"; version: number; recreate: boolean }
  | { kind: "delete" }
  | { kind: "component edit"; version: number }
  | { kind: "component add" }
  /** A page or template read finished with this source version (null when the file was gone); it started when the log had `startedAt` events. */
  | { kind: "read"; actor: string; version: number | null; startedAt: number }
  /** A pages listing finished; it started when the log had `startedAt` events. */
  | { kind: "listed"; actor: string; present: boolean; startedAt: number }
  | { kind: "list load started"; actor: string; list: number }
  /** listComponents returned the cached list `list`, which holds `held`, while the files were `components`. */
  | {
      kind: "list cache hit";
      actor: string;
      list: number;
      held: ComponentState;
      components: ComponentState;
    }
  | {
      kind: "list loaded";
      actor: string;
      list: number;
      components: ComponentState;
    }
  /** A job's generation check ran (its compile on the main thread, or its worker result landing), with the sources on disk then. */
  | {
      kind: "checkpoint";
      actor: string;
      site: Site;
      source: number | null;
      components: ComponentState;
    }
  | {
      kind: "store";
      route: string;
      version: Version | undefined;
      actor: string;
    }
  /** A reload announces what memory holds when it is sent; `source` is the index of the store that put it there (-1 when memory is empty). */
  | {
      kind: "reload";
      route: string;
      version: Version | undefined;
      actor: string;
      source: number;
    }
  | {
      kind: "dist write issued";
      route: string;
      write: number;
      actor: string;
      source: number;
    }
  /** A write landed; `source` is the index of the store whose content it carries. */
  | {
      kind: "dist write";
      route: string;
      version: Version | undefined;
      write: number;
      actor: string;
      source: number;
    }
  | { kind: "dist delete"; route: string; actor: string }
  /** The watcher mirror called removePage (the delete, or watch.ts:374 at the end of boot). */
  | { kind: "remove page" };

type SourceState = { version: number; serverScript: boolean } | null;

/** The states a file had while one read of it was pending. */
interface ReadWindow<T> {
  readonly seen: T[];
}

/** The last index before `before` whose event matches, or undefined. */
const lastBefore = (
  events: readonly PublicationEvent[],
  before: number,
  matches: (event: PublicationEvent) => boolean,
): number | undefined => {
  for (let index = before - 1; index >= 0; index--)
    if (matches(events[index])) return index;
  return undefined;
};

/** Console messages the code under test prints on these paths that are not failures. */
const EXPECTED_CONSOLE: readonly RegExp[] = [
  // A read that finds the file deleted (page-transpile.ts:262-264, processing.ts:358-360).
  /^\[bascik\] warning: Could not read page file /,
  // The page uses site-footer before the component add creates it.
  /^\[bascik\] Unresolved component tag in "[^"]+": <site-footer> /,
];

let worldCount = 0;

const MUTANT = process.env.INTERLEAVINGS_MUTANT || undefined;

class PublicationWorld {
  readonly folder = `w${++worldCount}`;
  readonly pagePath: string;
  /** Output pages (relative), each with its dist key. */
  readonly routes: readonly string[];
  readonly #distRoutes = new Map<string, string>();

  source: SourceState;
  components: ComponentState = { nav: 0, footer: false };
  readonly dist = new Map<string, Buffer>();
  readonly events: PublicationEvent[] = [];

  #componentCache: ComponentList | null = null;
  readonly #listIds = new WeakMap<ComponentList, number>();
  readonly #listContents = new WeakMap<ComponentList, ComponentState>();
  #listCount = 0;
  readonly #sourceWindows = new Set<ReadWindow<SourceState>>();
  readonly #componentWindows = new Set<ReadWindow<ComponentState>>();
  #poolInFlight = 0;
  #writeCount = 0;
  #manifestsRunning = 0;
  /** Actors whose compile has run its first build-script call but not resolved (see `onCompiled`). */
  readonly #compiling = new Set<string>();

  /** Generation checks per actor (with the site they ran at), stores and writes per actor, for the witnesses. */
  readonly checkpoints = new Map<string, { site: Site; count: number }>();
  readonly stores = new Map<string, number>();
  readonly writesIssued = new Map<string, number>();
  readonly watchErrors: string[] = [];
  readonly harnessErrors: string[] = [];
  readonly #outstanding = new Map<number, string>();
  #jobCount = 0;

  savesDone = 0;
  recreated = false;
  deletesDone = 0;
  editsDone = 0;
  addsDone = 0;
  booted = false;
  componentWatcherReady = false;
  /** watch.ts:214, 232-233: the boot flags. */
  initialScanDone = false;
  rebuildAfterBoot = false;
  readonly pagesRemovedDuringBoot = new Set<string>();
  /** Per job, the index of the event that started it (a save, a component edit, a full rebuild's start). */
  readonly startedAt = new Map<string, number>();
  /** Full rebuild runs (watch.ts:133-136) that started, and that finished. */
  rebuildsStarted = 0;
  rebuildsFinished = 0;
  readonly rebuildAllPages: () => Promise<void>;

  constructor(
    readonly options: PublicationOptions,
    readonly ctx: ExplorerContext,
  ) {
    this.pagePath = options.template
      ? `src/pages/${this.folder}/[slug].html`
      : `src/pages/${this.folder}/index.html`;
    this.routes = options.template
      ? [`pages/${this.folder}/post.html`]
      : [getRelativePath(this.pagePath, "pages")];
    for (const route of this.routes)
      this.#distRoutes.set(resolve(getDistPagePath(route)), route);
    this.source = {
      version: 0,
      serverScript: options.versions[0].serverScript,
    };
    // watch.ts:133-136: one full rebuild at a time, the rest folded into one more.
    this.rebuildAllPages = coalesceRuns(async () => {
      const actor = `full rebuild ${++this.rebuildsStarted}`;
      this.startedAt.set(actor, this.events.length);
      try {
        await this.ctx.runAs(actor, () => processAllPages());
      } finally {
        this.rebuildsFinished++;
      }
    }, this.onWatchError);
  }

  readonly onWatchError = (error: unknown): void => {
    this.watchErrors.push(
      error instanceof Error ? error.message : String(error),
    );
  };

  /** console.warn / console.error from the code under test: anything not expected is a harness error. */
  noteConsole(level: "warn" | "error", args: readonly unknown[]): void {
    const message = args
      .map((arg) => (arg instanceof Error ? arg.message : String(arg)))
      .join(" ");
    if (!EXPECTED_CONSOLE.some((pattern) => pattern.test(message)))
      this.harnessErrors.push(`console.${level}: ${message}`);
  }

  get #noun(): string {
    return this.options.template ? "template" : "page";
  }

  #actor(): string {
    return this.ctx.actor() ?? "setup";
  }

  #anyServerScript(): boolean {
    return this.options.versions.some((version) => version.serverScript);
  }

  #track(actor: string, promise: Promise<unknown>): void {
    const id = this.#jobCount++;
    this.#outstanding.set(id, actor);
    void promise
      .catch(this.onWatchError)
      .finally(() => this.#outstanding.delete(id));
  }

  #siteOf(actor: string): Site {
    return /^the save-\d+ job$/.test(actor) && !this.options.template
      ? "direct"
      : "batch";
  }

  /** The last store by `actor` of `route`, optionally with this content. */
  #storeIndex(
    actor: string,
    route: string,
    version?: Version,
  ): number | undefined {
    return lastBefore(
      this.events,
      this.events.length,
      (event) =>
        event.kind === "store" &&
        event.actor === actor &&
        event.route === route &&
        (version === undefined || sameVersion(event.version, version)),
    );
  }

  // ── I/O fakes ──

  #openSourceWindow(): ReadWindow<SourceState> {
    const window = { seen: [this.source] };
    this.#sourceWindows.add(window);
    return window;
  }

  #writeSource(state: SourceState): void {
    this.source = state;
    for (const window of this.#sourceWindows) window.seen.push(state);
  }

  #writeComponents(state: ComponentState): void {
    this.components = state;
    for (const window of this.#componentWindows) window.seen.push(state);
  }

  readFile(path: string, options?: unknown): Promise<unknown> {
    if (resolve(path) !== resolve(this.pagePath)) {
      this.harnessErrors.push(`unexpected read of ${path}`);
      return Promise.reject(enoent(path));
    }
    const utf8 =
      options === "utf8" ||
      (typeof options === "object" &&
        (options as { encoding?: string } | null)?.encoding === "utf8");
    const text = (state: NonNullable<SourceState>) =>
      pageSource(state.version, state.serverScript, this.options.template);
    if (utf8 && !this.#anyServerScript()) {
      // No version has a server script: the scan finds none whatever it
      // reads, and its result only decides an early manifest start.
      const state = this.source;
      return state
        ? Promise.resolve(text(state))
        : Promise.reject(enoent(path));
    }
    const actor = this.#actor();
    const window = this.#openSourceWindow();
    const startedAt = this.events.length;
    return this.ctx.gate({
      kind: utf8 ? "server-script scan" : "page read",
      label: utf8
        ? `${capitalize(actor)} finishes scanning the ${this.#noun} for server scripts`
        : `${capitalize(actor)} finishes reading the ${this.#noun}`,
      outcomes: () =>
        distinct(window.seen, (state) => state?.version ?? -1).map(
          (state): GateOutcome => ({
            label: state
              ? `it gets version ${state.version}`
              : "the file is gone",
            settle: () => {
              this.#sourceWindows.delete(window);
              if (!utf8)
                this.events.push({
                  kind: "read",
                  actor,
                  version: state?.version ?? null,
                  startedAt,
                });
              if (!state) throw enoent(path);
              return utf8 ? text(state) : Buffer.from(text(state));
            },
          }),
        ),
    });
  }

  listPages(): Promise<string[]> {
    const actor = this.#actor();
    const window = this.#openSourceWindow();
    const startedAt = this.events.length;
    return this.ctx.gate({
      kind: "pages listing",
      label: `${capitalize(actor)} finishes listing the pages folder`,
      outcomes: () =>
        distinct(window.seen, (state) => state !== null).map((state) => ({
          label: state
            ? `the ${this.#noun} is there`
            : `the ${this.#noun} is gone`,
          settle: () => {
            this.#sourceWindows.delete(window);
            this.events.push({
              kind: "listed",
              actor,
              present: state !== null,
              startedAt,
            });
            return state ? [this.pagePath] : [];
          },
        })),
    });
  }

  listComponents(): Promise<ComponentList> {
    const cached = this.#componentCache;
    if (cached) {
      this.events.push({
        kind: "list cache hit",
        actor: this.#actor(),
        list: this.#listIds.get(cached) ?? 0,
        held: this.#listContents.get(cached) ?? { nav: 0, footer: false },
        components: this.components,
      });
      return Promise.resolve(cached);
    }
    const id = ++this.#listCount;
    const actor = this.#actor();
    const window = { seen: [this.components] };
    this.#componentWindows.add(window);
    this.events.push({ kind: "list load started", actor, list: id });
    return this.ctx
      .gate<ComponentList>({
        kind: "component list load",
        label: `${capitalize(actor)} finishes loading component list L${id}`,
        outcomes: () =>
          distinct(window.seen, showComponents).map((state) => ({
            label: `it holds ${showComponents(state)}`,
            settle: () => {
              this.#componentWindows.delete(window);
              const list = componentListFor(
                state,
                this.options.componentBuildScript,
              );
              this.#listIds.set(list, id);
              this.#listContents.set(list, state);
              this.events.push({
                kind: "list loaded",
                actor,
                list: id,
                components: state,
              });
              return list;
            },
          })),
      })
      .then((list) => {
        // components.ts:1424-1426: cached when the load ends.
        this.#componentCache = list;
        return list;
      });
  }

  invalidateComponentListCache(): void {
    this.#componentCache = null;
  }

  executeRoutesScript(html: string): Promise<unknown> {
    const actor = this.#actor();
    const version = /data-page-version="(\d+)"/.exec(html)?.[1];
    return this.ctx.gate({
      kind: "routes script",
      label: `${capitalize(actor)}'s routes script (on version ${version}) finishes`,
      outcomes: () => [
        {
          label: "",
          settle: () => ({
            routes: [{ params: { slug: "post" } }],
            cleanedHtml: withoutRoutesTag(html),
          }),
        },
      ],
    });
  }

  /**
   * The real `buildComponentManifest`. With `componentBuildScript` it starts
   * once its gate is released: everything it does before its first build
   * script I/O, and everything after, touches nothing the rules observe, so
   * one gate stands for all of its I/O. Without it, it runs at once and must
   * finish within the step (the harness checks that).
   */
  buildComponentManifest<T>(
    list: ComponentList,
    build: () => Promise<T>,
  ): Promise<T> {
    this.#manifestsRunning++;
    const finished = () => this.#manifestsRunning--;
    const started = this.options.componentBuildScript
      ? this.ctx
          .gate({
            kind: "manifest build script",
            label: `The component manifest for L${this.#listIds.get(list) ?? "?"} finishes building, after build-stamp's build script (started by ${this.#actor()})`,
          })
          .then(build)
      : build();
    return started.finally(finished);
  }

  /**
   * `executeBuildScripts`. A page has no build script, so its HTML comes
   * back unchanged (build-scripts.ts:801-804); its first call is the start
   * of the page's compile after its read (page-transpile.ts:269), which
   * must resolve within the same step (`harnessProblem` checks that).
   * build-stamp's script (run only by the manifest build, inside its gate)
   * prints "built".
   */
  executeBuildScripts(html: string): Promise<string> {
    if (html.includes("data-page-version")) {
      this.#compiling.add(this.#actor());
      return Promise.resolve(html);
    }
    return Promise.resolve(html.replace(buildScriptPattern(), "built"));
  }

  /**
   * transpilePage resolved (see the page-transpile.ts mock): on the main
   * thread its caller runs its generation check next, with the sources on
   * disk now, and only when there is a result (processing.ts:731, 1491-1495).
   */
  onCompiled(withResult: boolean): void {
    const actor = this.#actor();
    this.#compiling.delete(actor);
    // A worker's result is checked when it lands (createPagePool).
    if (!withResult || actor.endsWith("'s page worker") || actor === "setup")
      return;
    this.#checkpoint(actor, this.#siteOf(actor));
  }

  #checkpoint(actor: string, site: Site): void {
    const previous = this.checkpoints.get(actor);
    this.checkpoints.set(actor, { site, count: (previous?.count ?? 0) + 1 });
    this.events.push({
      kind: "checkpoint",
      actor,
      site,
      source: this.source?.version ?? null,
      components: this.components,
    });
  }

  #distRoute(path: string): string | undefined {
    const route = this.#distRoutes.get(resolve(path));
    if (!route) this.harnessErrors.push(`unexpected dist path ${path}`);
    return route;
  }

  /** dist/ of the template file itself (`[slug].html`): never written, so removing it finds nothing. */
  #isTemplateDistPath(path: string): boolean {
    return (
      this.options.template &&
      resolve(path) ===
        resolve(getDistPagePath(getRelativePath(this.pagePath, "pages")))
    );
  }

  writeFile(path: string, data: string | Uint8Array): Promise<void> {
    const route = this.#distRoute(path);
    if (!route) return Promise.reject(enoent(path));
    const actor = this.#actor();
    this.writesIssued.set(actor, (this.writesIssued.get(actor) ?? 0) + 1);
    const bytes = Buffer.from(
      typeof data === "string" ? Buffer.from(data) : Buffer.from(data),
    );
    const version = versionOf(bytes);
    if (!version)
      this.harnessErrors.push(
        `${actor} wrote dist/${basename(route)} with content the harness cannot read`,
      );
    const source =
      actor === "setup" ? -1 : this.#storeIndex(actor, route, version);
    if (source === undefined)
      this.harnessErrors.push(
        `${actor} wrote ${showVersion(version)} to dist/${basename(route)} without storing it`,
      );
    const write = this.#writeCount++;
    this.events.push({
      kind: "dist write issued",
      route,
      write,
      actor,
      source: source ?? -1,
    });
    return this.ctx.gate({
      kind: "dist write",
      label: `${capitalize(actor)}'s write of dist/${basename(route)} (${showVersion(version)}) lands`,
      outcomes: () => [
        {
          label: "",
          settle: () => {
            this.dist.set(route, bytes);
            this.events.push({
              kind: "dist write",
              route,
              version,
              write,
              actor,
              source: source ?? -1,
            });
          },
        },
      ],
    });
  }

  rm(path: string): Promise<void> {
    const actor = this.#actor();
    if (this.#isTemplateDistPath(path))
      // removePage of a template whose routes were never recorded
      // (processing.ts:1583-1584) removes dist/ of the template file.
      return this.ctx.gate({
        kind: "dist delete",
        label: `${capitalize(actor)}'s delete of dist/${basename(path)} lands`,
        outcomes: () => [
          {
            label: "no such file",
            settle: () => {
              throw enoent(path);
            },
          },
        ],
      });
    const route = this.#distRoute(path);
    if (!route) return Promise.reject(enoent(path));
    return this.ctx.gate({
      kind: "dist delete",
      label: `${capitalize(actor)}'s delete of dist/${basename(route)} lands`,
      outcomes: () => [
        {
          label: "",
          settle: () => {
            const existed = this.dist.delete(route);
            this.events.push({ kind: "dist delete", route, actor });
            if (!existed) throw enoent(path);
          },
        },
      ],
    });
  }

  /**
   * The page worker pool. Each job runs the real worker listener
   * (page-worker.ts:186-228) on this thread; its compile reads through the
   * page-read gate, and the message it posts reaches `run` when the worker
   * result gate is released, as WorkerPool does (worker-pool.ts:361-362).
   */
  createPagePool(size: number) {
    let pending:
      | {
          resolve: (value: unknown) => void;
          reject: (error: unknown) => void;
          actor: string;
        }
      | undefined;
    const port = {
      postMessage: (message: PageWorkerMessage) => {
        const job = pending!;
        pending = undefined;
        void this.ctx
          .gate({
            kind: "worker result",
            label: `${capitalize(this.#actor())} posts its result to the main thread`,
          })
          .then(() => {
            this.#poolInFlight--;
            this.#checkpoint(job.actor, "worker");
            if (message.ok) job.resolve(message.result);
            else job.reject(new WorkerTaskError(message.error, message.detail));
          });
      },
    };
    const listener = createPageWorkerListener(port, null);
    return {
      size,
      configure: (message: { kind: string }) => {
        if (message.kind === PAGE_WORKER_INIT_MESSAGE)
          listener(structuredClone(message) as Parameters<typeof listener>[0]);
      },
      run: (job: unknown) =>
        new Promise((resolveRun, rejectRun) => {
          if (++this.#poolInFlight > 1)
            this.harnessErrors.push("more than one page worker job in flight");
          pending = {
            resolve: resolveRun,
            reject: rejectRun,
            actor: this.#actor(),
          };
          this.ctx.runAs(`${this.#actor()}'s page worker`, () =>
            listener(job as Parameters<typeof listener>[0]),
          );
        }),
      // releasePagePool waits for the threads to stop (processing.ts:
      // 1053-1067, 1384-1388); see the header for why that wait is no gate.
      terminate: async () => {},
      shrink: async () => {},
      grow: () => {},
    };
  }

  // ── Observation (the real mem and events) ──

  onStored(relativePagePath: string): void {
    const actor = this.#actor();
    if (!this.routes.includes(relativePagePath)) {
      if (actor !== "setup")
        this.harnessErrors.push(
          `stored an unexpected page ${relativePagePath}`,
        );
      return;
    }
    if (actor === "setup") return;
    if (!this.checkpoints.has(actor))
      this.harnessErrors.push(
        `${actor} stored ${relativePagePath} without a generation check the harness saw`,
      );
    const version = this.memoryVersion(relativePagePath);
    if (!version)
      this.harnessErrors.push(
        `${actor} stored ${relativePagePath} with content the harness cannot read`,
      );
    this.stores.set(actor, (this.stores.get(actor) ?? 0) + 1);
    this.events.push({
      kind: "store",
      route: relativePagePath,
      version,
      actor,
    });
  }

  onReload(relativePagePath: string): void {
    if (!this.routes.includes(relativePagePath)) return;
    const actor = this.#actor();
    if (actor === "setup") return;
    const version = this.memoryVersion(relativePagePath);
    if (!version && this.#memoryPage(relativePagePath))
      this.harnessErrors.push(
        `${actor} sent a reload of ${relativePagePath}, whose content in memory the harness cannot read`,
      );
    this.events.push({
      kind: "reload",
      route: relativePagePath,
      version,
      actor,
      // What memory holds came from the last store of the route (stores
      // replace it; only removePage clears it).
      source: version
        ? (lastBefore(
            this.events,
            this.events.length,
            (event) =>
              event.kind === "store" && event.route === relativePagePath,
          ) ?? -1)
        : -1,
    });
  }

  onBuildError(message: string): void {
    this.harnessErrors.push(`build-error event: ${message}`);
  }

  #memoryPage(route: string) {
    const page = mem.getPageExact(getHttpPath(route));
    return page && page.absolutePagePath === this.pagePath ? page : undefined;
  }

  memoryVersion(route: string): Version | undefined {
    const page = this.#memoryPage(route);
    return page ? versionOf(page.content) : undefined;
  }

  distVersion(route: string): Version | undefined {
    const bytes = this.dist.get(route);
    return bytes ? versionOf(bytes) : undefined;
  }

  /** The newest saves: what memory and dist/ must hold once nothing is pending. */
  expected(): Version | null {
    return this.source
      ? {
          page: this.source.version,
          component: this.components.nav,
          footer: this.components.footer,
        }
      : null;
  }

  // ── Watcher mirror (watch.ts) and actions ──

  /**
   * The dev boot (transpile.ts:355-367): watchFiles runs the boot compile
   * inside the real withCompilationPublisher, which holds every reload the
   * boot compile and its end-of-boot rebuild publish and joins their queued
   * dist writes (compilation-events.ts:20-56, 64-77, processing.ts:590).
   * Jobs started by watcher events run outside it (the watchers were created
   * before it), so their reloads go out at once. Once it resolves,
   * watchFiles creates the components watcher (watch.ts:455) and returns,
   * and transpile.ts sends the held reloads after the post exec phase, which
   * has no entries here; a reload is judged by what memory holds when it is
   * sent, so nothing between those two moments can change what it announces.
   */
  async #boot(): Promise<void> {
    const held: [string, unknown][] = [];
    await withCompilationPublisher(
      (event, payload) => held.push([event, payload]),
      () => this.#compileInitialSources(),
      { onPageErrors: "publish" },
    );
    this.componentWatcherReady = true;
    for (const [event, payload] of held) eventEmitter.emit(event, payload);
  }

  /** watch.ts:367-378: the boot compile, then the pages removed while it ran. */
  async #compileInitialSources(): Promise<void> {
    // watch.ts:368-370 runs copyStaticAssets() beside processAllPages() and
    // ends boot when both are done. The copy touches no page, so all that
    // matters is whether it is still running when processAllPages returns:
    // its gate is opened then, and releasing it at once is the schedule in
    // which it had already finished (this keeps it from multiplying every
    // earlier step by the moments it could have finished).
    await processAllPages();
    await this.ctx.gate({
      kind: "static assets copy",
      label:
        "The boot compile's copy of the static assets finishes (watch.ts:369)",
    });
    this.initialScanDone = true;
    if (!this.rebuildAfterBoot && this.pagesRemovedDuringBoot.size === 0)
      return;
    if (MUTANT !== "mirror-end-of-boot-removal")
      for (const path of this.pagesRemovedDuringBoot) {
        this.events.push({ kind: "remove page" });
        await removePage(path);
      }
    this.pagesRemovedDuringBoot.clear();
    this.rebuildAfterBoot = false;
    await this.rebuildAllPages();
  }

  /** watch.ts:391-399: a page appears. */
  #onPageAdd(): void {
    if (this.initialScanDone)
      this.#track("the re-create's full rebuild", this.rebuildAllPages());
    else this.rebuildAfterBoot = true;
  }

  #componentRebuildActor(): string {
    return this.options.componentEdits > 1
      ? `component rebuild ${this.editsDone}`
      : "the component rebuild";
  }

  #enabled(name: string): boolean {
    const condition = this.options.when?.[name];
    return condition ? condition(this) : true;
  }

  actions(): Action[] {
    const actions: Action[] = [];
    const { options } = this;
    if (options.boot && !this.booted)
      actions.push({
        name: "boot",
        label:
          "The dev server boots: the boot compile (processAllPages) starts (watch.ts:367-378, 433-438)",
        fire: () => {
          this.booted = true;
          this.startedAt.set("the boot compile", this.events.length);
          this.#track(
            "the boot compile",
            this.ctx.runAs("the boot compile", () => this.#boot()),
          );
        },
      });
    if (!this.booted) return actions;

    if (
      this.savesDone < options.saves &&
      this.savesDone + 1 < options.versions.length
    ) {
      const version = this.savesDone + 1;
      const existed = this.source !== null;
      const name = existed ? "save" : "re-create";
      if (this.#enabled(name))
        actions.push({
          name,
          label: existed
            ? `You save the ${this.#noun} as version ${version}; the watcher's change event calls pageProcessing (watch.ts:400-406)`
            : `You create the ${this.#noun} again as version ${version}; the watcher's add event starts a full rebuild (watch.ts:391-399)`,
          fire: () => {
            this.savesDone++;
            if (!existed) this.recreated = true;
            this.#writeSource({
              version,
              serverScript: options.versions[version].serverScript,
            });
            const actor = `the save-${version} job`;
            this.startedAt.set(actor, this.events.length);
            this.events.push({ kind: "save", version, recreate: !existed });
            if (existed)
              this.ctx.runAs(actor, () =>
                this.#track(actor, pageProcessing(this.pagePath)),
              );
            else this.#onPageAdd();
          },
        });
    }

    if (this.deletesDone < options.deletes && this.source !== null) {
      const bootRunning = !this.initialScanDone;
      const name = bootRunning ? "delete during boot" : "delete";
      if (this.#enabled(name))
        actions.push({
          name,
          label: bootRunning
            ? `You delete the ${this.#noun} during boot; the watcher's unlink event calls removePage and marks it for the end of boot (watch.ts:407-414)`
            : `You delete the ${this.#noun}; the watcher's unlink event calls removePage, then a full rebuild (watch.ts:407-414)`,
          fire: () => {
            this.deletesDone++;
            this.#writeSource(null);
            this.events.push({ kind: "delete" });
            const actor = "the delete";
            this.ctx.runAs(actor, () => {
              if (bootRunning) this.pagesRemovedDuringBoot.add(this.pagePath);
              this.events.push({ kind: "remove page" });
              this.#track(
                actor,
                removePage(this.pagePath).then(() =>
                  bootRunning ? undefined : this.rebuildAllPages(),
                ),
              );
            });
          },
        });
    }

    if (this.componentWatcherReady || !options.boot) {
      if (
        this.editsDone < options.componentEdits &&
        this.#enabled("component edit")
      )
        actions.push({
          name: "component edit",
          label:
            "You save the site-nav component; the components watcher calls selectivelyProcessPages (watch.ts:477-486)",
          fire: () => {
            this.editsDone++;
            this.#writeComponents({
              ...this.components,
              nav: this.components.nav + 1,
            });
            const actor = this.#componentRebuildActor();
            this.startedAt.set(actor, this.events.length);
            this.events.push({
              kind: "component edit",
              version: this.components.nav,
            });
            this.ctx.runAs(actor, () =>
              this.#track(
                actor,
                selectivelyProcessPages("src/components/site-nav.html"),
              ),
            );
          },
        });
      if (
        this.addsDone < options.componentAdds &&
        this.#enabled("component add")
      )
        actions.push({
          name: "component add",
          label:
            "You add the site-footer component, which the page uses; the components watcher starts a full rebuild (watch.ts:467-475)",
          fire: () => {
            this.addsDone++;
            this.#writeComponents({ ...this.components, footer: true });
            this.events.push({ kind: "component add" });
            this.#track("component add", this.rebuildAllPages());
          },
        });
    }
    return actions;
  }

  // ── Lifecycle ──

  async publishInitialPage(): Promise<void> {
    this.booted = true;
    this.initialScanDone = true;
    this.componentWatcherReady = true;
    await this.ctx.runAs("setup", async () => {
      await pageProcessing(this.pagePath);
      await pageWriteIdle(this.pagePath);
    });
    const start = { page: 0, component: 0, footer: false };
    for (const route of this.routes)
      if (
        !sameVersion(this.memoryVersion(route), start) ||
        !sameVersion(this.distVersion(route), start)
      )
        throw new Error(
          `setup did not publish version 0 of ${route}: memory ${showVersion(this.memoryVersion(route))}, dist ${showVersion(this.distVersion(route))}; ${[...this.watchErrors, ...this.harnessErrors].join("; ")}`,
        );
    this.events.length = 0;
    this.stores.clear();
    this.checkpoints.clear();
    this.writesIssued.clear();
  }

  stuck(): string | undefined {
    if (this.#outstanding.size === 0) return undefined;
    return `nothing is pending but these jobs never finished: ${[...this.#outstanding.values()].join(", ")}`;
  }

  harnessProblem(): string | undefined {
    const problems = [
      ...this.harnessErrors,
      ...this.watchErrors.map((error) => `a watcher job failed: ${error}`),
    ];
    const manifestGates = this.ctx
      .pendingGates()
      .filter((gate) => gate.kind === "manifest build script").length;
    if (this.#manifestsRunning > manifestGates)
      problems.push(
        "a component manifest build is still running after the step settled: it waits on something that is not a gate",
      );
    if (this.#compiling.size > 0)
      problems.push(
        `the compile of ${[...this.#compiling].join(", ")} is still running after the step settled: something between its read and its generation check waits on what is not a gate`,
      );
    return problems.length ? problems.join("; ") : undefined;
  }

  teardown(): void {
    mem.removePage(this.pagePath);
    templateToGeneratedRelativePaths.delete(this.pagePath);
    serverSidecarRegistry.clear();
    ownershipTracker.clear();
    hooks.current = undefined;
  }

  /** The component files after the first `before` events. */
  #componentsAt(before: number): ComponentState {
    let state: ComponentState = { nav: 0, footer: false };
    for (const event of this.events.slice(0, before)) {
      if (event.kind === "component edit")
        state = { ...state, nav: event.version };
      if (event.kind === "component add") state = { ...state, footer: true };
    }
    return state;
  }

  /**
   * The timing this history needs in a real session. In the model a file
   * landing and its watcher event are one step; a real watcher reports a
   * change or an add only once the file has been unchanged for 100 ms, and
   * an unlink 100 ms after it (awaitWriteFinish, watch.ts:197-205;
   * chokidar's policy.js). So a job that read something before your event,
   * and stores, reloads or writes that older content after the event, kept
   * working for about 100 ms or more after its read: one note per such
   * read.
   */
  timingNotes(): string[] {
    const notes = new Set<string>();
    const eventWords = (event: PublicationEvent): string =>
      event.kind === "save"
        ? event.recreate
          ? `you created the ${this.#noun} again as version ${event.version}`
          : `you saved the ${this.#noun} as version ${event.version}`
        : event.kind === "delete"
          ? `you deleted the ${this.#noun}`
          : event.kind === "component edit"
            ? `you saved site-nav v${event.version}`
            : "you added site-footer";
    const verbs = {
      store: ["stored", "store"],
      reload: ["sent a reload of", "reload"],
      "dist write": ["wrote", "write"],
    } as const;
    for (const [index, event] of this.events.entries()) {
      if (
        (event.kind !== "store" &&
          event.kind !== "reload" &&
          event.kind !== "dist write") ||
        !event.version
      )
        continue;
      const { actor, version } = event;
      const own = (candidate: string): boolean =>
        candidate === actor || candidate === `${actor}'s page worker`;
      const [did, noun] = verbs[event.kind];
      const note = (what: string, crossed: PublicationEvent[]) =>
        notes.add(
          `${capitalize(actor)} ${what} before ${crossed.map(eventWords).join(" and ")}, and ${did} ${showVersion(version)} after. A real watcher reports a file event only about 100 ms after the file settles (watch.ts:199-202), so ${actor}'s work from that read to that ${noun} took more than about 100 ms.`,
        );
      const readAt = lastBefore(
        this.events,
        index,
        (candidate) => candidate.kind === "read" && own(candidate.actor),
      );
      const read = readAt === undefined ? undefined : this.events[readAt];
      if (read?.kind === "read" && read.version === version.page) {
        const crossed = this.events
          .slice(read.startedAt, index)
          .filter(
            (candidate) =>
              candidate.kind === "delete" ||
              (candidate.kind === "save" && candidate.version !== read.version),
          );
        if (crossed.length > 0)
          note(`read the ${this.#noun} (version ${read.version})`, crossed);
      }
      const loadedAt = lastBefore(
        this.events,
        index,
        (candidate) =>
          (candidate.kind === "list loaded" ||
            candidate.kind === "list cache hit") &&
          own(candidate.actor),
      );
      const loaded = loadedAt === undefined ? undefined : this.events[loadedAt];
      if (loaded?.kind === "list loaded" || loaded?.kind === "list cache hit") {
        const startedAt =
          loaded.kind === "list cache hit"
            ? loadedAt!
            : (lastBefore(
                this.events,
                loadedAt!,
                (candidate) =>
                  candidate.kind === "list load started" &&
                  candidate.list === loaded.list,
              ) ?? loadedAt!);
        const crossed: PublicationEvent[] = [];
        let state = this.#componentsAt(startedAt);
        for (const candidate of this.events.slice(startedAt, index)) {
          if (candidate.kind === "component edit")
            state = { ...state, nav: candidate.version };
          else if (candidate.kind === "component add")
            state = { ...state, footer: true };
          else continue;
          if (componentsOlder(version, state)) crossed.push(candidate);
        }
        if (crossed.length > 0)
          note(
            loaded.kind === "list loaded"
              ? `began loading component list L${loaded.list} (${showComponents(loaded.components)})`
              : `took the cached component list L${loaded.list} (${showComponents(loaded.held)})`,
            crossed,
          );
      }
    }
    return [...notes];
  }

  describe(): string[] {
    const reloads = this.events
      .filter((event) => event.kind === "reload")
      .map((event) => `${showVersion(event.version)} (by ${event.actor})`);
    const pending = this.ctx.pendingGates().map((gate) => gate.label);
    return [
      `source: ${this.source ? `${this.#noun} version ${this.source.version}` : `${this.#noun} deleted`}, ${showComponents(this.components)}`,
      ...this.routes.map(
        (route) =>
          `memory ${basename(route)}: ${showVersion(this.memoryVersion(route))}; dist/${basename(route)}: ${showVersion(this.distVersion(route))}`,
      ),
      `reloads sent: ${reloads.length ? reloads.join(", ") : "none"}`,
      ...(pending.length ? [`still pending: ${pending.join("; ")}`] : []),
    ];
  }
}

const distinct = <T, K>(items: readonly T[], key: (item: T) => K): T[] => {
  const seen = new Set<K>();
  return items.filter((item) => {
    const itemKey = key(item);
    if (seen.has(itemKey)) return false;
    seen.add(itemKey);
    return true;
  });
};

// ─── Rules ───────────────────────────────────────────────────────────────────
//
// Each rule returns every violation in the history, each naming its culprits,
// indexes into the event log: the store, reload or write that broke it, or
// for a settled rule the last store (in memory) or write (in dist/) of the
// wrong content. Content that should be there and is not has no culprit
// (-1), which no finding can explain.

type World = PublicationWorld;

/** Every event that moves memory, the reloads or dist/ to older content than it held just before. */
const stepBacks = (
  events: readonly PublicationEvent[],
  kinds: readonly ("store" | "reload" | "dist write")[],
): RuleBreak[] => {
  const found: RuleBreak[] = [];
  const held = new Map<string, Version>();
  for (const [index, event] of events.entries()) {
    if (event.kind === "delete") held.clear();
    if (event.kind === "dist delete" && kinds.includes("dist write"))
      held.delete(`dist write ${event.route}`);
    if (
      (event.kind === "store" ||
        event.kind === "reload" ||
        event.kind === "dist write") &&
      kinds.includes(event.kind) &&
      event.version
    ) {
      const key = `${event.kind} ${event.route}`;
      const before = held.get(key);
      if (before && isOlder(event.version, before)) {
        const where =
          event.kind === "store"
            ? "memory held"
            : event.kind === "reload"
              ? "a reload announced"
              : "dist/ held";
        found.push({
          detail: `${where} ${showVersion(before)} for ${basename(event.route)}, then ${event.actor} ${event.kind === "reload" ? "sent a reload of" : event.kind === "store" ? "stored" : "wrote"} ${showVersion(event.version)}`,
          culprits: [index],
        });
      }
      held.set(key, event.version);
    }
  }
  return found;
};

/** The last store (memory) or landed write (dist/) of a route, if what it holds came from one. */
const setterOf = (
  w: World,
  route: string,
  where: "memory" | "dist",
): number => {
  const holds =
    where === "memory" ? w.memoryVersion(route) : w.distVersion(route);
  if (!holds) return -1;
  const kind = where === "memory" ? "store" : "dist write";
  return (
    lastBefore(
      w.events,
      w.events.length,
      (event) =>
        event.kind === kind &&
        event.route === route &&
        sameVersion(event.version, holds),
    ) ?? -1
  );
};

const NoStepBack: Rule<World> = {
  name: "NoStepBack",
  sentence:
    "The memory store never moves to content older than it holds for that page, and no reload announces content older than an earlier reload did (older: built from an earlier page save, an earlier site-nav save, or without the site-footer after it was added). A reload announces what memory holds when it is sent, so a reload that steps back always follows a store that did.",
  when: "every step",
  check: (w) => stepBacks(w.events, ["store", "reload"]),
};

const NothingStaleAfterEvent: Rule<World> = {
  name: "NothingStaleAfterEvent",
  sentence:
    "Once the watcher has reported a page save or a component edit, the memory store and the reload stream never take content built from an older page save or site-nav save: both handlers claim the page's generation at the event (processing.ts:1463-1467 and 919-923), so any job that started earlier can no longer publish (processing.ts:526-534; processing-build.test.ts \"gives a queued direct page edit ownership over an older broad rebuild\"). A route template's save claims again after it reads the template (processing.ts:1539 -> 657-672), which is the template-read-before-claim finding. A component add and a re-created page start a full rebuild, which claims nothing at the event, so they are not such events.",
  when: "every step",
  check: (w) => {
    const found: RuleBreak[] = [];
    let page = -1;
    let nav = -1;
    for (const [index, event] of w.events.entries()) {
      if (event.kind === "save" && !event.recreate) page = event.version;
      if (event.kind === "component edit") nav = event.version;
      if (
        (event.kind === "store" || event.kind === "reload") &&
        event.version &&
        (event.version.page < page || event.version.component < nav)
      )
        found.push({
          detail: `after the watcher reported ${[page >= 0 ? `page v${page}` : "", nav >= 0 ? `site-nav v${nav}` : ""].filter(Boolean).join(" and ")}, ${event.actor} ${event.kind === "store" ? "stored" : "sent a reload of"} ${showVersion(event.version)}`,
          culprits: [index],
        });
    }
    return found;
  },
};

const DistNoStepBack: Rule<World> = {
  name: "DistNoStepBack",
  sentence:
    "The file in dist/ never moves to content older than it already holds (processing.ts:569-571: a newer edit's content must win regardless of completion order).",
  when: "every step",
  check: (w) => stepBacks(w.events, ["dist write"]),
};

/** The newest page version saved before each delete: content up to it was read before that delete. */
const deleteFloors = (
  events: readonly PublicationEvent[],
): { deletedAt: number[]; floor: (at: number) => number } => {
  const deletedAt: number[] = [];
  const floors: number[] = [];
  let saved = 0;
  for (const [index, event] of events.entries()) {
    if (event.kind === "save") saved = event.version;
    if (event.kind === "delete") {
      deletedAt.push(index);
      floors.push(saved);
    }
  }
  return {
    deletedAt,
    floor: (at) => {
      let floor = -1;
      for (const [position, index] of deletedAt.entries())
        if (index < at) floor = Math.max(floor, floors[position]);
      return floor;
    },
  };
};

const DeletedStaysDeleted: Rule<World> = {
  name: "DeletedStaysDeleted",
  sentence:
    "After a delete, nothing stores the page in memory or sends a reload for it with content from before the delete, and with no later save nothing stores or reloads it at all (processing.ts:1567-1569).",
  when: "every step",
  check: (w) => {
    const found: RuleBreak[] = [];
    const { floor } = deleteFloors(w.events);
    let deleted = false;
    for (const [index, event] of w.events.entries()) {
      if (event.kind === "delete") deleted = true;
      if (event.kind === "save") deleted = false;
      if (
        (event.kind === "store" || event.kind === "reload") &&
        event.version &&
        (deleted || event.version.page <= floor(index))
      )
        found.push({
          detail: deleted
            ? `after the delete, ${event.actor} ${event.kind === "store" ? "stored" : "sent a reload of"} ${showVersion(event.version)} for ${basename(event.route)}`
            : `after the delete and the ${w.options.template ? "template" : "page"} created again, ${event.actor} ${event.kind === "store" ? "stored" : "sent a reload of"} ${showVersion(event.version)} for ${basename(event.route)}, content from before the delete`,
          culprits: [index],
        });
    }
    return found;
  },
};

const DistDeletedStaysDeleted: Rule<World> = {
  name: "DistDeletedStaysDeleted",
  sentence:
    "Once a delete has removed the page's file from dist/, no write puts back content from before the delete, and with no later save no write puts the file back at all (processing.ts:1567-1569: no resurrection on disk).",
  when: "every step",
  check: (w) => {
    const found: RuleBreak[] = [];
    const { floor } = deleteFloors(w.events);
    let deleted = false;
    const removed = new Set<string>();
    const removedOnce = new Set<string>();
    for (const [index, event] of w.events.entries()) {
      if (event.kind === "delete") deleted = true;
      if (event.kind === "save") {
        deleted = false;
        removed.clear();
      }
      if (deleted && event.kind === "dist delete") {
        removed.add(event.route);
        removedOnce.add(event.route);
      }
      if (
        event.kind === "dist write" &&
        (removed.has(event.route) ||
          (removedOnce.has(event.route) &&
            !!event.version &&
            event.version.page <= floor(index)))
      )
        found.push({
          detail: removed.has(event.route)
            ? `the delete removed dist/${basename(event.route)}, then ${event.actor}'s write of ${showVersion(event.version)} landed`
            : `the delete removed dist/${basename(event.route)} and the ${w.options.template ? "template" : "page"} was created again, then ${event.actor}'s write of ${showVersion(event.version)}, content from before the delete, landed`,
          culprits: [index],
        });
    }
    return found;
  },
};

const SettlesFresh: Rule<World> = {
  name: "SettlesFresh",
  sentence:
    "When nothing is pending, memory and dist/ hold the newest saved content (the newest page save built with the newest component files), or nothing if the last page event was a delete.",
  when: "settled",
  check: (w) => {
    const expected = w.expected();
    const found: RuleBreak[] = [];
    for (const route of w.routes) {
      const memory = w.memoryVersion(route);
      const dist = w.distVersion(route);
      const culprits = [
        ...(sameVersion(memory, expected)
          ? []
          : [setterOf(w, route, "memory")]),
        ...(sameVersion(dist, expected) ? [] : [setterOf(w, route, "dist")]),
      ];
      if (culprits.length > 0)
        found.push({
          detail: `${basename(route)} should hold ${showVersion(expected)}, but memory holds ${showVersion(memory)} and dist/ holds ${showVersion(dist)}`,
          culprits,
        });
    }
    return found;
  },
};

const MemoryMatchesDist: Rule<World> = {
  name: "MemoryMatchesDist",
  sentence: "When nothing is pending, memory and dist/ agree.",
  when: "settled",
  check: (w) => {
    const expected = w.expected();
    const found: RuleBreak[] = [];
    for (const route of w.routes) {
      const memory = w.memoryVersion(route);
      const dist = w.distVersion(route);
      if (sameVersion(memory, dist)) continue;
      // They differ, so at least one is not the newest content: blame that one.
      found.push({
        detail: `memory holds ${showVersion(memory)} for ${basename(route)} but dist/ holds ${showVersion(dist)}`,
        culprits: [
          ...(sameVersion(memory, expected)
            ? []
            : [setterOf(w, route, "memory")]),
          ...(sameVersion(dist, expected) ? [] : [setterOf(w, route, "dist")]),
        ],
      });
    }
    return found;
  },
};

const LastReloadIsCurrent: Rule<World> = {
  name: "LastReloadIsCurrent",
  sentence:
    "When nothing is pending and memory holds content a job stored for the page, a reload was sent after that store and announced it: every store is followed by its reload (processing.ts:761, 1331, 1525), and the boot compile's reloads are sent once boot ends (transpile.ts:365-366).",
  when: "settled",
  check: (w) => {
    const found: RuleBreak[] = [];
    for (const route of w.routes) {
      const memory = w.memoryVersion(route);
      if (!memory) continue;
      const stored = lastBefore(
        w.events,
        w.events.length,
        (event) => event.kind === "store" && event.route === route,
      );
      if (stored === undefined) continue;
      const reloaded = lastBefore(
        w.events,
        w.events.length,
        (event) => event.kind === "reload" && event.route === route,
      );
      const reload = reloaded === undefined ? undefined : w.events[reloaded];
      if (
        reloaded !== undefined &&
        reloaded > stored &&
        reload?.kind === "reload" &&
        sameVersion(reload.version, memory)
      )
        continue;
      const store = w.events[stored];
      found.push({
        detail: `memory holds ${showVersion(memory)} for ${basename(route)}, stored by ${store.kind === "store" ? store.actor : "?"}, but ${reload?.kind === "reload" ? `the last reload sent announced ${showVersion(reload.version)}${reloaded! < stored ? ", before that store" : ""}` : "no reload was sent"}`,
        culprits: [stored],
      });
    }
    return found;
  },
};

const RULES = [
  NoStepBack,
  NothingStaleAfterEvent,
  DistNoStepBack,
  DeletedStaysDeleted,
  DistDeletedStaysDeleted,
  SettlesFresh,
  MemoryMatchesDist,
  LastReloadIsCurrent,
];

// ─── Witnesses: good outcomes that must be reachable ─────────────────────────

const holdsNewest = (w: World): boolean =>
  w.source !== null &&
  w.routes.every(
    (route) =>
      sameVersion(w.memoryVersion(route), w.expected()) &&
      sameVersion(w.distVersion(route), w.expected()),
  );

/** Some job of this site ran its generation check more often than it stored. */
const droppedAt =
  (site: Site) =>
  (w: World): boolean =>
    [...w.checkpoints].some(
      ([actor, checks]) =>
        checks.site === site && checks.count > (w.stores.get(actor) ?? 0),
    );

const WITNESSES = {
  /** The newest save reaches memory and dist/. */
  "newest save published": {
    when: "settled",
    reached: (w) => w.savesDone > 0 && holdsNewest(w),
  },
  /** A component edit's content reaches memory and dist/. */
  "component edit published": {
    when: "settled",
    reached: (w) => w.components.nav > 0 && holdsNewest(w),
  },
  /** The added site-footer reaches memory and dist/. */
  "component add published": {
    when: "settled",
    reached: (w) => w.components.footer && holdsNewest(w),
  },
  /** A page created again after its delete is published again. */
  "re-created page published": {
    when: "settled",
    reached: (w) => w.recreated && holdsNewest(w),
  },
  /** The last reload sent announces the newest content. */
  "newest content reloaded": {
    when: "settled",
    reached: (w) =>
      w.routes.every((route) => {
        const last = lastBefore(
          w.events,
          w.events.length,
          (event) => event.kind === "reload" && event.route === route,
        );
        const event = last === undefined ? undefined : w.events[last];
        return (
          event?.kind === "reload" && sameVersion(event.version, w.expected())
        );
      }),
  },
  /** pageProcessing's check (processing.ts:1495) drops a superseded compile. */
  "direct check drops a stale compile": {
    when: "settled",
    reached: droppedAt("direct"),
  },
  /** processPageBatch.runJob's check (processing.ts:731) drops a superseded compile. */
  "batch check drops a stale compile": {
    when: "settled",
    reached: droppedAt("batch"),
  },
  /** runWorkerJob's check (processing.ts:1282) drops a superseded worker result. */
  "worker check drops a stale result": {
    when: "settled",
    reached: droppedAt("worker"),
  },
  /** The write re-check (processing.ts:572-577) drops a write: some job stored more often than it wrote. */
  "stale write dropped": {
    when: "settled",
    reached: (w) =>
      [...w.stores].some(
        ([actor, stores]) => stores > (w.writesIssued.get(actor) ?? 0),
      ),
  },
  /** The deleted page is gone from memory and dist/. */
  "deleted page gone": {
    when: "settled",
    reached: (w) =>
      w.source === null &&
      w.routes.every(
        (route) => !w.memoryVersion(route) && !w.distVersion(route),
      ),
  },
  /** The boot compile stores the page. */
  "boot publishes": {
    when: "settled",
    reached: (w) => (w.stores.get("the boot compile") ?? 0) > 0,
  },
  /**
   * The boot compile stored the page after you deleted it during boot, and
   * once nothing is pending memory and dist/ are empty: only the end of
   * boot's removePage (watch.ts:372-377) can clear that store, since the
   * trailing rebuild lists no page and so removes nothing.
   */
  "end of boot removes what the boot compile stored": {
    when: "settled",
    reached: (w) => {
      const deletedAt = w.events.findIndex((event) => event.kind === "delete");
      return (
        deletedAt >= 0 &&
        w.events.some(
          (event, index) =>
            index > deletedAt &&
            event.kind === "store" &&
            event.actor === "the boot compile",
        ) &&
        w.source === null &&
        w.routes.every(
          (route) => !w.memoryVersion(route) && !w.distVersion(route),
        )
      );
    },
  },
} satisfies Record<string, Omit<Witness<World>, "name">>;

type WitnessName = keyof typeof WITNESSES;

// ─── Scenarios ───────────────────────────────────────────────────────────────

const publicationScenario = (options: PublicationOptions): Scenario<World> => ({
  name: options.name,
  async setup(ctx) {
    const created = new PublicationWorld(options, ctx);
    hooks.current = created;
    (BascikConfig.pipeline as { workers: boolean }).workers = options.workers;
    if (!options.boot) await created.publishInitialPage();
    return created;
  },
  actions: (w) => w.actions(),
  actionNames: options.actionNames ?? [
    ...(options.boot ? ["boot"] : []),
    ...(options.saves > 0 ? ["save"] : []),
    ...(options.saves > 0 && options.deletes > 0 ? ["re-create"] : []),
    ...(options.deletes > 0 ? ["delete"] : []),
    ...(options.deletes > 0 && options.boot ? ["delete during boot"] : []),
    ...(options.componentEdits > 0 ? ["component edit"] : []),
    ...(options.componentAdds > 0 ? ["component add"] : []),
  ],
  gateKinds: options.gateKinds,
  rules: RULES,
  witnesses: options.witnesses.map((name) => ({ name, ...WITNESSES[name] })),
  describe: (w) => w.describe(),
  notes: (w) => w.timingNotes(),
  stuck: (w) => w.stuck(),
  harnessError: (w) => w.harnessProblem(),
  teardown: (w) => w.teardown(),
  minSchedules: options.minSchedules,
});

const STATIC = { serverScript: false };
const SERVER = { serverScript: true };

const base = {
  template: false,
  saves: 0,
  deletes: 0,
  componentEdits: 0,
  componentAdds: 0,
  boot: false,
  workers: false,
  componentBuildScript: false,
} as const;

/** The manifest build waits on build-stamp's build script; see `componentBuildScript`. */
const WITH_BUILD_SCRIPT = "(a component has a build script)";
/** The control: the real manifest build finishes in the step that started it. */
const WITHOUT_BUILD_SCRIPT = "(no component build script)";

const SCENARIOS = {
  // ── A save vs a component rebuild ──
  staticVsComponentRebuild: publicationScenario({
    ...base,
    name: "static page: a save vs a component rebuild",
    versions: [STATIC, STATIC],
    saves: 1,
    componentEdits: 1,
    gateKinds: ["page read", "component list load", "dist write"],
    witnesses: [
      "newest save published",
      "component edit published",
      "newest content reloaded",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
    ],
    minSchedules: 25,
  }),
  serverVsComponentRebuild: publicationScenario({
    ...base,
    name: `page with a server script: a save vs a component rebuild ${WITH_BUILD_SCRIPT}`,
    versions: [SERVER, SERVER],
    saves: 1,
    componentEdits: 1,
    componentBuildScript: true,
    gateKinds: [
      "page read",
      "component list load",
      "manifest build script",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "component edit published",
      "newest content reloaded",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
    ],
    minSchedules: 36,
  }),
  serverRemovedVsComponentRebuild: publicationScenario({
    ...base,
    name: `page whose save removes its server script: the save vs a component rebuild ${WITH_BUILD_SCRIPT}`,
    versions: [SERVER, STATIC],
    saves: 1,
    componentEdits: 1,
    componentBuildScript: true,
    gateKinds: [
      "page read",
      "component list load",
      "manifest build script",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "component edit published",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
      "stale write dropped",
    ],
    minSchedules: 28,
  }),
  serverRemovedVsComponentRebuildPlain: publicationScenario({
    ...base,
    name: `page whose save removes its server script: the save vs a component rebuild ${WITHOUT_BUILD_SCRIPT}`,
    versions: [SERVER, STATIC],
    saves: 1,
    componentEdits: 1,
    gateKinds: ["page read", "component list load", "dist write"],
    witnesses: [
      "newest save published",
      "component edit published",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
    ],
    minSchedules: 25,
  }),
  serverAddedVsComponentRebuild: publicationScenario({
    ...base,
    name: `page whose save adds a server script: the save vs a component rebuild ${WITH_BUILD_SCRIPT}`,
    versions: [STATIC, SERVER],
    saves: 1,
    componentEdits: 1,
    componentBuildScript: true,
    gateKinds: [
      "page read",
      "component list load",
      "manifest build script",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "component edit published",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
      "stale write dropped",
    ],
    minSchedules: 38,
  }),
  serverAddedVsComponentRebuildPlain: publicationScenario({
    ...base,
    name: `page whose save adds a server script: the save vs a component rebuild ${WITHOUT_BUILD_SCRIPT}`,
    versions: [STATIC, SERVER],
    saves: 1,
    componentEdits: 1,
    gateKinds: ["page read", "component list load", "dist write"],
    witnesses: [
      "newest save published",
      "component edit published",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
    ],
    minSchedules: 25,
  }),
  staticTwoComponentEdits: publicationScenario({
    ...base,
    name: "static page: two component edits in a row",
    versions: [STATIC],
    componentEdits: 2,
    gateKinds: ["page read", "component list load", "dist write"],
    witnesses: [
      "component edit published",
      "newest content reloaded",
      "batch check drops a stale compile",
    ],
    minSchedules: 28,
  }),
  staticTwoSavesVsComponentRebuild: publicationScenario({
    ...base,
    name: "static page: two saves vs a component rebuild",
    versions: [STATIC, STATIC, STATIC],
    saves: 2,
    componentEdits: 1,
    gateKinds: ["page read", "component list load", "dist write"],
    witnesses: [
      "newest save published",
      "component edit published",
      "newest content reloaded",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
    ],
    minSchedules: 430,
  }),

  // ── Deletes ──
  serverDeleteVsComponentRebuild: publicationScenario({
    ...base,
    name: `page with a server script: a delete vs an in-flight component rebuild ${WITH_BUILD_SCRIPT}`,
    versions: [SERVER],
    deletes: 1,
    componentEdits: 1,
    componentBuildScript: true,
    gateKinds: [
      "page read",
      "component list load",
      "manifest build script",
      "pages listing",
      "dist write",
      "dist delete",
    ],
    witnesses: ["deleted page gone", "batch check drops a stale compile"],
    minSchedules: 65,
  }),
  serverDeleteVsComponentRebuildPlain: publicationScenario({
    ...base,
    name: `page with a server script: a delete vs an in-flight component rebuild ${WITHOUT_BUILD_SCRIPT}`,
    versions: [SERVER],
    deletes: 1,
    componentEdits: 1,
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "dist write",
      "dist delete",
    ],
    witnesses: ["deleted page gone", "batch check drops a stale compile"],
    minSchedules: 57,
  }),
  staticSaveVsDelete: publicationScenario({
    ...base,
    name: "static page: a save vs a delete (a save after the delete creates the page again)",
    versions: [STATIC, STATIC],
    saves: 1,
    deletes: 1,
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "dist write",
      "dist delete",
    ],
    witnesses: [
      "deleted page gone",
      "re-created page published",
      "direct check drops a stale compile",
    ],
    minSchedules: 130,
  }),
  staticDeleteVsFullRebuildSerial: publicationScenario({
    ...base,
    name: "static page: a delete vs a full rebuild (serial)",
    versions: [STATIC],
    deletes: 1,
    componentAdds: 1,
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "dist write",
      "dist delete",
    ],
    witnesses: ["deleted page gone", "batch check drops a stale compile"],
    minSchedules: 110,
  }),
  staticSaveComponentEditThenDelete: publicationScenario({
    ...base,
    name: "static page: a save and a component edit, then a delete once the component rebuild has stored the page",
    versions: [STATIC, STATIC],
    saves: 1,
    deletes: 1,
    componentEdits: 1,
    when: {
      // Aimed at the write re-check (processing.ts:572-577): the delete
      // comes while the component rebuild's write may still be queued.
      delete: (w) => (w.stores.get("the component rebuild") ?? 0) > 0,
      "re-create": () => false,
    },
    actionNames: ["save", "component edit", "delete"],
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "dist write",
      "dist delete",
    ],
    witnesses: [
      "deleted page gone",
      "direct check drops a stale compile",
      "stale write dropped",
    ],
    minSchedules: 199,
  }),

  serverSaveVsDelete: publicationScenario({
    ...base,
    name: `page whose save adds a server script: the save vs a delete, with no save after the delete ${WITH_BUILD_SCRIPT}`,
    versions: [STATIC, SERVER],
    saves: 1,
    deletes: 1,
    componentBuildScript: true,
    // A re-create here starts a full rebuild with a server-script scan and a
    // new manifest, about 9,000 schedules (27 s); staticSaveVsDelete and
    // templateSaveVsDelete cover the re-create.
    when: { "re-create": () => false },
    actionNames: ["save", "delete"],
    gateKinds: [
      "page read",
      "component list load",
      "manifest build script",
      "pages listing",
      "dist write",
      "dist delete",
    ],
    witnesses: ["deleted page gone", "direct check drops a stale compile"],
    minSchedules: 36,
  }),
  staticDeleteAddRecreate: publicationScenario({
    ...base,
    name: "static page: a delete, a component add while the delete's full rebuild runs, then the page created again once the next full rebuild has started",
    versions: [STATIC, STATIC],
    saves: 1,
    deletes: 1,
    componentAdds: 1,
    when: {
      // Aimed at the coalesced rebuild (coalesced-run.ts:36-41): the add
      // queues a trailing run behind the delete's, and the re-create comes
      // once that trailing run has started, so it needs a run of its own.
      save: () => false,
      "component add": (w) =>
        w.rebuildsStarted === 1 && w.rebuildsFinished === 0,
      "re-create": (w) => w.rebuildsStarted >= 2,
    },
    actionNames: ["delete", "component add", "re-create"],
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "dist write",
      "dist delete",
    ],
    witnesses: [
      "deleted page gone",
      "re-created page published",
      "component add published",
    ],
    minSchedules: 254,
  }),

  // ── Boot ──
  staticBootSerial: publicationScenario({
    ...base,
    name: "static page: the boot compile alone (serial)",
    boot: true,
    versions: [STATIC],
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "static assets copy",
      "dist write",
    ],
    witnesses: ["boot publishes", "newest content reloaded"],
    minSchedules: 4,
  }),
  staticBootWorkers: publicationScenario({
    ...base,
    name: "static page: the boot compile alone (page workers)",
    boot: true,
    workers: true,
    versions: [STATIC],
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "static assets copy",
      "worker result",
      "dist write",
    ],
    witnesses: ["boot publishes", "newest content reloaded"],
    minSchedules: 4,
  }),
  staticBootSaveSerial: publicationScenario({
    ...base,
    name: "static page: a save during the boot compile (serial)",
    boot: true,
    versions: [STATIC, STATIC],
    saves: 1,
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "static assets copy",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "boot publishes",
      "newest content reloaded",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
    ],
    minSchedules: 161,
  }),
  staticBootDeleteSerial: publicationScenario({
    ...base,
    name: "static page: a delete during the boot compile (serial)",
    boot: true,
    versions: [STATIC],
    deletes: 1,
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "static assets copy",
      "dist write",
      "dist delete",
    ],
    witnesses: ["deleted page gone", "boot publishes"],
    minSchedules: 312,
  }),

  // ── Saves and full rebuilds ──
  serverAddedTwoSaves: publicationScenario({
    ...base,
    name: `page whose first save adds a server script: two saves in a row ${WITH_BUILD_SCRIPT}`,
    versions: [STATIC, SERVER, SERVER],
    saves: 2,
    componentBuildScript: true,
    gateKinds: ["page read", "manifest build script", "dist write"],
    witnesses: [
      "newest save published",
      "newest content reloaded",
      "direct check drops a stale compile",
    ],
    minSchedules: 5,
  }),
  staticTwoSaves: publicationScenario({
    ...base,
    name: "static page: two saves in a row",
    versions: [STATIC, STATIC, STATIC],
    saves: 2,
    gateKinds: ["page read", "dist write"],
    witnesses: [
      "newest save published",
      "newest content reloaded",
      "direct check drops a stale compile",
    ],
    minSchedules: 4,
  }),
  staticVsFullRebuildSerial: publicationScenario({
    ...base,
    name: "static page: a save vs a full rebuild (serial)",
    versions: [STATIC, STATIC],
    saves: 1,
    componentAdds: 1,
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "component add published",
      "newest content reloaded",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
    ],
    minSchedules: 91,
  }),
  staticVsFullRebuildWorkers: publicationScenario({
    ...base,
    name: "static page: a save vs a full rebuild (page workers)",
    versions: [STATIC, STATIC],
    saves: 1,
    componentAdds: 1,
    workers: true,
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "worker result",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "component add published",
      "newest content reloaded",
      "worker check drops a stale result",
    ],
    minSchedules: 176,
  }),
  staticTwoSavesVsFullRebuildWorkers: publicationScenario({
    ...base,
    name: "static page: a save, then a full rebuild, then a second save once the full rebuild's page worker has read the page (page workers)",
    versions: [STATIC, STATIC, STATIC],
    saves: 2,
    componentAdds: 1,
    workers: true,
    when: {
      // Aimed at the enqueue-time claim (processing.ts:1463-1467): the
      // second save is queued behind the first while the worker pass holds
      // the first save's generation.
      "component add": (w) => w.savesDone >= 1,
      save: (w) =>
        w.savesDone === 0 ||
        w.events.some(
          (event) =>
            event.kind === "read" && event.actor.endsWith("'s page worker"),
        ),
    },
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "worker result",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "component add published",
      "direct check drops a stale compile",
      "worker check drops a stale result",
    ],
    minSchedules: 246,
  }),
  serverRemovedVsFullRebuildSerial: publicationScenario({
    ...base,
    name: `page whose save removes its server script: the save vs a full rebuild (serial) ${WITH_BUILD_SCRIPT}`,
    versions: [SERVER, STATIC],
    saves: 1,
    componentAdds: 1,
    componentBuildScript: true,
    gateKinds: [
      "page read",
      "server-script scan",
      "component list load",
      "manifest build script",
      "pages listing",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
    ],
    minSchedules: 621,
  }),
  serverRemovedVsFullRebuildSerialPlain: publicationScenario({
    ...base,
    name: `page whose save removes its server script: the save vs a full rebuild (serial) ${WITHOUT_BUILD_SCRIPT}`,
    versions: [SERVER, STATIC],
    saves: 1,
    componentAdds: 1,
    gateKinds: [
      "page read",
      "server-script scan",
      "component list load",
      "pages listing",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "direct check drops a stale compile",
      "batch check drops a stale compile",
    ],
    minSchedules: 433,
  }),
  serverRemovedVsFullRebuildWorkers: publicationScenario({
    ...base,
    name: `page whose save removes its server script: the save vs a full rebuild (page workers) ${WITH_BUILD_SCRIPT}`,
    versions: [SERVER, STATIC],
    saves: 1,
    componentAdds: 1,
    workers: true,
    componentBuildScript: true,
    gateKinds: [
      "page read",
      "server-script scan",
      "component list load",
      "manifest build script",
      "pages listing",
      "worker result",
      "dist write",
    ],
    witnesses: ["newest save published", "worker check drops a stale result"],
    minSchedules: 1694,
  }),
  serverRemovedVsFullRebuildWorkersPlain: publicationScenario({
    ...base,
    name: `page whose save removes its server script: the save vs a full rebuild (page workers) ${WITHOUT_BUILD_SCRIPT}`,
    versions: [SERVER, STATIC],
    saves: 1,
    componentAdds: 1,
    workers: true,
    gateKinds: [
      "page read",
      "server-script scan",
      "component list load",
      "pages listing",
      "worker result",
      "dist write",
    ],
    witnesses: ["newest save published", "worker check drops a stale result"],
    minSchedules: 1162,
  }),
  componentEditVsFullRebuildSerial: publicationScenario({
    ...base,
    name: "static page: a component edit vs a full rebuild (serial)",
    versions: [STATIC],
    componentEdits: 1,
    componentAdds: 1,
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "dist write",
    ],
    witnesses: [
      "component edit published",
      "component add published",
      "batch check drops a stale compile",
    ],
    minSchedules: 258,
  }),
  componentEditVsFullRebuildWorkers: publicationScenario({
    ...base,
    name: "static page: a component edit vs a full rebuild (page workers)",
    versions: [STATIC],
    componentEdits: 1,
    componentAdds: 1,
    workers: true,
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "worker result",
      "dist write",
    ],
    witnesses: [
      "component edit published",
      "component add published",
      "worker check drops a stale result",
    ],
    minSchedules: 483,
  }),

  componentEditVsFullRebuildThenSave: publicationScenario({
    ...base,
    name: "static page: a component edit while a full rebuild loads the component list, then a save once nothing else is pending (serial)",
    versions: [STATIC, STATIC],
    saves: 1,
    componentEdits: 1,
    componentAdds: 1,
    when: {
      // Aimed at the component list cache (components.ts:1424-1426): the
      // edit comes while the full rebuild's list load is pending, and the
      // save, once both rebuilds are done, takes whatever list is cached.
      "component edit": (w) =>
        w.ctx
          .pendingGates()
          .some((gate) => gate.kind === "component list load"),
      save: (w) => w.editsDone > 0 && w.ctx.pendingGates().length === 0,
    },
    gateKinds: [
      "page read",
      "component list load",
      "pages listing",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "component edit published",
      "component add published",
      "batch check drops a stale compile",
    ],
    minSchedules: 114,
  }),

  // ── Route templates ──
  templateVsComponentRebuild: publicationScenario({
    ...base,
    name: "route template: a save vs a component rebuild",
    template: true,
    versions: [STATIC, STATIC],
    saves: 1,
    componentEdits: 1,
    gateKinds: [
      "page read",
      "routes script",
      "component list load",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "component edit published",
      "newest content reloaded",
      "batch check drops a stale compile",
    ],
    minSchedules: 99,
  }),
  templateSaveVsDelete: publicationScenario({
    ...base,
    name: "route template: a save vs a delete (a save after the delete creates the template again)",
    template: true,
    versions: [STATIC, STATIC],
    saves: 1,
    deletes: 1,
    gateKinds: [
      "page read",
      "routes script",
      "pages listing",
      "component list load",
      "dist write",
      "dist delete",
    ],
    witnesses: ["deleted page gone", "re-created page published"],
    minSchedules: 246,
  }),
  templateVsBootSaveSerial: publicationScenario({
    ...base,
    name: "route template: a save during the boot compile (serial)",
    template: true,
    boot: true,
    versions: [STATIC, STATIC],
    saves: 1,
    gateKinds: [
      "page read",
      "routes script",
      "component list load",
      "pages listing",
      "static assets copy",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "boot publishes",
      "newest content reloaded",
      "batch check drops a stale compile",
    ],
    minSchedules: 523,
  }),
  templateVsBootSaveWorkers: publicationScenario({
    ...base,
    name: "route template: a save during the boot compile (page workers)",
    template: true,
    boot: true,
    workers: true,
    versions: [STATIC, STATIC],
    saves: 1,
    gateKinds: [
      "page read",
      "routes script",
      "component list load",
      "pages listing",
      "static assets copy",
      "worker result",
      "dist write",
    ],
    witnesses: [
      "newest save published",
      "boot publishes",
      "worker check drops a stale result",
    ],
    minSchedules: 821,
  }),
  templateVsBootDeleteSerial: publicationScenario({
    ...base,
    name: "route template: a delete during the boot compile (serial)",
    template: true,
    boot: true,
    versions: [STATIC],
    deletes: 1,
    gateKinds: [
      "page read",
      "routes script",
      "component list load",
      "pages listing",
      "static assets copy",
      "dist write",
      "dist delete",
    ],
    witnesses: [
      "deleted page gone",
      "boot publishes",
      "end of boot removes what the boot compile stored",
    ],
    minSchedules: 588,
  }),
  templateVsBootDeleteWorkers: publicationScenario({
    ...base,
    name: "route template: a delete during the boot compile (page workers)",
    template: true,
    boot: true,
    workers: true,
    versions: [STATIC],
    deletes: 1,
    gateKinds: [
      "page read",
      "routes script",
      "component list load",
      "pages listing",
      "static assets copy",
      "worker result",
      "dist write",
      "dist delete",
    ],
    witnesses: [
      "deleted page gone",
      "boot publishes",
      "end of boot removes what the boot compile stored",
    ],
    minSchedules: 652,
  }),
  templateFullRebuildVsDeleteSerial: publicationScenario({
    ...base,
    name: "route template: a delete vs a full rebuild (serial)",
    template: true,
    versions: [STATIC],
    deletes: 1,
    componentAdds: 1,
    gateKinds: [
      "page read",
      "routes script",
      "component list load",
      "pages listing",
      "dist write",
      "dist delete",
    ],
    witnesses: ["deleted page gone"],
    minSchedules: 170,
  }),
  templateTwoSaves: publicationScenario({
    ...base,
    name: "route template: two saves in a row",
    template: true,
    versions: [STATIC, STATIC, STATIC],
    saves: 2,
    gateKinds: ["page read", "routes script", "dist write"],
    witnesses: ["newest save published", "newest content reloaded"],
    minSchedules: 5,
  }),
  templateFullRebuildVsDeleteWorkers: publicationScenario({
    ...base,
    name: "route template: a delete vs a full rebuild (page workers)",
    template: true,
    workers: true,
    versions: [STATIC],
    deletes: 1,
    componentAdds: 1,
    gateKinds: [
      "page read",
      "routes script",
      "component list load",
      "pages listing",
      "worker result",
      "dist write",
      "dist delete",
    ],
    witnesses: ["deleted page gone", "worker check drops a stale result"],
    minSchedules: 202,
  }),
} satisfies Record<string, Scenario<World>>;

// ─── Findings ledger ─────────────────────────────────────────────────────────
//
// A scenario the current code breaks stays strict: it passes only while each
// listed finding breaks each listed rule in exactly the listed number of
// schedules, with exactly the listed number of violations, and while every
// violation's culprits are events the listed findings produced. Each
// finding's `faulty` picks out its own events from the history: the stores
// (or held reloads) its bug makes, plus the reloads and writes that carry
// what those stores stored. Each finding also has replay tests below.

/** A save or delete of the page (a re-create is a save). */
const isPageEvent = (event: PublicationEvent): boolean =>
  event.kind === "save" || event.kind === "delete";

/** Anything the user does. */
const isUserEvent = (event: PublicationEvent): boolean =>
  isPageEvent(event) ||
  event.kind === "component edit" ||
  event.kind === "component add";

/** The jobs processAllPages runs: a full rebuild, or the boot compile. */
const isFullRebuild = (actor: string): boolean =>
  /^(full rebuild \d+|the boot compile)$/.test(actor);

/** `stores`, plus every reload and dist write that carries what one of them stored. */
const withConsequences = (
  events: readonly PublicationEvent[],
  stores: ReadonlySet<number>,
): Set<number> => {
  const faulty = new Set(stores);
  for (const [index, event] of events.entries())
    if (
      (event.kind === "reload" || event.kind === "dist write") &&
      stores.has(event.source)
    )
      faulty.add(index);
  return faulty;
};

/** The stores `isFaulty` picks, with the index of the storing job's last generation check. */
const faultyStores = (
  events: readonly PublicationEvent[],
  isFaulty: (
    store: Extract<PublicationEvent, { kind: "store" }>,
    index: number,
    checkedAt: number,
  ) => boolean,
): Set<number> => {
  const stores = new Set<number>();
  for (const [index, event] of events.entries()) {
    if (event.kind !== "store" || !event.version) continue;
    const checkedAt = lastBefore(
      events,
      index,
      (candidate) =>
        candidate.kind === "checkpoint" && candidate.actor === event.actor,
    );
    if (checkedAt !== undefined && isFaulty(event, index, checkedAt))
      stores.add(index);
  }
  return stores;
};

/**
 * manifest-await-between-check-and-store: a store of a page version with a
 * server script, by a job whose generation check came before a user event
 * or another job's check or store. Only `await devManifestForPage(...)`
 * sits between the check and the store (processing.ts:731/748, 1282/1318,
 * 1495/1512), and it waits on I/O only when a component has a build script.
 */
const manifestAwaitFaults = (w: World): Set<number> => {
  if (!w.options.componentBuildScript) return new Set();
  return withConsequences(
    w.events,
    faultyStores(
      w.events,
      (store, index, checkedAt) =>
        w.options.versions[store.version!.page].serverScript &&
        w.events
          .slice(checkedAt + 1, index)
          .some(
            (between) =>
              isUserEvent(between) ||
              ((between.kind === "checkpoint" || between.kind === "store") &&
                between.actor !== store.actor),
          ),
    ),
  );
};

/**
 * template-read-before-claim: a route template's store by a job that reads
 * the template before it claims (processAllPages, or pageProcessing's second
 * claim in processPageBatch), whose content is the version it read, was no
 * longer the file on disk at its generation check, and passed that check
 * although a save or delete came between the start of that read and the
 * check (processing.ts:354/407 and page-transpile.ts:236-237).
 */
const templateReadFaults = (w: World): Set<number> => {
  if (!w.options.template) return new Set();
  return withConsequences(
    w.events,
    faultyStores(w.events, (store, _index, checkedAt) => {
      if (
        !/^(full rebuild \d+|the boot compile|the save-\d+ job)$/.test(
          store.actor,
        )
      )
        return false;
      const checkpoint = w.events[checkedAt];
      const readAt = lastBefore(
        w.events,
        checkedAt,
        (event) => event.kind === "read" && event.actor === store.actor,
      );
      const read = readAt === undefined ? undefined : w.events[readAt];
      return (
        read?.kind === "read" &&
        checkpoint.kind === "checkpoint" &&
        read.version === store.version!.page &&
        checkpoint.source !== read.version &&
        w.events.slice(read.startedAt, checkedAt).some(isPageEvent)
      );
    }),
  );
};

/**
 * worker-pass-shares-an-older-generation: a store by a save or component
 * rebuild job, of content older than what a full rebuild's page worker had
 * already stored, when that full rebuild started after the job's own event.
 * The worker pass captures the page's current generation without claiming
 * one (processing.ts:1254-1267), so it shares the generation of the job that
 * claimed before it started, and both pass their checks (:1282, :1495 or
 * :731): whichever lands last wins, even when it is the older one.
 */
const workerCaptureFaults = (w: World): Set<number> =>
  withConsequences(
    w.events,
    faultyStores(w.events, (store, index) => {
      if (isFullRebuild(store.actor)) return false;
      const ownStart = w.startedAt.get(store.actor);
      if (ownStart === undefined) return false;
      return w.events.slice(0, index).some((earlier, earlierAt) => {
        if (
          earlier.kind !== "store" ||
          !earlier.version ||
          !isFullRebuild(earlier.actor) ||
          (w.startedAt.get(earlier.actor) ?? -1) <= ownStart ||
          !isOlder(store.version!, earlier.version)
        )
          return false;
        const checkedAt = lastBefore(
          w.events,
          earlierAt,
          (event) =>
            event.kind === "checkpoint" && event.actor === earlier.actor,
        );
        const checkpoint =
          checkedAt === undefined ? undefined : w.events[checkedAt];
        return (
          checkpoint?.kind === "checkpoint" && checkpoint.site === "worker"
        );
      });
    }),
  );

/**
 * component-list-loaded-before-claim: a full rebuild's store built from
 * components older than the files at its generation check, when a component
 * edit or add came after its component list load started and before that
 * check: processAllPages loads the list (processing.ts:1171-1175) before it
 * claims (serial, :1411 -> 657-672) or captures (workers, :1259-1267).
 */
const componentListFaults = (w: World): Set<number> =>
  withConsequences(
    w.events,
    faultyStores(w.events, (store, _index, checkedAt) => {
      if (!isFullRebuild(store.actor)) return false;
      const checkpoint = w.events[checkedAt];
      if (
        checkpoint.kind !== "checkpoint" ||
        !componentsOlder(store.version!, checkpoint.components)
      )
        return false;
      const loadedAt = lastBefore(
        w.events,
        checkedAt,
        (event) => event.kind === "list loaded" && event.actor === store.actor,
      );
      const loaded = loadedAt === undefined ? undefined : w.events[loadedAt];
      if (loaded?.kind !== "list loaded") return false;
      const startedAt = lastBefore(
        w.events,
        loadedAt!,
        (event) =>
          event.kind === "list load started" && event.list === loaded.list,
      );
      return (
        startedAt !== undefined &&
        w.events
          .slice(startedAt + 1, checkedAt)
          .some(
            (event) =>
              event.kind === "component edit" || event.kind === "component add",
          )
      );
    }),
  );

/**
 * dist-write-lands-after-delete: a dist write issued before a removePage
 * call that landed after that call had removed the file: removePage's `rm`
 * (processing.ts:1577-1585) is not ordered with the page's queued writes
 * (processing.ts:563-592).
 */
const distWriteAfterDeleteFaults = (w: World): Set<number> => {
  const faulty = new Set<number>();
  const issuedAt = new Map<number, number>();
  let removalAt = -1;
  const removedAt = new Map<string, number>();
  for (const [index, event] of w.events.entries()) {
    if (event.kind === "remove page") removalAt = index;
    if (event.kind === "save") {
      removalAt = -1;
      removedAt.clear();
    }
    if (event.kind === "dist write issued") issuedAt.set(event.write, index);
    if (event.kind === "dist delete" && removalAt >= 0)
      removedAt.set(event.route, removalAt);
    if (event.kind === "dist write") {
      const removal = removedAt.get(event.route);
      if (
        removal !== undefined &&
        (issuedAt.get(event.write) ?? Infinity) < removal
      )
        faulty.add(index);
    }
  }
  return faulty;
};

/**
 * component-list-cache-keeps-an-older-load: a store by a job that took the
 * cached component list while it held older components than the files,
 * after a component edit or add came between the start of that list's load
 * and the cache hit. Every component edit clears the cache
 * (processing.ts:904), but a load that started before the clear still sets
 * the cache when it ends (components.ts:1424-1426).
 */
const staleCacheFaults = (w: World): Set<number> =>
  withConsequences(
    w.events,
    faultyStores(w.events, (store, _index, checkedAt) => {
      const hitAt = lastBefore(
        w.events,
        checkedAt,
        (event) =>
          (event.kind === "list cache hit" ||
            event.kind === "list load started") &&
          event.actor === store.actor,
      );
      const hit = hitAt === undefined ? undefined : w.events[hitAt];
      if (hit?.kind !== "list cache hit") return false;
      const held = {
        page: 0,
        component: hit.held.nav,
        footer: hit.held.footer,
      };
      if (!componentsOlder(held, hit.components)) return false;
      const startedAt = lastBefore(
        w.events,
        hitAt!,
        (event) =>
          event.kind === "list load started" && event.list === hit.list,
      );
      return (
        startedAt !== undefined &&
        componentsOlder(store.version!, hit.components) &&
        w.events
          .slice(startedAt + 1, hitAt)
          .some(
            (event) =>
              event.kind === "component edit" || event.kind === "component add",
          )
      );
    }),
  );

/**
 * boot-reload-sent-after-a-newer-save: a reload by the boot compile sent
 * after a page save or component edit was reported. The boot compile
 * publishes each reload while its generation is current, but the boot's
 * compilation publisher holds it (compilation-events.ts:71-77) and
 * transpile.ts sends it once boot ends (transpile.ts:365-366) with no second
 * check, so it announces whatever memory holds then, before the newer job
 * has stored.
 */
const heldBootReloadFaults = (w: World): Set<number> => {
  const faulty = new Set<number>();
  let reported = false;
  for (const [index, event] of w.events.entries()) {
    if (
      (event.kind === "save" && !event.recreate) ||
      event.kind === "component edit"
    )
      reported = true;
    if (
      event.kind === "reload" &&
      event.actor === "the boot compile" &&
      reported
    )
      faulty.add(index);
  }
  return faulty;
};

const MANIFEST_AWAIT = {
  id: "manifest-await-between-check-and-store",
  faulty: manifestAwaitFaults,
};
const TEMPLATE_READ = {
  id: "template-read-before-claim",
  faulty: templateReadFaults,
};
const COMPONENT_LIST = {
  id: "component-list-loaded-before-claim",
  faulty: componentListFaults,
};
const WORKER_CAPTURE = {
  id: "worker-pass-shares-an-older-generation",
  faulty: workerCaptureFaults,
};
const STALE_CACHE = {
  id: "component-list-cache-keeps-an-older-load",
  faulty: staleCacheFaults,
};
const DIST_WRITE_AFTER_DELETE = {
  id: "dist-write-lands-after-delete",
  faulty: distWriteAfterDeleteFaults,
};
const HELD_BOOT_RELOAD = {
  id: "boot-reload-sent-after-a-newer-save",
  faulty: heldBootReloadFaults,
};

/**
 * Per scenario, each finding it shows and, per rule, [schedules,
 * violations]: the exact number of schedules in which that finding breaks
 * the rule, and of the violations it explains in them (a schedule can have
 * several: a stale store, then the reload that announces it). A scenario
 * not listed must break no rule.
 */
const LEDGER: Partial<
  Record<keyof typeof SCENARIOS, readonly KnownFinding<World>[]>
> = {
  serverVsComponentRebuild: [
    { ...MANIFEST_AWAIT, breaks: { NothingStaleAfterEvent: [2, 3] } },
  ],
  serverRemovedVsComponentRebuild: [
    {
      ...MANIFEST_AWAIT,
      breaks: {
        NoStepBack: [2, 4],
        NothingStaleAfterEvent: [3, 6],
        SettlesFresh: [2, 2],
        MemoryMatchesDist: [2, 2],
      },
    },
  ],
  serverAddedVsComponentRebuild: [
    {
      ...MANIFEST_AWAIT,
      breaks: {
        NoStepBack: [1, 2],
        NothingStaleAfterEvent: [4, 8],
        SettlesFresh: [1, 1],
        MemoryMatchesDist: [1, 1],
      },
    },
  ],
  serverDeleteVsComponentRebuild: [
    {
      ...MANIFEST_AWAIT,
      breaks: {
        DeletedStaysDeleted: [8, 16],
        SettlesFresh: [8, 8],
        MemoryMatchesDist: [8, 8],
      },
    },
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [6, 6],
        SettlesFresh: [6, 6],
        MemoryMatchesDist: [6, 6],
      },
    },
  ],
  serverDeleteVsComponentRebuildPlain: [
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [6, 6],
        SettlesFresh: [6, 6],
        MemoryMatchesDist: [6, 6],
      },
    },
  ],
  staticSaveVsDelete: [
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [6, 6],
        SettlesFresh: [6, 6],
        MemoryMatchesDist: [6, 6],
      },
    },
  ],
  staticDeleteVsFullRebuildSerial: [
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [12, 12],
        SettlesFresh: [12, 12],
        MemoryMatchesDist: [12, 12],
      },
    },
  ],
  staticSaveComponentEditThenDelete: [
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [85, 85],
        SettlesFresh: [85, 85],
        MemoryMatchesDist: [85, 85],
      },
    },
  ],
  serverSaveVsDelete: [
    {
      ...MANIFEST_AWAIT,
      breaks: {
        DeletedStaysDeleted: [8, 16],
        SettlesFresh: [8, 8],
        MemoryMatchesDist: [8, 8],
      },
    },
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [6, 6],
        SettlesFresh: [6, 6],
        MemoryMatchesDist: [6, 6],
      },
    },
  ],
  staticBootSaveSerial: [
    { ...HELD_BOOT_RELOAD, breaks: { NothingStaleAfterEvent: [8, 8] } },
  ],
  staticBootDeleteSerial: [
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [96, 96],
        SettlesFresh: [60, 60],
        MemoryMatchesDist: [60, 60],
      },
    },
  ],
  serverAddedTwoSaves: [
    { ...MANIFEST_AWAIT, breaks: { NothingStaleAfterEvent: [1, 2] } },
  ],
  staticVsFullRebuildWorkers: [
    {
      ...WORKER_CAPTURE,
      breaks: {
        NoStepBack: [2, 4],
        DistNoStepBack: [2, 2],
        SettlesFresh: [2, 2],
      },
    },
  ],
  staticTwoSavesVsFullRebuildWorkers: [
    {
      ...WORKER_CAPTURE,
      breaks: { NoStepBack: [6, 12], DistNoStepBack: [4, 4] },
    },
  ],
  serverRemovedVsFullRebuildSerial: [
    {
      ...MANIFEST_AWAIT,
      breaks: {
        NoStepBack: [40, 80],
        NothingStaleAfterEvent: [60, 120],
        SettlesFresh: [40, 40],
        MemoryMatchesDist: [40, 40],
      },
    },
  ],
  serverRemovedVsFullRebuildWorkers: [
    {
      ...MANIFEST_AWAIT,
      breaks: {
        NoStepBack: [44, 88],
        NothingStaleAfterEvent: [66, 132],
        SettlesFresh: [44, 44],
        MemoryMatchesDist: [44, 44],
      },
    },
    {
      ...WORKER_CAPTURE,
      breaks: {
        NoStepBack: [12, 24],
        DistNoStepBack: [12, 12],
        SettlesFresh: [12, 12],
      },
    },
  ],
  serverRemovedVsFullRebuildWorkersPlain: [
    {
      ...WORKER_CAPTURE,
      breaks: {
        NoStepBack: [12, 24],
        DistNoStepBack: [12, 12],
        SettlesFresh: [12, 12],
      },
    },
  ],
  componentEditVsFullRebuildSerial: [
    {
      ...COMPONENT_LIST,
      breaks: {
        NoStepBack: [26, 52],
        NothingStaleAfterEvent: [68, 136],
        DistNoStepBack: [26, 26],
        SettlesFresh: [68, 68],
      },
    },
  ],
  componentEditVsFullRebuildWorkers: [
    {
      ...COMPONENT_LIST,
      breaks: {
        NoStepBack: [92, 184],
        NothingStaleAfterEvent: [132, 264],
        DistNoStepBack: [92, 92],
        SettlesFresh: [92, 92],
      },
    },
    {
      ...WORKER_CAPTURE,
      breaks: {
        NoStepBack: [26, 52],
        DistNoStepBack: [26, 26],
        SettlesFresh: [26, 26],
      },
    },
  ],
  componentEditVsFullRebuildThenSave: [
    {
      ...COMPONENT_LIST,
      breaks: {
        NoStepBack: [23, 46],
        NothingStaleAfterEvent: [56, 112],
        DistNoStepBack: [23, 23],
      },
    },
    {
      ...STALE_CACHE,
      breaks: { NothingStaleAfterEvent: [32, 64], SettlesFresh: [32, 32] },
    },
  ],
  templateSaveVsDelete: [
    {
      ...TEMPLATE_READ,
      breaks: {
        DeletedStaysDeleted: [82, 164],
        DistDeletedStaysDeleted: [78, 78],
        SettlesFresh: [82, 82],
        MemoryMatchesDist: [4, 4],
      },
    },
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [6, 6],
        SettlesFresh: [6, 6],
        MemoryMatchesDist: [6, 6],
      },
    },
  ],
  templateVsBootSaveSerial: [
    {
      ...TEMPLATE_READ,
      breaks: {
        NoStepBack: [44, 88],
        NothingStaleAfterEvent: [78, 122],
        DistNoStepBack: [44, 44],
        SettlesFresh: [44, 44],
      },
    },
    { ...HELD_BOOT_RELOAD, breaks: { NothingStaleAfterEvent: [56, 56] } },
  ],
  templateVsBootSaveWorkers: [
    {
      ...TEMPLATE_READ,
      breaks: {
        NoStepBack: [60, 120],
        NothingStaleAfterEvent: [106, 166],
        DistNoStepBack: [60, 60],
        SettlesFresh: [60, 60],
      },
    },
    { ...HELD_BOOT_RELOAD, breaks: { NothingStaleAfterEvent: [72, 72] } },
  ],
  templateVsBootDeleteSerial: [
    {
      ...TEMPLATE_READ,
      breaks: {
        DeletedStaysDeleted: [300, 300],
        DistDeletedStaysDeleted: [180, 180],
        SettlesFresh: [180, 180],
        MemoryMatchesDist: [180, 180],
      },
    },
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [276, 276],
        SettlesFresh: [248, 248],
        MemoryMatchesDist: [248, 248],
      },
    },
  ],
  templateVsBootDeleteWorkers: [
    {
      ...TEMPLATE_READ,
      breaks: {
        DeletedStaysDeleted: [340, 340],
        DistDeletedStaysDeleted: [204, 204],
        SettlesFresh: [204, 204],
        MemoryMatchesDist: [204, 204],
      },
    },
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [300, 300],
        SettlesFresh: [272, 272],
        MemoryMatchesDist: [272, 272],
      },
    },
  ],
  templateFullRebuildVsDeleteSerial: [
    {
      ...TEMPLATE_READ,
      breaks: {
        DeletedStaysDeleted: [68, 136],
        DistDeletedStaysDeleted: [60, 60],
        SettlesFresh: [68, 68],
        MemoryMatchesDist: [8, 8],
      },
    },
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [12, 12],
        SettlesFresh: [12, 12],
        MemoryMatchesDist: [12, 12],
      },
    },
  ],
  templateTwoSaves: [
    { ...TEMPLATE_READ, breaks: { NothingStaleAfterEvent: [2, 4] } },
  ],
  templateFullRebuildVsDeleteWorkers: [
    {
      ...TEMPLATE_READ,
      breaks: {
        DeletedStaysDeleted: [92, 184],
        DistDeletedStaysDeleted: [84, 84],
        SettlesFresh: [92, 92],
        MemoryMatchesDist: [8, 8],
      },
    },
    {
      ...DIST_WRITE_AFTER_DELETE,
      breaks: {
        DistDeletedStaysDeleted: [12, 12],
        SettlesFresh: [12, 12],
        MemoryMatchesDist: [12, 12],
      },
    },
  ],
};

// ─── The check ───────────────────────────────────────────────────────────────

const onStored = ({ relativePagePath }: { relativePagePath: string }) =>
  hooks.current?.onStored(relativePagePath);
const onReload = ({ relativePagePath }: { relativePagePath: string }) =>
  hooks.current?.onReload(relativePagePath);
const onBuildError = ({ message }: { message: string }) =>
  hooks.current?.onBuildError(message);

beforeAll(() => {
  eventEmitter.on("page-stored", onStored);
  eventEmitter.on("transpiled", onReload);
  eventEmitter.on("build-error", onBuildError);
});

afterAll(() => {
  eventEmitter.off("page-stored", onStored);
  eventEmitter.off("transpiled", onReload);
  eventEmitter.off("build-error", onBuildError);
});

beforeEach(() => {
  // The code under test logs every compile and rebuild; a warning or an
  // error it prints is a harness error unless EXPECTED_CONSOLE allows it.
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) =>
    hooks.current?.noteConsole("warn", args),
  );
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) =>
    hooks.current?.noteConsole("error", args),
  );
});

/**
 * The code this check copies or fakes instead of running: the watcher
 * mirror (watch.ts, and transpile.ts for the boot publisher), the timing
 * notes (the watcher's 100 ms wait) and the component list cache fake
 * (components.ts). Each excerpt must still be in its file, compared with
 * whitespace collapsed; when one is not, update the mirror or the fake from
 * the new code, then the excerpt.
 */
const MIRRORED: readonly {
  readonly file: string;
  readonly lines: string;
  readonly copiedBy: string;
  readonly text: string;
}[] = [
  {
    file: "lib/watch.ts",
    lines: "133-136",
    copiedBy: "PublicationWorld.rebuildAllPages",
    text: `const rebuildAllPages = coalesceRuns(
    async () => (pagesRootIsMissing() ? undefined : processAllPages()),
    onWatchError,
  );`,
  },
  {
    file: "lib/watch.ts",
    lines: "199-202",
    copiedBy: "timingNotes",
    text: `awaitWriteFinish: {
      stabilityThreshold: 100,`,
  },
  {
    file: "lib/watch.ts",
    lines: "367-378",
    copiedBy: "PublicationWorld.#compileInitialSources",
    text: `compileInitialSources = async (): Promise<void> => {
      await pagesRootRemoval.compileAtBoot(async () => {
        await Promise.all([copyStaticAssets(), processAllPages()]);
      });
      initialScanDone = true;
      if (!rebuildAfterBoot && pagesRemovedDuringBoot.size === 0) return;
      // The boot compile may have stored a removed page after its removal.
      for (const path of pagesRemovedDuringBoot) await removePage(path);
      pagesRemovedDuringBoot.clear();
      rebuildAfterBoot = false;
      await rebuildAllPages();
    };`,
  },
  {
    file: "lib/watch.ts",
    lines: "395-398",
    copiedBy: "PublicationWorld.#onPageAdd",
    text: `if (initialScanDone) void rebuildAllPages();
            // Before \`ready\` an add is the initial scan, which the boot
            // compile already covers.
            else if (pagesWatcherReady) rebuildAfterBoot = true;`,
  },
  {
    file: "lib/watch.ts",
    lines: "404-405",
    copiedBy: 'the "save" action',
    text: `clearBuildScriptCaches(path);
            pageProcessing(path).catch(onWatchError);`,
  },
  {
    file: "lib/watch.ts",
    lines: "409-413",
    copiedBy: 'the "delete" and "delete during boot" actions',
    text: `const bootRunning = !initialScanDone;
            if (bootRunning) pagesRemovedDuringBoot.add(path);
            removePage(path)
              .then(() => (bootRunning ? undefined : rebuildAllPages()))
              .catch(onWatchError);`,
  },
  {
    file: "lib/watch.ts",
    lines: "434-435",
    copiedBy: "PublicationWorld.#boot",
    text: `if (compileInitialSources && options.bootCompile) {
        await options.bootCompile(compileInitialSources);`,
  },
  {
    file: "lib/watch.ts",
    lines: "470-471",
    copiedBy: 'the "component add" action',
    text: `clearBuildScriptCaches(path);
            await rebuildAllPages();`,
  },
  {
    file: "lib/watch.ts",
    lines: "481-483",
    copiedBy: 'the "component edit" action',
    text: `clearBuildScriptCaches(path);
            if (getBootFailure()) await recoverFromBootFailure();
            else await selectivelyProcessPages(path);`,
  },
  {
    file: "transpile.ts",
    lines: "356-367",
    copiedBy: "PublicationWorld.#boot",
    text: `await watchFiles({
      bootCompile: (compileInitialSources) =>
        withCompilationPublisher(
          (event, payload) => publications.push([event, payload]),
          compileInitialSources,
          { onPageErrors: "publish" },
        ),
    });
    await toleratingExecFailure(() => runExecPhase("post"));
    for (const [event, payload] of publications)
      eventEmitter.emit(event, payload);`,
  },
  {
    file: "lib/components.ts",
    lines: "276-278",
    copiedBy: "PublicationWorld.invalidateComponentListCache",
    text: `export const invalidateComponentListCache = () => {
  componentListCache = null;
};`,
  },
  {
    file: "lib/components.ts",
    lines: "1105",
    copiedBy: "PublicationWorld.listComponents (cache hit)",
    text: "if (isDefaultRoots && componentListCache) return componentListCache;",
  },
  {
    file: "lib/components.ts",
    lines: "1424-1426",
    copiedBy: "PublicationWorld.listComponents (cached when a load ends)",
    text: `if (isDefaultRoots) {
    componentListCache = builtList;
  }`,
  },
];

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

const ONLY = process.env.INTERLEAVINGS_ONLY;
const DISCOVER = process.env.INTERLEAVINGS_DISCOVER;
const ALL_FINDINGS = [
  MANIFEST_AWAIT,
  TEMPLATE_READ,
  COMPONENT_LIST,
  WORKER_CAPTURE,
  STALE_CACHE,
  DIST_WRITE_AFTER_DELETE,
  HELD_BOOT_RELOAD,
];

describe("dev page publication ordering (every schedule of the real processing.ts)", () => {
  const selected = Object.entries(SCENARIOS).filter(
    ([key]) => !ONLY || key.includes(ONLY),
  );
  if (MUTANT)
    it("INTERLEAVINGS_MUTANT names a mutation, and its mutant is loaded", () => {
      const mutation = MUTATIONS.find((candidate) => candidate.id === MUTANT);
      expect(mutation, `no mutation ${MUTANT}`).toBeDefined();
      const loaded = {
        "processing.ts": processingModule,
        "coalesced-run.ts": coalescedRunModule,
      } as Record<string, object>;
      if (mutation!.file in loaded)
        expect((loaded[mutation!.file] as { __mutant?: string }).__mutant).toBe(
          MUTANT,
        );
      // A mutated watch.ts is read by the mirror check above.
      else if (mutation!.file === "watch.ts")
        expect(mutantPath(MUTANT, "watch.ts")).toBeDefined();
    });
  it("the code this check mirrors or fakes is unchanged (watch.ts, transpile.ts, components.ts)", () => {
    const sourceOf = (file: string): string => {
      const mutant =
        MUTANT && MUTATIONS.find((candidate) => candidate.id === MUTANT);
      // A mutation of a mirrored file is seen here, as an edit would be.
      const path =
        mutant && `lib/${mutant.file}` === file
          ? mutantPath(MUTANT!, mutant.file)!
          : fileURLToPath(new URL(`../${file}`, import.meta.url));
      return collapse(readFileSync(path, "utf8"));
    };
    const missing = MIRRORED.filter(
      (excerpt) => !sourceOf(excerpt.file).includes(collapse(excerpt.text)),
    ).map(
      (excerpt) =>
        `${excerpt.file}:${excerpt.lines} (copied by ${excerpt.copiedBy}) changed:\n${excerpt.text}`,
    );
    expect(missing, missing.join("\n\n")).toEqual([]);
  });
  it("INTERLEAVINGS_ONLY selects at least one scenario", () => {
    expect(
      selected.length,
      `INTERLEAVINGS_ONLY=${ONLY} matches none of: ${Object.keys(SCENARIOS).join(", ")}`,
    ).toBeGreaterThan(0);
  });
  for (const [key, scenario] of selected) {
    it(`${scenario.name} [${key}]`, async () => {
      const findings = DISCOVER
        ? ALL_FINDINGS.map((finding) => ({
            ...finding,
            breaks: Object.fromEntries(
              RULES.map((rule) => [rule.name, [0, 0] as const]),
            ),
          }))
        : (LEDGER[key as keyof typeof SCENARIOS] ?? []);
      const result = await explore(scenario, { findings });
      const explained = [...result.findingCounts].flatMap(([id, rules]) =>
        [...rules].map(
          ([rule, [schedules, violations]]) =>
            `${id} ${rule} [${schedules}, ${violations}]`,
        ),
      );
      console.info(
        `${key}: ${result.schedules} schedules, ${result.stepsRun} steps, longest ${result.longestSchedule}, ${Math.round(result.ms)} ms; unexplained: ${[...result.violatingSchedules].map(([rule, count]) => `${rule} ${count}`).join(", ") || "none"}; findings: ${explained.join(", ") || "none"}`,
      );
      if (DISCOVER) {
        for (const violation of result.violations.values())
          console.info(
            `UNEXPLAINED ${key}\n${formatViolation(result.scenario, violation)}`,
          );
        for (const [id, violations] of result.findingViolations)
          for (const violation of violations.values())
            console.info(
              `FINDING ${id} ${key}\n${formatViolation(result.scenario, violation)}`,
            );
        return;
      }
      expectExplored(scenario, result, findings);
    }, 60_000);
  }
});

// ─── Replays: each finding, one schedule at a time ───────────────────────────
//
// Each case is one counterexample the explorer found, run to the end. It
// passes while the bug is there; when a fix lands, update the case and the
// ledger above together.

const SAVE_PAGE =
  "You save the page as version 1; the watcher's change event calls pageProcessing (watch.ts:400-406)";
const SAVE_TEMPLATE =
  "You save the template as version 1; the watcher's change event calls pageProcessing (watch.ts:400-406)";
const SAVE_PAGE_2 =
  "You save the page as version 2; the watcher's change event calls pageProcessing (watch.ts:400-406)";
const SAVE_TEMPLATE_2 =
  "You save the template as version 2; the watcher's change event calls pageProcessing (watch.ts:400-406)";
const EDIT_COMPONENT =
  "You save the site-nav component; the components watcher calls selectivelyProcessPages (watch.ts:477-486)";
const ADD_COMPONENT =
  "You add the site-footer component, which the page uses; the components watcher starts a full rebuild (watch.ts:467-475)";
const DELETE_PAGE =
  "You delete the page; the watcher's unlink event calls removePage, then a full rebuild (watch.ts:407-414)";
const DELETE_TEMPLATE =
  "You delete the template; the watcher's unlink event calls removePage, then a full rebuild (watch.ts:407-414)";
const DELETE_TEMPLATE_DURING_BOOT =
  "You delete the template during boot; the watcher's unlink event calls removePage and marks it for the end of boot (watch.ts:407-414)";
const BOOT =
  "The dev server boots: the boot compile (processAllPages) starts (watch.ts:367-378, 433-438)";
const BOOT_ASSETS_COPIED =
  "The boot compile's copy of the static assets finishes (watch.ts:369)";

interface ReplayCase {
  readonly title: string;
  readonly finding: string;
  readonly scenario: keyof typeof SCENARIOS;
  readonly steps: readonly string[];
  /**
   * The rules the schedule breaks, in the order they break. Each is
   * explained by the case's finding, or by the finding paired with it.
   */
  readonly breaks: readonly (
    string | readonly [rule: string, finding: string]
  )[];
  /** The state once nothing is pending (from `describe`). */
  readonly settlesAs: readonly string[];
}

const REPLAYS: readonly ReplayCase[] = [
  {
    title:
      "a component rebuild stores the page from before a save over it (processing.ts:731 -> 748)",
    finding: MANIFEST_AWAIT.id,
    scenario: "serverRemovedVsComponentRebuild",
    steps: [
      EDIT_COMPONENT,
      "The component rebuild finishes loading component list L2 (it holds site-nav v1)",
      // Its generation check passes; it now awaits the manifest for L2.
      "The component rebuild finishes reading the page (it gets version 0)",
      SAVE_PAGE,
      // Version 1 has no server script, so it is stored at once.
      "The save-1 job finishes reading the page (it gets version 1)",
      "The component manifest for L2 finishes building, after build-stamp's build script (started by the component rebuild)",
      "The save-1 job's write of dist/index.html (page v1 + site-nav v1) lands",
    ],
    breaks: [
      "NoStepBack",
      "NothingStaleAfterEvent",
      "SettlesFresh",
      "MemoryMatchesDist",
    ],
    settlesAs: [
      "memory index.html: page v0 + site-nav v1; dist/index.html: page v1 + site-nav v1",
      "reloads sent: page v1 + site-nav v1 (by the save-1 job), page v0 + site-nav v1 (by the component rebuild)",
    ],
  },
  {
    title:
      "a save stores the page with the components from before a component edit (processing.ts:1495 -> 1512)",
    finding: MANIFEST_AWAIT.id,
    scenario: "serverAddedVsComponentRebuild",
    steps: [
      SAVE_PAGE,
      // Version 1 adds a server script: the save awaits the manifest for L1.
      "The save-1 job finishes reading the page (it gets version 1)",
      EDIT_COMPONENT,
      "The component rebuild finishes loading component list L2 (it holds site-nav v1)",
      "The component rebuild finishes reading the page (it gets version 1)",
      "The component manifest for L2 finishes building, after build-stamp's build script (started by the component rebuild)",
      "The component manifest for L1 finishes building, after build-stamp's build script (started by the save-1 job)",
      "The component rebuild's write of dist/index.html (page v1 + site-nav v1) lands",
    ],
    breaks: [
      "NoStepBack",
      "NothingStaleAfterEvent",
      "SettlesFresh",
      "MemoryMatchesDist",
    ],
    settlesAs: [
      "memory index.html: page v1 + site-nav v0; dist/index.html: page v1 + site-nav v1",
      "reloads sent: page v1 + site-nav v1 (by the component rebuild), page v1 + site-nav v0 (by the save-1 job)",
    ],
  },
  {
    title:
      "a page worker's result is stored over a newer save (processing.ts:1282 -> 1318)",
    finding: MANIFEST_AWAIT.id,
    scenario: "serverRemovedVsFullRebuildWorkers",
    steps: [
      ADD_COMPONENT,
      "Full rebuild 1 finishes listing the pages folder (the page is there)",
      "Full rebuild 1 finishes loading component list L2 (it holds site-nav v0 and site-footer)",
      // Version 0 has a server script: the manifest for L2 starts early.
      "Full rebuild 1 finishes scanning the page for server scripts (it gets version 0)",
      "Full rebuild 1's page worker finishes reading the page (it gets version 0)",
      // Its generation check passes; it now awaits the manifest for L2.
      "Full rebuild 1's page worker posts its result to the main thread",
      SAVE_PAGE,
      "The save-1 job finishes reading the page (it gets version 1)",
      "The component manifest for L2 finishes building, after build-stamp's build script (started by full rebuild 1)",
      "The save-1 job's write of dist/index.html (page v1 + site-nav v0 + site-footer) lands",
    ],
    breaks: [
      "NoStepBack",
      "NothingStaleAfterEvent",
      "SettlesFresh",
      "MemoryMatchesDist",
    ],
    settlesAs: [
      "memory index.html: page v0 + site-nav v0 + site-footer; dist/index.html: page v1 + site-nav v0 + site-footer",
      "reloads sent: page v1 + site-nav v0 + site-footer (by the save-1 job), page v0 + site-nav v0 + site-footer (by full rebuild 1)",
    ],
  },
  {
    title:
      "a component rebuild stores a page deleted while it awaited the manifest (processing.ts:731 -> 748, 1570)",
    finding: MANIFEST_AWAIT.id,
    scenario: "serverDeleteVsComponentRebuild",
    steps: [
      EDIT_COMPONENT,
      "The component rebuild finishes loading component list L2 (it holds site-nav v1)",
      "The component rebuild finishes reading the page (it gets version 0)",
      DELETE_PAGE,
      "The component manifest for L2 finishes building, after build-stamp's build script (started by the component rebuild)",
      "The delete's delete of dist/index.html lands",
      "Full rebuild 1 finishes listing the pages folder (the page is gone)",
      "Full rebuild 1 finishes loading component list L3 (it holds site-nav v1)",
    ],
    breaks: ["DeletedStaysDeleted", "SettlesFresh", "MemoryMatchesDist"],
    settlesAs: [
      "memory index.html: page v0 + site-nav v1; dist/index.html: nothing",
      "reloads sent: page v0 + site-nav v1 (by the component rebuild)",
    ],
  },
  {
    title:
      "the boot compile stores a route template read before a save over the save (processing.ts:1216-1227 then 1411 -> 657-672)",
    finding: TEMPLATE_READ.id,
    scenario: "templateVsBootSaveSerial",
    steps: [
      BOOT,
      "The boot compile finishes listing the pages folder (the template is there)",
      "The boot compile finishes loading component list L1 (it holds site-nav v0)",
      "The boot compile finishes reading the template (it gets version 0)",
      SAVE_TEMPLATE,
      "The save-1 job finishes reading the template (it gets version 1)",
      "The save-1 job's routes script (on version 1) finishes",
      // The boot compile claims only now, above the save, and compiles version 0.
      "The boot compile's routes script (on version 0) finishes",
      "The save-1 job's write of dist/post.html (page v1 + site-nav v0) lands",
      BOOT_ASSETS_COPIED,
      "The boot compile's write of dist/post.html (page v0 + site-nav v0) lands",
    ],
    breaks: [
      "NoStepBack",
      "NothingStaleAfterEvent",
      "DistNoStepBack",
      "SettlesFresh",
    ],
    settlesAs: [
      "memory post.html: page v0 + site-nav v0; dist/post.html: page v0 + site-nav v0",
      "reloads sent: page v1 + site-nav v0 (by the save-1 job), page v0 + site-nav v0 (by the boot compile)",
    ],
  },
  {
    title:
      "the boot compile's page worker stores a route template read before a save over the save (processing.ts:1259-1267 -> 1282)",
    finding: TEMPLATE_READ.id,
    scenario: "templateVsBootSaveWorkers",
    steps: [
      BOOT,
      "The boot compile finishes listing the pages folder (the template is there)",
      "The boot compile finishes loading component list L1 (it holds site-nav v0)",
      "The boot compile finishes reading the template (it gets version 0)",
      SAVE_TEMPLATE,
      "The save-1 job finishes reading the template (it gets version 1)",
      "The save-1 job's routes script (on version 1) finishes",
      // The worker pass captures the save's generation only now, after expanding version 0.
      "The boot compile's routes script (on version 0) finishes",
      "The save-1 job's write of dist/post.html (page v1 + site-nav v0) lands",
      "The boot compile's page worker posts its result to the main thread",
      "The boot compile's write of dist/post.html (page v0 + site-nav v0) lands",
      BOOT_ASSETS_COPIED,
    ],
    breaks: [
      "NoStepBack",
      "NothingStaleAfterEvent",
      "DistNoStepBack",
      "SettlesFresh",
    ],
    settlesAs: [
      "memory post.html: page v0 + site-nav v0; dist/post.html: page v0 + site-nav v0",
      "reloads sent: page v1 + site-nav v0 (by the save-1 job), page v0 + site-nav v0 (by the boot compile)",
    ],
  },
  {
    title:
      "a full rebuild puts back the routes of a template deleted while it ran its routes script",
    finding: TEMPLATE_READ.id,
    scenario: "templateFullRebuildVsDeleteSerial",
    steps: [
      ADD_COMPONENT,
      "Full rebuild 1 finishes listing the pages folder (the template is there)",
      "Full rebuild 1 finishes loading component list L2 (it holds site-nav v0 and site-footer)",
      "Full rebuild 1 finishes reading the template (it gets version 0)",
      DELETE_TEMPLATE,
      // It claims above the delete's generation and stores the route again.
      "Full rebuild 1's routes script (on version 0) finishes",
      "The delete's delete of dist/post.html lands",
      "Full rebuild 1's write of dist/post.html (page v0 + site-nav v0 + site-footer) lands",
      // The trailing rebuild finds no template, so nothing removes the route.
      "Full rebuild 2 finishes listing the pages folder (the template is gone)",
      "Full rebuild 2 finishes loading component list L3 (it holds site-nav v0 and site-footer)",
    ],
    breaks: ["DeletedStaysDeleted", "DistDeletedStaysDeleted", "SettlesFresh"],
    settlesAs: [
      "memory post.html: page v0 + site-nav v0 + site-footer; dist/post.html: page v0 + site-nav v0 + site-footer",
      "reloads sent: page v0 + site-nav v0 + site-footer (by full rebuild 1)",
    ],
  },
  {
    title:
      "a template save's own batch puts back the routes of a template deleted during its routes script (processing.ts:1539 -> 657-672)",
    finding: TEMPLATE_READ.id,
    scenario: "templateSaveVsDelete",
    steps: [
      SAVE_TEMPLATE,
      "The save-1 job finishes reading the template (it gets version 1)",
      DELETE_TEMPLATE,
      "The save-1 job's routes script (on version 1) finishes",
      "The delete's delete of dist/post.html lands",
      "The save-1 job's write of dist/post.html (page v1 + site-nav v0) lands",
      "Full rebuild 1 finishes listing the pages folder (the template is gone)",
      "Full rebuild 1 finishes loading component list L2 (it holds site-nav v0)",
    ],
    breaks: ["DeletedStaysDeleted", "DistDeletedStaysDeleted", "SettlesFresh"],
    settlesAs: [
      "memory post.html: page v1 + site-nav v0; dist/post.html: page v1 + site-nav v0",
      "reloads sent: page v1 + site-nav v0 (by the save-1 job)",
    ],
  },
  {
    title:
      "the boot compile stores a template deleted during boot; the end of boot clears memory, but the boot's write lands after its rm (watch.ts:372-377)",
    finding: TEMPLATE_READ.id,
    scenario: "templateVsBootDeleteSerial",
    steps: [
      BOOT,
      "The boot compile finishes listing the pages folder (the template is there)",
      "The boot compile finishes loading component list L1 (it holds site-nav v0)",
      "The boot compile finishes reading the template (it gets version 0)",
      DELETE_TEMPLATE_DURING_BOOT,
      "The boot compile's routes script (on version 0) finishes",
      "The delete's delete of dist/[slug].html lands (no such file)",
      // Boot ends: removePage runs again for the template (watch.ts:374).
      BOOT_ASSETS_COPIED,
      "The boot compile's delete of dist/post.html lands",
      "The boot compile's write of dist/post.html (page v0 + site-nav v0) lands",
      "Full rebuild 1 finishes listing the pages folder (the template is gone)",
      "Full rebuild 1 finishes loading component list L2 (it holds site-nav v0)",
    ],
    breaks: [
      "DeletedStaysDeleted",
      "DistDeletedStaysDeleted",
      "SettlesFresh",
      "MemoryMatchesDist",
    ],
    settlesAs: [
      "memory post.html: nothing; dist/post.html: page v0 + site-nav v0",
      // The boot compile's held reload goes out once boot ends, after the removal.
      "reloads sent: nothing (by the boot compile)",
    ],
  },
  {
    title:
      "a save's dist/ write lands after the delete removed the file (processing.ts:563-592, 1577-1585)",
    finding: DIST_WRITE_AFTER_DELETE.id,
    scenario: "staticSaveVsDelete",
    steps: [
      SAVE_PAGE,
      // Stored; its write passed the generation re-check and is in flight.
      "The save-1 job finishes reading the page (it gets version 1)",
      DELETE_PAGE,
      "The delete's delete of dist/index.html lands",
      "The save-1 job's write of dist/index.html (page v1 + site-nav v0) lands",
      "Full rebuild 1 finishes listing the pages folder (the page is gone)",
      "Full rebuild 1 finishes loading component list L2 (it holds site-nav v0)",
    ],
    breaks: ["DistDeletedStaysDeleted", "SettlesFresh", "MemoryMatchesDist"],
    settlesAs: [
      "memory index.html: nothing; dist/index.html: page v1 + site-nav v0",
      "reloads sent: page v1 + site-nav v0 (by the save-1 job)",
    ],
  },
  {
    title:
      "a full rebuild's dist/ write lands after the delete removed the file (processing.ts:563-592, 1577-1585)",
    finding: DIST_WRITE_AFTER_DELETE.id,
    scenario: "staticDeleteVsFullRebuildSerial",
    steps: [
      ADD_COMPONENT,
      "Full rebuild 1 finishes listing the pages folder (the page is there)",
      "Full rebuild 1 finishes loading component list L2 (it holds site-nav v0 and site-footer)",
      // Stored; its write passed the generation re-check and is in flight.
      "Full rebuild 1 finishes reading the page (it gets version 0)",
      DELETE_PAGE,
      "The delete's delete of dist/index.html lands",
      "Full rebuild 1's write of dist/index.html (page v0 + site-nav v0 + site-footer) lands",
      "Full rebuild 2 finishes listing the pages folder (the page is gone)",
      "Full rebuild 2 finishes loading component list L3 (it holds site-nav v0 and site-footer)",
    ],
    breaks: ["DistDeletedStaysDeleted", "SettlesFresh", "MemoryMatchesDist"],
    settlesAs: [
      "memory index.html: nothing; dist/index.html: page v0 + site-nav v0 + site-footer",
      "reloads sent: page v0 + site-nav v0 + site-footer (by full rebuild 1)",
    ],
  },
  {
    title:
      "a full rebuild out-claims a component edit made while it loaded the component list (processing.ts:1171-1175 then 1411 -> 657-672)",
    finding: COMPONENT_LIST.id,
    scenario: "componentEditVsFullRebuildSerial",
    steps: [
      ADD_COMPONENT,
      "Full rebuild 1 finishes listing the pages folder (the page is there)",
      EDIT_COMPONENT,
      // L2's load began before the edit, so it read the old site-nav.
      "Full rebuild 1 finishes loading component list L2 (it holds site-nav v0 and site-footer)",
      "The component rebuild finishes loading component list L3 (it holds site-nav v1 and site-footer)",
      // Full rebuild 1 claims only now, above the component rebuild, and stores site-nav v0.
      "Full rebuild 1 finishes reading the page (it gets version 0)",
      // The component rebuild's check fails: its site-nav v1 compile is dropped.
      "The component rebuild finishes reading the page (it gets version 0)",
      "Full rebuild 1's write of dist/index.html (page v0 + site-nav v0 + site-footer) lands",
    ],
    breaks: ["NothingStaleAfterEvent", "SettlesFresh"],
    settlesAs: [
      "memory index.html: page v0 + site-nav v0 + site-footer; dist/index.html: page v0 + site-nav v0 + site-footer",
      "reloads sent: page v0 + site-nav v0 + site-footer (by full rebuild 1)",
    ],
  },
  {
    title:
      "an older save, still compiling, is stored over the worker pass that added site-footer (processing.ts:1254-1267, 1282, 1495)",
    finding: WORKER_CAPTURE.id,
    scenario: "staticVsFullRebuildWorkers",
    steps: [
      // It claims a generation and takes the cached component list (no site-footer yet).
      SAVE_PAGE,
      ADD_COMPONENT,
      "Full rebuild 1 finishes listing the pages folder (the page is there)",
      "Full rebuild 1 finishes loading component list L2 (it holds site-nav v0 and site-footer)",
      "Full rebuild 1's page worker finishes reading the page (it gets version 1)",
      // It captured the save's generation, so its check passes.
      "Full rebuild 1's page worker posts its result to the main thread",
      // The same generation is still current, so the save's check passes too.
      "The save-1 job finishes reading the page (it gets version 1)",
      "Full rebuild 1's write of dist/index.html (page v1 + site-nav v0 + site-footer) lands",
      "The save-1 job's write of dist/index.html (page v1 + site-nav v0) lands",
    ],
    breaks: ["NoStepBack", "DistNoStepBack", "SettlesFresh"],
    settlesAs: [
      "memory index.html: page v1 + site-nav v0; dist/index.html: page v1 + site-nav v0",
      "reloads sent: page v1 + site-nav v0 + site-footer (by full rebuild 1), page v1 + site-nav v0 (by the save-1 job)",
    ],
  },
  {
    title:
      "a component list load that began before a component edit is cached after it, so a later save publishes the old site-nav (components.ts:1424-1426)",
    finding: STALE_CACHE.id,
    scenario: "componentEditVsFullRebuildThenSave",
    steps: [
      ADD_COMPONENT,
      "Full rebuild 1 finishes listing the pages folder (the page is there)",
      EDIT_COMPONENT,
      "The component rebuild finishes loading component list L3 (it holds site-nav v1 and site-footer)",
      // It ends after L3, so the cache now holds L2 (site-nav v0).
      "Full rebuild 1 finishes loading component list L2 (it holds site-nav v0 and site-footer)",
      "The component rebuild finishes reading the page (it gets version 0)",
      "Full rebuild 1 finishes reading the page (it gets version 0)",
      "Full rebuild 1's write of dist/index.html (page v0 + site-nav v0 + site-footer) lands",
      // The save takes the cached L2.
      SAVE_PAGE,
      "The save-1 job finishes reading the page (it gets version 1)",
      "The save-1 job's write of dist/index.html (page v1 + site-nav v0 + site-footer) lands",
    ],
    breaks: [["NothingStaleAfterEvent", COMPONENT_LIST.id], "SettlesFresh"],
    settlesAs: [
      "memory index.html: page v1 + site-nav v0 + site-footer; dist/index.html: page v1 + site-nav v0 + site-footer",
      "reloads sent: page v0 + site-nav v0 + site-footer (by full rebuild 1), page v1 + site-nav v0 + site-footer (by the save-1 job)",
    ],
  },
  {
    title:
      "the boot compile's held reload goes out after a save, while memory still holds the boot's page (transpile.ts:365-366)",
    finding: HELD_BOOT_RELOAD.id,
    scenario: "staticBootSaveSerial",
    steps: [
      BOOT,
      "The boot compile finishes listing the pages folder (the page is there)",
      "The boot compile finishes loading component list L1 (it holds site-nav v0)",
      "The boot compile finishes reading the page (it gets version 0)",
      "The boot compile's write of dist/index.html (page v0 + site-nav v0) lands",
      SAVE_PAGE,
      // Boot ends: the boot compile's held reload goes out with no check.
      BOOT_ASSETS_COPIED,
      "The save-1 job finishes reading the page (it gets version 1)",
      "The save-1 job's write of dist/index.html (page v1 + site-nav v0) lands",
    ],
    breaks: ["NothingStaleAfterEvent"],
    settlesAs: [
      "memory index.html: page v1 + site-nav v0; dist/index.html: page v1 + site-nav v0",
      "reloads sent: page v0 + site-nav v0 (by the boot compile), page v1 + site-nav v0 (by the save-1 job)",
    ],
  },
  {
    title:
      "a template's first save is stored after its second was reported: its batch claims again after the routes script (processing.ts:1539 -> 657-672)",
    finding: TEMPLATE_READ.id,
    scenario: "templateTwoSaves",
    steps: [
      SAVE_TEMPLATE,
      "The save-1 job finishes reading the template (it gets version 1)",
      SAVE_TEMPLATE_2,
      "The save-1 job's routes script (on version 1) finishes",
      "The save-2 job finishes reading the template (it gets version 2)",
      "The save-2 job's routes script (on version 2) finishes",
      "The save-2 job's write of dist/post.html (page v2 + site-nav v0) lands",
    ],
    breaks: ["NothingStaleAfterEvent"],
    settlesAs: [
      "memory post.html: page v2 + site-nav v0; dist/post.html: page v2 + site-nav v0",
    ],
  },
  {
    title:
      "a save whose manifest is still building is stored after the next save was reported (processing.ts:1495 -> 1512)",
    finding: MANIFEST_AWAIT.id,
    scenario: "serverAddedTwoSaves",
    steps: [
      SAVE_PAGE,
      // Version 1 adds a server script: the save awaits the manifest for L1.
      "The save-1 job finishes reading the page (it gets version 1)",
      SAVE_PAGE_2,
      "The component manifest for L1 finishes building, after build-stamp's build script (started by the save-1 job)",
      // Its queued write is dropped by the re-check (processing.ts:572-577).
      "The save-2 job finishes reading the page (it gets version 2)",
      "The save-2 job's write of dist/index.html (page v2 + site-nav v0) lands",
    ],
    breaks: ["NothingStaleAfterEvent"],
    settlesAs: [
      "memory index.html: page v2 + site-nav v0; dist/index.html: page v2 + site-nav v0",
    ],
  },
];

describe("replays of the known findings", () => {
  for (const replayCase of REPLAYS) {
    it(`${replayCase.finding}: ${replayCase.title}`, async () => {
      const result = await replay(
        SCENARIOS[replayCase.scenario],
        replayCase.steps,
        LEDGER[replayCase.scenario],
      );
      const context = [
        "fixed? update this replay and the ledger together",
        ...result.violations.map(
          (violation) =>
            `step ${violation.step}: ${violation.rule}: ${violation.detail} (explained by ${violation.explainedBy.join(", ") || "nothing"})`,
        ),
        ...result.state,
        ...result.notes,
      ].join("\n");
      expect(result.settled, context).toBe(true);
      // The rules in the order they first break.
      expect(
        [...new Set(result.violations.map((violation) => violation.rule))],
        context,
      ).toEqual(
        replayCase.breaks.map((entry) =>
          typeof entry === "string" ? entry : entry[0],
        ),
      );
      const findingOf = (rule: string): string => {
        const entry = replayCase.breaks.find(
          (candidate) =>
            (typeof candidate === "string" ? candidate : candidate[0]) === rule,
        );
        return typeof entry === "string" || entry === undefined
          ? replayCase.finding
          : entry[1];
      };
      // Each rule first breaks through the case's finding (or the one
      // paired with it), and every violation is explained by one of them.
      const allowed = new Set([
        replayCase.finding,
        ...replayCase.breaks.flatMap((entry) =>
          typeof entry === "string" ? [] : [entry[1]],
        ),
      ]);
      for (const rule of new Set(result.violations.map((v) => v.rule)))
        expect(
          result.violations.find((violation) => violation.rule === rule)!
            .explainedBy,
          context,
        ).toContain(findingOf(rule));
      for (const violation of result.violations)
        expect(
          violation.explainedBy.some((id) => allowed.has(id)),
          context,
        ).toBe(true);
      for (const line of replayCase.settlesAs)
        expect(result.state, context).toContain(line);
    });
  }
});
