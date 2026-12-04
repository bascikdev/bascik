import {
  spawnSync,
  type SpawnSyncOptions,
  type SpawnSyncReturns,
} from "node:child_process";
import { SKILLS_SOURCE_ENV } from "./agent-setup.js";
import { BASCIK_RANGE } from "./scaffold.js";

type SpawnSyncFunction = (
  command: string,
  args: string[],
  options: SpawnSyncOptions,
) => SpawnSyncReturns<Buffer | string>;

export interface NpmInvocation {
  command: string;
  args: string[];
}

/**
 * The command that runs `npm <args>`. `args` must be fixed words such as `install`, never user input.
 *
 * On Windows `npm` is `npm.cmd`, and Node cannot start a `.cmd` file directly: `spawn("npm.cmd")` fails with
 * EINVAL. The documented way is to start `cmd.exe` and give it the script to run, which is what this does.
 * `/d` skips AutoRun commands, `/s` keeps the quoting of the rest of the line as written, `/c` runs it and exits.
 */
export const npmInvocation = (
  args: string[],
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): NpmInvocation =>
  platform === "win32"
    ? {
        command: env.ComSpec || "cmd.exe",
        args: ["/d", "/s", "/c", "npm", ...args],
      }
    : { command: "npm", args };

export interface RunNpmResult {
  ok: boolean;
  /** Why it did not run, when the program could not be started at all. */
  error?: string;
}

/** Runs `npm <args>` in `cwd` with the terminal attached. Never throws: a missing npm is reported, not fatal. */
export const runNpm = (
  args: string[],
  cwd: string,
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    spawn?: SpawnSyncFunction;
  } = {},
): RunNpmResult => {
  const { command, args: commandArgs } = npmInvocation(
    args,
    options.platform,
    options.env,
  );
  const result = (options.spawn ?? spawnSync)(command, commandArgs, {
    cwd,
    stdio: "inherit",
  });
  if (result.error) return { ok: false, error: result.error.message };
  return { ok: result.status === 0 };
};

/** The registry npm uses when no other is configured. */
export const DEFAULT_REGISTRY = "https://registry.npmjs.org/";

/** How long the registry may take to answer before the skills fall back to the default branch. */
const REGISTRY_TIMEOUT_MS = 5_000;

/**
 * Whether `version` is a release that the caret range `range` (such as `^1.0.0`) admits. A prerelease is
 * never admitted, as npm does not install one for a range that does not name it.
 */
export const caretAdmits = (version: string, range: string): boolean => {
  const v = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  const r = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!v || !r) return false;
  const [major, minor, patch] = v.slice(1).map(Number);
  const [rMajor, rMinor, rPatch] = r.slice(1).map(Number);
  // Below 1.0.0 a caret range pins the minor version as well; BASCIK_RANGE never is one.
  if (rMajor === 0 || major !== rMajor) return false;
  return minor !== rMinor ? minor > rMinor : patch >= rPatch;
};

/**
 * The newest published `@bascik/bascik` that BASCIK_RANGE admits, which is the version `npm install` gives a
 * new project, so its skills can be installed from the same release tag. Asks the registry npm is set to
 * use (npm passes `npm_config_registry` to `npm create`). Undefined when the answer is late, missing, or
 * outside the range, and when SKILLS_SOURCE_ENV names another source, as the tests do. Never throws.
 */
export const newestBascikVersion = async (
  options: {
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<string | undefined> => {
  const env = options.env ?? process.env;
  if (env[SKILLS_SOURCE_ENV]) return undefined;
  try {
    const registry =
      env.npm_config_registry || env.NPM_CONFIG_REGISTRY || DEFAULT_REGISTRY;
    // A registry under a path, such as a proxy's, needs the trailing slash to keep that path.
    const base = registry.endsWith("/") ? registry : `${registry}/`;
    const response = await (options.fetch ?? fetch)(
      new URL("@bascik/bascik/latest", base),
      {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(options.timeoutMs ?? REGISTRY_TIMEOUT_MS),
      },
    );
    if (!response.ok) return undefined;
    const { version } = (await response.json()) as { version?: unknown };
    return typeof version === "string" && caretAdmits(version, BASCIK_RANGE)
      ? version
      : undefined;
  } catch {
    return undefined;
  }
};
