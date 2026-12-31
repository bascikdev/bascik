import { describe, expect, test } from "vitest";
import {
  addressed,
  decideWrite,
  frameOriginMatcher,
  fromEnvironment,
  parseFrameOrigin,
  parseOrigin,
  readHosting,
  requestHost,
  type Hosting,
} from "./hosting.ts";

const local = readHosting({ port: 4800, projectPort: 4801 }, "/work");
const hosted = readHosting(
  {
    port: 4800,
    projectPort: 4801,
    host: "0.0.0.0",
    publicUrl: "https://studio.example.com",
    frameOrigin: "https://f{n}.frames.example.com",
    trustProxy: true,
    allowOrigin: ["https://ui.example.com"],
    auth: "./auth.mjs",
  },
  "/work",
);

describe("reading the options", () => {
  test("with none, the studio is what it always was: localhost, frames on f{n}.localhost", () => {
    expect(local).toEqual({
      host: "localhost",
      port: 4800,
      projectPort: 4801,
      publicUrl: "http://localhost:4800",
      frameOrigin: "http://f{n}.localhost:4801",
      trustProxy: false,
      allowOrigins: [],
      auth: null,
      saveHook: null,
      mcpHttp: false,
      local: true,
    });
  });

  test("hosted: paths from the current folder, not local mode", () => {
    expect(hosted.auth).toBe("/work/auth.mjs");
    expect(hosted.local).toBe(false);
    expect(hosted.frameOrigin).toBe("https://f{n}.frames.example.com");
  });

  test("listening on every interface is not local mode, even at localhost", () => {
    expect(
      readHosting({ port: 4800, projectPort: 4801, host: "0.0.0.0" }, "/")
        .local,
    ).toBe(false);
  });

  test("the environment gives what no flag gave", () => {
    expect(
      fromEnvironment({
        BASCIK_STUDIO_PUBLIC_URL: "https://s.example.com",
        BASCIK_STUDIO_TRUST_PROXY: "1",
        BASCIK_STUDIO_MCP_HTTP: "true",
        BASCIK_STUDIO_ALLOW_ORIGINS:
          "https://a.example.com, https://b.example.com",
        BASCIK_STUDIO_AUTH: "/etc/auth.mjs",
      }),
    ).toEqual({
      host: undefined,
      publicUrl: "https://s.example.com",
      frameOrigin: undefined,
      trustProxy: true,
      allowOrigin: ["https://a.example.com", "https://b.example.com"],
      auth: "/etc/auth.mjs",
      saveHook: undefined,
      mcpHttp: true,
    });
    expect(fromEnvironment({ BASCIK_STUDIO_TRUST_PROXY: "0" }).trustProxy).toBe(
      false,
    );
  });

  test.each([
    ["studio.example.com", /not a URL/],
    ["ftp://studio.example.com", /must start with http/],
    ["https://studio.example.com/studio", /origin only/],
    ["https://user:pw@studio.example.com", /origin only/],
    ["https://studio.example.com?x=1", /origin only/],
  ])("%s is not an origin", (value, message) => {
    expect(() => parseOrigin(value, "--public-url")).toThrow(message);
  });

  test("an origin is kept in its own spelling", () => {
    expect(parseOrigin("HTTPS://Studio.Example.com:443/", "x")).toBe(
      "https://studio.example.com",
    );
  });

  test.each([
    ["https://f{n}.frames.example.com", "https://f{n}.frames.example.com"],
    [
      "https://F{n}.Frames.example.com:8443",
      "https://f{n}.frames.example.com:8443",
    ],
    ["https://frames.example.com", "https://frames.example.com"],
    ["http://f{n}.localhost:4801", "http://f{n}.localhost:4801"],
  ])("frame origin %s reads as %s", (value, expected) => {
    expect(parseFrameOrigin(value)).toBe(expected);
  });

  test.each([
    ["https://f{n}{n}.example.com", /more than once/],
    ["https://example.com/{n}", /origin only/],
    ["https://example.com:{n}", /not a URL|in the host/],
  ])("frame origin %s is refused", (value, message) => {
    expect(() => parseFrameOrigin(value)).toThrow(message);
  });

  test("frame origins match only the pattern, {n} a number from 1", () => {
    const frames = frameOriginMatcher("https://f{n}.frames.example.com");
    expect(frames.test("https://f1.frames.example.com")).toBe(true);
    expect(frames.test("https://f42.frames.example.com")).toBe(true);
    expect(frames.test("https://f0.frames.example.com")).toBe(false);
    expect(frames.test("https://fx.frames.example.com")).toBe(false);
    expect(frames.test("https://f1.framesXexample.com")).toBe(false);
    expect(frames.test("http://f1.frames.example.com")).toBe(false);
  });
});

describe("the isolation rule: a frame's origin is never one that may write", () => {
  test.each([
    // The same origin for frames and studio.
    [{ publicUrl: "https://example.com", frameOrigin: "https://example.com" }],
    // A pattern that covers the studio's host.
    [
      {
        publicUrl: "https://f1.example.com",
        frameOrigin: "https://f{n}.example.com",
      },
    ],
    // An allowed origin that is a frame's.
    [
      {
        publicUrl: "https://studio.example.com",
        frameOrigin: "https://f{n}.frames.example.com",
        allowOrigin: ["https://f3.frames.example.com"],
      },
    ],
  ])("%j is refused at start", (options) => {
    expect(() =>
      readHosting({ port: 4800, projectPort: 4801, ...options }, "/"),
    ).toThrow(/Put the frames on another host or port/);
  });

  test("another port of the same host is another origin, so it is allowed", () => {
    expect(
      readHosting(
        {
          port: 4800,
          projectPort: 4801,
          publicUrl: "https://example.com",
          frameOrigin: "https://example.com:8443",
        },
        "/",
      ).frameOrigin,
    ).toBe("https://example.com:8443");
  });

  test("--allow-origin * is refused", () => {
    expect(() =>
      readHosting({ port: 1, projectPort: 2, allowOrigin: ["*"] }, "/"),
    ).toThrow(/Name each origin/);
  });
});

describe("which address a request was sent to", () => {
  const headers = (values: Record<string, string>) => new Headers(values);

  test("the Host header; with --trust-proxy the first X-Forwarded-Host", () => {
    const sent = headers({
      host: "127.0.0.1:4800",
      "x-forwarded-host": "studio.example.com, proxy.internal",
    });
    expect(requestHost(sent, false, "https:")).toBe("127.0.0.1:4800");
    expect(requestHost(sent, true, "https:")).toBe("studio.example.com");
    // The scheme's own port is dropped.
    expect(
      requestHost(headers({ host: "Studio.Example.com:443" }), false, "https:"),
    ).toBe("studio.example.com");
    expect(requestHost(headers({ host: "evil/x" }), false, "http:")).toBeNull();
    expect(requestHost(headers({}), false, "http:")).toBeNull();
  });

  test("the studio answers its public address and this computer's names on its port", () => {
    const at = (hosting: Hosting, host: string, forwarded?: string) =>
      addressed(
        hosting,
        "studio",
        headers({
          host,
          ...(forwarded ? { "x-forwarded-host": forwarded } : {}),
        }),
      );
    expect(at(local, "localhost:4800")).toBe("http://localhost:4800");
    expect(at(local, "127.0.0.1:4800")).toBe("http://127.0.0.1:4800");
    expect(at(local, "[::1]:4800")).toBe("http://[::1]:4800");
    expect(at(local, "localhost:4801")).toBeNull();
    // DNS rebinding: another name pointed at this computer.
    expect(at(local, "evil.example:4800")).toBeNull();
    expect(at(hosted, "studio:4800", "studio.example.com")).toBe(
      "https://studio.example.com",
    );
    // With --trust-proxy, the forwarded name decides; never the proxy's own Host.
    expect(at(hosted, "localhost:4800", "evil.example")).toBeNull();
    // Without --trust-proxy a forwarded name is not read.
    const untrusting = { ...hosted, trustProxy: false };
    expect(at(untrusting, "studio.example.com")).toBe(
      "https://studio.example.com",
    );
    expect(at(untrusting, "evil.example", "studio.example.com")).toBeNull();
  });

  test("the frames' port answers the frame origins, and f<N>.localhost here", () => {
    const at = (hosting: Hosting, host: string, forwarded?: string) =>
      addressed(
        hosting,
        "frames",
        headers({
          host,
          ...(forwarded ? { "x-forwarded-host": forwarded } : {}),
        }),
      );
    expect(at(local, "f3.localhost:4801")).toBe("http://f3.localhost:4801");
    expect(at(local, "localhost:4801")).toBe("http://localhost:4801");
    expect(at(local, "f3.localhost:4800")).toBeNull();
    expect(at(local, "localhost:4800")).toBeNull();
    expect(at(hosted, "x", "f12.frames.example.com")).toBe(
      "https://f12.frames.example.com",
    );
    expect(at(hosted, "x", "studio.example.com")).toBeNull();
  });
});

describe("the write guard: origin × mode × auth hook", () => {
  const studio = "http://localhost:4800";
  const ask = (
    hosting: Hosting,
    request: Partial<Parameters<typeof decideWrite>[1]>,
  ) =>
    decideWrite(hosting, {
      method: "POST",
      origin: null,
      secFetchSite: null,
      addressedTo: hosting.local ? studio : hosting.publicUrl,
      authenticated: false,
      ...request,
    }).ok;

  test("reads always pass: another site cannot read the answer", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(ask(hosted, { method, origin: "https://evil.example" })).toBe(
        true,
      );
    }
  });

  // [origin, sec-fetch-site, local mode, hook let it in, allowed]
  test.each([
    // The studio's own page.
    [studio, "same-origin", true, false, true],
    [studio, null, true, false, true],
    ["https://studio.example.com", null, false, false, true],
    ["https://studio.example.com", null, false, true, true],
    // An --allow-origin.
    ["https://ui.example.com", "cross-site", false, true, true],
    // A frame's page: same site, another origin. Never, in any mode.
    ["http://f1.localhost:4801", "same-site", true, false, false],
    ["http://f1.localhost:4801", "same-site", true, true, false],
    ["https://f1.frames.example.com", "same-site", false, false, false],
    ["https://f1.frames.example.com", "same-site", false, true, false],
    // Another site.
    ["https://evil.example", "cross-site", true, false, false],
    ["https://evil.example", "cross-site", false, true, false],
    ["null", "cross-site", true, false, false],
    // A browser that sends no Origin: Sec-Fetch-Site decides.
    [null, "same-origin", false, false, true],
    [null, "same-site", true, true, false],
    [null, "cross-site", true, true, false],
    [null, "none", true, true, false],
    // A program (no Origin, no Sec-Fetch-Site): local mode, or the hook.
    [null, null, true, false, true],
    [null, null, false, false, false],
    [null, null, false, true, true],
  ] as const)(
    "origin %s, sec-fetch-site %s, local %s, hook %s: allowed %s",
    (origin, secFetchSite, isLocal, authenticated, allowed) => {
      const hosting = isLocal ? local : hosted;
      expect(ask(hosting, { origin, secFetchSite, authenticated })).toBe(
        allowed,
      );
    },
  );

  test("a refusal says where changes may come from", () => {
    const decision = decideWrite(hosted, {
      method: "PUT",
      origin: "https://f1.frames.example.com",
      secFetchSite: "same-site",
      addressedTo: hosted.publicUrl,
      authenticated: true,
    });
    expect(decision).toEqual({
      ok: false,
      status: 403,
      message:
        "This request did not come from the studio: its page is at https://f1.frames.example.com. Changes come from https://studio.example.com or https://ui.example.com (--allow-origin adds one).",
    });
  });
});
