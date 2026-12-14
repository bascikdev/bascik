import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isBooting: true,
  bootFailure: undefined as unknown,
  collectRouteGraph: vi.fn(),
  recorded: new Map<string, unknown>(),
  componentList: {} as Record<string, unknown> | null,
}));

vi.mock("./mem.ts", () => ({
  mem: {
    get isBooting() {
      return mocks.isBooting;
    },
  },
}));
vi.mock("./boot-failure.ts", () => ({
  getBootFailure: () => mocks.bootFailure,
}));
vi.mock("./route-graph.ts", () => ({
  collectRouteGraph: mocks.collectRouteGraph,
}));
vi.mock("./components.ts", () => ({
  cachedComponentList: () => mocks.componentList,
}));
vi.mock("./processing.ts", () => ({
  templateRoutesForGraph: mocks.recorded,
}));

import { devRouteGraphResponse, ROUTE_GRAPH_PATH } from "./route-graph-dev.ts";

beforeEach(() => {
  mocks.isBooting = false;
  mocks.bootFailure = undefined;
  mocks.recorded.clear();
  mocks.componentList = {};
  mocks.collectRouteGraph.mockReset();
});

describe("devRouteGraphResponse", () => {
  it("is served at /__bascik/graph.json", () => {
    expect(ROUTE_GRAPH_PATH).toBe("/__bascik/graph.json");
  });

  it("answers 503 with Retry-After while the first build runs", async () => {
    mocks.isBooting = true;
    const response = await devRouteGraphResponse();
    expect(response.status).toBe(503);
    expect(response.headers["retry-after"]).toBe("1");
    expect(JSON.parse(response.body).error).toMatch(/still building/);
    expect(mocks.collectRouteGraph).not.toHaveBeenCalled();
  });

  it("answers with the graph once the first build failed, rather than waiting forever", async () => {
    mocks.isBooting = true;
    mocks.bootFailure = new Error("component failed to load");
    mocks.collectRouteGraph.mockResolvedValue({ version: 1 });
    expect((await devRouteGraphResponse()).status).toBe(200);
  });

  it("answers the graph as uncached JSON, reading templates from what the dev server recorded", async () => {
    mocks.recorded.set("/site/src/pages/[slug].html", {
      status: "ok",
      routes: [{ slug: "dune" }],
      rejected: [],
    });
    mocks.collectRouteGraph.mockImplementation(
      async ({
        templateRoutes,
      }: {
        templateRoutes: (p: string) => unknown;
      }) => ({
        recorded: await templateRoutes("/site/src/pages/[slug].html"),
        unknown: await templateRoutes("/site/src/pages/[new].html"),
      }),
    );
    const response = await devRouteGraphResponse();
    expect(response.status).toBe(200);
    expect(response.headers).toMatchObject({
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    expect(JSON.parse(response.body)).toEqual({
      recorded: { status: "ok", routes: [{ slug: "dune" }], rejected: [] },
      // Added after the last expansion: not known yet, and said so.
      unknown: { status: "pending" },
    });
  });

  it("answers 503 while no component list is loaded, and never loads one", async () => {
    mocks.componentList = null;
    const response = await devRouteGraphResponse();
    expect(response.status).toBe(503);
    expect(response.headers["retry-after"]).toBe("1");
    expect(JSON.parse(response.body).error).toMatch(/component list/);
    expect(mocks.collectRouteGraph).not.toHaveBeenCalled();
  });

  it("builds the graph from the component list the dev server holds", async () => {
    const list = { "book-card": { fileName: "src/components/book-card.html" } };
    mocks.componentList = list;
    mocks.collectRouteGraph.mockImplementation(
      async ({ componentList }: { componentList: () => Promise<unknown> }) => ({
        same: (await componentList()) === list,
      }),
    );
    expect(JSON.parse((await devRouteGraphResponse()).body)).toEqual({
      same: true,
    });
  });

  it("answers 500 with the reason when the pages directory cannot be read, and never rejects", async () => {
    mocks.collectRouteGraph.mockRejectedValue(
      new Error('[bascik] error: pages directory "src/pages" does not exist'),
    );
    const response = await devRouteGraphResponse();
    expect(response.status).toBe(500);
    expect(JSON.parse(response.body).error).toContain("does not exist");
  });
});
