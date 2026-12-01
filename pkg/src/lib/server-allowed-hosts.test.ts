import { describe, it, expect, vi, beforeEach } from "vitest";

// `http.allowedHosts` is enforced by the shared request handler, before pages
// and API routes. The shipped config is frozen, so this runs on a copy. The
// dev server's warning about a refused host is printed once per process, so
// each test refuses hosts no other test refuses.
const { http, mode } = vi.hoisted(() => ({
  http: {
    allowedHosts: undefined as undefined | "local" | "*" | string[],
    hostname: "localhost",
  },
  mode: { isProdServer: false },
}));
vi.mock("./config.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./config.ts")>();
  const BascikConfig = {
    ...original.BascikConfig,
    get isProdServer() {
      return mode.isProdServer;
    },
    http: {
      ...original.BascikConfig.http,
      get allowedHosts() {
        return http.allowedHosts;
      },
      get hostname() {
        return http.hostname;
      },
    },
  };
  return { ...original, BascikConfig };
});

import { apiRouteRegistry } from "./server-api.ts";
import { scriptRegistry } from "./script-registry.ts";
import { createRequestHandler, type BascikResponse } from "./server.ts";
import { mem } from "./mem.ts";

const handler = vi.fn(async () => new Response("handled"));
const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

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
    http.hostname = "localhost";
    mode.isProdServer = false;
    warn.mockClear();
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

  it("unset, bascik --server lets a request with any Host reach the route", async () => {
    mode.isProdServer = true;
    const out = await send("POST", "/api/notes", {
      host: "rebind.evil.com",
      origin: "https://evil.com",
    });
    expect(out.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("unset, the dev server refuses a domain name it does not know", async () => {
    for (const path of ["/api/notes", "/", "/bascik-live-reload"]) {
      const out = await send("GET", path, { host: "evil.example:3000" });
      expect(out.status, path).toBe(403);
      expect(out.body).toBe("Forbidden: this host is not in http.allowedHosts");
    }
    expect(handler).not.toHaveBeenCalled();
    // One warning for the host, however many requests: it names the host
    // and the config that allows it, and never the path or query.
    await send("GET", "/api/notes?token=secret", { host: "evil.example" });
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('"evil.example"');
    expect(message).toContain(
      'http: { allowedHosts: ["local", "evil.example"] }',
    );
    expect(message).toContain('allowedHosts: "*"');
    expect(message).not.toContain("secret");
    expect(message).not.toContain("/api");
  });

  it("unset, the dev server answers localhost, loopback and LAN addresses", async () => {
    for (const host of [
      "localhost:3000",
      "127.0.0.1:3000",
      "192.168.1.20:3000",
      "[::1]:3000",
    ]) {
      const out = await send("GET", "/api/notes", { host });
      expect(out.status, host).toBe(200);
    }
    expect(handler).toHaveBeenCalledTimes(4);
    const fromPhone = await send("POST", "/api/notes", {
      host: "192.168.1.20:3000",
      origin: "http://192.168.1.20:3000",
    });
    expect(fromPhone.status).toBe(200);
    const foreignPost = await send("POST", "/api/notes", {
      host: "localhost:3000",
      origin: "https://evil.example",
    });
    expect(foreignPost.status).toBe(403);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("the dev server also answers the name it is bound to", async () => {
    http.hostname = "devbox.lan";
    const out = await send("GET", "/api/notes", { host: "devbox.lan:3000" });
    expect(out.status).toBe(200);
  });

  it("an explicit http.allowedHosts overrides the dev default", async () => {
    http.allowedHosts = ["my.tunnel.dev"];
    const tunnel = await send("GET", "/api/notes", { host: "my.tunnel.dev" });
    expect(tunnel.status).toBe(200);
    // The default's IP allowance is gone with it.
    const lan = await send("GET", "/api/notes", { host: "192.168.1.20:3000" });
    expect(lan.status).toBe(403);
    expect(String(warn.mock.calls[0][0])).toContain(
      'add "192.168.1.20" to http.allowedHosts',
    );
  });

  it('"*" allows any Host and any Origin, on both servers', async () => {
    for (const isProdServer of [false, true]) {
      mode.isProdServer = isProdServer;
      for (const allowedHosts of ["*", ["local", "*"]] as const) {
        http.allowedHosts = allowedHosts as "*" | string[];
        const out = await send("POST", "/api/notes", {
          host: "rebind.evil.com",
          origin: "https://evil.com",
        });
        expect(out.status).toBe(200);
      }
    }
    expect(handler).toHaveBeenCalledTimes(4);
    expect(warn).not.toHaveBeenCalled();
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
