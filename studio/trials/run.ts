#!/usr/bin/env node
/**
 * yarn workspace @bascik/studio trial [--trial id[,id]] [--builder name[,name]]
 *   [--claude-model sonnet] [--codex-model gpt-6.3-astra] [--copilot-model auto] [--local-model flash-next]
 *   [--run name] [--no-instructions]
 *
 * Runs each trial with each builder: copies the starting project to
 * studio/.try/<run>/<trial>--<builder>/, starts the studio on free ports,
 * opens the studio window in a headless browser as the person would have
 * it, and says the person's lines to the builder agent one turn at a time.
 * After each turn it measures, with no model in the loop: the studio's
 * review of the pages that changed, idiom checks on the files, the tool
 * calls, time and tokens; at the end `bascik --build`, and for a rebuild a
 * comparison with the reference. See trials/README.md.
 */
import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import {
  configuredComponentRoots,
  openProject,
  routeOf,
  type Project,
} from "../src/project.ts";
import { reviewPage } from "../src/review/review.ts";
import { readTokens } from "../src/tokens.ts";
import { studioTools } from "../src/tools.ts";
import {
  claudeCode,
  codex,
  copilot,
  localModel,
  run,
  type Builder,
} from "./builders.ts";
import type { Browser } from "playwright-core";
import { launchChromium } from "../src/review/browser.ts";
import { measureCraft } from "./craft.ts";
import { checkIdiom, type Files, type TokenValue } from "./idiom.ts";
import type { CallRecord } from "./logged-mcp.ts";
import {
  callStats,
  reportMarkdown,
  sharedInOrder,
  summaryRow,
  summaryTable,
  type EyeRecord,
  type FindingBrief,
  type TrialResult,
  type TurnRecord,
} from "./report.ts";
import { TRIALS, type Trial } from "./trials.ts";
import {
  capturePage,
  designerEye,
  diffRatio,
  openWatcher,
  outline,
  selectInFrame,
  shootWindows,
  type Watcher,
} from "./watch.ts";

const HERE = import.meta.dirname;
const STUDIO = join(HERE, "..");
const REPO = join(STUDIO, "..");
const BASCIK_CLI = join(REPO, "pkg", "bin", "bascik.js");
const REFERENCE_WIDTHS = [390, 768, 1440];
/** The most pages the runner reviews after a turn: the focus page, then changed ones. */
const MAX_REVIEWED = 4;

const { values } = parseArgs({
  options: {
    trial: { type: "string" },
    builder: { type: "string" },
    "claude-model": { type: "string", default: "sonnet" },
    "codex-model": { type: "string", default: "gpt-6.3-astra" },
    "copilot-model": { type: "string", default: "auto" },
    "local-model": { type: "string", default: "flash-next" },
    run: { type: "string" },
    rescore: { type: "string" },
    "no-instructions": { type: "boolean", default: false },
  },
});

const pick = <T extends { id?: string; name?: string }>(
  all: readonly T[],
  wanted: string | undefined,
  key: (each: T) => string,
): T[] => {
  if (!wanted) return [...all];
  const names = wanted.split(",");
  const unknown = names.filter(
    (name) => !all.some((each) => key(each) === name),
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown: ${unknown.join(", ")}. Choose from ${all.map(key).join(", ")}.`,
    );
  }
  return all.filter((each) => names.includes(key(each)));
};

const BUILDERS: Builder[] = [
  claudeCode(values["claude-model"]),
  codex(values["codex-model"]),
  copilot(values["copilot-model"]),
  localModel(values["local-model"]),
];

/** A port nothing listens on now. */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until `url` answers 200 with a body that `ready` accepts. */
async function waitFor(
  url: string,
  what: string,
  ready: (body: string) => boolean = () => true,
  ms = 90_000,
): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok && ready(await response.text())) return;
    } catch {
      // Not up yet.
    }
    await sleep(500);
  }
  throw new Error(
    `${what} did not answer at ${url} with a built page within ${ms / 1000}s.`,
  );
}

interface Studio {
  child: ChildProcess;
  url: string;
  projectUrl: string;
}

async function startStudio(project: string, log: string): Promise<Studio> {
  const [port, projectPort] = [await freePort(), await freePort()];
  const out = openSync(log, "a");
  // Its own process group, so stopping it stops both its dev servers.
  const child = spawn(
    process.execPath,
    [
      join(STUDIO, "src", "cli.ts"),
      project,
      "--port",
      String(port),
      "--project-port",
      String(projectPort),
    ],
    { detached: true, stdio: ["ignore", out, out] },
  );
  const studio = {
    child,
    url: `http://localhost:${port}`,
    projectUrl: `http://localhost:${projectPort}`,
  };
  try {
    await waitFor(`${studio.url}/api/canvas`, "The studio");
    // While it compiles, the dev server answers every page with a
    // "Building site…" placeholder; a built page carries source positions.
    await waitFor(
      `${studio.projectUrl}/about`,
      "The project's dev server",
      (body) => body.includes("data-bascik-at="),
    );
  } catch (error) {
    await stopStudio(studio);
    throw error;
  }
  return studio;
}

async function stopStudio(studio: Studio): Promise<void> {
  if (studio.child.exitCode !== null) return;
  const exited = new Promise((resolve) => studio.child.once("exit", resolve));
  try {
    process.kill(-studio.child.pid!, "SIGTERM");
  } catch {
    return;
  }
  const done = await Promise.race([
    exited.then(() => true),
    sleep(10_000).then(() => false),
  ]);
  if (!done) {
    try {
      process.kill(-studio.child.pid!, "SIGKILL");
    } catch {
      // Gone already.
    }
  }
}

/** The text files the agent can change: the project's src and content, and the shared components beside it. */
function snapshot(trialDir: string): Files {
  return snapshotOf(join(trialDir, "project"), join(trialDir, "components"));
}

function snapshotOf(projectDir: string, componentsDir: string): Files {
  const files: Record<string, string> = {};
  const walk = (dir: string, prefix: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`);
      else if (/\.(html|css|ts|js|json|md)$/.test(name)) {
        files[`${prefix}${name}`] = readFileSync(path, "utf8");
      }
    }
  };
  walk(join(projectDir, "src"), "src/");
  walk(join(projectDir, "content"), "content/");
  walk(componentsDir, "../components/");
  return files;
}

const changedPaths = (before: Files, after: Files): string[] =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path])
    .sort();

/** Pages to review: the focus page, pages that changed, pages that use a changed component. */
function pagesToReview(
  trial: Trial,
  changed: string[],
  files: Files,
): string[] {
  const pages = Object.keys(files)
    .filter((path) => path.startsWith("src/pages/") && path.endsWith(".html"))
    .map((path) => path.slice("src/pages/".length))
    .filter((page) => !page.includes("["));
  const components = changed
    .filter(
      (path) =>
        /([a-z0-9-]+)\/\1\.html$/.test(path) && !path.startsWith("src/pages/"),
    )
    .map((path) => path.split("/").at(-2)!);
  const wanted = [
    trial.focus,
    ...changed
      .filter((path) => path.startsWith("src/pages/"))
      .map((path) => path.slice("src/pages/".length)),
    ...pages.filter((page) =>
      components.some((name) =>
        files[`src/pages/${page}`]!.includes(`<${name}`),
      ),
    ),
  ];
  return [...new Set(wanted)]
    .filter((page) => pages.includes(page))
    .slice(0, MAX_REVIEWED);
}

async function reviewPages(
  project: Project,
  projectUrl: string,
  pages: string[],
  shotDir: string,
  runDir: string,
): Promise<{ reviews: TurnRecord["reviews"]; shots: string[] }> {
  const reviews: TurnRecord["reviews"] = [];
  const shots: string[] = [];
  for (const page of pages) {
    try {
      const review = await reviewPage(project, page, projectUrl);
      reviews.push({
        page,
        error: null,
        findings: review.findings.map((each): FindingBrief => ({
          rule: each.rule,
          widths: each.widths,
          at: each.at,
          message: each.message,
          own: each.own,
          element: each.element,
          descriptor: each.descriptor,
          usedAt: each.usedAt,
          scope: each.scope,
          usedByPages: each.usedByPages,
        })),
      });
      for (const shot of review.screenshots) {
        const to = join(
          shotDir,
          `${page.replaceAll("/", "_").replace(/\.html$/, "")}-${shot.width}.png`,
        );
        mkdirSync(dirname(to), { recursive: true });
        cpSync(join(project.root, shot.path), to);
        shots.push(relative(runDir, to));
      }
    } catch (error) {
      reviews.push({ page, findings: [], error: (error as Error).message });
    }
  }
  return { reviews, shots };
}

function readCalls(
  log: string,
  from: number,
): { calls: CallRecord[]; next: number } {
  if (!existsSync(log)) return { calls: [], next: from };
  const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
  return {
    calls: lines.slice(from).map((line) => JSON.parse(line) as CallRecord),
    next: lines.length,
  };
}

/**
 * Built as `bascik --build` builds it, with the workspace's CLI, after the
 * dev servers stopped. The starter makes a sitemap, which needs a site URL:
 * a made-up one.
 */
async function buildProject(projectDir: string): Promise<TrialResult["build"]> {
  const build = await run(
    process.execPath,
    [BASCIK_CLI, "--build", "--site-url", "https://example.com"],
    { cwd: projectDir, timeoutMs: 300_000 },
  );
  return {
    ok: build.code === 0,
    output: `${build.stdout}\n${build.stderr}`.trim().slice(-4000),
  };
}

/**
 * Measure a finished run again without an agent: the idiom of every turn
 * (from the files each turn saved; a run without them gets the last turn
 * measured from the project as it is, against the base project with its
 * seeded files) and the build. For when a check changed after a run.
 */
async function rescore(runDir: string): Promise<void> {
  for (const name of readdirSync(runDir).sort()) {
    const dir = join(runDir, name);
    if (!existsSync(join(dir, "report.json"))) continue;
    const result = JSON.parse(
      readFileSync(join(dir, "report.json"), "utf8"),
    ) as TrialResult;
    const trial = TRIALS.find((each) => each.id === result.trial);
    if (!trial) continue;
    const projectDir = join(dir, "project");
    const project = openProject(
      projectDir,
      await configuredComponentRoots(projectDir),
    );
    const tokens = (await readTokens(project)).tokens;
    const saved = (turn: number): Files | null =>
      existsSync(join(dir, `turn-${turn}`, "files.json"))
        ? (JSON.parse(
            readFileSync(join(dir, `turn-${turn}`, "files.json"), "utf8"),
          ) as Files)
        : null;
    const start = saved(0) ?? baseFiles(trial);
    for (const turn of result.turns) {
      const after =
        saved(turn.turn) ??
        (turn === result.turns.at(-1) ? snapshot(dir) : null);
      if (after) turn.idiom = checkIdiom(start, after, tokens);
      // A turn measured before a check existed has none of its findings.
      else
        turn.idiom = {
          ...turn.idiom,
          rawColors: turn.idiom.rawColors ?? [],
          globalCssChanged: turn.idiom.globalCssChanged ?? [],
        };
    }
    result.build = await buildProject(projectDir);
    writeFileSync(
      join(dir, "report.json"),
      JSON.stringify(result, null, 2) + "\n",
    );
    writeFileSync(join(dir, "report.md"), reportMarkdown(result));
    console.log(`${name}: ${JSON.stringify(summaryRow(result))}`);
  }
  console.log(writeSummary(runDir, basename(runDir), []));
}

/**
 * The summary of every report in the run's folder, so runs of several
 * builders in parallel (one process each, the same --run) end with one
 * table, plus the trials that did not run.
 */
function writeSummary(
  runDir: string,
  name: string,
  skipped: TrialResult[],
): string {
  const all = readdirSync(runDir)
    .filter((each) => existsSync(join(runDir, each, "report.json")))
    .sort()
    .map(
      (each) =>
        JSON.parse(
          readFileSync(join(runDir, each, "report.json"), "utf8"),
        ) as TrialResult,
    );
  const rows = [...all, ...skipped].map(summaryRow);
  const table = summaryTable(rows);
  writeFileSync(join(runDir, "summary.md"), `# Trials ${name}\n\n${table}\n`);
  writeFileSync(
    join(runDir, "summary.json"),
    JSON.stringify(rows, null, 2) + "\n",
  );
  return table;
}

/** The files a trial starts from: the base project's and the shared components, with `prepare` applied. */
function baseFiles(trial: Trial): Files {
  const files: Record<string, string> = {
    ...snapshotOf(
      join(REPO, "examples", trial.base),
      join(REPO, "examples", "components"),
    ),
  };
  for (const [path, text] of Object.entries(trial.prepare?.write ?? {}))
    files[path] = text;
  for (const path of trial.prepare?.remove ?? []) delete files[path];
  return files;
}

async function runTrial(
  trial: Trial,
  builder: Builder,
  runDir: string,
): Promise<TrialResult> {
  const started = Date.now();
  const dir = join(runDir, `${trial.id}--${builder.name}`);
  const result: TrialResult = {
    trial: trial.id,
    title: trial.title,
    builder: builder.name,
    model: builder.model,
    skipped: null,
    startedAt: new Date(started).toISOString(),
    ms: 0,
    baseline: [],
    turns: [],
    build: null,
    compare: [],
    structure: null,
  };
  const why = await builder.unavailable();
  if (why) {
    result.skipped = `not available: ${why}`;
    return result;
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const skip = (source: string) =>
    !/\/(node_modules|dist|\.bascik)(\/|$)/.test(source);
  cpSync(join(REPO, "examples", trial.base), join(dir, "project"), {
    recursive: true,
    filter: skip,
  });
  cpSync(join(REPO, "examples", "components"), join(dir, "components"), {
    recursive: true,
    filter: skip,
  });
  const projectDir = join(dir, "project");

  const studio = await startStudio(projectDir, join(dir, "studio.log"));
  let watcher: Watcher | null = null;
  let browser: Browser | null = null;
  const transcript: string[] = [
    `# Transcript: ${trial.id} × ${builder.name} (${builder.model})`,
    "",
  ];
  try {
    // Measurements run in their own browser; the person's window opens
    // after the seeded files are written, as they would open the studio.
    browser = await launchChromium();
    const project = openProject(
      projectDir,
      await configuredComponentRoots(projectDir),
    );

    // The reference, as the base project builds it, before anything is removed.
    const referenceShots = new Map<number, string>();
    let referenceOutline: string[] | null = null;
    if (trial.reference) {
      const route =
        trial.reference === "index.html"
          ? "/"
          : `/${trial.reference.replace(/\.html$/, "")}`;
      mkdirSync(join(dir, "reference"), { recursive: true });
      for (const width of REFERENCE_WIDTHS) {
        const file = join(dir, "reference", `${width}.png`);
        await capturePage(browser, studio.projectUrl + route, width, file);
        referenceShots.set(width, file);
      }
      referenceOutline = await outline(browser, studio.projectUrl + route);
    }
    for (const [path, text] of Object.entries(trial.prepare?.write ?? {})) {
      mkdirSync(dirname(join(projectDir, path)), { recursive: true });
      writeFileSync(join(projectDir, path), text);
    }
    for (const path of trial.prepare?.remove ?? [])
      rmSync(join(projectDir, path));
    if (trial.prepare) await sleep(3000);
    watcher = await openWatcher(studio.url);

    const tokens: TokenValue[] = (await readTokens(project)).tokens;
    const start = snapshot(dir);
    mkdirSync(join(dir, "turn-0"), { recursive: true });
    writeFileSync(join(dir, "turn-0", "files.json"), JSON.stringify(start));
    // A focus page that is not there yet (a new page) has no baseline of
    // its own; the about page's shows what the shared components bring.
    const firstPages = pagesToReview(trial, [], start);
    const baseline = await reviewPages(
      project,
      studio.projectUrl,
      firstPages.length > 0 ? firstPages : ["about.html"],
      join(dir, "turn-0"),
      dir,
    );
    result.baseline = baseline.reviews;
    await shootWindows(
      watcher,
      (width) => join(dir, "turn-0", `studio-${width}.png`),
      trial.focus,
    );

    const mcpConfig = join(dir, "mcp.json");
    const calls = join(dir, "calls.jsonl");
    writeFileSync(
      mcpConfig,
      JSON.stringify({
        mcpServers: {
          "bascik-studio": {
            type: "stdio",
            command: process.execPath,
            args: [
              join(HERE, "logged-mcp.ts"),
              projectDir,
              calls,
              ...(values["no-instructions"] ? ["--no-instructions"] : []),
            ],
          },
        },
      }),
    );
    const toolNames = studioTools(project).map((tool) => tool.name);
    const cwd = await mkdtemp(join(tmpdir(), `bascik-trial-${builder.name}-`));
    const sessionId = randomUUID();
    let logAt = 0;
    let before = start;
    for (const [index, line] of trial.lines.entries()) {
      const turn = index + 1;
      const turnDir = join(dir, `turn-${turn}`);
      mkdirSync(turnDir, { recursive: true });
      let did: string | null = null;
      if (line.action) {
        const { page, testId, nth } = line.action.select;
        await selectInFrame(watcher, line.action.select);
        did = `clicked the ${testId} number ${nth + 1} in the ${page} frame`;
      }
      const turnStarted = Date.now();
      const output = await builder.turn({
        cwd,
        mcpConfig,
        prompt: line.says,
        first: index === 0,
        last: index === trial.lines.length - 1,
        sessionId,
        attachments:
          line.attachReference && referenceShots.has(1440)
            ? [referenceShots.get(1440)!]
            : [],
        rawFile: join(turnDir, `${builder.name}-output.jsonl`),
        toolNames,
        timeoutMs: builder.name === "local" ? 40 * 60_000 : 20 * 60_000,
      });
      const ms = Date.now() - turnStarted;
      const read = readCalls(calls, logAt);
      logAt = read.next;
      await sleep(1500);
      const after = snapshot(dir);
      writeFileSync(join(turnDir, "files.json"), JSON.stringify(after));
      const changed = changedPaths(before, after);
      const reviewed = await reviewPages(
        project,
        studio.projectUrl,
        pagesToReview(trial, changedPaths(start, after), after),
        turnDir,
        dir,
      );
      const shotWindows = await shootWindows(
        watcher,
        (width) => join(turnDir, `studio-${width}.png`),
        trial.focus,
      );
      result.turns.push({
        turn,
        says: line.says,
        did,
        reply: output.reply,
        ms,
        tokens: output.tokens,
        builderError: output.error,
        stats: callStats(read.calls),
        changedFiles: changed,
        reviews: reviewed.reviews,
        idiom: checkIdiom(start, after, tokens),
        windows: shotWindows.windows,
        shots: [
          ...shotWindows.files.map((file) => relative(dir, file)),
          ...reviewed.shots,
        ],
      });
      transcript.push(
        `## Turn ${turn}`,
        "",
        did ? `(The person ${did}.)` : "",
        `**Person:** ${line.says}`,
        "",
      );
      for (const call of read.calls) {
        transcript.push(
          `- \`${call.tool}\` ${call.input}${call.ok ? "" : `\n  - FAILED: ${call.error}`}${call.findings !== null ? `\n  - findings: ${call.findings}` : ""}`,
        );
      }
      transcript.push("", `**Agent:** ${output.reply || "(nothing)"}`, "");
      if (output.error)
        transcript.push(`**Builder error:** ${output.error}`, "");
      before = after;
    }
    rmSync(cwd, { recursive: true, force: true });

    // The designer's eye on each page reviewed after the last turn.
    result.eye = [];
    for (const review of result.turns.at(-1)?.reviews ?? []) {
      const name = review.page.replaceAll("/", "_").replace(/\.html$/, "");
      const shot = (width: number) =>
        result.turns
          .at(-1)!
          .shots.find((each) => each.endsWith(`${name}-${width}.png`)) ?? null;
      const record: EyeRecord = {
        page: review.page,
        focus: review.page === trial.focus,
        error: null,
        phoneHeaderOneRow: null,
        phoneHeaderLines: null,
        phoneHeaderHeight: null,
        phone: shot(390),
        tablet: shot(768),
        desktop: shot(1440),
        firstScreenPhone: null,
        firstScreenDesktop: null,
        headerDesktop: null,
      };
      try {
        mkdirSync(join(dir, "eye"), { recursive: true });
        const eye = await designerEye(
          browser,
          studio.projectUrl + routeOf(review.page),
          (label) => join(dir, "eye", `${name}-${label}.png`),
        );
        Object.assign(record, {
          phoneHeaderOneRow: eye.phoneHeaderOneRow,
          phoneHeaderLines: eye.phoneHeaderLines,
          phoneHeaderHeight: eye.phoneHeaderHeight,
          firstScreenPhone: relative(dir, eye.firstScreenPhone),
          firstScreenDesktop: relative(dir, eye.firstScreenDesktop),
          headerDesktop: eye.headerDesktop
            ? relative(dir, eye.headerDesktop)
            : null,
        });
      } catch (error) {
        record.error = (error as Error).message;
      }
      // Craft is its own measure: when it fails the eye's record stands and the report shows no craft lines.
      try {
        record.craft = await measureCraft(
          browser,
          studio.projectUrl + routeOf(review.page),
        );
      } catch {
        record.craft = null;
      }
      result.eye.push(record);
    }

    if (referenceShots.size > 0) {
      for (const [width, file] of referenceShots) {
        const last = result.turns.at(-1)!;
        const shot = last.shots.find((each) =>
          each.endsWith(`${trial.focus.replace(/\.html$/, "")}-${width}.png`),
        );
        if (!shot) {
          result.compare.push({
            width,
            diffRatio: null,
            note: "no screenshot of the page after the last turn",
          });
          continue;
        }
        result.compare.push({
          width,
          diffRatio: await diffRatio(browser, file, join(dir, shot)),
          note: null,
        });
      }
      const route =
        trial.focus === "index.html"
          ? "/"
          : `/${trial.focus.replace(/\.html$/, "")}`;
      try {
        const now = await outline(browser, studio.projectUrl + route);
        result.structure = {
          reference: referenceOutline!,
          result: now,
          shared: sharedInOrder(referenceOutline!, now),
        };
      } catch (error) {
        result.compare.push({
          width: 0,
          diffRatio: null,
          note: `outline failed: ${(error as Error).message}`,
        });
      }
    }
  } finally {
    await watcher?.browser.close();
    await browser?.close();
    await stopStudio(studio);
  }

  result.build = await buildProject(projectDir);
  result.ms = Date.now() - started;
  writeFileSync(join(dir, "transcript.md"), transcript.join("\n") + "\n");
  writeFileSync(
    join(dir, "report.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  writeFileSync(join(dir, "report.md"), reportMarkdown(result));
  return result;
}

async function main(): Promise<void> {
  if (values.rescore) {
    await rescore(join(STUDIO, ".try", values.rescore));
    return;
  }
  const trials = pick(TRIALS, values.trial, (trial) => trial.id);
  const builders = pick(BUILDERS, values.builder, (builder) => builder.name);
  const name =
    values.run ?? new Date().toISOString().slice(0, 16).replace(":", "-");
  const runDir = join(STUDIO, ".try", name);
  mkdirSync(runDir, { recursive: true });
  const results: TrialResult[] = [];
  for (const trial of trials) {
    for (const builder of builders) {
      console.log(`${trial.id} × ${builder.name} (${builder.model})…`);
      try {
        results.push(await runTrial(trial, builder, runDir));
      } catch (error) {
        console.error(`  failed: ${(error as Error).stack}`);
        results.push({
          trial: trial.id,
          title: trial.title,
          builder: builder.name,
          model: builder.model,
          skipped: `the runner failed: ${(error as Error).message}`,
          startedAt: new Date().toISOString(),
          ms: 0,
          baseline: [],
          turns: [],
          build: null,
          compare: [],
          structure: null,
        });
      }
      console.log(`  ${JSON.stringify(summaryRow(results.at(-1)!))}`);
    }
  }
  const table = writeSummary(
    runDir,
    name,
    results.filter((result) => result.skipped),
  );
  console.log(`\n${table}\n\nReports: ${relative(process.cwd(), runDir)}`);
}

main().then(
  () => process.exit(0),
  (error: Error) => {
    console.error(error.message);
    process.exit(1);
  },
);
