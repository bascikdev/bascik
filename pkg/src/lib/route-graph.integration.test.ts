import { afterEach, describe, expect, it } from "vitest";

/** Each test starts real CLI processes. */
const TIMEOUT_MS = 60_000;
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { RouteGraph } from "./route-graph.ts";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);

const authorsTemplate = (slugs: string[]) => `<!doctype html>
<html lang="en"><head><title>Author</title></head><body>
<script data-bascik-routes>
console.log("routes script output");
export default () => [${slugs.map((slug) => `{ params: { slug: "${slug}" } }`).join(", ")}];
</script>
<main><book-card /></main></body></html>`;

const FILES: Record<string, string> = {
  "bascik.config.mjs": `export default {
  generate: { sitemap: false, robots: false },
  pipeline: { exec: [{ script: "scripts/books.ts", phase: "pre", watch: "data/**", env: { BOOKS_TOKEN: "secret-value" } }] },
};
`,
  "scripts/books.ts": "export {};\n",
  "src/pages/index.html":
    '<!doctype html><html lang="en"><head><title>Books</title></head><body><main><h1>Books</h1><book-shelf /></main></body></html>',
  "src/pages/authors/[slug].html": authorsTemplate([
    "ada-reyes",
    "ben-okafor",
    "bad/slug",
  ]),
  "src/pages/genres/[genre].html": `<!doctype html><html lang="en"><head><title>Genre</title></head><body>
<script data-bascik-routes>
export default () => { throw new Error("genre list unavailable"); };
</script><main><h1>Genre</h1></main></body></html>`,
  // book-card reaches the index page only through book-shelf.
  "src/components/book-shelf.html":
    '<section data-testid="book-shelf"><book-card /></section>',
  "src/components/book-card.html":
    '<article data-testid="book-card"><h2>Book</h2></article>',
  // Used by no page: an edit to it rebuilds nothing.
  "src/components/staff-note.html": "<aside>Staff pick</aside>",
  "src/api/books/[id].ts": "export const GET = () => new Response('book');\n",
};

let root = "";
let child: ChildProcess | undefined;
let stdout = "";
let stderr = "";

const createFixture = async (): Promise<void> => {
  root = await mkdtemp(join(tmpdir(), "bascik-route-graph-"));
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};

const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
};

const run = (args: string[]): ChildProcess => {
  stdout = "";
  stderr = "";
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
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (data: Buffer) => (stdout += data.toString()));
  child.stderr?.on("data", (data: Buffer) => (stderr += data.toString()));
  return child;
};

const exitCodeOf = (running: ChildProcess): Promise<number | null> =>
  new Promise((done) => {
    if (running.exitCode !== null) return done(running.exitCode);
    running.once("exit", (code) => done(code));
  });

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

/** The graph once the server answers 200 (past its 503 while it boots). */
const fetchGraph = async (port: number): Promise<RouteGraph> => {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    if (child?.exitCode !== null)
      throw new Error(`server exited:\n${stdout}${stderr}`);
    const response = await fetch(
      `http://localhost:${port}/__bascik/graph.json`,
    ).catch(() => undefined);
    if (response?.status === 200) return (await response.json()) as RouteGraph;
    if (response) {
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      await response.body?.cancel();
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`no graph within 30s:\n${stdout}${stderr}`);
};

const pageOf = (graph: RouteGraph, file: string) => {
  const page = graph.pages.find((p) => p.file === file);
  if (!page) throw new Error(`no page ${file} in the graph`);
  return page;
};

afterEach(async () => {
  await stop();
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("bascik --graph --json", () => {
  it(
    "prints the whole graph as the only output on stdout and exits 0",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      const code = await exitCodeOf(run(["--graph", "--json"]));
      expect(code, stderr).toBe(0);
      // The routes script's console.log went to stderr, not into the document.
      expect(stderr).toContain("routes script output");
      const graph = JSON.parse(stdout) as RouteGraph;

      expect(graph.version).toBe(1);
      expect(graph.base).toBe("/");
      expect(pageOf(graph, "src/pages/index.html")).toEqual({
        file: "src/pages/index.html",
        route: "/",
        dynamic: false,
        components: ["book-card", "book-shelf"],
        error: null,
      });
      expect(pageOf(graph, "src/pages/authors/[slug].html")).toMatchObject({
        route: "/authors/[slug]",
        dynamic: true,
        params: ["slug"],
        status: "ok",
        error: null,
        components: ["book-card"],
        instances: [
          { url: "/authors/ada-reyes", params: { slug: "ada-reyes" } },
          { url: "/authors/ben-okafor", params: { slug: "ben-okafor" } },
        ],
      });
      expect(pageOf(graph, "src/pages/authors/[slug].html").rejected).toEqual([
        expect.stringContaining('"bad/slug"'),
      ]);
      // A routes script that throws is reported on its template; the rest of
      // the graph is still there and the command still succeeds.
      const genres = pageOf(graph, "src/pages/genres/[genre].html");
      expect(genres).toMatchObject({ status: "error", instances: [] });
      expect(genres.error).toContain("genre list unavailable");

      expect(graph.components).toEqual([
        { tag: "book-card", file: "src/components/book-card.html", uses: [] },
        {
          tag: "book-shelf",
          file: "src/components/book-shelf.html",
          uses: ["book-card"],
        },
        {
          tag: "staff-note",
          file: "src/components/staff-note.html",
          uses: [],
        },
      ]);
      expect(graph.apiRoutes).toEqual([
        {
          route: "/api/books/[id]",
          file: "src/api/books/[id].ts",
          params: ["id"],
        },
      ]);
      expect(graph.exec).toEqual([
        { script: "scripts/books.ts", phase: "pre", watch: ["data/**"] },
      ]);
      // `env` may hold secrets: it is never part of the graph.
      expect(stdout).not.toContain("secret-value");
      expect(graph.errors).toEqual([]);
    },
  );

  it(
    "exits 1 with the reason on stderr and nothing on stdout when there is no pages directory",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      await rm(join(root, "src/pages"), { recursive: true });
      const code = await exitCodeOf(run(["--graph", "--json"]));
      expect(code).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toContain("pages directory");
    },
  );

  it(
    "writes a document larger than the pipe buffer whole before it exits",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      const slugs = Array.from({ length: 3000 }, (_, i) => `book-${i}`);
      await writeFile(
        join(root, "src/pages/authors/[slug].html"),
        authorsTemplate(slugs),
      );
      // stdout is a pipe here, as in `bascik --graph --json | jq`.
      const code = await exitCodeOf(run(["--graph", "--json"]));
      expect(code, stderr).toBe(0);
      expect(stdout.length).toBeGreaterThan(256 * 1024);
      const graph = JSON.parse(stdout) as RouteGraph;
      expect(
        pageOf(graph, "src/pages/authors/[slug].html").instances,
      ).toHaveLength(3000);
    },
  );

  it(
    "ends quietly with 0 when the reader closes the pipe early",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      const slugs = Array.from({ length: 5000 }, (_, i) => `book-${i}`);
      await writeFile(
        join(root, "src/pages/authors/[slug].html"),
        authorsTemplate(slugs),
      );
      // As `bascik --graph --json | head -c 50`: the reader leaves after the
      // first chunk.
      const running = run(["--graph", "--json"]);
      running.stdout?.once("data", () => running.stdout?.destroy());
      expect(await exitCodeOf(running), stderr).toBe(0);
      expect(stderr).not.toContain("EPIPE");
    },
  );

  it(
    "keeps what the config prints off stdout, and exits 1 on stderr when the config fails",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      await writeFile(
        join(root, "bascik.config.mjs"),
        'console.log("config loaded");\nexport default { generate: { sitemap: false, robots: false } };\n',
      );
      expect(await exitCodeOf(run(["--graph", "--json"])), stderr).toBe(0);
      expect(stderr).toContain("config loaded");
      expect(() => JSON.parse(stdout)).not.toThrow();

      await writeFile(
        join(root, "bascik.config.mjs"),
        'throw new Error("config is broken");\n',
      );
      expect(await exitCodeOf(run(["--graph", "--json"]))).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toContain("config is broken");
    },
  );
});

describe("GET /__bascik/graph.json", () => {
  it(
    "serves the graph from the dev server and follows edits",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      const port = await freePort();
      run(["--port", String(port)]);

      const before = await fetchGraph(port);
      expect(
        pageOf(before, "src/pages/authors/[slug].html").instances,
      ).toHaveLength(2);
      // The dev server recorded the throw when it expanded the template.
      const genres = pageOf(before, "src/pages/genres/[genre].html");
      expect(genres.status).toBe("error");
      expect(genres.error).toContain("genre list unavailable");
      expect(before.pages.map((p) => p.file)).not.toContain(
        "src/pages/about.html",
      );

      // A new instance and a new page.
      await writeFile(
        join(root, "src/pages/authors/[slug].html"),
        authorsTemplate(["ada-reyes", "ben-okafor", "chen-li"]),
      );
      await writeFile(
        join(root, "src/pages/about.html"),
        '<!doctype html><html lang="en"><head><title>About</title></head><body><book-card /></body></html>',
      );
      let after = before;
      for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
        after = await fetchGraph(port);
        if (
          pageOf(after, "src/pages/authors/[slug].html").instances?.length === 3
        )
          break;
        await new Promise((done) => setTimeout(done, 100));
      }
      expect(
        pageOf(after, "src/pages/authors/[slug].html").instances?.at(-1),
      ).toEqual({ url: "/authors/chen-li", params: { slug: "chen-li" } });
      expect(pageOf(after, "src/pages/about.html").components).toEqual([
        "book-card",
      ]);
    },
  );

  it(
    "answers with the graph after an edit to a component no page uses",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      // A page whose last build failed is rebuilt on every component edit,
      // which would load the list for the endpoint.
      await rm(join(root, "src/pages/genres"), { recursive: true });
      const port = await freePort();
      run(["--port", String(port)]);
      const usesOfStaffNote = (graph: RouteGraph) =>
        graph.components.find((c) => c.tag === "staff-note")?.uses;
      expect(usesOfStaffNote(await fetchGraph(port))).toEqual([]);

      // The edit clears the component list and rebuilds no page, so no
      // rebuild loads it again: the endpoint must.
      await writeFile(
        join(root, "src/components/staff-note.html"),
        "<aside><book-card /></aside>",
      );
      let after = await fetchGraph(port);
      for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
        if (usesOfStaffNote(after)?.length) break;
        await new Promise((done) => setTimeout(done, 100));
        after = await fetchGraph(port);
      }
      expect(usesOfStaffNote(after)).toEqual(["book-card"]);
    },
  );

  it(
    "reports a component list that fails to load inside the graph, as the CLI does",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      const port = await freePort();
      run(["--port", String(port)]);
      expect((await fetchGraph(port)).errors).toEqual([]);
      // Two files for one tag name: no component list can be built.
      await mkdir(join(root, "src/components/more"), { recursive: true });
      await writeFile(
        join(root, "src/components/more/book-card.html"),
        "<article>Other</article>",
      );
      let graph = await fetchGraph(port);
      for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
        if (graph.errors.length) break;
        await new Promise((done) => setTimeout(done, 100));
        graph = await fetchGraph(port);
      }
      expect(graph.components).toEqual([]);
      expect(graph.errors).toEqual([
        { source: "components", message: expect.stringContaining("book-card") },
      ]);
      expect(graph.pages.map((p) => p.file)).toContain("src/pages/index.html");
    },
  );

  it(
    "refuses a request with a foreign Host header, as every dev response does",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      const port = await freePort();
      run(["--port", String(port)]);
      await fetchGraph(port);
      const status = await new Promise<number>((done, fail) => {
        // fetch() cannot set Host; a raw request can.
        import("node:http").then(({ request }) =>
          request(
            {
              host: "localhost",
              port,
              path: "/__bascik/graph.json",
              headers: { host: "attacker.example" },
            },
            (response) => {
              response.resume();
              done(response.statusCode ?? 0);
            },
          )
            .on("error", fail)
            .end(),
        );
      });
      expect(status).toBe(403);
    },
  );

  it(
    "is not served by the production server",
    { timeout: TIMEOUT_MS },
    async () => {
      await createFixture();
      // A routes script that throws fails a build (onRoutesScriptError: "error").
      await rm(join(root, "src/pages/genres"), { recursive: true });
      expect(await exitCodeOf(run(["--build"])), stderr).toBe(0);
      // A file at the same path in the output: without the guard the
      // production server would serve it as a static asset.
      await mkdir(join(root, "dist/__bascik"), { recursive: true });
      await writeFile(join(root, "dist/__bascik/graph.json"), "{}");
      const port = await freePort();
      run(["--server", "--port", String(port)]);
      for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
        const response = await fetch(`http://localhost:${port}/`).catch(
          () => undefined,
        );
        if (response) {
          await response.body?.cancel();
          break;
        }
        await new Promise((done) => setTimeout(done, 100));
      }
      const response = await fetch(
        `http://localhost:${port}/__bascik/graph.json`,
      );
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Not Found");
    },
  );
});
