/**
 * `http.allowedHosts` with the real dev server (`bascik`) and the real
 * production server (`bascik --server`). Unset, the dev server answers local
 * names and IP addresses and refuses other names (DNS rebinding needs a
 * name), while `bascik --server` answers any host. An explicit value wins
 * on both, and `"*"` allows any host and any origin.
 *
 * Requests go to 127.0.0.1 with the `Host` and `Origin` a browser would
 * send, so no DNS is involved.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { onFreePort, waitForOwnPort } from "./free-port.test-helper.ts";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);

const childEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => ({
  ...process.env,
  FORCE_COLOR: "0",
  NO_COLOR: "1",
  BASCIK_BUILD: "0",
  BASCIK_SERVER: "0",
  BASCIK_PIN_SERVER_URL: "0",
  BASCIK_ENABLE_TLS: "false",
  VITEST: "",
  ...extra,
});

const PAGE =
  '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <title>Books</title>\n</head>\n<body>\n<p>books</p>\n</body>\n</html>\n';

const NOTES_ROUTE = `
export const GET = () => new Response("notes");
export const POST = () => new Response("saved");
`;

interface Reply {
  status: number;
  body: string;
}

const send = (
  port: number,
  path: string,
  headers: Record<string, string>,
  method = "GET",
): Promise<Reply> =>
  new Promise((done, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        agent: false,
        headers: { connection: "close", ...headers },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => done({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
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

/** Writes a site, builds it for `--server`, starts the server, waits for it. */
const startSite = async (
  mode: "dev" | "server",
  http: Record<string, unknown> = {},
  launch: { args?: string[]; env?: Record<string, string> } = {},
) => {
  root = await mkdtemp(join(tmpdir(), "bascik-allowed-hosts-"));
  const files: Record<string, string> = {
    "src/pages/index.html": PAGE,
    "src/api/notes.ts": NOTES_ROUTE,
    "bascik.config.js": `export default ${JSON.stringify({
      generate: { sitemap: false, robots: false },
      http: { rateLimit: false, ...http },
    })};\n`,
    "package.json": JSON.stringify({
      name: "allowed-hosts-site",
      type: "module",
      private: true,
    }),
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  if (mode === "server") {
    const build = await run(root, ["--build"]);
    if (build.code !== 0)
      throw new Error(`build exited ${build.code}:\n${build.output}`);
  }
  // Nothing is requested until the server has printed that it owns its port;
  // a port another program took first is replaced (free-port.test-helper.ts).
  const state = { log: "" };
  const port = await onFreePort(async (picked) => {
    state.log = "";
    const child = spawn(
      process.execPath,
      [
        PKG_ENTRY,
        ...(mode === "server" ? ["--server"] : []),
        ...(launch.args ?? []),
      ],
      {
        cwd: root,
        env: childEnv({ BASCIK_SERVER_PORT: String(picked), ...launch.env }),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    server = child;
    child.stdout?.on("data", (d: Buffer) => (state.log += d.toString()));
    child.stderr?.on("data", (d: Buffer) => (state.log += d.toString()));
    try {
      await waitForOwnPort(picked, {
        output: () => state.log,
        exited: () => child.exitCode !== null,
      });
    } catch (error) {
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((done) => {
          child.once("close", () => done());
          child.kill("SIGKILL");
        });
      }
      throw error;
    }
    return picked;
  });
  const started = Date.now();
  // The API route answers once the dev server has loaded it.
  for (;;) {
    if (server?.exitCode !== null)
      throw new Error(`server exited:\n${state.log}`);
    if (Date.now() - started > 60_000)
      throw new Error(`server did not start:\n${state.log}`);
    const ready = await send(port, "/api/notes", {
      host: `localhost:${port}`,
    }).catch(() => undefined);
    if (ready?.status === 200) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return { port, state };
};

const warningsFor = (log: string, host: string) =>
  log.split("\n").filter((line) => line.includes(`host "${host}"`));

describe("http.allowedHosts (real servers)", () => {
  it("unset, the dev server refuses an unknown name and answers local names and IP addresses", async () => {
    const { port, state } = await startSite("dev");

    for (const path of [
      "/",
      "/api/notes",
      "/api/notes?token=secret-value",
      "/bascik-live-reload",
    ]) {
      const refused = await send(port, path, {
        host: `evil.example:${port}`,
      });
      expect(refused.status, path).toBe(403);
      expect(refused.body).toBe(
        "Forbidden: this host is not in http.allowedHosts",
      );
    }
    // Health probes stay open.
    expect(
      (await send(port, "/_health/live", { host: "evil.example" })).status,
    ).toBe(200);

    for (const host of [
      `localhost:${port}`,
      `127.0.0.1:${port}`,
      `192.168.1.20:${port}`,
      `[::1]:${port}`,
    ]) {
      const ok = await send(port, "/api/notes", { host });
      expect(ok.status, host).toBe(200);
      expect(ok.body).toBe("notes");
    }

    // A phone on the LAN posts from the page it loaded by IP address.
    const lanPost = await send(
      port,
      "/api/notes",
      { host: `192.168.1.20:${port}`, origin: `http://192.168.1.20:${port}` },
      "POST",
    );
    expect(lanPost.status).toBe(200);
    // A page on another site does not.
    const foreignPost = await send(
      port,
      "/api/notes",
      { host: `localhost:${port}`, origin: "https://evil.example" },
      "POST",
    );
    expect(foreignPost.status).toBe(403);

    // One warning for the refused host, with the config that allows it, and
    // never the query string.
    await new Promise((r) => setTimeout(r, 200));
    const warnings = warningsFor(state.log, "evil.example");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      'http: { allowedHosts: ["local", "evil.example"] }',
    );
    expect(warnings[0]).toContain('allowedHosts: "*"');
    expect(state.log).not.toContain("secret-value");
  }, 90_000);

  it("an explicit http.allowedHosts overrides the dev default", async () => {
    const { port } = await startSite("dev", {
      allowedHosts: ["local", "my.tunnel.dev"],
    });
    expect(
      (await send(port, "/api/notes", { host: "my.tunnel.dev" })).status,
    ).toBe(200);
    expect(
      (await send(port, "/api/notes", { host: `192.168.1.20:${port}` })).status,
    ).toBe(403);
  }, 90_000);

  it('"*" lets the dev server answer any Host and any Origin', async () => {
    const { port, state } = await startSite("dev", { allowedHosts: "*" });
    const out = await send(
      port,
      "/api/notes",
      { host: "rebind.evil.example", origin: "https://evil.example" },
      "POST",
    );
    expect(out.status).toBe(200);
    expect(out.body).toBe("saved");
    expect(state.log).not.toContain("refused");
  }, 90_000);

  it("unset, bascik --server answers any host", async () => {
    const { port, state } = await startSite("server");
    const out = await send(
      port,
      "/api/notes",
      { host: "app.example.com", origin: "https://other.example" },
      "POST",
    );
    expect(out.status).toBe(200);
    expect(
      (await send(port, "/api/notes", { host: "app.example.com" })).status,
    ).toBe(200);
    expect(state.log).not.toContain("refused");
  }, 90_000);

  it('bascik --server with "*" in a list answers any host and origin', async () => {
    const { port } = await startSite("server", {
      allowedHosts: ["app.example.com", "*"],
    });
    const out = await send(
      port,
      "/api/notes",
      { host: "rebind.evil.example", origin: "https://evil.example" },
      "POST",
    );
    expect(out.status).toBe(200);
  }, 90_000);

  it("--allowed-hosts replaces the configured list for one run of the dev server", async () => {
    const { port } = await startSite(
      "dev",
      { allowedHosts: ["local"] },
      { args: ["--allowed-hosts", "local,preview.example.test"] },
    );
    expect(
      (await send(port, "/api/notes", { host: "preview.example.test" })).status,
    ).toBe(200);
    // "local" was passed in the list, so local names still answer.
    expect(
      (await send(port, "/api/notes", { host: `localhost:${port}` })).status,
    ).toBe(200);
    expect(
      (await send(port, "/api/notes", { host: "other.example.test" })).status,
    ).toBe(403);
  }, 90_000);

  it("BASCIK_ALLOWED_HOSTS narrows what bascik --server answers", async () => {
    const { port } = await startSite(
      "server",
      {},
      { env: { BASCIK_ALLOWED_HOSTS: "local, app.example.test" } },
    );
    expect(
      (await send(port, "/api/notes", { host: "app.example.test" })).status,
    ).toBe(200);
    expect(
      (await send(port, "/api/notes", { host: "rebind.evil.example" })).status,
    ).toBe(403);
  }, 90_000);

  it("the flag beats BASCIK_ALLOWED_HOSTS", async () => {
    const { port } = await startSite(
      "dev",
      {},
      {
        args: ["--allowed-hosts=local,flag.example.test"],
        env: { BASCIK_ALLOWED_HOSTS: "local,env.example.test" },
      },
    );
    expect(
      (await send(port, "/api/notes", { host: "flag.example.test" })).status,
    ).toBe(200);
    expect(
      (await send(port, "/api/notes", { host: "env.example.test" })).status,
    ).toBe(403);
  }, 90_000);

  it("an invalid BASCIK_ALLOWED_HOSTS stops the server before it listens, naming the entry", async () => {
    root = await mkdtemp(join(tmpdir(), "bascik-allowed-hosts-"));
    await mkdir(join(root, "src/pages"), { recursive: true });
    await writeFile(join(root, "src/pages/index.html"), PAGE);
    const out = await new Promise<{ code: number | null; output: string }>(
      (done, reject) => {
        const child = spawn(process.execPath, [PKG_ENTRY], {
          cwd: root,
          env: childEnv({
            BASCIK_SERVER_PORT: "1",
            BASCIK_ALLOWED_HOSTS: "local,https://preview.example.test",
          }),
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (d: Buffer) => (output += d.toString()));
        child.stderr.on("data", (d: Buffer) => (output += d.toString()));
        child.on("error", reject);
        child.on("close", (code) => done({ code, output }));
      },
    );
    expect(out.code).not.toBe(0);
    expect(out.output).toContain("invalid BASCIK_ALLOWED_HOSTS");
    expect(out.output).toContain('"https://preview.example.test"');
  }, 90_000);
});
