import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  coreFloor,
  isInside,
  linkedEntries,
} from "../../../.github/scripts/adapter-core-floor.mjs";

const repoDir = fileURLToPath(new URL("../../..", import.meta.url));

describe("adapter-core-floor", () => {
  it.each([
    ["^1.0.0", "1.0.0"],
    ["^1.1.0", "1.1.0"],
    [">=1.0.2 <2", "1.0.2"],
    ["^1.2.0-rc.1", "1.2.0-rc.1"],
    ["1.x", "1.0.0"],
  ])("reads the floor of %s as %s", (range, floor) => {
    expect(
      coreFloor({ name: "a", peerDependencies: { "@bascik/bascik": range } }),
    ).toEqual({ range, floor });
  });

  it("misuse: refuses an adapter with no core peer dependency, or a range that admits nothing", () => {
    expect(() => coreFloor({ name: "a" })).toThrow(/no @bascik\/bascik peer/);
    expect(() =>
      coreFloor({ name: "a", peerDependencies: { "@bascik/bascik": ">2 <1" } }),
    ).toThrow(/admits no version/);
  });

  it("reads a floor from each adapter's own package.json", () => {
    for (const adapter of ["cloudflare", "netlify"]) {
      const packageJson = JSON.parse(
        readFileSync(
          join(repoDir, "adapters", adapter, "package.json"),
          "utf8",
        ),
      );
      expect(coreFloor(packageJson).floor, adapter).toMatch(/^1\.\d+\.\d+/);
    }
  });

  it("links every workspace dependency except the @bascik scope and tool caches", () => {
    expect(
      linkedEntries([".bin", ".vite", ".cache", "@bascik", "@types", "vitest"]),
    ).toEqual([".bin", "@types", "vitest"]);
  });

  it("tells whether a path is inside a directory", () => {
    expect(isInside("/repo/node_modules/x", "/repo")).toBe(true);
    expect(isInside("/repo", "/repo")).toBe(true);
    expect(isInside("/repository/x", "/repo")).toBe(false);
    expect(isInside("/tmp/core/pkg", "/repo")).toBe(false);
  });
});
