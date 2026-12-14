#!/usr/bin/env node

import { appendFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "node:util";
import { CLI_USAGE, resolveCliAction, type CliDecision } from "./lib/cli.ts";
import { readVersion } from "./lib/version.ts";
import { installProcessCrashHandlers } from "./lib/crash-net.ts";
import {
  exitAfterStopping,
  exitOnSignalsAfterStopping,
  isExitInProgress,
} from "./lib/exit-stoppers.ts";
import { stripColors } from "./lib/colors.ts";
import {
  EVENT_SCHEMA_VERSION,
  EVENTS_ENV_VAR,
  elapsedMs,
  emitErrorEvents,
  emitEvent,
  forwardBuildErrorsAsEvents,
  moveHumanOutputToStderr,
  startEventBacklog,
  startEventSink,
} from "./lib/event-stream.ts";
import { PIN_SERVER_URL_ENV_VAR } from "./lib/pinned-banner.ts";

export { readVersion, installProcessCrashHandlers };

export const resolveBuildLogPath = (args: string[]): string | undefined => {
  return resolveCliAction(args).flags.log;
};

export const setupBuildLogging = async (
  buildLogPath: string,
): Promise<string> => {
  const absoluteLogPath = resolve(process.cwd(), buildLogPath);
  await mkdir(dirname(absoluteLogPath), { recursive: true });
  process.env.BASCIK_BUILD_LOG = absoluteLogPath;

  const original = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };

  // Written synchronously: a failing build often prints its reason and exits
  // in the same tick (exitAfterStopping), and that reason is the line a CI
  // log most needs. Build logs are small, so the blocking write is cheap.
  const tee = (target: (...args: unknown[]) => void) => {
    return (...args: unknown[]) => {
      target(...args);
      try {
        appendFileSync(
          absoluteLogPath,
          `${stripColors(format(...args))}\n`,
          "utf8",
        );
      } catch {
        // the terminal still has the line
      }
    };
  };

  console.log = tee(original.log) as typeof console.log;
  console.warn = tee(original.warn) as typeof console.warn;
  console.error = tee(original.error) as typeof console.error;
  console.log(`[bascik] build log: ${absoluteLogPath}`);
  return absoluteLogPath;
};

/**
 * Start the event stream for this run (`event-stream.ts`). `--events` wins
 * over `BASCIK_EVENTS` (and a `.env` file, which the environment boot loads
 * first). Rules:
 * - dev server and `--build`: events go to the target; the dev server also
 *   keeps its backlog for `/__bascik/events` with or without a target.
 * - `--events -`: stdout carries only events; human output moves to stderr
 *   and the server address is not pinned to the terminal.
 * - `bascik --server` and adapter dev mode write no events: the flag is a
 *   parse error there, and a `BASCIK_EVENTS` from the environment is warned
 *   about once and removed, so the adapter's child builds do not inherit it.
 * - a target that cannot be opened throws its message, before any work.
 */
export const setupEventStream = async (
  decision: CliDecision,
): Promise<void> => {
  if (
    decision.action !== "dev" &&
    decision.action !== "build" &&
    decision.action !== "server"
  )
    return;
  // Only the commands that load the environment anyway read `.env` here.
  const { ensureEnvironmentReady } = await import("./lib/environment.ts");
  ensureEnvironmentReady();
  const fromEnv = process.env[EVENTS_ENV_VAR] || undefined;
  const isAdapterDev =
    decision.action === "dev" && decision.flags.target !== undefined;
  if (decision.action === "server" || isAdapterDev) {
    if (fromEnv !== undefined) {
      console.warn(
        `[bascik] warning: ${EVENTS_ENV_VAR} is ignored by ${isAdapterDev ? "adapter dev mode (--target)" : "bascik --server"}: events are written by the dev server and --build only.`,
      );
      delete process.env[EVENTS_ENV_VAR];
    }
    return;
  }
  const target = decision.flags.events ?? fromEnv;
  const hello = {
    kind: "hello" as const,
    version: EVENT_SCHEMA_VERSION,
    bascik: await readVersion(),
    mode: decision.action === "build" ? ("build" as const) : ("dev" as const),
  };
  if (target === "-") {
    moveHumanOutputToStderr();
    process.env[PIN_SERVER_URL_ENV_VAR] = "0";
  }
  if (target !== undefined)
    startEventSink(
      target,
      decision.flags.events !== undefined ? "--events" : EVENTS_ENV_VAR,
      hello,
    );
  if (decision.action === "dev") {
    startEventBacklog(hello);
    const { eventEmitter } = await import("./lib/events.ts");
    forwardBuildErrorsAsEvents(eventEmitter);
  }
};

export const runCli = async (
  args: string[] = process.argv.slice(2),
  options: {
    exitOnFinish?: boolean;
    logger?: (...args: unknown[]) => void;
  } = {},
): Promise<{ action: string; exitCode?: number }> => {
  const exit = (code: number) => {
    if (options.exitOnFinish !== false) {
      process.exit(code);
    }
  };

  const logger = options.logger ?? console.log.bind(console);

  const decision = resolveCliAction(args);
  const buildLogPath = decision.flags.log;
  if (decision.ignoredNodeFlags) {
    const ignored = decision.ignoredNodeFlags.join(" ");
    console.warn(
      `[bascik] warning: ignoring ${ignored}: Node reads its own options before the script, so ${decision.ignoredNodeFlags.length > 1 ? "they do" : "it does"} nothing here. ` +
        `Pass ${decision.ignoredNodeFlags.length > 1 ? "them" : "it"} with NODE_OPTIONS="${ignored}" bascik ...`,
    );
  }

  await setupEventStream(decision);

  if (decision.action === "build" && buildLogPath) {
    await setupBuildLogging(buildLogPath);
  }

  switch (decision.action) {
    case "help":
      console.log(CLI_USAGE);
      return { action: "help", exitCode: 0 };
    case "version":
      console.log(await readVersion());
      return { action: "version", exitCode: 0 };
    case "error": {
      const message =
        decision.errorMessage ??
        `Error: unknown flag${(decision.unknownFlags ?? []).length > 1 ? "s" : ""}: ${(decision.unknownFlags ?? []).join(", ")}`;
      console.error(`${message}\n`);
      console.error(CLI_USAGE);
      exit(1);
      return { action: "error", exitCode: 1 };
    }
    case "init": {
      const { initProject } = await import("./lib/init.ts");
      console.log("\nInitializing Bascik project…\n");
      await initProject({
        yes: decision.flags.yes,
        skills: !decision.flags.noSkills,
      });
      exit(0);
      return { action: "init", exitCode: 0 };
    }
    case "add": {
      const { addComponents } = await import("./lib/add.ts");
      const targets = decision.flags.addTargets ?? [];
      try {
        const result = await addComponents(targets, {
          force: decision.flags.force,
          yes: decision.flags.yes,
          dryRun: decision.flags.dryRun,
        });
        const targetDir =
          relative(process.cwd(), result.targetComponentsDir).replace(
            /\\/g,
            "/",
          ) || ".";
        if (decision.flags.dryRun) {
          logger(
            `[bascik add] dry run: would copy ${result.copiedFiles.length} file(s) into ${targetDir}.`,
          );
          for (const f of result.copiedFiles) {
            logger(`  would copy: ${f.destPath}`);
          }
        } else {
          logger(
            `[bascik add] successfully added ${result.copiedFiles.length} file(s) into ${targetDir}.`,
          );
          for (const f of result.copiedFiles) {
            logger(`  added: ${f.destPath}`);
          }
        }
        exit(0);
        return { action: "add", exitCode: 0 };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        console.error(errMsg);
        exit(1);
        return { action: "add", exitCode: 1 };
      }
    }
    case "check": {
      const { checkProject, formatFindingsHuman, formatFindingsJson } =
        await import("./lib/check.ts");
      const { LanguageServerRequiredError } =
        await import("./lib/check-language-server.ts");
      let findings;
      try {
        findings = await checkProject({
          fix: decision.flags.fix,
          typescript: decision.flags.typescript,
        });
      } catch (error) {
        // The one expected failure is `--fix` with no language server to apply the fixes. Say so, without a stack.
        // Anything else is a bug and keeps its stack.
        if (!(error instanceof LanguageServerRequiredError)) throw error;
        console.error(error.message);
        exit(1);
        return { action: "check", exitCode: 1 };
      }
      if (decision.flags.json) {
        logger(formatFindingsJson(findings));
      } else {
        logger(formatFindingsHuman(findings));
      }
      const exitCode = decision.flags.strict
        ? findings.errors + findings.warnings > 0
          ? 1
          : 0
        : findings.errors > 0
          ? 1
          : 0;
      exit(exitCode);
      return { action: "check", exitCode };
    }
    case "graph": {
      // stdout carries the JSON document and nothing else. Everything else
      // that would print there while the graph is collected (a console.log
      // in the config, which the first import below evaluates, or in a
      // routes script) goes to stderr. A failure that leaves no graph (the
      // config does not load, the pages directory cannot be read) is printed
      // on stderr and exits 1; every other failure is reported inside the
      // document.
      const stdoutWrite = process.stdout.write;
      process.stdout.write = process.stderr.write.bind(
        process.stderr,
      ) as typeof process.stdout.write;
      let json: string;
      try {
        const { collectRouteGraph } = await import("./lib/route-graph.ts");
        const { runTemplateRoutes } = await import("./lib/processing.ts");
        const { listComponents } = await import("./lib/components.ts");
        const graph = await collectRouteGraph({
          templateRoutes: runTemplateRoutes,
          componentList: () => listComponents(),
        });
        json = JSON.stringify(graph, null, 2);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        exit(1);
        return { action: "graph", exitCode: 1 };
      } finally {
        process.stdout.write = stdoutWrite;
      }
      if (options.logger) options.logger(json);
      else {
        // A pipe takes the document in chunks, asynchronously on macOS:
        // exiting before the write's callback would cut it off at the pipe
        // buffer (64 KB to 128 KB). A reader that closes early (`| head`)
        // has taken what it wanted: EPIPE ends the command quietly with 0.
        // Any other write failure is printed on stderr and exits 1.
        const writeError = await new Promise<NodeJS.ErrnoException | null>(
          (done) => {
            process.stdout.once("error", done);
            process.stdout.write(`${json}\n`, (error) => done(error ?? null));
          },
        );
        if (writeError && writeError.code !== "EPIPE") {
          console.error(`Could not write the graph: ${writeError.message}`);
          exit(1);
          return { action: "graph", exitCode: 1 };
        }
      }
      exit(0);
      return { action: "graph", exitCode: 0 };
    }
    case "server": {
      const { startProdServer } = await import("./lib/server-prod.ts");
      await startProdServer();
      return { action: "server", exitCode: 0 };
    }
    case "dev":
      if (decision.flags.target) {
        const { startAdapterDev } = await import("./lib/adapter-dev.ts");
        await startAdapterDev(args, decision.flags);
        return { action: "dev", exitCode: 0 };
      }
    // Plain development uses the built-in server.
    // falls through
    case "build":
    default: {
      const startedAt = performance.now();
      // `--build` ends its events with `done`, so a reader knows it finished
      // and how; the dev server's `ready` and `error` events say that instead.
      const sendDone = (ok: boolean): void => {
        if (decision.action === "build")
          emitEvent({ kind: "done", ok, ms: elapsedMs(startedAt) });
      };
      const { runTranspile } = await import("./transpile.ts");
      // A build has no server, and a dev boot has none yet: until one takes
      // the signals over, a SIGINT, SIGTERM or SIGHUP stops the pipeline.exec
      // children before it ends the process.
      if (options.exitOnFinish !== false) {
        const { stopExecChildren } = await import("./lib/exec.ts");
        exitOnSignalsAfterStopping(stopExecChildren);
      }
      try {
        if (process.send && process.env.BASCIK_ADAPTER_DEV === "1") {
          const { BascikConfig } = await import("./lib/config.ts");
          process.send({
            type: "bascik:adapter-directories",
            distDir: resolve(BascikConfig.directory.out),
            roots: [
              resolve(BascikConfig.directory.pages),
              ...BascikConfig.directory.components.map((root) => resolve(root)),
            ],
          });
        }
        await runTranspile({ exitOnError: options.exitOnFinish !== false });
        sendDone(true);
        return { action: decision.action, exitCode: 0 };
      } catch (err) {
        // Every failure that ended the build or the dev boot, as events.
        emitErrorEvents(err);
        sendDone(false);
        if (options.exitOnFinish !== false) {
          // A signal is already ending the process, and stopping the exec
          // children is what failed the build: that exit keeps its signal.
          if (isExitInProgress())
            return { action: decision.action, exitCode: 1 };
          // Script errors print themselves; print only what has not been printed.
          const { unprintedBuildFailureMessage } =
            await import("./lib/page-diagnostics.ts");
          const unprinted = unprintedBuildFailureMessage(err);
          if (unprinted !== null) console.error(unprinted);
          // A failed build or dev boot may still have page workers loading
          // (exiting then can abort Node 24): stop them first.
          exitAfterStopping(1);
          return { action: decision.action, exitCode: 1 };
        }
        throw err;
      }
    }
  }
};

const isMain =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (isMain) {
  // Install process-level crash net for unexpected rejections / exceptions.
  installProcessCrashHandlers();

  // CLI boundary: anything that escapes runCli (for example a config load
  // failure during a lazy module import) is reported as one clean line. The
  // actionable message is in err.message; a full Node stack and an unhandled
  // rejection banner would only bury it.
  try {
    await runCli(process.argv.slice(2), { exitOnFinish: true });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    exitAfterStopping(1);
  }
}
