import { describe, expect, it } from "vitest";
import { join } from "node:path";
import {
  buildRouteGraph,
  ROUTE_GRAPH_VERSION,
  type RouteGraphInput,
} from "./route-graph.ts";
import {
  templateRoutesFromError,
  templateRoutesFromResult,
  type TemplateRoutes,
} from "./template-routes.ts";

const root = process.cwd();
const page = (rel: string) => join(root, "src/pages", rel);
const component = (rel: string) => join(root, "src/components", rel);

const input = (overrides: Partial<RouteGraphInput> = {}): RouteGraphInput => ({
  projectRoot: root,
  base: "/",
  pages: [],
  components: [],
  templateRoutes: () => ({ status: "pending" }),
  apiRoutes: [],
  exec: [],
  errors: [],
  ...overrides,
});

const BOOK_COMPONENTS: RouteGraphInput["components"] = [
  {
    tag: "book-shelf",
    path: component("book-shelf.html"),
    html: "<section><book-card></book-card><book-card /></section>",
  },
  {
    tag: "book-card",
    path: component("book-card.html"),
    html: "<article><star-rating /></article>",
  },
  { tag: "star-rating", path: component("star-rating.html"), html: "<span>" },
  { tag: "author-note", path: component("author-note.html"), html: "<aside>" },
];

describe("buildRouteGraph", () => {
  it("lists a static page with its URL and the components it uses through others", () => {
    const graph = buildRouteGraph(
      input({
        pages: [
          { path: page("index.html"), html: "<main><book-shelf /></main>" },
        ],
        components: BOOK_COMPONENTS,
      }),
    );
    expect(graph.version).toBe(ROUTE_GRAPH_VERSION);
    expect(graph.pages).toEqual([
      {
        file: "src/pages/index.html",
        route: "/",
        dynamic: false,
        components: ["book-card", "book-shelf", "star-rating"],
        error: null,
      },
    ]);
    expect(graph.components).toEqual([
      { tag: "author-note", file: "src/components/author-note.html", uses: [] },
      {
        tag: "book-card",
        file: "src/components/book-card.html",
        uses: ["star-rating"],
      },
      {
        tag: "book-shelf",
        file: "src/components/book-shelf.html",
        uses: ["book-card"],
      },
      { tag: "star-rating", file: "src/components/star-rating.html", uses: [] },
    ]);
  });

  it("does not count a tag in a comment, a script, or a preserved subtree", () => {
    const graph = buildRouteGraph(
      input({
        pages: [
          {
            path: page("about.html"),
            html: `<!-- <book-card /> --><script>const t = "<star-rating>";</script>
<div data-bascik-preserve><book-shelf /></div><author-note />`,
          },
        ],
        components: BOOK_COMPONENTS,
      }),
    );
    expect(graph.pages[0].components).toEqual(["author-note"]);
  });

  it("counts a component whose name has no hyphen", () => {
    const graph = buildRouteGraph(
      input({
        pages: [{ path: page("index.html"), html: "<card></card>" }],
        components: [{ tag: "card", path: component("card.html"), html: "" }],
      }),
    );
    expect(graph.pages[0].components).toEqual(["card"]);
  });

  it("stops at a component cycle instead of looping", () => {
    const graph = buildRouteGraph(
      input({
        pages: [{ path: page("index.html"), html: "<a-one />" }],
        components: [
          { tag: "a-one", path: component("a-one.html"), html: "<a-two />" },
          { tag: "a-two", path: component("a-two.html"), html: "<a-one />" },
        ],
      }),
    );
    expect(graph.pages[0].components).toEqual(["a-one", "a-two"]);
  });

  it("lists each page a template generates, in the routes script's order, with its params", () => {
    const template = page("authors/[slug].html");
    const graph = buildRouteGraph(
      input({
        pages: [{ path: template, html: "<book-card />" }],
        components: BOOK_COMPONENTS,
        templateRoutes: (path) => {
          expect(path).toBe(template);
          return {
            status: "ok",
            routes: [
              { slug: "ada-reyes" },
              { slug: "ben-okafor" },
              { slug: 7 },
            ],
            rejected: ['Route item at index 3 has empty param "slug"'],
          };
        },
      }),
    );
    expect(graph.pages).toEqual([
      {
        file: "src/pages/authors/[slug].html",
        route: "/authors/[slug]",
        dynamic: true,
        components: ["book-card", "star-rating"],
        error: null,
        params: ["slug"],
        status: "ok",
        instances: [
          { url: "/authors/ada-reyes", params: { slug: "ada-reyes" } },
          { url: "/authors/ben-okafor", params: { slug: "ben-okafor" } },
          { url: "/authors/7", params: { slug: 7 } },
        ],
        rejected: ['Route item at index 3 has empty param "slug"'],
      },
    ]);
  });

  it("puts every URL under base", () => {
    const graph = buildRouteGraph(
      input({
        base: "/shop/",
        pages: [
          { path: page("index.html"), html: "" },
          { path: page("[genre]/index.html"), html: "" },
        ],
        templateRoutes: () => ({
          status: "ok",
          routes: [{ genre: "poetry" }],
          rejected: [],
        }),
      }),
    );
    expect(graph.base).toBe("/shop/");
    expect(graph.pages.map((p) => p.route)).toEqual([
      "/shop/[genre]/",
      "/shop/",
    ]);
    expect(graph.pages[0].instances).toEqual([
      { url: "/shop/poetry/", params: { genre: "poetry" } },
    ]);
  });

  it("reports a routes script that threw on its template, with no pages", () => {
    const graph = buildRouteGraph(
      input({
        pages: [{ path: page("genres/[genre].html"), html: "" }],
        templateRoutes: () =>
          templateRoutesFromError(new Error("genre list unavailable")),
      }),
    );
    expect(graph.pages[0]).toMatchObject({
      status: "error",
      error: "genre list unavailable",
      instances: [],
      rejected: [],
    });
  });

  it("says a template the dev server has not expanded yet is pending, not empty", () => {
    const graph = buildRouteGraph(
      input({ pages: [{ path: page("posts/[id].html"), html: "" }] }),
    );
    expect(graph.pages[0]).toMatchObject({
      status: "pending",
      error: null,
      instances: [],
      rejected: [],
    });
  });

  it("reports a page that could not be read, and asks no template routes for it", () => {
    const graph = buildRouteGraph(
      input({
        pages: [
          { path: page("gone.html"), readError: "ENOENT: gone" },
          { path: page("[x].html"), readError: "EACCES: denied" },
        ],
        templateRoutes: () => {
          throw new Error("must not be asked");
        },
      }),
    );
    expect(graph.pages).toEqual([
      expect.objectContaining({
        file: "src/pages/[x].html",
        status: "error",
        error: "EACCES: denied",
        components: [],
      }),
      expect.objectContaining({
        file: "src/pages/gone.html",
        error: "ENOENT: gone",
        components: [],
      }),
    ]);
  });

  it("lists API routes and exec entries, never an exec entry's env or args", () => {
    const graph = buildRouteGraph(
      input({
        apiRoutes: [
          {
            path: "/api/books/[id]",
            filePath: join(root, "src/api/books/[id].ts"),
            paramNames: ["id"],
          },
        ],
        exec: [
          { script: "scripts/a.ts", env: { TOKEN: "secret" }, args: ["--x"] },
          { script: "scripts/b.ts", phase: "post", watch: "data/**" },
          { script: "scripts/c.ts", phase: "parallel", watch: ["a/*", "b/*"] },
        ],
        errors: [{ source: "api", message: "Duplicate API route" }],
      }),
    );
    expect(graph.apiRoutes).toEqual([
      {
        route: "/api/books/[id]",
        file: "src/api/books/[id].ts",
        params: ["id"],
      },
    ]);
    expect(graph.exec).toEqual([
      { script: "scripts/a.ts", phase: "pre", watch: [] },
      { script: "scripts/b.ts", phase: "post", watch: ["data/**"] },
      { script: "scripts/c.ts", phase: "parallel", watch: ["a/*", "b/*"] },
    ]);
    expect(JSON.stringify(graph)).not.toContain("secret");
    expect(graph.errors).toEqual([
      { source: "api", message: "Duplicate API route" },
    ]);
  });
});

describe("templateRoutesFromResult", () => {
  it("keeps the params of each route and the skipped entries", () => {
    expect(
      templateRoutesFromResult({
        routes: [{ params: { slug: "a" }, data: { title: "A" } }],
        cleanedHtml: "",
        rejected: ["skipped"],
      }),
    ).toEqual<TemplateRoutes>({
      status: "ok",
      routes: [{ slug: "a" }],
      rejected: ["skipped"],
    });
  });

  it("is an error when the script failed and the run went on", () => {
    expect(
      templateRoutesFromResult({
        routes: [],
        cleanedHtml: "",
        failure: "routes script error",
      }),
    ).toEqual<TemplateRoutes>({
      status: "error",
      error: "routes script error",
      rejected: [],
    });
  });

  it("names a non-Error throw by its text", () => {
    expect(templateRoutesFromError("plain")).toEqual({
      status: "error",
      error: "plain",
      rejected: [],
    });
  });
});
