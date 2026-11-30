import { describe, it, expect } from "vitest";
import {
  checkAllowedHost,
  hostnameOfAuthority,
  isAllowedHostname,
  isLocalHostname,
} from "./host-guard.ts";
import type { BascikRequest } from "./server.ts";

const req = (
  headers: BascikRequest["headers"],
  method = "GET",
): BascikRequest => ({ method, path: "/", headers, remoteIp: "127.0.0.1" });

describe("hostnameOfAuthority", () => {
  it.each([
    ["localhost", "localhost"],
    ["localhost:8080", "localhost"],
    ["LocalHost:8080", "localhost"],
    ["localhost.", "localhost"],
    ["127.0.0.1:3000", "127.0.0.1"],
    ["[::1]", "::1"],
    ["[::1]:8443", "::1"],
    ["frontdesk.lan", "frontdesk.lan"],
    [" frontdesk.lan:80 ", "frontdesk.lan"],
  ])("%s -> %s", (authority, hostname) => {
    expect(hostnameOfAuthority(authority)).toBe(hostname);
  });

  it.each(["", "evil.com/path", "a b", "user@evil.com", "::1", "host:99999"])(
    "%j is not an authority",
    (authority) => {
      expect(hostnameOfAuthority(authority)).toBeUndefined();
    },
  );
});

describe("isLocalHostname and isAllowedHostname", () => {
  it.each([
    ["localhost", true],
    ["app.localhost", true],
    ["127.0.0.1", true],
    ["127.1.2.3", true],
    ["::1", true],
    ["localhost.evil.com", false],
    ["127.0.0.1.evil.com", false],
    ["evil-localhost", false],
    ["0.0.0.0", false],
    ["192.168.1.5", false],
  ])("local: %s is %s", (hostname, expected) => {
    expect(isLocalHostname(hostname)).toBe(expected);
    expect(isAllowedHostname(hostname, "local")).toBe(expected);
  });

  it("matches exact names, *. subdomains, IPv6 in brackets, and a local entry", () => {
    const allowed = ["local", "Frontdesk.LAN", "*.example.com", "[fe80::1]"];
    expect(isAllowedHostname("frontdesk.lan", allowed)).toBe(true);
    expect(isAllowedHostname("localhost", allowed)).toBe(true);
    expect(isAllowedHostname("a.example.com", allowed)).toBe(true);
    expect(isAllowedHostname("a.b.example.com", allowed)).toBe(true);
    expect(isAllowedHostname("example.com", allowed)).toBe(false);
    expect(isAllowedHostname("badexample.com", allowed)).toBe(false);
    expect(isAllowedHostname("fe80::1", allowed)).toBe(true);
    expect(isAllowedHostname("evil.com", allowed)).toBe(false);
  });
});

describe("checkAllowedHost", () => {
  it("checks nothing when http.allowedHosts is unset", () => {
    expect(checkAllowedHost(req({ host: "evil.com" }), undefined)).toBe(
      undefined,
    );
    expect(checkAllowedHost(req({}), undefined)).toBe(undefined);
  });

  it("refuses a Host outside the list: the DNS rebinding case", () => {
    expect(
      checkAllowedHost(req({ host: "rebind.evil.com:8080" }), "local"),
    ).toBe("host");
    expect(checkAllowedHost(req({ host: "localhost:8080" }), "local")).toBe(
      undefined,
    );
    expect(checkAllowedHost(req({ host: "[::1]:8080" }), "local")).toBe(
      undefined,
    );
  });

  it("reads HTTP/2 :authority before Host", () => {
    expect(
      checkAllowedHost(
        req({ ":authority": "evil.com", host: "localhost" }),
        "local",
      ),
    ).toBe("host");
    expect(
      checkAllowedHost(req({ ":authority": "localhost:8443" }), "local"),
    ).toBe(undefined);
  });

  it("refuses a request with no usable Host once the option is set (HTTP/1.0)", () => {
    expect(checkAllowedHost(req({}), "local")).toBe("host");
    expect(checkAllowedHost(req({ host: "a b" }), "local")).toBe("host");
    expect(checkAllowedHost(req({ host: ["localhost"] }), "local")).toBe(
      undefined,
    );
  });

  it("uses X-Forwarded-Host only behind a trusted proxy", () => {
    const behindProxy = req({
      host: "127.0.0.1:8080",
      "x-forwarded-host": "app.example.com",
    });
    expect(checkAllowedHost(behindProxy, ["app.example.com"], true)).toBe(
      undefined,
    );
    expect(checkAllowedHost(behindProxy, ["app.example.com"], false)).toBe(
      "host",
    );
    // A spoofed X-Forwarded-Host is ignored without trustProxy.
    expect(
      checkAllowedHost(
        req({ host: "localhost", "x-forwarded-host": "evil.com" }),
        "local",
      ),
    ).toBe(undefined);
  });

  it("refuses an unsafe-method request whose Origin is another host", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(
        checkAllowedHost(
          req({ host: "localhost:8080", origin: "https://evil.com" }, method),
          "local",
        ),
      ).toBe("origin");
      expect(
        checkAllowedHost(
          req({ host: "localhost:8080", origin: "null" }, method),
          "local",
        ),
      ).toBe("origin");
      expect(
        checkAllowedHost(
          req(
            { host: "localhost:8080", origin: "http://localhost:8080" },
            method,
          ),
          "local",
        ),
      ).toBe(undefined);
      // No Origin: a non-browser client, judged by Host alone.
      expect(
        checkAllowedHost(req({ host: "localhost:8080" }, method), "local"),
      ).toBe(undefined);
    }
    // A safe method with a foreign Origin is left to CORS.
    expect(
      checkAllowedHost(
        req({ host: "localhost", origin: "https://evil.com" }, "GET"),
        "local",
      ),
    ).toBe(undefined);
    expect(
      checkAllowedHost(
        req({ host: "localhost", origin: "file:///x" }, "POST"),
        "local",
      ),
    ).toBe("origin");
  });
});
