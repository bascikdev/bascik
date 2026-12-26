/**
 * @module environment
 *
 * .env Loading and Site URL Resolution
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * The site URL is a per-deployment value, so it is not a config-file key.
 * Three sources, in precedence order (most specific and most ephemeral wins):
 *
 *   --site-url flag  >  BASCIK_SITE_URL env var  >  .env file
 *
 * `.env` loading uses Node 24's built-in `process.loadEnvFile()`; there is no
 * dotenv dependency. A default `./.env` is loaded when present and is silent
 * when missing. Explicit `--env-file=<path>` flags are repeatable, later files
 * override earlier ones, and a missing explicit path is an error (mirroring
 * Node's `--env-file` versus `--env-file-if-exists` distinction).
 *
 * Server and logging flag overrides (`--port`, `--host`, `--allowed-hosts`,
 * `--log-level`, `--quiet`, `--no-pin`) are also applied here, written into
 * the environment (BASCIK_SERVER_PORT, BASCIK_SERVER_HOST,
 * BASCIK_ALLOWED_HOSTS, BASCIK_LOG_LEVEL, BASCIK_PIN_SERVER_URL) so worker threads, which do not inherit
 * `process.argv`, see the same effective settings.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { resolveCliAction } from "./cli.ts";

export const SITE_URL_ENV_VAR = "BASCIK_SITE_URL";

/**
 * Bascik's own variables: a build script that reads one gets no warning about
 * `scripts.cache.environment`. Those that say what a script runs for (the page,
 * pages folder, route, site URL, base, and build) are in the cache key. The
 * others are not, so a script that prints one, such as the server port, must
 * declare it.
 * There are two kinds:
 *
 * - Those Bascik sets: for each script it runs, for every process it starts,
 *   or from a command-line flag. `build-script-env-cache.integration.test.ts`
 *   compares them with what real scripts are given by `--build`, the dev
 *   server, and an adapter's dev build, with every flag that sets one. A new
 *   flag that sets a variable goes into that test too.
 * - Settings only the user sets, which tune how Bascik runs and not what a
 *   site says. Declaring one would run every script again whenever it changes.
 *
 * A name of the site's own is not here, whatever its prefix, and neither is
 * `NODE_ENV`: nothing in Bascik or Node sets it.
 */
export const BASCIK_OWN_VARIABLES: ReadonlySet<string> = new Set([
  "BASCIK_PAGE_PATH",
  "BASCIK_PAGE_FILE",
  "BASCIK_SOURCE_FILE",
  "BASCIK_PAGES_DIR",
  "BASCIK_OUT_DIR",
  "BASCIK_ROUTE",
  "BASCIK_BASE",
  SITE_URL_ENV_VAR,
  "BASCIK_BUILD",
  "BASCIK_SERVER",
  // The build that adapter dev mode (`bascik --target <adapter>`) starts.
  "BASCIK_ADAPTER_DEV",
  "BASCIK_BUILD_LOG",
  "BASCIK_SERVER_PORT",
  "BASCIK_SERVER_HOST",
  "BASCIK_ALLOWED_HOSTS",
  "BASCIK_LOG_LEVEL",
  "BASCIK_PIN_SERVER_URL",
  // What `runDirectiveHandler` gives each script's process.
  "BASCIK_DIRECTIVE_KIND",
  "BASCIK_DIRECTIVE_MAX_BYTES",
  "BASCIK_DIRECTIVE_RESULT_FILE",
  "BASCIK_DIRECTIVE_TARGET",
  "FORCE_COLOR",
  "NO_COLOR",
  "NODE_COMPILE_CACHE",
  // Settings only the user sets.
  "BASCIK_EVENTS",
  "BASCIK_MAX_CHILD_PROCESSES",
]);

export interface EnvFlags {
  siteUrl?: string;
  envFiles: string[];
}

/**
 * Extract `--site-url` and repeatable `--env-file` from raw CLI args.
 * Delegates to the one CLI parser in cli.ts so flag forms (`--flag value`
 * and `--flag=value`) can never drift between modules.
 */
export const parseEnvFlags = (args: string[]): EnvFlags => {
  const { flags } = resolveCliAction(args);
  return { siteUrl: flags.siteUrl, envFiles: flags.envFiles };
};

/**
 * Load `./.env` (if present) followed by each explicit env file. Returns the
 * list of files loaded. A missing default `.env` is silent; a missing
 * explicit file throws.
 *
 * Files are parsed with Node's built-in `util.parseEnv` and merged in order
 * (later files override earlier files, matching Node's `--env-file` flag),
 * then applied to `process.env` only for keys that were not already set. A
 * real environment variable therefore always beats a .env file value: Node
 * documents that for the flag but not for `process.loadEnvFile()`, so the
 * pre-existing keys are snapshotted and protected explicitly instead of
 * relying on unspecified behavior.
 */
export const loadEnvFiles = (
  explicitFiles: string[] = [],
  cwd: string = process.cwd(),
): string[] => {
  const candidates: { path: string; explicit: boolean }[] = [
    { path: resolve(cwd, ".env"), explicit: false },
    ...explicitFiles.map((f) => ({ path: resolve(cwd, f), explicit: true })),
  ];

  const preExistingKeys = new Set(Object.keys(process.env));
  const fileValues: Record<string, string> = {};
  const loaded: string[] = [];

  for (const { path, explicit } of candidates) {
    if (!existsSync(path)) {
      if (explicit) {
        throw new Error(
          `[bascik] error: --env-file "${path}" does not exist. ` +
            `Pass an existing file, or omit the flag to use the default ./.env when present.`,
        );
      }
      continue;
    }
    Object.assign(fileValues, parseEnv(readFileSync(path, "utf8")));
    loaded.push(path);
  }

  for (const [key, value] of Object.entries(fileValues)) {
    if (!preExistingKeys.has(key)) process.env[key] = value;
  }

  return loaded;
};

/** Reject anything that is not an absolute http or https URL. */
export const validateSiteUrl = (value: string): string => {
  let parsed: URL | null = null;
  try {
    parsed = new URL(value);
  } catch {
    // handled below
  }
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    throw new Error(
      `[bascik] error: invalid site URL "${value}".\n` +
        `  Expected an absolute http or https URL, e.g. "https://example.com".`,
    );
  }
  return value;
};

/**
 * Resolve the site URL from CLI args and an environment map. Pure: the
 * `--site-url` flag beats the env var. The env var already reflects any
 * `.env` file values once `bootEnvironment` has run.
 */
export const resolveSiteUrl = (
  args: string[],
  env: NodeJS.ProcessEnv,
): string | undefined => {
  const raw =
    parseEnvFlags(args).siteUrl ?? (env[SITE_URL_ENV_VAR] || undefined);
  if (raw === undefined) return undefined;
  return validateSiteUrl(raw);
};

/**
 * Load env files and apply the `--site-url` flag into `process.env`. The flag
 * is written into the environment (after loading and restoring, so it wins)
 * because worker threads do not inherit `process.argv` — the environment is
 * the one channel every thread and child process shares.
 */
export const bootEnvironment = (
  args: string[] = process.argv.slice(2),
  cwd: string = process.cwd(),
): void => {
  const { flags } = resolveCliAction(args);
  loadEnvFiles(flags.envFiles, cwd);
  if (flags.siteUrl !== undefined) {
    process.env[SITE_URL_ENV_VAR] = flags.siteUrl;
  }
  // Server and logging overrides travel through the environment because
  // worker threads do not inherit process.argv. A flag overwrites any
  // pre-existing variable: flag > env var > config file.
  if (flags.port !== undefined) {
    process.env.BASCIK_SERVER_PORT = String(flags.port);
  }
  if (flags.host !== undefined) {
    process.env.BASCIK_SERVER_HOST = flags.host;
  }
  if (flags.allowedHosts !== undefined) {
    process.env.BASCIK_ALLOWED_HOSTS = flags.allowedHosts.join(",");
  }
  if (flags.logLevel !== undefined) {
    process.env.BASCIK_LOG_LEVEL = flags.logLevel;
  }
  if (flags.noPin === true) {
    process.env.BASCIK_PIN_SERVER_URL = "0";
  }
};

let booted = false;

/** Idempotent boot: load env files and apply CLI flags exactly once. */
export const ensureEnvironmentReady = (): void => {
  if (booted) return;
  booted = true;
  bootEnvironment();
};

/**
 * The resolved, validated site URL, or undefined when no source provides one.
 * Empty string counts as unset. Throws when a provided value is not an
 * absolute http/https URL.
 */
export const getSiteUrl = (): string | undefined => {
  ensureEnvironmentReady();
  const raw = process.env[SITE_URL_ENV_VAR];
  if (raw === undefined || raw === "") return undefined;
  return validateSiteUrl(raw);
};
