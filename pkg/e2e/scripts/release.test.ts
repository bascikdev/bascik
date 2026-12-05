import { describe, expect, it } from "vitest";
import {
  changelogSection,
  githubReleases,
  release,
} from "../../../.github/scripts/release.mjs";

const SHA = "a".repeat(40);

const CHANGELOG = `# Changelog

## [1.2.3] - 2026-12-01

### Fixed

- A fix.

## [create-bascik 1.2.3] - 2026-11-30

### Fixed

- \`create-bascik\` 1.2.3: a scaffold fix.

## [@bascik/ai 1.2.3] - 2026-11-29

### Fixed

- \`@bascik/ai\` 1.2.3: a generative UI fix.

## [VS Code extension 1.2.3] - 2026-11-29

### Fixed

- VS Code extension 1.2.3: an editor fix.

## [1.0.0] - 2026-11-12

Launched.

[1.2.3]: https://github.com/bascikdev/bascik/compare/v1.0.0...v1.2.3
[1.0.0]: https://github.com/bascikdev/bascik/releases/tag/v1.0.0
`;

function fixture({
  existing = false,
  remoteTags = [] as string[],
  failed = false,
  pending = false,
  unavailable = false,
  version = "1.2.3",
  changelog = CHANGELOG,
  githubReleasesOnOrigin = [] as string[],
  failGitHubRelease = false,
} = {}) {
  const calls: string[][] = [];
  const logs: string[] = [];
  let clock = 0;
  let runChecks = 0;
  let registryChecks = 0;
  const dependencies = {
    run(command: string, args: string[]): string {
      calls.push([command, ...args]);
      if (command === "git") {
        if (args[0] === "remote") return "git@github.com:bascikdev/bascik.git";
        if (args[0] === "rev-parse") return SHA;
        if (args[0] === "show") {
          expect(args[1]).toMatch(new RegExp(`^${SHA}:`));
          if (args[1] === `${SHA}:CHANGELOG.md`) return changelog;
          const packagePath = args[1].slice(SHA.length + 1);
          const nameByPath: Record<string, string> = {
            "pkg/package.json": "@bascik/bascik",
            "lsp/package.json": "@bascik/language-server",
            "create/package.json": "create-bascik",
            "adapters/cloudflare/package.json": "@bascik/adapter-cloudflare",
            "adapters/netlify/package.json": "@bascik/adapter-netlify",
            "ai/package.json": "@bascik/ai",
            "extensions/vscode-bascik/package.json": "bascik-vscode",
          };
          return JSON.stringify({
            name: nameByPath[packagePath],
            version,
          });
        }
        if (args[0] === "ls-remote") {
          const present = remoteTags.filter((tag) =>
            args.includes(`refs/tags/${tag}`),
          );
          if (present.length)
            return present.map((tag) => `${SHA}\trefs/tags/${tag}`).join("\n");
          return existing ? `${SHA}\trefs/tags/v1.2.3` : "";
        }
        return "";
      }
      if (args[0] === "auth") return "";
      if (args[0] === "release") {
        if (args[1] === "view") {
          if (githubReleasesOnOrigin.includes(args[2])) return "{}";
          throw new Error("release not found");
        }
        expect(args[1]).toBe("create");
        if (failGitHubRelease) throw new Error("HTTP 502");
        return "";
      }
      expect(args.slice(0, 2)).toEqual(["run", "list"]);
      runChecks++;
      return JSON.stringify([
        {
          databaseId: 99,
          headSha: "b".repeat(40),
          status: "completed",
          conclusion: "success",
        },
        {
          databaseId: 123,
          headSha: SHA,
          status: pending || runChecks % 2 ? "in_progress" : "completed",
          conclusion: failed ? "failure" : "success",
        },
      ]);
    },
    async pause(ms: number) {
      clock += ms;
    },
    now: () => clock,
    async registry(name: string, registryVersion: string) {
      expect([
        "@bascik/language-server",
        "@bascik/bascik",
        "create-bascik",
        "@bascik/adapter-cloudflare",
        "@bascik/adapter-netlify",
        "@bascik/ai",
      ]).toContain(name);
      expect(registryVersion).toBe(version);
      registryChecks++;
      calls.push(["registry"]);
      return !unavailable && registryChecks % 2 === 0;
    },
    log: (message: string) => logs.push(message),
  };
  return { dependencies, calls, logs };
}

describe("release script", () => {
  it("executes by default, reads pinned main versions and waits between stages", async () => {
    const { dependencies, calls } = fixture();
    await release([], dependencies);
    const pushes = calls.filter((call) => call[1] === "push");
    expect(pushes).toEqual([
      [
        "git",
        "push",
        "--atomic",
        "origin",
        `${SHA}:refs/tags/lsp-v1.2.3`,
        `${SHA}:refs/tags/v1.2.3`,
      ],
      [
        "git",
        "push",
        "--atomic",
        "origin",
        `${SHA}:refs/tags/create-v1.2.3`,
        `${SHA}:refs/tags/adapter-cloudflare-v1.2.3`,
        `${SHA}:refs/tags/adapter-netlify-v1.2.3`,
        `${SHA}:refs/tags/ai-v1.2.3`,
      ],
      ["git", "push", "--atomic", "origin", `${SHA}:refs/tags/ext-v1.2.3`],
    ]);
    const first = calls.indexOf(pushes[0]);
    const second = calls.indexOf(pushes[1]);
    const third = calls.indexOf(pushes[2]);
    expect(
      calls.slice(first, second).filter((call) => call[0] === "registry"),
    ).toHaveLength(4);
    expect(
      calls.slice(second, third).filter((call) => call[0] === "registry"),
    ).toHaveLength(8);
    expect(calls.slice(third).some((call) => call[0] === "registry")).toBe(
      false,
    );
  });

  it("creates the Bascik GitHub Release from its changelog section after the last stage", async () => {
    const { dependencies, calls } = fixture();
    await release([], dependencies);
    const creates = calls.filter(
      (call) => call[0] === "gh" && call[1] === "release",
    );
    expect(creates).toEqual([
      [
        "gh",
        "release",
        "create",
        "v1.2.3",
        "--repo",
        "bascikdev/bascik",
        "--verify-tag",
        "--title",
        "Bascik 1.2.3",
        "--notes",
        "## [1.2.3] - 2026-12-01\n\n### Fixed\n\n- A fix.",
        "--latest",
      ],
    ]);
    const lastPush = calls.findLastIndex((call) => call[1] === "push");
    expect(calls.indexOf(creates[0])).toBeGreaterThan(lastPush);
  });

  it("creates package-only GitHub Releases that never take Latest", async () => {
    const { dependencies, calls } = fixture();
    await release(["create", "extension", "--extension-pre"], dependencies);
    const creates = calls.filter(
      (call) => call[0] === "gh" && call[1] === "release",
    );
    expect(
      creates.map((call) => [call[3], call[8], ...call.slice(11)]),
    ).toEqual([
      ["create-v1.2.3", "create-bascik 1.2.3", "--latest=false"],
      [
        "ext-pre-v1.2.3",
        "VS Code extension 1.2.3",
        "--latest=false",
        "--prerelease",
      ],
    ]);
  });

  it("marks a prerelease Bascik version as a GitHub prerelease", async () => {
    const { dependencies, calls } = fixture({
      version: "1.2.3-rc.1",
      changelog: CHANGELOG.replace("[1.2.3]", "[1.2.3-rc.1]"),
    });
    await release(["pkg"], dependencies);
    const create = calls.find(
      (call) => call[0] === "gh" && call[1] === "release",
    );
    expect(create?.slice(-2)).toEqual(["--latest=false", "--prerelease"]);
  });

  it("refuses to push any tag when the changelog has no section for the release", async () => {
    for (const args of [[], ["lsp"]]) {
      const { dependencies, calls } = fixture({ version: "9.9.9" });
      await expect(release(args, dependencies)).rejects.toThrow(
        /CHANGELOG\.md on main has no .*section/,
      );
      expect(calls.filter((call) => call[1] === "push")).toEqual([]);
    }
  });

  it("names the --github-release repair when creating the release fails", async () => {
    const { dependencies } = fixture({ failGitHubRelease: true });
    await expect(release(["pkg"], dependencies)).rejects.toThrow(
      /packages are released.*v1\.2\.3 failed: HTTP 502\nRerun with the same packages and --github-release/s,
    );
  });

  it("--github-release creates only the missing releases for pushed tags, without pushing", async () => {
    const { dependencies, calls, logs } = fixture({
      remoteTags: ["create-v1.2.3", "ext-v1.2.3"],
      githubReleasesOnOrigin: ["create-v1.2.3"],
    });
    await release(["create", "extension", "--github-release"], dependencies);
    expect(calls.filter((call) => call[1] === "push")).toEqual([]);
    expect(
      calls
        .filter((call) => call[1] === "release" && call[2] === "create")
        .map((call) => call[3]),
    ).toEqual(["ext-v1.2.3"]);
    expect(logs).toContain("GitHub Release create-v1.2.3 already exists.");

    const missingTag = fixture();
    await expect(
      release(["pkg", "--github-release"], missingTag.dependencies),
    ).rejects.toThrow(/v1\.2\.3 is not on origin/);
  });

  it("reads one changelog section up to the next section or the link list", () => {
    expect(changelogSection(CHANGELOG, "1.0.0")).toBe(
      "## [1.0.0] - 2026-11-12\n\nLaunched.",
    );
    expect(changelogSection(CHANGELOG, "1.2")).toBeNull();
    expect(
      githubReleases(
        [
          {
            id: "lsp",
            name: "@bascik/language-server",
            version: "1.2.3",
            tag: "lsp-v1.2.3",
          },
          {
            id: "create",
            name: "create-bascik",
            version: "1.2.3",
            tag: "create-v1.2.3",
          },
        ],
        CHANGELOG,
      ).map((item) => item.tag),
    ).toEqual(["create-v1.2.3"]);
  });

  it("previews selected packages without pushing or checking Actions", async () => {
    const { dependencies, calls, logs } = fixture();
    await release(["--dry-run", "pkg"], dependencies);
    expect(
      calls.every(
        (call) =>
          call[0] === "git" &&
          ["remote", "fetch", "show", "rev-parse"].includes(call[1]),
      ),
    ).toBe(true);
    expect(logs).toContain(`git push --atomic origin ${SHA}:refs/tags/v1.2.3`);
    expect(logs).toContain(
      'gh release create v1.2.3 --title "Bascik 1.2.3" --notes <CHANGELOG.md section> --latest',
    );
  });

  it("releases @bascik/ai in the stage after @bascik/bascik, under ai-v", async () => {
    const { dependencies, calls } = fixture();
    await release(["ai"], dependencies);
    expect(calls.filter((call) => call[1] === "push")).toEqual([
      ["git", "push", "--atomic", "origin", `${SHA}:refs/tags/ai-v1.2.3`],
    ]);
    expect(calls).toContainEqual(["git", "show", `${SHA}:ai/package.json`]);
    // Without @bascik/bascik, ai gets its own GitHub Release from "## [@bascik/ai <version>]".
    expect(
      calls
        .filter((call) => call[0] === "gh" && call[1] === "release")
        .map((call) => [call[3], call[8], ...call.slice(11)]),
    ).toEqual([["ai-v1.2.3", "@bascik/ai 1.2.3", "--latest=false"]]);

    const all = fixture();
    await release([], all.dependencies);
    const pushes = all.calls.filter((call) => call[1] === "push");
    expect(
      pushes.findIndex((call) => call.includes(`${SHA}:refs/tags/v1.2.3`)),
    ).toBeLessThan(
      pushes.findIndex((call) => call.includes(`${SHA}:refs/tags/ai-v1.2.3`)),
    );
  });

  it("names every artifact in the help text", async () => {
    const { dependencies, logs } = fixture();
    await release(["--help"], dependencies);
    expect(logs.join("\n")).toMatch(
      /pkg lsp create cloudflare netlify ai extension/,
    );
  });

  it("selects the extension pre-release channel explicitly", async () => {
    const { dependencies, calls } = fixture();
    await release(["extension", "--extension-pre"], dependencies);
    expect(calls).toContainEqual([
      "git",
      "push",
      "--atomic",
      "origin",
      `${SHA}:refs/tags/ext-pre-v1.2.3`,
    ]);
  });

  it("prints latest dist-tag commands for every selected npm package without releasing", async () => {
    const { dependencies, calls, logs } = fixture();
    await release(["--latest"], dependencies);

    expect(logs.slice(1)).toEqual([
      "npm dist-tag add @bascik/language-server@1.2.3 latest --registry https://registry.npmjs.org",
      "npm dist-tag add @bascik/bascik@1.2.3 latest --registry https://registry.npmjs.org",
      "npm dist-tag add create-bascik@1.2.3 latest --registry https://registry.npmjs.org",
      "npm dist-tag add @bascik/adapter-cloudflare@1.2.3 latest --registry https://registry.npmjs.org",
      "npm dist-tag add @bascik/adapter-netlify@1.2.3 latest --registry https://registry.npmjs.org",
      "npm dist-tag add @bascik/ai@1.2.3 latest --registry https://registry.npmjs.org",
    ]);
    expect(
      calls.some(
        (call) => call[1] === "push" || call[0] === "gh" || call[0] === "npm",
      ),
    ).toBe(false);
  });

  it("prints latest commands for RC versions and selected packages only", async () => {
    const { dependencies, logs } = fixture({ version: "1.2.3-beta.10" });
    await release(["pkg", "create", "--latest"], dependencies);

    expect(logs).toEqual([
      "Run these commands to set the selected npm package versions to latest:",
      "npm dist-tag add @bascik/bascik@1.2.3-beta.10 latest --registry https://registry.npmjs.org",
      "npm dist-tag add create-bascik@1.2.3-beta.10 latest --registry https://registry.npmjs.org",
    ]);
  });

  it.each([
    { existing: true, message: /tags already exist/ },
    { failed: true, message: /failed.*Later stages were not pushed/ },
    { pending: true, message: /Timed out waiting for lsp-v/ },
    {
      unavailable: true,
      message: /Timed out waiting for @bascik\/language-server/,
    },
  ])("stops safely on $message", async ({ message, ...options }) => {
    const { dependencies, calls } = fixture(options);
    await expect(release([], dependencies)).rejects.toThrow(message);
    expect(calls.filter((call) => call[1] === "push")).toHaveLength(
      options.existing ? 0 : 1,
    );
  });

  it("rejects invalid options before fetching or pushing", async () => {
    const { dependencies, calls } = fixture();
    await expect(release(["typo"], dependencies)).rejects.toThrow(
      /Unknown package/,
    );
    await expect(
      release(["pkg", "--extension-pre"], dependencies),
    ).rejects.toThrow(/requires selecting extension/);
    await expect(
      release(["extension", "--latest"], dependencies),
    ).rejects.toThrow(/requires selecting at least one npm package/);
    expect(
      calls.some(
        (call) => call[1] === "push" || call[0] === "gh" || call[0] === "npm",
      ),
    ).toBe(false);
  });

  it("rejects an unexpected push remote", async () => {
    const { dependencies } = fixture();
    await expect(
      release([], {
        ...dependencies,
        run: () => "git@github.com:someone/other.git",
      }),
    ).rejects.toThrow(/origin must point to bascikdev\/bascik/);
  });

  it("refuses an ext-v plan when ext-pre-v for the same version is on origin, and the reverse", async () => {
    for (const [args, existingTag, planned] of [
      [["extension"], "ext-pre-v1.2.3", "ext-v1.2.3"],
      [["extension", "--extension-pre"], "ext-v1.2.3", "ext-pre-v1.2.3"],
    ] as const) {
      for (const flags of [[], ["--dry-run"]]) {
        const { dependencies, calls } = fixture({ remoteTags: [existingTag] });
        await expect(
          release([...args, ...flags], dependencies),
        ).rejects.toThrow(
          new RegExp(`${existingTag} already exists.*${planned}`, "s"),
        );
        expect(calls.filter((call) => call[1] === "push")).toEqual([]);
      }
    }
  });

  it("allows the other extension channel at a different version", async () => {
    const { dependencies, calls } = fixture({ remoteTags: ["ext-pre-v1.2.2"] });
    await release(["extension"], dependencies);
    expect(calls.filter((call) => call[1] === "push")).toHaveLength(1);
  });

  it("surfaces command and registry failures without pushing later stages", async () => {
    const { dependencies, calls } = fixture();
    await expect(
      release([], {
        ...dependencies,
        registry: async () => {
          throw new Error("Registry connection failed");
        },
      }),
    ).rejects.toThrow("Registry connection failed");
    expect(calls.filter((call) => call[1] === "push")).toHaveLength(1);
    await expect(
      release([], {
        ...dependencies,
        run: () => {
          throw new Error("Git failed");
        },
      }),
    ).rejects.toThrow("Git failed");
  });
});
