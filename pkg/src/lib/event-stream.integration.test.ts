/**
 * The event stream through the real CLI: `bascik --build --events <file|->`
 * and the dev server's `--events` file and `GET /__bascik/events`. Each test
 * spawns the CLI in a temporary project on a free port and ends every
 * process it starts.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request, type ClientRequest, type IncomingMessage } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BascikEvent } from "./event-stream.ts";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);

let root = "";
const children = new Set<ChildProcess>();
const sockets = new Set<ClientRequest>();
const servers = new Set<Server>();

afterEach(async () => {
  for (const req of sockets) req.destroy();
  sockets.clear();
  for (const server of servers) server.close();
  servers.clear();
  await Promise.all([...children].map(stop));
  children.clear();
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

const stop = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((done) => {
    child.once("exit", () => done());
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    }, 5000).unref();
  });
};

const write = async (files: Record<string, string>): Promise<void> => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><title>${title}</title></head><body>${body}</body></html>`;

const createProject = async (): Promise<void> => {
  root = await mkdtemp(join(tmpdir(), "bascik-event-stream-"));
  await write({
    "bascik.config.mjs": `export default {
  generate: { sitemap: false, robots: false },
  pipeline: {
    workers: process.env.FIXTURE_WORKERS === "1",
    exec: [{ script: "scripts/prepare-books.mjs" }],
  },
};
`,
    // Says something on stdout (so --events - must move it), leaves a mark,
    // and exits with the code the test asks for.
    "scripts/prepare-books.mjs": `import { writeFileSync } from "node:fs";
console.log("preparing the book list");
// Records the BASCIK_EVENTS it was given: exec children get none.
writeFileSync("prepared.txt", String(process.env.BASCIK_EVENTS));
process.exit(Number(process.env.PREPARE_EXIT ?? 0));
`,
    "src/pages/index.html": page(
      "Books",
      "<h1>Books</h1><book-list></book-list>",
    ),
    "src/pages/404.html": page("Not found", "<h1>Book not found</h1>"),
    "src/components/book-list.html": `<ul data-testid="book-list">
  <script data-bascik-build>
    import { writeFileSync } from "node:fs";
    console.log("listing the books");
    writeFileSync("listed.txt", String(process.env.BASCIK_EVENTS));
    export default () => "<li>Dune</li>";
  </script>
</ul>
`,
  });
};

const run = (
  args: string[],
  env: Record<string, string> = {},
): {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  exit: Promise<number | null>;
} => {
  let stdout = "";
  let stderr = "";
  const child = spawn(process.execPath, [PKG_ENTRY, ...args], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_BUILD: "",
      BASCIK_SERVER: "",
      BASCIK_EVENTS: "",
      BASCIK_ENABLE_TLS: "false",
      BASCIK_PIN_SERVER_URL: "0",
      NO_COLOR: "1",
      VITEST: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  child.stdout?.on("data", (data: Buffer) => (stdout += data.toString()));
  child.stderr?.on("data", (data: Buffer) => (stderr += data.toString()));
  const exit = new Promise<number | null>((done) =>
    child.once("exit", (code) => done(code)),
  );
  return { child, stdout: () => stdout, stderr: () => stderr, exit };
};

const parseLines = (text: string): BascikEvent[] =>
  text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as BascikEvent);

const readEvents = async (path: string): Promise<BascikEvent[]> =>
  existsSync(path) ? parseLines(await readFile(path, "utf8")) : [];

const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
};

const waitFor = async <T>(
  check: () => Promise<T | undefined> | T | undefined,
  what: string,
  timeoutMs = 30_000,
): Promise<T> => {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    const value = await check();
    if (value !== undefined) return value;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** An open SSE connection and the events read from it so far. */
const connect = async (
  url: string,
  headers: Record<string, string> = {},
): Promise<{
  res: IncomingMessage;
  req: ClientRequest;
  events: BascikEvent[];
}> => {
  const events: BascikEvent[] = [];
  return new Promise((done, fail) => {
    const req = request(`${url}/__bascik/events`, { headers }, (res) => {
      let buffer = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        let end: number;
        while ((end = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = frame
            .split("\n")
            .find((line) => line.startsWith("data: "));
          if (data) events.push(JSON.parse(data.slice(6)) as BascikEvent);
        }
      });
      res.on("error", () => {});
      done({ res, req, events });
    });
    sockets.add(req);
    req.on("error", fail);
    req.end();
  });
};

const status = async (
  url: string,
  headers: Record<string, string> = {},
): Promise<number> =>
  new Promise((done, fail) => {
    const req = request(url, { method: "GET", headers }, (res) => {
      res.resume();
      done(res.statusCode ?? 0);
      req.destroy();
    });
    req.on("error", fail);
    req.end();
  });

describe("bascik --build --events", () => {
  it("appends hello, exec and script events, then a failing script's script and error events", async () => {
    await createProject();
    const file = join(root, "events.ndjson");

    // Run 1: page workers on, so the build script's event crosses the worker port.
    const first = run(["--build", "--events", "events.ndjson"], {
      FIXTURE_WORKERS: "1",
    });
    expect(await first.exit).toBe(0);
    const firstRun = await readEvents(file);
    expect(firstRun[0]).toMatchObject({
      kind: "hello",
      version: 1,
      mode: "build",
    });
    expect(firstRun.find((e) => e.kind === "exec")).toMatchObject({
      name: "scripts/prepare-books.mjs",
      exitCode: 0,
    });
    expect(firstRun.find((e) => e.kind === "script")).toMatchObject({
      type: "build",
      file: "src/components/book-list.html",
      ok: true,
    });
    for (const event of firstRun) {
      expect(new Date(event.time).toISOString()).toBe(event.time);
      if ("ms" in event) expect(event.ms).toBeGreaterThanOrEqual(0);
    }

    // Run 2: a build script that throws.
    await write({
      "src/pages/broken.html": page(
        "Broken",
        `\n<script data-bascik-build>throw new Error("no books today");</script>`,
      ),
    });
    const second = run(["--build", "--events", "events.ndjson"]);
    expect(await second.exit).toBe(1);
    const both = await readEvents(file);
    // Appended: run 1's events are still there, and run 2 starts with its own hello.
    expect(both.slice(0, firstRun.length)).toEqual(firstRun);
    const secondRun = both.slice(firstRun.length);
    expect(secondRun[0].kind).toBe("hello");
    // A build that failed still ends with `done`, saying so.
    expect(secondRun.at(-1)).toMatchObject({ kind: "done", ok: false });
    expect(secondRun).toContainEqual(
      expect.objectContaining({
        kind: "script",
        type: "build",
        file: "src/pages/broken.html",
        ok: false,
      }),
    );
    const error = secondRun.find((e) => e.kind === "error");
    expect(error).toMatchObject({
      code: "build-script",
      file: "src/pages/broken.html",
      line: 2,
    });
    expect((error as { message: string }).message).toContain("no books today");
  }, 120_000);

  it("reports an exec entry that fails as an exec event and an exec error", async () => {
    await createProject();
    const result = run(["--build", "--events", "events.ndjson"], {
      PREPARE_EXIT: "3",
    });
    expect(await result.exit).toBe(1);
    const events = await readEvents(join(root, "events.ndjson"));
    expect(events.find((e) => e.kind === "exec")).toMatchObject({
      name: "scripts/prepare-books.mjs",
      exitCode: 3,
    });
    expect(events.find((e) => e.kind === "error")).toMatchObject({
      code: "exec",
    });
  }, 60_000);

  it("with -, writes only events to stdout and everything else to stderr", async () => {
    await createProject();
    const result = run(["--build", "--events", "-"]);
    expect(await result.exit).toBe(0);
    const events = parseLines(result.stdout());
    expect(events[0].kind).toBe("hello");
    expect(events.map((e) => e.kind)).toEqual(
      expect.arrayContaining(["exec", "script"]),
    );
    // The exec script's own stdout and Bascik's summary went to stderr.
    expect(result.stderr()).toContain("preparing the book list");
    expect(result.stderr()).toContain("Build complete");
    // A build script's console output is relayed to stderr too.
    expect(result.stdout()).not.toContain("listing the books");
  }, 60_000);

  it("fails at startup, before any work, for a target it cannot open", async () => {
    await createProject();
    await writeFile(join(root, "notes.txt"), "a file");
    const blocked = run(["--build", "--events", "notes.txt/events.ndjson"]);
    expect(await blocked.exit).toBe(1);
    expect(blocked.stderr()).toContain(
      '[bascik] error: --events "notes.txt/events.ndjson": cannot create the folder',
    );
    await mkdir(join(root, "logs"));
    const folder = run(["--build"], { BASCIK_EVENTS: "logs" });
    expect(await folder.exit).toBe(1);
    expect(folder.stderr()).toContain(
      '[bascik] error: BASCIK_EVENTS "logs" is a folder.',
    );
    expect(existsSync(join(root, "prepared.txt"))).toBe(false);
  }, 60_000);

  it("creates the documented .bascik folder, lets the flag beat the variable, and keeps both from exec children", async () => {
    await createProject();
    const result = run(["--build", "--events", ".bascik/events.ndjson"], {
      BASCIK_EVENTS: "from-env.ndjson",
    });
    expect(await result.exit).toBe(0);
    const events = await readEvents(join(root, ".bascik/events.ndjson"));
    expect(events[0].kind).toBe("hello");
    expect(events.at(-1)).toMatchObject({ kind: "done", ok: true });
    expect(existsSync(join(root, "from-env.ndjson"))).toBe(false);
    // Neither an exec script nor a build script inherits it.
    for (const file of ["prepared.txt", "listed.txt"])
      expect(await readFile(join(root, file), "utf8"), file).toBe("undefined");
  }, 60_000);

  it("serves no event stream from bascik --server (404)", async () => {
    await createProject();
    expect(await run(["--build"]).exit).toBe(0);
    const port = await freePort();
    // BASCIK_EVENTS does not apply to --server: a warning, and no file.
    const server = run(["--server", "--port", String(port)], {
      BASCIK_EVENTS: "server-events.ndjson",
    });
    const url = `http://localhost:${port}`;
    await waitFor(
      async () =>
        (await status(url).catch(() => 0)) === 200 ? true : undefined,
      "the production server",
    );
    expect(await status(`${url}/__bascik/events`)).toBe(404);
    expect(server.stderr()).toContain(
      "[bascik] warning: BASCIK_EVENTS is ignored by bascik --server",
    );
    expect(existsSync(join(root, "server-events.ndjson"))).toBe(false);
    await stop(server.child);
  }, 60_000);
});

describe("dev server events", () => {
  it("reports request-time server and stream scripts, and a server script that fails, with its file and line", async () => {
    await createProject();
    await write({
      "src/pages/shelf.html": page(
        "Shelf",
        '<p><script data-bascik-server>export default () => "<b>Dune</b>";</script></p>',
      ),
      "src/pages/feed.html": page(
        "Feed",
        '<p><script data-bascik-stream>export default async () => "<i>Emma</i>";</script></p>',
      ),
      "src/pages/broken.html": `<!doctype html><html lang="en"><head><title>Broken</title></head><body>
<p><script data-bascik-server>
export default () => { throw new Error("the shelf is missing"); };
</script></p>
</body></html>`,
    });
    const port = await freePort();
    const file = join(root, "events.ndjson");
    const dev = run(["--port", String(port), "--events", file]);
    const url = `http://localhost:${port}`;
    await waitFor(
      () => (/Server running at/.test(dev.stdout()) ? true : undefined),
      "the dev server",
    );
    await waitFor(
      async () =>
        (await readEvents(file)).some((e) => e.kind === "ready")
          ? true
          : undefined,
      "the ready event",
    );
    expect(await status(`${url}/shelf`)).toBe(200);
    expect(await status(`${url}/feed`)).toBe(200);
    expect(await status(`${url}/broken`)).toBe(500);
    const events = await waitFor(async () => {
      const written = await readEvents(file);
      return written.filter((e) => e.kind === "script").length >= 3 &&
        written.some((e) => e.kind === "error")
        ? written
        : undefined;
    }, "the script and error events");
    const scripts = events.filter((e) => e.kind === "script");
    expect(scripts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "server",
          file: "src/pages/shelf.html",
          ok: true,
        }),
        expect.objectContaining({
          type: "stream",
          file: "src/pages/feed.html",
          ok: true,
        }),
        expect.objectContaining({
          type: "server",
          file: "src/pages/broken.html",
          ok: false,
        }),
      ]),
    );
    expect(events.filter((e) => e.kind === "error")).toEqual([
      expect.objectContaining({
        code: "server-script",
        file: "src/pages/broken.html",
        line: 3,
        message: expect.stringContaining("the shelf is missing"),
      }),
    ]);

    // The route itself: HEAD gets headers only, and one client past the
    // cap of 20 gets 503.
    const head = await new Promise<IncomingMessage>((done, fail) => {
      const req = request(
        `${url}/__bascik/events`,
        { method: "HEAD" },
        (res) => {
          res.resume();
          done(res);
        },
      );
      req.on("error", fail);
      req.end();
    });
    expect(head.statusCode).toBe(200);
    expect(head.headers["content-type"]).toBe("text/event-stream");
    for (let i = 0; i < 20; i++) await connect(url);
    expect(await status(`${url}/__bascik/events`)).toBe(503);
  }, 120_000);

  it("reports a rebuild for a file an exec entry watches", async () => {
    await createProject();
    await write({
      "bascik.config.mjs": `export default {
  generate: { sitemap: false, robots: false },
  pipeline: {
    exec: [{ script: "scripts/prepare-books.mjs", watch: ["content/"] }],
  },
};
`,
      "content/books.json": "[]",
    });
    const port = await freePort();
    const file = join(root, "events.ndjson");
    const dev = run(["--port", String(port), "--events", file]);
    await waitFor(
      () => (/Server running at/.test(dev.stdout()) ? true : undefined),
      "the dev server",
    );
    await waitFor(
      async () =>
        (await readEvents(file)).some((e) => e.kind === "ready")
          ? true
          : undefined,
      "the ready event",
    );
    await writeFile(join(root, "content/books.json"), '["Dune"]');
    const rebuild = await waitFor(
      async () =>
        (await readEvents(file)).find(
          (e) => e.kind === "rebuild" && e.files.includes("content/books.json"),
        ),
      "a rebuild for content/books.json",
    );
    expect(rebuild).toMatchObject({ kind: "rebuild" });
  }, 120_000);

  it("reports ready with the port it really bound, and streams rebuild and script events over SSE", async () => {
    await createProject();
    // Hold the asked-for port so the dev server falls back to the next one.
    const busyPort = await freePort();
    const holder = createServer();
    servers.add(holder);
    await new Promise<void>((done) =>
      holder.listen(busyPort, "localhost", done),
    );

    run(["--port", String(busyPort), "--events", "events.ndjson"]);
    const file = join(root, "events.ndjson");
    const ready = await waitFor(
      async () => (await readEvents(file)).find((e) => e.kind === "ready"),
      "the ready event",
    );
    const url = (ready as { url: string }).url;
    expect(url).not.toBe(`http://localhost:${busyPort}`);
    expect(await status(url)).toBe(200);

    // The SSE replay: hello first, then the backlog, which holds ready.
    const stream = await connect(url);
    await waitFor(
      () => (stream.events.some((e) => e.kind === "ready") ? true : undefined),
      "the replayed ready event",
    );
    expect(stream.events[0]).toMatchObject({ kind: "hello", mode: "dev" });

    // A client that vanishes mid-stream must not hurt the server or the others.
    const dropped = await connect(url);
    dropped.req.destroy();

    await writeFile(
      join(root, "src/components/book-list.html"),
      `<ul data-testid="book-list">
  <script data-bascik-build>export default () => "<li>Emma</li>";</script>
</ul>
`,
    );
    const rebuild = await waitFor(
      () => stream.events.find((e) => e.kind === "rebuild"),
      "a rebuild event",
    );
    expect(rebuild).toMatchObject({ files: ["src/components/book-list.html"] });
    const scripts = stream.events.filter((e) => e.kind === "script");
    expect(scripts.at(-1)).toMatchObject({
      type: "build",
      file: "src/components/book-list.html",
      ok: true,
    });

    // The file got the same events.
    const written = await readEvents(file);
    expect(written.some((e) => e.kind === "rebuild")).toBe(true);

    // Still serving, still guarded.
    expect(await status(url)).toBe(200);
    expect(
      await status(`${url}/__bascik/events`, { host: "books.example" }),
    ).toBe(403);
  }, 120_000);

  it("keeps the backlog for SSE without --events, and reports a failing edit as an error event", async () => {
    await createProject();
    const port = await freePort();
    const dev = run(["--port", String(port)]);
    const url = `http://localhost:${port}`;
    await waitFor(
      () => (/Server running at/.test(dev.stdout()) ? true : undefined),
      "the dev server",
    );
    const stream = await connect(url);
    await waitFor(
      () => (stream.events.some((e) => e.kind === "ready") ? true : undefined),
      "the replayed ready event",
    );
    await writeFile(
      join(root, "src/components/book-list.html"),
      `<ul>
  <script data-bascik-build>throw new Error("shelf is empty");</script>
</ul>
`,
    );
    const error = await waitFor(
      () => stream.events.find((e) => e.kind === "error"),
      "an error event",
    );
    expect(error).toMatchObject({
      code: "build-script",
      file: "src/components/book-list.html",
      line: 2,
    });
    expect(await status(url)).toBeGreaterThan(0);
  }, 120_000);

  it("reports an exec script that fails before the dev server starts as an exec error event", async () => {
    await createProject();
    const port = await freePort();
    const file = join(root, "events.ndjson");
    // The exec entry runs in the pre phase; dev tolerates it ('warn').
    const dev = run(["--port", String(port), "--events", file], {
      PREPARE_EXIT: "3",
    });
    await waitFor(
      () => (/Server running at/.test(dev.stdout()) ? true : undefined),
      "the dev server",
    );
    const events = await waitFor(async () => {
      const written = await readEvents(file);
      return written.some((e) => e.kind === "ready") ? written : undefined;
    }, "the ready event");
    expect(events.filter((e) => e.kind === "error")).toEqual([
      expect.objectContaining({ code: "exec" }),
    ]);
    expect(events.find((e) => e.kind === "exec")).toMatchObject({
      exitCode: 3,
    });
  }, 120_000);
});
