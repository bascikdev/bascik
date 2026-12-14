import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { onFreePort, waitForOwnPort } from "./free-port.test-helper.ts";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);
const DEV_SCRIPTS = [
  "http://localhost:4321/studio.js",
  "/books.js",
  "https://tools.example/authors.js",
];
const TAGS = DEV_SCRIPTS.map(
  (url) => `<script src="${url}" data-bascik-dev-script></script>`,
);

let root = "";
let child: ChildProcess | undefined;
let output = "";

const createFixture = async (): Promise<void> => {
  root = await mkdtemp(join(tmpdir(), "bascik-dev-scripts-"));
  const files = {
    "bascik.config.mjs": `export default {
  ...(process.env.FIXTURE_DEV_SCRIPTS ? { devScripts: JSON.parse(process.env.FIXTURE_DEV_SCRIPTS) } : {}),
  pipeline: { workers: process.env.FIXTURE_WORKERS === "1" },
  contentSecurityPolicy: { directives: { "default-src": ["'none'"] } },
  generate: { sitemap: false, robots: false },
};
`,
    "src/pages/index.html":
      '<!doctype html><html lang="en"><head><title>Books</title></head><body><main><h1>Books</h1><book-card /></main></body></html>',
    "src/pages/404.html":
      '<!doctype html><html lang="en"><head><title>Not found</title></head><body><h1>Book not found</h1></body></html>',
    "src/pages/500.html":
      '<!doctype html><html lang="en"><head><title>Error</title></head><body><h1>Book unavailable</h1></body></html>',
    "src/components/book-card.html":
      '<article data-testid="book-card"><h2>Shipping Small Changes</h2></article>',
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};

const run = (args: string[], env: Record<string, string>): ChildProcess => {
  output = "";
  child = spawn(process.execPath, [PKG_ENTRY, ...args], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      BASCIK_ENABLE_TLS: "false",
      BASCIK_PIN_SERVER_URL: "0",
      NO_COLOR: "1",
      VITEST: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (data: Buffer) => (output += data.toString()));
  child.stderr?.on("data", (data: Buffer) => (output += data.toString()));
  return child;
};

const stop = async (): Promise<void> => {
  const running = child;
  child = undefined;
  if (!running || running.exitCode !== null || running.signalCode !== null)
    return;
  await new Promise<void>((done) => {
    running.once("exit", () => done());
    running.kill("SIGTERM");
    setTimeout(() => {
      if (running.exitCode === null && running.signalCode === null)
        running.kill("SIGKILL");
    }, 3000).unref();
  });
};

/**
 * Starts the server on a free port and returns the port once the server has
 * printed that it owns it; a port another program took first is replaced
 * (see free-port.test-helper.ts).
 */
const start = (args: string[], env: Record<string, string>): Promise<number> =>
  onFreePort(async (port) => {
    const server = run(args, { ...env, BASCIK_SERVER_PORT: String(port) });
    try {
      await waitForOwnPort(port, {
        output: () => output,
        exited: () => server.exitCode !== null,
      });
    } catch (error) {
      await stop();
      throw error;
    }
    return port;
  });

const page = async (port: number, path = "/") => {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    if (child?.exitCode !== null)
      throw new Error(`server exited before serving the page:\n${output}`);
    const printed = /Server running at\s+(http:\/\/[^\s/]+)/.exec(output)?.[1];
    if (printed && printed !== `http://localhost:${port}`)
      throw new Error(`server moved to another port:\n${output}`);
    let response: Response | undefined;
    try {
      response = await fetch(`http://localhost:${port}${path}`);
    } catch {
      // Not listening yet.
    }
    if (response) {
      const html = await response.text();
      // Wait past the "Building site" placeholder, including for error pages.
      if (html.includes("<h1")) {
        return {
          html,
          policy: response.headers.get("content-security-policy"),
        };
      }
      expect(html).not.toContain("data-bascik-dev-script");
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`server did not serve the page:\n${output}`);
};

afterEach(async () => {
  await stop();
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("devScripts on real servers", () => {
  it.each(["0", "1"])(
    "injects ordered scripts on compiled dev pages, with workers=%s, and permits their CSP sources",
    async (workers) => {
      await createFixture();
      const port = await start([], {
        FIXTURE_DEV_SCRIPTS: JSON.stringify(DEV_SCRIPTS),
        FIXTURE_WORKERS: workers,
      });
      const { html, policy } = await page(port);
      expect(
        html.match(/<script src="[^"]*" data-bascik-dev-script><\/script>/g),
      ).toEqual(TAGS);
      expect(html.indexOf(TAGS[0])).toBeGreaterThan(
        html.indexOf("data-bascik-live-reload"),
      );
      const sources = /(?:^|; )script-src ([^;]*)/
        .exec(policy ?? "")?.[1]
        .split(" ");
      expect(sources).toEqual(
        expect.arrayContaining([
          "'self'",
          "http://localhost:4321",
          "https://tools.example",
        ]),
      );
      expect(sources?.filter((source) => source === "'self'")).toHaveLength(1);
      for (const path of ["/404", "/500"]) {
        const errorPage = await page(port, path);
        expect(
          errorPage.html.match(
            /<script src="[^"]*" data-bascik-dev-script><\/script>/g,
          ),
        ).toEqual(TAGS);
        expect(errorPage.html.indexOf(TAGS[0])).toBeGreaterThan(
          errorPage.html.indexOf("data-bascik-live-reload"),
        );
      }
    },
    90_000,
  );

  it("keeps page bytes identical when the option is unset or empty", async () => {
    await createFixture();
    const unsetPort = await start([], {
      FIXTURE_DEV_SCRIPTS: "",
      FIXTURE_WORKERS: "0",
    });
    const unset = await page(unsetPort);
    await stop();
    const emptyPort = await start([], {
      FIXTURE_DEV_SCRIPTS: "[]",
      FIXTURE_WORKERS: "0",
    });
    const empty = await page(emptyPort);
    expect(empty).toEqual(unset);
    expect(empty.html).not.toContain("data-bascik-dev-script");
  }, 90_000);

  it("never adds dev scripts or their CSP sources in --build or --server", async () => {
    await createFixture();
    const env = { FIXTURE_DEV_SCRIPTS: JSON.stringify(DEV_SCRIPTS) };
    const build = run(["--build"], { ...env, BASCIK_BUILD: "1" });
    const code = await new Promise<number | null>((done) =>
      build.once("exit", done),
    );
    expect(code, output).toBe(0);
    const built = await readFile(join(root, "dist/index.html"), "utf8");
    expect(built).toContain("Shipping Small Changes");
    expect(built).not.toContain("data-bascik-dev-script");
    for (const url of DEV_SCRIPTS) expect(built).not.toContain(url);
    const port = await start(["--server"], { ...env, BASCIK_SERVER: "1" });
    const served = await page(port);
    expect(served.html).toBe(built);
    expect(served.policy).toBe("default-src 'none'");
  }, 90_000);
});
