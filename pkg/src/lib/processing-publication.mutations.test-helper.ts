/**
 * The guards the dev publication check relies on, each as a mutation that
 * removes or weakens it, so anyone can re-run "a check never seen fail
 * proves nothing" (processing-publication.interleavings.test.ts). Test-only.
 *
 * Run every mutation (about 6 minutes; nothing under pkg/src is touched):
 *   node pkg/src/lib/processing-publication.mutations.test-helper.ts [id ...]
 * MUTATIONS_RECORD=1 prints what each mutation is caught by instead of
 * judging it, to write `caughtBy` from.
 *
 * For each mutation the runner writes a mutated copy of the file to the OS
 * temp folder (its relative imports made absolute, so it shares every other
 * module and mock with the suite), runs the publication check with
 * INTERLEAVINGS_MUTANT=<id> (the suite's vi.mock then loads the copy; a
 * mutated watch.ts is read by the suite's mirror check), and reads why each
 * test failed: the explorer's problem lines (an unexplained break of a rule,
 * a witness never reached, a finding fixed or recounted, too few
 * schedules), or a failing test outside the scenarios. Every catch a
 * mutation lists in `caughtBy` must be seen, and its `kind` must hold (see
 * `MutationKind`). It first runs the suite unmutated, and every mutated run
 * must load its mutant (the "INTERLEAVINGS_MUTANT" test). It exits 1 on any
 * mismatch, and at once on an id that names no mutation.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** One reason the suite fails under a mutation. */
export type Catch =
  /** A break of this rule in this scenario that no known finding explains: a guard's own catch. */
  | { readonly scenario: string; readonly rule: string }
  /** This witness (a good outcome) is never reached in the scenario. */
  | { readonly scenario: string; readonly witness: string }
  /** The ledger's finding no longer breaks one of its rules there ("fixed?"). */
  | { readonly scenario: string; readonly fixed: string }
  /** The finding's pinned counts change there. */
  | { readonly scenario: string; readonly recount: string }
  /** Fewer schedules run than the scenario's minimum. */
  | { readonly scenario: string; readonly minSchedules: true }
  /** A declared gate kind is never released there. */
  | { readonly scenario: string; readonly gate: string }
  /** A test outside the scenarios fails (a replay, the mirror check), by a part of its title. */
  | { readonly test: string };

/**
 * - "guard": removing it breaks a rule that no finding explains, in at least
 *   one scenario (`caughtBy` lists at least one `rule` catch).
 * - "weak guard": no rule breaks; the suite still fails through the catches
 *   listed, and `why` says why no rule can.
 * - "fix": a scratch fix of a known finding: the ledger says "fixed?" (or
 *   recounts), and no unexplained violation appears anywhere.
 * - "not a guard": it changes only known findings (the ledger counts), and
 *   no unexplained violation appears anywhere; `why` says what it does.
 * - "survives": no test fails, and `why` says why none can.
 */
export type MutationKind =
  "guard" | "weak guard" | "fix" | "not a guard" | "survives";

export interface Mutation {
  readonly id: string;
  /** The guard the mutation removes, in plain words. */
  readonly guard: string;
  /** A file in pkg/src/lib, or "mirror" for the watcher mirror in the test file. */
  readonly file:
    | "processing.ts"
    | "coalesced-run.ts"
    | "compilation-events.ts"
    | "gone-pages.ts"
    | "components.ts"
    | "watch.ts"
    | "mirror";
  /** Exact text, each found exactly once, and its replacement. */
  readonly edits: readonly (readonly [find: string, replace: string])[];
  readonly kind: MutationKind;
  /** Every one of these must be seen. */
  readonly caughtBy: readonly Catch[];
  /** For a weak guard, a non-guard or a survivor: why, citing code. */
  readonly why?: string;
}

export const MUTATIONS: readonly Mutation[] = [
  {
    id: "batch-check",
    guard:
      "processPageBatch.runJob stores only while its claimed generation is current (processing.ts:981 and 996: both checks)",
    file: "processing.ts",
    edits: [
      [
        "    if (result && isCurrentGeneration(job.pagePath, generation)) {\n      if (result.serverScripts) {\n        serverSidecarRegistry.recordScripts(result.serverScripts);\n        startManifestForServerPage(result.serverScripts, componentList!);",
        "    if (result) {\n      if (result.serverScripts) {\n        serverSidecarRegistry.recordScripts(result.serverScripts);\n        startManifestForServerPage(result.serverScripts, componentList!);",
      ],
      [
        "          result.distHtml,\n        );\n        // A newer job may have claimed the page while the manifest built.\n        if (!isCurrentGeneration(job.pagePath, generation)) return result;\n",
        "          result.distHtml,\n        );\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "NothingStaleAfterEvent" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "worker-check",
    guard:
      "runWorkerJob stores a worker result only while its captured generation is current (processing.ts:1532 and 1566: both checks)",
    file: "processing.ts",
    edits: [
      [
        "        if (result && isCurrentGeneration(job.pagePath, generation)) {",
        "        if (result) {",
      ],
      [
        "              pageBytes,\n            );\n            // A newer job may have claimed the page while the manifest built.\n            if (!isCurrentGeneration(job.pagePath, generation)) return result;\n",
        "              pageBytes,\n            );\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      {
        scenario: "staticVsFullRebuildWorkers",
        rule: "NothingStaleAfterEvent",
      },
      {
        scenario: "staticTwoSavesVsFullRebuildWorkers",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "direct-check",
    guard:
      "pageProcessing stores only while its enqueue-time generation is current (processing.ts:1753 and 1769: both checks)",
    file: "processing.ts",
    edits: [
      [
        "          if (isCurrentGeneration(pagePath, generation)) {",
        "          if (generation > -1) {",
      ],
      [
        "              // A newer job may have claimed the page while the manifest\n              // built.\n              if (!isCurrentGeneration(pagePath, generation)) {\n                resolveAvailable(undefined);\n                return undefined;\n              }\n",
        "",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticSaveVsDelete", rule: "DeletedStaysDeleted" },
      { scenario: "staticVsComponentRebuild", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "batch-early-check",
    guard:
      "processPageBatch.runJob's first generation check, right after the compile (processing.ts:981), alone",
    file: "processing.ts",
    edits: [
      [
        "    if (result && isCurrentGeneration(job.pagePath, generation)) {\n      if (result.serverScripts) {\n        serverSidecarRegistry.recordScripts(result.serverScripts);\n        startManifestForServerPage(result.serverScripts, componentList!);",
        "    if (result) {\n      if (result.serverScripts) {\n        serverSidecarRegistry.recordScripts(result.serverScripts);\n        startManifestForServerPage(result.serverScripts, componentList!);",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "in dev the check after the manifest await (processing.ts:996) drops every result this one would, before anything is stored, written or reloaded. This one spares a superseded job the manifest build and keeps it from recording its server scripts in the sidecar and ownership registries, which no rule here observes; in a build it is the only check",
  },
  {
    id: "worker-early-check",
    guard:
      "runWorkerJob's first generation check, when the worker result lands (processing.ts:1532), alone",
    file: "processing.ts",
    edits: [
      [
        "        if (result && isCurrentGeneration(job.pagePath, generation)) {",
        "        if (result) {",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "in dev the check after the manifest await (processing.ts:1566) drops every result this one would, before anything is stored, written or reloaded. This one spares a superseded job the manifest build and keeps it from recording its server scripts in the sidecar and ownership registries, which no rule here observes; in a build it is the only check",
  },
  {
    id: "direct-early-check",
    guard:
      "pageProcessing's first generation check, right after the compile (processing.ts:1753), alone",
    file: "processing.ts",
    edits: [
      [
        "          if (isCurrentGeneration(pagePath, generation)) {",
        "          if (generation > -1) {",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "in dev the check after the manifest await (processing.ts:1769) drops every result this one would, before anything is stored, written or reloaded. This one spares a superseded job the manifest build and keeps it from recording its server scripts in the sidecar and ownership registries, which no rule here observes; in a build it is the only check",
  },
  {
    id: "write-recheck",
    guard:
      "a queued dev write is dropped when its generation is no longer current (processing.ts:774-779)",
    file: "processing.ts",
    edits: [
      [
        "      if (\n        result.generation === undefined ||\n        !isCurrentGeneration(pagePath, result.generation)\n      ) {\n        return;\n      }\n",
        "",
      ],
    ],
    kind: "weak guard",
    caughtBy: [
      {
        scenario: "staticSaveComponentEditThenDelete",
        witness: "stale write dropped",
      },
    ],
    why: "every store is current when it is made and queues its write at once, and removePage queues its removal too, so a page's writes and removals land in the order of its stores and deletes: a superseded write lands before the newer write or the removal queued behind it, and once nothing is pending dist/ is the same either way. It saves writing content already superseded; without it dist/ only lags behind memory until the newer write lands. Only the witness, which counts a store with no write, sees the drop",
  },
  {
    id: "delete-bump",
    guard:
      "removePage bumps the generation, so in-flight jobs cannot store the deleted page (processing.ts:1862)",
    file: "processing.ts",
    edits: [["  bumpPageGeneration(absolutePagePath);\n", ""]],
    kind: "guard",
    caughtBy: [
      { scenario: "staticSaveVsDelete", rule: "DeletedStaysDeleted" },
      {
        scenario: "serverDeleteVsComponentRebuildPlain",
        rule: "DeletedStaysDeleted",
      },
    ],
  },
  {
    id: "delete-memory",
    guard: "removePage removes the page from memory (processing.ts:1865-1868)",
    file: "processing.ts",
    edits: [["    mem.removePage(absolutePagePath);\n", ""]],
    kind: "guard",
    caughtBy: [
      { scenario: "staticSaveVsDelete", rule: "SettlesFresh" },
      { scenario: "staticDeleteAddRecreate", rule: "SettlesFresh" },
    ],
  },
  {
    id: "claim-after-read",
    guard:
      "processPageBatch claims every page before reading it; this moves the claim after transpilePage (processing.ts:899-919)",
    file: "processing.ts",
    edits: [
      [
        '  for (const input of pageInputs) {\n    if (typeof input === "string") {\n      claimPage(input);\n    } else {\n      claimPage(input.pagePath);\n    }\n  }\n',
        "",
      ],
      [
        "    const generation = pagesClaimed.get(job.pagePath)!;\n    const result = await transpilePage(\n",
        "    const result = await transpilePage(\n",
      ],
      [
        "        pageSourceHashes: job.pageSourceHashes,\n      },\n    );\n",
        "        pageSourceHashes: job.pageSourceHashes,\n      },\n    );\n    const generation = claimPage(job.pagePath);\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "NoStepBack" },
      { scenario: "staticVsComponentRebuild", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "claim-at-dispatch",
    guard:
      "processPageBatch claims every page at entry; this claims in runJob at dispatch, the design the comment at processing.ts:893-898 rejects",
    file: "processing.ts",
    edits: [
      [
        '  for (const input of pageInputs) {\n    if (typeof input === "string") {\n      claimPage(input);\n    } else {\n      claimPage(input.pagePath);\n    }\n  }\n',
        "",
      ],
      [
        "    const generation = pagesClaimed.get(job.pagePath)!;\n    const result = await transpilePage(\n",
        "    const generation = claimPage(job.pagePath);\n    const result = await transpilePage(\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "templateVsComponentRebuild", rule: "NoStepBack" },
      { scenario: "staticTwoComponentEdits", rule: "NoStepBack" },
    ],
  },
  {
    id: "claim-dropped",
    guard:
      "processPageBatch claims a generation at all (processing.ts:899-919)",
    file: "processing.ts",
    edits: [
      [
        '  for (const input of pageInputs) {\n    if (typeof input === "string") {\n      claimPage(input);\n    } else {\n      claimPage(input.pagePath);\n    }\n  }\n',
        "",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "SettlesFresh" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "SettlesFresh",
      },
    ],
  },
  {
    id: "claim-after-prereqs",
    guard:
      "processPageBatch claims before it loads the component list and styles (processing.ts:899-919 before 921-923, 0f6871e5)",
    file: "processing.ts",
    edits: [
      [
        '  for (const input of pageInputs) {\n    if (typeof input === "string") {\n      claimPage(input);\n    } else {\n      claimPage(input.pagePath);\n    }\n  }\n\n  if (!componentList) componentList = await loadComponentList(claims);\n  if (globalStylesHtml === undefined)\n    globalStylesHtml = await resolveInlineStylesHtml();\n',
        '  if (!componentList) componentList = await loadComponentList(claims);\n  if (globalStylesHtml === undefined)\n    globalStylesHtml = await resolveInlineStylesHtml();\n  for (const input of pageInputs) {\n    if (typeof input === "string") {\n      claimPage(input);\n    } else {\n      claimPage(input.pagePath);\n    }\n  }\n',
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticTwoComponentEdits", rule: "NoStepBack" },
      { scenario: "staticVsComponentRebuild", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "direct-claim-at-dispatch",
    guard:
      "pageProcessing claims when the save is enqueued, not when its job starts (processing.ts:1720-1725, e433165d)",
    file: "processing.ts",
    edits: [
      [
        "  const claims = claimPages([pagePath]);\n  const generation = claims.generations.get(pagePath)!;\n  const current = pageProcessingQueues.get(pagePath) ?? Promise.resolve();",
        "  let claims = claimPages([]);\n  let generation = 0;\n  const current = pageProcessingQueues.get(pagePath) ?? Promise.resolve();",
      ],
      [
        "    .then(async () => {\n      try {\n        if (!isDynamicPagePath(pagePath)) {",
        "    .then(async () => {\n      claims = claimPages([pagePath]);\n      generation = claims.generations.get(pagePath)!;\n      try {\n        if (!isDynamicPagePath(pagePath)) {",
      ],
    ],
    kind: "guard",
    caughtBy: [
      {
        scenario: "staticTwoSavesVsComponentRebuild",
        rule: "NothingStaleAfterEvent",
      },
      { scenario: "staticTwoSaves", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "template-save-claims-again",
    guard:
      "a route template's save publishes under the generation it claimed at the event, not one its batch claims after the template was read (processing.ts:1808-1817)",
    file: "processing.ts",
    edits: [
      [
        "          [],\n          undefined,\n          claims,\n        );",
        "        );",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "templateTwoSaves", rule: "NothingStaleAfterEvent" },
      { scenario: "templateSaveVsDelete", rule: "DeletedStaysDeleted" },
    ],
  },
  {
    id: "full-rebuild-claims-in-batch",
    guard:
      "the serial full rebuild publishes under the generations it claimed when the pages were listed, not ones processPageBatch claims after expansion (processing.ts:1412-1419, 1667-1674)",
    file: "processing.ts",
    edits: [
      [
        "      scriptStats,\n      claims,\n    );",
        "      scriptStats,\n    );",
      ],
    ],
    kind: "guard",
    caughtBy: [
      {
        scenario: "templateFullRebuildVsDeleteSerial",
        rule: "DeletedStaysDeleted",
      },
      { scenario: "templateVsBootSaveSerial", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "full-rebuild-captures-after-expansion",
    guard:
      "the worker full rebuild claims its generations when the pages are listed; this puts back capturing them after expansion (processing.ts:1412-1419, 1527)",
    file: "processing.ts",
    edits: [
      [
        "    const pageErrors: PageProcessingError[] = [...expansionErrors];\n    // Apply",
        "    const pageErrors: PageProcessingError[] = [...expansionErrors];\n    claims = {\n      ...claims,\n      generations: new Map(\n        allJobs.map((job) => [\n          job.pagePath,\n          pageGenerations.get(pageGenKey(job.pagePath)) ?? 0,\n        ]),\n      ),\n    };\n    // Apply",
      ],
    ],
    kind: "guard",
    caughtBy: [
      {
        scenario: "templateFullRebuildVsDeleteWorkers",
        rule: "DeletedStaysDeleted",
      },
      { scenario: "templateVsBootSaveWorkers", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "full-rebuild-loads-components-beside-listing",
    guard:
      "a full rebuild loads the component list only once the pages are listed and their generations taken (processing.ts:1436)",
    file: "processing.ts",
    edits: [
      [
        "        listed.then(({ claims }) => loadComponentList(claims)),\n",
        "        loadComponentList(claimPages([])),\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      {
        scenario: "componentEditVsFullRebuildSerial",
        rule: "NothingStaleAfterEvent",
      },
      { scenario: "componentEditVsFullRebuildWorkers", rule: "SettlesFresh" },
    ],
  },
  {
    id: "worker-captures",
    guard:
      "the worker full rebuild claims each page's generation when the pages are listed, rather than capturing the current one (processing.ts:1419)",
    file: "processing.ts",
    edits: [
      [
        "    return { pageList, pool, claims: claimPages(pageList) };\n",
        "    const claims = pool\n      ? {\n          generations: new Map(\n            pageList.map((pagePath) => [\n              pagePath,\n              pageGenerations.get(pageGenKey(pagePath)) ?? 0,\n            ]),\n          ),\n          edits: editCount,\n          pagesLeft: new Map(),\n        }\n      : claimPages(pageList);\n    return { pageList, pool, claims };\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsFullRebuildWorkers", rule: "NoStepBack" },
      { scenario: "serverRemovedVsFullRebuildWorkers", rule: "SettlesFresh" },
    ],
  },
  {
    id: "worker-capture-after-result",
    guard:
      "the worker pass captures its generation before dispatching the job, not when the result lands (processing.ts:1527 before 1528)",
    file: "processing.ts",
    edits: [
      [
        "        const generation = claims.generations.get(job.pagePath)!;\n        const result = await pool.run(job);\n",
        "        const result = await pool.run(job);\n        const generation = pageGenerations.get(pageGenKey(job.pagePath)) ?? 0;\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      {
        scenario: "staticVsFullRebuildWorkers",
        rule: "NothingStaleAfterEvent",
      },
      {
        scenario: "staticTwoSavesVsFullRebuildWorkers",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "direct-no-chain",
    guard:
      "pageProcessing waits for the page's earlier job or write (processing.ts:1726)",
    file: "processing.ts",
    edits: [
      [
        "  const claims = claimPages([pagePath]);\n  const generation = claims.generations.get(pagePath)!;\n  const current = pageProcessingQueues.get(pagePath) ?? Promise.resolve();",
        "  const claims = claimPages([pagePath]);\n  const generation = claims.generations.get(pagePath)!;\n  const current = Promise.resolve();",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "DistNoStepBack" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "DistNoStepBack",
      },
    ],
  },
  {
    id: "direct-no-register",
    guard:
      "pageProcessing registers its job on the page queue (processing.ts:1851), so the next save's job waits for it (1726)",
    file: "processing.ts",
    edits: [["  pageProcessingQueues.set(pagePath, next);\n", ""]],
    kind: "survives",
    caughtBy: [],
    why: "two saves' jobs then run at once, but each claimed at its event, a route template's batch publishes under that claim (processing.ts:1808-1817), and every write still registers itself on the queue (791), so the older save's store fails its check and its write its re-check, whichever lands first. It used to show a template's second claim in its batch (templateTwoSaves), and then a worker pass that shared a save's generation; both are fixed",
  },
  {
    id: "write-no-chain",
    guard:
      "a dev write waits for the page's earlier job or write (processing.ts:767)",
    file: "processing.ts",
    edits: [
      [
        "  const current = pageProcessingQueues.get(pagePath) ?? Promise.resolve();\n  const queued = current",
        "  const current = Promise.resolve();\n  const queued = current",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "DistNoStepBack" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "DistNoStepBack",
      },
    ],
  },
  {
    id: "write-no-register",
    guard: "a dev write registers on the page queue (processing.ts:791)",
    file: "processing.ts",
    edits: [["  pageProcessingQueues.set(pagePath, queued);\n", ""]],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "DistNoStepBack" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "DistNoStepBack",
      },
    ],
  },
  {
    id: "direct-cleanup-unconditional",
    guard:
      "pageProcessing removes its queue entry only if no newer item replaced it (processing.ts:1847)",
    file: "processing.ts",
    edits: [
      [
        "      if (pageProcessingQueues.get(pagePath) === next) {",
        "      if (pageProcessingQueues.has(pagePath)) {",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "DistNoStepBack" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "DistNoStepBack",
      },
    ],
  },
  {
    id: "write-cleanup-unconditional",
    guard:
      "a dev write removes its queue entry only if no newer item replaced it (processing.ts:787)",
    file: "processing.ts",
    edits: [
      [
        "      if (pageProcessingQueues.get(pagePath) === queued) {",
        "      if (pageProcessingQueues.has(pagePath)) {",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticTwoSavesVsComponentRebuild", rule: "DistNoStepBack" },
      {
        scenario: "staticTwoSavesVsFullRebuildWorkers",
        rule: "DistNoStepBack",
      },
    ],
  },
  {
    id: "manifest-no-memo",
    guard:
      "one component manifest promise per component list, so jobs that share a list resume first in, first out (processing.ts:293-334)",
    file: "processing.ts",
    edits: [["    devComponentManifests.set(componentList, pending);\n", ""]],
    kind: "survives",
    caughtBy: [],
    why: "with the generation checked again after the manifest await (processing.ts:996, 1566, 1769), the order in which two jobs' manifests resolve no longer decides what is stored: a job whose generation is no longer current stores nothing whatever its manifest promise, so two manifest builds of one list change no store, reload or write here. Without the memo every page would also build the manifest again (the cost the memo saves, processing.ts:285-287), which no rule observes",
  },
  {
    id: "batch-manifest-recheck",
    guard:
      "processPageBatch.runJob checks its generation again after it awaits the page's component manifest, before the store (processing.ts:996)",
    file: "processing.ts",
    edits: [
      [
        "          result.distHtml,\n        );\n        // A newer job may have claimed the page while the manifest built.\n        if (!isCurrentGeneration(job.pagePath, generation)) return result;\n",
        "          result.distHtml,\n        );\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "serverRemovedVsComponentRebuild", rule: "NoStepBack" },
      {
        scenario: "serverDeleteVsComponentRebuild",
        rule: "DeletedStaysDeleted",
      },
    ],
  },
  {
    id: "worker-manifest-recheck",
    guard:
      "runWorkerJob checks its generation again after it awaits the page's component manifest, before the store (processing.ts:1566)",
    file: "processing.ts",
    edits: [
      [
        "              pageBytes,\n            );\n            // A newer job may have claimed the page while the manifest built.\n            if (!isCurrentGeneration(job.pagePath, generation)) return result;\n",
        "              pageBytes,\n            );\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "serverRemovedVsFullRebuildWorkers", rule: "NoStepBack" },
      {
        scenario: "serverRemovedVsFullRebuildWorkers",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "direct-manifest-recheck",
    guard:
      "pageProcessing checks its generation again after it awaits the page's component manifest, before the store (processing.ts:1769-1772)",
    file: "processing.ts",
    edits: [
      [
        "              // A newer job may have claimed the page while the manifest\n              // built.\n              if (!isCurrentGeneration(pagePath, generation)) {\n                resolveAvailable(undefined);\n                return undefined;\n              }\n",
        "",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "serverAddedVsComponentRebuild", rule: "NoStepBack" },
      { scenario: "serverSaveVsDelete", rule: "DeletedStaysDeleted" },
    ],
  },
  {
    id: "batch-held-reload-unchecked",
    guard:
      "processPageBatch.runJob's reload tells a holding compilation whether its job is still the newest for the page (processing.ts:1014-1016)",
    file: "processing.ts",
    edits: [
      [
        "      publishTranspiled({ relativePagePath: result.relativePagePath }, () =>\n        isCurrentGeneration(job.pagePath, generation),\n      );\n",
        "      publishTranspiled({ relativePagePath: result.relativePagePath });\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticBootSaveSerial", rule: "NothingStaleAfterEvent" },
      { scenario: "templateVsBootSaveSerial", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "worker-held-reload-unchecked",
    guard:
      "runWorkerJob's reload tells a holding compilation whether its job is still the newest for the page (processing.ts:1584-1586)",
    file: "processing.ts",
    edits: [
      [
        "          publishTranspiled({ relativePagePath: result.relativePagePath }, () =>\n            isCurrentGeneration(job.pagePath, generation),\n          );\n",
        "          publishTranspiled({ relativePagePath: result.relativePagePath });\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "templateVsBootSaveWorkers", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "direct-held-reload-unchecked",
    guard:
      "pageProcessing's reload tells a holding compilation whether its job is still the newest for the page (processing.ts:1790-1792)",
    file: "processing.ts",
    edits: [
      [
        "            publishTranspiled({ relativePagePath }, () =>\n              isCurrentGeneration(pagePath, generation),\n            );\n",
        "            publishTranspiled({ relativePagePath });\n",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "pageProcessing never runs inside a holding compilation: the watcher's change event calls it outside the boot's publisher, and the exec source cycle calls processAllPages and processPageBatch instead (`compile` in watch-source.ts), so its reload is never held and its check is never asked. It keeps the three publish sites alike, so a holding caller added later gets the check too",
  },
  {
    id: "held-reload-check-ignored",
    guard:
      "a held reload is sent only while its job is still the newest for the page (compilation-events.ts isHeldPublicationCurrent)",
    file: "compilation-events.ts",
    edits: [
      [
        "  (heldPublicationIsCurrent.get(payload)?.() ?? true);\n",
        "  (heldPublicationIsCurrent.get(payload)?.() ?? true) ||\n  true;\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticBootSaveSerial", rule: "NothingStaleAfterEvent" },
      { scenario: "templateVsBootSaveWorkers", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "mirror-held-reload-unchecked",
    guard:
      "the end of boot sends only the held reloads that are still current (transpile.ts:374-375), applied to the check's mirror",
    file: "mirror",
    edits: [],
    kind: "guard",
    caughtBy: [
      { scenario: "staticBootSaveSerial", rule: "NothingStaleAfterEvent" },
      { scenario: "templateVsBootSaveWorkers", rule: "NothingStaleAfterEvent" },
    ],
  },
  {
    id: "mirror-cache-keeps-invalidated-load",
    guard:
      "a component list load is not cached when an invalidation came while it ran (components.ts:1470-1472), applied to the check's fake list cache",
    file: "mirror",
    edits: [],
    kind: "guard",
    caughtBy: [
      {
        scenario: "componentEditVsFullRebuildThenSave",
        rule: "NothingStaleAfterEvent",
      },
      { scenario: "componentEditVsFullRebuildThenSave", rule: "SettlesFresh" },
    ],
  },
  {
    id: "components-cache-keeps-invalidated-load",
    guard: "the same, in the real components.ts:1470",
    file: "components.ts",
    edits: [
      [
        "  if (isDefaultRoots && invalidationsAtStart === componentListInvalidations) {\n",
        "  if (isDefaultRoots) {\n",
      ],
    ],
    kind: "weak guard",
    caughtBy: [{ test: "the code this check mirrors or fakes is unchanged" }],
    why: "the check fakes listComponents and its cache (it would read the component folders), so an edit to components.ts reaches the check only through the MIRRORED excerpts; mirror-cache-keeps-invalidated-load is the same change applied to the fake, and shows what the check then catches. components.test.ts 'does not cache a list whose load an invalidation came during' runs the real cache",
  },
  {
    id: "canonical-key",
    guard:
      "pageGenKey makes relative and absolute aliases of a page share one generation (processing.ts:651-652)",
    file: "processing.ts",
    edits: [
      [
        "  resolve(process.cwd(), absolutePagePath);\n",
        "  absolutePagePath;\n",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: 'every path into processing.ts here is relative ("src/pages/..."): chokidar watches the relative directory.pages (watch.ts:475-481) and listPages joins it (file-system.ts:553), so both forms never meet; processing-build.test.ts covers aliases',
  },
  {
    id: "component-edit-no-invalidate",
    guard:
      "a component edit clears the component list cache (processing.ts:1159)",
    file: "processing.ts",
    edits: [
      [
        "export const selectivelyProcessPages = async (path: string): Promise<void> => {\n  invalidateComponentListCache();\n",
        "export const selectivelyProcessPages = async (path: string): Promise<void> => {\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "NothingStaleAfterEvent" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "full-rebuild-no-invalidate",
    guard:
      "a full rebuild clears the component list cache, so an added component reaches the pages (processing.ts:1380)",
    file: "processing.ts",
    edits: [
      [
        "  resetModuleCheckerForBuild();\n  invalidateComponentListCache();\n  const workers =",
        "  resetModuleCheckerForBuild();\n  const workers =",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticDeleteAddRecreate", rule: "SettlesFresh" },
      { scenario: "staticVsFullRebuildSerial", rule: "SettlesFresh" },
    ],
  },
  {
    id: "delete-ignores-template-routes",
    guard:
      "removePage deletes a template's recorded routes from dist/ (processing.ts:1876-1901)",
    file: "processing.ts",
    edits: [
      [
        "      const tracked = new Set([\n        ...(recordedAtDelete ?? []),\n        ...((ownsRecordedNow && recordedNow) || []),\n      ]);\n",
        "      const tracked = new Set<string>();\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "templateSaveVsDelete", rule: "SettlesFresh" },
      { scenario: "templateVsBootDeleteSerial", rule: "SettlesFresh" },
    ],
  },
  {
    id: "direct-publish-outside-check",
    guard:
      "pageProcessing sends its reload only when its generation is current (processing.ts:1790 inside 1753)",
    file: "processing.ts",
    edits: [
      [
        "            publishTranspiled({ relativePagePath }, () =>\n              isCurrentGeneration(pagePath, generation),\n            );\n            setPagesLeft(claims, pagePath, 0);\n            await endPageBuildsWithErrors(claims, []);\n            resolveAvailable(relativePagePath);\n            return relativePagePath;\n          }\n          // Superseded by a newer generation: do not publish stale state.\n",
        "            resolveAvailable(relativePagePath);\n            return relativePagePath;\n          }\n          publishTranspiled({ relativePagePath: result.relativePagePath });\n          // Superseded by a newer generation: do not publish stale state.\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "NothingStaleAfterEvent" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "batch-write-no-generation",
    guard:
      "a batch write carries the generation the batch claimed, not the current one (processing.ts:1011)",
    file: "processing.ts",
    edits: [
      [
        "          distHtml: result.distHtml,\n          cspHashes: result.cspHashes,\n          generation,\n        });",
        "          distHtml: result.distHtml,\n          cspHashes: result.cspHashes,\n          generation: pageGenerations.get(pageGenKey(job.pagePath)),\n        });",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "mem.storePage stores before it awaits anything (it has no await), so a job that passes its last generation check, stores and queues its write in one macrotask, and the generation current when the write is queued is always the one it claimed: the mutation is equivalent on these paths. Before manifest-await-between-check-and-store was fixed, a store after `await devManifestForPage` could already be stale, and this guard kept its write out of dist/. It matters again if an await on I/O comes between the last check and the write's queueing (the check at :996)",
  },
  {
    id: "delete-bump-late",
    guard:
      "removePage bumps the generation before it removes anything (processing.ts:1862 before 1865-1912)",
    file: "processing.ts",
    edits: [
      ["  bumpPageGeneration(absolutePagePath);\n", ""],
      [
        "  pageProcessingQueues.set(absolutePagePath, removal);\n  await removal;\n};",
        "  pageProcessingQueues.set(absolutePagePath, removal);\n  await removal;\n  bumpPageGeneration(absolutePagePath);\n};",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticSaveVsDelete", rule: "DeletedStaysDeleted" },
      {
        scenario: "serverDeleteVsComponentRebuildPlain",
        rule: "DeletedStaysDeleted",
      },
    ],
  },
  {
    id: "direct-publish-always",
    guard:
      "a superseded pageProcessing job sends no reload (processing.ts:1798-1800)",
    file: "processing.ts",
    edits: [
      [
        "          // Superseded by a newer generation: do not publish stale state.\n          resolveAvailable(undefined);",
        "          // Superseded by a newer generation: do not publish stale state.\n          publishTranspiled({ relativePagePath: result.relativePagePath });\n          resolveAvailable(undefined);",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "NothingStaleAfterEvent" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "batch-no-publish",
    guard:
      "processPageBatch.runJob sends a reload for what it stored (processing.ts:1014-1016)",
    file: "processing.ts",
    edits: [
      [
        "      publishTranspiled({ relativePagePath: result.relativePagePath }, () =>\n        isCurrentGeneration(job.pagePath, generation),\n      );\n      countStoredPage(claims, job.pagePath);\n    }\n    return result;\n  };\n\n  const runJobs",
        "      countStoredPage(claims, job.pagePath);\n    }\n    return result;\n  };\n\n  const runJobs",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "LastReloadIsCurrent" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "LastReloadIsCurrent",
      },
    ],
  },
  {
    id: "direct-no-publish",
    guard:
      "pageProcessing sends a reload for what it stored (processing.ts:1790-1792)",
    file: "processing.ts",
    edits: [
      [
        "            publishTranspiled({ relativePagePath }, () =>\n              isCurrentGeneration(pagePath, generation),\n            );\n            setPagesLeft(claims, pagePath, 0);\n            await endPageBuildsWithErrors(claims, []);\n            resolveAvailable(relativePagePath);",
        "            setPagesLeft(claims, pagePath, 0);\n            await endPageBuildsWithErrors(claims, []);\n            resolveAvailable(relativePagePath);",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "LastReloadIsCurrent" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "LastReloadIsCurrent",
      },
    ],
  },
  {
    id: "coalesce-no-trailing",
    guard:
      "a full rebuild requested while one runs gets a trailing run (coalesced-run.ts:37-41)",
    file: "coalesced-run.ts",
    edits: [
      [
        "    trailing ??= running.then(() => {\n      trailing = null;\n      return start();\n    });\n    return trailing;",
        "    return running;",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticSaveVsDelete", rule: "SettlesFresh" },
      { scenario: "templateSaveVsDelete", rule: "SettlesFresh" },
    ],
  },
  {
    id: "delete-no-rm",
    guard: "removePage deletes a static page's dist/ file (processing.ts:1903)",
    file: "processing.ts",
    edits: [
      [
        "      } else {\n        await deleteDistFile(relativePagePath);\n      }\n",
        "      } else {\n      }\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticSaveVsDelete", rule: "SettlesFresh" },
      { scenario: "staticDeleteAddRecreate", rule: "SettlesFresh" },
    ],
  },
  {
    id: "component-pages-not-selected",
    guard:
      "a component edit rebuilds the pages that use the component (processing.ts:728)",
    file: "processing.ts",
    edits: [
      [
        '  ...mem.pagesThisComponentIsUsedOn(basename(path).split(".")[0].toLowerCase()),\n',
        "",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "SettlesFresh" },
      { scenario: "staticVsComponentBatch", rule: "SettlesFresh" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "SettlesFresh",
      },
    ],
  },
  {
    id: "worker-write-no-generation",
    guard:
      "a worker pass's write carries the generation it captured, not the current one (processing.ts:1576-1582)",
    file: "processing.ts",
    edits: [
      [
        "              distHtml: pageBytes,\n              cspHashes: result.cspHashes,\n              generation,\n            });",
        "              distHtml: pageBytes,\n              cspHashes: result.cspHashes,\n              generation: pageGenerations.get(pageGenKey(job.pagePath)) ?? 0,\n            });",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "mem.storePage stores before it awaits anything (it has no await), so a job that passes its last generation check, stores and queues its write in one macrotask, and the generation current when the write is queued is always the one it claimed: the mutation is equivalent on these paths. Before manifest-await-between-check-and-store was fixed, a store after `await devManifestForPage` could already be stale, and this guard kept its write out of dist/. It matters again if an await on I/O comes between the last check and the write's queueing (the check at :1566)",
  },
  {
    id: "direct-write-no-generation",
    guard:
      "a save's write carries the generation claimed at enqueue, not the current one (processing.ts:1782-1788)",
    file: "processing.ts",
    edits: [
      [
        "                distHtml,\n                cspHashes,\n                generation,\n              });",
        "                distHtml,\n                cspHashes,\n                generation: pageGenerations.get(pageGenKey(pagePath)),\n              });",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "mem.storePage stores before it awaits anything (it has no await), so a job that passes its last generation check, stores and queues its write in one macrotask, and the generation current when the write is queued is always the one it claimed: the mutation is equivalent on these paths. Before manifest-await-between-check-and-store was fixed, a store after `await devManifestForPage` could already be stale, and this guard kept its write out of dist/. It matters again if an await on I/O comes between the last check and the write's queueing (the check at :1769)",
  },
  {
    id: "delete-off-queue",
    guard:
      "removePage removes the page's dist/ file only after the writes already queued for it (processing.ts:1879-1880)",
    file: "processing.ts",
    edits: [
      [
        "  const current =\n    pageProcessingQueues.get(absolutePagePath) ?? Promise.resolve();\n  const removal = current\n",
        "  const removal = Promise.resolve()\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticSaveVsDelete", rule: "DistDeletedStaysDeleted" },
      { scenario: "staticBootDeleteSerial", rule: "DistDeletedStaysDeleted" },
    ],
  },
  {
    id: "delete-no-register",
    guard:
      "removePage registers its dist/ removal on the page's queue, so a write queued after it waits for it (processing.ts:1911)",
    file: "processing.ts",
    edits: [["  pageProcessingQueues.set(absolutePagePath, removal);\n", ""]],
    kind: "survives",
    caughtBy: [],
    why: "a write queued after a delete comes from a job that claimed after it, so it read the page again: here only a re-create's full rebuild. If the removal lands after that write, the delete's own trailing full rebuild (watch.ts:460-467) writes the page again, so dist/ settles the same; DistDeletedStaysDeleted does not apply once the page exists again, and memory and dist/ disagree only for a moment",
  },
  {
    id: "delete-memory-late",
    guard:
      "removePage clears memory before it awaits the dist/ removal (processing.ts:1865-1868 before 1870-1912)",
    file: "processing.ts",
    edits: [
      [
        "  // Memory\n  if (!BascikConfig.isBuild) {\n    mem.removePage(absolutePagePath);\n    templateRoutesForGraph.delete(absolutePagePath);\n  }\n",
        "  // Memory\n  if (!BascikConfig.isBuild) {\n    templateRoutesForGraph.delete(absolutePagePath);\n  }\n",
      ],
      [
        "  pageProcessingQueues.set(absolutePagePath, removal);\n  await removal;\n};",
        "  pageProcessingQueues.set(absolutePagePath, removal);\n  await removal;\n  if (!BascikConfig.isBuild) {\n    mem.removePage(absolutePagePath);\n  }\n};",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "between the delete and its dist/ removal memory still holds the page, but nothing here reads it then: every job that could store or reload it was superseded by the delete's bump (1862), and the boot's held reload of it is dropped (isHeldPublicationCurrent). A request in that window would be served the deleted page, which the check does not model. A re-create stored before the removal ends is cleared by it, and the delete's trailing full rebuild stores it again",
  },
  {
    id: "expansion-no-route-record",
    guard:
      "expanding a route template records its routes, which removePage deletes (processing.ts:531)",
    file: "processing.ts",
    edits: [
      [
        "  templateToGeneratedRelativePaths.set(pagePath, currentGenerated);\n",
        "",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "templateSaveVsDelete", rule: "SettlesFresh" },
      { scenario: "templateVsBootDeleteSerial", rule: "SettlesFresh" },
    ],
  },
  {
    id: "delete-keeps-template-routes",
    guard:
      "removePage forgets a deleted template's routes (processing.ts:1899-1901)",
    file: "processing.ts",
    edits: [
      [
        "        if (ownsRecordedNow || recordedNow === recordedAtDelete) {\n          templateToGeneratedRelativePaths.delete(absolutePagePath);\n        }\n",
        "",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "templateToGeneratedRelativePaths is read only by removePage (processing.ts:1877-1878, 1887-1888), the zero-routes cleanup in expandPageToJobs (476-482) and route pruning (522-529). Keeping a deleted template's entry only lets a later removePage of it (the end of boot's, watch.ts:447) remove dist/post.html again, behind the writes already queued for the page; removePage waits for those writes, so none of them is left behind either way and no rule or count changes. With one route that never changes, pruning finds nothing to remove",
  },
  {
    id: "delete-reads-routes-after-wait",
    guard:
      "removePage reads a template's routes when it is deleted, before it waits for the page's queued writes, and forgets them only while they are still the deleted template's (processing.ts:1877-1878, 1899-1901)",
    file: "processing.ts",
    edits: [
      [
        "        ...(recordedAtDelete ?? []),\n",
        "        ...(recordedNow ?? []),\n",
      ],
      [
        "        if (ownsRecordedNow || recordedNow === recordedAtDelete) {\n",
        "        if (tracked.size > 0) {\n",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "the routes script here always returns the same one route (executeRoutesScript is faked), so a re-created template records the same route set as the deleted one and removing either set removes the same file; only a re-create with a different route set tells them apart. processing.test.ts (\"removes the deleted template's routes, not a re-created template's, when a write is landing\") catches it",
  },
  {
    id: "delete-owns-no-later-routes",
    guard:
      "removePage also removes the routes an older job recorded while the removal waited, when nothing has claimed the page since the delete (processing.ts:1889-1893)",
    file: "processing.ts",
    edits: [
      [
        "      const ownsRecordedNow =\n        pageGenerations.get(pageGenKey(absolutePagePath)) === deletedGeneration;\n",
        "      const ownsRecordedNow = false;\n",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: 'with one route that never changes, routes an older job records while the removal waits are the ones recorded at the delete, so the union adds nothing. processing.test.ts ("removes routes an older job recorded while the removal waited") catches it',
  },
  {
    id: "page-queue-alias",
    guard:
      "the page queues and the template route record treat relative and absolute aliases of a page as one key (processing.ts:1921-1936)",
    file: "processing.ts",
    edits: [
      [
        "      return super.get(pageGenKey(pagePath));\n",
        "      return super.get(pagePath);\n",
      ],
      [
        "      return super.set(pageGenKey(pagePath), value);\n",
        "      return super.set(pagePath, value);\n",
      ],
      [
        "      return super.has(pageGenKey(pagePath));\n",
        "      return super.has(pagePath);\n",
      ],
      [
        "      return super.delete(pageGenKey(pagePath));\n",
        "      return super.delete(pagePath);\n",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: 'every path into processing.ts here is relative ("src/pages/..."), as for canonical-key, so a page never meets its other alias. processing.test.ts ("waits for a write queued under the page\'s relative path when deleted through its absolute path") catches it',
  },
  {
    id: "direct-claim-after-read",
    guard:
      "pageProcessing claims before it reads the page, not after its compile (processing.ts:1724-1725 before 1744)",
    file: "processing.ts",
    edits: [
      [
        "  const claims = claimPages([pagePath]);\n  const generation = claims.generations.get(pagePath)!;\n  const current = pageProcessingQueues.get(pagePath) ?? Promise.resolve();",
        "  let claims = claimPages([]);\n  let generation = 0;\n  const current = pageProcessingQueues.get(pagePath) ?? Promise.resolve();",
      ],
      [
        "          const result = await transpilePage(\n            pagePath,\n            componentList,\n            globalStylesHtml,\n          );\n",
        "          const result = await transpilePage(\n            pagePath,\n            componentList,\n            globalStylesHtml,\n          );\n          claims = claimPages([pagePath]);\n          generation = claims.generations.get(pagePath)!;\n",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "NothingStaleAfterEvent" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "worker-no-publish",
    guard:
      "runWorkerJob sends a reload for what it stored (processing.ts:1584-1586)",
    file: "processing.ts",
    edits: [
      [
        "          publishTranspiled({ relativePagePath: result.relativePagePath }, () =>\n            isCurrentGeneration(job.pagePath, generation),\n          );\n          countStoredPage(claims, job.pagePath);\n        }\n        return result;\n      } catch (error) {",
        "          countStoredPage(claims, job.pagePath);\n        }\n        return result;\n      } catch (error) {",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticBootWorkers", rule: "LastReloadIsCurrent" },
      { scenario: "staticVsFullRebuildWorkers", rule: "LastReloadIsCurrent" },
    ],
  },
  {
    id: "batch-publish-outside-check",
    guard:
      "processPageBatch.runJob sends its reload only when its generation is current (processing.ts:1014 inside 981)",
    file: "processing.ts",
    edits: [
      [
        "      publishTranspiled({ relativePagePath: result.relativePagePath }, () =>\n        isCurrentGeneration(job.pagePath, generation),\n      );\n      countStoredPage(claims, job.pagePath);\n    }\n    return result;\n  };\n\n  const runJobs",
        "      countStoredPage(claims, job.pagePath);\n    }\n    if (result) publishTranspiled({ relativePagePath: result.relativePagePath });\n    return result;\n  };\n\n  const runJobs",
      ],
    ],
    kind: "guard",
    caughtBy: [
      { scenario: "staticVsComponentRebuild", rule: "NothingStaleAfterEvent" },
      {
        scenario: "serverRemovedVsComponentRebuildPlain",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "worker-publish-outside-check",
    guard:
      "runWorkerJob sends its reload only when its captured generation is current (processing.ts:1584 inside 1532)",
    file: "processing.ts",
    edits: [
      [
        "          publishTranspiled({ relativePagePath: result.relativePagePath }, () =>\n            isCurrentGeneration(job.pagePath, generation),\n          );\n          countStoredPage(claims, job.pagePath);\n        }\n        return result;\n      } catch (error) {",
        "          countStoredPage(claims, job.pagePath);\n        }\n        if (result) publishTranspiled({ relativePagePath: result.relativePagePath });\n        return result;\n      } catch (error) {",
      ],
    ],
    kind: "guard",
    caughtBy: [
      {
        scenario: "staticVsFullRebuildWorkers",
        rule: "NothingStaleAfterEvent",
      },
      {
        scenario: "staticTwoSavesVsFullRebuildWorkers",
        rule: "NothingStaleAfterEvent",
      },
    ],
  },
  {
    id: "batch-superseded-crash",
    guard:
      "a batch job a newer one has superseded does not fail (processing.ts:966-1020)",
    file: "processing.ts",
    edits: [
      [
        "      addBuildScriptStats(scriptStats, result.buildScripts);\n    if (result && isCurrentGeneration(job.pagePath, generation)) {\n",
        '      addBuildScriptStats(scriptStats, result.buildScripts);\n    if (result && !isCurrentGeneration(job.pagePath, generation))\n      throw new Error("a superseded job crashed");\n    if (result) {\n',
      ],
    ],
    kind: "weak guard",
    caughtBy: [
      { test: "[staticVsComponentRebuild]" },
      { test: "[staticTwoComponentEdits]" },
    ],
    why: "a job that fails stores and reloads nothing, so no rule breaks, and the error of a superseded job is not reported (837-870). The harness sees the page recorded as failed (mem.recordFailedPage) and stops the run",
  },
  {
    id: "worker-superseded-crash",
    guard:
      "a page worker's result a newer job has superseded does not fail (processing.ts:1521-1617)",
    file: "processing.ts",
    edits: [
      [
        "        if (result && isCurrentGeneration(job.pagePath, generation)) {\n",
        '        if (result && !isCurrentGeneration(job.pagePath, generation))\n          throw new Error("a superseded job crashed");\n        if (result) {\n',
      ],
    ],
    kind: "weak guard",
    caughtBy: [{ test: "[staticVsFullRebuildWorkers]" }],
    why: "as batch-superseded-crash, for the worker pass (its error is dropped at 1652)",
  },
  {
    id: "coalesce-no-trailing-reset",
    guard:
      "once the trailing run starts, a new request queues another one (coalesced-run.ts:38)",
    file: "coalesced-run.ts",
    edits: [["      trailing = null;\n", ""]],
    kind: "guard",
    caughtBy: [{ scenario: "staticDeleteAddRecreate", rule: "SettlesFresh" }],
  },
  {
    id: "coalesce-no-running-reset",
    guard:
      "a finished run clears `running`, so the next request starts a run at once (coalesced-run.ts:29-31)",
    file: "coalesced-run.ts",
    edits: [
      [
        "    })().finally(() => {\n      running = null;\n    });",
        "    })().finally(() => {});",
      ],
    ],
    kind: "survives",
    caughtBy: [],
    why: "with `running` left at a settled promise, a request made after the job went idle goes through `trailing ??= running.then(...)` (coalesced-run.ts:37-41) and starts the job one microtask later instead of at once, and resolves when that run ends, as before. Every request here comes from an action step or from a continuation that runs after a gate's release, and nothing else runs in that microtask drain (every other job is blocked on a gate), so no schedule changes; coalesced-run.test.ts 'starts a new run for a request made after the job went idle' catches it",
  },
  {
    id: "watch-end-of-boot-removal",
    guard:
      "the end of boot removes the pages deleted during boot (watch.ts:447), seen by the check's mirror excerpts",
    file: "watch.ts",
    edits: [
      [
        "      for (const path of pagesRemovedDuringBoot) await removePage(path);\n",
        "",
      ],
    ],
    kind: "weak guard",
    caughtBy: [{ test: "the code this check mirrors or fakes is unchanged" }],
    why: "watch.ts is mirrored, not run (it needs chokidar), so an edit to it reaches the check only through the MIRRORED excerpts; mirror-end-of-boot-removal is the same change applied to the mirror, and shows what the check then catches",
  },
  {
    id: "mirror-end-of-boot-removal",
    guard:
      "the end of boot removes pages deleted during boot (watch.ts:445-449), applied to the check's mirror",
    file: "mirror",
    edits: [],
    kind: "survives",
    caughtBy: [],
    why: "the boot compile claims each page when it lists it, before reading it (processing.ts:1412-1419), so a delete during boot supersedes it and it stores nothing after the delete: within these bounds the end of boot's removePage has nothing left to clear. watch.ts keeps it for what the bounds leave out",
  },
  {
    id: "build-end-unsaid",
    guard:
      "each build of pages says that it has ended, which starts the look for gone pages (processing.ts:850-851)",
    file: "processing.ts",
    edits: [['  eventEmitter.emit("pages-built");\n', ""]],
    kind: "guard",
    caughtBy: [
      {
        scenario: "staticUnseenDeleteVsComponentRebuild",
        rule: "SettlesFresh",
      },
      {
        scenario: "templateUnseenDeleteVsComponentRebuild",
        rule: "SettlesFresh",
      },
    ],
  },
  {
    id: "gone-page-kept",
    guard:
      "a page whose file is missing at both looks is handed to the watcher's unlink handler",
    file: "gone-pages.ts",
    edits: [
      ["    if (!stopped) gone.forEach((page) => onUnlink(page));\n", ""],
    ],
    kind: "guard",
    caughtBy: [
      {
        scenario: "staticUnseenDeleteVsComponentRebuild",
        rule: "SettlesFresh",
      },
      {
        scenario: "templateUnseenDeleteVsComponentRebuild",
        rule: "SettlesFresh",
      },
    ],
  },
  {
    id: "mirror-gone-page-without-rebuild",
    guard:
      "the pages are built again after a gone page is removed, so one that was written again meanwhile comes back (watch.ts' onPageUnlink), applied to the check's mirror",
    file: "mirror",
    edits: [],
    kind: "guard",
    caughtBy: [
      {
        scenario: "staticUnseenDeleteRecreateVsFullRebuild",
        rule: "SettlesFresh",
      },
    ],
  },
];

const LIB = dirname(fileURLToPath(import.meta.url));
/**
 * Where mutants and reports go: the runner's own temp folder, which the
 * suites it spawns inherit (INTERLEAVINGS_MUTANT_DIR), or else a folder for
 * this process. Never a shared name: concurrent runs, from other worktrees
 * too, would overwrite each other's mutants and load another checkout's
 * modules through their absolute imports.
 */
const mutantDir = (): string =>
  process.env.INTERLEAVINGS_MUTANT_DIR ||
  join(tmpdir(), `bascik-publication-mutants-${process.pid}`);

/**
 * The path of the mutated copy of `file` for mutation `id`, written on
 * first use, or undefined when the mutation does not touch `file`. Throws
 * when an edit does not match exactly once.
 */
export const mutantPath = (id: string, file: string): string | undefined => {
  const mutation = MUTATIONS.find((candidate) => candidate.id === id);
  if (!mutation) throw new Error(`no mutation "${id}"`);
  if (mutation.file !== file) return undefined;
  let text = readFileSync(join(LIB, file), "utf8");
  for (const [find, replace] of mutation.edits) {
    const count = text.split(find).length - 1;
    if (count !== 1)
      throw new Error(
        `mutation ${id}: expected one match in ${file}, found ${count}:\n${find}`,
      );
    text = text.replace(find, () => replace);
  }
  // Relative imports point back at the real modules (and so at the suite's mocks).
  text = text.replace(
    /(\bfrom\s+|\bimport\s*\(\s*)"(\.\.?\/[^"]+)"/g,
    (_match, before: string, specifier: string) =>
      `${before}${JSON.stringify(join(LIB, specifier))}`,
  );
  text += `\nexport const __mutant = ${JSON.stringify(id)};\n`;
  mkdirSync(mutantDir(), { recursive: true });
  const path = join(mutantDir(), `${id}.${file}`);
  writeFileSync(path, text);
  return path;
};

interface VitestJson {
  testResults: {
    assertionResults: {
      title: string;
      status: string;
      failureMessages?: string[];
    }[];
  }[];
}

/** What a catch looks like in the runner's report. */
const showCatch = (found: Catch): string =>
  "test" in found
    ? `test "${found.test}"`
    : "rule" in found
      ? `${found.rule} unexplained in ${found.scenario}`
      : "witness" in found
        ? `witness "${found.witness}" unreached in ${found.scenario}`
        : "fixed" in found
          ? `${found.fixed} fixed in ${found.scenario}`
          : "recount" in found
            ? `${found.recount} recounted in ${found.scenario}`
            : "gate" in found
              ? `gate "${found.gate}" never released in ${found.scenario}`
              : `too few schedules in ${found.scenario}`;

/**
 * The catches one failing test shows: for a scenario test, each of the
 * explorer's problem lines ("- ..."); for any other test, its title.
 */
const catchesOf = (
  title: string,
  messages: readonly string[] = [],
): Catch[] => {
  const scenario = /\[(\w+)\]$/.exec(title)?.[1];
  if (!scenario) return [{ test: title }];
  const found: Catch[] = [];
  for (const [, line] of messages.join("\n").matchAll(/^- (.+)$/gm)) {
    let match: RegExpExecArray | null;
    if ((match = /^unexpected violation of (\w+)/.exec(line)))
      found.push({ scenario, rule: match[1] });
    else if ((match = /^witness "(.+)" was never reached/.exec(line)))
      found.push({ scenario, witness: match[1] });
    else if ((match = /^known finding (\S+) no longer breaks/.exec(line)))
      found.push({ scenario, fixed: match[1] });
    else if (
      (match = /^known finding (\S+) breaks \w+ in \d+ schedules/.exec(line))
    )
      found.push({ scenario, recount: match[1] });
    else if (/^only \d+ schedules ran/.test(line))
      found.push({ scenario, minSchedules: true });
    else if ((match = /^gate kind "(.+)" was never released/.exec(line)))
      found.push({ scenario, gate: match[1] });
  }
  // A harness error or another throw: keep the test itself as the catch.
  return found.length > 0 ? found : [{ test: title }];
};

const runSuite = (
  mutant: string | undefined,
): { failed: string[]; passed: string[]; catches: Catch[] } => {
  const output = join(mutantDir(), `${mutant ?? "baseline"}.json`);
  rmSync(output, { force: true });
  spawnSync(
    "corepack",
    [
      "yarn",
      "vitest",
      "run",
      "--project",
      "unit",
      "src/lib/processing-publication.interleavings.test.ts",
      "--reporter=json",
      `--outputFile=${output}`,
    ],
    {
      cwd: join(LIB, "..", ".."),
      env: { ...process.env, INTERLEAVINGS_MUTANT: mutant ?? "" },
      stdio: "ignore",
    },
  );
  const report = JSON.parse(readFileSync(output, "utf8")) as VitestJson;
  const results = report.testResults.flatMap((file) => file.assertionResults);
  const failed = results.filter((result) => result.status === "failed");
  return {
    failed: failed.map((result) => result.title),
    passed: results
      .filter((result) => result.status === "passed")
      .map((result) => result.title),
    catches: failed.flatMap((result) =>
      catchesOf(result.title, result.failureMessages),
    ),
  };
};

const sameCatch = (left: Catch, right: Catch): boolean =>
  "test" in left && "test" in right
    ? right.test.includes(left.test)
    : showCatch(left) === showCatch(right);

/** Why a mutation's result does not match its declaration, or undefined. */
export const judge = (
  mutation: Mutation,
  caught: readonly Catch[],
): string[] => {
  const problems: string[] = [];
  for (const expected of mutation.caughtBy)
    if (!caught.some((found) => sameCatch(expected, found)))
      problems.push(`expected but not seen: ${showCatch(expected)}`);
  const unexplained = caught.filter((found) => "rule" in found);
  switch (mutation.kind) {
    case "guard":
      if (!mutation.caughtBy.some((expected) => "rule" in expected))
        problems.push("a guard must list at least one unexplained rule break");
      break;
    case "weak guard":
    case "not a guard":
    case "survives":
      if (!mutation.why) problems.push(`a ${mutation.kind} needs a why`);
      if (unexplained.length > 0)
        problems.push(
          `breaks rules no finding explains: ${unexplained.map(showCatch).join("; ")}`,
        );
      if (mutation.kind === "survives" && caught.length > 0)
        problems.push("expected to survive, but tests fail");
      break;
    case "fix":
      if (unexplained.length > 0)
        problems.push(
          `the fix breaks rules no finding explains: ${unexplained.map(showCatch).join("; ")}`,
        );
      if (!mutation.caughtBy.some((expected) => "fixed" in expected))
        problems.push("a fix must list at least one fixed finding");
      break;
  }
  return problems;
};

/** The requested ids that name no mutation. */
export const unknownMutationIds = (ids: readonly string[]): string[] =>
  ids.filter((id) => !MUTATIONS.some((mutation) => mutation.id === id));

export const main = (ids: readonly string[]): number => {
  const unknown = unknownMutationIds(ids);
  if (unknown.length > 0) {
    console.error(
      `no mutation ${unknown.map((id) => `"${id}"`).join(", ")}; the ids are:\n${MUTATIONS.map((mutation) => `  ${mutation.id}`).join("\n")}`,
    );
    return 1;
  }
  // This run's own folder, inherited by every suite it spawns.
  const dir = mkdtempSync(join(tmpdir(), "bascik-publication-mutants-"));
  process.env.INTERLEAVINGS_MUTANT_DIR = dir;
  try {
    return runMutations(ids);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const runMutations = (ids: readonly string[]): number => {
  const record = !!process.env.MUTATIONS_RECORD;
  const baseline = runSuite(undefined);
  if (baseline.failed.length > 0) {
    console.error(`the unmutated suite fails: ${baseline.failed.join("; ")}`);
    return 1;
  }
  let mismatches = 0;
  for (const mutation of MUTATIONS) {
    if (ids.length > 0 && !ids.includes(mutation.id)) continue;
    if (mutation.file !== "mirror")
      try {
        mutantPath(mutation.id, mutation.file);
      } catch (error) {
        mismatches++;
        console.log(`✗ ${mutation.id}: ${(error as Error).message}`);
        continue;
      }
    const { failed, passed, catches } = runSuite(mutation.id);
    const loaded = passed.some((title) =>
      title.includes("INTERLEAVINGS_MUTANT"),
    );
    const unique = catches.filter(
      (found, index) =>
        catches.findIndex((other) => showCatch(other) === showCatch(found)) ===
        index,
    );
    if (record) {
      console.log(
        `${mutation.id} (${failed.length} tests fail${loaded ? "" : ", THE MUTANT DID NOT LOAD"}):\n${unique.map((found) => `    ${JSON.stringify(found)},`).join("\n")}`,
      );
      continue;
    }
    const problems = [
      ...(loaded ? [] : ["the mutant did not load"]),
      ...judge(mutation, unique),
    ];
    if (problems.length > 0) mismatches++;
    console.log(
      `${problems.length ? "✗" : "✓"} ${mutation.id} [${mutation.kind}] ${mutation.guard}: ${failed.length} tests fail${mutation.why ? `\n    why: ${mutation.why}` : ""}\n    caught by: ${unique.map(showCatch).join("; ") || "nothing"}${problems.map((problem) => `\n    PROBLEM: ${problem}`).join("")}`,
    );
  }
  if (!record)
    console.log(
      mismatches ? `${mismatches} mismatches` : "every mutation as expected",
    );
  return mismatches ? 1 : 0;
};

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
)
  process.exitCode = main(process.argv.slice(2));
