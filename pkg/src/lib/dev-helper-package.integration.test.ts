/**
 * What a build script prints can change while no file of the site does.
 *
 * A build script's helper imports a package. After the package changes, or a
 * nearer copy of it is added, the next save of the page shows the new output in
 * a REAL dev server that stays up: Node remembers what it resolved for the life
 * of the process, and Bascik keeps package identities between saves.
 *
 * A script that reads the clock runs again on the next save too: of its page,
 * or, for a component's build-once script, of any component.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);

// Below the ephemeral port range; one port per server this file starts.
let portCounter = 24360 + (process.pid % 20);

interface DevServer {
  base: string;
  logs(): string;
  close(): Promise<void>;
}

const startDevServer = async (root: string): Promise<DevServer> => {
  const port = portCounter++;
  const child: ChildProcess = spawn(process.execPath, [PKG_ENTRY], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_SERVER_PORT: String(port),
      BASCIK_ENABLE_TLS: "false",
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      VITEST: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (d: Buffer) => (output += d.toString()));
  child.stderr?.on("data", (d: Buffer) => (output += d.toString()));
  const close = () =>
    new Promise<void>((res) => {
      if (child.exitCode !== null || child.signalCode !== null) return res();
      child.once("exit", () => res());
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 3000).unref();
    });
  const deadline = Date.now() + 60000;
  while (!/Server running at/.test(output)) {
    if (child.exitCode !== null) {
      throw new Error(`dev server exited during boot:\n${output}`);
    }
    if (Date.now() > deadline) {
      await close();
      throw new Error(`dev server did not start:\n${output}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return { base: `http://localhost:${port}`, logs: () => output, close };
};

const getBody = async (url: string): Promise<string> => {
  const res = await fetch(url, { headers: { "accept-encoding": "identity" } });
  return res.text();
};

/** Poll until `check` passes or the time runs out; return the last body. */
const until = async (
  url: string,
  check: (body: string) => boolean,
  timeoutMs = 15000,
): Promise<string> => {
  const deadline = Date.now() + timeoutMs;
  let body = await getBody(url);
  while (!check(body) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    body = await getBody(url);
  }
  return body;
};

const TITLE_PACKAGE = {
  "package.json":
    '{ "name": "book-title", "version": "1.0.0", "type": "module", "exports": "./index.js" }',
};

const page = (heading: string): string => `<!doctype html>
<html lang="en">
  <head><title>${heading}</title></head>
  <body>
    <script data-bascik-build>
      import { title } from "../../../shared/lib/title.mjs";
      export default () => title();
    </script>
  </body>
</html>
`;

const clockPage = (heading: string): string => `<!doctype html>
<html lang="en">
  <head><title>${heading}</title></head>
  <body><printed-at></printed-at><book-note></book-note></body>
</html>
`;

describe("dev server: build script output that changes with no file changed", () => {
  let root: string;
  let server: DevServer | undefined;

  const write = async (path: string, content: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  /** Install `book-title` in the `node_modules` of `folder`. */
  const install = async (folder: string, title: string) => {
    for (const [name, content] of Object.entries(TITLE_PACKAGE))
      await write(`${folder}node_modules/book-title/${name}`, content);
    await write(
      `${folder}node_modules/book-title/index.js`,
      `export const value = "${title}";`,
    );
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "bascik-dev-helper-package-"));
    await write(
      "site/bascik.config.js",
      `module.exports = {
  directory: { components: ["src/components"] },
  generate: { sitemap: false, robots: false },
};`,
    );
    await mkdir(join(root, "site/src/components"), { recursive: true });
    await install("", "Emma");
    await write(
      "shared/lib/title.mjs",
      `import { value } from "book-title";
export const title = () => "<cite>" + value + "</cite>";`,
    );
    await write("site/src/pages/index.html", page("Books"));
    await write(
      "site/src/components/printed-at.html",
      `<p><script data-bascik-build>export default () => "at " + Date.now() + ".";</script>
<script data-bascik-build-once>export default () => "once " + Date.now() + ".";</script></p>`,
    );
    await write("site/src/components/book-note.html", "<p>First note</p>");
    await write("site/src/pages/clock.html", clockPage("Clock"));
    server = await startDevServer(join(root, "site"));
  }, 120000);

  afterAll(async () => {
    await server?.close();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  });

  it("shows a changed package, then a copy added to the shared folder, on the next save", async () => {
    const url = `${server!.base}/`;
    const save = async (heading: string) => {
      await write("site/src/pages/index.html", page(heading));
      return until(url, (body) => body.includes(`<title>${heading}</title>`));
    };
    expect(await getBody(url), server!.logs()).toContain("<cite>Emma</cite>");

    await install("", "Persuasion");
    expect(await save("First save"), server!.logs()).toContain(
      "<cite>Persuasion</cite>",
    );

    await install("shared/", "Middlemarch");
    expect(await save("Second save"), server!.logs()).toContain(
      "<cite>Middlemarch</cite>",
    );
  }, 90000);

  it("prints the time of the last save from a component's script", async () => {
    const url = `${server!.base}/clock`;
    const printedAt = (body: string) => Number(/at (\d+)\./.exec(body)?.[1]);
    const booted = printedAt(await getBody(url));
    expect(booted, server!.logs()).toBeGreaterThan(0);

    const saving = Date.now();
    await write("site/src/pages/clock.html", clockPage("Saved"));
    const saved = await until(url, (body) =>
      body.includes("<title>Saved</title>"),
    );
    expect(printedAt(saved), server!.logs()).toBeGreaterThanOrEqual(saving);
  }, 90000);

  it("runs a component's build-once clock script again when another component is saved", async () => {
    const url = `${server!.base}/clock`;
    const saving = Date.now();
    await write("site/src/components/book-note.html", "<p>Second note</p>");
    const saved = await until(url, (body) => body.includes("Second note"));
    const once = Number(/once (\d+)\./.exec(saved)?.[1]);
    expect(once, server!.logs()).toBeGreaterThanOrEqual(saving);
  }, 90000);
});
