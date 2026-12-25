/**
 * A components folder outside the project (`directory.components`) through the
 * real CLI: its scripts and helpers use the project's packages in
 * `bascik --build`, the dev server and `bascik --server`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Each test starts real CLI processes. */
const TIMEOUT_MS = 90_000;
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const page = (tag: string) =>
  `<!doctype html><html lang="en"><head><title>Books</title></head><body><main><${tag} /></main></body></html>`;
const TYPESCRIPT = 'type="text/typescript"';

/** The site and the shared folder sit side by side, in folders with spaces. */
const FILES: Record<string, string> = {
  "book site/package.json": '{ "type": "module" }',
  "book site/bascik.config.mjs": `export default {
  directory: { components: ["src/components", "../shared parts/components"] },
  generate: { sitemap: false, robots: false },
};`,
  "book site/src/components/site-title.html": "<h1>Books</h1>",
  "book site/src/pages/index.html": page("site-title"),
  "book site/src/pages/built.html": page("built-title"),
  "book site/src/pages/built-file.html": page("built-file-title"),
  "book site/src/pages/served.html": page("served-title"),
  "book site/src/pages/served-file.html": page("served-file-title"),
  "book site/src/api/title.ts": `import { title } from "../../../shared parts/lib/title.ts";
export const GET = () => new Response(title("Persuasion"));`,

  // The shared helper imports the project's @bascik/bascik.
  "shared parts/lib/title.ts": `import { html } from "@bascik/bascik/html";
export const title = (name: string) => String(html\`<cite>\${name}</cite>\`);`,
  "shared parts/components/built-title.html": `<p><script data-bascik-build ${TYPESCRIPT}>
  import { title } from "../lib/title.ts";
  export default () => title("Emma");
</script></p>`,
  "shared parts/components/built-file-title.html":
    '<p><script data-bascik-build src="./built.ts"></script></p>',
  "shared parts/components/built.ts": `import { html } from "@bascik/bascik/html";
export default () => html\`<cite>Middlemarch</cite>\`;`,
  "shared parts/components/served-title.html": `<p><script data-bascik-server ${TYPESCRIPT}>
  import { title } from "../lib/title.ts";
  export default () => title("Dune");
</script></p>`,
  "shared parts/components/served-file-title.html":
    '<p><script data-bascik-server src="./served.ts"></script></p>',
  "shared parts/components/served.ts": `import { html } from "@bascik/bascik/html";
export default () => html\`<cite>Beloved</cite>\`;`,
};
const PAGES = {
  "/built": "<cite>Emma</cite>",
  "/built-file": "<cite>Middlemarch</cite>",
  "/served": "<cite>Dune</cite>",
  "/served-file": "<cite>Beloved</cite>",
  "/api/title": "<cite>Persuasion</cite>",
};

let root = "";
const children = new Set<ChildProcess>();

const write = async (files: Record<string, string>): Promise<void> => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};

const start = (args: string[]) => {
  const child = spawn(
    process.execPath,
    [join(PKG_ROOT, "src/index.ts"), ...args],
    {
      cwd: join(root, "book site"),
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
    },
  );
  children.add(child);
  const run = { child, output: "" };
  child.stdout.on("data", (data: Buffer) => (run.output += data.toString()));
  child.stderr.on("data", (data: Buffer) => (run.output += data.toString()));
  return run;
};

const exited = (child: ChildProcess): Promise<number | null> =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve(child.exitCode)
    : new Promise((done) => child.once("close", done));

const build = async () => {
  const run = start(["--build"]);
  return { code: await exited(run.child), output: run.output };
};

const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
};

/** Starts a server on a free port and returns the text of each path in `PAGES`. */
const servedText = async (...args: string[]) => {
  const run = start([...args, "--port", String(await freePort())]);
  const deadline = Date.now() + 45_000;
  let base: string | undefined;
  while (!base) {
    if (run.child.exitCode !== null || Date.now() > deadline)
      throw new Error(`server not ready:\n${run.output}`);
    await new Promise((done) => setTimeout(done, 50));
    base = /Server running at (\S+)/.exec(run.output)?.[1];
  }
  const text: Record<string, string> = {};
  for (const path of Object.keys(PAGES))
    text[path] = await (await fetch(new URL(path, base))).text();
  return { text, output: run.output };
};

const expectEveryPage = (text: Record<string, string>, output: string) => {
  for (const [path, title] of Object.entries(PAGES))
    expect(text[path], `${path}\n${output}`).toContain(title);
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bascik-shared-folder-"));
  await write(FILES);
  await mkdir(join(root, "book site/node_modules/@bascik"), {
    recursive: true,
  });
  await symlink(
    PKG_ROOT,
    join(root, "book site/node_modules/@bascik/bascik"),
    "junction",
  );
});

afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = exited(child);
      child.kill("SIGTERM");
      await closed;
    }
  }
  children.clear();
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
});

describe("a components folder outside the project", () => {
  it(
    "uses the project's packages in bascik --build and bascik --server",
    async () => {
      const { code, output } = await build();
      expect(code, output).toBe(0);
      const served = await servedText("--server");
      expectEveryPage(served.text, served.output);
    },
    TIMEOUT_MS,
  );

  it(
    "uses the project's packages in the dev server",
    async () => {
      const served = await servedText();
      expectEveryPage(served.text, served.output);
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the folder's own copy of a package for its helper files",
    async () => {
      await write({
        "shared parts/node_modules/@bascik/bascik/package.json":
          '{ "name": "@bascik/bascik", "type": "module", "exports": { "./html": "./html.js" } }',
        "shared parts/node_modules/@bascik/bascik/html.js":
          "export const html = () => 'the shared copy';",
      });
      const { code, output } = await build();
      expect(code, output).toBe(0);
      const built = (name: string) =>
        readFile(join(root, `book site/dist/${name}.html`), "utf8");
      expect(await built("built")).toContain("the shared copy");
      // Bascik runs a build script itself from the project, `src=` included.
      expect(await built("built-file")).toContain("<cite>Middlemarch</cite>");
    },
    TIMEOUT_MS,
  );
});
