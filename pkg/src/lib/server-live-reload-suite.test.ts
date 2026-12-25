import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";

// ─── Hoisted mock factories ───────────────────────────────────────────────────

const {
  mockServer,
  mockCreateSecureServer,
  registeredShutdownFns,
  mockExecuteServerScripts,
} = vi.hoisted(() => {
  const mockServer = {
    on: vi.fn().mockReturnThis(),
    once: vi.fn().mockReturnThis(),
    removeListener: vi.fn().mockReturnThis(),
    listen: vi
      .fn()
      .mockImplementation(
        (_port: number, hostnameOrCb: any, cb?: () => void) => {
          const callback =
            typeof hostnameOrCb === "function" ? hostnameOrCb : cb;
          callback?.();
        },
      ),
    close: vi.fn().mockImplementation((cb?: (err?: Error) => void) => {
      cb?.();
    }),
  };
  const mockCreateSecureServer = vi.fn(() => mockServer);
  const registeredShutdownFns: Array<() => void | Promise<void>> = [];
  const mockExecuteServerScripts = vi.fn(
    async (html: string, ..._rest: unknown[]) => html,
  );
  return {
    mockServer,
    mockCreateSecureServer,
    registeredShutdownFns,
    mockExecuteServerScripts,
  };
});

vi.mock("node:http", () => ({
  default: {
    createServer: vi.fn(() => mockServer),
  },
}));

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock("node:http2", () => ({
  default: {
    createSecureServer: mockCreateSecureServer,
    constants: { NGHTTP2_INTERNAL_ERROR: 2 },
  },
}));

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn().mockResolvedValue(Buffer.from("mock-cert")),
  access: vi.fn().mockResolvedValue(undefined), // certs exist by default
  stat: vi.fn().mockResolvedValue({ mtimeMs: 1_705_000_000_000, size: 1_024 }),
  // Streamed large-asset tier (prompt 140); configured per test.
  open: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  exec: vi.fn((...args: any[]) => {
    const cb = args[args.length - 1];
    if (typeof cb === "function") cb(null, "", "");
  }),
  execFile: vi.fn((...args: any[]) => {
    const cb = args[args.length - 1];
    if (typeof cb === "function") cb(null, { stdout: "", stderr: "" });
  }),
}));

vi.mock("node:fs", () => ({
  createReadStream: vi.fn(),
  existsSync: vi.fn(() => false),
}));

vi.mock("./mem.js", () => ({
  mem: {
    getPage: vi.fn(),
    getPageExact: vi.fn(),
    trackOpenPage: vi.fn(),
    untrackOpenPage: vi.fn(),
    buildErrors: vi.fn(() => []),
    hasBuildError: vi.fn(() => false),
    isBooting: false,
    setBootingDone: vi.fn(),
  },
}));

vi.mock("./config.js", () => ({
  shouldLog: vi.fn(() => true),
  BascikConfig: {
    base: "/",
    http: {
      httpCache: false,
      tls: {
        enabled: true,
      },
      rateLimit: true,
      hostname: "localhost",
      port: 8443,
    },
    scripts: {
      timeout: 30000,
    },
    logging: {
      level: "info",
      requests: true,
    },
    isProdServer: false,
    directory: {
      pages: "src/pages",
      components: ["src/components"],
      out: "dist",
    },
  },
}));

vi.mock("./events.js", () => ({
  eventEmitter: {
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  registerShutdownHandler: vi.fn((fn) => {
    registeredShutdownFns.push(fn);
  }),
  runShutdownHandlers: vi.fn(async () => {
    for (const fn of registeredShutdownFns) {
      await fn();
    }
  }),
}));

// The handler plans, then executes the plan (prompt 65). The mock keeps a
// single `executeServerScripts(html, request, timeout, filePath)` spy as the
// observation point so request-context assertions read naturally: the mocked
// planner records the html, and the mocked plan executor forwards to the spy.
vi.mock("./server-scripts.js", () => {
  return {
    executeServerScripts: mockExecuteServerScripts,
    // The plan is stored on the page (prompt 67); makePage builds a stub plan
    // carrying the html so the executor can forward it to the spy.
    executeServerScriptPlan: vi.fn(
      async (
        plan: any,
        request: unknown,
        context: unknown,
        timeout: number,
        filePath: string,
      ) =>
        Buffer.from(
          await mockExecuteServerScripts(
            plan.__html,
            request,
            context,
            timeout,
            filePath,
          ),
        ),
    ),
    streamServerScripts: vi.fn(),
    DEFAULT_SCRIPT_TIMEOUT_MS: 5000,
  };
});

vi.mock("./paths.js", () => ({
  // Faithful port of the real getHttpPath so is404Page logic is genuinely
  // exercised: pages/404.html → /404, pages/blog/index.html → /blog/.
  getHttpPath: vi.fn((p: string) =>
    p
      .replace(/^(?:.*\/)?pages/, "")
      .replace(/\.html$/, "")
      .replace(/\/index$/, "/"),
  ),
}));

vi.mock("./mime.js", () => ({
  MIME_MAP: new Map([
    [".css", "text/css; charset=utf-8"],
    [".js", "application/javascript; charset=utf-8"],
    [".png", "image/png"],
  ]),
}));

// ─── Imports (after mocks) ────────────────────────────────────────────────────

import { resolve } from "node:path";
import { startHttp2Server } from "./http2.ts";
import {
  getSseManager,
  resetActiveRateLimiter,
  resetSseManager,
  startServerInstance,
} from "./server.ts";
import { DEFAULT_MAX_SSE_CONNECTIONS } from "./sse.ts";
import { mem } from "./mem.ts";
import {
  epochNow,
  getLiveReloadScript,
  LIVE_RELOAD_SERVED_ATTR,
} from "./live-reload.ts";
import { getHttpPath } from "./paths.ts";
import { BascikConfig } from "./config.ts";
import { createReadStream, existsSync } from "node:fs";
import { stat, readFile, access, open } from "node:fs/promises";
import { Readable, Writable } from "node:stream";
import {
  MAX_BUFFERED_ASSET_BYTES,
  getOpenStreamedAssetHandles,
} from "./caching.ts";
import { exec, execFile } from "node:child_process";
import { eventEmitter } from "./events.ts";
import { clearBootFailure, setBootFailure } from "./boot-failure.ts";

const mockMem = mem as unknown as {
  getPage: ReturnType<typeof vi.fn>;
  getPageExact: ReturnType<typeof vi.fn>;
  trackOpenPage: ReturnType<typeof vi.fn>;
  untrackOpenPage: ReturnType<typeof vi.fn>;
  buildErrors: ReturnType<typeof vi.fn>;
  hasBuildError: ReturnType<typeof vi.fn>;
  isBooting: boolean;
  setBootingDone: ReturnType<typeof vi.fn>;
};
const mockCreateReadStream = createReadStream as unknown as ReturnType<
  typeof vi.fn
>;
const mockStat = stat as unknown as ReturnType<typeof vi.fn>;
const mockOpen = open as unknown as ReturnType<typeof vi.fn>;
const mockReadFile = readFile as unknown as ReturnType<typeof vi.fn>;
const mockAccess = access as unknown as ReturnType<typeof vi.fn>;
const mockExec = exec as unknown as ReturnType<typeof vi.fn>;
const mockExecFile = execFile as unknown as ReturnType<typeof vi.fn>;

// ─────────────────────────────────────────────────────────────────────────────

beforeEach(async () => {
  mockStat.mockClear();
  mockOpen.mockReset();
  mockReadFile.mockClear();
  mockAccess.mockClear();
  mockExec.mockClear();
  mockExecFile.mockClear();
  mockCreateReadStream.mockClear();
  mockExecuteServerScripts.mockClear();
  mockServer.listen.mockClear();
  mockServer.close.mockClear();
  mockMem.getPage.mockClear();
  mockMem.getPageExact.mockClear();
  mockMem.trackOpenPage.mockClear();
  mockMem.untrackOpenPage.mockClear();
  mockMem.setBootingDone.mockClear();
  (eventEmitter.on as ReturnType<typeof vi.fn>).mockClear();
  (eventEmitter.removeListener as ReturnType<typeof vi.fn>).mockClear();
  registeredShutdownFns.length = 0;
  resetActiveRateLimiter();
  resetSseManager();
  (BascikConfig as any).isProdServer = false;
  mockMem.isBooting = false;
  // No exact-match pages by default: http2 falls back to mem.getPage (mocked per-test).
  mockMem.getPageExact.mockReturnValue(undefined);
  // Static asset ETags are cached module-globally by file path (prompt 39);
  // without clearing, a test that populates the cache for `/style.css`
  // leaks a stale entry into every later test using the same path.
  const { STATIC_CACHE_METADATA } = await import("./caching.ts");
  STATIC_CACHE_METADATA.clear();
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

const makeStream = () => ({
  respond: vi.fn(),
  end: vi.fn(),
  write: vi.fn(),
  close: vi.fn(),
  on: vi.fn(),
  destroyed: false,
  pipe: vi.fn(),
  session: { socket: { remoteAddress: "127.0.0.1" } },
});

const makeHeaders = (
  path?: string,
  method = "GET",
  acceptEncoding = "",
  referer?: string,
  extra: Record<string, string> = {},
) => ({
  ":path": path,
  ":method": method,
  "accept-encoding": acceptEncoding,
  referer,
  ...extra,
});

const getStreamHandler = () => {
  const call = mockServer.on.mock.calls.find((c: any[]) => c[0] === "stream");
  // If the server didn't register a stream listener, check if it's because TLS is disabled
  // and it registered a standard HTTP 'request' listener instead.
  if (!call) {
    const httpCall = mockServer.on.mock.calls.find(
      (c: any[]) => c[0] === "request",
    );
    if (httpCall) {
      // Return a wrapper that converts mockStream / mockHeaders into adapted HTTP objects
      return async (mockStream: any, mockHeaders: any) => {
        const reqMsg = {
          method: mockHeaders[":method"] ?? "GET",
          url: mockHeaders[":path"],
          headers: mockHeaders,
          socket: { remoteAddress: "127.0.0.1" },
        };
        const resMsg = {
          headersSent: false,
          destroyed: false,
          writeHead: vi.fn((status, headers) => {
            mockStream.respond({ ":status": status, ...headers });
          }),
          write: vi.fn((chunk) => mockStream.write(chunk)),
          end: vi.fn(function (chunk) {
            if (arguments.length === 0 || chunk === undefined) {
              mockStream.end(undefined);
            } else {
              mockStream.end(chunk);
            }
          }),
          destroy: vi.fn(),
          on: vi.fn((event, cb) => mockStream.on(event, cb)),
        };
        await httpCall[1](reqMsg, resMsg);
      };
    }
  }
  return call?.[1] as
    ((stream: any, headers: any) => Promise<void>) | undefined;
};

/**
 * Returns a mock page suitable for most response tests. Pass
 * `hasServerScripts: true` to attach a stub `serverScriptPlan` built from the
 * page content (the executor mock forwards `__html` to the spy).
 */
const makePage = (overrides: Record<string, unknown> = {}) => {
  const { hasServerScripts, ...rest } = overrides as {
    hasServerScripts?: boolean;
  } & Record<string, unknown>;
  const page: Record<string, unknown> = {
    relativePagePath: "pages/about.html",
    absolutePagePath: "/abs/pages/about.html",
    content: Buffer.from("<html>About</html>"),
    compressedContent: undefined as Buffer | undefined,
    usedComponentsSet: new Set<string>(),
    ...rest,
  };
  if (hasServerScripts) {
    const html = (page.content as Buffer).toString();
    page.serverScriptPlan = {
      segments: [{ kind: "static", bytes: Buffer.from(html) }],
      firstStreamIndex: -1,
      __html: html,
    };
  }
  return page;
};

// ─────────────────────────────────────────────────────────────────────────────
// Server setup
// ─────────────────────────────────────────────────────────────────────────────

export {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  createHash,
  mockServer,
  mockCreateSecureServer,
  registeredShutdownFns,
  mockExecuteServerScripts,
  startHttp2Server,
  resetActiveRateLimiter,
  resetSseManager,
  startServerInstance,
  mem,
  BascikConfig,
  createReadStream,
  stat,
  readFile,
  access,
  open,
  Readable,
  Writable,
  MAX_BUFFERED_ASSET_BYTES,
  getOpenStreamedAssetHandles,
  exec,
  execFile,
  eventEmitter,
  mockMem,
  mockCreateReadStream,
  mockStat,
  mockOpen,
  mockReadFile,
  mockAccess,
  mockExec,
  mockExecFile,
  makeStream,
  makeHeaders,
  getStreamHandler,
  makePage,
};

describe("startHttp2Server – SSE live-reload (/bascik-live-reload)", () => {
  const mockEventEmitter = eventEmitter as unknown as {
    on: ReturnType<typeof vi.fn>;
    removeListener: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    await startHttp2Server();
  });

  /** Fires the registered "transpiled" event listener for /bascik-live-reload. */
  const fireTranspiled = (relativePagePath: string) => {
    const [, handler] = mockEventEmitter.on.mock.calls.find(
      (c: any[]) => c[0] === "transpiled",
    ) as [string, (arg: { relativePagePath: string }) => void];
    handler({ relativePagePath });
  };

  it("responds with content-type text/event-stream and sends a connected message", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    expect(stream.respond).toHaveBeenCalledWith(
      expect.objectContaining({ "content-type": "text/event-stream" }),
    );
    expect(stream.write).toHaveBeenCalledWith(
      expect.stringMatching(/^data: connected boot=[0-9a-f]{32}\n\n$/),
    );
  });

  it("sends every reload to a connection that names no page", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    fireTranspiled("pages/about.html");
    expect(stream.write).toHaveBeenCalledWith(
      expect.stringMatching(/^data: reload \d+\n\n$/),
    );
  });

  it("sends reload when the page it names is rebuilt", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload?page=/about"));
    fireTranspiled("pages/about.html");
    expect(stream.write).toHaveBeenCalledWith(
      expect.stringMatching(/^data: reload \d+\n\n$/),
    );
  });

  it("does not send reload when another page is rebuilt", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(
      stream,
      makeHeaders("/bascik-live-reload?page=/getting-started"),
    );
    fireTranspiled("pages/about.html");
    const reloadCalls = stream.write.mock.calls.filter(
      (c: any[]) => typeof c[0] === "string" && c[0].startsWith("data: reload"),
    );
    expect(reloadCalls).toHaveLength(0);
  });

  it("removes event listeners when the SSE stream closes", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    // Trigger the stream close callback registered by the handler.
    const closeCallback = stream.on.mock.calls.find(
      (c: any[]) => c[0] === "close",
    )?.[1] as () => void;
    closeCallback?.();
    expect(mockEventEmitter.removeListener).toHaveBeenCalledWith(
      "transpiled",
      expect.any(Function),
    );
    expect(mockEventEmitter.removeListener).toHaveBeenCalledWith(
      "asset-changed",
      expect.any(Function),
    );
  });

  // A page that loaded before its rebuild finished can miss the reload; the
  // connect message tells it which version is stored now.
  it("sends the stored version of the open page with the connected message", async () => {
    mockMem.getPageExact.mockImplementation((path: string) =>
      path === "/faq"
        ? makePage({
            content: Buffer.from(
              `<p>faq</p>${getLiveReloadScript("/bascik-live-reload", "41")}`,
            ),
          })
        : undefined,
    );
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload?page=/faq"));
    expect(stream.write).toHaveBeenCalledWith(
      expect.stringMatching(/^data: connected 41 boot=[0-9a-f]{32}\n\n$/),
    );
  });

  /** Stores pages by path, each with a version and how long ago it was stored. */
  const storePages = (
    pages: Record<string, { version: string; ageMs?: number }>,
  ) =>
    mockMem.getPageExact.mockImplementation((path: string) => {
      const page = Object.hasOwn(pages, path) ? pages[path] : undefined;
      return (
        page &&
        makePage({
          relativePagePath: `pages${path}.html`,
          storedAt: epochNow() - (page.ageMs ?? 5000),
          content: Buffer.from(
            getLiveReloadScript("/bascik-live-reload", page.version),
          ),
        })
      );
    });
  const connect = async (query: string) => {
    const stream = makeStream();
    await getStreamHandler()!(
      stream,
      makeHeaders(`/bascik-live-reload?${query}`),
    );
    const sent = (start: string): string[] =>
      stream.write.mock.calls
        .map((call: any[]) => String(call[0]))
        .filter((message: string) => message.startsWith(start));
    return { sent, stream };
  };

  // A page's referrer policy can leave only the origin in the Referer, and the
  // version of the home page then reloaded it without end.
  it("goes by the page's own name, never by the Referer", async () => {
    storePages({ "/": { version: "41" }, "/faq": { version: "7" } });
    const stream = makeStream();
    await getStreamHandler()!(
      stream,
      makeHeaders(
        "/bascik-live-reload?page=%2Ffaq&at=%2Ffaq",
        "GET",
        "",
        "https://localhost:8443/",
      ),
    );
    expect(stream.write).toHaveBeenCalledWith(
      expect.stringMatching(/^data: connected 7 boot=/),
    );
  });

  it.each([
    "/nowhere",
    "/../../etc/passwd",
    "/etc/passwd\u001b[31m\n",
    "__proto__",
    "%",
  ])("treats a page name from the network, %j, as a key only", async (name) => {
    storePages({ "/faq": { version: "7" } });
    const reads = [mockStat, mockOpen, mockReadFile];
    for (const read of reads) read.mockClear(); // the server's own start
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const value = encodeURIComponent(name);
      const { sent } = await connect(`page=${value}&at=${value}`);
      expect(sent("data: connected boot=")).toHaveLength(1);
      expect(sent("data: assets")).toHaveLength(0);
      fireTranspiled("pages/faq.html");
      expect(sent("data: reload")).toHaveLength(0);
      for (const read of reads) expect(read).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  // Another page's error would cover a page that works.
  describe("the error of a page whose build failed", () => {
    const BOOKS = "src/pages/books.html";
    const TEMPLATE = "src/pages/books/[slug].html";
    const ERROR = "event: build-error";
    const failNow = (source: string) => {
      const [, handler] = mockEventEmitter.on.mock.calls.find(
        (c: any[]) => c[0] === "build-error",
      ) as [string, (error: { message: string }, pages: string[]) => void];
      handler({ message: "Broken" }, [resolve(source)]);
    };
    const stored = (pages: Record<string, string>) =>
      mockMem.getPageExact.mockImplementation((path: string) =>
        Object.hasOwn(pages, path)
          ? makePage({
              relativePagePath: `pages${path}.html`,
              absolutePagePath: pages[path],
            })
          : undefined,
      );
    beforeEach(() =>
      stored({
        "/books": BOOKS,
        "/books/emma": TEMPLATE,
        "/books/new": "src/pages/books/new.html",
        "/authors": "src/pages/authors.html",
        "/404": "src/pages/404.html",
        "/500": "src/pages/500.html",
      }),
    );
    afterEach(() => {
      mockMem.buildErrors.mockReset().mockReturnValue([]);
      mockMem.hasBuildError.mockReset().mockReturnValue(false);
    });

    const tabs: [tab: string, query: string, source: string, errors: number][] =
      [
        ["on the page", "page=/books&at=/books", BOOKS, 1],
        ["on another page", "page=/authors&at=/authors", BOOKS, 0],
        [
          "on a page its template made",
          "page=/books/emma&at=/books/emma",
          TEMPLATE,
          1,
        ],
        ["on a 500 page in its place", "page=/500&at=/books", BOOKS, 1],
        ["on a 500 page in another's place", "page=/500&at=/authors", BOOKS, 0],
        [
          "on the 404 page where it was never built",
          "page=/404&at=/new",
          "src/pages/new.html",
          1,
        ],
        [
          "on the 404 page where its template was never built",
          "page=/404&at=/books/persuasion",
          TEMPLATE,
          1,
        ],
        ["on the 404 page elsewhere", "page=/404&at=/new", BOOKS, 0],
        ["that names no page", "", BOOKS, 1],
        ["that names its page and no address", "page=/books", BOOKS, 1],
        [
          "on a page of its own where a template has the same address",
          "page=/books/new&at=/books/new",
          TEMPLATE,
          0,
        ],
      ];
    it.each(tabs)(
      "reaches a tab %s: %s",
      async (_tab, query, source, errors) => {
        const { sent } = await connect(query);
        failNow(source);
        expect(sent(ERROR)).toHaveLength(errors);
      },
    );

    it.each(tabs)(
      "is shown to a tab that opens later %s: %s",
      async (_tab, query, source, errors) => {
        mockMem.buildErrors.mockReturnValue([
          [resolve(source), { message: "Broken" }],
        ]);
        const { sent } = await connect(query);
        expect(sent(ERROR)).toHaveLength(errors);
      },
    );

    describe("stands until a build of its file has ended well", () => {
      const RELOAD = "data: reload";
      beforeEach(() => {
        vi.mocked(existsSync).mockReturnValue(true);
      });
      afterEach(() => {
        vi.mocked(existsSync).mockReturnValue(false);
      });
      const fire = (event: string, payload?: unknown) => {
        for (const [name, handler] of mockEventEmitter.on.mock.calls)
          if (name === event) handler(payload);
      };
      /** `source` fails while the tab is open, or did before it opened. */
      const tabShowing = async (query: string, source: string) => {
        mockMem.hasBuildError.mockImplementation(
          (file: string) => resolve(file) === resolve(source),
        );
        mockMem.buildErrors.mockReturnValue([
          [resolve(source), { message: "Broken" }],
        ]);
        const tab = await connect(query);
        expect(tab.sent(ERROR)).toHaveLength(1);
        return tab;
      };
      /** All pages of every file are stored. */
      const mend = () => {
        mockMem.hasBuildError.mockReturnValue(false);
        fire("file-built");
      };

      it.each([
        ["on a page of the template", "page=/books/emma&at=/books/emma"],
        ["on the 404 page", "page=/404&at=/books/persuasion"],
        // Served where the site has no 404 page of its own (server.test.ts).
        ["on the page that says it did not build", "boot=1&at=/books/emma"],
      ])("reloads a tab %s once, then", async (_tab, query) => {
        const { sent } = await tabShowing(query, TEMPLATE);
        // The first page of the template, and a build of another file.
        fire("page-stored", { relativePagePath: "pages/books/emma.html" });
        fire("transpiled", { relativePagePath: "pages/books/emma.html" });
        fire("file-built");
        expect(sent(RELOAD)).toHaveLength(0);
        mend();
        fire("file-built");
        expect(sent(RELOAD)).toHaveLength(1);
      });

      it("reloads a tab that was told while it was open", async () => {
        const { sent } = await connect("page=/books&at=/books");
        failNow(BOOKS);
        mend();
        expect(sent(RELOAD)).toHaveLength(1);
      });

      // A compile's reloads can be held until its end, after the mending.
      it("reloads once for a held reload and the mending", async () => {
        const { sent } = await tabShowing("page=/books&at=/books", BOOKS);
        mockMem.hasBuildError.mockReturnValue(false);
        fire("transpiled", { relativePagePath: "pages/books.html" });
        fire("file-built");
        expect(sent(RELOAD)).toHaveLength(1);
      });

      it.each([
        ["on that page", "page=/books/emma&at=/books/emma", 1],
        ["on the page that says it did not build", "boot=1&at=/books/emma", 1],
        ["on another page of the template", "page=/404&at=/books/evelina", 0],
      ])(
        "reloads a tab %s when a build that stored the page fails, and tells it the error when it connects again",
        async (_tab, query, reloads) => {
          const { sent } = await tabShowing(query, TEMPLATE);
          fire("page-stored", { relativePagePath: "pages/books/emma.html" });
          fire("transpiled", { relativePagePath: "pages/books/emma.html" });
          expect(sent(RELOAD)).toHaveLength(0);
          failNow(TEMPLATE);
          expect(sent(RELOAD)).toHaveLength(reloads);
          expect(sent(ERROR)).toHaveLength(2 - reloads);
          // A failed build with nothing new for the tab.
          failNow(TEMPLATE);
          expect(sent(RELOAD)).toHaveLength(reloads);
        },
      );

      it("an error that is not about pages does not end the wait", async () => {
        const { sent } = await tabShowing(
          "page=/books/emma&at=/books/emma",
          TEMPLATE,
        );
        fire("transpiled", { relativePagePath: "pages/books/emma.html" });
        fire("build-error", { message: "An exec script failed" });
        expect(sent(RELOAD)).toHaveLength(0);
        expect(sent(ERROR)).toHaveLength(2);
      });

      // The other pages are built again after the delete: a tab that reloaded
      // at the first of them would reload again for its new 404 page.
      it("or until its file is deleted and the other pages are built again", async () => {
        const { sent } = await tabShowing("page=/books&at=/books", BOOKS);
        vi.mocked(existsSync).mockReturnValue(false);
        mend();
        expect(sent(RELOAD)).toHaveLength(0);
        fire("file-removed", "src/pages/authors.html");
        expect(sent(RELOAD)).toHaveLength(0);
        fire("file-removed", BOOKS);
        fire("file-removed", BOOKS);
        expect(sent(RELOAD)).toHaveLength(1);
      });

      it("a file that is back and fails again keeps its error", async () => {
        const { sent } = await tabShowing("page=/books&at=/books", BOOKS);
        fire("file-removed", BOOKS);
        expect(sent(RELOAD)).toHaveLength(0);
      });

      it("reloads no tab that shows no error", async () => {
        const { sent } = await connect("page=/404&at=/books/persuasion");
        fire("transpiled", { relativePagePath: "pages/books/emma.html" });
        fire("file-built");
        expect(sent(RELOAD)).toHaveLength(0);
      });

      it("does not keep a tab from a page of another file", async () => {
        const { sent } = await tabShowing(
          "page=/404&at=/books",
          "src/pages/404.html",
        );
        fire("transpiled", { relativePagePath: "pages/books.html" });
        expect(sent(RELOAD)).toHaveLength(1);
      });

      it("is told to a page that names no page, and leaves it too", async () => {
        const { sent } = await tabShowing("", BOOKS);
        mend();
        expect(sent(RELOAD)).toHaveLength(1);
      });

      it("the page that says it did not build loads again at once when it was mended before it connected", async () => {
        const { sent } = await connect("boot=1&at=/books");
        expect(sent(ERROR)).toHaveLength(0);
        expect(sent(RELOAD)).toHaveLength(1);
      });

      it("a tab that closes listens no more", async () => {
        const { stream } = await connect("page=/books&at=/books");
        for (const [event, handler] of stream.on.mock.calls)
          if (event === "close") handler();
        for (const event of ["file-built", "file-removed"])
          expect(mockEventEmitter.removeListener).toHaveBeenCalledWith(
            event,
            expect.any(Function),
          );
      });
    });
  });

  // A 404 or 500 page is shown at another page's address.
  describe("a custom error page", () => {
    it("is sent its own version, not the failed page's, which it would never match", async () => {
      storePages({ "/faq": { version: "41" }, "/500": { version: "7" } });
      const { sent } = await connect("page=/500&at=/faq");
      expect(sent("data: connected 7 boot=")).toHaveLength(1);
    });

    it.each([
      ["stored after the 500 page's request arrived", 6000, 1],
      ["the one that failed", 4000, 0],
    ])("with a page at its address %s", async (_, servedAgoMs, messages) => {
      storePages({ "/faq": { version: "41" }, "/500": { version: "7" } });
      const { sent } = await connect(
        `page=/500&at=/faq&served=${epochNow() - servedAgoMs}`,
      );
      const ages = sent("data: assets ");
      expect(ages).toHaveLength(messages);
      for (const age of ages) {
        const ms = Number(age.slice("data: assets ".length));
        expect(ms).toBeGreaterThanOrEqual(5000);
        expect(ms).toBeLessThan(60_000);
      }
    });

    // In a browser this depends on a few milliseconds: the error page loaded
    // twice when a page on screen broke.
    it("as served for a page that fails, does not reload for that failure, and does for a later one", async () => {
      storePages({ "/500": { version: "7" } });
      const storedPages = mockMem.getPageExact.getMockImplementation() as (
        path: string,
      ) => unknown;
      const failing = makePage({
        relativePagePath: "pages/faq.html",
        hasServerScripts: true,
        storedAt: epochNow(),
      });
      mockMem.getPageExact.mockImplementation((path: string) =>
        path === "/faq" ? failing : storedPages(path),
      );
      mockExecuteServerScripts.mockRejectedValueOnce(new Error("boom"));
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const stream = makeStream();
      await getStreamHandler()!(stream, makeHeaders("/faq"));
      error.mockRestore();
      expect(stream.respond).toHaveBeenCalledWith(
        expect.objectContaining({ ":status": 500 }),
      );
      const served = new RegExp(`${LIVE_RELOAD_SERVED_ATTR}="([^"]+)"`).exec(
        String(stream.end.mock.calls[0][0]),
      )?.[1];

      const query = `page=/500&at=/faq&served=${served}`;
      expect((await connect(query)).sent("data: assets ")).toHaveLength(0);
      failing.storedAt = epochNow();
      expect((await connect(query)).sent("data: assets ")).toHaveLength(1);
    });

    it("is told the age of the page at its address when it does not say when it was served", async () => {
      storePages({ "/faq": { version: "41" }, "/404": { version: "7" } });
      const { sent } = await connect("page=/404&at=/faq&served=");
      expect(sent("data: assets ")).toHaveLength(1);
    });

    it.each([
      ["pages/500.html", 1],
      ["pages/faq.html", 1],
      ["pages/404.html", 0],
      ["pages/about.html", 0],
    ])("when %s is rebuilt, gets %i reload", async (rebuilt, reloads) => {
      storePages({
        "/faq": { version: "41" },
        "/404": { version: "3" },
        "/500": { version: "7" },
      });
      const { sent } = await connect("page=/500&at=/faq");
      fireTranspiled(rebuilt);
      expect(sent("data: reload")).toHaveLength(reloads);
    });

    it("at an address with no page, a 500 page stands in for the 404 page", async () => {
      storePages({ "/404": { version: "3" }, "/500": { version: "7" } });
      const { sent } = await connect("page=/500&at=/missing");
      expect(sent("data: assets ")).toHaveLength(1);
      fireTranspiled("pages/404.html");
      expect(sent("data: reload")).toHaveLength(1);
    });
  });

  it("calls mem.trackOpenPage with the page a connection names", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload?page=/faq"));
    expect(mockMem.trackOpenPage).toHaveBeenCalledWith("/faq");
  });

  it("calls mem.untrackOpenPage when the SSE stream closes", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload?page=/faq"));
    const closeCallback = stream.on.mock.calls.find(
      (c: any[]) => c[0] === "close",
    )?.[1] as () => void;
    closeCallback?.();
    expect(mockMem.untrackOpenPage).toHaveBeenCalledWith("/faq");
  });

  it("does not call mem.trackOpenPage when a connection names no page", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    expect(mockMem.trackOpenPage).not.toHaveBeenCalled();
  });

  it("responds 404 in --server mode (SSE only runs in dev)", async () => {
    const { BascikConfig } = await import("./config.ts");
    (BascikConfig as any).isProdServer = true;
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    expect(stream.respond).toHaveBeenCalledWith(
      expect.objectContaining({ ":status": 404 }),
    );
    (BascikConfig as any).isProdServer = false;
  });
});

describe("startHttp2Server – SSE connection cap", () => {
  beforeEach(async () => {
    await startHttp2Server();
  });

  /** Fills the live-reload manager to its cap with idle stand-in clients. */
  const fillSseManager = () => {
    const manager = getSseManager();
    for (let i = 0; i < DEFAULT_MAX_SSE_CONNECTIONS; i++) {
      manager.addClient({
        headersSent: true,
        destroyed: false,
        write: vi.fn(() => true),
        end: vi.fn(),
        close: vi.fn(),
        on: vi.fn(),
        off: vi.fn(),
      } as any);
    }
    expect(manager.activeClientCount).toBe(DEFAULT_MAX_SSE_CONNECTIONS);
  };

  /**
   * A stream that behaves like Node's: a second `respond` after headers are
   * committed throws ERR_HTTP2_HEADERS_SENT.
   */
  const makeStrictStream = () => {
    const stream = makeStream();
    let headersSent = false;
    stream.respond = vi.fn(() => {
      if (headersSent) {
        const err = new Error("Response has already been initiated.");
        (err as NodeJS.ErrnoException).code = "ERR_HTTP2_HEADERS_SENT";
        throw err;
      }
      headersSent = true;
    });
    return stream;
  };

  it("answers 503 and ends the stream once the cap is reached, before committing a 200", async () => {
    fillSseManager();
    const handler = getStreamHandler()!;
    const stream = makeStrictStream();
    await handler(stream, makeHeaders("/bascik-live-reload?page=/about"));
    expect(stream.respond).toHaveBeenCalledTimes(1);
    expect(stream.respond).toHaveBeenCalledWith(
      expect.objectContaining({ ":status": 503 }),
    );
    expect(stream.respond).not.toHaveBeenCalledWith(
      expect.objectContaining({ ":status": 200 }),
    );
    expect(stream.end).toHaveBeenCalledWith("Too Many SSE Connections");
    expect(stream.write).not.toHaveBeenCalled();
    expect(getSseManager().activeClientCount).toBe(DEFAULT_MAX_SSE_CONNECTIONS);
  });

  it("does not leave the referring page tracked as open when the cap rejects the connection", async () => {
    fillSseManager();
    const handler = getStreamHandler()!;
    const stream = makeStrictStream();
    await handler(stream, makeHeaders("/bascik-live-reload?page=/about"));
    // Either never tracked, or tracked and balanced: the open-page count for
    // /about must not stay raised by a connection that was refused.
    expect(mockMem.trackOpenPage.mock.calls.length).toBe(
      mockMem.untrackOpenPage.mock.calls.length,
    );
  });

  it("accepts a new connection again once a slot frees up", async () => {
    fillSseManager();
    const handler = getStreamHandler()!;
    const rejected = makeStrictStream();
    await handler(rejected, makeHeaders("/bascik-live-reload"));
    expect(rejected.respond).toHaveBeenCalledWith(
      expect.objectContaining({ ":status": 503 }),
    );

    const manager = getSseManager();
    manager.removeClient(1);
    const accepted = makeStrictStream();
    await handler(accepted, makeHeaders("/bascik-live-reload"));
    expect(accepted.respond).toHaveBeenCalledWith(
      expect.objectContaining({
        ":status": 200,
        "content-type": "text/event-stream",
      }),
    );
    expect(accepted.write).toHaveBeenCalledWith(
      expect.stringMatching(/^data: connected boot=[0-9a-f]{32}\n\n$/),
    );
  });
});

describe("startHttp2Server – SSE boot-done event", () => {
  const mockEventEmitter = eventEmitter as unknown as {
    on: ReturnType<typeof vi.fn>;
    removeListener: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    await startHttp2Server();
  });

  const fireBootDone = () => {
    const [, handler] = mockEventEmitter.on.mock.calls.find(
      (c: any[]) => c[0] === "boot-done",
    ) as [string, () => void];
    handler();
  };

  it("registers a boot-done listener on the SSE connection", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    const events = mockEventEmitter.on.mock.calls.map((c: any[]) => c[0]);
    expect(events).toContain("boot-done");
  });

  it("sends reload to the SSE client when boot-done fires", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload?page=/about"));
    fireBootDone();
    expect(stream.write).toHaveBeenCalledWith(
      expect.stringMatching(/^data: reload \d+\n\n$/),
    );
  });

  it("immediately reloads boot-page SSE clients when boot is already complete", async () => {
    mockMem.isBooting = false;
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload?boot=1"));
    expect(stream.write).toHaveBeenCalledWith(
      expect.stringMatching(/^data: reload \d+\n\n$/),
    );
  });

  it("removes the boot-done listener when the SSE stream closes", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    const closeCallback = stream.on.mock.calls.find(
      (c: any[]) => c[0] === "close",
    )?.[1] as () => void;
    closeCallback?.();
    expect(mockEventEmitter.removeListener).toHaveBeenCalledWith(
      "boot-done",
      expect.any(Function),
    );
  });

  it("does not write to the SSE stream when it is destroyed (boot-done race)", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    (stream as any).destroyed = true;
    fireBootDone();
    // Only the initial "data: connected" write should be present, not a reload.
    expect(stream.write).not.toHaveBeenCalledWith("data: reload\n\n");
  });

  // During boot the `transpiled` event is buffered until the post phase ran,
  // so a boot page waits on the never-buffered `page-stored` event instead.
  describe("boot page reloads as soon as its own page is in memory", () => {
    const BOOT_PATH = "/bascik-live-reload?boot=1";
    const reloadWrites = (stream: ReturnType<typeof makeStream>) =>
      stream.write.mock.calls.filter((call: any[]) =>
        /^data: reload \d+\n\n$/.test(String(call[0])),
      );
    const firePageStored = (relativePagePath: string) => {
      // Stored first, as in mem.storePage, which finds it with or without the
      // trailing slash of an index route.
      const stored = getHttpPath(relativePagePath);
      mockMem.getPageExact.mockImplementation((path: string) =>
        path === stored || `${path}/` === stored
          ? makePage({ relativePagePath })
          : undefined,
      );
      const [, handler] = mockEventEmitter.on.mock.calls.find(
        (c: any[]) => c[0] === "page-stored",
      ) as [string, (arg: { relativePagePath: string }) => void];
      handler({ relativePagePath });
    };

    beforeEach(() => {
      mockMem.isBooting = true;
      mockMem.getPageExact.mockReturnValue(undefined);
    });

    afterEach(() => {
      mockMem.isBooting = false;
      mockMem.getPageExact.mockReset();
    });

    it("boot=1 client at / reloads when / is stored before boot-done", async () => {
      const handler = getStreamHandler()!;
      const stream = makeStream();
      await handler(stream, makeHeaders(`${BOOT_PATH}&at=/`));
      expect(reloadWrites(stream)).toHaveLength(0);

      // Another page landing in memory is not this tab's page.
      firePageStored("pages/about.html");
      expect(reloadWrites(stream)).toHaveLength(0);

      firePageStored("pages/index.html");
      expect(reloadWrites(stream)).toHaveLength(1);
      // The tab is leaving the boot page now, so every other reload listener
      // is retired: boot-done, a later page-stored match, and the buffered
      // `transpiled` event for this page that flushes at boot end.
      for (const event of [
        "boot-done",
        "page-stored",
        "transpiled",
        "asset-changed",
      ]) {
        expect(mockEventEmitter.removeListener).toHaveBeenCalledWith(
          event,
          expect.any(Function),
        );
      }
    });

    // Audit 159 finding 43: boot ended with a component that does not load,
    // so no page will land until it is fixed. The boot tab shows the error
    // in the overlay and reloads once the fixed page is stored.
    it("sends a boot failure to a boot client instead of reloading it into a 404", async () => {
      mockMem.isBooting = false;
      setBootFailure({
        message:
          "[bascik] TypeScript transformation failed in src/components/a.html:1:1: x",
        file: "src/components/a.html",
      });
      try {
        const handler = getStreamHandler()!;
        const stream = makeStream();
        await handler(stream, makeHeaders(`${BOOT_PATH}&at=/`));
        expect(reloadWrites(stream)).toHaveLength(0);
        expect(stream.write).toHaveBeenCalledWith(
          expect.stringMatching(
            /^event: build-error\ndata: \{"message":"\[bascik\] TypeScript transformation failed/,
          ),
        );
        firePageStored("pages/index.html");
        expect(reloadWrites(stream)).toHaveLength(1);
      } finally {
        clearBootFailure();
      }
    });

    // The real page's own (non-boot) connection reloads once at boot end,
    // from the flushed `transpiled` event; boot-done would be a second reload
    // for the same tab milliseconds later.
    it("does not subscribe a non-boot client whose page is already in memory to boot-done", async () => {
      mockMem.getPageExact.mockReturnValue(makePage());
      const handler = getStreamHandler()!;
      const stream = makeStream();
      await handler(stream, makeHeaders("/bascik-live-reload?page=/"));
      expect(mockMem.getPageExact).toHaveBeenCalledWith("/");
      const events = mockEventEmitter.on.mock.calls.map((c: any[]) => c[0]);
      expect(events).not.toContain("boot-done");
      expect(events).toContain("transpiled");
      expect(reloadWrites(stream)).toHaveLength(0);
    });

    it("still subscribes a non-boot client to boot-done when its page is not in memory or it names none", async () => {
      const handler = getStreamHandler()!;
      await handler(
        makeStream(),
        makeHeaders("/bascik-live-reload?page=/about"),
      );
      await handler(makeStream(), makeHeaders("/bascik-live-reload"));
      const bootDoneSubscriptions = mockEventEmitter.on.mock.calls.filter(
        (c: any[]) => c[0] === "boot-done",
      );
      expect(bootDoneSubscriptions).toHaveLength(2);
    });

    it("matches an index route whose address omits the trailing slash", async () => {
      const handler = getStreamHandler()!;
      const stream = makeStream();
      await handler(stream, makeHeaders(`${BOOT_PATH}&at=/blog`));
      firePageStored("pages/blog/index.html");
      expect(reloadWrites(stream)).toHaveLength(1);
    });

    it("reloads immediately on connect when its page is already in memory during boot", async () => {
      // The page landed between the boot page being served and the SSE
      // connection arriving, so no later page-stored event will announce it.
      mockMem.getPageExact.mockReturnValue(makePage());
      const handler = getStreamHandler()!;
      const stream = makeStream();
      await handler(stream, makeHeaders(`${BOOT_PATH}&at=/about`));
      expect(mockMem.getPageExact).toHaveBeenCalledWith("/about");
      expect(reloadWrites(stream)).toHaveLength(1);
      expect(mockEventEmitter.removeListener).toHaveBeenCalledWith(
        "boot-done",
        expect.any(Function),
      );
    });

    it("keeps waiting on connect when its page is not in memory yet", async () => {
      const handler = getStreamHandler()!;
      const stream = makeStream();
      await handler(stream, makeHeaders(`${BOOT_PATH}&at=/about`));
      expect(reloadWrites(stream)).toHaveLength(0);
      fireBootDone();
      expect(reloadWrites(stream)).toHaveLength(1);
    });

    it("does not subscribe a non-boot client, or a boot client without an address, to page-stored", async () => {
      const handler = getStreamHandler()!;
      await handler(makeStream(), makeHeaders("/bascik-live-reload?page=/"));
      await handler(makeStream(), makeHeaders(BOOT_PATH));
      const events = mockEventEmitter.on.mock.calls.map((c: any[]) => c[0]);
      expect(events).not.toContain("page-stored");
    });

    it("removes the page-stored listener when the SSE stream closes", async () => {
      const handler = getStreamHandler()!;
      const stream = makeStream();
      await handler(stream, makeHeaders(`${BOOT_PATH}&at=/`));
      const closeCallback = stream.on.mock.calls.find(
        (c: any[]) => c[0] === "close",
      )?.[1] as () => void;
      closeCallback?.();
      expect(mockEventEmitter.removeListener).toHaveBeenCalledWith(
        "page-stored",
        expect.any(Function),
      );
    });
  });
});

describe("startHttp2Server – SSE handlers do not write to a destroyed stream", () => {
  const mockEventEmitter = eventEmitter as unknown as {
    on: ReturnType<typeof vi.fn>;
    removeListener: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    await startHttp2Server();
  });

  const fireEvent = (event: string, arg?: unknown) => {
    const [, cb] = mockEventEmitter.on.mock.calls.find(
      (c: any[]) => c[0] === event,
    ) as [string, (a?: unknown) => void];
    cb(arg);
  };

  it("does not write to the SSE stream when it is destroyed (transpiled race)", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    (stream as any).destroyed = true;
    fireEvent("transpiled", { relativePagePath: "pages/about.html" });
    expect(stream.write).not.toHaveBeenCalledWith("data: reload\n\n");
  });

  it("does not write to the SSE stream when it is destroyed (asset-changed race)", async () => {
    const handler = getStreamHandler()!;
    const stream = makeStream();
    await handler(stream, makeHeaders("/bascik-live-reload"));
    (stream as any).destroyed = true;
    fireEvent("asset-changed");
    expect(stream.write).not.toHaveBeenCalledWith("data: reload\n\n");
  });
});
