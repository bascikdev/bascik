import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { scaffold } from "../src/scaffold.ts";
import { templateNamed } from "../src/templates.ts";
import { SHOP_BRAND } from "../src/templates/shop/data.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const BASCIK_CLI = join(REPO_ROOT, "pkg/bin/bascik.js");
const ENV = { ...process.env, BASCIK_SITE_URL: "https://books.example" };
const run = promisify(execFile);

const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
};

/** Waits until the server answers its home page. */
async function answers(origin: string, server: ChildProcess): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null)
      throw new Error(`The site's server stopped with ${server.exitCode}.`);
    const up = await fetch(origin).then(
      (response) => response.ok,
      () => false,
    );
    if (up) return;
    await wait(100);
  }
  throw new Error(`The site's server did not answer at ${origin}.`);
}

/** Runs `use` against a new site, built and served as a visitor gets it. */
export async function withServedSite(
  template: string,
  use: (origin: string, site: string) => Promise<void>,
  name = "site",
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "bascik served site-"));
  let server: ChildProcess | undefined;
  try {
    await scaffold(name, root, { template: templateNamed(template) });
    const site = join(root, name);
    if (template === "shop") {
      // A new shop is called "shop", whatever its folder. Name it as its owner would, in site.ts.
      const file = join(site, "src/lib/site.ts");
      const text = await readFile(file, "utf8");
      await writeFile(file, text.replace(`"${SHOP_BRAND}"`, `"${name}"`));
    }
    await symlink(
      await realpath(join(REPO_ROOT, "node_modules")),
      join(site, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const options = { cwd: site, env: ENV };
    // What the project's own prebuild script does, for the templates that read a database.
    const seed = join(site, "scripts/seed-database.ts");
    if (existsSync(seed)) await run(process.execPath, [seed], options);
    await run(process.execPath, [BASCIK_CLI, "--build"], options);
    const port = await freePort();
    server = spawn(
      process.execPath,
      [BASCIK_CLI, "--server", "--port", String(port)],
      { ...options, stdio: "ignore" },
    );
    const origin = `http://localhost:${port}`;
    await answers(origin, server);
    await use(origin, site);
  } finally {
    if (server && server.exitCode === null) {
      const exited = new Promise((done) => server!.once("exit", done));
      server.kill();
      await exited;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
