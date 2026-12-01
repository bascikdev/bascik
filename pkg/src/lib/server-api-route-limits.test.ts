import { describe, it, expect, vi, beforeEach } from "vitest";
import { Readable } from "node:stream";

// `http.apiRoutes` gives one API route its own `maxBodySize` and `apiTimeout`.
// The shipped config is frozen, so this file runs against a mutable copy.
const { routeLimits } = vi.hoisted(() => ({
  routeLimits: {} as Record<
    string,
    { maxBodySize?: number; apiTimeout?: number }
  >,
}));
vi.mock("./config.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./config.ts")>();
  const BascikConfig = {
    ...original.BascikConfig,
    http: { ...original.BascikConfig.http, apiRoutes: routeLimits },
  };
  return { ...original, BascikConfig };
});

import { apiRouteRegistry } from "./server-api.ts";
import { apiRouteLimits } from "./api-runtime.ts";
import { scriptRegistry } from "./script-registry.ts";
import { createRequestHandler, type BascikResponse } from "./server.ts";
import { BascikConfig } from "./config.ts";

const GLOBAL_LIMIT = BascikConfig.http.maxBodySize;

const ROUTES = [
  {
    path: "/api/upload",
    filePath: "/app/src/api/upload.ts",
    paramNames: [],
    isDynamic: false,
  },
  {
    path: "/api/contact",
    filePath: "/app/src/api/contact.ts",
    paramNames: [],
    isDynamic: false,
  },
  {
    path: "/api/users/[id]",
    filePath: "/app/src/api/users/[id].ts",
    paramNames: ["id"],
    isDynamic: true,
  },
];

let handlerDelayMs = 0;
const handler = vi.fn(async (req: Request) => {
  if (handlerDelayMs) await new Promise((r) => setTimeout(r, handlerDelayMs));
  const text = await req.text();
  return Response.json({ received: text.length });
});

const send = async (
  path: string,
  headers: Record<string, string>,
  chunks: Buffer[],
) => {
  let status = 0;
  const res: BascikResponse = {
    headersSent: false,
    destroyed: false,
    writable: {} as any,
    respond: (s) => {
      status = s;
      res.headersSent = true;
    },
    write: () => true,
    end: () => {},
    close: () => {},
    on: () => {},
    off: () => {},
    lingerClose: () => {},
  };
  await createRequestHandler()(
    {
      method: "POST",
      path,
      headers,
      remoteIp: "127.0.0.1",
      rawStream: Readable.from(chunks),
    },
    res,
  );
  return status;
};

describe("http.apiRoutes per-route limits", () => {
  beforeEach(() => {
    for (const key of Object.keys(routeLimits)) delete routeLimits[key];
    handlerDelayMs = 0;
    handler.mockClear();
    vi.spyOn(scriptRegistry, "load").mockImplementation(async (filePath) => ({
      filePath,
      version: 0,
      module: { POST: handler },
    }));
    (apiRouteRegistry as any).routes = ROUTES;
  });

  it("apiRouteLimits finds a route's entry by its URL path, static or dynamic", () => {
    routeLimits["/api/upload"] = { maxBodySize: 10 };
    routeLimits["/api/users/[id]"] = { apiTimeout: 0 };
    expect(apiRouteLimits("/api/upload")).toEqual({ maxBodySize: 10 });
    expect(apiRouteLimits("/api/users/[id]")).toEqual({ apiTimeout: 0 });
    expect(apiRouteLimits("/api/contact")).toEqual({});
  });

  it("a larger maxBodySize lets one route take a body the global limit rejects", async () => {
    routeLimits["/api/upload"] = { maxBodySize: GLOBAL_LIMIT * 4 };
    const big = Buffer.alloc(GLOBAL_LIMIT * 2);
    const length = { "content-length": String(big.length) };

    expect(await send("/api/upload", length, [big])).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);

    // Every other route keeps the global limit.
    expect(await send("/api/contact", length, [big])).toBe(413);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("a smaller maxBodySize rejects a declared length and a streamed body over it", async () => {
    routeLimits["/api/contact"] = { maxBodySize: 100 };
    expect(
      await send("/api/contact", { "content-length": "101" }, [
        Buffer.alloc(101),
      ]),
    ).toBe(413);
    expect(handler).not.toHaveBeenCalled();
    // No Content-Length: the streaming count enforces the route's limit.
    expect(await send("/api/contact", {}, [Buffer.alloc(150)])).toBe(413);
    expect(await send("/api/contact", {}, [Buffer.alloc(100)])).toBe(200);
  });

  it("apiTimeout overrides the global timeout for one route, and 0 turns it off", async () => {
    handlerDelayMs = 150;
    routeLimits["/api/contact"] = { apiTimeout: 30 };
    expect(await send("/api/contact", {}, [])).toBe(504);

    routeLimits["/api/contact"] = { apiTimeout: 0 };
    expect(await send("/api/contact", {}, [])).toBe(200);
  });
});
