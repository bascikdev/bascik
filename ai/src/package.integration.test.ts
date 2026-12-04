import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { packNpm, publishedManifest } from "../scripts/pack-npm.ts";
import { describeComponent } from "./catalog.ts";

// What a consumer gets, from both ways of packing: `yarn pack`, which builds
// dist/ (through `prepack`) exactly as `yarn npm publish` would, and
// `pack:npm`, which builds in a temporary folder and runs `npm pack`. Each
// tarball is unpacked into a project's node_modules and used from there with
// plain `node`: the source tree's `src/` exports, which only this repository
// can run, are not what is published.

const run = promisify(execFile);
const root = join(import.meta.dirname, "..");
const repository = join(root, "..");
const windows = process.platform === "win32";

type Manifest = {
  name: string;
  version: string;
  files: string[];
  bascik: { components: string };
  peerDependencies: Record<string, string>;
  publishConfig: {
    access: string;
    types: string;
    exports: Record<string, { types: string; default: string }>;
  };
  exports: Record<string, { types: string; default: string }>;
  types: string;
};

const manifest = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
) as Manifest;

let work = "";

async function listFiles(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await listFiles(path)));
    else found.push(path);
  }
  return found;
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** What a consumer has after unpacking one tarball. */
interface Unpacked {
  consumer: string;
  installed: string;
  packed: Manifest;
  files: string[];
}

async function unpack(tarball: string, name: string): Promise<Unpacked> {
  const consumer = join(work, name);
  const installed = join(consumer, "node_modules", "@bascik", "ai");
  await mkdir(installed, { recursive: true });
  // The tarball's files sit under `package/`.
  await run("tar", ["-xzf", tarball, "-C", installed, "--strip-components=1"]);

  // The peers an install would bring: this repository's own copies.
  for (const peer of Object.keys(manifest.peerDependencies)) {
    const target = join(consumer, "node_modules", peer);
    await mkdir(join(target, ".."), { recursive: true });
    await symlink(
      join(repository, "node_modules", peer),
      target,
      windows ? "junction" : "dir",
    );
  }

  return {
    consumer,
    installed,
    packed: JSON.parse(
      await readFile(join(installed, "package.json"), "utf8"),
    ) as Manifest,
    files: (await listFiles(installed)).map((file) =>
      relative(installed, file).split(sep).join("/"),
    ),
  };
}

/** The checkout's files git sees, ignored ones (dist/) included. */
const checkoutState = async (): Promise<string> =>
  (
    await run(
      "git",
      ["status", "--porcelain", "--ignored", "--untracked-files=all", "."],
      { cwd: root, maxBuffer: 64 * 1024 * 1024 },
    )
  ).stdout;

const tarballs = new Map<string, Unpacked>();
let checkoutBefore = "";
let checkoutAfter = "";

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "bascik-ai-pack-"));
  // `pack:npm` first, so the checkout is compared before `yarn pack` builds.
  checkoutBefore = await checkoutState();
  const npmTarball = await packNpm(join(work, "npm"));
  checkoutAfter = await checkoutState();
  tarballs.set("pack:npm", await unpack(npmTarball, "consumer-npm"));

  const tarball = join(work, "ai.tgz");
  // `yarn pack` runs `prepack` (build + LICENSE) and applies `publishConfig`,
  // which is what turns the exports into dist/.
  await run("yarn", ["pack", "--out", tarball], {
    cwd: root,
    shell: windows,
    maxBuffer: 64 * 1024 * 1024,
  });
  tarballs.set("yarn pack", await unpack(tarball, "consumer-yarn"));
});

afterAll(async () => {
  if (work) await rm(work, { recursive: true, force: true });
});

describe("pack:npm", () => {
  it("leaves the checkout as it was", () => {
    expect(checkoutAfter).toBe(checkoutBefore);
  });

  it("writes the manifest a publish would, with nothing left to run", () => {
    const npm = tarballs.get("pack:npm")!.packed as Manifest & {
      scripts?: unknown;
    };
    expect(npm.scripts).toBeUndefined();
    expect(npm.publishConfig).toEqual({ access: "public" });
    expect(publishedManifest({ name: "x", scripts: { a: "b" } })).toEqual({
      name: "x",
    });
  });

  it("packs the same files as yarn pack", () => {
    expect(tarballs.get("pack:npm")!.files.sort()).toEqual(
      tarballs.get("yarn pack")!.files.sort(),
    );
  });
});

describe.each(["yarn pack", "pack:npm"])("the package from %s", (how) => {
  let consumer = "";
  let installed = "";
  let packed: Manifest;
  let files: string[] = [];
  beforeAll(() => {
    ({ consumer, installed, packed, files } = tarballs.get(how)!);
  });

  it("publishes dist/ for every entry, not the source the repository runs", async () => {
    expect(packed.name).toBe("@bascik/ai");
    expect(packed.version).toBe(manifest.version);
    expect(packed.exports).toEqual(manifest.publishConfig.exports);
    expect(packed.types).toBe(manifest.publishConfig.types);
    expect(Object.keys(packed.exports)).toEqual(Object.keys(manifest.exports));
    for (const [entry, target] of Object.entries(packed.exports)) {
      for (const path of [target.default, target.types]) {
        expect(path, entry).toMatch(/^\.\/dist\//);
        expect(await exists(join(installed, path)), `${entry}: ${path}`).toBe(
          true,
        );
      }
      expect(target.default, entry).toMatch(/\.js$/);
      expect(target.types, entry).toMatch(/\.d\.ts$/);
    }
  });

  it("imports every entry with plain node, with its peers resolvable", async () => {
    for (const entry of Object.keys(packed.exports)) {
      const specifier =
        entry === "." ? packed.name : `${packed.name}/${entry.slice(2)}`;
      const { stdout } = await run(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `const m = await import(${JSON.stringify(specifier)});
           console.log(JSON.stringify(Object.keys(m)));`,
        ],
        { cwd: consumer },
      );
      const names = JSON.parse(stdout.trim()) as string[];
      expect(names.length, specifier).toBeGreaterThan(0);
    }
  });

  it("ships components that describe themselves", async () => {
    const folder = join(installed, manifest.bascik.components);
    expect(packed.files).toContain("components/");
    const components = (await listFiles(folder)).filter((file) =>
      file.endsWith(".html"),
    );
    expect(components.length).toBeGreaterThan(15);
    for (const file of components) {
      const described = describeComponent(file, await readFile(file, "utf8"));
      expect(described, file).not.toBeNull();
      expect(described!.description, file).not.toBe("");
    }
    // The modules the voice components' scripts import ship beside them.
    expect(files).toContain("components/chat/voice-call/gemini-live.ts");
    expect(files).toContain("components/chat/chat-voice/sentences.ts");
  });

  it("ships the license and the npm README, and nothing a user did not ask for", () => {
    expect(files).toContain("package.json");
    expect(files).toContain("LICENSE");
    expect(files).toContain("README.md");
    expect(files).not.toContain("NOTES.md");
    const tops = new Set(files.map((file) => file.split("/")[0]));
    expect([...tops].sort()).toEqual(
      ["LICENSE", "README.md", "components", "dist", "package.json"].sort(),
    );
    const unwanted = files.filter(
      (file) =>
        /\.test\.|\.spec\.|\.test-helper\./.test(file) ||
        /(^|\/)(demo|e2e|stress|src|fixtures)\//.test(file) ||
        /(^|\/)(NOTES\.md|playwright\.config|vite\.config|tsconfig[^/]*)/.test(
          file,
        ),
    );
    expect(unwanted).toEqual([]);
  });
});
