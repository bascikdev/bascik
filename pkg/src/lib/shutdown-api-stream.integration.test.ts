/**
 * A streamed API response (an SSE stream) open when `bascik --server` gets
 * SIGTERM must not hold graceful shutdown until `http.timeouts.drain` and then
 * force exit code 1. The server cancels the body, so the route's
 * `ReadableStream` `cancel()` runs, ends the response, and exits 0 promptly.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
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

const SITE: Record<string, string> = {
  "src/pages/index.html":
    '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <title>t</title>\n</head>\n<body>\n<p>home</p>\n</body>\n</html>\n',
  "src/api/events.ts": `
export const GET = () => {
  let timer: ReturnType<typeof setInterval> | undefined;
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode("data: hello\\n\\n"));
      timer = setInterval(
        () => controller.enqueue(encoder.encode("data: tick\\n\\n")),
        100,
      );
    },
    cancel(reason) {
      clearInterval(timer);
      console.log("STREAM_CANCELED " + String(reason));
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
};
`,
  "bascik.config.js":
    "export default { generate: { sitemap: false, robots: false }, http: { timeouts: { drain: 8000 } } };\n",
  "package.json": JSON.stringify({
    name: "shutdown-stream-site",
    type: "module",
    private: true,
  }),
};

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

describe("graceful shutdown with an open streamed API response", () => {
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

  it("cancels the stream, ends the response, and exits 0 well before the drain timeout", async () => {
    root = await mkdtemp(join(tmpdir(), "bascik-shutdown-stream-"));
    for (const [path, content] of Object.entries(SITE)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const build = await run(root, ["--build"]);
    if (build.code !== 0)
      throw new Error(`build exited ${build.code}:\n${build.output}`);

    const port = await freePort();
    let log = "";
    server = spawn(process.execPath, [PKG_ENTRY, "--server"], {
      cwd: root,
      env: childEnv({
        BASCIK_SERVER_PORT: String(port),
        BASCIK_ENABLE_TLS: "false",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout?.on("data", (d: Buffer) => (log += d.toString()));
    server.stderr?.on("data", (d: Buffer) => (log += d.toString()));
    const exited = new Promise<{ code: number | null }>((done) =>
      server!.once("close", (code) => done({ code })),
    );
    const started = Date.now();
    while (!/Server running at/.test(log)) {
      if (server.exitCode !== null || Date.now() - started > 60_000)
        throw new Error(`server did not start:\n${log}`);
      await new Promise((r) => setTimeout(r, 50));
    }

    // Open the stream and wait for its first event.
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
    while (!received.includes("data: hello")) {
      if (Date.now() - started > 60_000)
        throw new Error(`no first event:\n${log}`);
      await new Promise((r) => setTimeout(r, 20));
    }

    const signaledAt = Date.now();
    server.kill("SIGTERM");
    const { code } = await exited;
    const elapsed = Date.now() - signaledAt;

    expect(code, log).toBe(0);
    expect(elapsed, log).toBeLessThan(4000);
    expect(log).toContain("STREAM_CANCELED Error: server shutting down");
    expect(log).not.toContain("Graceful shutdown timeout");
    // The client sees the response end cleanly, so an EventSource reconnects.
    expect(await streamEnded).toBe("end");
  }, 120_000);
});
