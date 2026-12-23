/**
 * The body limit `readSiteGraph` writes into each API route, for a host that
 * has no config at request time.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const { httpConfig } = vi.hoisted(() => ({
  httpConfig: {} as Record<string, unknown>,
}));

vi.mock("./config.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./config.ts")>();
  return {
    ...original,
    BascikConfig: { ...original.BascikConfig, http: httpConfig },
  };
});

import { privateDirFor } from "./private-dir.ts";
import { readSiteGraph } from "./site-graph.ts";

const testDir = join(
  tmpdir(),
  `bascik-site-graph-body-limit-${process.pid}-${Date.now()}`,
);
afterEach(() => rm(testDir, { recursive: true, force: true }));

it("is http.maxBodySize, or the route's own http.apiRoutes entry, found under base", async () => {
  const distDir = join(testDir, "dist");
  await mkdir(distDir, { recursive: true });
  await mkdir(privateDirFor(distDir), { recursive: true });
  await writeFile(join(privateDirFor(distDir), "server-scripts.json"), "{}");
  await mkdir(join(testDir, "src/api"), { recursive: true });
  for (const name of ["covers", "free", "reviews"])
    await writeFile(
      join(testDir, `src/api/${name}.ts`),
      "export const POST = () => new Response();",
    );
  const limits = async () => {
    const { apiRoutes } = await readSiteGraph({
      projectRoot: testDir,
      distDir,
      version: "1.0.0",
      base: "/shop/",
    });
    return Object.fromEntries(apiRoutes.map((r) => [r.path, r.maxBodySize]));
  };

  // Nothing configured: the 1 MB default, never "no limit".
  expect(await limits()).toEqual({
    "/shop/api/covers": 1048576,
    "/shop/api/free": 1048576,
    "/shop/api/reviews": 1048576,
  });

  httpConfig.maxBodySize = 2000;
  httpConfig.apiRoutes = {
    "/api/covers": { maxBodySize: 9000 },
    "/api/free": { maxBodySize: 0 },
    "/api/reviews": { apiTimeout: 50 },
  };
  expect(await limits()).toEqual({
    "/shop/api/covers": 9000,
    "/shop/api/free": 0,
    "/shop/api/reviews": 2000,
  });
});
