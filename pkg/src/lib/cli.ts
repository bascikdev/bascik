/**
 * @module cli
 *
 * CLI argument parsing for the `bascik` binary.
 *
 * `resolveCliAction` is THE one parser: a pure function that maps raw argv
 * (minus node/script) to a decision plus every parsed flag value. `src/index.ts`
 * stays a thin shell, and `config.ts` / `environment.ts` derive their mode and
 * flag values from this same parser so the CLI action and the resolved config
 * can never drift apart.
 *
 * Documented decisions:
 * - Conflicting mode flags (`--build --server`) are rejected, naming both.
 * - Unknown positionals are rejected with a near-match suggestion.
 * - Every value-taking flag accepts both `--flag value` and `--flag=value`.
 * - Repeating a boolean flag is a no-op; for value flags the last occurrence
 *   wins; `--env-file` is repeatable and appends.
 * - Unrecognized flags appearing BEFORE the first recognized bascik token are
 *   treated as Node runtime flags (profiler/wrapper resilience) and dropped;
 *   once a bascik token has been seen, unknown flags are an error.
 */

import { LOG_LEVELS, QUIET_LOG_LEVEL } from "./log-level.ts";
import {
  ALLOWED_HOST_ENTRY_EXPECTATION,
  hostnameExpectation,
  isPlausibleHostname,
  parseAllowedHostsList,
} from "./server-address.ts";

export type CliAction =
  | "init"
  | "add"
  | "check"
  | "graph"
  | "server"
  | "build"
  | "dev"
  | "help"
  | "version"
  | "error";

/** Every value the parser extracted from argv. */
export interface CliFlags {
  config?: string;
  /** Log file path when `--log` was passed (bare `--log` uses the default). */
  log?: string;
  port?: number;
  host?: string;
  /** `--allowed-hosts a,b`: replaces `http.allowedHosts` for this run. */
  allowedHosts?: string[];
  /** From `--log-level`, or `warn` when `--quiet` was passed. */
  logLevel?: string;
  /** `--no-pin`: do not pin the server URL to the top row of the dev terminal. */
  noPin?: boolean;
  siteUrl?: string;
  /** `--events <path|->`: where machine-readable events go (`-` is stdout). */
  events?: string;
  envFiles: string[];
  only?: string[];
  /** Serverless deployment target for `--build` (prompt 131, 142). */
  target?: string;
  strict?: boolean;
  json?: boolean;
  fix?: boolean;
  /** `--typescript`: `--check` also reports TypeScript errors in `type="text/typescript"` scripts. */
  typescript?: boolean;
  force?: boolean;
  yes?: boolean;
  /** `--no-skills`: `bascik init` skips the agent skills question and install. */
  noSkills?: boolean;
  dryRun?: boolean;
  addTargets?: string[];
}

export const DEPLOY_TARGETS = [
  "cloudflare",
  "cloudflare-pages",
  "cloudflare-workers",
  "netlify",
] as const;
export type DeployTarget = string;

export interface CliDecision {
  action: CliAction;
  /** Flags that were not recognized, when action is "error". */
  unknownFlags?: string[];
  /** Human-readable error line(s), when action is "error". */
  errorMessage?: string;
  /**
   * Node options written before the first bascik flag (`bascik
   * --max-old-space-size=4096 --build`). Node never sees them there, so they
   * do nothing; the CLI warns once and points at NODE_OPTIONS.
   */
  ignoredNodeFlags?: string[];
  flags: CliFlags;
}

/** Default log path for a bare `--log`. */
export const DEFAULT_LOG_PATH = ".bascik/build.log";

// The same list config.ts and the config validator use. It lives in log-level.ts because cli.ts cannot import
// config.ts (config.ts imports this module).
const CLI_LOG_LEVELS: readonly string[] = LOG_LEVELS;

/** Boolean flags the CLI understands (no value). */
const BOOLEAN_FLAGS = new Set([
  "--build",
  "--server",
  "--check",
  "--graph",
  "--fix",
  "--typescript",
  "--strict",
  "--json",
  "--force",
  "--yes",
  "-y",
  "--dry-run",
  "--quiet",
  "-q",
  "--no-pin",
  "--no-skills",
  "--help",
  "-h",
  "--version",
  "-v",
]);

/** Flags that require a value, in either `--flag value` or `--flag=value` form. */
const VALUE_FLAGS = new Set([
  "--config",
  "--port",
  "--host",
  "--allowed-hosts",
  "--log-level",
  "--site-url",
  "--env-file",
  "--only",
  "--target",
  "--events",
]);

/** `--log` is the one flag whose value is optional. */
const OPTIONAL_VALUE_FLAGS = new Set(["--log"]);

/** Every flag the parser accepts, for the help-text drift test. */
export const CLI_FLAGS: readonly string[] = [
  ...BOOLEAN_FLAGS,
  ...VALUE_FLAGS,
  ...OPTIONAL_VALUE_FLAGS,
];

/** Positional subcommands the CLI understands. */
const KNOWN_SUBCOMMANDS = new Set(["init", "add"]);

/** Candidates for "Did you mean …" suggestions on unknown tokens. */
const SUGGESTION_CANDIDATES = [
  "init",
  "add",
  "--build",
  "--server",
  "--check",
  "--graph",
  "--fix",
  "--typescript",
  "--strict",
  "--json",
  "--force",
  "--yes",
  "--dry-run",
  "--quiet",
  "--no-pin",
  "--no-skills",
  "--help",
  "--version",
  "--config",
  "--port",
  "--host",
  "--allowed-hosts",
  "--log-level",
  "--site-url",
  "--env-file",
  "--only",
  "--target",
  "--events",
  "--log",
];

/** Small Levenshtein distance, used only for typo suggestions. */
const editDistance = (a: string, b: string): number => {
  const prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  const curr: number[] = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
};

/**
 * Words that belong to another command, so a near match would send the user somewhere wrong. `lint` is the
 * language server's command (`bascik-language-server --check`), not a Bascik one, and within edit distance 2 of
 * `init`, which would scaffold files. There is deliberately no `lint` alias for `--check`: the two commands do
 * different jobs, and the word means one thing.
 */
const NEVER_SUGGEST = new Set(["lint"]);

/** Best near-match candidate for a mistyped token, or undefined when none is close. */
const suggest = (token: string): string | undefined => {
  const normalized = token.replace(/^-+/, "").toLowerCase();
  if (!normalized || NEVER_SUGGEST.has(normalized)) return undefined;
  let best: { candidate: string; distance: number } | undefined;
  for (const candidate of SUGGESTION_CANDIDATES) {
    const distance = editDistance(normalized, candidate.replace(/^-+/, ""));
    if (distance <= 2 && (best === undefined || distance < best.distance)) {
      best = { candidate, distance };
    }
  }
  return best?.candidate;
};

/** Filters out common Node.js internal, profiling, and loader flags and their values. */
export const filterNodeArgs = (args: string[]): string[] => {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    // Skip flags that have a separate parameter argument following them
    if (
      arg === "-r" ||
      arg === "--require" ||
      arg === "--import" ||
      arg === "--loader" ||
      arg === "--experimental-loader"
    ) {
      i++; // skip the parameter value
      continue;
    }

    // Skip self-contained flags or flags with inline values
    if (
      arg === "--prof" ||
      arg === "--print-opt-source" ||
      arg === "--expose-gc" ||
      arg === "--experimental-strip-types" ||
      arg === "--heapprofile" ||
      arg === "--cpuprof" ||
      arg.startsWith("--logfile=") ||
      arg.startsWith("--heapprofile=") ||
      arg.startsWith("--cpuprof=") ||
      arg.startsWith("--inspect=") ||
      arg.startsWith("--inspect-brk=") ||
      arg === "--inspect" ||
      arg === "--inspect-brk" ||
      arg.startsWith("--conditions=")
    ) {
      continue;
    }

    result.push(arg);
  }
  return result;
};

/** A flag Node itself accepts (the NODE_OPTIONS set), named without its value. */
const isNodeOption = (arg: string): boolean =>
  process.allowedNodeEnvironmentFlags.has(
    arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg,
  );

const isRecognizedToken = (arg: string): boolean => {
  if (KNOWN_SUBCOMMANDS.has(arg)) return true;
  if (
    BOOLEAN_FLAGS.has(arg) ||
    VALUE_FLAGS.has(arg) ||
    OPTIONAL_VALUE_FLAGS.has(arg)
  ) {
    return true;
  }
  if (arg.startsWith("--") && arg.includes("=")) {
    const name = arg.slice(0, arg.indexOf("="));
    return (
      VALUE_FLAGS.has(name) ||
      OPTIONAL_VALUE_FLAGS.has(name) ||
      BOOLEAN_FLAGS.has(name)
    );
  }
  return false;
};

export const resolveCliAction = (args: string[]): CliDecision => {
  const ignoredNodeFlags: string[] = [];
  const decision = parseCliArgs(args, ignoredNodeFlags);
  return ignoredNodeFlags.length > 0 && decision.action !== "error"
    ? { ...decision, ignoredNodeFlags }
    : decision;
};

const parseCliArgs = (
  args: string[],
  ignoredNodeFlags: string[],
): CliDecision => {
  const filtered = filterNodeArgs(args);

  const flags: CliFlags = { envFiles: [] };
  const present = new Set<string>();
  const unknownFlags: string[] = [];
  const positionals: string[] = [];
  const valueErrors: string[] = [];
  // Profiler/wrapper resilience: unrecognized flags that precede the first
  // recognized bascik token are treated as Node runtime flags and dropped.
  // When argv contains no bascik token at all, unknown flags still error so a
  // typo like `bascik --builds` never silently starts the dev server.
  const hasKnownToken = filtered.some(isRecognizedToken);
  let seenKnownToken = false;

  const assignValue = (name: string, value: string) => {
    switch (name) {
      case "--config":
        flags.config = value;
        break;
      case "--port": {
        const port = Number.parseInt(value, 10);
        if (
          !/^\d+$/.test(value) ||
          !Number.isInteger(port) ||
          port < 1 ||
          port > 65535
        ) {
          valueErrors.push(
            `Error: --port expects an integer between 1 and 65535 (received "${value}").`,
          );
          return;
        }
        flags.port = port;
        break;
      }
      case "--host":
        // The same rule as http.hostname: a URL, a path or a host:port would
        // otherwise reach server.listen as a raw getaddrinfo error.
        if (!isPlausibleHostname(value)) {
          valueErrors.push(
            `Error: --host ${hostnameExpectation(value, "--port")} (received ${JSON.stringify(value)}).`,
          );
          return;
        }
        flags.host = value;
        break;
      case "--allowed-hosts": {
        // The same rule as an http.allowedHosts entry, checked here so a bad
        // value stops the run before the server starts.
        const parsed = parseAllowedHostsList(value);
        if ("invalid" in parsed) {
          valueErrors.push(
            `Error: --allowed-hosts expects a comma-separated list of hostnames; ${JSON.stringify(parsed.invalid)} is not ${ALLOWED_HOST_ENTRY_EXPECTATION} (received ${JSON.stringify(value)}).`,
          );
          return;
        }
        if (parsed.hosts.length === 0) {
          valueErrors.push(
            `Error: --allowed-hosts expects at least one hostname (received ${JSON.stringify(value)}).`,
          );
          return;
        }
        flags.allowedHosts = parsed.hosts;
        break;
      }
      case "--log-level":
        if (!CLI_LOG_LEVELS.includes(value)) {
          valueErrors.push(
            `Error: --log-level expects one of ${CLI_LOG_LEVELS.join(", ")} (received "${value}").`,
          );
          return;
        }
        flags.logLevel = value;
        break;
      case "--site-url":
        flags.siteUrl = value;
        break;
      case "--env-file":
        flags.envFiles.push(value);
        break;
      case "--only":
        if (!flags.only) flags.only = [];
        flags.only.push(value);
        break;
      case "--target":
        flags.target = value;
        break;
      case "--events":
        flags.events = value;
        break;
      case "--log":
        flags.log = value || DEFAULT_LOG_PATH;
        break;
    }
  };

  for (let i = 0; i < filtered.length; i++) {
    const arg = filtered[i];

    // Inline `--flag=value` form.
    if (arg.startsWith("--") && arg.includes("=")) {
      const name = arg.slice(0, arg.indexOf("="));
      const value = arg.slice(arg.indexOf("=") + 1);
      if (VALUE_FLAGS.has(name) || OPTIONAL_VALUE_FLAGS.has(name)) {
        if (value === "" && !OPTIONAL_VALUE_FLAGS.has(name)) {
          valueErrors.push(`Error: ${name} requires a value.`);
        } else {
          assignValue(name, value);
        }
      } else if (BOOLEAN_FLAGS.has(name)) {
        valueErrors.push(`Error: ${name} does not take a value.`);
      } else if (seenKnownToken || !hasKnownToken || !isNodeOption(name)) {
        unknownFlags.push(arg);
      } else {
        // A Node option before the first bascik token: dropped, and warned
        // about by the caller.
        ignoredNodeFlags.push(arg);
      }
      continue;
    }

    if (
      BOOLEAN_FLAGS.has(arg) ||
      VALUE_FLAGS.has(arg) ||
      OPTIONAL_VALUE_FLAGS.has(arg)
    ) {
      seenKnownToken = true;
      present.add(arg);
      if (VALUE_FLAGS.has(arg)) {
        const next = filtered[i + 1];
        // `--events -` names stdout: the one value that starts with a dash.
        if (
          next !== undefined &&
          (!next.startsWith("-") || (arg === "--events" && next === "-"))
        ) {
          assignValue(arg, next);
          i++;
        } else {
          valueErrors.push(`Error: ${arg} requires a value.`);
        }
      } else if (OPTIONAL_VALUE_FLAGS.has(arg)) {
        const next = filtered[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          assignValue(arg, next);
          i++;
        } else {
          assignValue(arg, "");
        }
      }
      continue;
    }

    if (arg.startsWith("-")) {
      // A Node option before the first bascik token (profiler and wrapper
      // resilience) is dropped rather than hard-failing, and the caller
      // warns that it did nothing. Any other unknown flag is a user error
      // wherever it appears: a leading typo such as `--quite` must not be
      // taken for a Node option.
      if (seenKnownToken || !hasKnownToken || !isNodeOption(arg)) {
        unknownFlags.push(arg);
      } else {
        ignoredNodeFlags.push(arg);
      }
      continue;
    }

    // Positional.
    seenKnownToken = true;
    if (KNOWN_SUBCOMMANDS.has(arg)) {
      present.add(arg);
    } else {
      positionals.push(arg);
    }
  }

  const error = (errorMessage: string): CliDecision => ({
    action: "error",
    unknownFlags: unknownFlags.length > 0 ? unknownFlags : undefined,
    errorMessage,
    flags,
  });

  if (unknownFlags.length > 0) {
    if (unknownFlags.length === 1) {
      const hint = suggest(unknownFlags[0]);
      return error(
        `Error: unknown flag "${unknownFlags[0]}".${hint ? ` Did you mean "${hint}"?` : ""}`,
      );
    }
    return error(`Error: unknown flags: ${unknownFlags.join(", ")}`);
  }

  if (valueErrors.length > 0) {
    return error(valueErrors[0]);
  }

  if (present.has("--help") || present.has("-h")) {
    return { action: "help", flags };
  }
  if (present.has("--version") || present.has("-v")) {
    return { action: "version", flags };
  }

  if (present.has("--force")) flags.force = true;
  if (present.has("--yes") || present.has("-y")) flags.yes = true;
  if (present.has("--dry-run")) flags.dryRun = true;
  if (present.has("--no-skills")) flags.noSkills = true;

  if (present.has("add")) {
    if (present.has("init")) {
      return error("Error: cannot specify multiple subcommands (init, add).");
    }
    if (positionals.length === 0) {
      return error(
        "Error: `bascik add` expects at least one package or component target (e.g. `bascik add @acme/ui` or `bascik add @acme/ui/card`).",
      );
    }
    if (flags.noSkills) {
      return error("Error: --no-skills only applies to init.");
    }
    flags.addTargets = positionals;
    return { action: "add", flags };
  }

  if (present.has("init")) {
    if (positionals.length > 0) {
      const hint = suggest(positionals[0]);
      return error(
        `Error: unexpected argument "${positionals[0]}".${hint ? ` Did you mean "${hint}"?` : ""}`,
      );
    }
    return { action: "init", flags };
  }

  if (positionals.length > 0) {
    const hint = suggest(positionals[0]);
    return error(
      `Error: unexpected argument "${positionals[0]}".${hint ? ` Did you mean "${hint}"?` : ""}`,
    );
  }

  // `--graph` is its own action: it compiles no page and starts no server.
  const modeFlags = ["--build", "--server", "--check", "--graph"].filter(
    (flag) => present.has(flag),
  );
  if (present.has("--graph") && modeFlags.length > 1) {
    return error(
      `Error: --graph cannot be combined with ${modeFlags.filter((flag) => flag !== "--graph").join(", ")}. Run \`bascik --graph --json\` on its own.`,
    );
  }

  if (present.has("--build") && present.has("--server")) {
    return error(
      "Error: --build and --server cannot be used together. " +
        "Run `bascik --build` to produce the output directory, then `bascik --server` to serve it.",
    );
  }

  if (present.has("--strict")) flags.strict = true;
  if (present.has("--json")) flags.json = true;
  if (present.has("--fix")) flags.fix = true;
  if (present.has("--typescript")) flags.typescript = true;
  if (present.has("--no-pin")) flags.noPin = true;

  // `--quiet` is `--log-level warn`. Giving both is a contradiction, so it is rejected instead of one winning.
  if (present.has("--quiet") || present.has("-q")) {
    if (flags.logLevel !== undefined) {
      return error(
        `Error: --quiet is the same as --log-level ${QUIET_LOG_LEVEL}. Use one or the other.`,
      );
    }
    flags.logLevel = QUIET_LOG_LEVEL;
  }

  if (flags.force) {
    return error("Error: --force only applies to add.");
  }

  if (flags.yes) {
    return error("Error: --yes only applies to add and init.");
  }

  if (flags.noSkills) {
    return error("Error: --no-skills only applies to init.");
  }

  if (flags.dryRun) {
    return error("Error: --dry-run only applies to add.");
  }

  const action: CliAction = present.has("--check")
    ? "check"
    : present.has("--graph")
      ? "graph"
      : present.has("--server")
        ? "server"
        : present.has("--build")
          ? "build"
          : "dev";

  // `--graph` starts no server, so a port or host would do nothing.
  if (
    action === "graph" &&
    (flags.port !== undefined || flags.host !== undefined)
  ) {
    return error(
      `Error: ${flags.port !== undefined ? "--port" : "--host"} does not apply to --graph: it starts no server. Read the graph from a running dev server at /__bascik/graph.json instead.`,
    );
  }

  if (flags.strict && action !== "check") {
    return error("Error: --strict only applies to --check.");
  }

  if (flags.json && action !== "check" && action !== "graph") {
    return error("Error: --json only applies to --check and --graph.");
  }

  // The graph is a document for tools; there is no human listing to print instead.
  if (action === "graph" && !flags.json) {
    return error(
      "Error: --graph prints one JSON document and needs --json: `bascik --graph --json`.",
    );
  }

  if (flags.fix && action !== "check") {
    return error("Error: --fix only applies to --check.");
  }

  if (flags.typescript && action !== "check") {
    return error("Error: --typescript only applies to --check.");
  }

  if (flags.noPin && action !== "dev") {
    return error("Error: --no-pin only applies to the dev server.");
  }

  if (
    flags.allowedHosts !== undefined &&
    action !== "dev" &&
    action !== "server"
  ) {
    return error(
      "Error: --allowed-hosts only applies to the dev server and --server.",
    );
  }

  if (flags.log !== undefined && action !== "build") {
    return error("Error: --log only applies to --build.");
  }

  if (flags.events !== undefined && action !== "build" && action !== "dev") {
    return error("Error: --events only applies to the dev server and --build.");
  }

  // Adapter dev mode runs another server and rebuilds with child builds; it
  // writes no events, so the flag is refused rather than doing nothing.
  if (
    flags.events !== undefined &&
    action === "dev" &&
    flags.target !== undefined
  ) {
    return error(
      "Error: --events does not apply to adapter dev mode (--target without --build).",
    );
  }

  if (flags.only !== undefined && action !== "build") {
    return error("Error: --only only applies to --build.");
  }

  if (flags.target !== undefined && action !== "build" && action !== "dev") {
    return error(
      "Error: --target only applies to --build or adapter dev mode.",
    );
  }

  // A deployment bundle is one consistent release inventory; a partial rebuild
  // cannot produce one, so the combination is rejected instead of emitting a
  // half-assembled bundle.
  if (flags.target !== undefined && flags.only !== undefined) {
    return error(
      "Error: --target cannot be combined with --only. A deployment bundle needs a full build.",
    );
  }

  return { action, flags };
};

export const CLI_USAGE = `Usage: bascik [command] [options]

Commands:
  init               Scaffold a new Bascik project in the current directory
  add <package...>   Copy components from an installed npm package into src/components/
                     (<package>/<component> for one, <package>/<folder> for a folder)

Options:
  (no flags)         Start the dev server with watch mode
  --build            Transpile all pages to the output directory (production build)
  --server           Serve the production build over HTTP/1.1
                     (HTTP/2 when http.tls.enabled is set)
  --check            Validate the project (pages, components, config)
  --graph            Print the route graph (pages, generated pages, components,
                     API routes, exec scripts) as one JSON document and exit
                     (needs --json)
  --fix              Apply deterministic fixes during --check, such as adding a
                     missing data-bascik-prop- prefix, then report what remains
  --typescript       Also report TypeScript errors in type="text/typescript"
                     scripts during --check (needs typescript 5 or 6)
  --strict           Treat warnings as errors during --check (exits 1 on warnings)
  --json             Emit structured JSON findings during --check, or the
                     route graph with --graph
  --force            Overwrite modified local components when running add
  --yes, -y          Skip prompts during add and init
  --no-skills        Do not install the Bascik agent skills during init
  --dry-run          List what add would do without writing to disk
  --log [path]       Also write build output to a log file
                     (only with --build; default: .bascik/build.log)
  --only <glob>      Only transpile pages matching the glob, relative to
                     directory.pages (repeatable; only with --build)
  --target <name>    Run an adapter's local runtime with watch and live reload.
                     With --build, emit a deployment bundle under dist/.bascik/<name>/.
  --events <path|->  Append machine-readable events (NDJSON) to a file; "-"
                     writes them to stdout and moves all other output to
                     stderr (dev server and --build; overrides BASCIK_EVENTS)
  --port <n>         Override the server port
                     (overrides BASCIK_SERVER_PORT and http.port)
  --host <name>      Override the server hostname
                     (overrides BASCIK_SERVER_HOST and http.hostname)
  --allowed-hosts <list>
                     Answer only these hosts, comma-separated, such as
                     local,preview.example.com (dev and --server; replaces
                     http.allowedHosts; overrides BASCIK_ALLOWED_HOSTS)
  --log-level <lvl>  Override logging.level: silent, error, warn, info, debug
                     (overrides BASCIK_LOG_LEVEL and logging.level)
  --quiet, -q        Same as --log-level warn: hide per-page, copy, request, and
                     script progress lines. The server address and the
                     transpile summary still print
  --no-pin           Do not pin the server address to the top row of the
                     terminal (dev only; same as BASCIK_PIN_SERVER_URL=0)
  --site-url <url>   Set the site URL for this run (overrides BASCIK_SITE_URL and .env)
  --env-file <path>  Load env vars from a file (repeatable; later files win).
                     Defaults to ./.env when present, silently skipped when not
  --config <path>    Load the config from a specific file instead of
                     ./bascik.config.js, ./bascik.config.mjs, or
                     ./bascik.config.ts
  -h, --help         Show this help text
  -v, --version      Show the installed Bascik version

All value-taking flags accept both "--flag value" and "--flag=value" forms.
`;

/** Known subcommands exported for use in error messages / tests. */
export const CLI_SUBCOMMANDS = KNOWN_SUBCOMMANDS;
