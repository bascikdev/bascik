/**
 * `pages.excludeFromBuild` through the real CLI: `bascik --build` (serial and
 * with page workers), `--only`, `--target`, `bascik --server`, `--check`, and
 * the dev server.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Each test starts real CLI processes. */
const TIMEOUT_MS = 90_000;
const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);

const page = (title: string, body = "") =>
  `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const template = (slugs: string[]) =>
  page(
    "Book",
    // codeql[js/bad-code-sanitization] A test page made of this file's own slugs; nothing from outside reaches it.
    `<script data-bascik-routes>export default () => ${JSON.stringify(slugs.map((slug) => ({ params: { slug } })))};</script>`,
  );
const serverPage = (title: string) =>
  page(
    title,
    `<script data-bascik-server>export default () => "<p>live</p>";</script>`,
  );

const config = (options: Record<string, unknown> = {}) =>
  `export default ${JSON.stringify({
    pages: { excludeFromBuild: ["drafts/**", "books/unreleased.html"] },
    assets: { inlineStyles: true },
    generate: { manifest: true },
    pipeline: { exec: [{ script: "scripts/list.ts", phase: "post" }] },
    ...options,
  })};\n`;

const FILES: Record<string, string> = {
  "package.json": '{ "type": "module" }',
  "bascik.config.mjs": config(),
  // What a feed or llms.txt script does: list the pages of the finished output.
  "scripts/list.ts": `import { readdir, writeFile } from "node:fs/promises";
const out = process.env.BASCIK_OUT_DIR ?? "";
const files = (await readdir(out, { recursive: true })).filter((file) => file.endsWith(".html"));
await writeFile(out + "/llms.txt", files.map((file) => file.replaceAll("\\\\", "/")).sort().join("\\n"));
`,
  "src/pages/index.html": page("Books"),
  "src/pages/stock.html": serverPage("Stock"),
  "src/pages/books/[slug].html": template(["dune", "unreleased"]),
  "src/pages/site.css": ".site{color:navy}",
  "src/pages/drafts/index.html": page("Draft home", "<draft-note />"),
  "src/pages/drafts/live.html": serverPage("Draft stock"),
  "src/pages/drafts/[slug].html": template(["emma"]),
  "src/pages/drafts/cover.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>',
  "src/pages/drafts/draft.css": ".draft-only{color:red}",
  "src/components/draft-note.html": "<aside>Not ready</aside>",
  // An adapter that keeps the site graph it was given.
  "node_modules/graph-adapter/package.json":
    '{ "name": "graph-adapter", "type": "module", "exports": "./index.js" }',
  "node_modules/graph-adapter/index.js": `import { writeFile } from "node:fs/promises";
import { join } from "node:path";
export default {
  name: "graph",
  async build({ graph, outDir }) {
    const workerPath = join(outDir, "graph.json");
    await writeFile(workerPath, JSON.stringify(graph));
    return { publicDir: outDir, workerPath, bundleBytes: 1, notes: [] };
  },
};
`,
};
const PUBLISHED = ["books/dune.html", "index.html", "stock.html"];

let root = "";
const children = new Set<ChildProcess>();

const write = async (files: Record<string, string>): Promise<void> => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};
const project = async (files: Record<string, string> = {}): Promise<void> => {
  root = await mkdtemp(join(tmpdir(), "bascik-build-exclusions-"));
  await write({ ...FILES, ...files });
};

const start = (args: string[]) => {
  const child = spawn(process.execPath, [PKG_ENTRY, ...args], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      BASCIK_ENABLE_TLS: "false",
      BASCIK_PIN_SERVER_URL: "0",
      BASCIK_SITE_URL: "https://books.example",
      NO_COLOR: "1",
      VITEST: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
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

const bascik = async (...args: string[]) => {
  const run = start(args);
  return { code: await exited(run.child), output: run.output };
};

const outputFiles = async (dir = "dist"): Promise<string[]> =>
  (await readdir(join(root, dir), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(join(root, dir).length + 1)
        .replaceAll("\\", "/"),
    )
    .sort();
const outputPages = async () =>
  (await outputFiles()).filter((file) => file.endsWith(".html"));

const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
};

/** Starts a server and gives a function that fetches a path's status and text. */
const serve = async (...args: string[]) => {
  const port = await freePort();
  const run = start([...args, "--port", String(port)]);
  const get = async (path: string) => {
    const response = await fetch(`http://localhost:${port}${path}`);
    return { status: response.status, text: await response.text() };
  };
  for (const deadline = Date.now() + 45_000; Date.now() < deadline;) {
    if (run.child.exitCode !== null)
      throw new Error(`server exited:\n${run.output}`);
    const home = await get("/").catch(() => undefined);
    if (home?.status === 200 && home.text.includes("<h1>Books</h1>"))
      return get;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`server not ready:\n${run.output}`);
};

afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = exited(child);
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 5000);
      await closed;
      clearTimeout(force);
    }
  }
  children.clear();
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 });
  root = "";
});

describe("pages.excludeFromBuild", { timeout: TIMEOUT_MS }, () => {
  it.each([false, 2])(
    "keeps the pages out of everything a build writes (pipeline.workers: %s)",
    async (workers) => {
      await project({
        "bascik.config.mjs": config({
          pipeline: {
            workers,
            exec: [{ script: "scripts/list.ts", phase: "post" }],
          },
        }),
      });
      const build = await bascik("--build");
      expect(build.code, build.output).toBe(0);
      // Two draft pages and the draft template, and one generated page.
      expect(build.output).toContain(
        "left out of the build: 4 pages (pages.excludeFromBuild)",
      );
      expect(build.output).not.toContain("matches nothing");
      expect(await outputPages()).toEqual(PUBLISHED);
      // Every file of the output and of the private folder beside it
      // (manifest, server scripts, ownership): none is a draft or names one.
      const files = [
        ...(await outputFiles()).map((file) => `dist/${file}`),
        ...(await outputFiles(".bascik/dist")).map(
          (file) => `.bascik/dist/${file}`,
        ),
      ];
      expect(files).toContain(".bascik/dist/server-scripts.json");
      for (const file of files) {
        expect(file).not.toMatch(/draft|unreleased/);
        expect(await readFile(join(root, file), "utf8"), file).not.toMatch(
          /drafts\/|draft-only|unreleased\.html|Draft stock/,
        );
      }
      const sitemap = await readFile(join(root, "dist/sitemap.xml"), "utf8");
      expect(sitemap).toContain("https://books.example/books/dune");
      expect(sitemap).not.toMatch(/draft|unreleased/);
      expect(await readFile(join(root, "dist/llms.txt"), "utf8")).toBe(
        PUBLISHED.join("\n"),
      );
    },
  );

  it("answers 404 for them under bascik --server", async () => {
    await project();
    const build = await bascik("--build");
    expect(build.code, build.output).toBe(0);
    const get = await serve("--server");
    expect((await get("/stock")).text).toContain("<p>live</p>");
    for (const path of [
      "/drafts/",
      "/drafts/live",
      "/drafts/emma",
      "/drafts/cover.svg",
      "/books/unreleased",
    ])
      expect((await get(path)).status, path).toBe(404);
  });

  it("gives a hosting adapter a site graph without them", async () => {
    await project();
    const build = await bascik("--build", "--target", "graph-adapter");
    expect(build.code, build.output).toBe(0);
    const graphFile = (
      await readdir(join(root, "dist"), { recursive: true })
    ).find((file) => file.endsWith("graph.json"));
    const graph = await readFile(join(root, "dist", graphFile ?? ""), "utf8");
    expect(Object.keys(JSON.parse(graph).pages)).toEqual(["/stock"]);
    expect(graph).not.toMatch(/drafts|unreleased/);
  });

  it("serves them in dev, where an edit still reloads", async () => {
    await project();
    const get = await serve();
    expect((await get("/drafts/")).text).toContain("Draft home");
    expect((await get("/drafts/live")).text).toContain("<p>live</p>");
    expect((await get("/drafts/emma")).status).toBe(200);
    expect((await get("/drafts/cover.svg")).status).toBe(200);
    expect((await get("/books/unreleased")).status).toBe(200);
    await write({ "src/pages/drafts/index.html": page("Second draft") });
    await expect
      .poll(async () => (await get("/drafts/")).text, { timeout: 20_000 })
      .toContain("Second draft");
  });

  it("says why --only cannot build one, and leaves them out of a wider --only", async () => {
    await project();
    const full = await bascik("--build");
    expect(full.code, full.output).toBe(0);
    const only = await bascik("--build", "--only", "drafts/index.html");
    expect(only.code).toBe(1);
    expect(only.output).toContain(
      "A build leaves out the pages pages.excludeFromBuild names.",
    );
    const wider = await bascik("--build", "--only", "**");
    expect(wider.code, wider.output).toBe(0);
    expect(await outputPages()).toEqual(PUBLISHED);
  });

  it("removes a generated page's earlier copy when --only rebuilds its template", async () => {
    await project({ "bascik.config.mjs": config({ pages: {} }) });
    expect((await bascik("--build")).code).toBe(0);
    expect(await outputPages()).toContain("books/unreleased.html");
    await write({
      "bascik.config.mjs": config({
        pages: { excludeFromBuild: ["books/unreleased.html", "books/dune"] },
      }),
    });
    // "books/dune" is no file: only a full build knows every generated page, so --only does not judge it.
    const build = await bascik("--build", "--only", "books/**");
    expect(build.code, build.output).toBe(0);
    expect(build.output).not.toContain("matches nothing");
    const pages = await outputPages();
    expect(pages).toContain("books/dune.html");
    expect(pages).not.toContain("books/unreleased.html");
  });

  it("removes the earlier copy when it was the only page its template generates", async () => {
    await project({
      "bascik.config.mjs": config({ pages: {} }),
      "src/pages/books/[slug].html": template(["emma"]),
    });
    expect((await bascik("--build")).code).toBe(0);
    expect(await outputPages()).toContain("books/emma.html");
    await write({
      "bascik.config.mjs": config({
        pages: { excludeFromBuild: ["books/emma.html"] },
      }),
    });
    const build = await bascik("--build", "--only", "books/**");
    expect(build.code, build.output).toBe(0);
    expect(await outputPages()).not.toContain("books/emma.html");
  });

  it("names the earlier copies --only leaves in the output, and a full build removes them", async () => {
    await project({ "bascik.config.mjs": config({ pages: {} }) });
    expect((await bascik("--build")).code).toBe(0);
    await write({
      "bascik.config.mjs": config({
        pages: {
          excludeFromBuild: ["drafts/**", "books/[slug].html"],
        },
      }),
    });
    const only = await bascik("--build", "--quiet", "--only", "index.html");
    expect(only.code, only.output).toBe(0);
    // The books are known only as what their left-out template generated.
    const copies = [
      "books/dune.html",
      "books/unreleased.html",
      "drafts/cover.svg",
      "drafts/emma.html",
      "drafts/index.html",
      "drafts/live.html",
    ];
    expect(only.output).toContain(
      `"dist" still holds files from an earlier build that pages.excludeFromBuild leaves out: ${copies.slice(0, 5).join(", ")} and 1 more. `,
    );
    expect(only.output).toContain("Run a full build (bascik --build)");
    expect(await outputFiles()).toEqual(expect.arrayContaining(copies));

    const full = await bascik("--build");
    expect(full.code, full.output).toBe(0);
    expect(full.output).not.toContain("still holds");
    for (const file of await outputFiles()) expect(copies).not.toContain(file);
    const clean = await bascik("--build", "--only", "index.html");
    expect(clean.code, clean.output).toBe(0);
    expect(clean.output).not.toContain("still holds");
  });

  it.each([[["--quiet"]], [["--log-level", "warn"]]])(
    "warns about a misspelled folder with %s, which publishes the draft",
    async (flags) => {
      await project({
        "bascik.config.mjs": config({
          pages: { excludeFromBuild: ["draft/**", "about-uss.html"] },
        }),
      });
      const build = await bascik("--build", ...flags);
      expect(build.code, build.output).toBe(0);
      expect(await outputPages()).toContain("drafts/index.html");
      for (const entry of ["draft/**", "about-uss.html"])
        expect(build.output).toContain(
          `[bascik] warning: pages.excludeFromBuild "${entry}" matches nothing`,
        );
    },
  );

  it("does not warn about a folder whose only file is a README", async () => {
    await project({
      "bascik.config.mjs": config({
        pages: { excludeFromBuild: ["later/**"] },
      }),
      "src/pages/later/README.md": "# Later",
    });
    const build = await bascik("--build");
    expect(build.code, build.output).toBe(0);
    expect(build.output).not.toContain("pages.excludeFromBuild");
    expect(await outputFiles()).not.toContain("later/README.md");
  });

  it("warns about every entry that matches nothing, and no other", async () => {
    await project({
      "bascik.config.mjs": config({
        pages: {
          excludeFromBuild: [
            "draft",
            ".",
            // The folder is "drafts": macOS and Windows would find it on disk.
            "Drafts",
            "later/**",
            // Each of these matches: a page, an image, a generated page.
            "drafts/index.html",
            "drafts/cover.svg",
            "books/unreleased.html",
            "**/*.css",
          ],
        },
      }),
    });
    const build = await bascik("--build");
    expect(build.code, build.output).toBe(0);
    const unmatched = [
      ...build.output.matchAll(
        /pages\.excludeFromBuild "([^"]+)" matches nothing/g,
      ),
    ].map((match) => match[1]);
    expect(unmatched).toEqual(["draft", ".", "Drafts", "later/**"]);
  });

  it("says a linked stylesheet is left out, not inlined", async () => {
    await project({
      "src/pages/index.html": page("Books").replace(
        "</head>",
        '<link rel="stylesheet" href="/drafts/draft.css"></head>',
      ),
    });
    for (const command of ["--build", "--check"]) {
      const { output } = await bascik(command);
      expect(output, command).toContain(
        "pages.excludeFromBuild leaves out of the build",
      );
      expect(output, command).not.toContain("Remove the <link>");
    }
  });

  it("builds a site whose every page is left out", async () => {
    await project({
      "bascik.config.mjs": config({ pages: { excludeFromBuild: ["**"] } }),
    });
    const build = await bascik("--build");
    expect(build.code, build.output).toBe(0);
    expect(await outputPages()).toEqual([]);
  });

  it("is still checked by bascik --check, which counts the components it uses", async () => {
    await project();
    await write({
      "src/pages/drafts/index.html": page(
        "Draft home",
        "<draft-note /><mis-spelled />",
      ),
    });
    const check = await bascik("--check");
    expect(check.output).toContain("mis-spelled");
    expect(check.output).not.toContain("draft-note");
  });
});
