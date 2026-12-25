import { describe, it, expect, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, posix, resolve, win32 } from "node:path";

// userConfig is mocked so config.ts can be imported without top-level await
vi.mock("./userConfig.js", () => ({
  config: {},
  modeOverrides: {},
  buildConfig: {},
}));

import {
  validateConfigShape,
  validateConfigPaths,
  validateUserConfig,
  collectConfigWarnings,
  collectExecCwdWarnings,
  formatConfigErrors,
  normalizeBasePath,
} from "./config-validation.ts";
import { isSameOrInsideOnDisk } from "./path-containment.ts";
import { initBascikConfig } from "./config.ts";
import { defineConfig } from "./defineConfig.ts";

/** fs stub where every path exists, is a directory, and is readable. */
const allowAllFs = {
  existsSync: () => true,
  isDirectory: () => true,
  isReadableFile: () => true,
};

describe("unknown keys", () => {
  it("rejects an unknown top-level key with a near-miss suggestion", () => {
    const errors = validateConfigShape({ directroy: {} });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("directroy");
    expect(errors[0].message).toContain('did you mean "directory"');
  });

  it("rejects a minify typo and suggests minify", () => {
    const errors = validateConfigShape({ minfy: true });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("minfy");
    expect(errors[0].message).toContain('did you mean "minify"');
  });

  it("rejects an unknown nested key with a full-path suggestion", () => {
    const errors = validateConfigShape({
      scripts: { onBuildScriptErr: "error" },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("scripts.onBuildScriptErr");
    expect(errors[0].message).toContain(
      'did you mean "scripts.onBuildScriptError"',
    );
  });

  it("tells a user who still has logging.pinServerUrl where the setting went", () => {
    const errors = validateConfigShape({ logging: { pinServerUrl: false } });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("logging.pinServerUrl");
    expect(errors[0].unknownKey).toBe(true);
    expect(errors[0].message).toContain("--no-pin");
    expect(errors[0].message).toContain("BASCIK_PIN_SERVER_URL=0");
  });

  it("does not suggest anything for an unrelated key", () => {
    const errors = validateConfigShape({ zzzzzz: true });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("zzzzzz");
    expect(errors[0].message).not.toContain("did you mean");
  });

  it("rejects unknown keys nested two levels deep", () => {
    const errors = validateConfigShape({ http: { tls: { keyfile: "k.pem" } } });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.tls.keyfile");
    expect(errors[0].message).toContain('did you mean "http.tls.keyFile"');
  });

  it("rejects unknown keys inside exec entries", () => {
    const errors = validateConfigShape({
      pipeline: { exec: [{ script: "a.js", scirpt: "b.js" }] },
    });
    expect(errors.some((e) => e.key === "pipeline.exec[0].scirpt")).toBe(true);
  });
});

describe("http.port", () => {
  it("rejects a port above 65535, naming key and value", () => {
    const errors = validateConfigShape({ http: { port: 70000 } });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.port");
    expect(errors[0].value).toBe(70000);
    expect(errors[0].message).toContain("integer between 1 and 65535");
  });

  it("rejects a string port", () => {
    const errors = validateConfigShape({ http: { port: "8080" as any } });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.port");
    expect(errors[0].value).toBe("8080");
  });

  it("rejects zero and fractional ports", () => {
    expect(validateConfigShape({ http: { port: 0 } })).toHaveLength(1);
    expect(validateConfigShape({ http: { port: 3.5 } })).toHaveLength(1);
  });

  it("accepts a valid port", () => {
    expect(validateConfigShape({ http: { port: 8080 } })).toHaveLength(0);
  });
});

describe("http.hostname", () => {
  it("rejects a URL as hostname", () => {
    const errors = validateConfigShape({
      http: { hostname: "https://example.com" },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.hostname");
    expect(errors[0].value).toBe("https://example.com");
  });

  it("rejects a path as hostname", () => {
    expect(
      validateConfigShape({ http: { hostname: "/tmp/host" } }),
    ).toHaveLength(1);
  });

  it.each(["localhost:3000", "0.0.0.0:8080"])(
    "rejects the host:port %s, pointing at http.port",
    (hostname) => {
      const errors = validateConfigShape({ http: { hostname } });
      expect(errors).toHaveLength(1);
      expect(errors[0].key).toBe("http.hostname");
      expect(errors[0].message).toContain("without a port");
      expect(errors[0].message).toContain("http.port");
    },
  );

  it("accepts plain hostnames", () => {
    expect(
      validateConfigShape({ http: { hostname: "localhost" } }),
    ).toHaveLength(0);
    expect(
      validateConfigShape({ http: { hostname: "example.com" } }),
    ).toHaveLength(0);
    expect(validateConfigShape({ http: { hostname: "0.0.0.0" } })).toHaveLength(
      0,
    );
    // IPv6 addresses have two colons or more; they are not a host:port.
    for (const hostname of ["::1", "::", "fe80::1"]) {
      expect(validateConfigShape({ http: { hostname } }), hostname).toEqual([]);
    }
  });
});

describe("scripts.timeout", () => {
  it("rejects zero and negative timeouts", () => {
    expect(validateConfigShape({ scripts: { timeout: 0 } })[0].key).toBe(
      "scripts.timeout",
    );
    expect(validateConfigShape({ scripts: { timeout: -5 } })).toHaveLength(1);
  });

  it("rejects a non-number timeout", () => {
    const errors = validateConfigShape({ scripts: { timeout: "30" as any } });
    expect(errors).toHaveLength(1);
    expect(errors[0].value).toBe("30");
  });

  it("accepts a positive timeout", () => {
    expect(validateConfigShape({ scripts: { timeout: 30000 } })).toHaveLength(
      0,
    );
  });
});

describe("http.timeouts", () => {
  it("accepts every documented key as a positive whole number", () => {
    expect(
      validateConfigShape({
        http: {
          timeouts: { request: 30000, headers: 10000, keepAlive: 5000 },
        },
      }),
    ).toHaveLength(0);
  });

  it.each(["request", "headers", "keepAlive"] as const)(
    "rejects a fractional %s, which Node's server would throw on at start",
    (key) => {
      const errors = validateConfigShape({
        http: { timeouts: { [key]: 1500.5 } },
      });
      expect(errors).toHaveLength(1);
      expect(errors[0].key).toBe(`http.timeouts.${key}`);
      expect(errors[0].message).toContain("whole number");
    },
  );

  it.each([0, -1, Number.NaN, "5000"])("rejects %s for a timeout", (value) => {
    const errors = validateConfigShape({
      http: { timeouts: { keepAlive: value as any } },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.timeouts.keepAlive");
  });

  it("suggests the right key for a typo", () => {
    const errors = validateConfigShape({
      http: { timeouts: { keepalive: 5000 } as any },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.timeouts.keepalive");
    expect(errors[0].message).toContain(
      'did you mean "http.timeouts.keepAlive"',
    );
  });

  it("rejects headers longer than request, naming both values", () => {
    const errors = validateUserConfig(
      { http: { timeouts: { request: 5000, headers: 8000 } } },
      {},
      { fs: allowAllFs, env: {} },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.timeouts.headers");
    expect(errors[0].value).toBe(8000);
    expect(errors[0].message).toContain("http.timeouts.request (5000)");
  });

  it("compares a raised headers timeout against the default request timeout", () => {
    const errors = validateUserConfig(
      { http: { timeouts: { headers: 45000 } } },
      {},
      { fs: allowAllFs, env: {} },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.timeouts.headers");
    expect(errors[0].message).toContain("30000, the default");
  });

  it("lowers the default headers timeout to a request set below it, instead of failing", () => {
    // Only request is set; the 10 s headers default must not reject it.
    expect(
      validateUserConfig(
        { http: { timeouts: { request: 5000 } } },
        {},
        { fs: allowAllFs, env: {} },
      ),
    ).toHaveLength(0);
    expect(
      validateUserConfig(
        {},
        { server: { http: { timeouts: { request: 2000 } } } },
        { fs: allowAllFs, env: {} },
      ),
    ).toHaveLength(0);
    const { BascikConfig } = initBascikConfig(
      { http: { timeouts: { request: 5000 } } },
      {},
      { isProdServer: true },
      { fs: allowAllFs, env: {} },
    );
    expect(BascikConfig.http.timeouts).toMatchObject({
      request: 5000,
      headers: 5000,
    });
  });

  it("skips the default export's own pair when every server mode overrides it", () => {
    // dev and --server both raise request; build starts no server.
    expect(
      validateUserConfig(
        { http: { timeouts: { headers: 40000 } } },
        {
          dev: { http: { timeouts: { request: 60000 } } },
          server: { http: { timeouts: { request: 60000 } } },
        },
        { fs: allowAllFs, env: {} },
      ),
    ).toHaveLength(0);
    // A mode export that leaves request alone still runs the default pair.
    const errors = validateUserConfig(
      { http: { timeouts: { headers: 40000 } } },
      { dev: { http: { timeouts: { request: 60000 } } } },
      { fs: allowAllFs, env: {} },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.timeouts.headers");
    expect(errors[0].message).toContain("30000, the default");
  });

  it("checks the merged values of each mode export, not each layer alone", () => {
    // request from the default export, headers from the server export: fine.
    expect(
      validateUserConfig(
        { http: { timeouts: { request: 60000 } } },
        { server: { http: { timeouts: { headers: 45000 } } } },
        { fs: allowAllFs, env: {} },
      ),
    ).toHaveLength(0);
    // The dev export lowers request under the default export's headers.
    const errors = validateUserConfig(
      { http: { timeouts: { headers: 20000, request: 60000 } } },
      { dev: { http: { timeouts: { request: 15000 } } } },
      { fs: allowAllFs, env: {} },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.timeouts.headers");
    expect(errors[0].message).toContain("(15000)");
  });

  it("initBascikConfig fills the documented defaults and keeps a partial object's others", () => {
    const { BascikConfig: defaults } = initBascikConfig(
      {},
      {},
      {},
      { fs: allowAllFs, env: {} },
    );
    expect(defaults.http.timeouts).toMatchObject({
      request: 30000,
      headers: 10000,
      keepAlive: 5000,
    });
    const { BascikConfig: partial } = initBascikConfig(
      { http: { timeouts: { keepAlive: 2000 } } },
      {},
      { isProdServer: true },
      { fs: allowAllFs, env: {} },
    );
    expect(partial.http.timeouts).toMatchObject({
      request: 30000,
      headers: 10000,
      keepAlive: 2000,
    });
  });
});

// F093: a wrong-typed body limit used to reach api-runtime, where
// `"1mb" > 0` and `"1mb" <= 0` are both false, so no limit applied.
describe("http.maxBodySize, http.apiTimeout and http.httpCache", () => {
  const httpErrors = (http: Record<string, unknown>) =>
    validateConfigShape({ http }, { cwd: "/project" });

  it.each(["1mb", "1048576", -1, 1.5, Number.NaN, Infinity, null, true])(
    "rejects maxBodySize %s",
    (value) => {
      const errors = httpErrors({ maxBodySize: value });
      expect(errors).toHaveLength(1);
      expect(errors[0].key).toBe("http.maxBodySize");
      expect(errors[0].value).toBe(value);
      expect(errors[0].message).toContain("whole number of bytes");
    },
  );

  it("accepts a byte count, and 0 for no limit", () => {
    expect(httpErrors({ maxBodySize: 1048576 })).toEqual([]);
    expect(httpErrors({ maxBodySize: 0 })).toEqual([]);
  });

  it.each(["10s", -5, Number.NaN, Infinity, 2 ** 31, null, false])(
    "rejects apiTimeout %s",
    (value) => {
      const errors = httpErrors({ apiTimeout: value });
      expect(errors).toHaveLength(1);
      expect(errors[0].key).toBe("http.apiTimeout");
      expect(errors[0].message).toContain("milliseconds");
    },
  );

  it("accepts an apiTimeout in milliseconds, and 0 for no timeout", () => {
    expect(httpErrors({ apiTimeout: 10000 })).toEqual([]);
    expect(httpErrors({ apiTimeout: 0 })).toEqual([]);
    expect(httpErrors({ apiTimeout: 2 ** 31 - 1 })).toEqual([]);
  });

  it.each(["false", 0, 1, null])("rejects httpCache %s", (value) => {
    const errors = httpErrors({ httpCache: value });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.httpCache");
    expect(errors[0].message).toBe("expected true or false");
  });

  it("reports a wrong type in a mode export too", () => {
    const errors = validateUserConfig(
      {},
      { server: { http: { maxBodySize: "1mb" } } },
      { fs: allowAllFs, cwd: "/project", env: {} },
    );
    expect(errors.map((error) => error.key)).toContain("http.maxBodySize");
  });
});

// F094: these keys used to accept any value. A string "false" is truthy, so
// `generate: { sitemap: "false" }` still generated the sitemap.
describe("value types of boolean, cache and exec settings", () => {
  const shape = (raw: unknown) => validateConfigShape(raw, { cwd: "/project" });

  it.each([
    ["generate", "sitemap"],
    ["generate", "sitemapLastmod"],
    ["generate", "cspHashes"],
    ["generate", "manifest"],
    ["scoping", "scriptBlocks"],
    ["scoping", "inheritAttributes"],
    ["scoping", "deduplicateCss"],
    ["logging", "requests"],
    ["logging", "copies"],
    ["logging", "deletes"],
    ["logging", "transpiles"],
    ["logging", "staticApiRouteWarning"],
  ])("rejects a non-boolean %s.%s", (section, key) => {
    for (const value of ["false", 0, null, {}]) {
      const errors = shape({ [section]: { [key]: value } });
      expect(errors, String(value)).toHaveLength(1);
      expect(errors[0].key).toBe(`${section}.${key}`);
      expect(errors[0].value).toBe(value);
      expect(errors[0].message).toBe("expected true or false");
    }
    expect(shape({ [section]: { [key]: false } })).toEqual([]);
    expect(shape({ [section]: { [key]: true } })).toEqual([]);
  });

  it("accepts generate.robots as true, false, or an object of rules", () => {
    for (const robots of [
      true,
      false,
      {},
      { rules: [] },
      { rules: [{ userAgent: "*", disallow: "/" }] },
      {
        rules: [
          {
            userAgent: ["GPTBot", "MJ12bot", "archive.org_bot"],
            allow: "/a",
            disallow: ["/", "/*.pdf$"],
          },
        ],
      },
    ])
      expect(shape({ generate: { robots } }), JSON.stringify(robots)).toEqual(
        [],
      );
  });

  it.each([
    ["generate.robots", "false"],
    ["generate.robots", null],
    ["generate.robots", [{ userAgent: "*", disallow: "/" }]],
    ["generate.robots.rule", { rule: [] }],
    ["generate.robots.rules", { rules: { userAgent: "*", disallow: "/" } }],
    ["generate.robots.rules[0]", { rules: ["GPTBot"] }],
    ["generate.robots.rules[0]", { rules: [{ userAgent: "GPTBot" }] }],
    [
      "generate.robots.rules[0]",
      { rules: [{ userAgent: "GPTBot", allow: [], disallow: [] }] },
    ],
    ["generate.robots.rules[0].userAgent", { rules: [{ disallow: "/" }] }],
    [
      "generate.robots.rules[0].userAgent",
      { rules: [{ userAgent: [], disallow: "/" }] },
    ],
    [
      "generate.robots.rules[0].userAgent",
      { rules: [{ userAgent: "a\nDisallow: /", disallow: "/x" }] },
    ],
    [
      "generate.robots.rules[1].disallows",
      {
        rules: [
          { userAgent: "*", allow: "/" },
          { userAgent: "GPTBot", allow: "/", disallows: "/x" },
        ],
      },
    ],
    [
      "generate.robots.rules[0].disallow",
      { rules: [{ userAgent: "*", disallow: "drafts" }] },
    ],
    [
      "generate.robots.rules[0].disallow",
      { rules: [{ userAgent: "*", disallow: "" }] },
    ],
    [
      "generate.robots.rules[0].disallow",
      { rules: [{ userAgent: "*", disallow: ["/ok", "/a #b"] }] },
    ],
    [
      "generate.robots.rules[0].allow",
      { rules: [{ userAgent: "*", allow: "/\nDisallow: /" }] },
    ],
  ])("reports %s for %j", (key, robots) => {
    expect(shape({ generate: { robots } }).map((error) => error.key)).toEqual([
      key,
    ]);
  });

  it("calls a misspelled key in a robots rule an unknown key", () => {
    const robots = {
      rules: [{ userAgent: "GPTBot", allow: "/", disallows: "/x" }],
    };
    const report = formatConfigErrors(shape({ generate: { robots } }));
    expect(report).toMatch(
      /generate\.robots\.rules\[0\]\.disallows\s+unknown key\n/,
    );
    expect(report).toContain(
      'did you mean "generate.robots.rules[0].disallow"',
    );
  });

  it.each([
    [{ disallow: "" }, true],
    [{ disallow: ["/ok", ""] }, true],
    [{ disallow: "drafts" }, false],
    [{ allow: "" }, false],
  ])(
    "says what to write for an empty robots disallow: %j",
    (paths, explained) => {
      const robots = { rules: [{ userAgent: "*", ...paths }] };
      const errors = shape({ generate: { robots } });
      expect(errors).toHaveLength(1);
      expect(
        errors[0].message.includes('for the whole site, use allow: "/"'),
      ).toBe(explained);
    },
  );

  it.each([
    "Google Bot",
    "GPTBot/1.0",
    "User-agent: GPTBot",
    "Goo*",
    "GPTBot#",
    "",
  ])(
    "rejects the robots.txt crawler name %j, which no crawler matches",
    (userAgent) => {
      const robots = { rules: [{ userAgent, disallow: "/" }] };
      expect(shape({ generate: { robots } }).map((error) => error.key)).toEqual(
        ["generate.robots.rules[0].userAgent"],
      );
    },
  );

  it.each(["class", "id", "name"])(
    "rejects a non-boolean scoping.attributes.%s",
    (key) => {
      const errors = shape({ scoping: { attributes: { [key]: "yes" } } });
      expect(errors).toHaveLength(1);
      expect(errors[0].key).toBe(`scoping.attributes.${key}`);
    },
  );

  it.each([
    "directory",
    "components",
    "scoping",
    "assets",
    "generate",
    "pipeline",
    "scripts",
    "http",
    "logging",
  ])("rejects a %s section that is not an object", (section) => {
    for (const value of [false, "x", null, []]) {
      const errors = shape({ [section]: value });
      expect(errors, JSON.stringify(value)).toHaveLength(1);
      expect(errors[0].key).toBe(section);
      expect(errors[0].message).toBe("expected an object");
    }
  });

  it.each([
    ["scoping.attributes", { scoping: { attributes: true } }],
    ["http.tls", { http: { tls: "on" } }],
  ])("rejects a %s that is not an object", (key, raw) => {
    const errors = shape(raw);
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe(key);
  });

  it("rejects a scripts.cache that is neither a boolean nor an object", () => {
    for (const value of ["off", 0, null, ["a"]]) {
      const errors = shape({ scripts: { cache: value } });
      expect(errors, JSON.stringify(value)).toHaveLength(1);
      expect(errors[0].key).toBe("scripts.cache");
      expect(errors[0].message).toContain("true, false, or an object");
    }
  });

  it("checks the fields of an object scripts.cache", () => {
    const errors = shape({
      scripts: {
        cache: {
          enabled: "no",
          include: "src/**",
          exclude: [""],
          environment: ["API_KEY", 7],
        },
      },
    });
    expect(errors.map((error) => error.key)).toEqual([
      "scripts.cache.enabled",
      "scripts.cache.include",
      "scripts.cache.exclude[0]",
      "scripts.cache.environment[1]",
    ]);
    expect(
      shape({
        scripts: {
          cache: {
            enabled: false,
            include: ["src/**"],
            exclude: [],
            environment: ["API_KEY"],
          },
        },
      }),
    ).toEqual([]);
    expect(shape({ scripts: { cache: false } })).toEqual([]);
  });

  it("checks the optional fields of an exec entry", () => {
    const errors = shape({
      pipeline: {
        exec: [
          {
            script: "scripts/a.ts",
            watch: 7,
            cwd: "",
            env: { A: 1 },
            args: "--full",
            timeout: "60s",
          },
          { script: "scripts/b.ts", watch: ["content/", ""], env: "A=1" },
          { script: "scripts/c.ts", args: ["--full", 2], timeout: -1 },
        ],
      },
    });
    expect(errors.map((error) => error.key)).toEqual([
      "pipeline.exec[0].watch",
      "pipeline.exec[0].cwd",
      'pipeline.exec[0].env["A"]',
      "pipeline.exec[0].args",
      "pipeline.exec[0].timeout",
      "pipeline.exec[1].watch[1]",
      "pipeline.exec[1].env",
      "pipeline.exec[2].args[1]",
      "pipeline.exec[2].timeout",
    ]);
  });

  it("accepts every documented exec entry field", () => {
    expect(
      shape({
        pipeline: {
          exec: [
            {
              script: "scripts/a.ts",
              phase: "parallel",
              cwd: ".",
              args: ["--full"],
              env: { CUSTOM: "1" },
              timeout: 60000,
              watch: ["content/"],
            },
            { script: "scripts/b.ts", watch: "content/**/*.md", timeout: 0 },
          ],
        },
      }),
    ).toEqual([]);
  });

  it("initBascikConfig refuses a string boolean instead of treating it as true", () => {
    expect(() =>
      initBascikConfig(
        { generate: { sitemap: "false" as unknown as boolean } },
        {},
        { isBuild: true },
        { fs: allowAllFs, env: {} },
      ),
    ).toThrow(/generate\.sitemap[\s\S]*expected true or false/);
  });
});

describe("http.cacheControl", () => {
  it("types and accepts a string or a per-extension map (yarn pkg:typecheck)", () => {
    const one = defineConfig({
      http: { cacheControl: "public, max-age=600" },
    });
    const map = defineConfig({
      http: {
        cacheControl: {
          ".css": "public, max-age=31536000, immutable",
          woff2: "public, max-age=31536000, immutable",
        },
      },
    });
    expect(validateConfigShape(one)).toHaveLength(0);
    expect(validateConfigShape(map)).toHaveLength(0);
    // @ts-expect-error a max-age number is not a Cache-Control value
    defineConfig({ http: { cacheControl: 3600 } });
    // @ts-expect-error each extension maps to a Cache-Control string
    defineConfig({ http: { cacheControl: { ".css": 3600 } } });
  });

  it.each([3600, true, ["public"]])(
    "rejects %j, naming both accepted shapes",
    (value) => {
      const errors = validateConfigShape({
        http: { cacheControl: value as any },
      });
      expect(errors).toHaveLength(1);
      expect(errors[0].key).toBe("http.cacheControl");
      expect(errors[0].message).toContain("per-extension");
    },
  );

  it("locates a non-string value in the map at its extension", () => {
    const errors = validateConfigShape({
      http: {
        cacheControl: { ".css": "public, max-age=60", ".png": 86400 } as any,
      },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe('http.cacheControl[".png"]');
    expect(errors[0].value).toBe(86400);
  });

  it("rejects a key that is not a file extension, which would never match", () => {
    const errors = validateConfigShape({
      http: {
        cacheControl: {
          "*.css": "public, max-age=60",
          "assets/logo.png": "no-cache",
        },
      },
    });
    expect(errors.map((e) => e.key)).toEqual([
      'http.cacheControl["*.css"]',
      'http.cacheControl["assets/logo.png"]',
    ]);
    expect(errors[0].message).toContain('".css"');
  });
});

describe("scripts.typescript", () => {
  it("is a known key that accepts true, false, or a function", () => {
    expect(validateConfigShape({ scripts: { typescript: true } })).toHaveLength(
      0,
    );
    expect(
      validateConfigShape({ scripts: { typescript: false } }),
    ).toHaveLength(0);
    expect(
      validateConfigShape({
        scripts: { typescript: async (code: string) => code },
      }),
    ).toHaveLength(0);
  });

  it("rejects a string or object value", () => {
    const errors = validateConfigShape({
      scripts: { typescript: "esbuild" as any },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("scripts.typescript");
    expect(errors[0].message).toMatch(/true, false, or a function/);
    expect(
      validateConfigShape({ scripts: { typescript: {} as any } }),
    ).toHaveLength(1);
  });
});

describe("scripts.importRoot", () => {
  const missingFs = {
    existsSync: () => false,
    isDirectory: () => false,
    isReadableFile: () => false,
  };

  it("is a known key", () => {
    expect(
      validateConfigShape({ scripts: { importRoot: "src" } }),
    ).toHaveLength(0);
  });

  it("rejects a non-string value", () => {
    const errors = validateConfigShape({ scripts: { importRoot: 42 as any } });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("scripts.importRoot");
    expect(errors[0].value).toBe(42);
  });

  it("rejects an empty string", () => {
    const errors = validateConfigShape({ scripts: { importRoot: "" } });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("scripts.importRoot");
  });

  it("accepts an import root outside the project root (monorepo shared scripts)", () => {
    // Pinned on purpose: unlike directory.out, the import root is read-only and
    // legitimately points at a sibling folder in a monorepo. Never add an escape check.
    expect(
      validateConfigShape(
        { scripts: { importRoot: "../shared/scripts" } },
        { cwd: "/project" },
      ),
    ).toHaveLength(0);
    expect(
      validateConfigPaths(
        { scripts: { importRoot: "../shared/scripts" } },
        { fs: allowAllFs, cwd: "/project" },
      ),
    ).toHaveLength(0);
  });

  it("does not error when the import root directory is missing", () => {
    expect(
      validateConfigPaths(
        { scripts: { importRoot: "helpers" } },
        { fs: missingFs, cwd: "/project" },
      ),
    ).toHaveLength(0);
    expect(
      validateUserConfig(
        { scripts: { importRoot: "helpers" } },
        {},
        { fs: missingFs, cwd: "/project", env: {} },
      ),
    ).toHaveLength(0);
  });

  it("warns (not errors) when the import root directory is missing", () => {
    const warnings = collectConfigWarnings(
      { scripts: { importRoot: "helpers" } },
      { fs: missingFs, cwd: "/project" },
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].key).toBe("scripts.importRoot");
    expect(warnings[0].value).toBe("helpers");
    expect(warnings[0].message).toContain("does not exist");
  });

  it("does not warn when the import root exists or was not set", () => {
    expect(
      collectConfigWarnings(
        { scripts: { importRoot: "src" } },
        { fs: allowAllFs, cwd: "/project" },
      ),
    ).toHaveLength(0);
    expect(
      collectConfigWarnings({}, { fs: missingFs, cwd: "/project" }),
    ).toHaveLength(0);
  });
});

describe("minify.css and minify.js", () => {
  it("rejects a string minify.js, naming key and value", () => {
    const errors = validateConfigShape({ minify: { js: "esbuild" as any } });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("minify.js");
    expect(errors[0].value).toBe("esbuild");
    expect(errors[0].message).toContain("true, false, or a function");
  });

  it("rejects a string minify.css", () => {
    expect(
      validateConfigShape({ minify: { css: "lightningcss" as any } }),
    ).toHaveLength(1);
  });

  it("accepts booleans and functions", () => {
    expect(
      validateConfigShape({ minify: { css: true, js: (c: string) => c } }),
    ).toHaveLength(0);
    expect(validateConfigShape({ minify: true })).toHaveLength(0);
  });

  it("rejects a non-boolean non-object minify", () => {
    expect(validateConfigShape({ minify: "yes" as any })).toHaveLength(1);
  });
});

describe("error action enums", () => {
  it("rejects a typo in scripts.onBuildScriptError", () => {
    const errors = validateConfigShape({
      scripts: { onBuildScriptError: "erorr" as any },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("scripts.onBuildScriptError");
    expect(errors[0].value).toBe("erorr");
    expect(errors[0].message).toContain('"warn", "error", or "ignore"');
  });

  it("rejects invalid onRoutesScriptError and onServerScriptError", () => {
    expect(
      validateConfigShape({ scripts: { onRoutesScriptError: "halt" as any } }),
    ).toHaveLength(1);
    expect(
      validateConfigShape({ scripts: { onServerScriptError: "halt" as any } }),
    ).toHaveLength(1);
  });

  it("validates http.allowedHosts", () => {
    for (const allowedHosts of [
      "local",
      "*",
      ["*"],
      ["local", "*"],
      ["local"],
      ["local", "frontdesk.lan", "*.example.com", "192.168.1.5", "[::1]"],
    ]) {
      expect(
        validateConfigShape({ http: { allowedHosts: allowedHosts as any } }),
      ).toEqual([]);
    }
    const keys = (allowedHosts: unknown) =>
      validateConfigShape({ http: { allowedHosts: allowedHosts as any } }).map(
        (e) => e.key,
      );
    expect(keys("localhost")).toEqual(["http.allowedHosts"]);
    expect(keys(true)).toEqual(["http.allowedHosts"]);
    expect(keys("**")).toEqual(["http.allowedHosts"]);
    expect(keys(["*:80", "**"])).toEqual([
      "http.allowedHosts[0]",
      "http.allowedHosts[1]",
    ]);
    const [whole] = validateConfigShape({
      http: { allowedHosts: "any" as any },
    });
    expect(whole.message).toContain('"*"');
    const [entry] = validateConfigShape({
      http: { allowedHosts: ["http://a.lan"] },
    });
    expect(entry.message).toContain('"*"');
    expect(
      keys([
        "ok.lan",
        "http://a.lan",
        "a.lan:8080",
        "a.lan/x",
        "",
        3,
        "ab.cd:80",
      ]),
    ).toEqual([
      "http.allowedHosts[1]",
      "http.allowedHosts[2]",
      "http.allowedHosts[3]",
      "http.allowedHosts[4]",
      "http.allowedHosts[5]",
      "http.allowedHosts[6]",
    ]);
  });

  it("accepts functions for hooks.start and hooks.shutdown and rejects anything else", () => {
    expect(
      validateConfigShape({
        hooks: { start: async () => {}, shutdown: () => {} },
      }),
    ).toEqual([]);
    expect(validateConfigShape({ hooks: {} })).toEqual([]);
    const keys = (hooks: unknown) =>
      validateConfigShape({ hooks: hooks as any }).map((e) => e.key);
    expect(keys(() => {})).toEqual(["hooks"]);
    expect(keys({ start: "./start.ts" })).toEqual(["hooks.start"]);
    expect(keys({ shutdown: true })).toEqual(["hooks.shutdown"]);
    expect(keys({ stop: () => {} })).toEqual(["hooks.stop"]);
  });

  it("validates http.apiRoutes keys and per-route limits", () => {
    expect(
      validateConfigShape({
        http: {
          apiRoutes: {
            "/api/upload": { maxBodySize: 52428800 },
            "/api/events": { apiTimeout: 0 },
            "/api/users/[id]": { maxBodySize: 0, apiTimeout: 500 },
          },
        },
      }),
    ).toEqual([]);
    const keys = (apiRoutes: unknown) =>
      validateConfigShape({ http: { apiRoutes: apiRoutes as any } }).map(
        (e) => e.key,
      );
    expect(keys([])).toEqual(["http.apiRoutes"]);
    expect(keys({ upload: { maxBodySize: 1 } })).toEqual([
      'http.apiRoutes["upload"]',
    ]);
    expect(keys({ "/api/a": 5 })).toEqual(['http.apiRoutes["/api/a"]']);
    expect(keys({ "/api/a": { maxBodySize: "50mb" } })).toEqual([
      'http.apiRoutes["/api/a"].maxBodySize',
    ]);
    expect(keys({ "/api/a": { apiTimeout: -1 } })).toEqual([
      'http.apiRoutes["/api/a"].apiTimeout',
    ]);
    expect(keys({ "/api/a": { timeout: 100 } })).toEqual([
      'http.apiRoutes["/api/a"].timeout',
    ]);
  });

  it("accepts exit, log, or a function for onUnhandledRejection and rejects anything else", () => {
    for (const value of ["exit", "log", () => {}, async () => {}]) {
      expect(
        validateConfigShape({ onUnhandledRejection: value as any }),
      ).toEqual([]);
    }
    for (const value of ["warn", "ignore", true, 0, null, {}]) {
      const errors = validateConfigShape({
        onUnhandledRejection: value as any,
      });
      expect(errors, String(value)).toHaveLength(1);
      expect(errors[0].key).toBe("onUnhandledRejection");
      expect(errors[0].message).toBe('expected "exit", "log", or a function');
    }
  });

  it("accepts an array of folders or globs for components.runtime", () => {
    expect(
      validateConfigShape({
        components: { runtime: ["src/components/catalog", "src/x/**"] },
      }),
    ).toEqual([]);
    const notArray = validateConfigShape({
      components: { runtime: "src/components/catalog" as any },
    });
    expect(notArray).toHaveLength(1);
    expect(notArray[0].key).toBe("components.runtime");
    const badEntry = validateConfigShape({
      components: { runtime: ["ok", 3 as any, ""] },
    });
    expect(badEntry.map((e) => e.key)).toEqual([
      "components.runtime[1]",
      "components.runtime[2]",
    ]);
  });

  it("takes only true or false for sourcePositions", () => {
    expect(validateConfigShape({ sourcePositions: true })).toEqual([]);
    const errors = validateConfigShape({ sourcePositions: "dev" as any });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("sourcePositions");
  });

  it("accepts devScripts only as an array of HTTP(S) URLs or root-relative paths", () => {
    for (const devScripts of [
      [],
      [
        "/studio.js",
        "http://localhost:4321/editor.js",
        "https://tools.example/editor.js?book=1&author=2",
      ],
    ]) {
      expect(validateConfigShape({ devScripts })).toEqual([]);
    }
    for (const devScripts of [null, false, 1, {}, "/studio.js"]) {
      expect(validateConfigShape({ devScripts })).toEqual([
        expect.objectContaining({
          key: "devScripts",
          message: expect.stringContaining("array"),
        }),
      ]);
    }
    for (const entry of [
      null,
      false,
      1,
      {},
      "",
      "studio.js",
      "./studio.js",
      "//tools.example/studio.js",
      "/\\tools.example/studio.js",
      "javascript:alert(1)",
      "data:text/javascript,alert(1)",
      "ftp://tools.example/studio.js",
      "http://",
      "https://[invalid",
      '/studio".js',
      "/studio<.js",
      "/studio>.js",
      "/studio file.js",
      "/studio\t.js",
      "/studio\n.js",
      "/studio\u00a0.js",
    ]) {
      expect(
        validateConfigShape({ devScripts: ["/valid.js", entry] }),
        String(entry),
      ).toEqual([
        expect.objectContaining({
          key: "devScripts[1]",
          message: expect.stringContaining("HTTP"),
        }),
      ]);
    }
  });

  it("takes only true or false for originMarkers", () => {
    expect(validateConfigShape({ originMarkers: true })).toEqual([]);
    const errors = validateConfigShape({ originMarkers: "on" as any });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("originMarkers");
  });

  it("takes only true or false for sourceHashes", () => {
    expect(validateConfigShape({ sourceHashes: true })).toEqual([]);
    const errors = validateConfigShape({ sourceHashes: "sha256" as any });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("sourceHashes");
  });

  it("rejects ignore for onMinifyError (only warn or error)", () => {
    const errors = validateConfigShape({ onMinifyError: "ignore" as any });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("onMinifyError");
    expect(errors[0].message).toContain('"warn" or "error"');
  });

  it("accepts all valid values", () => {
    expect(
      validateConfigShape({
        scripts: {
          onBuildScriptError: "warn",
          onRoutesScriptError: "ignore",
          onServerScriptError: "error",
        },
        onMinifyError: "error",
      }),
    ).toHaveLength(0);
  });
});

describe("pipeline.workers", () => {
  it("rejects a string workers value", () => {
    const errors = validateConfigShape({ pipeline: { workers: "4" as any } });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("pipeline.workers");
    expect(errors[0].message).toContain("true, false, or a positive integer");
  });

  it("rejects zero and negative integers", () => {
    expect(validateConfigShape({ pipeline: { workers: 0 } })).toHaveLength(1);
    expect(validateConfigShape({ pipeline: { workers: -2 } })).toHaveLength(1);
  });

  it("rejects fractions, NaN and Infinity, which are not a worker count", () => {
    for (const workers of [2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validateConfigShape({ pipeline: { workers } })).toHaveLength(1);
    }
  });

  it("accepts booleans and positive integers", () => {
    expect(validateConfigShape({ pipeline: { workers: true } })).toHaveLength(
      0,
    );
    expect(validateConfigShape({ pipeline: { workers: 4 } })).toHaveLength(0);
  });
});

describe("pipeline.onExecError", () => {
  it("accepts warn and error", () => {
    expect(
      validateConfigShape({ pipeline: { onExecError: "warn" } }),
    ).toHaveLength(0);
    expect(
      validateConfigShape({ pipeline: { onExecError: "error" } }),
    ).toHaveLength(0);
  });

  it("rejects ignore and typos, naming the allowed values", () => {
    for (const value of ["ignore", "erorr", true]) {
      const errors = validateConfigShape({
        pipeline: { onExecError: value as any },
      });
      expect(errors).toHaveLength(1);
      expect(errors[0].key).toBe("pipeline.onExecError");
      expect(errors[0].message).toContain('"warn" or "error"');
    }
  });
});

describe("pipeline.exec phase", () => {
  it("rejects an unknown exec phase, folded into the validation pass", () => {
    const errors = validateConfigShape({
      pipeline: {
        exec: [{ script: "scripts/a.js", phase: "invalid-phase" as any }],
      },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("pipeline.exec[0].phase");
    expect(errors[0].value).toBe("invalid-phase");
    expect(errors[0].message).toContain('"pre", "post", or "parallel"');
  });

  it("accepts the known phases and an omitted phase", () => {
    expect(
      validateConfigShape({
        pipeline: {
          exec: [
            { script: "a.js", phase: "pre" },
            { script: "b.js", phase: "post" },
            { script: "c.js", phase: "parallel" },
            { script: "d.js" },
          ],
        },
      }),
    ).toHaveLength(0);
  });
});

describe("directory paths (fs half)", () => {
  const missingFs = {
    existsSync: () => false,
    isDirectory: () => false,
    isReadableFile: () => false,
  };

  it("rejects a pages directory that does not exist, naming key and value", () => {
    const errors = validateConfigPaths(
      { directory: { pages: "src/page" } },
      { fs: missingFs, cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("directory.pages");
    expect(errors[0].value).toBe("src/page");
    expect(errors[0].message).toContain("does not exist");
  });

  it("rejects a pages path that exists but is not a directory", () => {
    const errors = validateConfigPaths(
      { directory: { pages: "README.md" } },
      { fs: { ...allowAllFs, isDirectory: () => false }, cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("directory.pages");
    expect(errors[0].message).toContain("expected a directory");
  });

  it("rejects directory.public as an unknown configuration key", () => {
    const errors = validateConfigShape({
      directory: { public: "static" },
    } as any);
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("directory.public");
    expect(errors[0].unknownKey).toBe(true);
  });

  it("does not check directory paths the user did not set", () => {
    expect(
      validateConfigPaths({}, { fs: missingFs, cwd: "/project" }),
    ).toHaveLength(0);
  });

  it("accepts existing directories", () => {
    expect(
      validateConfigPaths(
        { directory: { pages: "src/pages" } },
        { fs: allowAllFs, cwd: "/project" },
      ),
    ).toHaveLength(0);
  });
});

describe("directory.components shape (string | string[])", () => {
  it("accepts a single string", () => {
    expect(
      validateConfigShape(
        { directory: { components: "src/components" } },
        { cwd: "/project" },
      ),
    ).toHaveLength(0);
  });

  it("accepts an array of strings, including paths outside the project", () => {
    expect(
      validateConfigShape(
        {
          directory: {
            components: ["../../shared/components", "src/components"],
          },
        },
        { cwd: "/project" },
      ),
    ).toHaveLength(0);
  });

  it("rejects an empty array", () => {
    const errors = validateConfigShape(
      { directory: { components: [] } },
      { cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("directory.components");
    expect(errors[0].message).toMatch(/non-empty/);
  });

  it("rejects an array containing a non-string element", () => {
    const errors = validateConfigShape(
      { directory: { components: ["src/components", 42] } } as any,
      { cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("directory.components[1]");
    expect(errors[0].value).toBe(42);
  });

  it("rejects an array containing an empty string element", () => {
    const errors = validateConfigShape(
      { directory: { components: ["src/components", ""] } },
      { cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("directory.components[1]");
  });

  it("still rejects a non-string, non-array value", () => {
    const errors = validateConfigShape(
      { directory: { components: 7 } } as any,
      { cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("directory.components");
  });
});

describe("directory.out escape check", () => {
  it("rejects an out directory that escapes the project root", () => {
    const errors = validateConfigShape(
      { directory: { out: "../../.." } },
      { cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("directory.out");
    expect(errors[0].value).toBe("../../..");
    expect(errors[0].message).toContain("outside the project root");
  });

  it("accepts out directories inside the project root", () => {
    expect(
      validateConfigShape({ directory: { out: "dist" } }, { cwd: "/project" }),
    ).toHaveLength(0);
    expect(
      validateConfigShape(
        { directory: { out: "/project/dist" } },
        { cwd: "/project" },
      ),
    ).toHaveLength(0);
    expect(
      validateConfigShape(
        { directory: { out: "../shared/dist" } },
        { cwd: "/project" },
      ),
    ).toHaveLength(1);
  });
});

// F092 / F047: the output directory is emptied at the start of every build
// and dev session, so an out that holds (or is) a source folder deletes it.
describe("directory.out overlap with source folders", () => {
  const overlapErrors = (userConfig: unknown, modeOverrides: unknown = {}) =>
    validateUserConfig(userConfig, modeOverrides, {
      fs: allowAllFs,
      cwd: "/project",
      env: {},
    }).filter((error) => error.key === "directory.out");

  it("rejects an out that contains the default source folders", () => {
    const errors = overlapErrors({ directory: { out: "src" } });
    expect(errors).toHaveLength(1);
    expect(errors[0].value).toBe("src");
    expect(errors[0].message).toContain('directory.pages "src/pages"');
    expect(errors[0].message).toContain(
      'directory.components "src/components"',
    );
    expect(errors[0].message).toContain('directory.api "src/api"');
    expect(errors[0].message).toContain('scripts.importRoot "src"');
    expect(errors[0].message).toContain("emptied at the start of every build");
  });

  it("rejects an out equal to the pages folder", () => {
    const errors = overlapErrors({
      directory: { pages: "site", out: "site" },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('directory.pages "site"');
  });

  it("rejects an out that contains a pages folder set alone (out left at its default)", () => {
    const errors = overlapErrors({ directory: { pages: "dist/pages" } });
    expect(errors).toHaveLength(1);
    expect(errors[0].value).toBe("dist");
    expect(errors[0].message).toContain('directory.pages "dist/pages"');
  });

  it("rejects an out that contains one of several component roots", () => {
    const errors = overlapErrors({
      directory: {
        components: ["src/components", "build/shared"],
        out: "build",
      },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('directory.components "build/shared"');
  });

  it("rejects an out inside the pages folder: built pages would be read back as source", () => {
    const errors = overlapErrors({ directory: { out: "src/pages/dist" } });
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain(
      'is inside directory.pages "src/pages"',
    );
  });

  it("rejects an out set only in a mode export", () => {
    const errors = overlapErrors({}, { build: { directory: { out: "src" } } });
    expect(errors).toHaveLength(1);
    expect(errors[0].value).toBe("src");
  });

  it("rejects an absolute out that resolves to a source folder", () => {
    const errors = overlapErrors({ directory: { out: "/project/src/" } });
    expect(errors).toHaveLength(1);
  });

  it("rejects an out that is the project root", () => {
    for (const out of [".", "./", "/project"]) {
      const errors = validateConfigShape(
        { directory: { out } },
        { cwd: "/project" },
      );
      expect(errors, out).toHaveLength(1);
      expect(errors[0].key).toBe("directory.out");
      expect(errors[0].message).toContain("is the project root");
    }
  });

  it("accepts the default layout and separate output folders", () => {
    expect(overlapErrors({})).toEqual([]);
    expect(overlapErrors({ directory: { out: "dist" } })).toEqual([]);
    expect(overlapErrors({ directory: { out: "build/site" } })).toEqual([]);
    // Inside the import root but outside every source folder: nothing is
    // deleted and nothing is read back.
    expect(overlapErrors({ directory: { out: "src/dist" } })).toEqual([]);
    // A sibling whose name starts with the source folder's name.
    expect(overlapErrors({ directory: { out: "src/pages-dist" } })).toEqual([]);
    expect(
      overlapErrors({
        directory: {
          pages: "pages",
          components: "components",
          api: "api",
          out: "src",
        },
        scripts: { importRoot: "lib" },
      }),
    ).toEqual([]);
  });

  // The same check with the file system injected, so it also runs on a
  // case-sensitive file system (Linux CI), where the test below skips.
  it("compares folders by identity on disk, walking the child's ancestors", () => {
    // A case-insensitive disk: /p/SRC and /p/src are one entry. posix, so
    // only the identity can match them (win32 strings would on their own).
    const identify = (path: string) =>
      ({ "/p": "1", "/p/src": "2", "/p/src/pages": "3" })[path.toLowerCase()];
    expect(
      isSameOrInsideOnDisk("/p/src/pages", "/p/SRC", identify, posix),
    ).toBe(true);
    expect(
      isSameOrInsideOnDisk("/p/src/pages", "/p/Src/Pages", identify, posix),
    ).toBe(true);
    expect(
      isSameOrInsideOnDisk("/p/src/pages/out", "/p/SRC/PAGES", identify, posix),
    ).toBe(true);
    expect(
      isSameOrInsideOnDisk("/p/src", "/p/SRC/PAGES", identify, posix),
    ).toBe(false);
    expect(
      isSameOrInsideOnDisk("/p/src/pages", "/p/DIST", identify, posix),
    ).toBe(false);
    // No identity (nothing on disk, or no fs given): strings only, which
    // are exact on posix. On win32 the strings alone already ignore case.
    expect(
      isSameOrInsideOnDisk("/p/src/pages", "/p/SRC", () => undefined, posix),
    ).toBe(false);
    expect(
      isSameOrInsideOnDisk("/p/src/pages", "/p/SRC", undefined, posix),
    ).toBe(false);
    expect(
      isSameOrInsideOnDisk("/p/src/pages", "/p/src", undefined, posix),
    ).toBe(true);
    expect(
      isSameOrInsideOnDisk("C:\\p\\src\\pages", "C:\\p\\SRC", undefined, win32),
    ).toBe(true);
  });

  // Startup cost: each mode compares every source folder with the output
  // folder both ways, and each comparison walks the child's ancestors, so
  // without a memo one validation ran hundreds of lstat calls.
  it("identifies each path on disk at most once per validation", () => {
    const calls = new Map<string, number>();
    // A case-insensitive disk where every folder exists.
    const fs = {
      ...allowAllFs,
      entryIdentity: (path: string) => {
        calls.set(path, (calls.get(path) ?? 0) + 1);
        return path.toLowerCase();
      },
    };
    const errorsFor = (config: unknown, overrides: unknown = {}) => {
      calls.clear();
      return validateUserConfig(config, overrides, {
        fs,
        cwd: "/p",
        env: {},
      }).filter((error) => error.key === "directory.out");
    };
    expect(
      errorsFor(
        { directory: { out: "dist" } },
        { build: { directory: { out: "dist" } }, server: {} },
      ),
    ).toEqual([]);
    expect(calls.size).toBeGreaterThan(0);
    for (const [path, count] of calls) expect(count, path).toBe(1);

    // The memo still sees the alias: "SRC" is the src folder on this disk.
    const deleting = errorsFor({ directory: { out: "SRC" } });
    expect(deleting).toHaveLength(1);
    expect(deleting[0].message).toContain('directory.pages "src/pages"');
    for (const [path, count] of calls) expect(count, path).toBe(1);
    // A later validation reads the disk again: a folder made since counts.
    // ("SRC" alone may not reach the disk: on win32 the path strings already
    // match it, so the repeat that must read the disk is the separate out.)
    expect(errorsFor({ directory: { out: "SRC" } })).toHaveLength(1);
    expect(
      errorsFor(
        { directory: { out: "dist" } },
        { build: { directory: { out: "dist" } }, server: {} },
      ),
    ).toEqual([]);
    expect(calls.size).toBeGreaterThan(0);
    for (const [path, count] of calls) expect(count, path).toBe(1);
  });

  // On a case-insensitive file system (the macOS and Windows default) "SRC"
  // is the src folder, and emptying it deletes the sources. The check
  // compares the folders on disk, not only the path strings.
  it("rejects an out that is a source folder spelled in another case", (ctx) => {
    const root = mkdtempSync(join(tmpdir(), "bascik-out-case-"));
    try {
      mkdirSync(join(root, "src", "pages"), { recursive: true });
      mkdirSync(join(root, "src", "components"), { recursive: true });
      if (!existsSync(join(root, "SRC"))) {
        ctx.skip("the file system is case-sensitive");
        return;
      }
      const errorsFor = (out: string) =>
        validateUserConfig(
          { directory: { out } },
          {},
          { cwd: root, env: {} },
        ).filter((error) => error.key === "directory.out");

      const deleting = errorsFor("SRC");
      expect(deleting).toHaveLength(1);
      expect(deleting[0].message).toContain("would delete");
      expect(deleting[0].message).toContain('directory.pages "src/pages"');

      expect(errorsFor("Src/Pages")[0]?.message).toContain(
        'directory.pages "src/pages"',
      );
      expect(errorsFor("SRC/PAGES/dist")[0]?.message).toContain(
        'is inside directory.pages "src/pages"',
      );
      // A folder of its own is still fine, whatever its case.
      expect(errorsFor("DIST")).toEqual([]);
      expect(errorsFor("src/dist")).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves wrong-typed directory values to their own type errors", () => {
    const errors = validateUserConfig(
      { directory: { out: 7, pages: ["src"] } },
      {},
      { fs: allowAllFs, cwd: "/project", env: {} },
    );
    expect(errors.map((error) => error.message)).not.toContain(
      expect.stringContaining("emptied"),
    );
  });

  it("initBascikConfig refuses the config before anything is deleted", () => {
    expect(() =>
      initBascikConfig(
        { directory: { out: "src" } },
        {},
        { isBuild: true },
        { fs: allowAllFs, cwd: process.cwd(), env: {} },
      ),
    ).toThrow(/directory\.out[\s\S]*emptied at the start of every build/);
  });
});

describe("referenced files (fs half)", () => {
  const missingFs = {
    existsSync: () => false,
    isDirectory: () => false,
    isReadableFile: () => false,
  };

  it("rejects watchPaths entries that do not exist", () => {
    const errors = validateConfigPaths(
      { pipeline: { watchPaths: ["src/missing"] } },
      { fs: missingFs, cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("pipeline.watchPaths[0]");
    expect(errors[0].value).toBe("src/missing");
    expect(errors[0].message).toContain("does not exist");
  });

  it("checks a glob watchPaths entry by the folder before its first wildcard", () => {
    // Resolved the way the validator resolves them, so the test holds on Windows too.
    const existing = new Set([
      resolve("/project", "content"),
      resolve("/project", "data"),
    ]);
    const fs = {
      ...missingFs,
      existsSync: (path: string) => existing.has(path),
    };
    expect(
      validateConfigPaths(
        {
          pipeline: {
            watchPaths: ["content/**/*.md", "data/*.json", "missing/**/*.md"],
          },
        },
        { fs, cwd: "/project" },
      ).map((error) => error.value),
    ).toEqual(["missing/**/*.md"]);
  });

  it("rejects inlineStyles entries that do not exist", () => {
    const errors = validateConfigPaths(
      { assets: { inlineStyles: ["src/css/missing.css"] } },
      { fs: missingFs, cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("assets.inlineStyles[0]");
  });

  it("rejects an exec script that does not exist, with an indexed key", () => {
    const errors = validateConfigPaths(
      { pipeline: { exec: [{ script: "scripts/gen-data.ts" }] } },
      { fs: missingFs, cwd: "/project" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("pipeline.exec[0].script");
    expect(errors[0].value).toBe("scripts/gen-data.ts");
    expect(errors[0].message).toContain("file does not exist");
  });

  it("rejects a bare string exec entry and shows the object form to write instead", () => {
    const errors = validateConfigShape({
      pipeline: { exec: ["scripts/generate-sitemap.ts", 42] },
    });
    expect(errors).toEqual([
      {
        key: "pipeline.exec[0]",
        value: "scripts/generate-sitemap.ts",
        message:
          'expected an object with a script key, such as { script: "scripts/generate-sitemap.ts" }',
      },
      {
        key: "pipeline.exec[1]",
        value: 42,
        message: "expected an object with a script key",
      },
    ]);
  });

  it("does not reject an exec cwd at startup, and checks the script from the project root", () => {
    // The script exists at the project root; the cwd folders do not exist yet.
    const fs = {
      existsSync: (path: string) =>
        path === resolve("/project", "scripts/sync.ts"),
      isDirectory: () => false,
      isReadableFile: () => true,
    };
    expect(
      validateConfigPaths(
        {
          pipeline: {
            exec: [
              { script: "scripts/sync.ts", cwd: "packagez/site" },
              { script: "scripts/sync.ts", phase: "post", cwd: "dist" },
            ],
          },
        },
        { fs, cwd: "/project" },
      ),
    ).toEqual([]);
  });

  it("accepts a post script whose cwd is the output directory on a clean checkout", () => {
    // No dist/ yet: the build creates it before the post phase runs.
    const project = mkdtempSync(join(tmpdir(), "bascik-exec-cwd-"));
    try {
      mkdirSync(join(project, "src", "pages"), { recursive: true });
      mkdirSync(join(project, "scripts"));
      writeFileSync(join(project, "scripts", "post.mjs"), "");
      const config = {
        pipeline: {
          exec: [
            { script: "scripts/post.mjs", phase: "post", cwd: "dist" },
            { script: "scripts/post.mjs", phase: "post", cwd: "dist/assets" },
          ],
        },
      };
      expect(validateUserConfig(config, {}, { cwd: project, env: {} })).toEqual(
        [],
      );
      expect(collectExecCwdWarnings(config, {}, { cwd: project })).toEqual([]);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  it("warns about an exec cwd that is missing outside the output directory", () => {
    const fs = {
      existsSync: () => true,
      isDirectory: (path: string) =>
        path === resolve("/project", "packages/site"),
      isReadableFile: () => true,
    };
    const warnings = collectExecCwdWarnings(
      {
        directory: { out: "public" },
        pipeline: {
          exec: [
            { script: "scripts/sync.ts", cwd: "packagez/site" },
            { script: "scripts/sync.ts", cwd: "packages/site" },
            { script: "scripts/sync.ts", phase: "post", cwd: "public/en" },
            { script: "scripts/sync.ts", phase: "post", cwd: "dist" },
          ],
        },
      },
      {
        build: {
          directory: { out: "out" },
          pipeline: {
            exec: [
              { script: "scripts/sync.ts", phase: "post", cwd: "out" },
              { script: "scripts/sync.ts", cwd: "public" },
            ],
          },
        },
      },
      { fs, cwd: "/project" },
    );
    const message =
      "directory does not exist yet; the script fails to start unless an earlier step creates it";
    expect(warnings).toEqual([
      { key: "pipeline.exec[0].cwd", value: "packagez/site", message },
      { key: "pipeline.exec[3].cwd", value: "dist", message },
      { key: "build.pipeline.exec[1].cwd", value: "public", message },
    ]);
  });

  it("initBascikConfig starts with a missing exec cwd and warns once, naming it", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fs = {
        existsSync: () => true,
        isDirectory: (path: string) =>
          path === resolve("/project", "src/pages"),
        isReadableFile: () => true,
      };
      expect(() =>
        initBascikConfig(
          {
            pipeline: {
              exec: [
                { script: "scripts/a.ts", phase: "post", cwd: "dist" },
                { script: "scripts/b.ts", cwd: "packagez/site" },
              ],
            },
          },
          {},
          { isBuild: true },
          { fs, cwd: "/project", env: {} },
        ),
      ).not.toThrow();
      const lines = warn.mock.calls.map((call) => String(call[0]));
      expect(lines.filter((line) => line.includes("pipeline.exec"))).toEqual([
        expect.stringContaining('pipeline.exec[1].cwd "packagez/site"'),
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("checks TLS key and cert files only when TLS is enabled", () => {
    const tls = {
      enabled: true,
      keyFile: "certs/key.pem",
      certFile: "certs/cert.pem",
    };
    const errors = validateConfigPaths(
      { http: { tls } },
      { fs: missingFs, cwd: "/project" },
    );
    expect(errors).toHaveLength(2);
    expect(errors[0].key).toBe("http.tls.keyFile");
    expect(errors[1].key).toBe("http.tls.certFile");
    expect(errors[0].message).toContain("not readable");

    const disabled = { enabled: false, keyFile: "certs/key.pem" };
    expect(
      validateConfigPaths(
        { http: { tls: disabled } },
        { fs: missingFs, cwd: "/project" },
      ),
    ).toHaveLength(0);
  });

  it("validates http.trustProxy and http.rateLimit options", () => {
    const invalidErrors = validateConfigShape({
      http: {
        trustProxy: "yes" as any,
        rateLimit: { window: -10, max: "500" as any },
      },
    });
    expect(invalidErrors.some((e) => e.key === "http.trustProxy")).toBe(true);
    expect(invalidErrors.some((e) => e.key === "http.rateLimit.window")).toBe(
      true,
    );
    expect(invalidErrors.some((e) => e.key === "http.rateLimit.max")).toBe(
      true,
    );

    const validErrors = validateConfigShape({
      http: {
        trustProxy: true,
        rateLimit: { window: 5000, max: 100 },
      },
    });
    expect(validErrors).toHaveLength(0);
  });

  // R3-01: the table-pressure log line names http.rateLimit.maxTrackedIps,
  // so the key exists and a wrong value is a located error.
  it.each([0, -1, 2.5, "10000", Number.NaN])(
    "rejects http.rateLimit.maxTrackedIps %o",
    (maxTrackedIps) => {
      const errors = validateConfigShape({
        http: { rateLimit: { maxTrackedIps: maxTrackedIps as any } },
      });
      expect(errors).toEqual([
        expect.objectContaining({
          key: "http.rateLimit.maxTrackedIps",
          message: "expected a positive integer",
        }),
      ]);
    },
  );

  it("accepts http.rateLimit.maxTrackedIps and suggests it for a typo", () => {
    expect(
      validateConfigShape({ http: { rateLimit: { maxTrackedIps: 50_000 } } }),
    ).toHaveLength(0);
    const typo = validateConfigShape({
      http: { rateLimit: { maxTrackedIp: 50_000 } as any },
    });
    expect(typo).toEqual([
      expect.objectContaining({
        key: "http.rateLimit.maxTrackedIp",
        message: 'did you mean "http.rateLimit.maxTrackedIps"?',
      }),
    ]);
  });

  it("accepts referenced files that all exist", () => {
    expect(
      validateConfigPaths(
        {
          pipeline: {
            watchPaths: ["content/"],
            exec: [{ script: "scripts/gen.ts" }],
          },
          assets: { inlineStyles: ["src/css/styles.css"] },
          http: { tls: { enabled: true, keyFile: "k.pem", certFile: "c.pem" } },
        },
        { fs: allowAllFs, cwd: "/project" },
      ),
    ).toHaveLength(0);
  });
});

describe("asset configuration", () => {
  it("accepts a boolean assets.symlink setting and rejects other values", () => {
    expect(validateConfigShape({ assets: { symlink: true } })).toEqual([]);
    expect(
      validateConfigShape({ assets: { symlink: "true" } as any }),
    ).toContainEqual(
      expect.objectContaining({
        key: "assets.symlink",
        message: expect.stringContaining("boolean"),
      }),
    );
  });
});

describe("base normalization", () => {
  it("normalizes leading and trailing slashes", () => {
    expect(normalizeBasePath("/sub")).toBe("/sub/");
    expect(normalizeBasePath("sub")).toBe("/sub/");
    expect(normalizeBasePath("/sub/")).toBe("/sub/");
    expect(normalizeBasePath("/a/b")).toBe("/a/b/");
  });

  it("keeps the root base as-is", () => {
    expect(normalizeBasePath("/")).toBe("/");
  });

  it("rejects an absolute URL instead of normalizing it", () => {
    const errors = validateConfigShape({ base: "https://example.com/sub/" });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("base");
    expect(errors[0].value).toBe("https://example.com/sub/");
    expect(errors[0].message).toContain("not a URL");
  });

  it.each([
    "/docs?mode=preview",
    "/docs#top",
    "/../docs",
    "/docs/./preview",
    "docs\\preview",
    "/docs\u0000preview",
  ])("rejects a base that is not a URL path prefix: %j", (base) => {
    const errors = validateConfigShape({ base });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("base");
    expect(errors[0].message).toContain("path prefix");
  });

  it("accepts normalizable base values", () => {
    expect(validateConfigShape({ base: "/sub" })).toHaveLength(0);
    expect(validateConfigShape({ base: "sub" })).toHaveLength(0);
    expect(validateConfigShape({ base: "/" })).toHaveLength(0);
  });
});

describe("components.external", () => {
  it("accepts exact tag names and wildcard patterns", () => {
    expect(
      validateConfigShape({
        components: { external: ["heading-anchors", "vendor-*", "*-widget"] },
      }),
    ).toHaveLength(0);
    expect(
      validateConfigShape({ components: { external: ["crad", "plan_crad"] } }),
    ).toHaveLength(0);
    expect(validateConfigShape({ components: { external: [] } })).toHaveLength(
      0,
    );
  });

  it("rejects a non-array value, naming the key", () => {
    const errors = validateConfigShape({
      components: { external: "heading-anchors" as any },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("components.external");
    expect(errors[0].message).toContain("array");
  });

  it("rejects malformed entries with the entry index in the key", () => {
    const errors = validateConfigShape({
      components: { external: ["heading-anchors", "div span", 42 as any, ""] },
    });
    expect(errors.map((e) => e.key)).toEqual([
      "components.external[1]",
      "components.external[2]",
      "components.external[3]",
    ]);
    expect(errors[0].message).toContain("tag name or wildcard");
  });

  it("suggests the right key for a near miss", () => {
    const errors = validateConfigShape({
      components: { extrnal: ["heading-anchors"] },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("components.extrnal");
    expect(errors[0].message).toContain('did you mean "components.external"');
  });
});

describe("pages.excludeFromBuild", () => {
  it("accepts paths and globs, a route parameter included", () => {
    expect(
      validateConfigShape({
        pages: {
          excludeFromBuild: ["drafts/**", "about.html", "blog/[slug].html"],
        },
      }),
    ).toEqual([]);
  });

  it.each([
    ["drafts/**", "pages.excludeFromBuild", "expected an array"],
    [[""], "pages.excludeFromBuild[0]", "relative to directory.pages"],
    [["about.html", 4], "pages.excludeFromBuild[1]", "expected a page"],
    [["blog/[slug.html"], "pages.excludeFromBuild[0]", "expected a page"],
    [["!blog/**"], "pages.excludeFromBuild[0]", 'cannot start with "!"'],
  ])("rejects %j", (excludeFromBuild, key, message) => {
    const errors = validateConfigShape({ pages: { excludeFromBuild } });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe(key);
    expect(errors[0].message).toContain(message);
  });

  it("rejects a section that is not an object, and an unknown key", () => {
    expect(validateConfigShape({ pages: ["drafts/**"] })[0]).toMatchObject({
      key: "pages",
    });
    expect(
      validateConfigShape({ pages: { exclude: ["drafts/**"] } })[0],
    ).toMatchObject({ key: "pages.exclude", unknownKey: true });
  });
});

describe("scoping.preserve and assets.exclude", () => {
  it("rejects a malformed preserve entry", () => {
    const errors = validateConfigShape({
      scoping: { preserve: ["code", "div span"] },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("scoping.preserve[1]");
    expect(errors[0].value).toBe("div span");
    expect(errors[0].message).toContain("tag name");
  });

  it("accepts plausible tag names including custom elements", () => {
    expect(
      validateConfigShape({
        scoping: { preserve: ["code", "pre", "my-element"] },
      }),
    ).toHaveLength(0);
  });

  it("accepts wildcard patterns in preserve entries", () => {
    expect(
      validateConfigShape({ scoping: { preserve: ["vendor-*"] } }),
    ).toHaveLength(0);
    expect(
      validateConfigShape({ scoping: { preserve: ["*-widget"] } }),
    ).toHaveLength(0);
    expect(validateConfigShape({ scoping: { preserve: ["*"] } })).toHaveLength(
      0,
    );
    expect(
      validateConfigShape({ scoping: { preserve: ["code", "vendor-*"] } }),
    ).toHaveLength(0);
  });

  it("still rejects malformed preserve entries alongside wildcards", () => {
    expect(
      validateConfigShape({ scoping: { preserve: ["div span"] } }),
    ).toHaveLength(1);
    expect(validateConfigShape({ scoping: { preserve: [""] } })).toHaveLength(
      1,
    );
    expect(
      validateConfigShape({ scoping: { preserve: ["ven dor"] } }),
    ).toHaveLength(1);
    expect(
      validateConfigShape({ scoping: { preserve: ["a".repeat(51)] } }),
    ).toHaveLength(1);
    expect(
      validateConfigShape({ scoping: { preserve: [42 as any] } }),
    ).toHaveLength(1);
  });

  it("holds an entry without * to the plausible tag name rule", () => {
    const errors = validateConfigShape({
      scoping: { preserve: ["vendor-*", "1bad"] },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("scoping.preserve[1]");
    expect(errors[0].value).toBe("1bad");
  });

  it("rejects wildcard entries with characters outside [a-zA-Z0-9-*]", () => {
    expect(
      validateConfigShape({ scoping: { preserve: ["vendor_*"] } }),
    ).toHaveLength(1);
    expect(
      validateConfigShape({ scoping: { preserve: ["vendor-?"] } }),
    ).toHaveLength(1);
    expect(
      validateConfigShape({ scoping: { preserve: ["vendor-[ab]"] } }),
    ).toHaveLength(1);
    expect(
      validateConfigShape({
        scoping: { preserve: [`vendor-${"*".repeat(60)}`] },
      }),
    ).toHaveLength(1);
  });

  it("rejects invalid exclude glob entries", () => {
    expect(validateConfigShape({ assets: { exclude: [""] } })).toHaveLength(1);
    expect(
      validateConfigShape({ assets: { exclude: [42 as any] } }),
    ).toHaveLength(1);
    expect(
      validateConfigShape({ assets: { exclude: ["dist/**", "unbalanced["] } }),
    ).toHaveLength(1);
  });

  it("accepts valid exclude globs", () => {
    expect(
      validateConfigShape({
        assets: { exclude: ["dist/**", "**/*.map", "assets/[0-9].png"] },
      }),
    ).toHaveLength(0);
  });
});

describe("site URL in the same pass", () => {
  it("reports an invalid BASCIK_SITE_URL alongside config errors", () => {
    const errors = validateUserConfig(
      { http: { port: 70000 } },
      {},
      { fs: allowAllFs, env: { BASCIK_SITE_URL: "example.com" } },
    );
    expect(errors).toHaveLength(2);
    const siteUrlError = errors.find((e) => e.key === "BASCIK_SITE_URL");
    expect(siteUrlError).toBeDefined();
    expect(siteUrlError!.value).toBe("example.com");
    expect(siteUrlError!.message).toContain("absolute http or https URL");
  });

  it("accepts an absolute site URL", () => {
    expect(
      validateUserConfig(
        {},
        {},
        { fs: allowAllFs, env: { BASCIK_SITE_URL: "https://example.com" } },
      ),
    ).toHaveLength(0);
  });

  it("ignores an unset site URL", () => {
    expect(
      validateUserConfig({}, {}, { fs: allowAllFs, env: {} }),
    ).toHaveLength(0);
  });
});

describe("mode override layers", () => {
  it("validates named mode exports and dedupes errors shared across layers", () => {
    const errors = validateUserConfig(
      { http: { port: 70000 } },
      { build: { http: { port: 70000 } }, server: { http: { port: 70000 } } },
      { fs: allowAllFs, env: {} },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("http.port");
  });

  it("validates a flat (legacy) override object as a config layer", () => {
    const errors = validateUserConfig(
      {},
      { scripts: { timeout: -1 } },
      { fs: allowAllFs, env: {} },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe("scripts.timeout");
  });
});

describe("aggregation", () => {
  it("reports every validation failure together", () => {
    const errors = validateUserConfig(
      {
        http: { port: 70000 },
        minify: { js: "esbuild" as any },
        scripts: { onBuildScriptErr: "error" } as any,
        pipeline: { exec: [{ script: "scripts/missing.ts" }] },
      },
      {},
      {
        fs: {
          existsSync: () => false,
          isDirectory: () => false,
          isReadableFile: () => false,
        },
        env: {},
      },
    );
    expect(errors).toHaveLength(4);
    expect(errors.map((e) => e.key).sort()).toEqual([
      "http.port",
      "minify.js",
      "pipeline.exec[0].script",
      "scripts.onBuildScriptErr",
    ]);
  });
});

describe("pure half performs no filesystem access", () => {
  it("reports no existence errors even for paths that do not exist", () => {
    // If the pure half touched the filesystem it would either throw (real fs
    // on these nonexistent paths is fine, but no "does not exist" error may
    // appear) — the fs half owns every existence/readability message.
    const errors = validateConfigShape(
      {
        directory: { pages: "definitely/not/here" },
        pipeline: {
          watchPaths: ["nope/"],
          exec: [{ script: "scripts/nope.ts" }],
        },
        assets: { inlineStyles: ["nope.css"] },
        http: { tls: { enabled: true, keyFile: "nope.pem" } },
      },
      { cwd: "/project" },
    );
    expect(
      errors.filter((e) => e.message.includes("does not exist")),
    ).toHaveLength(0);
    expect(
      errors.filter((e) => e.message.includes("not readable")),
    ).toHaveLength(0);
  });
});

describe("error report formatting", () => {
  it("groups errors by key with value and expectation, matching the report shape", () => {
    const report = formatConfigErrors([
      {
        key: "http.port",
        value: 70000,
        message: "expected an integer between 1 and 65535",
      },
      {
        key: "minify.js",
        value: "esbuild",
        message: "expected true, false, or a function",
      },
      {
        key: "scripts.onBuildScriptErr",
        value: undefined,
        message: 'did you mean "scripts.onBuildScriptError"?',
        unknownKey: true,
      },
      {
        key: "pipeline.exec[0].script",
        value: "scripts/gen-data.ts",
        message: "file does not exist",
      },
    ]);

    expect(report).toContain("Configuration errors in bascik.config.ts");
    expect(report).toContain("http.port");
    expect(report).toContain("70000");
    expect(report).toContain("expected an integer between 1 and 65535");
    expect(report).toContain('"esbuild"');
    expect(report).toContain("scripts.onBuildScriptErr");
    expect(report).toContain("unknown key");
    expect(report).toContain('did you mean "scripts.onBuildScriptError"?');
    expect(report).toContain("scripts/gen-data.ts");
    expect(report).toContain("4 configuration errors");
  });

  it("uses the singular form for one error", () => {
    const report = formatConfigErrors([
      {
        key: "http.port",
        value: 70000,
        message: "expected an integer between 1 and 65535",
      },
    ]);
    expect(report).toContain("1 configuration error");
    expect(report).not.toContain("1 configuration errors");
  });
});

describe("sections that are not object literals, and blank paths", () => {
  it.each([
    ["scoping", new Map()],
    ["directory", new Date(0)],
    ["generate", /sitemap/],
    ["http", new Set()],
    ["logging", Object.create({ level: "info" })],
  ])("rejects %s given a %o instead of an object literal", (section, value) => {
    const errors = validateConfigShape({ [section]: value });
    expect(errors).toHaveLength(1);
    expect(errors[0].key).toBe(section);
    expect(errors[0].message).toMatch(/expected an object/);
  });

  it("names the class it received", () => {
    const [error] = validateConfigShape({ scoping: new Map() });
    expect(error.message).toContain("not a Map");
  });

  it("rejects a class instance one level down too", () => {
    const errors = validateConfigShape({ scoping: { attributes: new Map() } });
    expect(errors.map((e) => e.key)).toEqual(["scoping.attributes"]);
  });

  it("still accepts object literals, including Object.create(null)", () => {
    const bare = Object.assign(Object.create(null), { sitemap: false });
    expect(validateConfigShape({ generate: bare, scoping: {} })).toEqual([]);
  });

  it.each(["pages", "out", "api"])("rejects a blank directory.%s", (key) => {
    for (const value of [" ", "\t", "  \n"]) {
      const errors = validateConfigShape(
        { directory: { [key]: value } },
        { cwd: "/project" },
      );
      expect(errors.map((e) => e.key)).toEqual([`directory.${key}`]);
      expect(errors[0].message).toContain("blank");
    }
  });

  it("rejects a blank scripts.importRoot", () => {
    const errors = validateConfigShape({ scripts: { importRoot: "  " } });
    expect(errors.map((e) => e.key)).toEqual(["scripts.importRoot"]);
  });

  it.each([" ", "  ", "\t"])("rejects a blank base: %j", (base) => {
    const errors = validateConfigShape({ base });
    expect(errors.map((e) => e.key)).toEqual(["base"]);
  });

  it("still accepts an empty base, which means the site root", () => {
    expect(validateConfigShape({ base: "" })).toEqual([]);
  });

  it("still accepts a base with spaces around it, which is trimmed", () => {
    for (const base of [" /docs/", "/docs/ "]) {
      expect(validateConfigShape({ base })).toEqual([]);
      expect(normalizeBasePath(base)).toBe("/docs/");
    }
  });

  it("still accepts process.env as a pipeline.exec entry's env", () => {
    expect(
      validateConfigShape({
        pipeline: { exec: [{ script: "x.ts", env: process.env }] },
      }),
    ).toEqual([]);
    const errors = validateConfigShape({
      pipeline: { exec: [{ script: "x.ts", env: new Map([["A", "1"]]) }] },
    });
    expect(errors.map((e) => e.key)).toEqual(["pipeline.exec[0].env"]);
  });

  it.each([
    ["/", "/project"],
    ["..", "/project"],
    ["../..", "/work/project"],
    ["/work", "/work/project"],
  ])(
    "rejects scripts.importRoot %j, which holds the whole project (cwd %s)",
    (importRoot, cwd) => {
      const errors = validateConfigShape({ scripts: { importRoot } }, { cwd });
      expect(errors.map((e) => e.key)).toEqual(["scripts.importRoot"]);
      expect(errors[0].message).toContain("contains the project");
    },
  );

  it("still accepts a sibling import root and one inside the project", () => {
    for (const importRoot of [
      "../shared/scripts",
      "src",
      "./lib",
      ".",
      "/shared",
    ])
      expect(
        validateConfigShape({ scripts: { importRoot } }, { cwd: "/project" }),
      ).toEqual([]);
  });
});

describe("valid config", () => {
  it("produces zero errors for a fully valid config", () => {
    const errors = validateUserConfig(
      {
        directory: { pages: "src/pages", out: "dist" },
        scoping: { preserve: ["code"] },
        minify: { css: true, js: (code: string) => code },
        assets: { inlineStyles: ["src/css/styles.css"], exclude: ["**/*.map"] },
        pipeline: {
          watchPaths: ["content/"],
          exec: [{ script: "scripts/gen.ts", phase: "post" }],
          workers: 4,
        },
        scripts: { timeout: 30000, onBuildScriptError: "error" },
        onMinifyError: "warn",
        http: {
          port: 8080,
          hostname: "localhost",
          tls: { enabled: true, keyFile: "k.pem", certFile: "c.pem" },
        },
        logging: { level: "debug" },
        base: "/docs",
      },
      { build: { minify: { identifiers: true } } },
      { fs: allowAllFs, env: { BASCIK_SITE_URL: "https://example.com" } },
    );
    expect(errors).toHaveLength(0);
  });
});

describe("initBascikConfig integration", () => {
  it("throws the aggregated report when the config is invalid", () => {
    let thrown: Error | undefined;
    try {
      initBascikConfig(
        { http: { port: 70000 }, minify: { js: "esbuild" as any } },
        {},
        {},
        { fs: allowAllFs, env: {} },
      );
    } catch (err) {
      thrown = err as Error;
    }
    expect(thrown).toBeDefined();
    expect(thrown!.message).toContain(
      "Configuration errors in bascik.config.ts",
    );
    expect(thrown!.message).toContain("http.port");
    expect(thrown!.message).toContain("70000");
    expect(thrown!.message).toContain("minify.js");
    expect(thrown!.message).toContain('"esbuild"');
    expect(thrown!.message).toContain("2 configuration errors");
  });

  it("normalizes base to a leading and trailing slash", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      { base: "docs" },
      {},
      {},
      { fs: allowAllFs, env: {} },
    );
    expect(cfg.base).toBe("/docs/");
  });

  it("keeps a root base as-is", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      { base: "/" },
      {},
      {},
      { fs: allowAllFs, env: {} },
    );
    expect(cfg.base).toBe("/");
  });

  it("returns a config with no errors for valid input", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      { http: { port: 8080 } },
      {},
      {},
      { fs: allowAllFs, env: {} },
    );
    expect(cfg.http.port).toBe(8080);
  });
});

// The unit-windows job resolves cwd "/project" plus "scripts/sync.ts" to
// "D:\project\scripts\sync.ts" there, so a fake file system that
// compares against the posix literal answers "missing" on Windows and
// nowhere else (two exec tests failed only on Windows that way, and a third
// passed by chance). Name each fake path through
// resolve(), which spells it the way the validator does on every host.
describe("fake file systems in this file", () => {
  it("compare paths through resolve(), not posix literals", () => {
    const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
    const literal = new RegExp(String.raw`===\s*["'\x60]/project/`, "g");
    expect(source.match(literal) ?? []).toEqual([]);
  });
});
