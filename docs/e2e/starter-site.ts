// A temporary copy of the starter site, built and served with bascik --server, with the test page
// e2e/fixtures/example-components.html added at /example-components: two instances of every example component.
// Shared by examples.spec.ts and select-field.spec.ts.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SITE_URL,
  buildStarterSite,
  copyExamples,
} from "../scripts/example-fixtures.ts";

const fixturePage = fileURLToPath(
  new URL("./fixtures/example-components.html", import.meta.url),
);

export interface StarterSite {
  /** Where the site answers, such as http://localhost:51234. */
  origin: string;
  /** Stop the server and remove the temporary copy. */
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

/** Build the copy and wait until its server answers. Takes up to 3 minutes: give the calling hook that timeout. */
export async function serveStarterSite(): Promise<StarterSite> {
  const ws = copyExamples();
  ws.write(
    "starter-site/src/pages/example-components.html",
    readFileSync(fixturePage, "utf8"),
  );
  buildStarterSite(ws);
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
      cwd: join(ws.dir, "starter-site"),
      env: { ...process.env, BASCIK_SITE_URL: SITE_URL, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server.stdout?.on("data", (chunk) => {
    serverLog += chunk;
  });
  server.stderr?.on("data", (chunk) => {
    serverLog += chunk;
  });
  const stop = async () => {
    if (server.exitCode === null) {
      const exited = new Promise<void>((resolve) =>
        server.once("exit", () => resolve()),
      );
      server.kill("SIGTERM");
      const timer = setTimeout(() => server.kill("SIGKILL"), 5_000);
      await exited;
      clearTimeout(timer);
    }
    ws.remove();
  };
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      await stop();
      throw new Error(`bascik --server exited early:\n${serverLog}`);
    }
    try {
      if ((await fetch(`${origin}/`)).ok) return { origin, stop };
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await stop();
  throw new Error(`bascik --server did not answer:\n${serverLog}`);
}
