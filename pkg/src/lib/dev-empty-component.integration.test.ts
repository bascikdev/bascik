/**
 * A component file that is empty for a moment (an editor or `writeFile`
 * truncates before it writes) must not cut the page off from later edits.
 * The page built while the component was empty renders nothing for it, but
 * the next edit that gives the component markup back must rebuild the page.
 * The e2e "editing a symlinked component through its real path rebuilds the
 * page" failed on CI this way: the page stayed empty for good.
 */
import { afterEach, describe, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);

let root = "";
let child: ChildProcess | undefined;
let output = "";

const componentPath = (): string => join(root, "src/components/book-card.html");

const createFixture = async (): Promise<void> => {
  root = await mkdtemp(join(tmpdir(), "bascik-dev-empty-component-"));
  const files = {
    "bascik.config.mjs": `export default {
  pipeline: { workers: process.env.FIXTURE_WORKERS === "1" },
  generate: { sitemap: false, robots: false },
};
`,
    "src/pages/index.html":
      '<!doctype html><html lang="en"><head><title>Books</title></head><body><main><h1>Books</h1><book-card /></main></body></html>',
    "src/components/book-card.html": "<p>book-card-v1</p>",
  };
  for (const [path, content] of Object.entries(files)) {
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

const run = (port: number, workers: string): void => {
  output = "";
  child = spawn(process.execPath, [PKG_ENTRY], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      BASCIK_ENABLE_TLS: "false",
      BASCIK_PIN_SERVER_URL: "0",
      BASCIK_SERVER_PORT: String(port),
      FIXTURE_WORKERS: workers,
      NO_COLOR: "1",
      VITEST: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (data: Buffer) => (output += data.toString()));
  child.stderr?.on("data", (data: Buffer) => (output += data.toString()));
};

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

/** Polls the page until `accept` holds, or fails with the server's output. */
const pageUntil = async (
  url: string,
  accept: (html: string) => boolean,
  what: string,
): Promise<string> => {
  let last = "";
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    if (child?.exitCode !== null) throw new Error(`server exited:\n${output}`);
    try {
      last = await (await fetch(url)).text();
      if (last.includes("<h1>Books</h1>") && accept(last)) return last;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(
    `page never showed ${what}; last page:\n${last}\nserver output:\n${output}`,
  );
};

afterEach(async () => {
  await stop();
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("a component that was empty for a moment", () => {
  it.each(["0", "1"])(
    "rebuilds the page when it gets markup again, with workers=%s",
    async (workers) => {
      await createFixture();
      const port = await freePort();
      run(port, workers);
      // As the other dev tests do: edit only once boot has finished and the
      // watchers are up, so this checks rebuilds, not boot timing. The
      // printed address is the one to use: the server moves to the next port
      // when another process took this one after `freePort` released it.
      let url = "";
      for (const deadline = Date.now() + 30_000; !url;) {
        url = /Server running at\s+(http:\/\/\S+)/.exec(output)?.[1] ?? "";
        if (!url && Date.now() > deadline)
          throw new Error(`server never finished booting:\n${output}`);
        await new Promise((done) => setTimeout(done, 50));
      }
      await pageUntil(url, (html) => html.includes("book-card-v1"), "v1");

      await writeFile(componentPath(), "");
      await pageUntil(
        url,
        (html) => !html.includes("book-card-v1"),
        "the empty component",
      );

      await writeFile(componentPath(), "<p>book-card-v2</p>");
      await pageUntil(url, (html) => html.includes("book-card-v2"), "v2");
    },
    90_000,
  );
});
