// A temporary copy of the repo-root examples/, its starter site built and served with bascik --server on a free
// port. Shared by examples.spec.ts and site-header.spec.ts; each suite gets its own copy, so one can change the
// examples (more links, a test page) without touching the other.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import {
  SITE_URL,
  buildStarterSite,
  copyExamples,
  type Workspace,
} from "../scripts/example-fixtures.ts";

export interface StarterServer {
  /** The copied examples: `components/` and `starter-site/`. */
  ws: Workspace;
  /** `http://localhost:<port>`. */
  origin: string;
  /** Stop the server and remove the copy. */
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function stopServer(server: ChildProcess): Promise<void> {
  if (server.exitCode !== null) return;
  const exited = new Promise<void>((resolve) =>
    server.once("exit", () => resolve()),
  );
  server.kill("SIGTERM");
  const timer = setTimeout(() => server.kill("SIGKILL"), 5_000);
  await exited;
  clearTimeout(timer);
}

/**
 * Serve a project that is already built, in the workspace folder `cwd`. Resolves once the server answers `/`; throws
 * with the server's output when it exits or does not answer. `log()` is what the server has printed so far. Stopping
 * it leaves the workspace.
 */
export async function serveProject(
  ws: Workspace,
  cwd: string,
): Promise<{ origin: string; log(): string; stop(): Promise<void> }> {
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  let serverLog = "";
  const server = spawn(
    process.execPath,
    [
      join(ws.dir, "node_modules/@bascik/bascik/bin/bascik.js"),
      "--server",
      "--port",
      String(port),
    ],
    {
      cwd: join(ws.dir, cwd),
      env: { ...process.env, BASCIK_SITE_URL: SITE_URL, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server.stdout.on("data", (chunk) => {
    serverLog += chunk;
  });
  server.stderr.on("data", (chunk) => {
    serverLog += chunk;
  });
  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (server.exitCode !== null)
        throw new Error(`bascik --server exited early:\n${serverLog}`);
      try {
        // A site with a base path answers "/" with a redirect or a 404: any answer means it is listening.
        await fetch(`${origin}/`, { redirect: "manual" });
        return {
          origin,
          log: () => serverLog,
          stop: () => stopServer(server),
        };
      } catch {
        /* not listening yet */
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`bascik --server did not answer:\n${serverLog}`);
  } catch (error) {
    await stopServer(server);
    throw error;
  }
}

/**
 * Copy the examples, let `prepare` change the copy (add a page, edit links.ts), build the starter site, and serve
 * it.
 */
export async function serveStarterSite(
  prepare: (ws: Workspace) => void = () => {},
): Promise<StarterServer> {
  const ws = copyExamples();
  try {
    prepare(ws);
    buildStarterSite(ws);
    const { origin, stop } = await serveProject(ws, "starter-site");
    return {
      ws,
      origin,
      stop: async () => {
        await stop();
        ws.remove();
      },
    };
  } catch (error) {
    ws.remove();
    throw error;
  }
}
