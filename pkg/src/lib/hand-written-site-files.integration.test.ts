/**
 * A robots.txt and a sitemap.xml written by hand in the pages folder, through
 * the real CLI: `bascik --build`, `bascik --server` and the dev server, at the
 * root and under a `base`. They are used as they are, and the build warns while
 * the config still says to generate them.
 */
import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { onFreePort, waitForOwnPort } from "./free-port.test-helper.ts";

const TIMEOUT_MS = 90_000;
const PKG_ENTRY = resolve(import.meta.dirname, "../index.ts");
const ROBOTS = `User-agent: GPTBot
Disallow: /

Sitemap: https://books.example/sitemap.xml
`;
const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://books.example/</loc></url>
</urlset>
`;

let root = "";

/** Runs the CLI with no site URL: two hand-written files need none. Ended after its time limit, whatever happens. */
const start = (...args: string[]) => {
  const { BASCIK_SITE_URL: _none, ...env } = process.env;
  const child = spawn(process.execPath, [PKG_ENTRY, ...args], {
    cwd: root,
    env: {
      ...env,
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      BASCIK_ENABLE_TLS: "false",
      NO_COLOR: "1",
      VITEST: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  const run = {
    output: "",
    exited: () => child.exitCode !== null || child.signalCode !== null,
    closed: new Promise<number | null>((done) => child.once("close", done)),
    stop: async () => {
      child.kill("SIGKILL");
      await run.closed;
    },
  };
  child.stdout.on("data", (data: Buffer) => (run.output += data.toString()));
  child.stderr.on("data", (data: Buffer) => (run.output += data.toString()));
  return run;
};

const build = async () => {
  const run = start("--build");
  expect(await run.closed, run.output).toBe(0);
  return run.output;
};

/** Starts a server and returns what `paths` answer. */
const fetchFrom = (args: string[], paths: string[]) =>
  onFreePort(async (port) => {
    const run = start(...args, "--port", String(port));
    try {
      await waitForOwnPort(port, {
        output: () => run.output,
        exited: run.exited,
      });
      return await Promise.all(
        paths.map(async (path) => {
          const response = await fetch(`http://localhost:${port}${path}`);
          return { status: response.status, text: await response.text() };
        }),
      );
    } finally {
      await run.stop();
    }
  });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bascik-hand-written-"));
  await mkdir(join(root, "src/pages"), { recursive: true });
  await writeFile(join(root, "package.json"), '{ "type": "module" }');
  await writeFile(
    join(root, "src/pages/index.html"),
    '<!doctype html><html lang="en"><head><title>Books</title></head><body><h1>Books</h1></body></html>',
  );
  await writeFile(join(root, "src/pages/robots.txt"), ROBOTS);
  await writeFile(join(root, "src/pages/sitemap.xml"), SITEMAP);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe(
  "hand-written robots.txt and sitemap.xml",
  {
    timeout: TIMEOUT_MS,
  },
  () => {
    it.each([
      ["warns about both", "the default settings", "{}", true],
      [
        "warns about both",
        "true",
        "{ generate: { robots: true, sitemap: true } }",
        true,
      ],
      [
        "says nothing",
        "false",
        "{ generate: { robots: false, sitemap: false } }",
        false,
      ],
    ])(
      "publishes them as written and %s with %s",
      async (_, _setting, config, warns) => {
        await writeFile(
          join(root, "bascik.config.mjs"),
          `export default ${config};`,
        );
        const output = await build();
        expect(output).not.toContain("generated:");
        for (const name of ["robots.txt", "sitemap.xml"]) {
          const setting = `generate.${name.split(".")[0]}`;
          expect(output.includes(`exists, so ${setting} did not write`)).toBe(
            warns,
          );
          expect(output.includes(`set ${setting}: false`)).toBe(warns);
        }
        expect(output.includes("warning")).toBe(warns);
        expect(await readFile(join(root, "dist/robots.txt"), "utf8")).toBe(
          ROBOTS,
        );
        expect(await readFile(join(root, "dist/sitemap.xml"), "utf8")).toBe(
          SITEMAP,
        );
      },
    );

    it("generates nothing in place of a file left out with assets.exclude", async () => {
      await writeFile(
        join(root, "bascik.config.mjs"),
        'export default { assets: { exclude: ["*.txt"] } };',
      );
      await build();
      expect(await readdir(join(root, "dist"))).not.toContain("robots.txt");
      expect(await readFile(join(root, "dist/sitemap.xml"), "utf8")).toBe(
        SITEMAP,
      );
    });

    it.each([
      ["at the root", "/"],
      // Crawlers ask only the host's root, so the docs send readers there.
      ["under a base", "/shop/"],
    ])("serves them in dev and in production %s", async (_, base) => {
      await writeFile(
        join(root, "bascik.config.mjs"),
        `export default { base: ${JSON.stringify(base)} };`,
      );
      const paths = [`${base}robots.txt`, `${base}sitemap.xml`];
      const asWritten = [
        { status: 200, text: ROBOTS },
        { status: 200, text: SITEMAP },
      ];
      expect(await fetchFrom([], paths)).toEqual(asWritten);
      await build();
      expect(await fetchFrom(["--server"], paths)).toEqual(asWritten);
      if (base !== "/")
        expect((await fetchFrom(["--server"], ["/robots.txt"]))[0].status).toBe(
          404,
        );
    });
  },
);
