import { describe, expect, it } from "vitest";
import { PACKAGES } from "../../../.github/scripts/release.mjs";
import {
  SHIPPED,
  changedFields,
  describe as describeChanges,
  unreleasedChanges,
} from "../../../.github/scripts/version-bumps.mjs";

type Manifest = Record<string, unknown>;

interface Fixture {
  /** Release tags on origin, such as `adapter-netlify-v1.0.0`. */
  remoteTags?: string[];
  /** Tags already in the local clone. */
  localTags?: string[];
  shallow?: boolean;
  /** Changed files `git diff --name-only <ref> --` prints, per tag. */
  diffs?: Record<string, string[]>;
  /** The package.json each released tag holds, per tag. */
  released?: Record<string, Manifest>;
  /** Working-tree manifests, per package directory. */
  current?: Record<string, Manifest>;
}

const NAMES: Record<string, string> = {
  lsp: "@bascik/language-server",
  pkg: "@bascik/bascik",
  create: "create-bascik",
  "adapters/cloudflare": "@bascik/adapter-cloudflare",
  "adapters/netlify": "@bascik/adapter-netlify",
  "extensions/vscode-bascik": "bascik-vscode",
};

const manifest = (dir: string, extra: Manifest = {}): Manifest => ({
  name: NAMES[dir],
  version: "1.0.0",
  ...extra,
});

function fixture({
  remoteTags = [],
  localTags = [],
  shallow = true,
  diffs = {},
  released = {},
  current = {},
}: Fixture = {}) {
  const calls: string[][] = [];
  const run = (args: string[]): string => {
    calls.push(args);
    const [command] = args;
    if (command === "ls-remote") {
      // Annotated tags list twice; the peeled line ends in ^{}.
      return args
        .slice(3)
        .map((ref) => ref.replace(/^refs\/tags\//, ""))
        .filter((tag) => remoteTags.includes(tag))
        .flatMap((tag) => [
          `${"a".repeat(40)}\trefs/tags/${tag}`,
          `${"b".repeat(40)}\trefs/tags/${tag}^{}`,
        ])
        .join("\n");
    }
    if (command === "rev-parse" && args[1] === "--is-shallow-repository")
      return String(shallow);
    if (command === "rev-parse") {
      const tag = args[3]
        .replace(/^refs\/tags\//, "")
        .replace(/\^\{commit\}$/, "");
      if (!localTags.includes(tag)) throw new Error("not a local ref");
      return "a".repeat(40);
    }
    if (command === "fetch") return "";
    if (command === "diff") {
      const tag = args[2].replace(/^refs\/tags\//, "");
      return (diffs[tag] ?? []).join("\n");
    }
    if (command === "show") {
      const [ref, path] = args[1].split(":");
      const tag = ref.replace(/^refs\/tags\//, "");
      const dir = path.replace(/\/package\.json$/, "");
      return JSON.stringify(released[tag] ?? manifest(dir));
    }
    throw new Error(`Unexpected git ${args.join(" ")}`);
  };
  const manifestOf = (dir: string) => current[dir] ?? manifest(dir);
  return { calls, run, manifestOf };
}

describe("unreleasedChanges", () => {
  it("names a shipped path for every package release.mjs publishes", () => {
    expect(Object.keys(SHIPPED).sort()).toEqual(
      PACKAGES.map((pkg) => pkg.id).sort(),
    );
  });

  it("passes a version that is not released yet without diffing it", () => {
    const { calls, run, manifestOf } = fixture();
    expect(unreleasedChanges({ run, manifestOf })).toEqual([]);
    expect(calls.some(([command]) => command === "diff")).toBe(false);
  });

  it("passes a released version whose shipped files and manifest are unchanged", () => {
    const { run, manifestOf } = fixture({
      remoteTags: ["adapter-netlify-v1.0.0"],
    });
    expect(unreleasedChanges({ run, manifestOf })).toEqual([]);
  });

  it("reports a shipped file that changed since the released version", () => {
    const { run, manifestOf } = fixture({
      remoteTags: ["adapter-netlify-v1.0.0"],
      diffs: { "adapter-netlify-v1.0.0": ["adapters/netlify/src/index.ts"] },
    });
    expect(unreleasedChanges({ run, manifestOf })).toEqual([
      {
        id: "netlify",
        dir: "adapters/netlify",
        name: "@bascik/adapter-netlify",
        version: "1.0.0",
        tag: "adapter-netlify-v1.0.0",
        files: ["adapters/netlify/src/index.ts"],
        fields: [],
      },
    ]);
  });

  it("reports a raised peer range, the change that made the repo's adapter 1.0.0 differ from npm's", () => {
    const { run, manifestOf } = fixture({
      remoteTags: ["adapter-cloudflare-v1.0.0"],
      released: {
        "adapter-cloudflare-v1.0.0": manifest("adapters/cloudflare", {
          peerDependencies: { "@bascik/bascik": "^1.0.0" },
        }),
      },
      current: {
        "adapters/cloudflare": manifest("adapters/cloudflare", {
          peerDependencies: { "@bascik/bascik": "^1.1.0" },
        }),
      },
    });
    const [change] = unreleasedChanges({ run, manifestOf });
    expect(change.fields).toEqual(["peerDependencies"]);
    expect(describeChanges([change])).toContain(
      "@bascik/adapter-cloudflare (adapters/cloudflare) is still 1.0.0, released as adapter-cloudflare-v1.0.0",
    );
  });

  it("ignores dev dependencies, scripts and key order, which no installer reads", () => {
    const { run, manifestOf } = fixture({
      remoteTags: ["v1.0.0"],
      released: {
        "v1.0.0": manifest("pkg", {
          devDependencies: { vitest: "^5.0.0" },
          scripts: { build: "tsc" },
          exports: { ".": "./dist/index.js", "./html": "./dist/html.js" },
        }),
      },
      current: {
        pkg: manifest("pkg", {
          devDependencies: { vitest: "^5.1.0" },
          scripts: { build: "tsc -p tsconfig.build.json" },
          exports: { "./html": "./dist/html.js", ".": "./dist/index.js" },
        }),
      },
    });
    expect(unreleasedChanges({ run, manifestOf })).toEqual([]);
  });

  it("finds an extension version released to the pre-release channel", () => {
    const { run, manifestOf } = fixture({
      remoteTags: ["ext-pre-v1.0.0"],
      diffs: { "ext-pre-v1.0.0": ["lsp/src/server.ts"] },
    });
    const [change] = unreleasedChanges({ run, manifestOf });
    expect(change).toMatchObject({ id: "extension", tag: "ext-pre-v1.0.0" });
  });

  it("diffs the extension against the language server source it bundles, leaving test files out", () => {
    const { calls, run, manifestOf } = fixture({ remoteTags: ["ext-v1.0.0"] });
    unreleasedChanges({ run, manifestOf });
    const diff = calls.find(
      ([command, , ref]) =>
        command === "diff" && ref === "refs/tags/ext-v1.0.0",
    )!;
    expect(diff).toContain("extensions/vscode-bascik/src");
    expect(diff).toContain("lsp/src");
    expect(diff).toContain(":(glob,exclude)**/*.test.*");
  });

  it("diffs the language server's build config, which it and the extension build with", () => {
    for (const tag of ["lsp-v1.0.0", "ext-v1.0.0"]) {
      const { calls, run, manifestOf } = fixture({ remoteTags: [tag] });
      unreleasedChanges({ run, manifestOf });
      const diff = calls.find(
        ([command, , ref]) => command === "diff" && ref === `refs/tags/${tag}`,
      )!;
      expect(diff, tag).toContain("lsp/tsconfig.json");
    }
  });

  it("diffs the base tsconfig.json each tsconfig.build.json extends", () => {
    for (const [tag, dir] of [
      ["v1.0.0", "pkg"],
      ["create-v1.0.0", "create"],
      ["adapter-cloudflare-v1.0.0", "adapters/cloudflare"],
      ["adapter-netlify-v1.0.0", "adapters/netlify"],
    ]) {
      const { calls, run, manifestOf } = fixture({ remoteTags: [tag] });
      unreleasedChanges({ run, manifestOf });
      const diff = calls.find(
        ([command, , ref]) => command === "diff" && ref === `refs/tags/${tag}`,
      )!;
      expect(diff, tag).toContain(`${dir}/tsconfig.build.json`);
      expect(diff, tag).toContain(`${dir}/tsconfig.json`);
    }
  });

  it("fetches one commit of a missing tag into a shallow checkout", () => {
    const { calls, run, manifestOf } = fixture({
      remoteTags: ["lsp-v1.0.0"],
      shallow: true,
    });
    unreleasedChanges({ run, manifestOf });
    expect(calls).toContainEqual([
      "fetch",
      "--no-tags",
      "--depth=1",
      "origin",
      "+refs/tags/lsp-v1.0.0:refs/tags/lsp-v1.0.0",
    ]);
  });

  it("misuse: never makes a full clone shallow, and does not fetch a tag it already has", () => {
    const full = fixture({ remoteTags: ["lsp-v1.0.0"], shallow: false });
    unreleasedChanges({ run: full.run, manifestOf: full.manifestOf });
    const fetch = full.calls.find(([command]) => command === "fetch")!;
    expect(fetch).not.toContain("--depth=1");

    const local = fixture({
      remoteTags: ["lsp-v1.0.0"],
      localTags: ["lsp-v1.0.0"],
    });
    unreleasedChanges({ run: local.run, manifestOf: local.manifestOf });
    expect(local.calls.some(([command]) => command === "fetch")).toBe(false);
  });
});

describe("changedFields", () => {
  it("lists added, removed and changed fields an installer reads", () => {
    expect(
      changedFields(
        { name: "a", engines: { node: ">=24" }, bin: "x.js" },
        { name: "a", engines: { node: ">=24.21" }, exports: "./i.js" },
      ),
    ).toEqual(["bin", "engines", "exports"]);
  });
});

describe("changedFields condition order", () => {
  it("reports reordered export and import conditions, where the first match wins", () => {
    expect(
      changedFields(
        {
          exports: { ".": { import: "./i.js", default: "./d.js" } },
          imports: { "#x": { node: "./n.js", default: "./d.js" } },
        },
        {
          exports: { ".": { default: "./d.js", import: "./i.js" } },
          imports: { "#x": { default: "./d.js", node: "./n.js" } },
        },
      ),
    ).toEqual(["exports", "imports"]);
    expect(
      changedFields(
        { exports: { import: "./i.js", default: "./d.js" } },
        { exports: { default: "./d.js", import: "./i.js" } },
      ),
    ).toEqual(["exports"]);
  });

  it("ignores reordered subpaths and dependencies, whose order decides nothing", () => {
    expect(
      changedFields(
        {
          exports: {
            ".": { types: "./i.d.ts", import: "./i.js" },
            "./html": "./h.js",
          },
          imports: { "#a": "./a.js", "#b": "./b.js" },
          dependencies: { a: "1", b: "2" },
        },
        {
          dependencies: { b: "2", a: "1" },
          imports: { "#b": "./b.js", "#a": "./a.js" },
          exports: {
            "./html": "./h.js",
            ".": { types: "./i.d.ts", import: "./i.js" },
          },
        },
      ),
    ).toEqual([]);
  });
});

describe("describe", () => {
  it("says so when nothing needs a bump", () => {
    expect(describeChanges([])).toBe(
      "Every package that changed since its release has a new version.",
    );
  });
});
