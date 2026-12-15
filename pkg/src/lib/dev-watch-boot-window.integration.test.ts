/**
 * A source file written right after the dev server is ready.
 *
 * A tool, or a person, takes one of two moments as "the dev server is up:
 * edit away": the `Server running at` line, or the first time the compiled
 * page is served (which can come before the line, while the boot compile
 * builds the other pages). A visual editor writes files at that moment.
 * The components, watch-path, import-root, API and config watchers used to
 * be created only after the boot compile, and no watcher's first scan was
 * awaited except the pages watcher's. A component written while the boot
 * compile ran had no watcher; a file written before a watcher's first scan
 * reached it was taken as already there. No rebuild followed, while the
 * same bytes written a second later were picked up. (On macOS, adding a
 * watch also restarts the process's one FSEvents stream; whether a change
 * made during a restart can be lost is not settled, so no watcher is added
 * after startup either.)
 *
 * Rule: every watcher is added, and has finished its first scan, before the
 * boot compile; an edit made during the boot compile is folded into one
 * rebuild after it; and the dev server says it is ready only after that.
 *
 * A REAL `bascik` dev server child (real config, chokidar and HTTP) is
 * started once per attempt, on a site with enough pages and components that
 * the boot compile and the first scans take a while. Each attempt waits for
 * the ready moment, waits an offset (0 to 500 ms), writes one source file
 * once (no retry) and asks for the page until it shows the write. Every
 * attempt must see it. Before the fix a component write at the first served
 * page was missed in 12 of 20 attempts (offsets 0 to 200 ms).
 */

import { afterEach, describe, expect, it } from "vitest";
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

/** Offsets after the ready moment at which the one write is made. */
const OFFSETS_MS = [0, 100, 200, 300, 400, 500];
/** How long a write may take to reach the page before the attempt counts as missed. */
const SEEN_WITHIN_MS = 5_000;

const EXTRA_PAGES = 150;
const EXTRA_COMPONENTS = 400;
const PAGE = "src/pages/index.html";
const CARD = "src/components/book-card.html";
const STYLES = "src/pages/styles.css";
const page = (heading: string): string =>
  `<!doctype html><html lang="en"><head><title>Books</title><link rel="stylesheet" href="/styles.css" /></head><body><main><h1>${heading}</h1><book-card /></main></body></html>`;
const card = (title: string): string =>
  `<article data-testid="book-card"><h2>${title}</h2></article>`;

const files = (workers: string): Record<string, string> => ({
  "bascik.config.mjs": `export default {
  pipeline: { workers: ${workers === "1"} },
  generate: { sitemap: false, robots: false },
};
`,
  [PAGE]: page("Books"),
  [CARD]: card("Shipping Small Changes"),
  [STYLES]: "h1 { color: rebeccapurple; }\n",
  // More pages, which the boot compile builds after the home page (the
  // home page is served while they compile), and components no page uses,
  // so that the boot compile and a watcher's first scan of the components
  // folder take as long as they do on a real site.
  ...Object.fromEntries(
    Array.from({ length: EXTRA_PAGES }, (_, i) => [
      `src/pages/shelf/book-${i}.html`,
      page(`Book ${i}`),
    ]),
  ),
  ...Object.fromEntries(
    Array.from({ length: EXTRA_COMPONENTS }, (_, i) => [
      `src/components/shelf-${i % 20}/author-note-${i}.html`,
      `<aside>Note ${i}</aside>`,
    ]),
  ),
});

/** What each kind of edit writes, the URL that shows it, and the text that proves it landed. */
const EDITS = {
  component: { path: CARD, bytes: card("Reading Old Code"), url: "/" },
  page: { path: PAGE, bytes: page("Shelf"), url: "/" },
  asset: {
    path: STYLES,
    bytes: "h1 { color: seagreen; }\n",
    url: "/styles.css",
  },
} as const;
const SHOWN = {
  component: "Reading Old Code",
  page: "<h1>Shelf</h1>",
  asset: "seagreen",
} as const;

interface Running {
  root: string;
  child: ChildProcess;
  output: () => string;
  /** The port the server listens on (see `listeningPort`). */
  port: number;
}
const running = new Set<Running>();

const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
};

const stop = async (server: Running): Promise<void> => {
  running.delete(server);
  const { child } = server;
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((done) => {
      child.once("exit", () => done());
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
      }, 3000).unref();
    });
  }
  await rm(server.root, { recursive: true, force: true });
};

afterEach(async () => {
  await Promise.all([...running].map(stop));
});

/**
 * The two moments a tool takes as "ready": the line the dev server prints,
 * and the first time it serves the compiled page (which can be before the
 * line, while the rest of the boot compile runs).
 */
type ReadyAt = "line" | "page";

/**
 * The port the server listens on. A free port can be taken by another
 * process before the server binds it; the dev server then moves to the next
 * one and says so, and the test follows it.
 */
const listeningPort = (requested: number, output: string): number => {
  const moved = [...output.matchAll(/Port \d+ is in use, trying (\d+)/g)].at(
    -1,
  );
  return moved ? Number(moved[1]) : requested;
};

const isReady = async (
  readyAt: ReadyAt,
  port: number,
  output: string,
): Promise<boolean> => {
  if (readyAt === "line") return /Server running at/.test(output);
  try {
    const body = await (await fetch(`http://localhost:${port}/`)).text();
    return body.includes("<h1>Books</h1>");
  } catch {
    return false; // Not listening yet.
  }
};

/** Starts a dev server and resolves once it is ready by `readyAt`. */
const boot = async (
  workers: string,
  readyAt: ReadyAt,
  port: number,
): Promise<Running> => {
  const root = await mkdtemp(join(tmpdir(), "bascik-watch-boot-"));
  for (const [path, content] of Object.entries(files(workers))) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  let output = "";
  const child = spawn(process.execPath, [PKG_ENTRY], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_SERVER_PORT: String(port),
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      BASCIK_ENABLE_TLS: "false",
      BASCIK_PIN_SERVER_URL: "0",
      NO_COLOR: "1",
      VITEST: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const server = { root, child, output: () => output, port };
  running.add(server);
  child.stdout?.on("data", (data: Buffer) => (output += data.toString()));
  child.stderr?.on("data", (data: Buffer) => (output += data.toString()));
  const deadline = Date.now() + 60_000;
  for (;;) {
    server.port = listeningPort(port, output);
    if (await isReady(readyAt, server.port, output)) break;
    if (child.exitCode !== null)
      throw new Error(`dev server exited during boot:\n${output}`);
    if (Date.now() > deadline)
      throw new Error(`dev server did not start:\n${output}`);
    await new Promise((done) => setTimeout(done, 5));
  }
  return server;
};

/** Whether the URL shows `text` within SEEN_WITHIN_MS. */
const shows = async (
  port: number,
  url: string,
  text: string,
): Promise<boolean> => {
  for (const deadline = Date.now() + SEEN_WITHIN_MS; Date.now() < deadline;) {
    const body = await (await fetch(`http://localhost:${port}${url}`)).text();
    if (body.includes(text)) return true;
    await new Promise((done) => setTimeout(done, 25));
  }
  return false;
};

/** One attempt: boot, wait `offset`, write once, report whether the write was served. */
const attempt = async (
  kind: keyof typeof EDITS,
  workers: string,
  readyAt: ReadyAt,
  offset: number,
): Promise<string | undefined> => {
  const server = await boot(workers, readyAt, await freePort());
  const { port } = server;
  try {
    await new Promise((done) => setTimeout(done, offset));
    const edit = EDITS[kind];
    await writeFile(join(server.root, edit.path), edit.bytes);
    if (await shows(port, edit.url, SHOWN[kind])) return undefined;
    // What the server printed from the ready moment on, to tell a write no
    // watcher reported (no rebuild) from a rebuild that served old content.
    const lines = server
      .output()
      .split("\n")
      .filter((line) => line && !line.startsWith("GET "));
    const ready = lines.findLastIndex((line) =>
      line.includes("Server running at"),
    );
    const after = lines.slice(Math.max(0, ready));
    const pageLines = after.filter((line) =>
      line.includes("transpiled: pages/"),
    );
    const log = [
      ...after.filter(
        (line) =>
          !line.includes("transpiled: pages/") || line.includes("index.html"),
      ),
      `(${pageLines.length} "transpiled: pages/" lines)`,
    ].join("\n    ");
    return `${kind}, workers=${workers}, ${offset} ms after ready (${readyAt}); server output:\n    ${log}`;
  } finally {
    await stop(server);
  }
};

describe("a write made right after the dev server is ready", () => {
  it.each([
    ["component", "0", "line"],
    ["component", "1", "line"],
    ["component", "0", "page"],
    ["component", "1", "page"],
    ["page", "0", "line"],
    ["page", "1", "page"],
    ["asset", "0", "line"],
  ] as const)(
    "a %s write is served at every offset from 0 to 500 ms after ready, workers=%s, ready at the %s",
    async (kind, workers, readyAt) => {
      const missed: string[] = [];
      for (const offset of OFFSETS_MS) {
        const miss = await attempt(kind, workers, readyAt, offset);
        if (miss) missed.push(miss);
      }
      expect(
        missed,
        `${missed.length} of ${OFFSETS_MS.length} writes were never served`,
      ).toEqual([]);
    },
    OFFSETS_MS.length * (SEEN_WITHIN_MS + 20_000),
  );
});
