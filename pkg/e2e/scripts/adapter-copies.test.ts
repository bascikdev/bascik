/**
 * Both adapters bundle with esbuild and follow one rule for finding packages,
 * each from its own copy of the plugin. This check reads both adapters, so it
 * lives here: the `adapter-core-floor` job runs each adapter's tests without
 * the other adapter beside it.
 */
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

const plugin = (adapter: string): string =>
  readFileSync(
    new URL(
      `../../../adapters/${adapter}/src/project-packages-plugin.ts`,
      import.meta.url,
    ),
    "utf8",
  );

it("both adapters have the same project-packages-plugin.ts", () => {
  expect(plugin("netlify")).toBe(plugin("cloudflare"));
});
