/**
 * A new page deleted before the watcher has reported it.
 *
 * Chokidar holds a new file's `add` until the file has been left alone for
 * 100 ms. When the file, or its folder, is deleted before that, it reports
 * nothing about the file, ever. A rebuild that something else started may
 * have built the page by then: it was served until the dev server was
 * restarted.
 *
 * Rule (gone-pages.ts): a moment after each build of pages, the dev server
 * looks for the file of every page it knows, and handles a missing one as if
 * its `unlink` had come.
 *
 * A REAL `bascik` dev server child (real config, chokidar and HTTP), once with
 * each watcher: watch.ts, and watch-source.ts for sites with watched exec
 * entries. Each test keeps writing to the new page, so that its `add` stays
 * held, until the page is served, and deletes it at once. Polling, so that the
 * operating system's file events have no part in it.
 */

import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);
const TEST_TIMEOUT_MS = 60_000;
/** The dev server is killed after this long, whatever a test does. */
const SERVER_LIMIT_MS = 50_000;
/** How long a change may take to show. Without the rule it never does. */
const SEEN_WITHIN_MS = 15_000;

const page = (heading: string, script = ""): string =>
  `<!doctype html><html lang="en"><head><title>Books</title></head><body><main><h1>${heading}</h1>${script}</main></body></html>`;
const ROUTES = `<script data-bascik-routes>
export default () => ["emma", "dune"].map((slug) => ({ params: { slug } }));
</script>
`;

interface Running {
  root: string;
  child: ChildProcess;
  port: number;
}
let running: Running | undefined;

afterEach(async () => {
  if (!running) return;
  const { root, child } = running;
  running = undefined;
  if (child.exitCode === null && child.signalCode === null) {
    const ended = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 5_000);
    await ended;
    clearTimeout(kill);
  }
  await rm(root, { recursive: true, force: true });
});

const write = async (path: string, content: string): Promise<void> => {
  const file = join(running!.root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
};

const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
};

const waitFor = async (
  what: string,
  isTrue: () => boolean | Promise<boolean>,
  each: () => Promise<unknown> = () => sleep(10),
): Promise<void> => {
  const until = Date.now() + SEEN_WITHIN_MS;
  while (!(await isTrue())) {
    if (Date.now() > until)
      throw new Error(`${what}: not within ${SEEN_WITHIN_MS} ms`);
    await each();
  }
};

const boot = async (watchedExec: boolean): Promise<void> => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bascik-gone-")));
  const port = await freePort();
  const exec = watchedExec
    ? `exec: [{ script: "exec.mjs", watch: "notes/**" }],`
    : "";
  const files = {
    "bascik.config.mjs": `export default {
  pipeline: { workers: false, watchPaths: ["data/**"], ${exec} },
  generate: { sitemap: false, robots: false },
};
`,
    "exec.mjs": "",
    "notes/a.txt": "a",
    "data/authors.json": "[]",
    "src/components/book-card.html": "<p>Card</p>",
    "src/pages/index.html": page("Books"),
    "src/pages/kept/persuasion.html": page("Persuasion"),
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const child = spawn(process.execPath, [PKG_ENTRY], {
    cwd: root,
    env: {
      ...process.env,
      CHOKIDAR_USEPOLLING: "1",
      CHOKIDAR_INTERVAL: "50",
      BASCIK_SERVER_PORT: String(port),
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      BASCIK_ENABLE_TLS: "false",
      BASCIK_PIN_SERVER_URL: "0",
      NO_COLOR: "1",
      VITEST: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: SERVER_LIMIT_MS,
    killSignal: "SIGKILL",
  });
  running = { root, child, port };
  let output = "";
  child.stdout?.on("data", (data: Buffer) => (output += data.toString()));
  child.stderr?.on("data", (data: Buffer) => (output += data.toString()));
  await waitFor("the dev server starts", () => {
    if (child.exitCode !== null) throw new Error(output);
    return output.includes("Server running at");
  });
};

const served = async (url: string, text: string): Promise<boolean> => {
  const response = await fetch(`http://localhost:${running!.port}${url}`);
  return (await response.text()).includes(text);
};

/** Has every page built again, for a reason that has nothing to do with the new page. */
const rebuildAll = () => write("src/components/author-note.html", "<p>x</p>");
/** The same, through a watched path that no page reads: only a batch of pages. */
const rebuildBatch = () => write("data/authors.json", '["Austen"]');

/** Writes the page, and goes on writing to it until `built` is true. */
const writeUntil = async (
  path: string,
  content: string,
  built: () => boolean | Promise<boolean>,
  rebuild = rebuildAll,
): Promise<void> => {
  await write(path, content);
  await rebuild();
  await waitFor(`${path} is built`, built, async () => {
    await appendFile(join(running!.root, path), "\n");
    await sleep(20);
  });
};

const remove = (path: string) =>
  rm(join(running!.root, path), { recursive: true });

const expectGone = async (url: string, text: string): Promise<void> => {
  await waitFor(`${url} is gone`, async () => !(await served(url, text)));
  await waitFor(
    `dist${url}.html is gone`,
    () => !existsSync(join(running!.root, `dist${url}.html`)),
  );
};

describe.each([
  ["watch.ts", false],
  ["watch-source.ts", true],
])(
  "a new page deleted before the watcher reports it (%s)",
  (_, watchedExec) => {
    it.each([
      ["the page alone", "src/pages/kept/emma.html", rebuildAll],
      ["the page with its folder", "src/pages/kept", rebuildAll],
      ["a page that a batch built", "src/pages/kept/emma.html", rebuildBatch],
    ])(
      "%s is gone",
      async (_name, deleted, rebuild) => {
        await boot(watchedExec);
        await writeUntil(
          "src/pages/kept/emma.html",
          page("Emma"),
          () => served("/kept/emma", "Emma"),
          rebuild,
        );
        await remove(deleted);
        await expectGone("/kept/emma", "Emma");
        expect(await served("/", "Books")).toBe(true);
        expect(await served("/kept/persuasion", "Persuasion")).toBe(
          deleted !== "src/pages/kept",
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "a page of a folder deleted and made again at once is served as it is now",
      async () => {
        await boot(watchedExec);
        await writeUntil("src/pages/new/emma.html", page("Emma"), () =>
          served("/new/emma", "Emma"),
        );
        await remove("src/pages/new");
        await write("src/pages/new/emma.html", page("Dune"));
        await waitFor("the new page is served", () =>
          served("/new/emma", "Dune"),
        );
        // Still there once every look is over.
        await sleep(2_500);
        expect(await served("/new/emma", "Dune")).toBe(true);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "every page of a route template is gone",
      async () => {
        await boot(watchedExec);
        await writeUntil(
          "src/pages/books/[slug].html",
          ROUTES + page("A book"),
          async () =>
            (await served("/books/emma", "A book")) &&
            (await served("/books/dune", "A book")),
        );
        await remove("src/pages/books/[slug].html");
        await expectGone("/books/emma", "A book");
        await expectGone("/books/dune", "A book");
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "a page deleted while it is being built is gone once it was built",
      async () => {
        await boot(watchedExec);
        const started = join(running!.root, "started");
        await writeUntil(
          "src/pages/slow.html",
          page(
            "Slow",
            `<script data-bascik-build>
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(started)}, "");
await new Promise((done) => setTimeout(done, 1500));
export default () => "<p>Built</p>";
</script>`,
          ),
          () => existsSync(started),
        );
        await remove("src/pages/slow.html");
        await waitFor("the build ends", () => served("/slow", "Built"));
        await expectGone("/slow", "Built");
      },
      TEST_TIMEOUT_MS,
    );
  },
);
