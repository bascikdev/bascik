/**
 * `yarn ai:pack:npm [--out <folder>]`: a tarball of `@bascik/ai` that any
 * project can install with npm, built without touching this checkout.
 *
 * The package's own `exports` point at `src/*.ts`, which only this
 * repository runs; `publishConfig` swaps them for `dist/` when Yarn
 * publishes. `npm pack` ignores `publishConfig.exports`, and `yarn pack`
 * builds into the checkout. This compiles `src/` into a temporary folder,
 * writes the manifest a publish would, copies what `files` ships, and runs
 * `npm pack` there. The tarball is the only thing written outside that
 * folder: `<out>/bascik-ai-<version>.tgz`, `out` defaulting to the current
 * folder.
 */
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = join(import.meta.dirname, "..");
const repository = join(root, "..");
const windows = process.platform === "win32";

type Manifest = Record<string, unknown> & {
  publishConfig?: Record<string, unknown> & {
    exports?: unknown;
    types?: unknown;
  };
};

/**
 * The manifest a publish writes: `publishConfig.exports` and `.types`
 * replace the source ones, and nothing runs at pack or install time (the
 * build has already happened).
 */
export function publishedManifest(manifest: Manifest): Manifest {
  const { publishConfig = {}, scripts: _scripts, ...rest } = manifest;
  const { exports, types, ...stillPublish } = publishConfig;
  return {
    ...rest,
    ...(types === undefined ? {} : { types }),
    ...(exports === undefined ? {} : { exports }),
    ...(Object.keys(stillPublish).length
      ? { publishConfig: stillPublish }
      : {}),
  };
}

/** Build and pack the package into `out`; returns the tarball's path. */
export async function packNpm(out: string): Promise<string> {
  const work = await mkdtemp(join(tmpdir(), "bascik-ai-npm-"));
  try {
    const stage = join(work, "package");
    await mkdir(stage);
    // The same compile as `yarn build`, written into the stage, not dist/.
    const tsc = join(
      dirname(
        createRequire(join(root, "package.json")).resolve(
          "typescript/package.json",
        ),
      ),
      "bin",
      "tsc",
    );
    await run(
      process.execPath,
      [
        tsc,
        "-p",
        join(root, "tsconfig.build.json"),
        "--outDir",
        join(stage, "dist"),
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const manifest = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    ) as Manifest;
    await writeFile(
      join(stage, "package.json"),
      `${JSON.stringify(publishedManifest(manifest), null, 2)}\n`,
    );
    // `files` decides what of these ships (component tests are left out).
    await cp(join(root, "components"), join(stage, "components"), {
      recursive: true,
    });
    await cp(join(root, "README.md"), join(stage, "README.md"));
    // The root LICENSE is the source of truth, as in `prepack`.
    await cp(join(repository, "LICENSE"), join(stage, "LICENSE"));

    const target = resolve(out);
    await mkdir(target, { recursive: true });
    const { stdout } = await run(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", target],
      { cwd: stage, shell: windows, maxBuffer: 64 * 1024 * 1024 },
    );
    const [packed] = JSON.parse(stdout) as { filename: string }[];
    if (!packed) throw new Error("npm pack reported no tarball.");
    return join(target, packed.filename);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const at = process.argv.indexOf("--out");
  const out = at === -1 ? process.cwd() : process.argv[at + 1];
  if (!out) {
    console.error("Usage: pack-npm.ts [--out <folder>]");
    process.exit(2);
  }
  console.log(await packNpm(out));
}
