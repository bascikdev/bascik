// Runs each adapter's tests against the oldest @bascik/bascik its peerDependencies range admits, installed from npm,
// instead of the workspace core that node_modules/@bascik/bascik links to. A peer range states the oldest core a
// dependent needs, so an adapter change that uses a newer core export without raising the floor fails here.
//
// Each adapter is copied into a temporary tree that mirrors the repository layout: `pkg/` there is the published
// floor install with its own dependencies (the adapter tests that spawn the core CLI find it at ../../../pkg, as in
// the repository), and `node_modules/` links every workspace dependency except the @bascik scope, whose `bascik`
// entry links that `pkg/`.
// The adapter is built against the floor's types, then `vitest run` runs (the same suite as `test:ci`).
//
// Usage: node .github/scripts/adapter-core-floor.mjs [cloudflare|netlify ...] [--keep] [-- <vitest args>]
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";

export const CORE = "@bascik/bascik";

/** Copied adapter paths left out of the temporary tree: installs, build output, and tool state. */
const SKIPPED_NAMES = new Set([
  "node_modules",
  "dist",
  "coverage",
  "test-results",
  "playwright-report",
  "publish",
  ".wrangler",
  ".netlify",
  ".bascik",
  ".cache",
]);

/** Top-level repository entries the temporary tree provides itself instead of linking. */
const TREE_OWN = new Set(["pkg", "adapters", "node_modules", ".git"]);

/** The oldest core version an adapter's `peerDependencies` range admits. */
export function coreFloor(packageJson) {
  const range = packageJson.peerDependencies?.[CORE];
  if (!range)
    throw new Error(`${packageJson.name} has no ${CORE} peer dependency`);
  const floor = semver.minVersion(range);
  if (!floor)
    throw new Error(
      `${packageJson.name}: ${CORE} range "${range}" admits no version`,
    );
  return { range, floor: floor.version };
}

/**
 * The workspace `node_modules` entries the temporary tree links: everything but the @bascik scope (the workspace
 * symlinks it replaces) and dot entries other than `.bin` (tool caches such as `.vite` stay out of the repository).
 */
export function linkedEntries(names) {
  return names.filter(
    (name) => name === ".bin" || (!name.startsWith(".") && name !== "@bascik"),
  );
}

/** Whether `path` lies inside `dir`. */
export function isInside(path, dir) {
  const rel = relative(dir, path);
  return (
    rel === "" ||
    (!rel.startsWith("..") && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel))
  );
}

function run(command, args, cwd) {
  console.log(`$ ${command} ${args.join(" ")}   (in ${cwd})`);
  execFileSync(command, args, { cwd, stdio: "inherit", env: process.env });
}

function linkNodeModules(fromDir, toDir) {
  if (!existsSync(fromDir)) return;
  mkdirSync(toDir, { recursive: true });
  for (const name of linkedEntries(readdirSync(fromDir)))
    symlinkSync(realpathSync(join(fromDir, name)), join(toDir, name));
}

/** Installs `version` of the core from npm into `dir` and returns the installed package's real path. */
function installCore(dir, version) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      { private: true, dependencies: { [CORE]: version } },
      null,
      2,
    ),
  );
  run(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      "--loglevel=error",
    ],
    dir,
  );
  const installed = realpathSync(join(dir, "node_modules", CORE));
  const { version: got } = JSON.parse(
    readFileSync(join(installed, "package.json"), "utf8"),
  );
  if (got !== version)
    throw new Error(`npm installed ${CORE}@${got}, expected ${version}`);
  return installed;
}

export function main(argv = process.argv.slice(2)) {
  const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const split = argv.indexOf("--");
  const own = split === -1 ? argv : argv.slice(0, split);
  const vitestArgs = split === -1 ? [] : argv.slice(split + 1);
  const keep = own.includes("--keep");
  const requested = own.filter((arg) => !arg.startsWith("--"));
  const adapters = requested.length
    ? requested
    : readdirSync(join(repoDir, "adapters")).filter((name) => {
        // Every adapter package; adapters/e2e (shared tests, no peer range) is not one.
        const path = join(repoDir, "adapters", name, "package.json");
        return (
          existsSync(path) &&
          Boolean(
            JSON.parse(readFileSync(path, "utf8")).peerDependencies?.[CORE],
          )
        );
      });
  const workDir = realpathSync(
    mkdtempSync(join(tmpdir(), "bascik-adapter-floor-")),
  );
  const cores = new Map();
  try {
    for (const adapter of adapters) {
      const adapterDir = join(repoDir, "adapters", adapter);
      const packageJson = JSON.parse(
        readFileSync(join(adapterDir, "package.json"), "utf8"),
      );
      const { range, floor } = coreFloor(packageJson);
      console.log(
        `\n── ${packageJson.name}: ${CORE} ${range} → testing against ${floor}`,
      );
      if (!cores.has(floor))
        cores.set(floor, installCore(join(workDir, `core-${floor}`), floor));
      const coreDir = cores.get(floor);

      const tree = join(workDir, `repo-${adapter}`);
      const copy = join(tree, "adapters", adapter);
      cpSync(adapterDir, copy, {
        recursive: true,
        filter: (source) =>
          !SKIPPED_NAMES.has(source.slice(source.lastIndexOf(sep) + 1)),
      });
      // A real directory, not a link: the core CLI runs only when its own real path is the script Node was given.
      const pkgDir = join(tree, "pkg");
      cpSync(coreDir, pkgDir, { recursive: true, dereference: true });
      linkNodeModules(join(coreDir, "..", ".."), join(pkgDir, "node_modules"));
      linkNodeModules(
        join(repoDir, "node_modules"),
        join(tree, "node_modules"),
      );
      // The rest of the repository, for tests that read files beside the adapter (a docs page, for one).
      for (const name of readdirSync(repoDir))
        if (!TREE_OWN.has(name))
          symlinkSync(join(repoDir, name), join(tree, name));
      mkdirSync(join(tree, "node_modules", "@bascik"), { recursive: true });
      symlinkSync(pkgDir, join(tree, "node_modules", CORE));
      linkNodeModules(
        join(adapterDir, "node_modules"),
        join(copy, "node_modules"),
      );

      // The adapter must resolve the floor install, never the workspace core.
      const resolved = realpathSync(join(tree, "node_modules", CORE));
      const resolvedVersion = JSON.parse(
        readFileSync(join(resolved, "package.json"), "utf8"),
      ).version;
      if (isInside(resolved, repoDir) || resolvedVersion !== floor)
        throw new Error(
          `${CORE} resolves to ${resolved} (${resolvedVersion}), not the ${floor} install`,
        );
      console.log(`${CORE} resolves to ${resolved} (${resolvedVersion})`);

      const bin = join(tree, "node_modules", ".bin");
      run(join(bin, "tsc"), ["-p", "tsconfig.build.json"], copy);
      run(join(bin, "vitest"), ["run", ...vitestArgs], copy);
    }
  } finally {
    if (keep) console.log(`\nKept ${workDir}`);
    else rmSync(workDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
