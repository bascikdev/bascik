import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);

const CARD = `<article data-testid="book-card">
  <h2 data-bascik-slot="title">Untitled</h2>
  <div data-bascik-slot></div>
</article>
`;
const NOTE = `<aside data-testid="book-note">
  <script data-bascik-build>
export default () => "<small>Reviewed by Ada Reyes</small>";
  </script>
</aside>
`;
const INDEX = `<!doctype html>
<html lang="en">
  <head><title>Books</title></head>
  <body>
    <main>
      <book-card><p>Shipping Small Changes</p><span data-bascik-slot="title"><b>Ada Reyes</b></span></book-card>
      <script data-bascik-build>
export default () => '<ul><li>Reading Old Code</li></ul><book-card><em>Printed card</em></book-card>Plain text';
      </script>
      <script data-bascik-build-once>
export default () => "<section>Naming Things Twice</section>";
      </script>
      <script data-bascik-build>
export default () => "Text only";
      </script>
      <book-note></book-note>
    </main>
  </body>
</html>
`;
const CART = `<!doctype html>
<html lang="en">
  <head><title>Cart</title></head>
  <body>
    <main>
      <script data-bascik-server>
export default () => '<p>Your cart</p><book-card><i>Deleting With Care</i></book-card>';
      </script>
      <script data-bascik-stream>
export default async function* () { yield "<section>One</section>"; yield "<section>Two</section>"; }
      </script>
    </main>
  </body>
</html>
`;

const BOOK = `<!doctype html>
<html lang="en">
  <head><title>Book</title></head>
  <body>
    <main>
      <script data-bascik-routes>
export default () => [
  { params: { slug: "small-changes" }, data: { title: "Shipping Small Changes" } },
  { params: { slug: "old-code" }, data: { title: "Reading Old Code" } },
];
      </script>
      <script data-bascik-build>
export default () => "<h1>" + JSON.parse(process.env.BASCIK_ROUTE || "{}").data.title + "</h1>";
      </script>
    </main>
  </body>
</html>
`;

const FILES: Record<string, string> = {
  "bascik.config.mjs": `export default {
  originMarkers: process.env.FIXTURE_ORIGIN_MARKERS === "1",
  pipeline: { workers: process.env.FIXTURE_WORKERS === "1" },
  ...(process.env.FIXTURE_MINIFY === "1" ? { minify: { html: true } } : {}),
  generate: { sitemap: false, robots: false },
};
`,
  "src/components/book-card.html": CARD,
  "src/components/book-note.html": NOTE,
  "src/pages/index.html": INDEX,
  "src/pages/cart.html": CART,
  "src/pages/books/[slug].html": BOOK,
  // An author who typed the attribute: it must not pass as Bascik's.
  "src/pages/typed.html": `<!doctype html>
<html lang="en">
  <head><title>Typed</title></head>
  <body>
    <main>
      <book-card><p data-bascik-origin="build src/pages/typed.html:1">Typed by hand</p></book-card>
    </main>
  </body>
</html>
`,
};

/** The 1-based line of the first line of `text` that contains `needle`. */
const lineOf = (text: string, needle: string): number =>
  text.split("\n").findIndex((line) => line.includes(needle)) + 1;

let root = "";
let child: ChildProcess | undefined;
let output = "";

const createFixture = async (): Promise<void> => {
  root = await mkdtemp(join(tmpdir(), "bascik-origin-markers-"));
  for (const [path, content] of Object.entries(FILES)) {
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
    // Time to stop its build-script runners itself: a SIGKILL leaves them to
    // notice on their own that their stdin closed.
    setTimeout(() => {
      if (running.exitCode === null && running.signalCode === null)
        running.kill("SIGKILL");
    }, 15_000).unref();
  });
};

const build = async (env: Record<string, string>): Promise<void> => {
  const process = run(["--build"], { ...env, BASCIK_BUILD: "1" });
  const code = await new Promise<number | null>((done) =>
    process.once("exit", done),
  );
  child = undefined;
  expect(code, output).toBe(0);
};

/** The page once the server has compiled it (past the "Building site" placeholder). */
const page = async (port: number, path: string): Promise<string> => {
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
      if (html.includes("<main") && !html.includes("Building site"))
        return html;
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`server did not serve ${path}:\n${output}`);
};

/**
 * Every page of the fixture, once each is compiled, so that no build script
 * is still running when the server is stopped.
 */
const settle = async (port: number): Promise<void> => {
  for (const path of [
    "/",
    "/cart",
    "/typed",
    "/books/old-code",
    "/books/small-changes",
  ])
    await page(port, path);
};

/** Every file under `dir`, by its path from `dir`, with its bytes. */
const readTree = async (dir: string): Promise<Map<string, Buffer>> => {
  const files = new Map<string, Buffer>();
  if (!existsSync(dir)) return files;
  for (const entry of await readdir(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(dir, path), await readFile(path));
  }
  return files;
};

/** The origin on the first `<tag …>` start tag whose text after it begins with `text`. */
const originOf = (html: string, tag: string, text: string): string | null => {
  const re = new RegExp(`<${tag}(\\s[^>]*)?>\\s*${text}`);
  const match = re.exec(html);
  if (!match) throw new Error(`no <${tag}> before "${text}" in:\n${html}`);
  return /^ data-bascik-origin="([^"]*)"/.exec(match[1] ?? "")?.[1] ?? null;
};

afterEach(async () => {
  await stop();
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

const index = (line: string) => `src/pages/index.html:${lineOf(INDEX, line)}`;
const cart = (line: string) => `src/pages/cart.html:${lineOf(CART, line)}`;
const card = (line: string) =>
  `component src/components/book-card.html:${lineOf(CARD, line)}`;

describe("originMarkers on a real dev server", () => {
  it.each([
    ["0", "0"],
    ["1", "0"],
    ["0", "1"],
  ])(
    "marks what components, slots and every script kind produced, with workers=%s and minify.html=%s",
    async (workers, minify) => {
      await createFixture();
      const port = await freePort();
      run([], {
        BASCIK_SERVER_PORT: String(port),
        FIXTURE_ORIGIN_MARKERS: "1",
        FIXTURE_WORKERS: workers,
        FIXTURE_MINIFY: minify,
      });
      const html = await page(port, "/");
      // A component: each of its elements, at its line in the template
      // (its slot elements are replaced by what fills them).
      expect(originOf(html, "article", "<b")).toBe(card("<article"));
      expect(originOf(html, "article", "Untitled")).toBe(card("<article"));
      // Slot content written in the page: the slot it fills.
      expect(originOf(html, "p", "Shipping Small Changes")).toBe(
        "slot book-card",
      );
      expect(originOf(html, "b", "Ada Reyes")).toBe("slot book-card title");
      // Build script output: every element; text gets nothing.
      const built = `build ${index("<script data-bascik-build>")}`;
      expect(originOf(html, "ul", "<li")).toBe(built);
      expect(originOf(html, "li", "Reading Old Code")).toBe(built);
      // A component used in build output is the component's; what the
      // script put in its slot stays the script's.
      expect(originOf(html, "em", "Printed card")).toBe(built);
      expect(html).toContain("Plain text");
      expect(html).toContain("Text only");
      expect(originOf(html, "section", "Naming Things Twice")).toBe(
        `build-once ${index("<script data-bascik-build-once>")}`,
      );
      // A build script written in a component names the component's file.
      expect(originOf(html, "small", "Reviewed by Ada Reyes")).toBe(
        `build src/components/book-note.html:${lineOf(NOTE, "<script data-bascik-build>")}`,
      );
      expect(originOf(html, "aside", "")).toBe(
        `component src/components/book-note.html:1`,
      );
      // Elements written in the page itself carry none.
      expect(originOf(html, "main", "")).toBeNull();

      // An origin the author typed in slot content is not taken for one.
      expect(originOf(await page(port, "/typed"), "p", "Typed by hand")).toBe(
        "slot book-card",
      );

      // A dynamic route: its build script's output names the template; the
      // routes script prints no markup, so nothing names it.
      const book = await page(port, "/books/old-code");
      expect(originOf(book, "h1", "Reading Old Code")).toBe(
        `build src/pages/books/[slug].html:${lineOf(BOOK, "<script data-bascik-build>")}`,
      );

      // Server and stream scripts, rendered per request.
      const cartHtml = await page(port, "/cart");
      const server = `server ${cart("<script data-bascik-server>")}`;
      expect(originOf(cartHtml, "p", "Your cart")).toBe(server);
      expect(originOf(cartHtml, "i", "Deleting With Care")).toBe(server);
      expect(originOf(cartHtml, "article", "Untitled")).toBe(card("<article"));
      const stream = `stream ${cart("<script data-bascik-stream>")}`;
      expect(originOf(cartHtml, "section", "One")).toBe(stream);
      expect(originOf(cartHtml, "section", "Two")).toBe(stream);
      await settle(port);
    },
    90_000,
  );

  it("adds nothing but its attribute, and nothing when it is off", async () => {
    await createFixture();
    const port = await freePort();
    const pages = async (markers: string) => {
      run([], {
        BASCIK_SERVER_PORT: String(port),
        FIXTURE_ORIGIN_MARKERS: markers,
        FIXTURE_WORKERS: "0",
      });
      // Every page is compiled before either is read, and the live-reload
      // version, which counts the server's rebuilds and not the page, is left
      // out of the comparison.
      await settle(port);
      const served = [await page(port, "/"), await page(port, "/cart")].map(
        (html) =>
          html.replace(
            /data-bascik-live-reload-version="\d+"/,
            'data-bascik-live-reload-version="n"',
          ),
      );
      await stop();
      return served;
    };
    const off = await pages("0");
    for (const html of off) expect(html).not.toContain("data-bascik-origin");
    const on = await pages("1");
    expect(
      on.map((html) => html.replace(/ data-bascik-origin="[^"]*"/g, "")),
    ).toEqual(off);
  }, 90_000);
});

/** `dist/` and `.bascik/` of the fixture, by path from its root. */
const buildOutput = async (): Promise<Map<string, Buffer>> =>
  new Map(
    (
      await Promise.all(
        ["dist", ".bascik"].map(async (dir) =>
          [...(await readTree(join(root, dir)))].map(
            ([path, bytes]) => [`${dir}/${path}`, bytes] as const,
          ),
        ),
      )
    ).flat(),
  );

describe("originMarkers in production", () => {
  it.each(["0", "1"])(
    "adds zero bytes to bascik --build output, and none from bascik --server, with workers=%s",
    async (workers) => {
      await createFixture();
      const env = { FIXTURE_WORKERS: workers };
      // The same fixture path for both builds: instance ids hash it.
      await build({ ...env, FIXTURE_ORIGIN_MARKERS: "0" });
      const off = await buildOutput();
      await rm(join(root, "dist"), { recursive: true, force: true });
      await rm(join(root, ".bascik"), { recursive: true, force: true });
      // A dev server with markers on runs every build script first, so the
      // build below reads the script cache it left: markers must not be in it.
      const port = await freePort();
      run([], {
        ...env,
        BASCIK_SERVER_PORT: String(port),
        FIXTURE_ORIGIN_MARKERS: "1",
      });
      expect(await page(port, "/")).toContain("data-bascik-origin");
      expect(await page(port, "/books/old-code")).toContain(
        "data-bascik-origin",
      );
      await settle(port);
      await stop();
      await rm(join(root, "dist"), { recursive: true, force: true });
      await build({ ...env, FIXTURE_ORIGIN_MARKERS: "1" });
      const on = await buildOutput();
      expect(off.has("dist/index.html")).toBe(true);
      expect(off.has("dist/books/old-code.html")).toBe(true);
      expect([...on.keys()].sort()).toEqual([...off.keys()].sort());
      for (const [path, bytes] of off)
        expect(on.get(path)?.equals(bytes), path).toBe(true);
      const built = (await readFile(join(root, "dist/index.html"))).toString();
      expect(built).toContain("Reading Old Code");
      expect(built).not.toContain("data-bascik-origin");
      const route = (
        await readFile(join(root, "dist/books/old-code.html"))
      ).toString();
      expect(route).toContain("<h1>Reading Old Code</h1>");

      const serverPort = await freePort();
      run(["--server"], {
        ...env,
        FIXTURE_ORIGIN_MARKERS: "1",
        BASCIK_SERVER: "1",
        BASCIK_SERVER_PORT: String(serverPort),
      });
      const served = await page(serverPort, "/cart");
      expect(served).toContain("Your cart");
      expect(served).toContain("Deleting With Care");
      expect(served).not.toContain("data-bascik-origin");
    },
    180_000,
  );
});
