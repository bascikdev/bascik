import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

// userConfig is mocked so config.ts can be imported without top-level await
vi.mock("./userConfig.js", () => ({
  config: {},
  modeOverrides: {},
  buildConfig: {},
}));

import {
  defaultConfig,
  BascikConfig,
  initBascikConfig,
  normalizeScopableOption,
  deepMerge,
  readServerHostEnv,
  readAllowedHostsEnv,
  readServerPortEnv,
} from "./config.ts";

// Filesystem stub for initBascikConfig calls whose configs reference script
// paths that do not exist on disk. Validation injects the filesystem; there
// is no global skip flag.
const allowAllFs = {
  existsSync: () => true,
  isDirectory: () => true,
  isReadableFile: () => true,
};

describe("defaultConfig", () => {
  it("has scoping options", () => {
    expect(defaultConfig.scoping.scriptBlocks).toBe(true);
    expect(defaultConfig.scoping.inheritAttributes).toBe(true);
    expect(defaultConfig.scoping.attributes.class).toBe(true);
    expect(defaultConfig.scoping.attributes.id).toBe(true);
    expect(defaultConfig.scoping.attributes.name).toBe(false);
    expect(defaultConfig.scoping.deduplicateCss).toBe(true);
    expect(defaultConfig.scoping.preserve).toEqual(["code"]);
  });

  it("declares no external components by default", () => {
    expect(defaultConfig.components.external).toEqual([]);
  });

  it("merges a user components.external list into the resolved config", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      { components: { external: ["heading-anchors", "vendor-*"] } },
      {},
      {},
      { fs: allowAllFs },
    );
    expect(cfg.components.external).toEqual(["heading-anchors", "vendor-*"]);
    expect(defaultConfig.components.external).toEqual([]);
  });

  it("has default directory paths including out", () => {
    expect(defaultConfig.directory.pages).toMatch(/src[/\\]pages$/);
    expect(defaultConfig.directory.components).toEqual(["src/components"]);
    expect(defaultConfig.directory.out).toMatch(/dist$/);
    expect(defaultConfig.directory.api).toBe("src/api");
    expect("public" in defaultConfig.directory).toBe(false);
  });

  it("has default minify options set to false in dev mode", () => {
    expect(defaultConfig.minify).toEqual({
      html: false,
      css: false,
      js: false,
      identifiers: false,
    });
  });

  it("has http options", () => {
    expect(defaultConfig.http.httpCache).toBe(false);
    expect(defaultConfig.http.hostname).toBe("localhost");
    expect(defaultConfig.http.port).toBeUndefined();
    expect(defaultConfig.http.tls.enabled).toBe(false);
    expect(defaultConfig.http.rateLimit).toBe(true);
    expect(defaultConfig.http.apiTimeout).toBe(10000);
  });

  it("has default logging options", () => {
    expect(defaultConfig.logging.level).toBe("info");
    expect(defaultConfig.logging.requests).toBe(true);
    expect(defaultConfig.logging.copies).toBe(true);
    expect(defaultConfig.logging.deletes).toBe(true);
    expect(defaultConfig.logging.transpiles).toBe(true);
    expect(defaultConfig.logging.staticApiRouteWarning).toBe(true);
  });

  it("has assets and pipeline options", () => {
    expect(defaultConfig.assets.inlineStyles).toBe(false);
    expect(defaultConfig.assets.exclude).toEqual([]);
    expect(defaultConfig.assets.symlink).toBe(false);
    expect(defaultConfig.pipeline.watchPaths).toEqual([]);
    expect(defaultConfig.pipeline.workers).toBe(false);
  });

  it("has split script error options", () => {
    expect(defaultConfig.scripts.onBuildScriptError).toBe("error");
    expect(defaultConfig.scripts.onRoutesScriptError).toBe("error");
    expect(defaultConfig.scripts.onServerScriptError).toBe("error");
    expect(defaultConfig.onMinifyError).toBe("warn");
  });

  it("defaults scripts.importRoot to 'src' and keeps it unresolved", () => {
    expect(defaultConfig.scripts.importRoot).toBe("src");
    const { BascikConfig: cfg } = initBascikConfig(
      {},
      {},
      {},
      { fs: allowAllFs },
    );
    expect(cfg.scripts.importRoot).toBe("src");
  });

  it("keeps a user-supplied scripts.importRoot as written, including paths outside the project", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      { scripts: { importRoot: "../shared/scripts" } },
      {},
      {},
      { fs: allowAllFs },
    );
    expect(cfg.scripts.importRoot).toBe("../shared/scripts");
    // The import root is independent of the pages and components directories.
    expect(cfg.directory.pages).toMatch(/src[/\\]pages$/);
    expect(cfg.directory.components).toHaveLength(1);
    expect(cfg.directory.components[0]).toMatch(/src[/\\]components$/);
  });
});

describe("directory.components normalization (string | string[] -> string[])", () => {
  let baseDir: string;
  let workDir: string;
  let previousCwd: string;

  beforeEach(() => {
    previousCwd = process.cwd();
    baseDir = realpathSync(mkdtempSync(join(tmpdir(), "bascik-config-roots-")));
    // The project is a child of the temp base so `../shared` stays inside it.
    workDir = join(baseDir, "site");
    mkdirSync(workDir);
    process.chdir(workDir);
  });

  afterEach(() => {
    process.chdir(previousCwd);
    rmSync(baseDir, { recursive: true, force: true });
  });

  const init = (components: string | string[]) =>
    initBascikConfig({ directory: { components } }, {}, {}, { fs: allowAllFs })
      .BascikConfig;

  it("wraps a single string in an array and resolves it to an absolute realpath", () => {
    mkdirSync(join(workDir, "x"));
    expect(init("x").directory.components).toEqual([
      realpathSync(resolve(workDir, "x")),
    ]);
  });

  it("keeps two roots in author order as absolute paths, including one outside the project", () => {
    mkdirSync(join(baseDir, "shared", "components"), { recursive: true });
    mkdirSync(join(workDir, "src", "components"), { recursive: true });
    const roots = init(["../shared/components", "src/components"]).directory
      .components;
    expect(roots).toEqual([
      join(baseDir, "shared", "components"),
      join(workDir, "src", "components"),
    ]);
  });

  it("defaults to one entry ending in src/components", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      {},
      {},
      {},
      { fs: allowAllFs },
    );
    expect(cfg.directory.components).toHaveLength(1);
    expect(cfg.directory.components[0]).toMatch(/[/\\]src[/\\]components$/);
  });

  it("keeps a non-existent entry as its resolved path without throwing", () => {
    expect(init("does-not-exist-yet").directory.components).toEqual([
      resolve(workDir, "does-not-exist-yet"),
    ]);
  });

  it("rejects the same directory spelled two ways, naming both spellings", () => {
    mkdirSync(join(workDir, "a"));
    expect(() => init(["a", "./a/"])).toThrow(
      /directory\.components[\s\S]*"a"[\s\S]*"\.\/a\/"[\s\S]*same directory/,
    );
  });

  it("rejects a symlink to an already-listed root as a duplicate", () => {
    mkdirSync(join(workDir, "a"));
    symlinkSync(join(workDir, "a"), join(workDir, "link-to-a"), "dir");
    expect(() => init(["a", "link-to-a"])).toThrow(/same directory/);
  });

  it("rejects a root nested inside another root, naming parent and child", () => {
    mkdirSync(join(workDir, "src", "components", "shared"), {
      recursive: true,
    });
    const expected = /"src\/components\/shared" is inside "src\/components"/;
    expect(() => init(["src/components", "src/components/shared"])).toThrow(
      expected,
    );
    expect(() => init(["src/components/shared", "src/components"])).toThrow(
      expected,
    );
  });

  it("does not mistake a sibling with a shared prefix for a nested root", () => {
    mkdirSync(join(workDir, "src", "components"), { recursive: true });
    mkdirSync(join(workDir, "src", "components-shared"), { recursive: true });
    const roots = init(["src/components", "src/components-shared"]).directory
      .components;
    expect(roots).toHaveLength(2);
    expect(roots[1].endsWith(`${sep}components-shared`)).toBe(true);
  });
});

describe("scopable option normalizer", () => {
  it("normalizes boolean values", () => {
    expect(normalizeScopableOption(true)).toEqual({ enabled: true });
    expect(normalizeScopableOption(false)).toEqual({ enabled: false });
  });

  it("normalizes object values", () => {
    expect(normalizeScopableOption({ enabled: false })).toEqual({
      enabled: false,
      include: undefined,
      exclude: undefined,
    });
    expect(normalizeScopableOption({ include: ["src/"] })).toEqual({
      enabled: true,
      include: ["src/"],
      exclude: undefined,
    });
    expect(normalizeScopableOption({ exclude: ["node_modules/"] })).toEqual({
      enabled: true,
      include: undefined,
      exclude: ["node_modules/"],
    });
    expect(
      normalizeScopableOption({
        enabled: true,
        include: ["src/"],
        exclude: ["tmp/"],
      }),
    ).toEqual({ enabled: true, include: ["src/"], exclude: ["tmp/"] });
  });

  it("falls back to default for undefined or invalid input", () => {
    expect(normalizeScopableOption(undefined)).toEqual({ enabled: true });
  });
});

describe("deepMerge", () => {
  it("deeply merges nested objects", () => {
    const target = {
      http: { port: 3000, tls: { enabled: false, keyFile: "a" } },
    };
    const source = { http: { tls: { enabled: true } } };
    const merged = deepMerge<any>({}, target, source);
    expect(merged.http.port).toBe(3000);
    expect(merged.http.tls.enabled).toBe(true);
    expect(merged.http.tls.keyFile).toBe("a");
  });
});

describe("BascikConfig freeze and structure", () => {
  it("is frozen (immutable)", () => {
    expect(Object.isFrozen(BascikConfig)).toBe(true);
  });

  it("deep-freezes nested config objects", () => {
    expect(Object.isFrozen(BascikConfig.directory)).toBe(true);
    expect(Object.isFrozen(BascikConfig.scoping)).toBe(true);
    expect(Object.isFrozen(BascikConfig.generate)).toBe(true);
    expect(Object.isFrozen(BascikConfig.http)).toBe(true);
    expect(Object.isFrozen(BascikConfig.pipeline.watchPaths)).toBe(true);
  });

  it("does not accept prodServer or devServer as containers", () => {
    expect(BascikConfig).not.toHaveProperty("prodServer");
    expect(BascikConfig).not.toHaveProperty("devServer");
  });

  it("resolves directory paths to absolute paths", () => {
    expect(BascikConfig.directory.pages).toMatch(/[/\\]src[/\\]pages$/);
    expect(BascikConfig.directory.components[0]).toMatch(
      /[/\\]src[/\\]components$/,
    );
    expect(BascikConfig.directory.out).toMatch(/[/\\]dist$/);
  });
});

describe("initBascikConfig does not mutate objects the caller owns", () => {
  it("does not freeze arrays on the caller's own config object", () => {
    const userConfig = { pipeline: { watchPaths: ["src/assets"] } };
    initBascikConfig(userConfig, {}, {}, { fs: allowAllFs });
    // The resolved config is frozen; the caller's own module exports must
    // stay mutable — deepFreeze must never reach across the boundary.
    expect(Object.isFrozen(userConfig.pipeline.watchPaths)).toBe(false);
    expect(() => userConfig.pipeline.watchPaths.push("src/more")).not.toThrow();
    expect(userConfig.pipeline.watchPaths).toEqual(["src/assets", "src/more"]);
  });

  it("does not freeze nested objects on the caller's own config object", () => {
    const userConfig = { http: { hostname: "example.test" } };
    initBascikConfig(userConfig, {}, {}, { fs: allowAllFs });
    expect(Object.isFrozen(userConfig.http)).toBe(false);
  });

  it("leaves the exported defaultConfig unfrozen and unmodified", () => {
    // Two symptoms of the same leak: freezing the merged config must not
    // reach back into defaultConfig, whose arrays are shared by reference
    // through the merge when the user provides no override.
    initBascikConfig({}, {}, {}, { fs: allowAllFs });
    expect(Object.isFrozen(defaultConfig)).toBe(false);
    expect(Object.isFrozen(defaultConfig.scoping)).toBe(false);
    expect(Object.isFrozen(defaultConfig.pipeline.watchPaths)).toBe(false);
    expect(defaultConfig.pipeline.watchPaths).toEqual([]);
    expect(defaultConfig.scoping.preserve).toEqual(["code"]);
  });
});

describe("dev vs build vs server mode overrides and defaults", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("leaves pipeline.onExecError unset so the mode decides, and keeps a configured value", () => {
    expect(
      initBascikConfig({}, {}, { isBuild: false }).BascikConfig.pipeline
        .onExecError,
    ).toBeUndefined();
    expect(
      initBascikConfig({}, {}, { isBuild: true }).BascikConfig.pipeline
        .onExecError,
    ).toBeUndefined();
    const flipped = initBascikConfig(
      { pipeline: { onExecError: "error" } },
      {},
      { isBuild: false },
    ).BascikConfig;
    expect(flipped.pipeline.onExecError).toBe("error");
  });

  it("lets the dev and build mode exports set pipeline.onExecError independently", () => {
    const overrides = {
      dev: { pipeline: { onExecError: "error" as const } },
      build: { pipeline: { onExecError: "warn" as const } },
    };
    expect(
      initBascikConfig({}, overrides, { isBuild: false }).BascikConfig.pipeline
        .onExecError,
    ).toBe("error");
    expect(
      initBascikConfig({}, overrides, { isBuild: true }).BascikConfig.pipeline
        .onExecError,
    ).toBe("warn");
  });

  it("keeps minify options off and defaults error actions to 'error' for scripts in dev mode", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      {},
      {},
      { isBuild: false, isProdServer: false },
    );
    expect(cfg.minify).toEqual({
      html: false,
      css: false,
      js: false,
      identifiers: false,
    });
    expect(cfg.scripts.onBuildScriptError).toBe("error");
    expect(cfg.scripts.onRoutesScriptError).toBe("error");
    expect(cfg.scripts.onServerScriptError).toBe("error");
    expect(cfg.onMinifyError).toBe("warn");
    expect(cfg.http.httpCache).toBe(false);
  });

  it("turns minify options on and defaults error actions to 'error' for --build", () => {
    const { BascikConfig: cfg } = initBascikConfig({}, {}, { isBuild: true });
    expect(cfg.minify).toEqual({
      html: true,
      css: true,
      js: true,
      identifiers: true,
    });
    expect(cfg.scripts.onBuildScriptError).toBe("error");
    expect(cfg.scripts.onRoutesScriptError).toBe("error");
    expect(cfg.scripts.onServerScriptError).toBe("error");
    expect(cfg.onMinifyError).toBe("error");
  });

  it("turns minify options on, defaults error actions to 'error', and enables httpCache for --server", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      {},
      {},
      { isProdServer: true },
    );
    expect(cfg.minify).toEqual({
      html: true,
      css: true,
      js: true,
      identifiers: true,
    });
    expect(cfg.scripts.onBuildScriptError).toBe("error");
    expect(cfg.onMinifyError).toBe("error");
    expect(cfg.http.httpCache).toBe(true);
  });

  it("deep-merges mode export override over default userConfig", () => {
    const userConfig = {
      logging: { level: "info" as const, copies: true },
      http: { port: 3000, hostname: "localhost" },
    };
    const modeOverrides = {
      build: { logging: { copies: false }, minify: { css: false } },
      server: { http: { port: 8080, tls: { enabled: true } } },
    };

    const buildCfg = initBascikConfig(userConfig, modeOverrides, {
      isBuild: true,
    }).BascikConfig;
    expect(buildCfg.logging.level).toBe("info");
    expect(buildCfg.logging.copies).toBe(false);
    expect(buildCfg.http.port).toBe(3000);
    expect(buildCfg.minify.css).toBe(false);

    const serverCfg = initBascikConfig(userConfig, modeOverrides, {
      isProdServer: true,
    }).BascikConfig;
    expect(serverCfg.http.port).toBe(8080);
    expect(serverCfg.http.hostname).toBe("localhost");
    expect(serverCfg.http.tls.enabled).toBe(true);
  });

  // F095: a boolean minify in the default export used to be applied after
  // the merge and overwrite the mode export's object.
  it("lets an object minify in the mode export refine a boolean minify in the default export", () => {
    const cfg = initBascikConfig(
      { minify: false },
      { build: { minify: { identifiers: true } } },
      { isBuild: true },
    ).BascikConfig;
    expect(cfg.minify).toEqual({
      html: false,
      css: false,
      js: false,
      identifiers: true,
    });
  });

  it("lets a boolean minify in the mode export replace an object in the default export", () => {
    const cfg = initBascikConfig(
      { minify: { css: false } },
      { server: { minify: true } },
      { isProdServer: true },
    ).BascikConfig;
    expect(cfg.minify).toEqual({
      html: true,
      css: true,
      js: true,
      identifiers: true,
    });
  });

  it("applies a boolean minify in the default export to every minifier when no mode export sets one", () => {
    const cfg = initBascikConfig(
      { minify: false },
      {},
      { isBuild: true },
    ).BascikConfig;
    expect(cfg.minify).toEqual({
      html: false,
      css: false,
      js: false,
      identifiers: false,
    });
  });

  it("keeps a minify function from the default export when the mode export sets other keys", () => {
    const js = (code: string) => code;
    const cfg = initBascikConfig(
      { minify: { js } },
      { build: { minify: { identifiers: false } } },
      { isBuild: true },
    ).BascikConfig;
    expect(cfg.minify.js).toBe(js);
    expect(cfg.minify.identifiers).toBe(false);
    expect(cfg.minify.css).toBe(true);
  });

  it("uses the dev asset symlink override only in development mode", () => {
    const overrides = { dev: { assets: { symlink: true } } };

    const devCfg = initBascikConfig({}, overrides, {
      isBuild: false,
    }).BascikConfig;
    const buildCfg = initBascikConfig({}, overrides, {
      isBuild: true,
    }).BascikConfig;
    const defaultCfg = initBascikConfig(
      {},
      {},
      { isBuild: false },
    ).BascikConfig;

    expect(devCfg.assets.symlink).toBe(true);
    expect(buildCfg.assets.symlink).toBe(false);
    expect(defaultCfg.assets.symlink).toBe(false);
  });

  it("allows directory.out to be customized and reach all resolution logic", () => {
    const { BascikConfig: cfg } = initBascikConfig({
      directory: { out: "custom-build" },
    });
    expect(cfg.directory.out).toMatch(/[/\\]custom-build$/);
  });
});

describe("CLI flag overrides (flag > env var > config file)", () => {
  it("applies port, host, and logLevel above the merged config", () => {
    const userConfig = {
      http: { port: 3000, hostname: "config-host" },
      logging: { level: "info" as const },
    };
    const { BascikConfig: cfg } = initBascikConfig(
      userConfig,
      {},
      {
        port: 4321,
        host: "flag-host",
        logLevel: "debug",
      },
    );
    expect(cfg.http.port).toBe(4321);
    expect(cfg.http.hostname).toBe("flag-host");
    expect(cfg.logging.level).toBe("debug");
  });

  it("leaves config-file values in place when no overrides are passed", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      {
        http: { port: 3000, hostname: "config-host" },
        logging: { level: "warn" as const },
      },
      {},
      {},
    );
    expect(cfg.http.port).toBe(3000);
    expect(cfg.http.hostname).toBe("config-host");
    expect(cfg.logging.level).toBe("warn");
  });
});

describe("exec config normalization and merging", () => {
  it("normalizes an exec entry with no phase to 'pre'", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      { pipeline: { exec: [{ script: "scripts/gen.js" }] } },
      {},
      {},
      { fs: allowAllFs },
    );
    expect(cfg.pipeline.exec).toEqual([
      { script: "scripts/gen.js", phase: "pre" },
    ]);
  });

  it("preserves explicit valid phase ('post' and 'parallel')", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      {
        pipeline: {
          exec: [
            { script: "scripts/a.js", phase: "post" },
            { script: "scripts/b.js", phase: "parallel" },
            { script: "scripts/c.js", phase: "pre" },
          ],
        },
      },
      {},
      {},
      { fs: allowAllFs },
    );
    expect(cfg.pipeline.exec).toEqual([
      { script: "scripts/a.js", phase: "post" },
      { script: "scripts/b.js", phase: "parallel" },
      { script: "scripts/c.js", phase: "pre" },
    ]);
  });

  it("rejects an invalid phase in the validation pass, naming key and value", () => {
    let thrown: Error | undefined;
    try {
      initBascikConfig(
        {
          pipeline: {
            exec: [
              { script: "scripts/invalid.js", phase: "invalid-phase" as any },
            ],
          },
        },
        {},
        {},
        { fs: allowAllFs },
      );
    } catch (err) {
      thrown = err as Error;
    }
    expect(thrown).toBeDefined();
    expect(thrown!.message).toContain("pipeline.exec[0].phase");
    expect(thrown!.message).toContain("invalid-phase");
    expect(thrown!.message).toContain('"pre", "post", or "parallel"');
  });

  it("lets buildOverrideConfig replace exec array during build", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      { pipeline: { exec: [{ script: "scripts/dev-only.js" }] } },
      {
        pipeline: {
          exec: [{ script: "scripts/build-only.js", phase: "post" }],
        },
      },
      { isBuild: true },
      { fs: allowAllFs },
    );
    expect(cfg.pipeline.exec).toEqual([
      { script: "scripts/build-only.js", phase: "post" },
    ]);
  });
});

// F096: `bascik --check` keeps going past configuration errors so it can
// report them with everything else. It used to drop the whole config to do
// so, and then checked the default folders instead of the configured ones.
describe("allowInvalidConfig (bascik --check)", () => {
  const check = (userConfig: unknown, modeOverrides: unknown = {}) =>
    initBascikConfig(
      userConfig as never,
      modeOverrides as never,
      { allowInvalidConfig: true },
      { fs: allowAllFs, env: {} },
    ).BascikConfig;

  it("keeps the valid settings and drops only the invalid key", () => {
    const cfg = check({
      directory: { pages: "pages" },
      http: { port: 70000, hostname: "example.com" },
    });
    expect(cfg.directory.pages).toBe(resolve(process.cwd(), "pages"));
    expect(cfg.http.port).toBeUndefined();
    expect(cfg.http.hostname).toBe("example.com");
  });

  it("drops an invalid key from the mode export and keeps the rest of it", () => {
    const cfg = check(
      { directory: { pages: "pages" } },
      { dev: { logging: { copies: false, requests: "no" } } },
    );
    expect(cfg.directory.pages).toBe(resolve(process.cwd(), "pages"));
    expect(cfg.logging.copies).toBe(false);
    expect(cfg.logging.requests).toBe(true);
  });

  it("drops a bad array entry's whole setting, not the section", () => {
    const cfg = check({
      directory: { pages: "pages" },
      pipeline: {
        workers: 2,
        exec: [{ script: "scripts/a.ts", phase: "later" }],
      },
    });
    expect(cfg.pipeline.workers).toBe(2);
    expect(cfg.pipeline.exec).toBeUndefined();
  });

  it("falls back to the default output directory when directory.out is rejected", () => {
    const cfg = check({ directory: { pages: "pages", out: "pages" } });
    expect(cfg.directory.pages).toBe(resolve(process.cwd(), "pages"));
    expect(cfg.directory.out).toBe(resolve(process.cwd(), "dist"));
  });

  it("does not mutate the user's config object", () => {
    const userConfig = { directory: { pages: "pages" }, http: { port: 0 } };
    check(userConfig);
    expect(userConfig.http.port).toBe(0);
  });

  it("still throws outside check mode", () => {
    expect(() =>
      initBascikConfig(
        { http: { port: 70000 } },
        {},
        {},
        { fs: allowAllFs, env: {} },
      ),
    ).toThrow(/http\.port/);
  });
});

// F100: BASCIK_SERVER_HOST gets the http.hostname rule, naming the variable.
describe("readServerHostEnv", () => {
  it("returns a plausible hostname, trimmed, and undefined when unset or blank", () => {
    expect(readServerHostEnv(" 0.0.0.0 ")).toBe("0.0.0.0");
    expect(readServerHostEnv("::1")).toBe("::1");
    expect(readServerHostEnv(undefined)).toBeUndefined();
    expect(readServerHostEnv("  ")).toBeUndefined();
  });

  it.each(["http://localhost", "localhost:3000/", "a b"])(
    "throws for %s, naming the variable",
    (value) => {
      let message = "";
      try {
        readServerHostEnv(value);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(`BASCIK_SERVER_HOST "${value}"`);
      expect(message).toContain("not a URL or path");
    },
  );

  it.each(["localhost:3000", "0.0.0.0:8080"])(
    "throws for the host:port %s, pointing at BASCIK_SERVER_PORT",
    (value) => {
      expect(() => readServerHostEnv(value)).toThrow(
        `BASCIK_SERVER_HOST "${value}": expected a hostname without a port, like "localhost"; set the port with BASCIK_SERVER_PORT`,
      );
    },
  );
});

// F104: BASCIK_SERVER_PORT gets the --port rule; a malformed value is
// ignored (with a warning), never partly parsed.
describe("readServerPortEnv", () => {
  it("returns a whole port number, trimmed", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(readServerPortEnv("8080")).toBe(8080);
      expect(readServerPortEnv(" 3000\n")).toBe(3000);
      expect(readServerPortEnv(undefined)).toBeUndefined();
      expect(readServerPortEnv("")).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    "8080abc",
    "8080;",
    "3000 4000",
    "80.5",
    "0x50",
    "0",
    "70000",
    "-1",
  ])("ignores %s and warns, naming the variable", (value) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(readServerPortEnv(value)).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain(
        `BASCIK_SERVER_PORT "${value}"`,
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("names PORT in the warning when it reads PORT", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(readServerPortEnv("8080abc", "PORT")).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain(
        'ignoring PORT "8080abc"',
      );
      expect(readServerPortEnv("3000", "PORT")).toBe(3000);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("readAllowedHostsEnv (BASCIK_ALLOWED_HOSTS)", () => {
  it("reads a comma-separated list; unset, empty or only commas is unset", () => {
    expect(readAllowedHostsEnv("local,preview.example.test")).toEqual([
      "local",
      "preview.example.test",
    ]);
    expect(readAllowedHostsEnv(undefined)).toBeUndefined();
    expect(readAllowedHostsEnv("")).toBeUndefined();
    expect(readAllowedHostsEnv(" , ")).toBeUndefined();
  });

  it("is fatal on an invalid entry, naming the variable and the entry", () => {
    expect(() => readAllowedHostsEnv("local,https://x.example.test")).toThrow(
      /invalid BASCIK_ALLOWED_HOSTS .*"https:\/\/x\.example\.test" is not a hostname without scheme or port/,
    );
  });
});

describe("initBascikConfig allowedHosts override", () => {
  it("replaces http.allowedHosts from the config file and keeps other http keys", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      { http: { allowedHosts: ["frontdesk.lan"], port: 3000 } },
      {},
      { allowedHosts: ["local", "preview.example.test"] },
    );
    expect(cfg.http.allowedHosts).toEqual(["local", "preview.example.test"]);
    expect(cfg.http.port).toBe(3000);
  });

  it("beats a mode override too", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      {},
      { server: { http: { allowedHosts: "*" } } },
      { isProdServer: true, allowedHosts: ["app.example.test"] },
    );
    expect(cfg.http.allowedHosts).toEqual(["app.example.test"]);
  });

  it("leaves the configured list alone when no override is passed", () => {
    const { BascikConfig: cfg } = initBascikConfig(
      { http: { allowedHosts: "local" } },
      {},
      {},
    );
    expect(cfg.http.allowedHosts).toBe("local");
  });
});
