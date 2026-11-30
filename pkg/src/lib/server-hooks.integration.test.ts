/**
 * `hooks.start` and `hooks.shutdown` with the real `bascik --server`: start
 * runs before the port is bound, shutdown runs after the last request has
 * finished and is awaited, and a shutdown that never settles is cut off at
 * `http.timeouts.drain` with exit code 1.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { get, request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PKG_ENTRY = join(PKG, "src/index.ts");

const childEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => ({
  ...process.env,
  FORCE_COLOR: "0",
  NO_COLOR: "1",
  BASCIK_BUILD: "0",
  BASCIK_SERVER: "0",
  VITEST: "",
  ...extra,
});

const PAGE =
  '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <title>t</title>\n</head>\n<body>\n<p>home</p>\n</body>\n</html>\n';

/**
 * A Server-Sent Events route that ticks until it is canceled. Graceful
 * shutdown cancels it, ends the response and closes its kept-alive
 * connection, so it does not hold `hooks.shutdown` back until the deadline.
 */
const EVENTS_ROUTE = `
export const GET = () => {
  let timer;
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode("data: hello\\n\\n"));
      timer = setInterval(
        () => controller.enqueue(encoder.encode("data: tick\\n\\n")),
        100,
      );
    },
    cancel() {
      clearInterval(timer);
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
};
`;

/** A route that takes 500 ms and records when it finished. */
const SLOW_ROUTE = `
import { appendFileSync } from "node:fs";
export const GET = async () => {
  await new Promise((r) => setTimeout(r, 500));
  appendFileSync("events.log", "request done\\n");
  return new Response("slow");
};
`;

const config = (shutdownBody: string, startBody = "", drain = 2000) => `
import { appendFileSync } from "node:fs";
export default {
  generate: { sitemap: false, robots: false },
  http: { timeouts: { drain: ${drain} } },
  hooks: {
    start: async ({ mode }) => {
      ${startBody}
      await new Promise((r) => setTimeout(r, 100));
      appendFileSync("events.log", "start " + mode + "\\n");
    },
    shutdown: async () => {
      ${shutdownBody}
    },
  },
};
`;

const freePort = (): Promise<number> =>
  new Promise((done, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

const run = (root: string, args: string[]) =>
  new Promise<{ code: number | null; output: string }>((done, reject) => {
    const child = spawn(process.execPath, [PKG_ENTRY, ...args], {
      cwd: root,
      env: childEnv({}),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => done({ code, output }));
  });

describe("hooks.start and hooks.shutdown (real production server)", () => {
  let root: string | undefined;
  let server: ChildProcess | undefined;

  afterEach(async () => {
    if (server && server.exitCode === null && server.signalCode === null)
      await new Promise<void>((done) => {
        server!.once("close", () => done());
        server!.kill("SIGKILL");
      });
    server = undefined;
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  const startSite = async (configSource: string) => {
    root = await mkdtemp(join(tmpdir(), "bascik-server-hooks-"));
    const files: Record<string, string> = {
      "src/pages/index.html": PAGE,
      "src/api/slow.ts": SLOW_ROUTE,
      "src/api/events.ts": EVENTS_ROUTE,
      "bascik.config.js": configSource,
      "package.json": JSON.stringify({
        name: "hooks-site",
        type: "module",
        private: true,
      }),
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const build = await run(root, ["--build"]);
    if (build.code !== 0)
      throw new Error(`build exited ${build.code}:\n${build.output}`);
    // The build must not run either hook.
    await expect(readFile(join(root, "events.log"), "utf8")).rejects.toThrow();

    const port = await freePort();
    const state = { log: "" };
    server = spawn(process.execPath, [PKG_ENTRY, "--server"], {
      cwd: root,
      env: childEnv({
        BASCIK_SERVER_PORT: String(port),
        BASCIK_ENABLE_TLS: "false",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout?.on("data", (d: Buffer) => (state.log += d.toString()));
    server.stderr?.on("data", (d: Buffer) => (state.log += d.toString()));
    const exited = new Promise<number | null>((done) =>
      server!.once("close", (code) => done(code)),
    );
    return { port, state, exited };
  };

  const waitForStart = async (state: { log: string }, exited: unknown) => {
    const started = Date.now();
    while (!/Server running at/.test(state.log)) {
      if (server!.exitCode !== null || Date.now() - started > 60_000)
        throw new Error(`server did not start:\n${state.log}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    void exited;
  };

  const events = async () =>
    (await readFile(join(root!, "events.log"), "utf8")).trim().split("\n");

  it("runs start before listening and shutdown after the last request, then exits 0", async () => {
    const { port, state, exited } = await startSite(
      config(`
      await new Promise((r) => setTimeout(r, 300));
      appendFileSync("events.log", "shutdown\\n");
    `),
    );
    await waitForStart(state, exited);
    expect(await events()).toEqual(["start server"]);

    // `Connection: close`: a kept-alive idle socket would hold server.close().
    const slow = new Promise<string>((done, reject) => {
      get(
        {
          host: "localhost",
          port,
          path: "/api/slow",
          agent: false,
          headers: { connection: "close" },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (body += chunk));
          res.on("end", () => done(body));
        },
      ).on("error", reject);
    });
    await new Promise((r) => setTimeout(r, 100));
    server!.kill("SIGTERM");

    expect(await slow).toBe("slow");
    expect(await exited, state.log).toBe(0);
    expect(await events()).toEqual([
      "start server",
      "request done",
      "shutdown",
    ]);
  }, 120_000);

  it("an open SSE stream on a kept-alive connection does not delay hooks.shutdown", async () => {
    const { port, state, exited } = await startSite(
      config(
        'appendFileSync("events.log", "shutdown " + Date.now() + "\\n");',
        "",
        8000,
      ),
    );
    await waitForStart(state, exited);

    // A keep-alive agent: the connection stays open after the stream ends
    // unless the server closes it, which would hold server.close() and so
    // the shutdown hook.
    let received = "";
    const streamEnded = new Promise<"end" | "error">((done) => {
      const req = request(
        { host: "localhost", port, path: "/api/events" },
        (res) => {
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (received += chunk));
          res.on("end", () => done("end"));
          res.on("error", () => done("error"));
        },
      );
      req.on("error", () => done("error"));
      req.end();
    });
    const opened = Date.now();
    while (!received.includes("data: hello")) {
      if (Date.now() - opened > 60_000)
        throw new Error(`no first event:\n${state.log}`);
      await new Promise((r) => setTimeout(r, 20));
    }

    const signaledAt = Date.now();
    server!.kill("SIGTERM");
    expect(await exited, state.log).toBe(0);
    expect(await streamEnded).toBe("end");
    const lines = await events();
    expect(lines[0]).toBe("start server");
    expect(lines).toHaveLength(2);
    const [word, at] = lines[1].split(" ");
    expect(word).toBe("shutdown");
    // Well inside the 8 s drain window: the stream was ended at once.
    expect(Number(at) - signaledAt, state.log).toBeLessThan(4000);
    expect(state.log).not.toContain("Graceful shutdown timeout");
  }, 120_000);

  it("a shutdown hook that never settles is cut off at the drain deadline with exit 1", async () => {
    const { state, exited } = await startSite(
      config("await new Promise(() => setInterval(() => {}, 1000));"),
    );
    await waitForStart(state, exited);
    const signaledAt = Date.now();
    server!.kill("SIGTERM");
    expect(await exited, state.log).toBe(1);
    expect(Date.now() - signaledAt).toBeLessThan(10_000);
    expect(state.log).toContain("Graceful shutdown timeout: forcing exit");
  }, 120_000);

  it("a start hook that throws stops the server from starting", async () => {
    const { state, exited } = await startSite(
      config("", 'throw new Error("database is locked");'),
    );
    expect(await exited).not.toBe(0);
    expect(state.log).toContain("database is locked");
    expect(state.log).not.toContain("Server running at");
  }, 120_000);
});
