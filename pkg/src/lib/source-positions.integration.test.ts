/**
 * `sourcePositions` in a REAL dev server and a real build, on one fixture:
 *
 * - every element says where it was written, in the page or the component;
 * - a component's root says where the component was used, through a nested
 *   component and with the page compiled on worker threads;
 * - with the positions taken out, the HTML is byte for byte what the dev
 *   server sends without the setting;
 * - `bascik --build` records none, with the setting on.
 */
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

const FILES: Record<string, string> = {
  // The setting and the worker pool follow the environment, so every run
  // compiles the same files at the same paths (instance ids hash the path).
  "bascik.config.mjs": `export default {
  sourcePositions: process.env.FIXTURE_POSITIONS === "1",
  pipeline: { workers: process.env.FIXTURE_WORKERS === "1" },
  generate: { sitemap: false, robots: false },
};
`,
  "src/pages/index.html": `<!doctype html>
<html lang="en">
  <head>
    <title>Books</title>
  </head>
  <body>
    <main>
      <h1>Books</h1>
      <book-shelf><book-card data-bascik-prop-title="Shipping Small Changes" /></book-shelf>
      <featured-book />
      <a href=/about/>About</a>
    </main>
  </body>
</html>
`,
  "src/components/book-shelf/book-shelf.html": `<section class="shelf" data-testid="book-shelf">
  <div data-bascik-slot></div>
</section>
<style>
  .shelf {
    display: grid;
  }
</style>
`,
  "src/components/book-card/book-card.html": `<article class="card" data-testid="book-card">
  <h2 data-bascik-prop-title>Untitled</h2>
</article>
<script>
  console.log("card");
</script>
`,
  // Its root is another component's tag.
  "src/components/featured-book/featured-book.html": `<book-card data-bascik-prop-title="Featured" />
`,
};

let root = "";
let child: ChildProcess | undefined;

const run = (args: string[], env: Record<string, string>): ChildProcess =>
  spawn(process.execPath, [PKG_ENTRY, ...args], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_ENABLE_TLS: "false",
      BASCIK_SERVER: "0",
      BASCIK_PIN_SERVER_URL: "0",
      NO_COLOR: "1",
      VITEST: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

const stop = async (): Promise<void> => {
  const running = child;
  child = undefined;
  if (!running || running.exitCode !== null) return;
  await new Promise<void>((done) => {
    running.once("exit", () => done());
    running.kill("SIGTERM");
    setTimeout(() => {
      if (running.exitCode === null) running.kill("SIGKILL");
    }, 3000).unref();
  });
};

/**
 * The home page as the dev server sends it. Nothing is requested until the
 * server has printed that it owns its port, and a port another program took
 * first is replaced (see free-port.test-helper.ts).
 */
const devPage = (env: Record<string, string>): Promise<string> =>
  onFreePort(async (port) => {
    let output = "";
    child = run([], {
      BASCIK_BUILD: "0",
      BASCIK_SERVER_PORT: String(port),
      ...env,
    });
    const server = child;
    server.stdout?.on("data", (data: Buffer) => (output += data.toString()));
    server.stderr?.on("data", (data: Buffer) => (output += data.toString()));
    try {
      await waitForOwnPort(port, {
        output: () => output,
        exited: () => server.exitCode !== null,
      });
      for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
        try {
          const response = await fetch(`http://localhost:${port}/`);
          const html = await response.text();
          // While the first compile runs, the server answers with a
          // "Building site" page: wait for the real one.
          if (response.status === 200 && html.includes("<h1")) return html;
        } catch {
          // Not listening yet.
        }
        await new Promise((done) => setTimeout(done, 100));
      }
      throw new Error(`the dev server did not serve the page:\n${output}`);
    } finally {
      await stop();
    }
  });

const withoutPositions = (html: string): string =>
  html.replace(/ data-bascik-(?:used-)?at="[^"]*"/g, "");

afterEach(async () => {
  await stop();
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

const createFixture = async (): Promise<void> => {
  root = await mkdtemp(join(tmpdir(), "bascik-source-positions-"));
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};

describe("sourcePositions", () => {
  it.each([
    ["on the main thread", "0"],
    ["on worker threads", "1"],
  ])(
    "records where each element was written and used, %s, and changes nothing else",
    async (_name, workers) => {
      await createFixture();
      const plain = await devPage({
        FIXTURE_POSITIONS: "0",
        FIXTURE_WORKERS: workers,
      });
      const marked = await devPage({
        FIXTURE_POSITIONS: "1",
        FIXTURE_WORKERS: workers,
      });

      expect(plain).not.toContain("data-bascik-at");
      expect(plain).not.toContain("data-bascik-used-at");
      expect(withoutPositions(marked)).toBe(plain);

      // Written in the page.
      expect(marked).toContain(
        '<h1 data-bascik-at="src/pages/index.html:8:7">',
      );
      expect(marked).toMatch(
        /<a data-bascik-at="src\/pages\/index\.html:11:7" href=\/about\/>/,
      );
      // A component's root: where it was written, and where it was used.
      const shelf = /<section [^>]*>/.exec(marked)?.[0] ?? "";
      expect(shelf).toContain(
        'data-bascik-at="src/components/book-shelf/book-shelf.html:1:1"',
      );
      expect(shelf).toContain('data-bascik-used-at="src/pages/index.html:9:7"');
      const [slotted, featured] = [...marked.matchAll(/<article [^>]*>/g)].map(
        (match) => match[0],
      );
      // Slot content keeps the page's position for its usage.
      expect(slotted).toContain(
        'data-bascik-at="src/components/book-card/book-card.html:1:1"',
      );
      expect(slotted).toContain(
        'data-bascik-used-at="src/pages/index.html:9:19"',
      );
      // Through a component whose root is a component: the tag in the page.
      expect(featured).toContain(
        'data-bascik-at="src/components/book-card/book-card.html:1:1"',
      );
      expect(featured).toContain(
        'data-bascik-used-at="src/pages/index.html:10:7"',
      );
      // Inside a component.
      expect(marked).toContain(
        '<h2 data-bascik-at="src/components/book-card/book-card.html:2:3"',
      );
    },
    90_000,
  );

  it("is never applied by a build", async () => {
    await createFixture();
    child = run(["--build"], { BASCIK_BUILD: "1", FIXTURE_POSITIONS: "1" });
    const code = await new Promise<number | null>((done) =>
      child?.once("exit", done),
    );
    expect(code).toBe(0);
    const built = await readFile(join(root, "dist", "index.html"), "utf8");
    expect(built).toContain("Shipping Small Changes");
    expect(built).not.toContain("data-bascik-at");
    expect(built).not.toContain("data-bascik-used-at");
  }, 60_000);
});
