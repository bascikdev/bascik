# Benchmarks and Profiling Harness

Contributor tooling for measuring Bascik itself. Nothing in this directory ships in the npm package. The public overview lives on the [Testing Internals](https://bascik.dev/internals/testing) page; this file holds the operational detail for running and interpreting captures.

| Command (from the repository root)                  | Entry point              | Purpose                                                                |
| --------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------- |
| `yarn pkg:bench`                                    | `*.bench.ts`             | Vitest throughput benchmarks on fixed inputs                           |
| `yarn workspace @bascik/bascik profile:workload`    | `profile-workload.ts`    | Bounded runtime captures (servers, dev, builds) on a synthetic fixture |
| `yarn workspace @bascik/bascik profile:compiler`    | `compiler-timeline.ts`   | Dev and build timelines on a copy of a real project                    |
| `yarn workspace @bascik/bascik profile:compare`     | `compiler-compare.ts`    | Paired baseline versus candidate compiler runs on one fixture          |
| `yarn workspace @bascik/bascik profile:fuzz`        | `compiler-fuzz.ts`       | Seeded differential checks against a built baseline compiler           |
| `yarn workspace @bascik/bascik profile:minify`      | `minify-differential.ts` | The built-in JavaScript minifier's output compared with its own input  |
| `yarn workspace @bascik/bascik profile:matrix`      | `config-matrix.ts`       | One fixture built under many configs, compared in a browser            |
| `yarn workspace @bascik/bascik profile:summary`     | `profile-summary.ts`     | Read-only CPU sample and hot-line summaries                            |
| `node pkg/bench/profile-boundaries.ts <report-dir>` | `profile-boundaries.ts`  | Resource-boundary capture with optional allocation sampling            |

Supporting modules: `profile-runner.ts` (bounded, process-group-owned command execution), `profile-fixture.ts` and `profile-tls.ts` (synthetic project and private TLS trust), `profile-subject.ts` and `compiler-timeline-subject.ts` (the processes being measured), `profile-load.ts` (load generator), `profile-observers.ts`, `profile-isolate.ts`, and `profile-diagnostics.ts` (worker/child observation, inspector profiling, and event journals).

## Throughput Benchmarks

Benchmarks use Vitest's `bench` test-context fixture and measure the transpilation pipeline on fixed, repeatable inputs. Related benches go in one `bench.compare` call so they print as one table:

```ts
import { test } from "vitest";
import * as processing from "../src/lib/processing.ts";

// Bind imports once: each read of a module export goes through a getter.
const { recursivelyTranspile } = processing;

test("recursivelyTranspile", async ({ bench }) => {
  await bench.compare(
    bench("simple page - one component", () => {
      recursivelyTranspile(simpleHtml, componentList);
    }),
    bench("complex page - nested components", () => {
      recursivelyTranspile(complexHtml, componentList);
    }),
  );
});
```

A single bench uses `await bench("name", fn).run()`. Each `test` has the default 60 second timeout; pass `{ timeout }` as the second argument for large comparisons.

The suite also measures mixed-case raw-text masking, the tag-absent masking fast path, and shared JavaScript segment normalization with and without its memo. Correctness assertions run before timing; these are throughput measurements, not wall-clock test thresholds.

## Differential Compiler Fuzzing

Build both compiler revisions first, using a detached worktree for the baseline rather than stashing changes. Pass absolute package directories containing `dist/lib/`:

```sh
yarn workspace @bascik/bascik profile:fuzz \
  --baseline "$BASELINE_PKG" --candidate "$PWD/pkg" \
  --runs 20000 --seed 31337
```

The default candidate is this workspace's package. Defaults are 2,000 cases per target and seed `31337`. Targets are `expansion`, `props`, `slots`, `tags`, `masking`, and `javascript`. Generated inputs include uppercase markers, quoted and malformed attributes, replacement tokens, nested slots, raw-text elements, and JavaScript whitespace and statement boundaries. Component definitions form an acyclic graph.

Each baseline result is compared with two candidate calls to expose warm-cache drift. HTML, tag offsets, slot results, prop bindings, JavaScript, and thrown error names/messages are compared exactly. No shield-token normalization or known-difference filters are applied. The compiler runs in an empty temporary working directory, which is removed afterward; it does not load the repository's project config.

The command prints JSON and exits nonzero on a mismatch. A failure includes its seed, shrunk counterexample, and replay path. Replay one target with the same compiler snapshots:

```sh
yarn workspace @bascik/bascik profile:fuzz \
  --baseline "$BASELINE_PKG" --candidate "$PWD/pkg" \
  --targets props --runs 20000 --seed 31337 --path '0:1:0'
```

Use the actual path from the failure report. This opt-in check complements unit tests and same-path `profile:compare` builds; it does not execute build scripts, watch files, spawn page workers, or prove browser behavior. The normal unit suite verifies runner comparison, warm-call detection, shrinking/replay, and argument validation without requiring a baseline checkout.

## Minifier Source Comparison (`profile:minify`)

`profile:fuzz` compares two compilers, so it cannot see a bug both have. `profile:minify` compares the built-in JavaScript minifier's output with the source it was given, on real files:

```sh
yarn workspace @bascik/bascik profile:minify "$PWD/node_modules" --sample 3000
```

Each `.js`, `.mjs`, and `.cjs` file under the given paths (absolute, or relative to `pkg/`) is minified by `src/lib/js-minifier.ts`. The source and the result are each parsed and printed by esbuild in one canonical form (whitespace, comments, optional semicolons, and empty statements removed), and the two texts must be equal. A file counts as `syntax` when the minified text no longer parses, `differs` when it parses to another program, and `threw` when the minifier threw. A source esbuild cannot parse is skipped and counted.

The first failures are shrunk to a small input with the same verdict (whole lines first, then pieces of lines) and printed with their minified text; paste one into `src/lib/js-minifier-semantics.test.ts` as the failing test. The command exits 1 when any file fails and 2 on a usage error.

| Option              | Default                  | Meaning                                                                     |
| ------------------- | ------------------------ | --------------------------------------------------------------------------- |
| `--sample <n>`      | every file               | Check about `n` files, chosen by path hash so two runs check the same files |
| `--max-bytes <n>`   | `300000`                 | Skip larger files                                                           |
| `--shrink <n>`      | `20`                     | Shrink the first `n` failures; `0` only lists the files                     |
| `--minifier <path>` | `src/lib/js-minifier.ts` | Module exporting `minifyJs`, for example a saved copy from another revision |
| `--json`            | off                      | Print one JSON object instead of text                                       |

`node_modules` is a good corpus because its packages are written in many styles: without semicolons, with braces on their own lines, bundled, and already minified. The whole of this repository's `node_modules` (about 35,000 files) takes several minutes with `--shrink 0`; a 3,000-file sample takes about 35 seconds. The check is opt-in and is not part of any test suite; `src/lib/minify-differential.test.ts` tests the comparison and the shrinking with stand-in minifiers.

Limits: equal canonical text proves the same program only as far as esbuild's parser and printer are right, and TypeScript, JSX, and non-JavaScript files are not read. esbuild reads every file the same way, so it does not treat `<!--` as the comment a classic script would. Read the shrunk input before treating a report as a bug.

## Config Matrix (`profile:matrix`)

Most fixtures pin one configuration, so interactions between options are thinly tested. `config-matrix.ts` builds one site under about 70 configurations and compares each with the default build. It is a correctness check, not a timing tool.

```sh
yarn pkg:build   # the fixture's build script imports @bascik/bascik/html from dist/
yarn workspace @bascik/bascik profile:matrix
yarn workspace @bascik/bascik profile:matrix --list
yarn workspace @bascik/bascik profile:matrix --only workers+base,base --keep
```

The fixture in `config-matrix-fixture/` is copied to a private temporary directory, which is removed afterwards unless `--keep` is passed. Each variant writes its own config file and runs this workspace's CLI (`src/index.ts --build --config <file>`) into its own output directory, one build after another on the same project path, because instance IDs hash absolute source paths. `--project <dir>` runs the same variants on another project, `--report-dir <dir>` keeps the logs, snapshots, and summary, and `--skip-browser` stops after the byte comparisons. In a `--project` run the two `directories` variants copy the pages and components to `alt/` and remove that folder after the build, so they are reported as not built when the project already has an `alt/` folder.

Each variant states what it must preserve:

| Expectation  | Meaning                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| `bytes`      | Every output file equals the comparison build's (the baseline, or the variant named by `against`)         |
| `html-bytes` | Every HTML file equals the baseline's; generated files such as the sitemap may differ                     |
| `render`     | The browser snapshot equals the baseline's                                                                |
| `builds`     | The option changes rendering by design (`scoping.attributes.id: false`): only a failed build is a finding |

Every `pipeline.workers: true` variant is compared byte for byte with its `workers: false` twin, and the baseline is built twice to check that a build is deterministic.

The browser snapshot (`config-matrix-snapshot.js`, evaluated in Chromium through Playwright) describes every element marked `data-probe="<name>"`: its rendered text, a fixed list of computed styles, its box, its `data-*` attributes, and which probe each ID reference resolves to (`for`, `aria-*`, `href="#..."`, `popovertarget`, `list`, `form`, and `url(#...)` in attributes and CSS). It then clicks every `data-probe="toggle"` and records what changed, which is how a client script's effect is compared. Scoped names never appear in a snapshot, so builds with different `minify.identifiers` settings compare equal when they render the same. Console errors, page errors, and failed requests fail any variant.

To cover a new option, add a variant to `VARIANTS`. To cover a new construct, add it to the fixture with a `data-probe` and, when it needs a new measurement, extend the snapshot. Keep the fixture's stylesheet `<link>` in place: `assets.inlineStyles` variants tolerate the missing file (`allowMissingCss`), because the docs tell authors to remove the link when they inline it.

The command exits 1 when any variant fails and prints each difference as `page.probe.field: this ... | base ...`. It exits 2, before building anything, when `--only` names a variant that does not exist or a flag is missing its value. It runs no dev server and no `bascik --server`; the e2e lanes cover those.

## CPU Profile Summaries

```sh
yarn workspace @bascik/bascik profile:summary \
  /absolute/path/to/capture.cpuprofile --filter component --limit 20
```

This reads an existing V8 profile without modifying it. Self time, inclusive time, and the hottest `positionTicks` lines are grouped by full function location, including column. Recursive frames contribute once per inclusive sample. Negative sampler deltas are clamped to zero. Totals include idle and GC samples and measure sampled time, not end-to-end build duration. Lines refer to the files recorded in the profile, often built JavaScript; no source-map remapping is performed. Profiles without samples or with invalid graph references are rejected.

## Report Directories

Workload captures and build comparisons write to a report directory you pass explicitly. The same rules apply to all of them:

- The path must be absolute and outside the repository and every served, watched, or cleaned output tree.
- The directory must be new or empty. An existing directory must belong to the current user and have mode `0700`. Unsafe roots are rejected before anything is written.
- Manifests and raw captures can contain source code and filesystem paths. Keep them private.
- Run one tool at a time. There are no automatic retries.
- When a profiling unit or integration test fails, it keeps its report directory and prints the path. Successful test runs remove theirs.

`mktemp -d` creates a suitable directory on POSIX systems. The examples below use a `REPORT_DIR` variable set this way:

```sh
REPORT_DIR="$(mktemp -d)"
```

## Runtime Workload Captures (`profile:workload`)

```sh
yarn workspace @bascik/bascik profile:workload --report-dir "$REPORT_DIR"
```

The default matrix runs unprofiled controls, Clinic Doctor, top-level 0x, and Node CPU sampling across HTTP/1.1, HTTP/2 with TLS, static file serving, live development, serial builds, and worker builds. Select a bounded subset with `--tools`, `--scenarios`, and `--rounds`:

```sh
yarn workspace @bascik/bascik profile:workload --tools bubbleprof --scenarios http1 --rounds 20 --report-dir "$REPORT_DIR"
```

Tool choices are `control`, `doctor`, `bubbleprof`, `heapprofiler`, `0x`, and `cpu`. Rounds must be between 1 and 100.

Both copies of 0x in the tree (the top-level one and the one inside Clinic Flame) carry a Yarn patch, `.yarn/patches/0x-npm-*.patch`. Unpatched, a second warning from V8's log preprocess (`Could not find SFI …`) killed the conversion, and 0x then hid the error behind a `path` argument error. `pkg/src/lib/profile-0x.integration.test.ts` fails without the patch. When a 0x update stops the patch applying, re-create it with `yarn patch 0x@npm:<version>` and keep the root `resolutions` entry pointing only at that version.

The `cpu` tool profiles the main subject through `profile-main.ts`, an `--import` preload, instead of native `--cpu-prof`. Native `--cpu-prof` samples from bootstrap, and on Node 24/macOS a sampled thread that takes OpenSSL's provider-store lock for the first time can block on it forever: `import "node:http"` reaches `crypto.getCiphers()` through undici, http2, and tls, and about 5% of 200 concurrent processes stalled there, which a loaded test run reported as `capture deadline exceeded`. The preload warms that state, the default and system CA stores, and the builtins unsampled (`profile-warmup.ts`), starts the inspector profiler at the native 1 ms interval, and writes the profile at exit under the native main-thread name (`CPU.<date>.<time>.<pid>.0.001.cpuprofile`). `profile-isolate.ts` warms the same state before it samples a page worker or script child. The profile leaves out only the warm-up.

### What makes a capture valid

The fixtures check byte-identical asset delivery, API responses, complete streamed responses, source-edit publication, and serial/worker build output. Static hosting checks file delivery only. Failed commands, missing output, invalid response bytes, incomplete tasks, and missing required profiles invalidate the run; exit code zero alone is not enough. Clinic datasets must decode and render. Allocation samples must reference nodes in their captured tree. Incomplete or unattributed captures fail and stay private.

Cold and warm phases describe application-cache state, not physical disk-cache state. The load generator runs without profiler flags.

### Deadlines and process ownership

Every capture command has a 150-second deadline, which leaves cleanup time before the worker profiling test's 180-second limit. At 120 seconds the runner records its own resource state. On macOS it also writes `sample` stack reports for up to four processes in the capture's process group, so a stalled capture keeps evidence of where its threads were waiting.

On POSIX systems, every command (successful, failed, interrupted, or past its deadline) settles its own process group before reporting an outcome. Remaining descendants receive termination, get 500 ms to exit, and are then force-killed, and group absence is checked within one second. On macOS a group whose remaining members have exited but are not yet reaped answers `EPERM`: it still counts as present, a signal to it is a no-op, and the check waits for the members to be reaped. The command's exit code or error is preserved, and a settlement failure is reported alongside it. Windows has no process groups, so only the leader is owned there. Cancellation stops the capture loop. This does not cover uncatchable parent termination or descendants that deliberately leave the process group.

### Event journals

CPU captures append owner-only event journals as worker dispatch, listener entry, inspector operations, artifact writes, replies, and termination occur. Build and shutdown markers do not depend on a successful final result. At 120 seconds, responsive runner and subject event loops record resource snapshots before the capture deadline. Journals help diagnose incomplete work, but they do not replace the required task counts or CPU attribution checks.

### Manifests

Manifests record runtime and profiler versions, hardware, source hashes, configuration, commands, task counts, response hashes, phase timings, memory, and artifact hashes. The profiler and its target must use the same stable project working directory.

### Comparing captures across commits

The subject imports the code under test from `../src`, relative to the harness, so running `profile:workload` from an older checkout runs that checkout's harness too. Since the `cpu` tool moved to `profile-main.ts`, an older harness samples from bootstrap with native `--cpu-prof`, does not warm script children before sampling, and can still stall on the OpenSSL lock, so its bootstrap frames, early hot spots and script-child latency differ for reasons unrelated to the code. To compare a change against an older commit, run this commit's harness on both: in a detached worktree of the older commit, replace `pkg/bench` with a copy of the current one and capture from there. `harnessHashes` in each `manifest.json` records a digest of every bench module the runner reaches (imports, spawned subjects and `--import` preloads), and it must be identical in the two manifests being compared. If the current harness cannot drive the older source, say so next to every number instead of comparing.

### HTTP/2 and TLS

HTTP/2 harness clients verify TLS normally. `profile-tls.ts` issues a private fixture certificate authority and a server certificate whose subject alternative name matches the connection host. The fixture config passes the key and certificate through `http.tls`, and clients trust only that fixture CA. Wrong-CA and hostname-mismatch controls confirm that verification is active rather than bypassed.

### Clinic integration

- Clinic commands (collection, visualization, and help) run with Clinic's supported `NO_INSIGHT` opt-out set in the child environment only. Without it, a fresh non-interactive environment never starts collection and exits zero with no dataset. The runner never reads or writes the user's saved consent, and the fresh-environment unit tests use a disposable `HOME` and XDG directories so an existing consent file cannot mask a false start.
- Clinic instruments its target through `NODE_OPTIONS`, which every Node descendant would otherwise inherit. Profiling subjects therefore start page workers, build-script children, and config `exec` children without Clinic's preloads, trace flags, or inject path.
- Node rotates trace-event logs every 2^19 events, so a large Bubbleprof target writes several `node_trace.<n>.log` files. Clinic's multi-file join can fail on Node 24 with `premature close` and leave a truncated trace. When that is the only failure and the subject completed, `profile:compiler` joins the main process's rotated logs itself, after checking each one is complete and contains only that process's events, and then visualizes the dataset.
- Only the dataset Clinic announces for the main target is decoded and visualized. Any other `<pid>.clinic-<tool>` dataset beside it fails the capture.
- Before a Doctor dataset is visualized, every `processstat` frame is decoded with Doctor's own schema and must form one complete stream with a nondecreasing clock. A truncated or interleaved stream fails with its byte offset instead of a later decoder error.

## Resource Boundaries

`src/lib/profile-resource-boundaries.integration.test.ts` uses isolated native processes and explicit producer and consumer gates. Injected controls verify detection of live timers, open descriptors, serialized independent work, and unfinished streams. Real boundary checks exercise script settlement, response backpressure and disconnect, child permits, source-cycle ordering, worker transfer, disk publication, and cancellation.

Resource samples follow explicit cleanup and event-loop checkpoints. Async hooks track resources created after module setup, including unreferenced timers. Supported platforms also inspect process-wide open descriptors. Closed file handles are not counted as open resources. These checks do not establish Promise reclamation or native allocator behavior.

The standalone entry point accepts a report directory and an optional `--allocation` flag:

```sh
node pkg/bench/profile-boundaries.ts "$REPORT_DIR" --allocation
```

Allocation sampling covers the main script and source-cycle window and stops before worker execution. CPU time, elapsed wait, sampled allocation, and retained heap are separate measurements. Worker queue-to-entry and reply-to-receive timings include scheduling costs, and the controlled worker fixture is not a page-worker CPU profile. HeapProfiler request captures stop through the profiler's own writer after framework cleanup; they do not measure full server shutdown. Use the module retention experiments below for snapshots and retainer paths.

## Compiler Timelines (`profile:compiler`)

`profile:compiler` copies a real Bascik project into a private fixture and times complete dev and build runs against an immutable snapshot of the built compiler. It defaults to the repository docs site. Pass `--source` for another project and `--site-url` to set `BASCIK_SITE_URL`.

```sh
yarn workspace @bascik/bascik profile:compiler --tools control,cpu --modes build --rounds 3 --report-dir "$REPORT_DIR"
```

Tools are `control`, `cpu`, `doctor`, `bubbleprof`, `heapprofiler`, `0x`, and `flame`. Each fixture gets a real, private cache directory, so a capture never reads or clears the original project's script cache.

`timeline-manifest.json` records the compiler `dist` digest, runtime, options, every run, and any failure. `complete` stays `false` unless the whole matrix finished.

The `cpu` tool requires the main isolate's profile and records page-worker profiles against observed worker starts. Build-script children are not covered by that tool. `--worker-cpu` chooses how page workers are profiled:

| Value            | Behavior                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| `all`            | Inherit native `--cpu-prof` in every worker                                                       |
| `first`          | Inherit native `--cpu-prof` in the first worker only                                              |
| `inspector`      | Start the inspector profiler from a preload after worker bootstrap and write one profile per task |
| `none`           | Profile the main isolate only                                                                     |
| `auto` (default) | `all`, unless native worker capture is known to stall on the current runtime, then `none`         |

`--edits` measures dev edits until validated output reaches disk, not until a browser refreshes. On the docs site it edits a page, a Markdown file, and a shared helper. For another project, `--edit-page src/pages/<page>.html` edits one page and implies `--edits`. Pass `--edit-output` when the page does not map to `dist/` under the default directories.

## Paired Compiler Comparisons (`profile:compare`)

`profile:compare` alternates a baseline and a candidate compiler on one prepared private fixture and stops if their emitted HTML differs. Use it to show that a performance change keeps output byte-identical and to compare timings under the same conditions.

```sh
yarn workspace @bascik/bascik profile:compare \
  --project <fixture>/docs \
  --baseline <baseline>/pkg \
  --candidate <candidate>/pkg \
  --mode build --rounds 5 --site-url https://bascik.dev \
  --report-dir "$REPORT_DIR"
```

To run against the built-in pipeline benchmark fixture (25 pages, 10 components, 1,000 component instances with IDs, CSS element and `#id` rules, `aria-*` and `href="#..."` references, `data-bascik-attr-*` and `data-bascik-prop-*` bindings, and `data-bascik-build` scripts) without preparing an external project first, pass `--fixture pipeline`:

```sh
yarn workspace @bascik/bascik profile:compare \
  --fixture pipeline \
  --baseline <baseline>/pkg \
  --candidate <candidate>/pkg \
  --mode build --rounds 5 --site-url https://example.com \
  --report-dir "$REPORT_DIR"
```

Inputs:

- **Fixture (`--project` or `--fixture pipeline`).** Either a Bascik project outside the repository with a real (not symlinked) `node_modules` directory, or `--fixture pipeline` to generate the synthetic pipeline-heavy benchmark site inside the report directory. The project copy that a `profile:compiler` run leaves in its report directory also works. Deterministic instance IDs hash absolute source paths, so emitted HTML is only comparable between builds of the same fixture path.
- **Compilers (`--baseline`, `--candidate`).** Each needs built `dist/`, `bin/`, and `package.json`. A `git worktree` checkout of the baseline revision also records its commit. For the candidate, copy those entries out of `pkg/` into a private directory so later edits do not change the snapshot.

Before each build, the fixture's `node_modules/@bascik/bascik` symlink is pointed at the compiler under test, so config imports and exec scripts use the same snapshot as the compile. The tool refuses to replace anything that is not a symlink.

Rounds (1 to 10) swap which compiler runs first. Cold runs remove the fixture's application cache before each build. Warm runs reuse whatever cache the previous build left, which may come from the other compiler. `comparison.json` reports `byteIdentical`, per-compiler and per-cache-state medians with their samples, and keeps partial results and the failure when a run stops early.

## Module Retention Experiments

`src/lib/module-retention.integration.test.ts` runs bounded native-process experiments with changing-source and stable-source controls. It checks completed responses, framework-owned references, and strong heap retainer paths separately. Framework cache cleanup does not evict Node's ESM cache, and allocation samples alone do not prove reclamation. See "Module Lifetime" under [In-Process Script Module Registry](https://bascik.dev/internals/server#in-process-script-module-registry) for the runtime behavior being measured.

Every sample also fails closed on leaks, in every lane, without the lane test asking: `staleInlineLoads`, `staleModuleEntries` (a superseded `scriptRegistry.load` entry still reachable after GC) and `closedSockets` (a destroyed accepted socket still reachable, observed through the `net.server.socket` diagnostics channel) must be 0, `resources` must equal the baseline's, the subject must have observed at least one socket and one module entry, and no heap snapshot may hold more `Timeout` objects than the first one (unref'd timers are missing from `process.getActiveResourcesInfo()`). The heap analysis fails when the `ScriptRegistry` node has no `cache` property instead of reporting zero namespaces. HTTP/2 captures require Node 24; the test lanes skip them elsewhere and write the reason to stderr.

To keep a capture for inspection, run the helper directly from the repository root. This example keeps a changing-source dev capture of 60 rounds in a new temporary directory:

```sh
node --input-type=module -e '
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRetentionExperiment } from "./pkg/src/lib/module-retention.test-helper.ts";
const directory = await mkdtemp(join(tmpdir(), "bascik-retention-"));
await runRetentionExperiment(directory, true, 60);
console.log(directory);
'
```

Arguments after the directory:

- **Changing source.** `true` edits source between rounds; `false` runs the stable control with the same count.
- **Count.** Must be even and between 2 and 100.
- **Production protocol (optional).** `"http1"` or `"http2"` measures stable-source production requests without edits. Production rounds are request rounds, not compilation generations.

Only disposable subject processes receive GC and snapshot flags. Captures use external deadlines and fail on incomplete requests or publication. Reports include runtime versions, source hashes, checkpoints, and snapshot metadata. Snapshots are written with mode `0600`. Test runs remove temporary artifacts, while explicit captures keep them.

Interruption cancels the capture and terminates its owned POSIX process group with bounded graceful-close and force-kill deadlines. This cannot cover uncatchable parent termination or descendants that leave the group, and Windows does not provide the POSIX group guarantee.

## Interpreting Results

- Compare controls with profiled runs using completed useful work and validated response bytes, not wall time alone.
- Consult separate startup and workload timings before attributing CPU samples.
- Main-isolate CPU profiles do not establish worker or child-process CPU cost. Worker and build-script child profiles are labeled independently.
- Native helpers and libuv threads require separate low-level profiling.
- Inclusive samples describe ancestry, while self samples identify the sampled leaf.
- Instrumentation adds overhead, and a finite fixture does not establish a universal memory or latency budget.

## Known Platform Limitations

- **Worker CPU profiling on macOS with Node 24.** Sampled page workers can block indefinitely on a process-wide native loader lock. `profile:workload` skips the `cpu-workers` capture there and records it under `skipped` in the manifest with the reason (a run that asks for nothing else fails), and `profile:compiler` refuses `--worker-cpu all` and `first`. `inspector` usually completes but can still stall, in which case the capture deadline stops it. Unprofiled worker execution and timelines remain available.
- **Clinic trace joins on Node 24.** See [Clinic integration](#clinic-integration) for the `premature close` recovery.
- **Windows.** Process-group ownership and the `sample` stack reports are POSIX and macOS features. Only the leader process is owned on Windows.
