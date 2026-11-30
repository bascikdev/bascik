import { describe, it, expect, vi, beforeEach } from "vitest";

// `http.allowedHosts` is enforced by the shared request handler, before pages
// and API routes. The shipped config is frozen, so this runs on a copy.
const { http } = vi.hoisted(() => ({
  http: { allowedHosts: undefined as undefined | "local" | string[] },
}));
vi.mock("./config.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./config.ts")>();
  const BascikConfig = {
    ...original.BascikConfig,
    http: new Proxy(original.BascikConfig.http, {
      get: (target, key) =>
        key === "allowedHosts" ? http.allowedHosts : Reflect.get(target, key),
    }),
  };
  return { ...original, BascikConfig };
});

import { apiRouteRegistry } from "./server-api.ts";
import { scriptRegistry } from "./script-registry.ts";
import { createRequestHandler, type BascikResponse } from "./server.ts";
import { mem } from "./mem.ts";

const handler = vi.fn(async () => new Response("handled"));

const send = async (
  method: string,
  path: string,
  headers: Record<string, string>,
) => {
  let status = 0;
  let body = "";
  let respondedHeaders: Record<string, unknown> = {};
  const res: BascikResponse = {
    headersSent: false,
    destroyed: false,
    writable: {} as any,
    respond: (s, h) => {
      status = s;
      respondedHeaders = h;
    },
    write: () => true,
    end: (chunk) => {
      if (chunk) body += chunk.toString();
    },
    close: () => {},
    on: () => {},
    off: () => {},
  };
  await createRequestHandler()(
    { method, path, headers, remoteIp: "127.0.0.1" },
    res,
  );
  return { status, body, headers: respondedHeaders };
};

describe("http.allowedHosts in the request handler", () => {
  beforeEach(() => {
    http.allowedHosts = undefined;
    handler.mockClear();
    mem.setBootingDone();
    vi.spyOn(mem, "getPage").mockReturnValue(undefined);
    vi.spyOn(mem, "getPageExact").mockReturnValue(undefined);
    vi.spyOn(scriptRegistry, "load").mockImplementation(async (filePath) => ({
      filePath,
      version: 0,
      module: { GET: handler, POST: handler },
    }));
    (apiRouteRegistry as any).routes = [
      {
        path: "/api/notes",
        filePath: "/app/src/api/notes.ts",
        paramNames: [],
        isDynamic: false,
      },
    ];
  });

  it("unset, a request with any Host reaches the route (unchanged behavior)", async () => {
    const out = await send("POST", "/api/notes", {
      host: "rebind.evil.com",
      origin: "https://evil.com",
    });
    expect(out.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('"local" answers 403 to a foreign Host and never runs the route', async () => {
    http.allowedHosts = "local";
    for (const path of ["/api/notes", "/", "/missing.css"]) {
      const out = await send("GET", path, { host: "rebind.evil.com:8080" });
      expect(out.status, path).toBe(403);
      expect(out.body).toBe("Forbidden: this host is not in http.allowedHosts");
      expect(out.body).not.toContain("evil");
      expect(out.headers["x-content-type-options"]).toBe("nosniff");
    }
    expect(handler).not.toHaveBeenCalled();

    const ok = await send("GET", "/api/notes", { host: "localhost:8080" });
    expect(ok.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("a POST from a page on another origin is refused, a same-host POST is not", async () => {
    http.allowedHosts = ["local", "frontdesk.lan"];
    const foreignOrigin = await send("POST", "/api/notes", {
      host: "localhost:8080",
      origin: "https://evil.com",
    });
    expect(foreignOrigin.status).toBe(403);
    expect(foreignOrigin.body).toBe(
      "Forbidden: this request's Origin is not in http.allowedHosts",
    );
    expect(handler).not.toHaveBeenCalled();

    const fromLan = await send("POST", "/api/notes", {
      host: "frontdesk.lan:8080",
      origin: "http://frontdesk.lan:8080",
    });
    expect(fromLan.status).toBe(200);
  });

  it("health checks stay open to probes that address the server by IP", async () => {
    http.allowedHosts = "local";
    const out = await send("GET", "/_health/live", { host: "10.0.0.7:8080" });
    expect(out.status).toBe(200);
  });
});
