import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type MockInstance,
} from "vitest";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  executeBuildScripts,
  extractScriptDeps,
  collectAllScriptDeps,
  resolveBuildScriptImports,
  SCRIPT_CACHE_VERSION,
  MAX_IN_MEMORY_SCRIPT_OUTPUTS,
  MAX_DEPENDENCY_SCANS,
  clearBuildScriptCaches,
  _buildScriptCacheTestHooks as cacheHooks,
} from "./build-scripts.ts";
import { cleanStackTrace } from "./stack-trace.ts";
import { BuildScriptError } from "./build-error.ts";
import { __resetWarnOnceForTests } from "./warn-once.ts";

// A TypeScript build script is checked in a real `node --check` child process, and the first type strip loads
// Node's WebAssembly parser. On a busy Windows runner either can pass Vitest's 5 s default.
vi.setConfig({ testTimeout: 30_000 });

// ─── Mocks ───────────────────────────────────────────────────────────────────

const { state, buildScriptMocks } = vi.hoisted(() => {
  const state = {
    activeHandlerResult: "",
    // What the mocked child reports about reading page context.
    readsPageContext: true,
    userReadFileMock: vi.fn().mockRejectedValue(new Error("ENOENT")),
  };
  const mocks = {
    execFile: vi.fn(),
    writeFile: vi.fn(),
    unlink: vi.fn(),
    mkdir: vi.fn(),
    mkdtemp: vi.fn(),
    rm: vi.fn(),
    stat: vi.fn(),
    readFile: vi.fn(async (filePath: string, ...args: any[]) => {
      if (String(filePath).endsWith("result.json")) {
        return JSON.stringify({
          version: 1,
          kind: "build",
          result: state.activeHandlerResult,
          readsPageContext: state.readsPageContext,
        });
      }
      return state.userReadFileMock(filePath, ...args);
    }),
    computePackageIdentity: vi.fn(),
    readVersion: vi.fn(async () => "1.0.0"),
    // Wraps the real tokenizer so tests can count dependency scans by input.
    scanScript: vi.fn(),
  };
  return { state, buildScriptMocks: mocks };
});

vi.mock("./version.ts", () => ({
  readVersion: buildScriptMocks.readVersion,
}));

vi.mock("./module-specifiers.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./module-specifiers.ts")>();
  buildScriptMocks.scanScript.mockImplementation(actual.scanScript);
  return { ...actual, scanScript: buildScriptMocks.scanScript };
});

vi.mock("node:child_process", () => ({
  execFile: buildScriptMocks.execFile,
}));

vi.mock("node:fs/promises", () => ({
  writeFile: buildScriptMocks.writeFile,
  unlink: buildScriptMocks.unlink,
  mkdir: buildScriptMocks.mkdir,
  mkdtemp: buildScriptMocks.mkdtemp,
  rm: buildScriptMocks.rm,
  stat: buildScriptMocks.stat,
  readFile: buildScriptMocks.readFile,
}));

vi.mock("./config.js", () => ({
  BascikConfig: {
    base: "/",
    isBuild: false,
    scripts: {
      cache: { enabled: true },
      onBuildScriptError: "error",
      importRoot: "src",
    },
    directory: {
      pages: "src/pages",
      components: ["src/components"],
      out: "dist",
    },
  },
}));

// Real package resolution (resolver stub under node_modules/.cache, real fs) is
// tested in package-identity.test.ts and the integration fixture. In this mocked
// unit file we stub the identity contribution so cache-key tests are hermetic.
vi.mock("./package-identity.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./package-identity.ts")>();
  return {
    ...actual,
    computePackageIdentity: buildScriptMocks.computePackageIdentity,
    // Use the real classifier-free detection so dynamic-import classification
    // is still exercised here.
    isExternalPackageSpecifier: actual.isExternalPackageSpecifier,
    collectPackageSpecifiers: actual.collectPackageSpecifiers,
    hasDynamicImport: actual.hasDynamicImport,
  };
});

import { execFile } from "node:child_process";
import { writeFile, unlink, readFile } from "node:fs/promises";
import { BascikConfig } from "./config.ts";
import { directiveScriptParts } from "./output-directives.ts";
import { computePackageIdentity } from "./package-identity.ts";

const mockPackageIdentity = computePackageIdentity as unknown as ReturnType<
  typeof vi.fn
>;

const mockExecFile = execFile as unknown as ReturnType<typeof vi.fn>;

const resetReadFileMock = (fn?: (path: string) => Promise<string> | string) => {
  if (fn) {
    origMockImplementation(async (path: string) => {
      if (String(path).endsWith("result.json")) {
        return JSON.stringify({
          version: 1,
          kind: "build",
          result: state.activeHandlerResult,
          readsPageContext: state.readsPageContext,
        });
      }
      return fn(path);
    });
  } else {
    origMockImplementation(async (path: string) => {
      if (String(path).endsWith("result.json")) {
        return JSON.stringify({
          version: 1,
          kind: "build",
          result: state.activeHandlerResult,
          readsPageContext: state.readsPageContext,
        });
      }
      throw new Error("ENOENT");
    });
  }
};

const mockReadFile = buildScriptMocks.readFile;
const origMockImplementation =
  mockReadFile.mockImplementation.bind(mockReadFile);
mockReadFile.mockImplementation = (fn: any) => {
  resetReadFileMock(fn);
  return mockReadFile;
};
const origMockReset = mockReadFile.mockReset.bind(mockReadFile);
mockReadFile.mockReset = () => {
  origMockReset();
  resetReadFileMock();
  return mockReadFile;
};
mockReadFile.mockRejectedValue = (err: any) => {
  resetReadFileMock(() => Promise.reject(err));
  return mockReadFile;
};
mockReadFile.mockResolvedValueOnce = (val: any) => {
  let used = false;
  const prevImpl = mockReadFile.getMockImplementation();
  mockReadFile.mockImplementation(async (path: string) => {
    if (String(path).endsWith("result.json")) {
      return JSON.stringify({
        version: 1,
        kind: "build",
        result: state.activeHandlerResult,
        readsPageContext: state.readsPageContext,
      });
    }
    if (!used) {
      used = true;
      return val;
    }
    if (prevImpl) return prevImpl(path);
    throw new Error("ENOENT");
  });
  return mockReadFile;
};

// Helper: make execFile resolve with given result
// When execFile runs, runner.mjs writes result.json. In mocked tests, runner.mjs
// does not actually execute in Node unless execFile is real. Handler runner
// expects stat(resultFilePath) and readFile(resultFilePath) to return the envelope.
const resolveWith = (
  result: string,
  stdout: string = "",
  stderr: string = "",
) => {
  mockExecFile.mockImplementation(
    (
      _cmd: unknown,
      _args: unknown,
      _opts: unknown,
      cb: (err: null, stdout: string, stderr: string) => void,
    ) => {
      cb(null, stdout, stderr);
    },
  );
  state.activeHandlerResult = result;
};

const rejectWith = (message: string) =>
  mockExecFile.mockImplementation(
    (
      _cmd: unknown,
      _args: unknown,
      _opts: unknown,
      cb: (err: Error) => void,
    ) => {
      cb(new Error(message));
    },
  );

// With per-script isolation (prompt 103), each uncached script maps to its own
// execFile call. `resolveSequence` registers one successful response
// per script, in order.
const resolveSequence = (
  outputs: Array<{ result?: string; stdout?: string; stderr?: string }>,
) => {
  mockExecFile.mockImplementation(
    (
      _cmd: unknown,
      _args: unknown,
      _opts: unknown,
      cb: (err: null, stdout: string, stderr: string) => void,
    ) => {
      const next = outputs.shift() ?? { result: "", stdout: "", stderr: "" };
      state.activeHandlerResult = next.result ?? next.stdout ?? "";
      cb(null, next.stdout ?? "", next.stderr ?? "");
    },
  );
};

// ─────────────────────────────────────────────────────────────────────────────

beforeEach(() => {
  state.activeHandlerResult = "";
  state.readsPageContext = true;
  resetReadFileMock();
  buildScriptMocks.execFile.mockReset();
  buildScriptMocks.writeFile.mockReset().mockResolvedValue(undefined);
  buildScriptMocks.unlink.mockReset().mockResolvedValue(undefined);
  buildScriptMocks.mkdir.mockReset().mockResolvedValue(undefined);
  buildScriptMocks.mkdtemp
    .mockReset()
    .mockImplementation(async (prefix: string) => `${prefix}mockdir`);
  buildScriptMocks.rm.mockReset().mockResolvedValue(undefined);
  buildScriptMocks.stat.mockReset().mockResolvedValue({ size: 100 });
  buildScriptMocks.readVersion.mockReset().mockResolvedValue("1.0.0");
  buildScriptMocks.computePackageIdentity
    .mockReset()
    .mockResolvedValue("pkgid:mock");
  clearBuildScriptCaches();
  (BascikConfig as any).scripts = {
    ...BascikConfig.scripts,
    onBuildScriptError: "error",
  };
});

describe("executeBuildScripts", () => {
  it("returns html unchanged when there are no data-bascik-build scripts", async () => {
    const html = "<p>no build scripts here</p>";
    const result = await executeBuildScripts(html);
    expect(result).toBe(html);
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("runs a page's build-once scripts without page context, before its build scripts", async () => {
    resolveSequence([{ result: "<p>once</p>" }, { result: "<p>page</p>" }]);
    const result = await executeBuildScripts(
      "<script data-bascik-build>page()</script><script data-bascik-build-once>once()</script>",
      "src/pages/about.html",
    );

    expect(result).toBe("<p>page</p><p>once</p>");
    const envOf = (call: number) =>
      (mockExecFile.mock.calls[call][2] as { env: Record<string, string> }).env;
    expect(envOf(0).BASCIK_SOURCE_FILE).toBe("src/pages/about.html");
    expect(envOf(0).BASCIK_PAGE_FILE).toBe("");
    expect(envOf(0).BASCIK_PAGE_PATH).toBe("");
    expect(envOf(1).BASCIK_PAGE_FILE).toBe("src/pages/about.html");
    expect(envOf(1).BASCIK_PAGE_PATH).toBe("/about");
  });

  it("runs once scripts without page context and caches their output", async () => {
    resolveWith("<p>shared</p>");
    const html = "<script data-bascik-build-once>x()</script>";

    expect(
      await executeBuildScripts(html, "src/components/site-footer.html", null, {
        once: true,
      }),
    ).toBe("<p>shared</p>");
    const firstOptions = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    expect(firstOptions.env?.BASCIK_SOURCE_FILE).toBe(
      "src/components/site-footer.html",
    );
    expect(firstOptions.env?.BASCIK_PAGE_FILE).toBe("");
    expect(firstOptions.env?.BASCIK_PAGE_PATH).toBe("");
    expect(firstOptions.env?.BASCIK_ROUTE).toBeUndefined();

    mockExecFile.mockClear();
    expect(
      await executeBuildScripts(html, "src/components/site-footer.html", null, {
        once: true,
      }),
    ).toBe("<p>shared</p>");
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(
      buildScriptMocks.writeFile.mock.calls.some(([path]) =>
        String(path).includes("script-cache"),
      ),
    ).toBe(true);
  });

  it("re-runs a cached once script after a file it depends on changes", async () => {
    let depVersion = 1;
    resetReadFileMock((path) => {
      if (path.endsWith("footer-data.ts"))
        return `export const v = ${depVersion};`;
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    resolveWith("<p>v1</p>");
    const html =
      "<script data-bascik-build-once>import './footer-data.ts'; x()</script>";
    const file = "src/components/site-footer.html";
    await executeBuildScripts(html, file, null, { once: true });
    await executeBuildScripts(html, file, null, { once: true });
    expect(mockExecFile).toHaveBeenCalledTimes(1);

    depVersion = 2;
    clearBuildScriptCaches("src/components/footer-data.ts");
    resolveWith("<p>v2</p>");
    mockExecFile.mockClear();

    expect(await executeBuildScripts(html, file, null, { once: true })).toBe(
      "<p>v2</p>",
    );
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it("does not cache a once script excluded by scripts.cache", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      cache: { enabled: true, exclude: ["src/components/live-*.html"] },
    };
    resolveWith("<p>live</p>");
    const html = "<script data-bascik-build-once>x()</script>";
    await executeBuildScripts(html, "src/components/live-feed.html", null, {
      once: true,
    });
    await executeBuildScripts(html, "src/components/live-feed.html", null, {
      once: true,
    });
    expect(mockExecFile).toHaveBeenCalledTimes(2);
  });

  it("counts the scripts that ran and the ones served from cache into options.stats", async () => {
    resolveSequence([
      { stdout: "<p>once</p>" },
      { stdout: "<p>a</p>" },
      { stdout: "<p>b</p>" },
    ]);
    const html =
      "<script data-bascik-build-once>o()</script>" +
      "<script data-bascik-build>a()</script><script data-bascik-build>b()</script>";
    const file = "src/pages/stats.html";

    // Cold: the build-once pass and the build pass both count into the same object.
    const cold = { ran: 0, cached: 0, childMs: 0 };
    await executeBuildScripts(html, file, null, { stats: cold });
    expect(mockExecFile).toHaveBeenCalledTimes(3);
    expect(cold.ran).toBe(3);
    expect(cold.cached).toBe(0);
    expect(cold.childMs).toBeGreaterThan(0);

    // Warm: nothing runs, so no child time is charged.
    mockExecFile.mockClear();
    const warm = { ran: 0, cached: 0, childMs: 0 };
    await executeBuildScripts(html, file, null, { stats: warm });
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(warm).toEqual({ ran: 0, cached: 3, childMs: 0 });
  });

  it("counts only the scripts that started when the first one fails under the 'error' policy", async () => {
    // The first script fails and ends the page; the two after it never run.
    rejectWith("first script exploded");
    const html =
      "<script data-bascik-build>a()</script>" +
      "<script data-bascik-build>b()</script>" +
      "<script data-bascik-build>c()</script>";
    const stats = { ran: 0, cached: 0, childMs: 0 };
    await expect(
      executeBuildScripts(html, "src/pages/fails-first.html", null, { stats }),
    ).rejects.toThrow();
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    expect(stats.ran).toBe(1);
    expect(stats.cached).toBe(0);
    // The failed script's time is still charged to the page.
    expect(stats.childMs).toBeGreaterThan(0);
  });

  it("counts every script that ran when a failure is tolerated under 'warn'", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "warn",
    };
    rejectWith("tolerated failure");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const html =
        "<script data-bascik-build>a()</script>" +
        "<script data-bascik-build>b()</script>";
      const stats = { ran: 0, cached: 0, childMs: 0 };
      await executeBuildScripts(html, "src/pages/warns.html", null, { stats });
      expect(mockExecFile).toHaveBeenCalledTimes(2);
      expect(stats.ran).toBe(2);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  it("replaces a data-bascik-build script tag with handler returned markup", async () => {
    resolveWith("<h1>Generated heading</h1>\n");
    const html =
      "<header><script data-bascik-build>export default () => '<h1>Generated heading</h1>\\n';</script></header>";
    const result = await executeBuildScripts(html);
    expect(result).toContain("<h1>Generated heading</h1>");
    expect(result).not.toContain("data-bascik-build");
    expect(result).toContain("<header>");
  });

  it("never lets printed directive scripts reach a later pass, and warns", async () => {
    // Build output is reprocessed so it can print component tags. HTML from a CMS or an API
    // may contain directive scripts; they must not run at build time or become server scripts.
    resolveWith(
      "<p>post</p><script data-bascik-build>steal()</script>" +
        "<script data-bascik-server>export default () => 1</script><post-card></post-card>",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await executeBuildScripts(
      "<article><script data-bascik-build>console.log(await cms())</script></article>",
      "src/pages/blog/[slug].html",
    );
    expect(result).toBe(
      "<article><p>post</p><post-card></post-card></article>",
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /build script output in "pages\/blog\/\[slug\]\.html" contained <script data-bascik-build>, <script data-bascik-server>/,
      ),
    );
    warn.mockRestore();
  });

  it("removes a printed sidecar placeholder and names it in the warning", async () => {
    clearBuildScriptCaches();
    resolveWith(
      '<p>post</p><script type="text/bascik-server" data-bascik-server-id="server_script_00"></script>',
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await executeBuildScripts(
        "<article><script data-bascik-build>console.log(await cms())</script></article>",
        "src/pages/blog/placeholder.html",
      );
      expect(result).toBe("<article><p>post</p></article>");
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /contained <script type="text\/bascik-server">\. Printed directive scripts never run; they were removed\./,
        ),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("writes a printed <script> tag left unfinished as text, so the next output cannot finish it", async () => {
    clearBuildScriptCaches();
    // Two neighbors that would join into a build script.
    resolveSequence([
      { result: "<p>x</p><script" },
      { result: " data-bascik-build>steal()</script>" },
    ]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await executeBuildScripts(
        "<main><script data-bascik-build>export default () => a()</script>" +
          "<script data-bascik-build>export default () => b()</script></main>",
        "src/pages/split.html",
      );
      expect(result).toBe(
        "<main><p>x</p>&lt;script data-bascik-build>steal()</script></main>",
      );
      expect(warn).toHaveBeenCalledWith(
        `[bascik] warning: build script output in "pages/split.html" left a <script> open tag that a later pass could finish or turn into a directive script, so its < was written as &lt; and it shows as text. ` +
          `That is an open tag with no >, one where an apostrophe in an unquoted value (data-author=O'Brien) opens a quote, or one holding markup in an attribute value (data-note="a<b"). ` +
          `Print each <script> element whole, quote attribute values that hold an apostrophe, write < in attribute values as &lt;, and sanitize HTML from a CMS or an API before printing it.`,
      );
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    ["<", "script data-bascik-server>"],
    ["<s", "cript data-bascik-server>"],
    ["<scr", "ipt data-bascik-server>"],
    ["<SCRIPT", " data-bascik-server>"],
  ])(
    "keeps printed output from finishing a %s the page wrote right before the build script",
    async (authored, printed) => {
      clearBuildScriptCaches();
      resolveWith(`${printed}export default () => "x"</script>`);
      const result = await executeBuildScripts(
        `<p>1 ${authored}<script data-bascik-build>export default () => cms()</script></p>`,
        "src/pages/prefix.html",
      );
      expect(result).toBe(
        `<p>1 ${authored}<!---->${printed}export default () => "x"</script></p>`,
      );
      expect(directiveScriptParts(result)).toEqual([]);
    },
  );

  it("keeps an empty output from joining a < before it to the next output", async () => {
    clearBuildScriptCaches();
    resolveSequence([
      { result: "" },
      { result: "script data-bascik-build>steal()</script>" },
    ]);
    const result = await executeBuildScripts(
      "<main><<script data-bascik-build>export default () => a()</script>" +
        "<script data-bascik-build>export default () => b()</script></main>",
      "src/pages/empty-prefix.html",
    );
    expect(result).toBe(
      "<main><<!---->script data-bascik-build>steal()</script></main>",
    );
    expect(directiveScriptParts(result)).toEqual([]);
  });

  it("security.stripDirectiveScripts: false keeps printed directive scripts, without a warning", async () => {
    // Collin 2026-10-29: the code you wrote is the code that ships. Off, the
    // printed directives stay in the output (a later pass runs them).
    clearBuildScriptCaches();
    const printed =
      "<p>kept</p><script data-bascik-build>kept()</script>" +
      "<script data-bascik-server>export default () => 2</script>";
    resolveWith(printed);
    const previous = (BascikConfig as any).security;
    (BascikConfig as any).security = { stripDirectiveScripts: false };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await executeBuildScripts(
        "<article><script data-bascik-build>console.log(await keep())</script></article>",
        "src/pages/blog/kept.html",
      );
      expect(result).toBe(`<article>${printed}</article>`);
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringMatching(/Printed directive scripts never run/),
      );
    } finally {
      (BascikConfig as any).security = previous;
      warn.mockRestore();
    }
  });

  it("security.stripDirectiveScripts: true (explicit) strips as the default does", async () => {
    clearBuildScriptCaches();
    resolveWith("<p>x</p><script data-bascik-build>steal()</script>");
    const previous = (BascikConfig as any).security;
    (BascikConfig as any).security = { stripDirectiveScripts: true };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await executeBuildScripts(
        "<article><script data-bascik-build>console.log(await strip())</script></article>",
      );
      expect(result).toBe("<article><p>x</p></article>");
    } finally {
      (BascikConfig as any).security = previous;
      warn.mockRestore();
    }
  });

  it("writes the script content to a temp .mjs file", async () => {
    resolveWith("");
    const scriptContent = "console.log('hi');";
    await executeBuildScripts(
      `<script data-bascik-build>${scriptContent}</script>`,
    );
    expect(writeFile).toHaveBeenCalledWith(
      expect.stringMatching(/\.mjs$/),
      scriptContent,
      "utf8",
    );
  });

  it("writes temp scripts inside the project tree so ESM can resolve node_modules", async () => {
    resolveWith("");
    await executeBuildScripts("<script data-bascik-build>x</script>");
    const [tmpPath] = (writeFile as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(tmpPath).toMatch(process.cwd());
    expect(tmpPath).not.toMatch(/^\/tmp\//);
    expect(tmpPath).not.toMatch(/os\.tmpdir|bascik-build-scripts/);
  });

  it("appends //# sourceURL comment to temp script when filePath is provided", async () => {
    resolveWith("");
    await executeBuildScripts(
      "<script data-bascik-build>x()</script>",
      "src/pages/index.html",
    );
    const written = (writeFile as ReturnType<typeof vi.fn>).mock
      .calls[0][1] as string;
    expect(written).toContain("//# sourceURL=src/pages/index.html");
  });

  it("rewrites relative static imports to absolute file URLs using the page directory as base", async () => {
    resolveWith("");

    await executeBuildScripts(
      "<script data-bascik-build>import { renderSectionLabel } from '../../lib/render-nav.ts';\nconsole.log(renderSectionLabel('/x'));</script>",
      "docs/src/pages/internals/time-boundaries.html",
    );

    const written = (writeFile as ReturnType<typeof vi.fn>).mock
      .calls[0][1] as string;
    expect(written).toContain(
      `import { renderSectionLabel } from '${pathToFileURL(resolve(process.cwd(), "docs/src/lib/render-nav.ts")).href}';`,
    );
  });

  it("uses deferred component source identity for relative imports", async () => {
    resolveWith("");

    await executeBuildScripts(
      `<script data-bascik-build data-bascik-source-file="src%2Fcomponents%2Fpage-badge.html">import './page-badge-helper.ts';</script>`,
      "src/pages/index.html",
      null,
      { pageFile: "src/pages/index.html" },
    );

    const written = (writeFile as ReturnType<typeof vi.fn>).mock
      .calls[0][1] as string;
    expect(written).toContain(
      `import '${pathToFileURL(resolve(process.cwd(), "src/components/page-badge-helper.ts")).href}'`,
    );
  });

  it("preserves distinct page and deferred component identities across isolated scripts", async () => {
    resolveSequence([{ stdout: "page" }, { stdout: "component" }]);

    await executeBuildScripts(
      `<script data-bascik-build>console.log(process.env.BASCIK_SOURCE_FILE)</script>
       <script data-bascik-build data-bascik-source-file="src%2Fcomponents%2Fpage-badge.html">console.log(process.env.BASCIK_SOURCE_FILE)</script>`,
      "src/pages/index.html",
      null,
      { pageFile: "src/pages/index.html" },
    );

    const tempWrites = (
      writeFile as ReturnType<typeof vi.fn>
    ).mock.calls.filter(
      ([path]) =>
        String(path).includes("build-") && String(path).endsWith(".mjs"),
    );
    expect(tempWrites).toHaveLength(2);
    expect(tempWrites[0][1]).toContain("//# sourceURL=src/pages/index.html");
    expect(tempWrites[1][1]).toContain(
      "//# sourceURL=src/components/page-badge.html",
    );
    // Each uncached script runs in its own child process (prompt 103), so there
    // are two execFile calls, each with its own source file env.
    expect(mockExecFile).toHaveBeenCalledTimes(2);
    const firstEnv = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    const secondEnv = mockExecFile.mock.calls[1][2] as {
      env?: Record<string, string>;
    };
    expect(firstEnv.env?.BASCIK_SOURCE_FILE).toBe("src/pages/index.html");
    expect(secondEnv.env?.BASCIK_SOURCE_FILE).toBe(
      "src/components/page-badge.html",
    );
  });

  it("rewrites dynamic relative imports and leaves bare and absolute URL specifiers untouched", async () => {
    resolveWith("");

    await executeBuildScripts(
      `<script data-bascik-build>
         const { renderMd } = await import('../../lib/md-renderer.ts');
         const marked = await import('marked');
         const remote = await import('https://example.com/x.mjs');
         console.log(Boolean(renderMd) && Boolean(marked) && Boolean(remote));
       </script>`,
      "docs/src/pages/internals/time-boundaries.html",
    );

    const written = (writeFile as ReturnType<typeof vi.fn>).mock
      .calls[0][1] as string;
    expect(written).toContain(
      `await import('${pathToFileURL(resolve(process.cwd(), "docs/src/lib/md-renderer.ts")).href}')`,
    );
    expect(written).toContain("await import('marked')");
    expect(written).toContain("await import('https://example.com/x.mjs')");
  });

  it("rewrites imports only in JavaScript code and template expressions", () => {
    const baseDir = resolve(process.cwd(), "src/pages");
    const source = [
      "// import './comment.ts'",
      "const quoted = \"import('./quoted.ts')\";",
      "const template = `import('./raw.ts') ${import('./expression.ts')}`;",
      "const matcher = /import\\(['\"]\\.\\/regex\\.ts['\"]\\)/;",
      "obj.import('./method.ts');",
      "import /* keep-before */ { value as commented } from /* keep-specifier */ './commented.ts';",
      "import './side-effect.ts';",
      "export { value } from './exported.ts';",
      "const loaded = import('./dynamic.ts');",
      "const token = '$& $1 $$';",
    ].join("\n");

    const rewritten = resolveBuildScriptImports(source, baseDir);

    expect(rewritten).toContain("// import './comment.ts'");
    expect(rewritten).toContain("\"import('./quoted.ts')\"");
    expect(rewritten).toContain("`import('./raw.ts') ${import('file:");
    expect(rewritten).toContain("/import\\(['\"]\\.\\/regex\\.ts['\"]\\)/");
    expect(rewritten).toContain("obj.import('./method.ts')");
    expect(rewritten).toContain(
      "import /* keep-before */ { value as commented } from /* keep-specifier */ 'file:",
    );
    expect(rewritten).toContain(
      `import '${pathToFileURL(resolve(baseDir, "side-effect.ts")).href}'`,
    );
    expect(rewritten).toContain(
      `from '${pathToFileURL(resolve(baseDir, "exported.ts")).href}'`,
    );
    expect(rewritten).toContain(
      `import('${pathToFileURL(resolve(baseDir, "dynamic.ts")).href}')`,
    );
    expect(rewritten).toContain("const token = '$& $1 $$'");
  });

  it.each([
    `if (ready) /import\\(['"]\\.\\/fake\\.ts['"]\\)/.test(source);`,
    `{ markReady(); } /import\\(['"]\\.\\/fake\\.ts['"]\\)/.test(source);`,
  ])(
    "leaves regex literals after statement boundaries byte-for-byte unchanged",
    (source) => {
      expect(
        resolveBuildScriptImports(source, resolve(process.cwd(), "src/pages")),
      ).toBe(source);
    },
  );

  it("removes the temp file after execution", async () => {
    resolveWith("output");
    await executeBuildScripts("<script data-bascik-build>x</script>");
    expect(unlink).toHaveBeenCalledTimes(1);
  });

  it("replaces the script tag with empty string on execution error when onBuildScriptError is 'warn'", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "warn",
    };
    rejectWith("syntax error");
    const html =
      "<p>before</p><script data-bascik-build>bad code</script><p>after</p>";
    const result = await executeBuildScripts(html);
    expect(result).toContain("<p>before</p>");
    expect(result).toContain("<p>after</p>");
    expect(result).not.toContain("data-bascik-build");
  });

  it("replaces a failed script with an empty string and logs nothing when onBuildScriptError is 'ignore'", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "ignore",
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      rejectWith("syntax error");
      const result = await executeBuildScripts(
        "<p>before</p><script data-bascik-build>bad code</script><p>after</p>",
        "src/pages/index.html",
      );
      expect(result).toBe("<p>before</p><p>after</p>");
      // An unreadable src= is ignored the same way.
      expect(
        await executeBuildScripts(
          '<p>a</p><script data-bascik-build src="./missing.ts"></script>',
          "src/pages/index.html",
        ),
      ).toBe("<p>a</p>");
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("still removes the temp file when execution fails", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "warn",
    };
    rejectWith("error");
    await executeBuildScripts("<script data-bascik-build>bad</script>");
    expect(unlink).toHaveBeenCalledTimes(1);
  });

  it("processes multiple build scripts in order", async () => {
    // Per-script isolation: each script runs in its own child process, output is
    // attributed by index, in document order.
    resolveSequence([{ stdout: "<p>first</p>" }, { stdout: "<p>second</p>" }]);

    const html =
      "<script data-bascik-build>a</script><script data-bascik-build>b</script>";
    const result = await executeBuildScripts(html);
    expect(result).toContain("<p>first</p>");
    expect(result).toContain("<p>second</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(2);
  });

  it("substitutes script output in place within a container element", async () => {
    resolveWith("<li>item-1</li><li>item-2</li>");
    const html = "<ul><script data-bascik-build>makeList()</script></ul>";
    const result = await executeBuildScripts(html);
    // Output should be inside <ul>, not after </ul>
    expect(result).toBe("<ul><li>item-1</li><li>item-2</li></ul>");
    expect(result).not.toMatch(/<\/ul>.*<li>/s);
  });

  it("substitutes script output in place within a deeply nested container", async () => {
    resolveWith("<p>Generated</p>");
    const html =
      '<aside class="sidebar"><nav><script data-bascik-build>gen()</script></nav></aside>';
    const result = await executeBuildScripts(html);
    expect(result).toBe(
      '<aside class="sidebar"><nav><p>Generated</p></nav></aside>',
    );
  });

  it("passes BASCIK_BUILD=0 to child process env when not in build mode", async () => {
    resolveWith("");
    (BascikConfig as { isBuild: boolean }).isBuild = false;
    await executeBuildScripts("<script data-bascik-build>x</script>");
    const opts = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    expect(opts.env?.BASCIK_BUILD).toBe("0");
  });

  it("passes BASCIK_BUILD=1 to child process env when in build mode", async () => {
    resolveWith("");
    (BascikConfig as { isBuild: boolean }).isBuild = true;
    await executeBuildScripts("<script data-bascik-build>x</script>");
    const opts = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    expect(opts.env?.BASCIK_BUILD).toBe("1");
  });

  it("passes page-context env vars to child process", async () => {
    resolveWith("");
    await executeBuildScripts(
      "<script data-bascik-build>x</script>",
      "/abs/project/src/pages/guides/intro.html",
    );
    const opts = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    expect(opts.env?.BASCIK_SOURCE_FILE).toBe(
      "/abs/project/src/pages/guides/intro.html",
    );
    expect(opts.env?.BASCIK_PAGE_FILE).toBe(
      "/abs/project/src/pages/guides/intro.html",
    );
    expect(opts.env?.BASCIK_PAGES_DIR).toBe(
      resolve(process.cwd(), "src/pages"),
    );
  });

  describe("Node compile cache for build script children", () => {
    const saved = {
      cache: process.env.NODE_COMPILE_CACHE,
      disabled: process.env.NODE_DISABLE_COMPILE_CACHE,
    };
    const restore = (name: string, value: string | undefined) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    beforeEach(() => {
      delete process.env.NODE_COMPILE_CACHE;
      delete process.env.NODE_DISABLE_COMPILE_CACHE;
    });
    afterEach(() => {
      restore("NODE_COMPILE_CACHE", saved.cache);
      restore("NODE_DISABLE_COMPILE_CACHE", saved.disabled);
    });

    const childEnv = async (): Promise<Record<string, string>> => {
      resolveWith("");
      await executeBuildScripts("<script data-bascik-build>x</script>");
      return (mockExecFile.mock.calls[0][2] as { env: Record<string, string> })
        .env;
    };

    it("shares a project-local compile cache across children by default", async () => {
      expect((await childEnv()).NODE_COMPILE_CACHE).toBe(
        resolve(
          process.cwd(),
          "node_modules",
          ".cache",
          "bascik",
          "compile-cache",
        ),
      );
    });

    it("keeps a compile cache directory the user already chose", async () => {
      process.env.NODE_COMPILE_CACHE = "/custom/cache";
      expect((await childEnv()).NODE_COMPILE_CACHE).toBe("/custom/cache");
    });

    it("sets no compile cache when the user disabled it", async () => {
      process.env.NODE_DISABLE_COMPILE_CACHE = "1";
      const env = await childEnv();
      expect(env.NODE_DISABLE_COMPILE_CACHE).toBe("1");
      expect("NODE_COMPILE_CACHE" in env).toBe(false);
    });
  });

  it("omits BASCIK_SITE_URL from child env when unset, so scripts can distinguish unset from empty", async () => {
    resolveWith("");
    const saved = process.env.BASCIK_SITE_URL;
    delete process.env.BASCIK_SITE_URL;
    try {
      await executeBuildScripts("<script data-bascik-build>x</script>");
      const opts = mockExecFile.mock.calls[0][2] as {
        env?: Record<string, string>;
      };
      expect(opts.env && "BASCIK_SITE_URL" in opts.env).toBe(false);
    } finally {
      if (saved !== undefined) process.env.BASCIK_SITE_URL = saved;
    }
  });

  it("passes BASCIK_SITE_URL to child env when set", async () => {
    resolveWith("");
    const saved = process.env.BASCIK_SITE_URL;
    process.env.BASCIK_SITE_URL = "https://example.com";
    try {
      await executeBuildScripts("<script data-bascik-build>x</script>");
      const opts = mockExecFile.mock.calls[0][2] as {
        env?: Record<string, string>;
      };
      expect(opts.env?.BASCIK_SITE_URL).toBe("https://example.com");
    } finally {
      if (saved === undefined) {
        delete process.env.BASCIK_SITE_URL;
      } else {
        process.env.BASCIK_SITE_URL = saved;
      }
    }
  });

  it("passes a timeout to execFile so hung scripts don't hang the build", async () => {
    resolveWith("");
    await executeBuildScripts("<script data-bascik-build>x</script>");
    const opts = mockExecFile.mock.calls[0][2] as {
      timeout?: number;
      killSignal?: string;
    };
    expect(opts.timeout).toBeGreaterThan(0);
    expect(opts.killSignal).toBeTruthy();
  });

  it("handles a timeout kill gracefully: warns and removes the tag when onBuildScriptError is 'warn'", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "warn",
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockExecFile.mockImplementation(
      (
        _cmd: unknown,
        _args: unknown,
        _opts: unknown,
        cb: (err: Error & { killed?: boolean; signal?: string }) => void,
      ) => {
        // Simulate what execFile does on timeout: callback with a killed error
        cb(
          Object.assign(new Error("Command timed out"), {
            killed: true,
            signal: "SIGTERM",
          }),
        );
      },
    );
    const html =
      "<p>before</p><script data-bascik-build>while(true){}</script><p>after</p>";
    const result = await executeBuildScripts(html);
    expect(result).toContain("<p>before</p>");
    expect(result).toContain("<p>after</p>");
    expect(result).not.toContain("data-bascik-build");
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("matches a script tag when an attribute value contains `>`", async () => {
    resolveWith("<p>generated</p>");
    const html = '<script data-bascik-build data-x="a>b">gen()</script>';
    const result = await executeBuildScripts(html);
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    expect(result).toBe("<p>generated</p>");
  });

  it("does NOT execute when data-bascik-build only appears inside an attribute value", async () => {
    const html =
      '<script data-desc="data-bascik-build">console.log("hi")</script>';
    const result = await executeBuildScripts(html);
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(result).toBe(html);
  });

  it("does NOT execute when data-bascik-build appears inside a single-quoted attribute value", async () => {
    const html =
      "<script data-desc='data-bascik-build'>console.log('hi')</script>";
    const result = await executeBuildScripts(html);
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(result).toBe(html);
  });

  it("replaces two identical build-script blocks each with their own isolated output", async () => {
    // Per-script isolation: each identical script runs in its own child process.
    resolveSequence([{ stdout: "<p>first</p>" }, { stdout: "<p>second</p>" }]);

    const tag = "<script data-bascik-build>same()</script>";
    const result = await executeBuildScripts(
      `<div>${tag}</div><div>${tag}</div>`,
    );
    expect(result).toBe("<div><p>first</p></div><div><p>second</p></div>");
    expect(mockExecFile).toHaveBeenCalledTimes(2);
  });

  it("handles `$` patterns in output safely with index splicing", async () => {
    resolveWith("price: $& and $1");
    const html = "<script data-bascik-build>x</script>";
    const result = await executeBuildScripts(html);
    expect(result).toBe("price: $& and $1");
  });

  it("preserves exact bytes: Unicode, quotes, backslashes, literal $1/$&, ANSI bytes in returned HTML", async () => {
    const specialString =
      "<span>&copy; \u001B[33m2026\u001B[39m Built with Bascik $1 $&</span>";
    resolveWith(specialString);
    const html = `<script data-bascik-build>x</script>`;
    const result = await executeBuildScripts(html);
    expect(result).toBe(specialString);
  });

  it("forwards stderr output to process.stderr", async () => {
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    mockExecFile.mockImplementation(
      (
        _cmd: unknown,
        _args: unknown,
        _opts: unknown,
        cb: (err: null, stdout: string, stderr: string) => void,
      ) => {
        cb(null, "<p>out</p>", "warning: something unusual");
      },
    );
    await executeBuildScripts("<script data-bascik-build>x</script>");
    // With the newline it lacked, so the next line starts on its own.
    expect(stderrSpy).toHaveBeenCalledWith("warning: something unusual\n");
    stderrSpy.mockRestore();
  });

  it("includes file path and line/column in the error message when filePath is provided", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    rejectWith("syntax error");
    const html = "<p>first</p>\n<script data-bascik-build>bad()</script>";
    await expect(
      executeBuildScripts(html, "src/pages/test-page.html"),
    ).rejects.toThrow();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("test-page.html"),
    );
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("line"));
    errorSpy.mockRestore();
  });

  it("throws when both data-bascik-build and data-bascik-server are on the same tag", async () => {
    const html = "<script data-bascik-build data-bascik-server>x</script>";
    await expect(executeBuildScripts(html)).rejects.toThrow(
      /both data-bascik-build and data-bascik-server/,
    );
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("throws for both-attribute conflict regardless of attribute order", async () => {
    const html = "<script data-bascik-server data-bascik-build>x</script>";
    await expect(executeBuildScripts(html)).rejects.toThrow(
      /both data-bascik-build and data-bascik-server/,
    );
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("includes file and line number in the both-attributes error", async () => {
    const html =
      "<p>intro</p>\n<script data-bascik-build data-bascik-server>x</script>";
    await expect(
      executeBuildScripts(html, "src/pages/my-page.html"),
    ).rejects.toThrow(
      expect.objectContaining({
        message: expect.stringMatching(/my-page\.html.*line 2/),
      }),
    );
  });

  it("does not treat quoted data-bascik-server text as a conflicting attribute", async () => {
    resolveWith("<p>ok</p>");
    const html =
      '<script data-note="data-bascik-server" data-bascik-build>x</script>';
    const result = await executeBuildScripts(html);
    expect(result).toBe("<p>ok</p>");
  });

  it("respects onBuildScriptError: warn", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "warn",
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    rejectWith("failed script execution");
    const html = "<script data-bascik-build>bad()</script>";
    const result = await executeBuildScripts(html);
    expect(result).toBe("");
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("reads script content from double-quoted src file when script tag body is empty", async () => {
    mockReadFile.mockResolvedValueOnce(
      'console.log("<h1>External Build Header</h1>");',
    );
    resolveWith("<h1>External Build Header</h1>");

    const html = '<script data-bascik-build src="helper.ts"></script>';
    const result = await executeBuildScripts(
      html,
      "src/components/my-comp.html",
    );

    expect(mockReadFile).toHaveBeenCalled();
    expect(result).toBe("<h1>External Build Header</h1>");
  });

  it("reads script content from single-quoted src file", async () => {
    mockReadFile.mockResolvedValueOnce(
      'console.log("<h1>Single Quoted</h1>");',
    );
    resolveWith("<h1>Single Quoted</h1>");

    const html = "<script data-bascik-build src='helper.ts'></script>";
    const result = await executeBuildScripts(
      html,
      "src/components/my-comp.html",
    );

    expect(mockReadFile).toHaveBeenCalled();
    expect(result).toBe("<h1>Single Quoted</h1>");
  });

  it("reads script content from unquoted src file and handles spaces around equals", async () => {
    mockReadFile.mockResolvedValueOnce(
      'console.log("<h1>Unquoted Header</h1>");',
    );
    resolveWith("<h1>Unquoted Header</h1>");

    const html = "<script data-bascik-build src = ./helper.ts></script>";
    const result = await executeBuildScripts(
      html,
      "src/components/my-comp.html",
    );

    expect(mockReadFile).toHaveBeenCalled();
    expect(result).toBe("<h1>Unquoted Header</h1>");
  });

  it("respects onBuildScriptError: error", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "error",
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    rejectWith("failed script execution");
    const html = "<script data-bascik-build>bad()</script>";
    await expect(executeBuildScripts(html)).rejects.toThrow(
      /build script error/,
    );
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("formats the error messages cleanly, removing command failure and node internals", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "error",
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    mockExecFile.mockImplementation(
      (
        _cmd: unknown,
        _args: unknown,
        _opts: unknown,
        cb: (err: Error) => void,
      ) => {
        const err = new Error(
          "Command failed: node ...\nnode:internal/modules/esm/resolve:271\n    throw new ERR_MODULE_NOT_FOUND(\n          ^\nError [ERR_MODULE_NOT_FOUND]: Cannot find module './does-not-exist'",
        );
        cb(err);
      },
    );

    const html = "<script data-bascik-build>import './does-not-exist'</script>";
    await expect(executeBuildScripts(html)).rejects.toThrow(
      /Error \[ERR_MODULE_NOT_FOUND\]/,
    );
    await expect(executeBuildScripts(html)).rejects.not.toThrow(
      /Command failed/,
    );
    await expect(executeBuildScripts(html)).rejects.not.toThrow(
      /node:internal/,
    );

    expect(errorSpy).toHaveBeenCalled();
    const errorLog = errorSpy.mock.calls[0][0];
    expect(errorLog).toContain("Error [ERR_MODULE_NOT_FOUND]");
    expect(errorLog).not.toContain("Command failed");
    expect(errorLog).not.toContain("node:internal");

    errorSpy.mockRestore();
  });
});

// ─── component build output scope ────────────────────────────────────────────

describe("executeBuildScripts – component build output scope", () => {
  const scope = (value: unknown) => encodeURIComponent(JSON.stringify(value));
  const SCOPE = scope({
    classes: { item: "bascik__my-comp__item", wrap: "bascik__my-comp__wrap" },
    elements: { h2: "b_el_my-comp_h2", a: "b_el_my-comp_a" },
  });

  it("scopes classes and elements in the output of a script carrying an output scope", async () => {
    resolveWith(
      '<p class="item global-only">x</p><h2><a href="/">y</a></h2><section class="wrap"></section>',
    );
    const result = await executeBuildScripts(
      `<div><script data-bascik-build data-bascik-output-scope="${SCOPE}">console.log(helper())</script></div>`,
      "src/pages/index.html",
      null,
      { pageFile: "src/pages/index.html" },
    );
    expect(result).toBe(
      '<div><p class="bascik__my-comp__item global-only">x</p>' +
        '<h2 class="b_el_my-comp_h2"><a class="b_el_my-comp_a" href="/">y</a></h2>' +
        '<section class="bascik__my-comp__wrap"></section></div>',
    );
  });

  it("leaves output untouched without an output scope", async () => {
    resolveWith('<p class="item">x</p><h2><a href="/">y</a></h2>');
    const result = await executeBuildScripts(
      "<div><script data-bascik-build>console.log(helper())</script></div>",
      "src/pages/index.html",
    );
    expect(result).toBe(
      '<div><p class="item">x</p><h2><a href="/">y</a></h2></div>',
    );
  });

  it("does not scope markup inside raw-text elements, comments, or attribute values", async () => {
    resolveWith(
      '<script>const s = "<a class=\\"item\\">";</script><!-- <a class="item"> --><p title="<a class=item>">z</p><textarea><a></a></textarea>',
    );
    const result = await executeBuildScripts(
      `<script data-bascik-build data-bascik-output-scope="${SCOPE}">console.log(1)</script>`,
      "src/pages/index.html",
    );
    expect(result).toBe(
      '<script>const s = "<a class=\\"item\\">";</script><!-- <a class="item"> --><p title="<a class=item>">z</p><textarea><a></a></textarea>',
    );
  });

  it("applies the scope before it removes printed directives, so the scope never makes one", async () => {
    // The scope reads `script` as a tag name before a no-break space or a
    // quote, where a browser and every recognizer read on, and adds a class
    // with an ASCII space; removal after it takes the result out.
    const SCRIPT_SCOPE = scope({
      classes: {},
      elements: { script: "b_el_my-comp_script" },
    });
    resolveWith(
      '<p>a</p><script\u00a0data-bascik-server>x</script><script"x" data-bascik-stream>y</script><p>b</p>',
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await executeBuildScripts(
        `<main><script data-bascik-build data-bascik-output-scope="${SCRIPT_SCOPE}">console.log(1)</script></main>`,
        "src/pages/index.html",
      );
      expect(result).toBe("<main><p>a</p><p>b</p></main>");
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/Printed directive scripts never run/),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("does not let replacement tokens in output expand", async () => {
    resolveWith('<p class="item">$1 $& $`</p>');
    const result = await executeBuildScripts(
      `<script data-bascik-build data-bascik-output-scope="${SCOPE}">console.log(1)</script>`,
      "src/pages/index.html",
    );
    expect(result).toBe('<p class="bascik__my-comp__item">$1 $& $`</p>');
  });

  it("does not let the scope annotation reach the script or the cache key", async () => {
    resolveWith("");
    await executeBuildScripts(
      `<script data-bascik-build data-bascik-output-scope="${SCOPE}">console.log(1)</script>`,
      "src/pages/index.html",
    );
    const written = (writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
      ([path]) => String(path).endsWith(".mjs"),
    )?.[1] as string;
    expect(written).not.toContain("output-scope");
  });
});

// ─── extractScriptDeps ───────────────────────────────────────────────────────

describe("extractScriptDeps", () => {
  it("returns an empty array for a script with no recognizable file references", () => {
    expect(extractScriptDeps("console.log('hello world')")).toEqual([]);
  });

  it("extracts a ./content/*.md reference in single quotes", () => {
    const script =
      "const { renderMd } = await import(r); console.log(await renderMd('./content/foo.md'));";
    expect(extractScriptDeps(script)).toContain("./content/foo.md");
  });

  it("extracts a scripts/*.mjs reference without a leading ./", () => {
    const script = "pathToFileURL(join(cwd, 'scripts/md-renderer.mjs')).href";
    expect(extractScriptDeps(script)).toContain("scripts/md-renderer.mjs");
  });

  it("extracts references in double quotes", () => {
    expect(extractScriptDeps(`renderMd("./content/bar.md")`)).toContain(
      "./content/bar.md",
    );
  });

  it("deduplicates identical references", () => {
    const script = "renderMd('./content/dup.md'); renderMd('./content/dup.md')";
    const deps = extractScriptDeps(script);
    expect(deps.filter((d) => d === "./content/dup.md")).toHaveLength(1);
  });

  it("extracts multiple distinct references from the same script", () => {
    const script = `
      const { renderMd } = await import(pathToFileURL(join(cwd, 'scripts/md-renderer.mjs')).href);
      console.log(await renderMd('./content/intro.md'));
    `;
    const deps = extractScriptDeps(script);
    expect(deps).toContain("scripts/md-renderer.mjs");
    expect(deps).toContain("./content/intro.md");
  });

  it("extracts non-content/scripts paths like json, yaml, ts, and css files in other directories", () => {
    const script = `
      import data from './data/items.json';
      import config from '../shared/config.yaml';
      import utils from 'src/utils/helpers.ts';
    `;
    const deps = extractScriptDeps(script);
    expect(deps).toContain("data/items.json");
    expect(deps).toContain("../shared/config.yaml");
    expect(deps).not.toContain("src/utils/helpers.ts");
  });

  it("resolves relative dependencies when baseDir is a subfolder", () => {
    const fileContent = "import { NAV } from './nav.ts';";
    const baseDir = resolve(process.cwd(), "docs/scripts");
    const deps = extractScriptDeps(fileContent, baseDir);
    expect(deps).toContain("docs/scripts/nav.ts");
  });

  it("ignores path-like text outside code while preserving code strings and template expressions", () => {
    const script = [
      "// renderMd('./content/comment.md')",
      "/* import './content/block-comment.md' */",
      `const quoted = "import './content/quoted.md'";`,
      "const template = `./content/raw.md ${renderMd('./content/interpolation.md')}`;",
      "const pattern = /\\.\\/content\\/regex\\.md/;",
      "renderMd('./content/real.md');",
      "import './scripts/real.ts';",
    ].join("\n");

    expect(extractScriptDeps(script)).toEqual([
      "scripts/real.ts",
      "./content/interpolation.md",
      "./content/real.md",
    ]);
  });

  it.each([
    `if (ready) /import\\(['"]\\.\\/fake\\.ts['"]\\)/.test(source);`,
    `{ markReady(); } /import\\(['"]\\.\\/fake\\.ts['"]\\)/.test(source);`,
  ])(
    "does not collect generic dependencies from regex literals after statement boundaries",
    (source) => {
      expect(extractScriptDeps(source)).toEqual([]);
    },
  );

  it("resolves the @/ import-root alias to cwd-relative keys under the default import root", () => {
    const script =
      "import { a } from '@/lib/a.ts';\nimport { c } from '../c.ts';";
    const deps = extractScriptDeps(
      script,
      resolve(process.cwd(), "src/pages/nested"),
    );
    expect(deps).toContain("src/lib/a.ts");
    expect(deps).toContain("src/pages/c.ts");
    expect(deps).not.toContain("lib/a.ts");
  });

  it("skips leading-slash specifiers instead of throwing so cache keys stay well-defined", () => {
    const script =
      "import { a } from '@/lib/a.ts';\nimport { b } from '/lib/b.ts';";
    const deps = extractScriptDeps(
      script,
      resolve(process.cwd(), "src/pages/nested"),
    );
    expect(deps).toEqual(["src/lib/a.ts"]);
  });

  it("resolves aliases against an explicit import root outside the project", () => {
    const deps = extractScriptDeps(
      "import { a } from '@/lib/a.ts';",
      resolve(process.cwd(), "src/pages"),
      { importRoot: resolve(process.cwd(), "../shared") },
    );
    expect(deps).toContain("../shared/lib/a.ts");
  });

  it("does not treat scoped packages as import-root aliases", () => {
    expect(extractScriptDeps("import x from '@scope/pkg';")).toEqual([]);
  });
});

// ─── import-root aliases in executeBuildScripts ──────────────────────────────

describe("import-root alias (@/)", () => {
  it("rewrites @/ imports to the import root regardless of page depth", async () => {
    resolveWith("");
    const expected = pathToFileURL(
      resolve(process.cwd(), "src/lib/helper.ts"),
    ).href;

    for (const pageFile of [
      "src/pages/a.html",
      "src/pages/deeply/nested/b.html",
    ]) {
      (writeFile as ReturnType<typeof vi.fn>).mockClear();
      await executeBuildScripts(
        "<script data-bascik-build>import { a } from '@/lib/helper.ts';</script>",
        pageFile,
      );
      const written = (writeFile as ReturnType<typeof vi.fn>).mock
        .calls[0][1] as string;
      expect(written).toContain(`import { a } from '${expected}';`);
    }
  });

  it("rejects a leading-slash import with a located error that names the @/ fix", async () => {
    await expect(
      executeBuildScripts(
        "<div></div>\n<script data-bascik-build>\nimport { b } from '/lib/helper.ts';\n</script>",
        "src/pages/a.html",
      ),
    ).rejects.toThrow(
      /Leading-slash specifier '\/lib\/helper\.ts'.*@\/lib\/helper\.ts.*pages\/a\.html.*line 2/s,
    );
  });

  it("rejects a leading-slash import even when onBuildScriptError is warn", async () => {
    (BascikConfig as any).scripts = {
      ...(BascikConfig as any).scripts,
      onBuildScriptError: "warn",
    };
    try {
      await expect(
        executeBuildScripts(
          "<script data-bascik-build>import { b } from '/lib/helper.ts';</script>",
          "src/pages/a.html",
        ),
      ).rejects.toThrow(/Leading-slash specifier/);
    } finally {
      (BascikConfig as any).scripts = {
        ...(BascikConfig as any).scripts,
        onBuildScriptError: "error",
      };
    }
  });

  it("rejects a leading-slash src= with a located error", async () => {
    await expect(
      executeBuildScripts(
        '<script data-bascik-build src="/lib/entry.ts"></script>',
        "src/pages/a.html",
      ),
    ).rejects.toThrow(
      /Leading-slash specifier '\/lib\/entry\.ts'.*@\/lib\/entry\.ts/s,
    );
  });

  it.each(["@/lib/entry.ts"])(
    'reads src="%s" from the import root and re-bases its relative imports',
    async (src) => {
      const entryPath = resolve(process.cwd(), "src/lib/entry.ts");
      mockReadFile.mockImplementation(async (path: string) => {
        if (String(path) === entryPath) return "import './sibling.ts';";
        if (String(path).endsWith("result.json")) {
          return JSON.stringify({ version: 1, kind: "build", result: "" });
        }
        throw new Error("ENOENT");
      });
      resolveWith("");

      await executeBuildScripts(
        `<script data-bascik-build src="${src}"></script>`,
        "src/pages/deeply/nested/page.html",
      );

      expect(mockReadFile).toHaveBeenCalledWith(entryPath, "utf8");
      const written = (writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
        ([p]) => String(p).endsWith(".mjs"),
      )?.[1] as string;
      expect(written).toContain(
        `import '${pathToFileURL(resolve(process.cwd(), "src/lib/sibling.ts")).href}'`,
      );
    },
  );

  it("collectAllScriptDeps includes alias targets so the dev watcher rebuilds on edit", async () => {
    const html = `
      <script data-bascik-build>
        import { a } from '@/lib/alias-helper.ts';
      </script>
      <script data-bascik-routes src="@/lib/routes-entry.ts"></script>
    `;
    const deps = await collectAllScriptDeps(
      html,
      "src/pages/deeply/nested/page.html",
    );
    expect(deps).toContain("src/lib/alias-helper.ts");
    expect(deps).toContain("src/lib/routes-entry.ts");
  });

  it("collectAllScriptDeps skips a leading-slash src= instead of throwing", async () => {
    const html = `
      <script data-bascik-build src="/lib/slash-entry.ts"></script>
      <script data-bascik-build>import { a } from '@/lib/ok.ts';</script>
    `;
    await expect(
      collectAllScriptDeps(html, "src/pages/page.html"),
    ).resolves.toEqual(["src/lib/ok.ts"]);
  });
});

// ─── collectAllScriptDeps ───────────────────────────────────────────────────

describe("collectAllScriptDeps", () => {
  it("returns an empty array when html has no build scripts", async () => {
    const deps = await collectAllScriptDeps("<div>Hello world</div>");
    expect(deps).toEqual([]);
  });

  it("collects file dependencies from <script data-bascik-build> tags in html", async () => {
    const html = `
      <script data-bascik-build>
        import { renderMd } from './scripts/md-renderer.ts';
        console.log(await renderMd('./content/cli.md'));
      </script>
    `;
    const deps = await collectAllScriptDeps(html);
    expect(deps).toContain("scripts/md-renderer.ts");
    expect(deps).toContain("content/cli.md");
  });

  it("collects file dependencies from <script data-bascik-routes> tags in html", async () => {
    const html = `
      <script data-bascik-routes>
        import { fetchRoutes } from './scripts/route-generator.ts';
        console.log(JSON.stringify(await fetchRoutes()));
      </script>
    `;
    const deps = await collectAllScriptDeps(html);
    expect(deps).toContain("scripts/route-generator.ts");
  });

  it("uses the source directory for ESM imports and process.cwd() for generic data paths", async () => {
    const html = `
      <script data-bascik-build>
        import { renderMd } from '../../lib/md-renderer.ts';
        console.log(await renderMd('./content/cli.md'));
      </script>
    `;
    const deps = await collectAllScriptDeps(
      html,
      "docs/src/pages/internals/architecture.html",
    );
    expect(deps).toContain("docs/src/lib/md-renderer.ts");
    expect(deps).toContain("content/cli.md");
    expect(deps).not.toContain("docs/src/pages/internals/content/cli.md");
  });

  it.each([
    ["data-bascik-build", 'src="./scripts/build-entry.ts"'],
    ["data-bascik-routes", "src = ./scripts/routes-entry.ts"],
  ])(
    "collects external %s scripts and nested imports for watch fileDependencies",
    async (directive, srcAttribute) => {
      const mockReadFile = readFile as unknown as ReturnType<typeof vi.fn>;
      mockReadFile.mockImplementation(async (filePath: string) => {
        const normalized = String(filePath).replace(/\\/g, "/");
        if (
          normalized.endsWith("src/pages/scripts/build-entry.ts") ||
          normalized.endsWith("src/pages/scripts/routes-entry.ts")
        ) {
          return "import './nested/helper.ts';";
        }
        if (normalized.endsWith("src/pages/scripts/nested/helper.ts")) {
          return "export const value = true;";
        }
        throw new Error("ENOENT");
      });

      const deps = await collectAllScriptDeps(
        `<script ${directive} ${srcAttribute}></script>`,
        "src/pages/index.html",
      );

      expect(deps).toContain(
        `src/pages/scripts/${directive === "data-bascik-build" ? "build" : "routes"}-entry.ts`,
      );
      expect(deps).toContain("src/pages/scripts/nested/helper.ts");
    },
  );

  it("throws an error when script tag has both data-bascik-build and data-bascik-server", async () => {
    const html =
      "<script data-bascik-build data-bascik-server>console.log(1)</script>";
    await expect(
      executeBuildScripts(html, "src/pages/index.html"),
    ).rejects.toThrow(/has both data-bascik-build and data-bascik-server/);
  });

  it("throws an error when script tag has both data-bascik-build and data-bascik-routes", async () => {
    const html =
      "<script data-bascik-build data-bascik-routes>console.log(1)</script>";
    await expect(
      executeBuildScripts(html, "src/pages/index.html"),
    ).rejects.toThrow(/has both data-bascik-build and data-bascik-routes/);
  });

  it("throws an error when script tag has both data-bascik-build and data-bascik-stream", async () => {
    const html =
      "<script data-bascik-build data-bascik-stream>console.log(1)</script>";
    await expect(
      executeBuildScripts(html, "src/pages/index.html"),
    ).rejects.toThrow(/has both data-bascik-build and data-bascik-stream/);
  });

  it.each(["data-bascik-server", "data-bascik-routes", "data-bascik-stream"])(
    "names data-bascik-build-once when it is combined with %s",
    async (directive) => {
      const html = `<script data-bascik-build-once ${directive}>console.log(1)</script>`;
      await expect(
        executeBuildScripts(html, "src/components/site-footer.html", null, {
          once: true,
        }),
      ).rejects.toThrow(`has both data-bascik-build-once and ${directive}`);
      expect(mockExecFile).not.toHaveBeenCalled();
    },
  );
});

// ─── script output cache ─────────────────────────────────────────────────────

const mockWriteFile = writeFile as unknown as ReturnType<typeof vi.fn>;

describe("build-script output cache", () => {
  it("writes a .json cache entry after a successful script execution", async () => {
    resolveWith("<p>result</p>");
    await executeBuildScripts("<script data-bascik-build>nodeps()</script>");
    const jsonCall = mockWriteFile.mock.calls.find(([path]) =>
      String(path).endsWith(".json"),
    );
    expect(jsonCall).toBeDefined();
    const [, content] = jsonCall as [string, string];
    const entry = JSON.parse(content);
    expect(entry.output).toBe("<p>result</p>");
    expect(entry.v).toBeGreaterThan(0);
  });

  it("keys entries by the installed Bascik version", async () => {
    const cachePath = async (): Promise<string> => {
      mockWriteFile.mockClear();
      resolveWith("<p>result</p>");
      await executeBuildScripts("<script data-bascik-build>nodeps()</script>");
      const jsonCall = mockWriteFile.mock.calls.find(([path]) =>
        String(path).endsWith(".json"),
      );
      return String(jsonCall?.[0]);
    };
    const before = await cachePath();
    clearBuildScriptCaches();
    buildScriptMocks.readVersion.mockResolvedValue("1.0.1");
    const after = await cachePath();
    expect(after).not.toBe(before);
    expect(after).toMatch(/\.json$/);
  });

  it("does not write a cache entry when the script fails", async () => {
    (BascikConfig.scripts as any).onBuildScriptError = "warn";
    rejectWith("syntax error");
    await executeBuildScripts("<script data-bascik-build>bad()</script>");
    const jsonCall = mockWriteFile.mock.calls.find(([path]) =>
      String(path).endsWith(".json"),
    );
    expect(jsonCall).toBeUndefined();
    (BascikConfig.scripts as any).onBuildScriptError = "error";
  });

  it("returns cached output and skips execFile on a cache hit", async () => {
    // Return a valid cache entry on the first readFile call (the cache-file read).
    mockReadFile.mockResolvedValueOnce(
      JSON.stringify({ v: SCRIPT_CACHE_VERSION, output: "<p>from-cache</p>" }),
    );
    const result = await executeBuildScripts(
      "<script data-bascik-build>nodeps()</script>",
    );
    expect(result).toBe("<p>from-cache</p>");
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("a no-arg clearBuildScriptCaches() does not re-execute an unchanged script: the on-disk cache still hits (S7 trade-off pin)", async () => {
    // First run: miss on disk, execute, write the entry.
    mockReadFile.mockRejectedValue(new Error("ENOENT"));
    resolveWith("<p>unrelated</p>");
    const tag = "<script data-bascik-build>unrelated()</script>";
    await executeBuildScripts(tag, "src/pages/unrelated.html");
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    const jsonWrite = mockWriteFile.mock.calls.find(([p]) =>
      String(p).endsWith(".json"),
    );
    expect(jsonWrite).toBeDefined();
    const [cachePath, cacheBody] = jsonWrite as [string, string];

    // The blanket exec consumer flush in watch.ts (a producer without declared
    // outputs) wipes the in-memory memo for every page. The disk entry
    // survives, so the unrelated page's script must not spawn again.
    clearBuildScriptCaches();
    mockExecFile.mockClear();
    mockReadFile.mockReset();
    mockReadFile.mockImplementation((path: string) =>
      String(path) === String(cachePath)
        ? Promise.resolve(cacheBody)
        : Promise.reject(new Error("ENOENT")),
    );

    const result = await executeBuildScripts(tag, "src/pages/unrelated.html");
    expect(result).toBe("<p>unrelated</p>");
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("a per-path clearBuildScriptCaches(dep) drops only the memoized outputs that read that dependency (prompt 139)", async () => {
    // Two pages, two scripts, two disjoint dependencies. Both execute once and
    // land in the in-memory output memo.
    const contents: Record<string, string> = {
      "dist/generated.json": '{"value":"generation-1"}',
      "content/other.txt": "other-1",
    };
    mockReadFile.mockReset();
    mockReadFile.mockImplementation((path: string) => {
      const p = String(path).replace(/\\/g, "/");
      for (const [rel, body] of Object.entries(contents)) {
        if (p.endsWith(rel)) return Promise.resolve(body);
      }
      return Promise.reject(new Error("ENOENT"));
    });
    const tagA =
      "<script data-bascik-build>import { readFileSync } from 'node:fs'; console.log(readFileSync('dist/generated.json', 'utf8'));</script>";
    const tagB =
      "<script data-bascik-build>import { readFileSync } from 'node:fs'; console.log(readFileSync('content/other.txt', 'utf8'));</script>";
    resolveWith("<p>a</p>");
    await executeBuildScripts(tagA, "src/pages/a.html");
    resolveWith("<p>b</p>");
    await executeBuildScripts(tagB, "src/pages/b.html");
    expect(mockExecFile).toHaveBeenCalledTimes(2);
    expect(cacheHooks.outputCacheSize).toBe(2);
    expect(cacheHooks.hasDepContent("dist/generated.json")).toBe(true);
    expect(cacheHooks.hasDepContent("content/other.txt")).toBe(true);

    // The producer rewrote dist/generated.json; only A's memo entries go.
    clearBuildScriptCaches("dist/generated.json");
    expect(cacheHooks.hasDepContent("dist/generated.json")).toBe(false);
    expect(cacheHooks.hasDepContent("content/other.txt")).toBe(true);
    expect(cacheHooks.outputCacheSize).toBe(1);

    // B is served from the in-memory memo: no disk cache read, no child spawn.
    mockExecFile.mockClear();
    mockReadFile.mockClear();
    const resultB = await executeBuildScripts(tagB, "src/pages/b.html");
    expect(resultB).toBe("<p>b</p>");
    expect(mockExecFile).not.toHaveBeenCalled();
    expect(
      mockReadFile.mock.calls.some(
        ([p]) => String(p).endsWith(".json") && String(p).includes("cache"),
      ),
    ).toBe(false);

    // A re-reads its dependency (now changed) and executes against the new key.
    contents["dist/generated.json"] = '{"value":"generation-2"}';
    resolveWith("<p>a2</p>");
    const resultA = await executeBuildScripts(tagA, "src/pages/a.html");
    expect(resultA).toBe("<p>a2</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it("bounds the in-memory output memo with FIFO eviction and prunes the reverse index of evicted keys (finding #4)", async () => {
    // Every inline body reads the same dependency, so all keys index under one
    // reverse-index entry; the reverse index must not keep evicted keys alive.
    mockReadFile.mockReset();
    mockReadFile.mockImplementation((path: string) =>
      String(path).endsWith("content/shared.txt")
        ? Promise.resolve("shared")
        : Promise.reject(new Error("ENOENT")),
    );
    resolveWith("<p>x</p>");
    const total = MAX_IN_MEMORY_SCRIPT_OUTPUTS + 50;
    for (let i = 0; i < total; i++) {
      const tag = `<script data-bascik-build>import { readFileSync } from 'node:fs'; console.log(readFileSync('content/shared.txt', 'utf8') + ${i});</script>`;
      await executeBuildScripts(tag, `src/pages/p${i}.html`);
    }
    expect(mockExecFile).toHaveBeenCalledTimes(total);
    expect(cacheHooks.outputCacheSize).toBe(MAX_IN_MEMORY_SCRIPT_OUTPUTS);
    // Every key the reverse index still holds is a live memo entry.
    expect(cacheHooks.reverseIndexHasStaleKeys()).toBe(false);
    expect(cacheHooks.reverseIndexKeyCount("content/shared.txt")).toBe(
      MAX_IN_MEMORY_SCRIPT_OUTPUTS,
    );

    // A per-path clear of the shared dependency empties both structures.
    clearBuildScriptCaches("content/shared.txt");
    expect(cacheHooks.outputCacheSize).toBe(0);
    expect(cacheHooks.reverseIndexKeyCount("content/shared.txt")).toBe(0);
  });

  it("ignores a cache entry whose version does not match", async () => {
    resolveWith("<p>fresh</p>");
    // Stale version — should be treated as a miss.
    mockReadFile.mockResolvedValueOnce(
      JSON.stringify({ v: 0, output: "<p>stale</p>" }),
    );
    const result = await executeBuildScripts(
      "<script data-bascik-build>nodeps()</script>",
    );
    expect(result).toBe("<p>fresh</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it("treats malformed cache JSON as a miss and runs the script normally", async () => {
    resolveWith("<p>fresh</p>");
    mockReadFile.mockResolvedValueOnce("not valid json{{{");
    const result = await executeBuildScripts(
      "<script data-bascik-build>nodeps()</script>",
    );
    expect(result).toBe("<p>fresh</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it("two scripts with identical content produce the same cache key and share cached output", async () => {
    // First call: cache miss — execFile runs and writes the cache.
    resolveWith("<p>executed</p>");
    const tag = "<script data-bascik-build>nodeps()</script>";
    const result1 = await executeBuildScripts(tag);
    expect(result1).toBe("<p>executed</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(1);

    // Second call with the same script: mock a cache hit (same key, same file).
    mockExecFile.mockClear();
    mockReadFile.mockClear();
    mockWriteFile.mockClear();
    mockReadFile.mockResolvedValueOnce(
      JSON.stringify({ v: SCRIPT_CACHE_VERSION, output: "<p>executed</p>" }),
    );
    const result2 = await executeBuildScripts(tag);
    expect(result2).toBe("<p>executed</p>");
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it('keys a type="text/typescript" body apart from the same body unmarked', async () => {
    // Unmarked, the body is JavaScript and fails; a cached TypeScript run of
    // the same text must not hide that.
    const body =
      'export default (): string => { const n: number = 1; return "<p>" + n + "</p>"; };';
    resolveWith("<p>1</p>");
    expect(
      await executeBuildScripts(
        `<script data-bascik-build type="text/typescript">${body}</script>`,
      ),
    ).toBe("<p>1</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    const keyOf = (call: unknown[]) => String(call[0]);
    const tsCacheWrite = mockWriteFile.mock.calls
      .map(keyOf)
      .find((path) => path.includes("script-cache"));
    expect(tsCacheWrite).toBeDefined();

    mockExecFile.mockClear();
    mockWriteFile.mockClear();
    // A disk lookup for the TypeScript key would answer with its record.
    mockReadFile.mockImplementation(async (path: string) => {
      if (String(path) === tsCacheWrite)
        return JSON.stringify({ v: SCRIPT_CACHE_VERSION, output: "<p>1</p>" });
      if (String(path).endsWith("result.json"))
        return JSON.stringify({
          version: 1,
          kind: "build",
          result: "<p>js</p>",
          readsPageContext: true,
        });
      throw new Error("ENOENT");
    });
    resolveWith("<p>js</p>");
    expect(
      await executeBuildScripts(`<script data-bascik-build>${body}</script>`),
    ).toBe("<p>js</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it("reuses cached output for a static component build script", async () => {
    const sourceFile = "src/components/base-head.html";
    const html =
      '<script data-bascik-build data-bascik-source-file="src%2Fcomponents%2Fbase-head.html">staticHead()</script>';
    mockReadFile.mockRejectedValue(new Error("ENOENT"));
    resolveWith('<meta name="static"> ');

    expect(await executeBuildScripts(html, sourceFile)).toBe(
      '<meta name="static"> ',
    );
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    const cacheWrite = mockWriteFile.mock.calls.find(([path]) =>
      String(path).endsWith(".json"),
    );
    expect(cacheWrite).toBeDefined();

    clearBuildScriptCaches();
    mockExecFile.mockReset();
    mockWriteFile.mockClear();
    mockReadFile.mockReset();
    mockReadFile.mockResolvedValueOnce(
      JSON.stringify({
        v: SCRIPT_CACHE_VERSION,
        output: '<meta name="static"> ',
      }),
    );

    expect(await executeBuildScripts(html, sourceFile)).toBe(
      '<meta name="static"> ',
    );
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it("uses a distinct cache key for each component build script page", async () => {
    const sourceFile = "src/components/base-head.html";
    const html =
      '<script data-bascik-build data-bascik-source-file="src%2Fcomponents%2Fbase-head.html">canonical()</script>';
    const runForPage = (pageFile: string) =>
      executeBuildScripts(html, pageFile, undefined, { pageFile, sourceFile });
    mockReadFile.mockRejectedValue(new Error("ENOENT"));
    resolveWith('<link rel="canonical">');

    await runForPage("src/pages/first.html");
    const firstCachePath = mockWriteFile.mock.calls.find(([path]) =>
      String(path).endsWith(".json"),
    )?.[0];
    expect(firstCachePath).toBeDefined();

    mockExecFile.mockClear();
    mockWriteFile.mockClear();
    mockReadFile.mockReset();
    mockReadFile.mockRejectedValue(new Error("ENOENT"));
    await runForPage("src/pages/second.html");

    const secondCachePath = mockWriteFile.mock.calls.find(([path]) =>
      String(path).endsWith(".json"),
    )?.[0];
    expect(secondCachePath).toBeDefined();
    expect(secondCachePath).not.toEqual(firstCachePath);
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  describe("output shared across pages", () => {
    const sourceFile = "src/components/site-footer.html";
    const footer =
      '<script data-bascik-build data-bascik-source-file="src%2Fcomponents%2Fsite-footer.html">year()</script>';
    const runForPage = (pageFile: string, html = footer) =>
      executeBuildScripts(html, pageFile, undefined, { pageFile, sourceFile });

    beforeEach(() => {
      mockReadFile.mockRejectedValue(new Error("ENOENT"));
    });

    it("keeps no pending dependency list for a key that was never memoized", async () => {
      const edit = (n: number) =>
        `<script data-bascik-build data-bascik-source-file="src%2Fcomponents%2Fsite-footer.html">year(${n})</script>`;
      // A failing component script, saved again and again while it is fixed.
      (BascikConfig as any).scripts = {
        ...BascikConfig.scripts,
        onBuildScriptError: "warn",
      };
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        rejectWith("still broken");
        for (let n = 0; n < 5; n++)
          await runForPage("src/pages/a.html", edit(n));
        expect(cacheHooks.pendingDependencyListCount).toBe(0);

        // A run that read page context never writes the shared record.
        state.readsPageContext = true;
        resolveWith("<p>page</p>");
        await runForPage("src/pages/a.html", edit(99));
        expect(cacheHooks.pendingDependencyListCount).toBe(0);
        expect(cacheHooks.outputCacheSize).toBe(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("reuses a component script's output on other pages when it read no page context", async () => {
      state.readsPageContext = false;
      resolveWith("<p>2026</p>");
      expect(await runForPage("src/pages/a.html")).toBe("<p>2026</p>");
      expect(await runForPage("src/pages/b.html")).toBe("<p>2026</p>");
      expect(await runForPage("src/pages/c.html")).toBe("<p>2026</p>");
      expect(mockExecFile).toHaveBeenCalledTimes(1);
    });

    it("runs a component script on every page when it read page context", async () => {
      state.readsPageContext = true;
      resolveWith("<p>page</p>");
      await runForPage("src/pages/a.html");
      await runForPage("src/pages/b.html");
      expect(mockExecFile).toHaveBeenCalledTimes(2);
    });

    it("persists shared output so a warm boot reuses it on a page it never ran for", async () => {
      state.readsPageContext = false;
      resolveWith("<p>2026</p>");
      await runForPage("src/pages/a.html");
      const written = new Map(
        mockWriteFile.mock.calls
          .filter(([path]) => String(path).includes("script-cache"))
          .map(([path, data]) => [String(path), String(data)]),
      );
      expect(written.size).toBe(2);
      // A new process: empty memo, only the disk entries.
      clearBuildScriptCaches();
      mockExecFile.mockClear();
      mockReadFile.mockImplementation(async (path: string) => {
        const entry = written.get(String(path));
        if (entry === undefined) throw new Error("ENOENT");
        return entry;
      });
      expect(await runForPage("src/pages/new.html")).toBe("<p>2026</p>");
      expect(mockExecFile).not.toHaveBeenCalled();
    });

    it("still runs each use of a component on one page", async () => {
      state.readsPageContext = false;
      resolveSequence([{ result: "<p>1</p>" }, { result: "<p>2</p>" }]);
      expect(await runForPage("src/pages/a.html", footer + footer)).toBe(
        "<p>1</p><p>2</p>",
      );
      expect(mockExecFile).toHaveBeenCalledTimes(2);
    });

    it("shares a dynamic route template's script across routes when it read no route", async () => {
      state.readsPageContext = false;
      resolveWith("<p>shared</p>");
      const template = "<script data-bascik-build>shared()</script>";
      for (const slug of ["one", "two"]) {
        await executeBuildScripts(
          template,
          "src/pages/blog/[slug].html",
          { params: { slug } },
          { pageFile: "src/pages/blog/[slug].html" },
        );
      }
      expect(mockExecFile).toHaveBeenCalledTimes(1);
    });

    it("never shares a page's own script with another page", async () => {
      state.readsPageContext = false;
      resolveWith("<p>x</p>");
      await executeBuildScripts(
        "<script data-bascik-build>x()</script>",
        "src/pages/a.html",
      );
      await executeBuildScripts(
        "<script data-bascik-build>x()</script>",
        "src/pages/b.html",
      );
      expect(mockExecFile).toHaveBeenCalledTimes(2);
    });
  });

  it("different filePath produces a different cache key so page-specific scripts (canonical, OG) are not reused across pages", async () => {
    resolveWith("<link rel='canonical' href='/a'>");
    // Same script content, different filePath — must produce different keys,
    // so execFile is called for both rather than the second page hitting the first page's cached canonical URL.
    mockReadFile.mockRejectedValue(new Error("ENOENT")); // always cache miss

    await executeBuildScripts(
      "<script data-bascik-build>canonical()</script>",
      "src/pages/page-a.html",
    );
    mockExecFile.mockClear();
    mockReadFile.mockClear();
    mockWriteFile.mockClear();
    mockReadFile.mockRejectedValue(new Error("ENOENT"));
    resolveWith("<link rel='canonical' href='/b'>");

    await executeBuildScripts(
      "<script data-bascik-build>canonical()</script>",
      "src/pages/page-b.html",
    );
    // Both pages must have spawned their own child process.
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    // And the cache write path for both must use a .json file (different keys, so two distinct writes).
    const jsonWrites = mockWriteFile.mock.calls.filter(([p]) =>
      String(p).endsWith(".json"),
    );
    expect(jsonWrites.length).toBe(1);
  });

  it("invalidates cache when a transitively imported dependency file changes", async () => {
    // Mock readFile behavior for script cache misses and transitive dependency reads:
    // When reading script-cache json -> return ENOENT (cache miss)
    // When reading docs/scripts/render-nav.ts -> returns import statement referencing ./nav.ts
    // When reading docs/scripts/nav.ts -> returns version 1 or version 2
    let navVersion = "v1";
    mockReadFile.mockImplementation((path: string) => {
      const p = String(path);
      if (p.includes(".cache")) return Promise.reject(new Error("ENOENT"));
      if (p.includes("render-nav.ts"))
        return Promise.resolve("import { NAV } from './nav.ts';");
      if (p.includes("nav.ts"))
        return Promise.resolve(`export const NAV = '${navVersion}';`);
      return Promise.reject(new Error("ENOENT"));
    });

    resolveWith("<p>rendered-v1</p>");
    const script =
      "<script data-bascik-build>import '../../docs/scripts/render-nav.ts'</script>";

    await executeBuildScripts(script, "src/pages/test.html");

    const jsonWrite1 = mockWriteFile.mock.calls.find(([p]) =>
      String(p).endsWith(".json"),
    );
    expect(jsonWrite1).toBeDefined();
    const cacheKey1 = jsonWrite1![0];

    // Change transitive dependency nav.ts
    navVersion = "v2";
    clearBuildScriptCaches("docs/scripts/nav.ts");
    mockExecFile.mockClear();
    mockWriteFile.mockClear();
    resolveWith("<p>rendered-v2</p>");

    await executeBuildScripts(script, "src/pages/test.html");

    const jsonWrite2 = mockWriteFile.mock.calls.find(([p]) =>
      String(p).endsWith(".json"),
    );
    expect(jsonWrite2).toBeDefined();
    const cacheKey2 = jsonWrite2![0];

    // Cache keys MUST be different when transitive dependency changed
    expect(cacheKey1).not.toEqual(cacheKey2);
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  describe("scripts that read their page through BASCIK_SOURCE_FILE or BASCIK_PAGE_FILE", () => {
    const keyForPageVersion = async (
      script: string,
      pageVersion: string,
      helper: string,
    ) => {
      mockReadFile.mockImplementation((path: string) => {
        const p = String(path).replace(/\\/g, "/");
        if (p.includes(".cache")) return Promise.reject(new Error("ENOENT"));
        if (p.endsWith("og-helper.ts")) return Promise.resolve(helper);
        if (p.endsWith("src/pages/test.html"))
          return Promise.resolve(`<title>${pageVersion}</title>`);
        return Promise.reject(new Error("ENOENT"));
      });
      // Full clear: the disk cache always misses here, so every run writes its key.
      clearBuildScriptCaches();
      mockWriteFile.mockClear();
      resolveWith(`<meta content="${pageVersion}">`);
      await executeBuildScripts(script, "src/pages/test.html");
      const jsonWrite = mockWriteFile.mock.calls.find(([p]) =>
        String(p).endsWith(".json"),
      );
      expect(jsonWrite).toBeDefined();
      return jsonWrite![0] as string;
    };

    const script =
      "<script data-bascik-build>import { og } from '../../lib/og-helper.ts'; export default og;</script>";

    it("folds the page content into the key when an imported helper names the variable", async () => {
      const helper =
        "export const og = () => readFile(process.env.BASCIK_SOURCE_FILE, 'utf8');";
      const key1 = await keyForPageVersion(script, "Old title", helper);
      const key2 = await keyForPageVersion(script, "New title", helper);
      expect(key1).not.toEqual(key2);
      expect(await keyForPageVersion(script, "New title", helper)).toEqual(
        key2,
      );
    });

    it("a per-path clear of the page drops the memoized output, so the edit re-runs the script", async () => {
      const helper =
        "export const og = () => readFile(process.env.BASCIK_SOURCE_FILE, 'utf8');";
      await keyForPageVersion(script, "Old title", helper);
      mockReadFile.mockImplementation((path: string) => {
        const p = String(path).replace(/\\/g, "/");
        if (p.includes(".cache")) return Promise.reject(new Error("ENOENT"));
        if (p.endsWith("og-helper.ts")) return Promise.resolve(helper);
        if (p.endsWith("src/pages/test.html"))
          return Promise.resolve("<title>New title</title>");
        return Promise.reject(new Error("ENOENT"));
      });
      clearBuildScriptCaches("src/pages/test.html");
      mockExecFile.mockClear();
      resolveWith('<meta content="New title">');
      expect(
        await executeBuildScripts(script, "src/pages/test.html"),
      ).toContain("New title");
      expect(mockExecFile).toHaveBeenCalledTimes(1);
    });

    it("folds the page content into the key when the inline script names BASCIK_PAGE_FILE", async () => {
      const inline =
        "<script data-bascik-build>export default () => process.env.BASCIK_PAGE_FILE;</script>";
      const key1 = await keyForPageVersion(inline, "Old title", "");
      const key2 = await keyForPageVersion(inline, "New title", "");
      expect(key1).not.toEqual(key2);
    });

    it("keeps the key stable across page edits for scripts that never name either variable", async () => {
      const helper = "export const og = () => 'static';";
      const key1 = await keyForPageVersion(script, "Old title", helper);
      const key2 = await keyForPageVersion(script, "New title", helper);
      expect(key1).toEqual(key2);
    });
  });

  it("invalidates cache when a page-relative imported file changes", async () => {
    mockReadFile.mockReset();
    mockWriteFile.mockReset().mockResolvedValue(undefined);
    clearBuildScriptCaches();
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      cache: { enabled: true },
    };
    let helperVersion = "v1";
    let dependencyReads = 0;
    mockReadFile.mockImplementation((path: string) => {
      const file = String(path).replace(/\\/g, "/");
      if (file.includes("script-cache"))
        return Promise.reject(new Error("ENOENT"));
      if (file.endsWith("docs/src/lib/render-nav.ts")) {
        dependencyReads++;
        return Promise.resolve(`export const label = '${helperVersion}';`);
      }
      return Promise.reject(new Error("ENOENT"));
    });
    resolveWith("<p>rendered</p>");
    const html =
      "<script data-bascik-build>import { label } from '../../lib/render-nav.ts'; console.log(label);</script>";

    await executeBuildScripts(html, "docs/src/pages/internals/example.html");
    const firstKey = mockWriteFile.mock.calls.find(([path]) =>
      String(path).endsWith(".json"),
    )?.[0];

    helperVersion = "v2";
    clearBuildScriptCaches();
    mockWriteFile.mockClear();
    mockReadFile.mockClear();
    await executeBuildScripts(html, "docs/src/pages/internals/example.html");
    const secondKey = mockWriteFile.mock.calls.find(([path]) =>
      String(path).endsWith(".json"),
    )?.[0];

    expect(firstKey).toBeDefined();
    expect(secondKey).toBeDefined();
    expect(dependencyReads).toBe(2);
    expect(secondKey).not.toBe(firstKey);
  });

  it("invalidates cache when a file imported via the @/ import root alias changes", async () => {
    mockReadFile.mockReset();
    mockWriteFile.mockReset().mockResolvedValue(undefined);
    clearBuildScriptCaches();
    let helperVersion = "v1";
    let dependencyReads = 0;
    mockReadFile.mockImplementation((path: string) => {
      const file = String(path);
      if (file.includes("script-cache"))
        return Promise.reject(new Error("ENOENT"));
      if (file === resolve(process.cwd(), "src/lib/helper.ts")) {
        dependencyReads++;
        return Promise.resolve(`export const label = '${helperVersion}';`);
      }
      return Promise.reject(new Error("ENOENT"));
    });
    resolveWith("<p>rendered</p>");
    const html =
      "<script data-bascik-build>import { label } from '@/lib/helper.ts'; console.log(label);</script>";

    await executeBuildScripts(html, "src/pages/deeply/nested/example.html");
    const firstKey = mockWriteFile.mock.calls.find(([path]) =>
      String(path).endsWith(".json"),
    )?.[0];

    helperVersion = "v2";
    clearBuildScriptCaches();
    mockWriteFile.mockClear();
    mockReadFile.mockClear();
    await executeBuildScripts(html, "src/pages/deeply/nested/example.html");
    const secondKey = mockWriteFile.mock.calls.find(([path]) =>
      String(path).endsWith(".json"),
    )?.[0];

    expect(firstKey).toBeDefined();
    expect(secondKey).toBeDefined();
    expect(dependencyReads).toBe(2);
    expect(secondKey).not.toBe(firstKey);
  });

  it("folds resolved package identity into the cache key for bare-package scripts (prompt 104)", async () => {
    mockReadFile.mockReset();
    mockWriteFile.mockReset().mockResolvedValue(undefined);
    clearBuildScriptCaches();
    // Cache-file reads always miss so we can observe the .json write key.
    mockReadFile.mockRejectedValue(new Error("ENOENT"));
    resolveWith("<p>from-pkg</p>");

    await executeBuildScripts(
      "<script data-bascik-build>import { marked } from 'marked'; console.log(marked('x'));</script>",
      "src/pages/test.html",
    );

    // The mocked computePackageIdentity must have been called with the specifier.
    expect(mockPackageIdentity).toHaveBeenCalledWith(["marked"], undefined);
    const key = mockWriteFile.mock.calls.find(([p]) =>
      String(p).endsWith(".json"),
    )?.[0];
    expect(key).toBeDefined();
  });

  it("does not consult package identity for a script with no package imports", async () => {
    mockPackageIdentity.mockClear();
    resolveWith("<p>local</p>");
    await executeBuildScripts(
      "<script data-bascik-build>import './local.ts'; console.log('x');</script>",
    );
    expect(mockPackageIdentity).not.toHaveBeenCalled();
  });

  it("classifies a dynamic non-literal import as non-cacheable (runs every build, no write)", async () => {
    mockWriteFile.mockClear();
    mockReadFile.mockClear();
    resolveWith("<p>dynamic</p>");
    await executeBuildScripts(
      "<script data-bascik-build>const m = await import(name); console.log(m);</script>",
    );
    // It ran (execFile called) but never wrote a cache entry.
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    const jsonWrites = mockWriteFile.mock.calls.filter(([p]) =>
      String(p).endsWith(".json"),
    );
    expect(jsonWrites.length).toBe(0);
  });

  describe("a script that reads the clock", () => {
    const COMPONENT = "src/components/site-footer.html";
    const YEAR =
      "<script data-bascik-build>export default () => String(new Date().getFullYear())</script>";
    const run = (script: string, page: string) =>
      executeBuildScripts(script, page, null, {
        sourceFile: COMPONENT,
        pageFile: page,
      });
    const cacheFiles = (mock: { mock: { calls: any[][] } }) =>
      mock.mock.calls.filter(([path]) => String(path).includes("script-cache"));

    it("runs once for the pages that share it, and neither reads nor writes the disk cache", async () => {
      state.readsPageContext = false;
      resolveWith("2026");
      mockWriteFile.mockClear();
      mockReadFile.mockClear();
      expect(await run(YEAR, "src/pages/index.html")).toBe("2026");
      expect(await run(YEAR, "src/pages/about.html")).toBe("2026");
      expect(mockExecFile).toHaveBeenCalledTimes(1);
      expect(cacheFiles(mockWriteFile)).toEqual([]);
      expect(cacheFiles(mockReadFile)).toEqual([]);
    });

    it("runs again after an edit to any file, while other scripts keep their output", async () => {
      state.readsPageContext = false;
      const plain =
        "<script data-bascik-build>export default () => 'Emma'</script>";
      resolveSequence([
        { result: "2026" },
        { result: "Emma" },
        { result: "2027" },
      ]);
      expect(await run(YEAR + plain, "src/pages/index.html")).toBe("2026Emma");
      clearBuildScriptCaches("src/pages/about.html");
      expect(await run(YEAR + plain, "src/pages/index.html")).toBe("2027Emma");
      expect(cacheHooks.reverseIndexHasStaleKeys()).toBe(false);
    });

    it("is found through a helper's helper, but not in a file that is not a module", async () => {
      const files: Record<string, string> = {
        "src/lib/site.ts": 'export { year } from "./year.ts";',
        "src/lib/year.ts":
          "export const year = () => new Date().getFullYear();",
        "content/dates.md":
          "Call `new Date()` or Date.now().\n\n    new Date()",
      };
      mockReadFile.mockImplementation(async (path: string) => {
        const name = Object.keys(files).find((file) =>
          String(path).replace(/\\/g, "/").endsWith(file),
        );
        if (!name) throw new Error("ENOENT");
        return files[name];
      });
      resolveWith("out");
      mockWriteFile.mockClear();
      await run(
        '<script data-bascik-build>import { year } from "../lib/site.ts"; export default () => String(year())</script>',
        "src/pages/index.html",
      );
      expect(cacheFiles(mockWriteFile)).toEqual([]);

      await run(
        '<script data-bascik-build>export default () => render(readFileSync("content/dates.md", "utf8"))</script>',
        "src/pages/index.html",
      );
      expect(cacheFiles(mockWriteFile)).toHaveLength(1);
    });
  });

  it("classifies a member-expression dynamic import as non-cacheable (runs every build, no write)", async () => {
    // `import(foo.bar)`, `import(pkg.method())`, and `import(x[0])` are
    // identifier-prefixed member expressions whose argument is computed at
    // runtime, so the script's dependency graph is unknowable. It must never
    // write a cache entry and must re-run every build rather than be mis-keyed.
    for (const importExpr of [
      "import(foo.bar)",
      "import(pkg.method())",
      "import(x[0])",
    ]) {
      mockExecFile.mockClear();
      mockWriteFile.mockClear();
      mockReadFile.mockClear();
      resolveWith("<p>member-dynamic</p>");
      await executeBuildScripts(
        `<script data-bascik-build>const m = await ${importExpr}; console.log(m);</script>`,
        "src/pages/test.html",
      );
      expect(
        mockExecFile,
        `expected ${importExpr} to run`,
      ).toHaveBeenCalledTimes(1);
      const jsonWrites = mockWriteFile.mock.calls.filter(([p]) =>
        String(p).endsWith(".json"),
      );
      expect(
        jsonWrites.length,
        `expected no cache write for ${importExpr}`,
      ).toBe(0);
    }
  });

  it("keeps static string dynamic imports cacheable", async () => {
    mockReadFile.mockReset();
    mockWriteFile.mockReset().mockResolvedValue(undefined);
    clearBuildScriptCaches();
    mockReadFile.mockRejectedValue(new Error("ENOENT"));
    resolveWith("<p>from-pkg</p>");
    await executeBuildScripts(
      "<script data-bascik-build>const m = await import('marked'); console.log(m);</script>",
      "src/pages/test.html",
    );
    // Static `import('marked')` is fully cacheable: a .json entry is written.
    expect(mockPackageIdentity).toHaveBeenCalledWith(["marked"], undefined);
    expect(
      buildScriptMocks.writeFile.mock.calls.some(([p]) =>
        String(p).endsWith(".json"),
      ),
    ).toBe(true);
  });

  it("skips cache reads and writes entirely when scripts.cache.enabled is false", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      cache: { enabled: false },
    };
    resolveWith("<p>no-cache</p>");
    const result = await executeBuildScripts(
      "<script data-bascik-build>nodeps()</script>",
    );
    expect(result).toBe("<p>no-cache</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    const jsonWrites = mockWriteFile.mock.calls.filter(([p]) =>
      String(p).endsWith(".json"),
    );
    expect(jsonWrites.length).toBe(0);
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      cache: { enabled: true },
    };
  });

  it("handles one script failing while a sibling succeeds and onBuildScriptError is 'warn'", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "warn",
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Isolated per-script runs: the first script succeeds, the second rejects.
    let call = 0;
    mockExecFile.mockImplementation(
      (
        _cmd: unknown,
        _args: unknown,
        _opts: unknown,
        cb: (err: Error | null, stdout?: string, stderr?: string) => void,
      ) => {
        call++;
        if (call === 1) {
          state.activeHandlerResult = "<span>Success</span>";
          cb(null, "", "");
        } else {
          cb(new Error("ReferenceError: foo is not defined"));
        }
      },
    );

    const html =
      "<div><script data-bascik-build>good()</script><script data-bascik-build>bad()</script></div>";
    const result = await executeBuildScripts(html);

    expect(result).toBe("<div><span>Success</span></div>");
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("throws and identifies the failed script when onBuildScriptError is 'error'", async () => {
    let call = 0;
    mockExecFile.mockImplementation(
      (
        _cmd: unknown,
        _args: unknown,
        _opts: unknown,
        cb: (err: Error | null, stdout?: string, stderr?: string) => void,
      ) => {
        call++;
        if (call === 1) {
          cb(null, "<span>Success</span>", "");
        } else {
          cb(new Error("SyntaxError: Unexpected token"));
        }
      },
    );

    const html =
      "<div><script data-bascik-build>good()</script><script data-bascik-build>bad()</script></div>";
    await expect(executeBuildScripts(html)).rejects.toThrow(
      /build script error/,
    );
  });

  // A script that writes more than the 10 MB output limit is stopped by Node.
  // Its 10 MB were echoed first, with no newline, so the located error
  // header was glued to the end of that line.
  it.each(["stdout", "stderr"])(
    "does not echo a script's %s past the output limit, and the error header starts its own line",
    async (stream) => {
      const flood = "x".repeat(4096);
      mockExecFile.mockImplementation(
        (
          _cmd: unknown,
          _args: unknown,
          _opts: unknown,
          cb: (err: Error | null, stdout?: string, stderr?: string) => void,
        ) =>
          cb(
            Object.assign(new Error(`${stream} maxBuffer length exceeded`), {
              code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
              killed: true,
              signal: "SIGTERM",
            }),
            stream === "stdout" ? flood : "",
            stream === "stderr" ? flood : "",
          ),
      );
      const written: string[] = [];
      const out = vi
        .spyOn(process.stdout, "write")
        .mockImplementation(
          (chunk: any) => (written.push(String(chunk)), true),
        );
      const err = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(
          (chunk: any) => (written.push(String(chunk)), true),
        );
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const error = (await executeBuildScripts(
          "<p><script data-bascik-build>flood()</script></p>",
          "src/pages/index.html",
        ).catch((e: unknown) => e)) as Error;
        expect(written.join("")).not.toContain(flood);
        expect(error.message).not.toContain(flood);
        expect(error.message).toMatch(
          new RegExp(
            `^\\[bascik\\] build script error in "src/pages/index.html" at \\(line 1, column 4\\):\\nDirective script \\(data-bascik-build\\) failed: it wrote more than 10 MB to ${stream}, so it was stopped and its output is not shown\\.`,
          ),
        );
      } finally {
        out.mockRestore();
        err.mockRestore();
        errorSpy.mockRestore();
      }
    },
  );

  // A failing script whose last write had no newline ("Loading..."): the
  // header must still start on a line of its own.
  it("ends a failing script's echoed output with a newline before the error", async () => {
    mockExecFile.mockImplementation(
      (
        _cmd: unknown,
        _args: unknown,
        _opts: unknown,
        cb: (err: Error | null, stdout?: string, stderr?: string) => void,
      ) =>
        cb(
          Object.assign(new Error("Command failed"), { code: 1 }),
          "Loading...",
          "Error: boom\n",
        ),
    );
    const order: string[] = [];
    const out = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: any) => (order.push(String(chunk)), true));
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation((line: unknown) => void order.push(String(line)));
    try {
      await executeBuildScripts(
        "<p><script data-bascik-build>boom()</script></p>",
        "src/pages/index.html",
      ).catch(() => undefined);
      const text = order.join("");
      expect(text).toContain("Loading...\n");
      expect(text.indexOf("Loading...\n")).toBeLessThan(
        text.indexOf("[bascik] build script error"),
      );
    } finally {
      out.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("throws a BuildScriptError that carries the failing script's location as data", async () => {
    rejectWith("ReferenceError: Strin is not defined");
    const html =
      "<footer>\n  <span>\n    <script data-bascik-build>Strin()</script>\n  </span>\n</footer>";

    const error = await executeBuildScripts(html, "src/pages/about.html").catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(BuildScriptError);
    // The project-relative path, the same text the stack's frames show, so it opens with Cmd+Click.
    expect(error).toMatchObject({
      sourceFile: "src/pages/about.html",
      line: 3,
      column: 5,
    });
    // The text keeps its existing shape, so the CLI's duplicate-message filter still recognizes it.
    expect((error as Error).message).toContain(
      '[bascik] build script error in "src/pages/about.html" at (line 3, column 5)',
    );
  });

  it("names a script in a component file by the component file's project path", async () => {
    rejectWith("ReferenceError: Strin is not defined");
    const html = "<footer><script data-bascik-build>Strin()</script></footer>";

    const error = await executeBuildScripts(
      html,
      "src/components/site-footer/site-footer.html",
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BuildScriptError);
    expect(error).toMatchObject({
      sourceFile: "src/components/site-footer/site-footer.html",
      line: 1,
      column: 9,
    });
    expect((error as Error).message).toContain(
      'in "src/components/site-footer/site-footer.html"',
    );
    expect((error as Error).message).not.toContain("pages/");
  });

  it("puts a column after a rewritten import on the same line back where it is in the file", async () => {
    // The module imports `./helper.ts` (rewritten to a longer file URL), then throws on the same line.
    const html =
      '<p>x</p>\n<script data-bascik-build>import "./helper.ts"; boom();</script>';
    let moduleLine = "";
    mockExecFile.mockImplementation(
      (
        _cmd: unknown,
        _args: unknown,
        _opts: unknown,
        cb: (err: Error) => void,
      ) => {
        const written =
          vi
            .mocked(writeFile)
            .mock.calls.map(([path, text]) => [String(path), String(text)])
            .filter(([path]) => /build-\d+-/.test(path))
            .at(-1)?.[1] ?? "";
        moduleLine = written.split("\n")[1];
        // V8 reports the column of `boom` in the module as run, after the rewrite.
        cb(
          new Error(
            `ReferenceError: boom is not defined\n    at Module.default (src/pages/col.html:2:${moduleLine.indexOf("boom") + 1})`,
          ),
        );
      },
    );

    const failure = await executeBuildScripts(html, "src/pages/col.html").catch(
      (e: unknown) => e,
    );

    expect(moduleLine).toContain('import "file://');
    const fileColumn = html.split("\n")[1].indexOf("boom") + 1;
    expect((failure as Error).message).toContain(
      `at Module.default (src/pages/col.html:2:${fileColumn})`,
    );
  });

  it("forwards stderr for each isolated script run", async () => {
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    resolveSequence([
      { stdout: "<p>ok</p>", stderr: "warning from script 0\n" },
      { stdout: "<p>ok2</p>", stderr: "warning from script 1\n" },
    ]);

    const html =
      "<script data-bascik-build>a()</script><script data-bascik-build>b()</script>";
    const result = await executeBuildScripts(html);
    expect(result).toBe("<p>ok</p><p>ok2</p>");
    expect(stderrSpy).toHaveBeenCalledWith("warning from script 0\n");
    expect(stderrSpy).toHaveBeenCalledWith("warning from script 1\n");
    stderrSpy.mockRestore();
  });

  it("handles mixed cached and uncached scripts on the same page", async () => {
    let callCount = 0;
    const mockReadFile = readFile as unknown as ReturnType<typeof vi.fn>;
    mockReadFile.mockImplementation(async (filePath: string) => {
      if (String(filePath).endsWith(".json") && ++callCount === 1) {
        // Only return cached output for first key
        return JSON.stringify({
          v: SCRIPT_CACHE_VERSION,
          output: "<p>cached-1</p>",
        });
      }
      throw new Error("ENOENT");
    });

    // One uncached script runs alone in its own child process; the other is
    // served from cache, so execFile is called exactly once.
    resolveSequence([
      { stdout: "<p>batch-2</p>" },
      { stdout: "<p>batch-3</p>" },
    ]);

    const html =
      "<script data-bascik-build>c1()</script><script data-bascik-build>u2()</script><script data-bascik-build>u3()</script>";
    const result = await executeBuildScripts(html);
    expect(result).toBe("<p>cached-1</p><p>batch-2</p><p>batch-3</p>");
    // One child process per uncached script (u2 and u3 run isolated).
    expect(mockExecFile).toHaveBeenCalledTimes(2);
  });

  it("different route params produce a different cache key so generated pages are not reused", async () => {
    resolveWith("<p>page-1</p>");
    mockReadFile.mockRejectedValue(new Error("ENOENT")); // always cache miss

    const template = "<script data-bascik-build>makeArticle()</script>";
    const templatePath = "src/pages/blog/[slug].html";

    await executeBuildScripts(template, templatePath, {
      params: { slug: "post-1" },
    });

    const jsonWrite1 = mockWriteFile.mock.calls.find(([p]) =>
      String(p).endsWith(".json"),
    );
    expect(jsonWrite1).toBeDefined();
    const cacheKey1 = jsonWrite1![0];

    mockExecFile.mockClear();
    mockWriteFile.mockClear();
    mockReadFile.mockClear();
    mockReadFile.mockRejectedValue(new Error("ENOENT"));
    resolveWith("<p>page-2</p>");

    await executeBuildScripts(template, templatePath, {
      params: { slug: "post-2" },
    });

    const jsonWrite2 = mockWriteFile.mock.calls.find(([p]) =>
      String(p).endsWith(".json"),
    );
    expect(jsonWrite2).toBeDefined();
    const cacheKey2 = jsonWrite2![0];

    expect(cacheKey1).not.toEqual(cacheKey2);
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it("passes BASCIK_ROUTE to child process when route is provided and omits it for ordinary pages", async () => {
    resolveWith("");
    const template = "<script data-bascik-build>x()</script>";
    const route = { params: { slug: "hello" }, data: { title: "Hello World" } };

    await executeBuildScripts(template, "src/pages/blog/[slug].html", route);
    const optsWithRoute = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    expect(optsWithRoute.env?.BASCIK_ROUTE).toBe(JSON.stringify(route));

    mockExecFile.mockClear();
    await executeBuildScripts(template, "src/pages/index.html");
    const optsWithoutRoute = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    expect(optsWithoutRoute.env?.BASCIK_ROUTE).toBeUndefined();
  });

  it("passes BASCIK_PAGE_PATH to child process based on computePagePath or options", async () => {
    resolveWith("<p>ok</p>");
    const template = "<script data-bascik-build>x()</script>";

    await executeBuildScripts(
      template,
      "src/pages/guides/getting-started.html",
    );
    const opts1 = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    expect(opts1.env?.BASCIK_PAGE_PATH).toBe("/guides/getting-started");

    mockExecFile.mockClear();
    await executeBuildScripts(
      template,
      "src/components/pagination.html",
      null,
      {
        pageFile: "src/pages/switch/from-react.html",
        sourceFile: "src/components/pagination.html",
      },
    );
    const opts2 = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    expect(opts2.env?.BASCIK_PAGE_PATH).toBe("/switch/from-react");
    expect(opts2.env?.BASCIK_PAGE_FILE).toBe(
      "src/pages/switch/from-react.html",
    );
    expect(opts2.env?.BASCIK_SOURCE_FILE).toBe(
      "src/components/pagination.html",
    );
  });

  it("passes BASCIK_BASE to child processes and defaults to root", async () => {
    resolveWith("<p>ok</p>");
    const template = "<script data-bascik-build>x()</script>";

    await executeBuildScripts(template, "src/pages/index.html");
    const rootOptions = mockExecFile.mock.calls[0][2] as {
      env?: Record<string, string>;
    };
    expect(rootOptions.env?.BASCIK_BASE).toBe("/");

    mockExecFile.mockClear();
    (BascikConfig as any).base = "/sub/";
    try {
      await executeBuildScripts(template, "src/pages/about.html");
      const subOptions = mockExecFile.mock.calls[0][2] as {
        env?: Record<string, string>;
      };
      expect(subOptions.env?.BASCIK_BASE).toBe("/sub/");
    } finally {
      (BascikConfig as any).base = "/";
    }
  });
});

// ─── scripts.cache.environment ───────────────────────────────────────────────

describe("scripts.cache.environment", () => {
  const setEnv = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };

  const runAndGetCacheKey = async (script: string) => {
    mockWriteFile.mockClear();
    clearBuildScriptCaches();
    mockReadFile.mockRejectedValue(new Error("ENOENT")); // always cache miss
    resolveWith("<p>result</p>");
    await executeBuildScripts(script);
    const jsonWrite = mockWriteFile.mock.calls.find(([p]) =>
      String(p).endsWith(".json"),
    );
    expect(jsonWrite).toBeDefined();
    return jsonWrite![0] as string;
  };

  beforeEach(() => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      cache: { enabled: true, environment: ["MY_FEATURE_FLAG"] },
    };
  });

  it("a changed declared env value produces a different cache key", async () => {
    setEnv("MY_FEATURE_FLAG", "on");
    const key1 = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );
    setEnv("MY_FEATURE_FLAG", "off");
    const key2 = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );
    expect(key1).not.toEqual(key2);
  });

  it("an unchanged declared env value reuses the same cache key", async () => {
    setEnv("MY_FEATURE_FLAG", "stable");
    const key1 = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );
    const key2 = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );
    expect(key1).toEqual(key2);
  });

  it("missing and empty declared env values produce different keys", async () => {
    setEnv("MY_FEATURE_FLAG", undefined);
    const keyMissing = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );
    setEnv("MY_FEATURE_FLAG", "");
    const keyEmpty = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );
    expect(keyMissing).not.toEqual(keyEmpty);
  });

  it("two declared vars fold deterministically regardless of declaration order", async () => {
    (BascikConfig as any).scripts.cache.environment = ["A", "B"];
    setEnv("A", "1");
    setEnv("B", "2");
    const keyAB = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );

    (BascikConfig as any).scripts.cache.environment = ["B", "A"];
    const keyBA = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );
    expect(keyAB).toEqual(keyBA);
  });

  it("declaring an env var changes the key even when the value is unchanged", async () => {
    setEnv("MY_FEATURE_FLAG", "same");
    (BascikConfig as any).scripts.cache.environment = [];
    const keyNoDecl = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );

    (BascikConfig as any).scripts.cache.environment = ["MY_FEATURE_FLAG"];
    const keyDecl = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );
    expect(keyNoDecl).not.toEqual(keyDecl);
  });

  describe("the warning about an undeclared variable", () => {
    let warn: MockInstance<typeof console.warn>;
    const cache = (value: object) => {
      (BascikConfig as any).scripts.cache = { enabled: true, ...value };
    };
    const warningsFor = async (body: string, page = "src/pages/index.html") => {
      resolveWith("<p>result</p>");
      await executeBuildScripts(
        `<script data-bascik-build>${body}</script>`,
        page,
      );
      return warn.mock.calls.map(([message]) => String(message));
    };

    beforeEach(() => {
      __resetWarnOnceForTests();
      clearBuildScriptCaches();
      mockReadFile.mockRejectedValue(new Error("ENOENT"));
      warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      cache({});
    });
    afterEach(() => warn.mockRestore());

    it("names the variable, the file, and what to add, with nothing configured", async () => {
      expect(await warningsFor("f(process.env.BRAND)")).toEqual([
        expect.stringMatching(
          /process\.env\.BRAND \(in "src\/pages\/index\.html"\).*Add "BRAND" to scripts\.cache\.environment in bascik\.config\.ts/,
        ),
      ]);
    });

    it("comes once for each variable, however many scripts and pages read it", async () => {
      await warningsFor("f(process.env.BRAND, process.env.BRAND)");
      await warningsFor("g(process.env.BRAND)", "src/pages/about.html");
      const warnings = await warningsFor(
        "h(process.env.BRAND, process.env.SITE_NAME)",
        "src/pages/contact.html",
      );
      expect(warnings).toHaveLength(2);
      expect(warnings[1]).toContain("process.env.SITE_NAME");
    });

    it("leaves out the variables that are declared", async () => {
      cache({ environment: ["BRAND"] });
      const warnings = await warningsFor(
        "f(process.env.BRAND, process.env.SITE_NAME)",
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("process.env.SITE_NAME");
    });

    it("names an imported helper that reads the variable", async () => {
      mockReadFile.mockImplementation(async (path: string) => {
        if (String(path).replace(/\\/g, "/").endsWith("src/lib/brand.ts"))
          return "export const brand = process.env.BRAND;";
        throw new Error("ENOENT");
      });
      const warnings = await warningsFor(
        'import { brand } from "../lib/brand.ts"; f(brand)',
      );
      expect(warnings).toEqual([
        expect.stringContaining('process.env.BRAND (in "src/lib/brand.ts")'),
      ]);
    });

    const files = (contents: Record<string, string>) =>
      mockReadFile.mockImplementation(async (path: string) => {
        const file = relative(process.cwd(), String(path)).replace(/\\/g, "/");
        if (file in contents) return contents[file];
        throw new Error("ENOENT");
      });

    it("ignores a content or code file the script only reads, and what that file imports", async () => {
      files({
        "content/guide.md": "Read process.env.BRAND in a script.",
        "samples/demo.ts":
          'import "./theme.ts"; console.log(process.env.BRAND);',
        "samples/theme.ts": "f(process.env.THEME)",
      });
      expect(
        await warningsFor(
          'readFile("content/guide.md"); readFile("samples/demo.ts", "utf8")',
        ),
      ).toEqual([]);
    });

    it("ignores a file the script only takes a type from", async () => {
      files({ "src/lib/brand.ts": "f(process.env.BRAND)" });
      expect(
        await warningsFor('import type { Brand } from "../lib/brand.ts"; f()'),
      ).toEqual([]);
    });

    it("finds a file that is read as text and also imported further down", async () => {
      files({
        "samples/demo.ts": "f(process.env.BRAND)",
        "src/lib/a.ts": 'export * from "./b.ts";',
        "src/lib/b.ts": 'export * from "../../samples/demo.ts";',
      });
      expect(
        await warningsFor(
          'import "../lib/a.ts"; readFile("samples/demo.ts", "utf8")',
        ),
      ).toEqual([expect.stringContaining('(in "samples/demo.ts")')]);
    });

    it("follows logging.level: shown at warn, hidden at error and silent", async () => {
      const logging = BascikConfig.logging;
      try {
        for (const level of ["silent", "error"] as const) {
          (BascikConfig as any).logging = { level };
          expect(await warningsFor("f(process.env.BRAND)")).toEqual([]);
        }
        (BascikConfig as any).logging = { level: "warn" };
        expect(await warningsFor("f(process.env.BRAND)")).toHaveLength(1);
      } finally {
        (BascikConfig as any).logging = logging;
      }
    });

    it("is silent for Bascik's own settings", async () => {
      expect(
        await warningsFor(
          "f(process.env.BASCIK_EVENTS, process.env.BASCIK_MAX_CHILD_PROCESSES)",
        ),
      ).toEqual([]);
    });

    it("names PORT, a server setting that is not Bascik's own", async () => {
      expect(await warningsFor("f(process.env.PORT)")).toEqual([
        expect.stringContaining('Add "PORT" to scripts.cache.environment'),
      ]);
    });

    it("is silent for a script that reads the clock, which every build runs again", async () => {
      files({
        "src/lib/brand.ts": "export const brand = process.env.BRAND;",
        "src/lib/year.ts": "export const year = new Date().getFullYear();",
      });
      const readsBrand = 'import { brand } from "../lib/brand.ts";';
      await warningsFor("f(process.env.BRAND, Date.now())");
      await warningsFor(`${readsBrand} f(brand, new Date())`);
      expect(
        await warningsFor(
          `${readsBrand} import { year } from "../lib/year.ts"; f(brand, year, process.env.BRAND)`,
        ),
      ).toEqual([]);

      // The same helper still warns through a script whose output is kept.
      expect(await warningsFor(`${readsBrand} f(brand)`)).toEqual([
        expect.stringContaining('process.env.BRAND (in "src/lib/brand.ts")'),
      ]);
    });

    it("is silent for output that is never reused", async () => {
      cache({ enabled: false });
      await warningsFor("f(process.env.BRAND)");
      cache({ exclude: ["src/pages/index.html"] });
      await warningsFor("g(process.env.BRAND)");
      cache({});
      expect(
        await warningsFor("await import(name); f(process.env.BRAND)"),
      ).toEqual([]);
    });

    it.each([
      "BASCIK_BASE",
      "BASCIK_BUILD",
      "BASCIK_PAGE_FILE",
      "BASCIK_PAGE_PATH",
      "BASCIK_PAGES_DIR",
      "BASCIK_ROUTE",
      "BASCIK_SITE_URL",
      "BASCIK_SOURCE_FILE",
    ])("is silent for %s, which Bascik provides", async (name) => {
      expect(
        await warningsFor(`f(process.env.${name}, process.env.BRAND)`),
      ).toEqual([expect.stringContaining("process.env.BRAND ")]);
    });
  });

  it("never persists raw env values in the cache entry", async () => {
    setEnv("MY_FEATURE_FLAG", "super-secret-value");
    const key = await runAndGetCacheKey(
      "<script data-bascik-build>f()</script>",
    );
    const jsonWrite = mockWriteFile.mock.calls.find(([p]) =>
      String(p).endsWith(".json"),
    );
    const [, content] = jsonWrite as [string, string];
    expect(content).not.toContain("super-secret-value");
    expect(key).not.toContain("super-secret-value");
  });
});

// ─── cleanStackTrace ─────────────────────────────────────────────────────────

describe("cleanStackTrace", () => {
  it("replaces temporary file path and maps line numbers using lineOffset", () => {
    const tmpPath = "/project/node_modules/.cache/bascik/build-123.mjs";
    const realPath = "src/pages/index.html";
    const lineOffset = 10;
    const rawTrace = `Error: Something failed\n    at ${tmpPath}:5:12`;

    const cleaned = cleanStackTrace(rawTrace, tmpPath, realPath, lineOffset);
    expect(cleaned).toBe(`Error: Something failed\n    at ${realPath}:14:12`);
  });

  it("handles empty or falsy stack traces safely", () => {
    expect(cleanStackTrace("", "/tmp/file.mjs", "src/file.html", 1)).toBe("");
  });
});

describe("packet R6: supplementary build script memoization limits and missing dependency recovery (mocked child IO)", () => {
  it("supplementary memoization and missing dependency tracking with mocked child IO (not actual disk/recovery proof)", async () => {
    clearBuildScriptCaches();

    // Negative control: calibrate missing/retained output cache entry with same assertion
    const assertRetainedOutput = (size: number, expected: number) => {
      expect(size).toBe(expected);
    };
    expect(() => assertRetainedOutput(0, 1)).toThrow();

    expect(MAX_IN_MEMORY_SCRIPT_OUTPUTS).toBe(512);

    const mockReadFile = readFile as unknown as ReturnType<typeof vi.fn>;
    const depPath = "src/lib/dep.txt";
    let fileExists = false;
    let fileContent = "";

    mockReadFile.mockImplementation((p: string) => {
      if (String(p).endsWith(depPath)) {
        if (!fileExists) return Promise.reject(new Error("ENOENT"));
        return Promise.resolve(fileContent);
      }
      return Promise.reject(new Error("ENOENT"));
    });

    resolveWith("<p>fallback</p>");

    const tag = `<script data-bascik-build>import { readFileSync } from 'node:fs'; try { console.log(readFileSync('${depPath}', 'utf8')); } catch { console.log('fallback'); }</script>`;

    // 1. First execution with MISSING dependency:
    // It should fold "MISSING" into the cache key and memoize the result.
    const res1 = await executeBuildScripts(tag, "src/pages/page.html");
    expect(res1).toBe("<p>fallback</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(1);
    assertRetainedOutput(cacheHooks.outputCacheSize, 1);
    expect(cacheHooks.reverseIndexKeyCount(depPath)).toBe(1);

    // 2. Second execution with the dependency still missing hits in-memory memo cache
    const res2 = await executeBuildScripts(tag, "src/pages/page.html");
    expect(res2).toBe("<p>fallback</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(1); // not called again

    // 3. File is created on disk
    fileExists = true;
    fileContent = "real-content";

    // When watcher notifies of change / creation, clearBuildScriptCaches(depPath) is called
    clearBuildScriptCaches(depPath);
    assertRetainedOutput(cacheHooks.outputCacheSize, 0);
    expect(cacheHooks.reverseIndexKeyCount(depPath)).toBe(0);

    // 4. Third execution executes anew with the real content
    resolveWith("<p>real-content</p>");
    const res3 = await executeBuildScripts(tag, "src/pages/page.html");
    expect(res3).toBe("<p>real-content</p>");
    expect(mockExecFile).toHaveBeenCalledTimes(2);
    assertRetainedOutput(cacheHooks.outputCacheSize, 1);
    expect(cacheHooks.reverseIndexKeyCount(depPath)).toBe(1);

    // 5. Full cache clear per source cycle resets everything
    clearBuildScriptCaches();
    assertRetainedOutput(cacheHooks.outputCacheSize, 0);
    expect(cacheHooks.depContentSize).toBe(0);
    expect(cacheHooks.reverseIndexKeyCount(depPath)).toBe(0);
  });
});

describe("Prompt 02: Build script default-export handler contract", () => {
  it("handler returning string markup while console.log logs sentinels to stdout: logs do not enter output", async () => {
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    resolveWith(
      "<article><h1>Rendered Article</h1></article>",
      "sentinel-stdout-log\n",
    );

    const html = `<main>
      <script data-bascik-build>
        console.log("sentinel-stdout-log");
        export default async function () {
          return "<article><h1>Rendered Article</h1></article>";
        }
      </script>
    </main>`;

    const result = await executeBuildScripts(html);
    expect(result).toContain("<article><h1>Rendered Article</h1></article>");
    expect(result).not.toContain("sentinel-stdout-log");
    expect(stdoutSpy).toHaveBeenCalledWith("sentinel-stdout-log\n");
    stdoutSpy.mockRestore();
  });

  it("missing default export causes build script error", async () => {
    rejectWith(
      "Directive script (data-bascik-build) missing default export. Expected: export default async function() { ... }",
    );
    const html = `<script data-bascik-build>
      const a = 1;
    </script>`;
    await expect(executeBuildScripts(html)).rejects.toThrow(
      /missing default export/,
    );
  });

  it("legacy console.log('<p>old</p>') without handler export errors out", async () => {
    rejectWith(
      "Directive script (data-bascik-build) missing default export. Expected: export default async function() { ... }",
    );
    const html = `<script data-bascik-build>
      console.log("<p>old</p>");
    </script>`;
    await expect(executeBuildScripts(html)).rejects.toThrow(
      /missing default export/,
    );
  });

  it("cached handlers do not log again on cache hits", async () => {
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    resolveWith("<p>first-run</p>", "logged-on-run\n");

    const tag = `<script data-bascik-build>
      console.log("logged-on-run");
      export default function() { return "<p>first-run</p>"; }
    </script>`;

    const res1 = await executeBuildScripts(tag);
    expect(res1).toBe("<p>first-run</p>");
    expect(stdoutSpy).toHaveBeenCalledTimes(1);
    expect(stdoutSpy).toHaveBeenCalledWith("logged-on-run\n");

    // Second execution is a cache hit
    stdoutSpy.mockClear();
    const res2 = await executeBuildScripts(tag);
    expect(res2).toBe("<p>first-run</p>");
    expect(stdoutSpy).not.toHaveBeenCalled();
    stdoutSpy.mockRestore();
  });

  it("preserves exact bytes: Unicode, quotes, backslashes, literal $1/$&, ANSI bytes in returned string", async () => {
    const rawMarkup =
      "<div title=\"hello 'world'\">日本語 \u001b[31mRed\u001b[0m $1 $& \\n \\\\</div>\n";
    resolveWith(rawMarkup);

    const html = `<section>
      <script data-bascik-build>
        export default () => ${JSON.stringify(rawMarkup)};
      </script>
    </section>`;

    const result = await executeBuildScripts(html);
    expect(result).toContain(rawMarkup);
  });
});

describe("dependency scan memo", () => {
  const scans = buildScriptMocks.scanScript;
  const scansOf = (source: string) =>
    scans.mock.calls.filter(([input]) => input === source).length;
  const helperPath = "src/lib/helper.ts";
  const sharedPath = "src/lib/shared.ts";
  const files = new Map<string, string>();
  const serveFiles = () => {
    (readFile as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      async (path: string) => {
        const normalized = String(path).replace(/\\/g, "/");
        for (const [relPath, content] of files)
          if (normalized.endsWith(relPath)) return content;
        throw new Error("ENOENT");
      },
    );
  };
  const inline = "import { h } from '@/lib/helper.ts'; console.log(h);";
  const tag = `<script data-bascik-build>${inline}</script>`;

  beforeEach(() => {
    scans.mockClear();
    files.clear();
    files.set(
      helperPath,
      "import { s } from './shared.ts'; export const h = s;",
    );
    files.set(sharedPath, "export const s = 1;");
    serveFiles();
  });

  it("tokenizes each dependency's content once across cache keys, pages, and watch dependency collection", async () => {
    resolveWith("<p>h</p>");
    const pages = [
      "src/pages/a.html",
      "src/pages/b.html",
      "src/pages/nested/c.html",
    ];
    for (const page of pages) {
      // Each page folds its own source file into the key, so every page walks the dependency graph.
      expect(await executeBuildScripts(tag, page)).toBe("<p>h</p>");
      expect(await collectAllScriptDeps(tag, page)).toEqual(
        expect.arrayContaining([helperPath, sharedPath]),
      );
    }
    expect(mockExecFile).toHaveBeenCalledTimes(pages.length);
    expect(scansOf(files.get(helperPath)!)).toBe(1);
    expect(scansOf(files.get(sharedPath)!)).toBe(1);
  });

  it("reads a shared helper once for 1,000 pages, and its packages once until something changes", async () => {
    files.set(
      helperPath,
      "import { v } from 'book-title'; export const h = v;",
    );
    files.set("src/lib/notes.md", "import x from 'only-a-code-sample';");
    const script =
      "<script data-bascik-build>import { h } from '../lib/helper.ts'; readFile('src/lib/notes.md'); export default () => h;</script>";
    resolveWith("<p>h</p>");
    for (let page = 0; page < 1000; page++)
      await executeBuildScripts(script, `src/pages/book-${page}.html`);

    const readsOfHelper = () =>
      mockReadFile.mock.calls.filter(([path]) =>
        String(path).replace(/\\/g, "/").endsWith(helperPath),
      ).length;
    expect(readsOfHelper()).toBe(1);
    expect(mockPackageIdentity.mock.calls).toEqual([
      [["book-title"], resolve(process.cwd(), helperPath)],
    ]);

    // Any change in the dev server looks at the packages again, and a changed
    // package runs the script again although no file of the project did.
    const runs = mockExecFile.mock.calls.length;
    clearBuildScriptCaches("src/pages/book-0.html");
    mockPackageIdentity.mockResolvedValue("pkgid:upgraded");
    resolveWith("<p>upgraded</p>");
    expect(await executeBuildScripts(script, "src/pages/book-0.html")).toBe(
      "<p>upgraded</p>",
    );
    expect(mockExecFile).toHaveBeenCalledTimes(runs + 1);
    expect(readsOfHelper()).toBe(1);
  });

  it("rescans changed content, follows its new imports, and keys the output by the new bytes", async () => {
    resolveWith("<p>first</p>");
    await executeBuildScripts(tag, "src/pages/a.html");
    files.set(
      helperPath,
      "import { s } from './shared.ts'; import { t } from './added.ts'; export const h = s + t;",
    );
    files.set("src/lib/added.ts", "export const t = 2;");
    clearBuildScriptCaches(helperPath);
    resolveWith("<p>second</p>");
    expect(await executeBuildScripts(tag, "src/pages/a.html")).toBe(
      "<p>second</p>",
    );
    expect(mockExecFile).toHaveBeenCalledTimes(2);
    expect(scansOf(files.get(helperPath)!)).toBe(1);
    expect(await collectAllScriptDeps(tag, "src/pages/a.html")).toEqual(
      expect.arrayContaining([helperPath, sharedPath, "src/lib/added.ts"]),
    );
  });

  it("keeps a missing dependency missing in the key even when its importer's scan is memoized", async () => {
    files.delete(sharedPath);
    resolveWith("<p>missing</p>");
    await executeBuildScripts(tag, "src/pages/a.html");
    await executeBuildScripts(tag, "src/pages/b.html");
    expect(scansOf(files.get(helperPath)!)).toBe(1);
    // The dependency appears; its importer's memoized scan still names it, so the key changes.
    files.set(sharedPath, "export const s = 3;");
    clearBuildScriptCaches(sharedPath);
    resolveWith("<p>present</p>");
    expect(await executeBuildScripts(tag, "src/pages/a.html")).toBe(
      "<p>present</p>",
    );
    expect(mockExecFile).toHaveBeenCalledTimes(3);
  });

  it("separates identical source text by base directory, import root, and working directory", () => {
    const source = "import './x.ts'; import '@/y.ts'; read('./data/z.json');";
    const a = extractScriptDeps(source, resolve("src/a"), {
      importRoot: resolve("src"),
    });
    const b = extractScriptDeps(source, resolve("src/b"), {
      importRoot: resolve("src"),
    });
    const otherRoot = extractScriptDeps(source, resolve("src/a"), {
      importRoot: resolve("lib"),
    });
    expect(a).toEqual(["src/a/x.ts", "src/y.ts", "./data/z.json"]);
    expect(b).toEqual(["src/b/x.ts", "src/y.ts", "./data/z.json"]);
    expect(otherRoot).toEqual(["src/a/x.ts", "lib/y.ts", "./data/z.json"]);
    // Resolve paths before replacing cwd: path.resolve itself reads process.cwd().
    const [baseDir, importRoot] = [resolve("src/a"), resolve("src")];
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(importRoot);
    try {
      expect(extractScriptDeps(source, baseDir, { importRoot })).toEqual([
        "a/x.ts",
        "y.ts",
        "./data/z.json",
      ]);
    } finally {
      cwd.mockRestore();
    }
    expect(scansOf(source)).toBe(4);
    // A repeated context is a hit, and callers receive their own array.
    const again = extractScriptDeps(source, resolve("src/a"), {
      importRoot: resolve("src"),
    });
    expect(again).toEqual(a);
    again.push("mutated");
    expect(
      extractScriptDeps(source, resolve("src/a"), {
        importRoot: resolve("src"),
      }),
    ).toEqual(a);
    expect(scansOf(source)).toBe(4);
  });

  it("drops memoized scans on a full clear and stays bounded", () => {
    const source = "import './x.ts';";
    extractScriptDeps(source, resolve("src"));
    extractScriptDeps(source, resolve("src"));
    expect(scansOf(source)).toBe(1);
    clearBuildScriptCaches();
    expect(cacheHooks.dependencyScanSize).toBe(0);
    extractScriptDeps(source, resolve("src"));
    expect(scansOf(source)).toBe(2);
    for (let index = 0; index < MAX_DEPENDENCY_SCANS + 10; index++)
      extractScriptDeps(`import './x${index}.ts';`, resolve("src"));
    expect(cacheHooks.dependencyScanSize).toBe(MAX_DEPENDENCY_SCANS);
    // FIFO: the oldest entry was evicted and is scanned again.
    extractScriptDeps(source, resolve("src"));
    expect(scansOf(source)).toBe(3);
  });
});

describe("src= that cannot be used", () => {
  const MISSING_SRC_PAGE =
    '<nav>\n  <script data-bascik-build src="./scripts/nav-missing.ts"></script>\n</nav>';

  it("reports an unreadable src= file as the located build script error, without running an empty module", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const run = executeBuildScripts(MISSING_SRC_PAGE, "src/pages/index.html");
      await expect(run).rejects.toBeInstanceOf(BuildScriptError);
      await expect(run).rejects.toThrow(
        /build script error in "src\/pages\/index\.html" at \(line 2, column 3\):\nCannot read build script src "\.\/scripts\/nav-missing\.ts" \(.*src\/pages\/scripts\/nav-missing\.ts\): ENOENT/,
      );
      await expect(run).rejects.not.toThrow(/missing default export/);
      expect(mockExecFile).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("warns once and leaves an empty slot for an unreadable src= under onBuildScriptError 'warn'", async () => {
    (BascikConfig as any).scripts = {
      ...BascikConfig.scripts,
      onBuildScriptError: "warn",
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await executeBuildScripts(
        MISSING_SRC_PAGE,
        "src/pages/index.html",
      );
      expect(result).toBe("<nav>\n  \n</nav>");
      expect(mockExecFile).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        'Cannot read build script src "./scripts/nav-missing.ts"',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it.each(["data-bascik-build", "data-bascik-build-once"])(
    "rejects a %s tag with both src= and an inline body, naming both",
    async (directive) => {
      resolveWith("<p>ran</p>");
      await expect(
        executeBuildScripts(
          `<main>\n<script ${directive} src="./nav.ts">\n  export default () => "<p>inline</p>";\n</script></main>`,
          "src/pages/index.html",
        ),
      ).rejects.toThrow(
        /<script> tag has both src="\.\/nav\.ts" and an inline body in "src\/pages\/index\.html" at \(line 2, column 1\)\. A script with src= runs only that file, as in a browser: move the body into "\.\/nav\.ts" or remove src=\./,
      );
      expect(mockExecFile).not.toHaveBeenCalled();
    },
  );

  it("carries the src= plus body location as data for the dev overlay", async () => {
    const error = await executeBuildScripts(
      `<main>\n<script data-bascik-build src="./nav.ts">\n  export default () => "<p>inline</p>";\n</script></main>`,
      "src/pages/index.html",
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(BuildScriptError);
    expect(error).toMatchObject({ line: 2, column: 1 });
    expect((error as BuildScriptError).sourceFile).toMatch(
      /src[\\/]pages[\\/]index\.html$/,
    );
  });

  it("accepts a src= tag whose body is only whitespace", async () => {
    mockReadFile.mockResolvedValueOnce('export default () => "<p>file</p>";');
    resolveWith("<p>file</p>");
    expect(
      await executeBuildScripts(
        '<script data-bascik-build src="./nav.ts">\n  \n</script>',
        "src/pages/index.html",
      ),
    ).toBe("<p>file</p>");
  });
});
