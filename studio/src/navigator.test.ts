import {
  cpSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { noteChange } from "./changes.ts";
import { loadCanvas, openPage } from "./canvas.ts";
import { liveKinds, pageTitle, pageTree, singular } from "./navigator.ts";
import { openProject } from "./project.ts";
import {
  BUILD_REREAD_MS,
  buildSite,
  builtFileOf,
  headingOf,
  HEADING_BYTES,
  instanceName,
  lastBuild,
  listRoutes,
  routeNames,
  urlOfBuiltFile,
} from "./routes.ts";
import { blockOrigin, scriptsIn, type OriginFacts } from "./origin.ts";
import { testProject } from "./test-project.ts";

afterEach(() => vi.unstubAllEnvs());

/** A made-up bookshop journal: pages, a post template, tag pages, a 404. */
const SHOP = {
  "src/pages/index.html": "<h1>Larkspur Books</h1>",
  "src/pages/about.html": "<h1>About</h1>",
  "src/pages/events.html":
    '<h1>Events</h1><script data-bascik-server>export default () => "";</script>',
  "src/pages/journal/index.html": "<h1>Journal</h1>",
  "src/pages/journal/[slug]/index.html": "<article></article>",
  "src/pages/journal/tags/[tag]/index.html": "<h1>Tag</h1>",
  "src/pages/shelves/fiction.html": "<h1>Fiction</h1>",
  "src/pages/404.html": "<h1>Not here</h1>",
  "content/posts/the-winter-list.md": "---\ntitle: The winter list\n---\n",
};

/** Write a made-up build's output folder with these page files. */
function built(root: string, folder: string, files: string[]): void {
  for (const file of files) {
    mkdirSync(join(root, folder, file, ".."), { recursive: true });
    writeFileSync(join(root, folder, file), "<html></html>");
  }
}

test("a built page is named by its first heading, else by its address", async () => {
  expect(headingOf("<h1 class=x>On <em>reading</em>\n aloud</h1>")).toBe(
    "On reading aloud",
  );
  expect(headingOf("<h1>Tea &amp; toast &#8212; &#x2019;24 &bogus;</h1>")).toBe(
    "Tea & toast \u2014 \u201924 &bogus;",
  );
  expect(headingOf("<h1>  </h1>")).toBeNull();
  expect(headingOf("<h2>Not a heading one</h2>")).toBeNull();
  expect(builtFileOf("/")).toBe("index.html");
  expect(builtFileOf("/journal/a/")).toBe("journal/a/index.html");
  expect(builtFileOf("/journal/a")).toBe("journal/a.html");
  for (const url of ["/", "/journal/a/", "/journal/a"]) {
    expect(urlOfBuiltFile(builtFileOf(url))).toBe(url);
  }

  const project = testProject(SHOP);
  built(project.root, "dist", ["journal/the-winter-list/index.html"]);
  const dir = join(project.root, "dist/journal");
  mkdirSync(join(dir, "reading-aloud"), { recursive: true });
  writeFileSync(
    join(dir, "reading-aloud/index.html"),
    "<header><h2>Larkspur Books</h2></header><h1>On reading aloud</h1>",
  );
  // A heading past the bytes read is not looked for: the address names it.
  mkdirSync(join(dir, "long-read"), { recursive: true });
  writeFileSync(
    join(dir, "long-read/index.html"),
    `<p>${"x".repeat(HEADING_BYTES)}</p><h1>Too far down</h1>`,
  );
  const names = await routeNames(project, [
    "/journal/reading-aloud/",
    "/journal/the-winter-list/",
    "/journal/long-read/",
    "/journal/gone/",
  ]);
  expect([...names]).toEqual([
    ["/journal/reading-aloud/", "On reading aloud"],
    ["/journal/the-winter-list/", "The winter list"],
    ["/journal/long-read/", "Long read"],
    ["/journal/gone/", "Gone"],
  ]);
  expect(
    (await listRoutes(project, "journal/[slug]/index.html")).routes[1],
  ).toEqual({ url: "/journal/reading-aloud/", name: "On reading aloud" });
});

test("a build's pages written one by one, deeper down, are listed within 2 s", async () => {
  const project = testProject(SHOP);
  built(project.root, "dist", ["journal/the-winter-list/index.html"]);
  const dist = join(project.root, "dist");
  const at = new Date(Date.now() - 60_000);
  utimesSync(dist, at, at);
  const slug = "journal/[slug]/index.html";
  expect((await listRoutes(project, slug)).total).toBe(1);
  // A page written into an existing folder: dist's own time stays.
  built(project.root, "dist", ["journal/reading-aloud/index.html"]);
  utimesSync(dist, at, at);
  expect((await listRoutes(project, slug)).total).toBe(1);
  const now = Date.now();
  const later = vi.spyOn(Date, "now").mockReturnValue(now + BUILD_REREAD_MS);
  try {
    expect((await listRoutes(project, slug)).total).toBe(2);
  } finally {
    later.mockRestore();
  }
});

test("the tree: Home first, a folder row where a folder has no page, plain names, error last", async () => {
  const project = testProject(SHOP);
  const tree = await pageTree(project);
  expect(
    tree.rows.map((row) => [row.name, row.kind, row.depth, row.route]),
  ).toEqual([
    ["Home", "home", 0, "/"],
    ["About", "page", 0, "/about"],
    ["Events", "page", 0, "/events"],
    ["Journal", "page", 0, "/journal/"],
    ["One page per tag", "template", 1, "/journal/tags/[tag]/"],
    ["Blog posts", "template", 1, "/journal/[slug]/"],
    ["Shelves", "folder", 0, "/shelves/"],
    ["Fiction", "page", 1, "/shelves/fiction"],
    ["Page not found", "error", 0, "/404"],
  ]);
  // /shelves/ has no page of its own: it gets a folder row, which opens
  // nothing. /journal/tags/ holds only its template, whose row stands for
  // it: no "Tags" row above "One page per tag".
  expect(tree.rows.find((row) => row.name === "Events")!.live).toEqual([
    "server",
  ]);
  const posts = tree.rows.find(
    (row) => row.kind === "template" && row.articles,
  );
  expect(posts).toMatchObject({
    routes: null,
    page: "journal/[slug]/index.html",
  });
  expect(tree.built).toBeNull();
});

test("route counts come from the newest build; the template's own pages only", async () => {
  const project = testProject({
    ...SHOP,
    "src/pages/journal/notes/index.html": "<h1>Notes</h1>",
  });
  built(project.root, "dist", [
    "index.html",
    "journal/index.html",
    "journal/the-winter-list/index.html",
    "journal/reading-aloud/index.html",
    "journal/tags/poetry/index.html",
    "journal/notes/index.html",
  ]);
  const tree = await pageTree(project);
  expect(tree.built).toMatchObject({ from: "site", folder: "dist" });
  const counts = Object.fromEntries(
    tree.rows
      .filter((row) => row.kind === "template")
      .map((row) => [row.page, row.routes]),
  );
  // journal/notes/index.html is a static page's output, not a post.
  expect(counts).toEqual({
    "journal/tags/[tag]/index.html": 1,
    "journal/[slug]/index.html": 2,
  });
  const routes = await listRoutes(project, "journal/[slug]/index.html");
  expect(routes.routes).toEqual([
    { url: "/journal/reading-aloud/", name: "Reading aloud" },
    { url: "/journal/the-winter-list/", name: "The winter list" },
  ]);
  // The studio's own build, written later, wins.
  built(project.root, ".bascik/studio/build", [
    "journal/only-in-studio-build/index.html",
  ]);
  const later = new Date(Date.now() + 5000);
  utimesSync(join(project.root, ".bascik/studio/build"), later, later);
  const again = await listRoutes(project, "journal/[slug]/index.html");
  expect(again.built).toMatchObject({ from: "studio" });
  expect(again.routes.map((route) => route.url)).toEqual([
    "/journal/only-in-studio-build/",
  ]);
});

test("routes page 50 at a time: 0, 1 and 1000 posts", async () => {
  const project = testProject(SHOP);
  await expect(
    listRoutes(project, "journal/[slug]/index.html"),
  ).resolves.toMatchObject({ built: null, total: 0, routes: [] });
  built(project.root, "dist", ["journal/one/index.html"]);
  expect((await listRoutes(project, "journal/[slug]/index.html")).total).toBe(
    1,
  );
  const many = Array.from(
    { length: 1000 },
    (_, i) => `journal/post-${String(i).padStart(4, "0")}/index.html`,
  );
  built(project.root, "dist", many);
  const later = new Date(Date.now() + 10_000);
  utimesSync(join(project.root, "dist"), later, later);
  const first = await listRoutes(project, "journal/[slug]/index.html");
  expect(first.total).toBe(1001);
  expect(first.routes).toHaveLength(50);
  const last = await listRoutes(project, "journal/[slug]/index.html", 1000);
  expect(last.routes.map((route) => route.url)).toEqual([
    "/journal/post-0999/",
  ]);
  await expect(
    listRoutes(project, "journal/[slug]/index.html", 0, 51),
  ).rejects.toThrow(/from 1 to 50/);
  await expect(listRoutes(project, "about.html")).rejects.toThrow(
    /not one of this site's dynamic routes/,
  );
});

test("paging and a folder: the tree in parts", async () => {
  const project = testProject(SHOP);
  const part = await pageTree(project, { offset: 2, limit: 2 });
  expect(part.total).toBe(9);
  expect(part.rows.map((row) => row.name)).toEqual(["Events", "Journal"]);
  const journal = await pageTree(project, { folder: "/journal/" });
  expect(journal.rows.map((row) => row.name)).toEqual([
    "Journal",
    "One page per tag",
    "Blog posts",
  ]);
  expect(
    (await pageTree(project, { find: "FICTION" })).rows.map((row) => row.page),
  ).toEqual(["shelves/fiction.html"]);
  expect(
    (await pageTree(project, { find: "[slug]" })).rows.map((row) => row.name),
  ).toEqual(["Blog posts"]);
  await expect(pageTree(project, { folder: "journal" })).rejects.toThrow(
    /starting and ending with \//,
  );
  await expect(pageTree(project, { limit: 501 })).rejects.toThrow(
    /from 1 to 500/,
  );
});

test("a page on the canvas and a page an agent just changed are marked", async () => {
  const project = testProject(SHOP);
  await loadCanvas(project);
  await openPage(project, "about.html");
  await noteChange(project, [join(project.pagesDir, "events.html")]);
  const rows = (await pageTree(project)).rows;
  const row = (name: string) => rows.find((each) => each.name === name)!;
  expect(row("Home")).toMatchObject({ onCanvas: true, changed: false });
  expect(row("About")).toMatchObject({ onCanvas: true });
  expect(row("Events")).toMatchObject({ changed: true });
});

test("a change to pages with no frame opens the first of them, once", async () => {
  const project = testProject(SHOP);
  await loadCanvas(project);
  await noteChange(project, [
    join(project.pagesDir, "events.html"),
    join(project.pagesDir, "about.html"),
  ]);
  expect((await loadCanvas(project)).map((frame) => frame.page)).toEqual([
    "index.html",
    "about.html",
  ]);
});

test("a folder's singular comes only from the fixed map; any other word has none", () => {
  const known: Record<string, string> = {
    articles: "article",
    authors: "author",
    books: "book",
    categories: "category",
    classes: "class",
    collections: "collection",
    courses: "course",
    episodes: "episode",
    events: "event",
    guides: "guide",
    items: "item",
    lessons: "lesson",
    locations: "location",
    menus: "menu",
    people: "person",
    posts: "post",
    products: "product",
    projects: "project",
    recipes: "recipe",
    services: "service",
    stories: "story",
    tags: "tag",
    topics: "topic",
  };
  for (const [word, one] of Object.entries(known)) {
    expect(singular(word), word).toBe(one);
    expect(pageTitle(`${word}/[slug].html`, null), word).toBe(
      `One page per ${one}`,
    );
  }
  // Every word the inspector found made wrong (rounds 2 and 3), and other
  // plurals and non-plurals: "Pages in <folder>", never a guess.
  for (const word of [
    "branches",
    "boxes",
    "watches",
    "addresses",
    "glasses",
    "sunglasses",
    "heroes",
    "series",
    "species",
    "atlas",
    "canvas",
    "lens",
    "kudos",
    "pants",
    "trousers",
    "shorts",
    "leggings",
    "goods",
    "diabetes",
    "news",
    "physics",
    "cookies",
    "movies",
    "press",
    "shop",
    "team",
  ]) {
    expect(singular(word), word).toBeNull();
    expect(pageTitle(`${word}/[slug].html`, null), word).toBe(
      `Pages in ${word.charAt(0).toUpperCase()}${word.slice(1)}`,
    );
  }
});

test("plain names: articles' template, other templates, the root's", () => {
  expect(pageTitle("blog/[slug]/index.html", "blog/[slug]/index.html")).toBe(
    "Blog posts",
  );
  expect(pageTitle("[slug].html", "[slug].html")).toBe("Blog posts");
  expect(
    pageTitle("journal/[slug]/index.html", "journal/[slug]/index.html"),
  ).toBe("Blog posts");
  // A plural folder says what each page is; another folder does not.
  expect(pageTitle("tags/[tag]/index.html", null)).toBe("One page per tag");
  expect(pageTitle("categories/[c].html", null)).toBe("One page per category");
  expect(pageTitle("book-authors/[a].html", null)).toBe(
    "Pages in Book authors",
  );
  expect(pageTitle("blog/[slug]/index.html", null)).toBe("Pages in Blog");
  expect(pageTitle("news/[slug].html", null)).toBe("Pages in News");
  expect(pageTitle("press/[slug].html", null)).toBe("Pages in Press");
  expect(pageTitle("campus/[slug].html", null)).toBe("Pages in Campus");
  expect(pageTitle("classes/[slug].html", null)).toBe("One page per class");
  expect(pageTitle("heroes/[slug].html", null)).toBe("Pages in Heroes");
  expect(pageTitle("shop/[...path].html", null)).toBe("Pages in Shop");
  expect(pageTitle("shop/[id]/reviews/[n].html", null)).toBe("Pages in Shop");
  expect(pageTitle("[id].html", null)).toBe("One page per item");
  // Never a dynamic part's own name, a developer's word, in Simple.
  for (const page of [
    "blog/[slug]/index.html",
    "shop/[id].html",
    "[...path].html",
    // The word comes from the folder, never the dynamic part.
    "topics/[tag]/index.html",
  ]) {
    expect(pageTitle(page, null)).not.toMatch(
      /slug|\bid\b|path|\btag\b|param/i,
    );
  }
  expect(pageTitle("500.html", null)).toBe("Server error");
  expect(pageTitle("about-us.html", null)).toBe("About us");
  expect(liveKinds('<script data-bascik-stream type="module">')).toEqual([
    "stream",
  ]);
  expect(instanceName("/journal/the-winter-list/")).toBe("The winter list");
  expect(urlOfBuiltFile("index.html")).toBe("/");
  expect(urlOfBuiltFile("a/index.html")).toBe("/a/");
  expect(urlOfBuiltFile("a.html")).toBe("/a");
});

const facts = (over: Partial<OriginFacts>): OriginFacts => ({
  file: "src/pages/about.html",
  line: 4,
  tag: "p",
  source: "<p>Hello</p>",
  kind: "page",
  component: null,
  usedOn: () => 0,
  page: "about.html",
  articles: false,
  routes: null,
  ...over,
});

test("what made a block: each rule, plain and advanced", () => {
  expect(blockOrigin(facts({}))).toMatchObject({
    plain: "Written on this page.",
    pages: 1,
  });
  expect(
    blockOrigin(
      facts({
        tag: "site-header",
        component: {
          name: "site-header",
          file: "src/components/site-header/site-header.html",
        },
        usedOn: () => 7,
      }),
    ),
  ).toMatchObject({
    kind: "component",
    plain:
      "A reusable block, used on 7 pages. Change it once and every one changes.",
    file: "src/components/site-header/site-header.html",
  });
  expect(
    blockOrigin(
      facts({
        file: "src/components/book-card/book-card.html",
        kind: "component",
        page: null,
        usedOn: (name) => (name === "book-card" ? 3 : 0),
      }),
    ),
  ).toMatchObject({
    plain: "Part of the book card block, used on 3 pages.",
    pages: 3,
  });
  expect(
    blockOrigin(
      facts({
        file: "src/pages/blog/[slug]/index.html",
        page: "blog/[slug]/index.html",
        articles: true,
        routes: 12,
      }),
    ),
  ).toMatchObject({
    pages: 12,
    kind: "template",
    plain:
      "Part of the layout every blog post uses. Each post's words come from Articles when the site builds.",
  });
  expect(
    blockOrigin(
      facts({
        file: "src/pages/tags/[tag].html",
        page: "tags/[tag].html",
        routes: 5,
      }),
    ).advanced,
  ).toBe(
    "Template src/pages/tags/[tag].html (/tags/[tag]) at line 4: a change reaches all 5 pages.",
  );
  const live = blockOrigin(
    facts({
      source:
        "<section>\n  <script data-bascik-server>x</script>\n  <script data-bascik-build-once>y</script>\n</section>",
    }),
  );
  expect(live).toMatchObject({
    kind: "server",
    plain:
      "Some of it is made fresh for each visitor; some is made once and shared wherever it is used.",
    scripts: [
      { kind: "server", line: 5 },
      { kind: "build-once", line: 6 },
    ],
  });
  // In a template, the layout comes first, then what its scripts make.
  expect(
    blockOrigin(
      facts({
        file: "src/pages/blog/[slug]/index.html",
        page: "blog/[slug]/index.html",
        articles: true,
        source: "<article><script data-bascik-build>x</script></article>",
      }),
    ).plain,
  ).toBe(
    "Part of the layout every blog post uses. Some of it is filled in when the site builds.",
  );
  expect(scriptsIn('<script data-bascik-buildish="x">', 1)).toEqual([]);
});

test(
  "build_site builds into the studio's own folder, never the site's dist",
  { timeout: 120_000 },
  async () => {
    const project = testProject({
      "src/pages/index.html":
        "<!doctype html><html lang=en><head><title>Home</title></head><body><h1>Home</h1></body></html>",
      "src/pages/journal/[slug]/index.html": `<!doctype html><html lang=en><head><title>Post</title></head><body><h1>Post</h1><script data-bascik-routes>export default () => [{ params: { slug: "the-winter-list" } }, { params: { slug: "reading-aloud" } }];</script></body></html>`,
    });
    const result = await buildSite(project);
    expect(result.output).not.toContain("Error");
    expect(result.ok).toBe(true);
    const build = await lastBuild(project);
    expect(build).toMatchObject({ from: "studio" });
    expect(build!.urls).toContain("/journal/the-winter-list/");
    expect((await listRoutes(project, "journal/[slug]/index.html")).total).toBe(
      2,
    );
  },
);

test(
  "build_site builds the starter site with no site address set",
  { timeout: 120_000 },
  async () => {
    vi.stubEnv("BASCIK_SITE_URL", undefined);
    // Beside a copy of the shared components its config names and the
    // packages both import.
    const { root } = testProject();
    const examples = join(import.meta.dirname, "..", "..", "examples");
    cpSync(join(examples, "starter-site"), root, { recursive: true });
    cpSync(join(examples, "components"), join(root, "..", "components"), {
      recursive: true,
    });
    symlinkSync(
      join(import.meta.dirname, "..", "..", "node_modules"),
      join(root, "..", "node_modules"),
    );
    const config = readFileSync(join(root, "bascik.config.ts"), "utf8");
    const result = await buildSite(openProject(root));
    expect(result.ok, result.output).toBe(true);
    expect(readFileSync(join(root, "bascik.config.ts"), "utf8")).toBe(config);
  },
);

test.each([
  ["none", {}, "http://localhost:8080"],
  ["one in .env", { file: "https://books.example" }, "https://books.example"],
  [
    "one in the environment",
    { environment: "https://shop.example", file: "https://books.example" },
    "https://shop.example",
  ],
  [
    "one in the site's config",
    { config: "https://mine.example" },
    "https://mine.example",
  ],
  ["a blank one", { environment: "" }, "http://localhost:8080"],
])(
  "build_site with %s set gives the site's scripts the right address",
  { timeout: 120_000 },
  async (
    _name,
    set: { environment?: string; file?: string; config?: string },
    expected,
  ) => {
    vi.stubEnv("BASCIK_SITE_URL", set.environment);
    const project = testProject({
      "bascik.config.ts": `${set.config ? `process.env.BASCIK_SITE_URL ||= "${set.config}";` : ""}
export default { pipeline: { exec: [{ script: "scripts/address.ts", phase: "post" }] } };`,
      "scripts/address.ts": `import { writeFileSync } from "node:fs";
writeFileSync("script-saw.txt", process.env.BASCIK_SITE_URL ?? "");`,
      "src/pages/index.html":
        "<!doctype html><html lang=en><head><title>Home</title></head><body><h1>Home</h1></body></html>",
      ...(set.file ? { ".env": `BASCIK_SITE_URL=${set.file}\n` } : {}),
    });
    const result = await buildSite(project);
    expect(result.ok, result.output).toBe(true);
    expect(readFileSync(join(project.root, "script-saw.txt"), "utf8")).toBe(
      expected,
    );
  },
);
