import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { onFreePort, waitForOwnPort } from "./free-port.test-helper.ts";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);
const CARD = "src/components/book-card/book-card.html";
/** The component as a tool writes it: its title is how a compile shows which write it holds. */
const card = (title: string): string =>
  `<article data-testid="book-card"><h2>${title}</h2><script src="book-card.ts"></script></article>`;
const sha256 = (bytes: string | Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

const FILES: Record<string, string> = {
  "bascik.config.mjs": `export default {
  sourceHashes: process.env.FIXTURE_SOURCE_HASHES === "1",
  pipeline: { workers: process.env.FIXTURE_WORKERS === "1" },
  ...(process.env.FIXTURE_MINIFY === "1" ? { minify: { html: true } } : {}),
  generate: { sitemap: false, robots: false },
};
`,
  "src/pages/index.html":
    '<!doctype html><html lang="en"><head><title>Books</title><page-meta /></head><body><main><h1>Books</h1><book-shelf /></main></body></html>',
  "src/pages/authors/[slug].html": `<!doctype html><html lang="en"><head><title>Author</title></head><body><script data-bascik-routes>
export default () => [{ params: { slug: "ada-reyes" } }];
</script><main><h1>Ada Reyes</h1><book-card /></main></body></html>`,
  // A file name with characters HTML must escape in an attribute value.
  "src/pages/q&a.html":
    '<!doctype html><html lang="en"><head><title>Questions</title></head><body><h1>Questions</h1></body></html>',
  "src/components/page-meta.html":
    '<meta name="description" content="Books and their authors" />',
  // The page uses book-shelf; book-card reaches the page only through it.
  "src/components/book-shelf.html":
    '<section data-testid="book-shelf"><book-card /></section>',
  [CARD]: card("Shipping Small Changes"),
  "src/components/book-card/book-card.css": "h2 { color: rebeccapurple; }\n",
  "src/components/book-card/book-card.ts":
    "const rating: number = 5;\ndocument.documentElement.dataset.rating = String(rating);\n",
  // Used by no page: no page lists it.
  "src/components/author-note.html": "<aside>Ada Reyes</aside>",
};

let root = "";
let child: ChildProcess | undefined;
let output = "";

const createFixture = async (): Promise<void> => {
  root = await mkdtemp(join(tmpdir(), "bascik-source-hashes-"));
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};

const run = (args: string[], env: Record<string, string>): ChildProcess => {
  output = "";
  child = spawn(process.execPath, [PKG_ENTRY, ...args], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      BASCIK_ENABLE_TLS: "false",
      BASCIK_PIN_SERVER_URL: "0",
      NO_COLOR: "1",
      VITEST: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (data: Buffer) => (output += data.toString()));
  child.stderr?.on("data", (data: Buffer) => (output += data.toString()));
  return child;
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

/**
 * Starts the server on a free port and returns the port once the server has
 * printed that it owns it; a port another program took first is replaced
 * (see free-port.test-helper.ts).
 */
const start = (args: string[], env: Record<string, string>): Promise<number> =>
  onFreePort(async (port) => {
    const server = run(args, { ...env, BASCIK_SERVER_PORT: String(port) });
    try {
      await waitForOwnPort(port, {
        output: () => output,
        exited: () => server.exitCode !== null,
      });
    } catch (error) {
      await stop();
      throw error;
    }
    return port;
  });

/** What one request for a page tells a tool, read the way a tool without a DOM reads it. */
interface Served {
  html: string;
  version: string | undefined;
  hashes: Record<string, string> | undefined;
}

const read = (html: string): Served => {
  const attribute = /data-bascik-source-hashes="([^"]*)"/.exec(html)?.[1];
  return {
    html,
    version: /data-bascik-live-reload-version="(\d+)"/.exec(html)?.[1],
    hashes:
      attribute === undefined
        ? undefined
        : JSON.parse(
            attribute.replaceAll("&quot;", '"').replaceAll("&amp;", "&"),
          ),
  };
};

/** The page once the server has compiled it (past the "Building site" placeholder). */
const page = async (port: number, path = "/"): Promise<Served> => {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    if (child?.exitCode !== null)
      throw new Error(`server exited before serving the page:\n${output}`);
    let response: Response | undefined;
    try {
      response = await fetch(`http://localhost:${port}${path}`);
    } catch {
      // Not listening yet.
    }
    if (response) {
      const html = await response.text();
      if (html.includes("<h1")) return read(html);
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`server did not serve the page:\n${output}`);
};

/**
 * Ask for the page until `done` says so, checking `each` response on the
 * way. Requests go out back to back, so a compile served between two writes
 * is likely to be seen.
 */
const pollPage = async (
  port: number,
  each: (served: Served) => void,
  done: (served: Served) => boolean,
  /** Runs once a second until `done`. */
  everySecond?: () => Promise<void>,
): Promise<Served> => {
  let times = 0;
  const start = Date.now();
  for (const deadline = start + 30_000; Date.now() < deadline;) {
    if (everySecond && Date.now() - start >= (times + 1) * 1000) {
      times++;
      await everySecond();
    }
    const served = read(
      await (await fetch(`http://localhost:${port}/`)).text(),
    );
    each(served);
    if (done(served)) return served;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(
    `the page never held the write:\n${output.replace(/^GET .*\n/gm, "")}`,
  );
};

afterEach(async () => {
  await stop();
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("sourceHashes on real servers", () => {
  it.each([
    ["0", "0"],
    ["1", "0"],
    ["0", "1"],
  ])(
    "lists each source file of a page with the hash of what is on disk, with workers=%s and minify.html=%s",
    async (workers, minify) => {
      await createFixture();
      const port = await start([], {
        FIXTURE_SOURCE_HASHES: "1",
        FIXTURE_WORKERS: workers,
        FIXTURE_MINIFY: minify,
      });
      const onDisk = (paths: string[]) =>
        Object.fromEntries(paths.map((path) => [path, sha256(FILES[path])]));
      // The page, the component in its head, the component it uses, and the
      // component that one uses, with its stylesheet and script.
      expect((await page(port)).hashes).toEqual(
        onDisk([
          "src/pages/index.html",
          "src/components/page-meta.html",
          "src/components/book-shelf.html",
          CARD,
          "src/components/book-card/book-card.css",
          "src/components/book-card/book-card.ts",
        ]),
      );
      // A page made by a routes script names its template.
      expect((await page(port, "/authors/ada-reyes")).hashes).toEqual(
        onDisk([
          "src/pages/authors/[slug].html",
          CARD,
          "src/components/book-card/book-card.css",
          "src/components/book-card/book-card.ts",
        ]),
      );
      expect((await page(port, "/q&a")).hashes).toEqual(
        onDisk(["src/pages/q&a.html"]),
      );
    },
    90_000,
  );

  it.each(["0", "1"])(
    "tells a compile made before a write from one made after it, with workers=%s",
    async (workers) => {
      await createFixture();
      const port = await start([], {
        FIXTURE_SOURCE_HASHES: "1",
        FIXTURE_WORKERS: workers,
      });
      const first = await page(port);
      const titles = [
        "Shipping Small Changes",
        "Reading Old Code",
        "Naming Things Twice",
        "Deleting With Care",
      ];
      // The rule a tool relies on, checked on every response: the page shows
      // a write's title exactly when it lists that write's hash.
      const versions = new Set([first.version]);
      const holdsWhatItLists = (served: Served): void => {
        versions.add(served.version);
        const shown = titles.filter((title) => served.html.includes(title));
        const listed = titles.filter(
          (title) => served.hashes?.[CARD] === sha256(card(title)),
        );
        expect(shown).toHaveLength(1);
        expect(listed).toEqual(shown);
      };
      const holds = (title: string) => (served: Served) =>
        served.hashes?.[CARD] === sha256(card(title));
      holdsWhatItLists(first);

      // One write. The dev server does not always see a write made in the
      // first moments after it starts (seen on macOS: no compile follows,
      // with or without this setting), so until it has shown that it sees
      // writes to this file, the same bytes are written again each second.
      await writeFile(join(root, CARD), card(titles[1]));
      const second = await pollPage(
        port,
        holdsWhatItLists,
        holds(titles[1]),
        () => writeFile(join(root, CARD), card(titles[1])),
      );
      expect(second.version).not.toBe(first.version);

      // Another change to the same page just before the write: the page's own
      // file, saved by someone else. Its compile changes the page's version
      // and must not be taken for the component's.
      await writeFile(
        join(root, "src/pages/index.html"),
        FILES["src/pages/index.html"].replace(
          "<h1>Books</h1>",
          "<h1>Shelf</h1>",
        ),
      );
      await writeFile(join(root, CARD), card(titles[2]));
      const third = await pollPage(port, holdsWhatItLists, holds(titles[2]));
      expect(third.html).toContain("<h1>Shelf</h1>");

      // Two writes of one file in a row, the second without waiting for the
      // first's compile: the first write's compile, if it is ever served, is
      // not the second's.
      await writeFile(join(root, CARD), card(titles[1]));
      await writeFile(join(root, CARD), card(titles[3]));
      const fourth = await pollPage(port, holdsWhatItLists, holds(titles[3]));
      expect(fourth.html).not.toContain(titles[1]);

      // Every compile the server went on to serve was checked, and a changed
      // version alone would have named none of them.
      expect(versions.size).toBeGreaterThanOrEqual(4);
    },
    120_000,
  );

  it("adds nothing but its attribute, and nothing when it is off", async () => {
    await createFixture();
    const offPort = await start([], {
      FIXTURE_SOURCE_HASHES: "0",
      FIXTURE_WORKERS: "0",
    });
    const off = await page(offPort);
    await stop();
    expect(off.html).not.toContain("data-bascik-source-hashes");
    const onPort = await start([], {
      FIXTURE_SOURCE_HASHES: "1",
      FIXTURE_WORKERS: "0",
    });
    const on = await page(onPort);
    expect(on.html.replace(/ data-bascik-source-hashes="[^"]*"/, "")).toBe(
      off.html,
    );
  }, 90_000);

  it("never records source hashes in --build or --server", async () => {
    await createFixture();
    const env = { FIXTURE_SOURCE_HASHES: "1" };
    const build = run(["--build"], { ...env, BASCIK_BUILD: "1" });
    const code = await new Promise<number | null>((done) =>
      build.once("exit", done),
    );
    expect(code, output).toBe(0);
    const built = await readFile(join(root, "dist/index.html"), "utf8");
    expect(built).toContain("Shipping Small Changes");
    expect(built).not.toContain("data-bascik-source-hashes");
    expect(built).not.toContain(sha256(FILES[CARD]));
    const port = await start(["--server"], { ...env, BASCIK_SERVER: "1" });
    expect((await page(port)).html).toBe(built);
  }, 90_000);
});
