import { describe, it, expect, vi } from "vitest";
import { hostname as osHostname } from "node:os";
import {
  MAX_REFUSED_HOST_WARNINGS,
  allowsAnyHost,
  checkAllowedHost,
  checkAllowedHostDetail,
  createRefusedHostWarner,
  devDefaultHosts,
  effectiveAllowedHosts,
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

describe('"*" allows any host', () => {
  it("as the whole value and as a list entry", () => {
    for (const allowed of ["*", ["*"], ["local", "*"]] as const) {
      expect(allowsAnyHost(allowed)).toBe(true);
      expect(isAllowedHostname("evil.example", allowed)).toBe(true);
      expect(checkAllowedHost(req({ host: "rebind.evil.com" }), allowed)).toBe(
        undefined,
      );
      // A missing or malformed Host is let through too: "*" checks nothing.
      expect(checkAllowedHost(req({}), allowed)).toBe(undefined);
      expect(checkAllowedHost(req({ host: "a b" }), allowed)).toBe(undefined);
    }
    expect(allowsAnyHost("local")).toBe(false);
    expect(allowsAnyHost(["local", "*.example.com"])).toBe(false);
  });

  it("skips the Origin check on POST, PUT, PATCH and DELETE", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const allowed of ["*", ["local", "*"]] as const) {
        expect(
          checkAllowedHost(
            req({ host: "localhost", origin: "https://evil.com" }, method),
            allowed,
          ),
        ).toBe(undefined);
        expect(
          checkAllowedHost(
            req({ host: "localhost", origin: "null" }, method),
            allowed,
          ),
        ).toBe(undefined);
      }
    }
  });

  it('"*." is still a subdomain pattern, not "*"', () => {
    expect(isAllowedHostname("evil.com", ["*.example.com"])).toBe(false);
  });
});

describe("the dev server's default (http.allowedHosts unset)", () => {
  const dev = devDefaultHosts("localhost");

  it("effectiveAllowedHosts: config wins, --server checks nothing, dev checks the default", () => {
    expect(effectiveAllowedHosts(["a.lan"], false, "localhost")).toEqual([
      "a.lan",
    ]);
    expect(effectiveAllowedHosts("*", false, "localhost")).toBe("*");
    expect(effectiveAllowedHosts("local", true, "localhost")).toBe("local");
    expect(effectiveAllowedHosts(undefined, true, "localhost")).toBe(undefined);
    expect(effectiveAllowedHosts(undefined, false, "localhost")).toEqual(dev);
  });

  it.each([
    "localhost",
    "localhost:3000",
    "app.localhost:3000",
    "127.0.0.1:3000",
    "127.9.9.9",
    "[::1]:3000",
    "192.168.1.20:3000",
    "10.0.0.7",
    "0.0.0.0:3000",
    "[fe80::1]:3000",
    "[2001:db8::1]",
  ])("allows %s", (host) => {
    expect(checkAllowedHost(req({ host }), dev)).toBe(undefined);
  });

  it.each([
    "evil.example",
    "rebind.evil.com:3000",
    "localhost.evil.com",
    "127.0.0.1.nip.io",
    "192-168-1-20.sslip.io",
    "my.tunnel.dev",
  ])("refuses the domain name %s", (host) => {
    expect(checkAllowedHost(req({ host }), dev)).toBe("host");
  });

  it("allows the machine's own name and <name>.local", () => {
    const name = osHostname().toLowerCase().replace(/\.$/, "");
    expect(checkAllowedHost(req({ host: `${name}:3000` }), dev)).toBe(
      undefined,
    );
    const mdns = name.endsWith(".local") ? name : `${name}.local`;
    expect(checkAllowedHost(req({ host: mdns }), dev)).toBe(undefined);
  });

  it("allows the name the dev server is bound to, not an address", () => {
    expect(checkAllowedHost(req({ host: "devbox.lan:3000" }), dev)).toBe(
      "host",
    );
    expect(
      checkAllowedHost(
        req({ host: "devbox.lan:3000" }),
        devDefaultHosts("DevBox.lan"),
      ),
    ).toBe(undefined);
    expect(devDefaultHosts("0.0.0.0").devDefault).toEqual(dev.devDefault);
    expect(devDefaultHosts("::").devDefault).toEqual(dev.devDefault);
    expect(devDefaultHosts(undefined).devDefault).toEqual(dev.devDefault);
  });

  it("lets a request without Host through, but not a malformed one", () => {
    expect(checkAllowedHost(req({}), dev)).toBe(undefined);
    expect(checkAllowedHost(req({ host: "a b" }), dev)).toBe("host");
  });

  it("refuses a POST from another site, including one served from an IP address", () => {
    const post = (host: string, origin: string) =>
      checkAllowedHost(req({ host, origin }, "POST"), dev);
    expect(post("localhost:3000", "http://localhost:3000")).toBe(undefined);
    expect(post("192.168.1.20:3000", "http://192.168.1.20:3000")).toBe(
      undefined,
    );
    expect(post("[::1]:3000", "http://[::1]:3000")).toBe(undefined);
    expect(post("localhost:3000", "https://evil.example")).toBe("origin");
    expect(post("localhost:3000", "http://203.0.113.9")).toBe("origin");
    expect(post("192.168.1.20:3000", "http://192.168.1.21:3000")).toBe(
      "origin",
    );
    // A local name stays allowed as Origin for a request addressed by IP.
    expect(post("127.0.0.1:3000", "http://localhost:5173")).toBe(undefined);
  });

  it("names the refused hostname for the terminal warning", () => {
    expect(
      checkAllowedHostDetail(req({ host: "My.Tunnel.dev:443" }), dev),
    ).toEqual({ reason: "host", hostname: "my.tunnel.dev" });
    expect(
      checkAllowedHostDetail(
        req({ host: "localhost", origin: "https://evil.example" }, "POST"),
        dev,
      ),
    ).toEqual({ reason: "origin", hostname: "evil.example" });
    expect(checkAllowedHostDetail(req({ host: "a b" }), dev)).toEqual({
      reason: "host",
    });
  });
});

describe("createRefusedHostWarner", () => {
  it("warns once per host with the config that allows it", () => {
    const warn = vi.fn();
    const warner = createRefusedHostWarner(warn);
    warner({ reason: "host", hostname: "my.tunnel.dev" }, false);
    warner({ reason: "host", hostname: "my.tunnel.dev" }, false);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls[0][0] as string;
    expect(message).toContain('"my.tunnel.dev"');
    expect(message).toContain(
      'http: { allowedHosts: ["local", "my.tunnel.dev"] }',
    );
    expect(message).toContain('allowedHosts: "*"');

    warner({ reason: "host", hostname: "other.lan" }, true);
    expect(warn.mock.calls[1][0]).toContain(
      'add "other.lan" to http.allowedHosts',
    );
  });

  it("stops naming hosts after a cap, so a flood cannot fill the log", () => {
    const warn = vi.fn();
    const warner = createRefusedHostWarner(warn);
    for (let i = 0; i < 500; i++)
      warner({ reason: "host", hostname: `h${i}.evil.example` }, false);
    expect(warn).toHaveBeenCalledTimes(MAX_REFUSED_HOST_WARNINGS + 1);
    expect(warn.mock.calls.at(-1)?.[0]).toContain("not named here");
  });

  it("never prints a value that was not a valid hostname", () => {
    const warn = vi.fn();
    createRefusedHostWarner(warn)({ reason: "host" }, false);
    expect(warn.mock.calls[0][0]).toContain("without a valid Host header");
  });
});
