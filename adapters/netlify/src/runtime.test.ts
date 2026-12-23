// Tests for the Netlify Functions runtime that serves server and stream
// scripts. Build-time adapter tests live in build.test.ts.

import { describe, expect, it, vi } from "vitest";
import {
  createNetlifyHandler,
  findPage,
  type DiagnosticLogEntry,
  type SiteGraph,
  type GraphPage,
} from "./runtime.js";

const job = (
  id: string,
  mode: "server" | "stream",
  fn: (req: Request) => unknown,
) => ({
  id,
  mode,
  load: async () => ({ default: (req: Request) => fn(req) }),
});

function page(overrides: Partial<GraphPage> = {}): GraphPage {
  return {
    path: "/dashboard",
    is404: false,
    segments: [
      { kind: "static", text: "<p>" },
      { kind: "script", id: "s1" },
      { kind: "static", text: "</p>" },
    ],
    jobs: {
      s1: job(
        "s1",
        "server",
        (req) => `hi ${new URL(req.url).searchParams.get("n") ?? ""}`,
      ),
    },
    ...overrides,
  };
}

function graph(
  p: GraphPage = page(),
  extra: Partial<SiteGraph> = {},
): SiteGraph {
  return {
    scriptTimeoutMs: 1000,
    onServerScriptError: "warn",
    pages: { [p.path]: p },
    ...extra,
  };
}

const get = (path: string, init: RequestInit = {}) =>
  new Request(`https://example.com${path}`, init);

describe("createNetlifyHandler", () => {
  it("logs entry before loading scripts and correlates lazy import stacks without logging credentials", async () => {
    const events: DiagnosticLogEntry[] = [];
    const errors: string[] = [];
    const failure = new Error("module import failed");
    const p = page({
      jobs: {
        s1: {
          id: "s1",
          mode: "server",
          load: async () => {
            expect(events.map((entry) => entry.event)).toEqual([
              "request.start",
              "script.start",
            ]);
            throw failure;
          },
        },
      },
    });
    const handler = createNetlifyHandler(
      graph(p, { onServerScriptError: "error" }),
      {
        logEvent: (entry) => events.push(entry),
        log: (message) => errors.push(message),
      },
    );
    const response = await handler(
      get("/dashboard?session_id=private-query", {
        headers: {
          "x-nf-request-id": "req-failure",
          cookie: "nf_jwt=private-token",
        },
      }),
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("x-bascik-handler")).toBe("bascik-pages");
    expect(
      errors.some(
        (line) =>
          line.includes("req-failure") &&
          line.includes("s1") &&
          line.includes("module import failed"),
      ),
    ).toBe(true);
    expect(errors.join("\n")).toContain("Error: module import failed");
    expect(errors.join("\n")).toContain("runtime.test.ts");
    expect(JSON.stringify({ events, errors })).not.toContain("private-token");
    expect(JSON.stringify({ events, errors })).not.toContain("private-query");
    expect(await response.text()).not.toContain("module import failed");
  });

  it("catches and logs failures in response setup outside script execution", async () => {
    const events: DiagnosticLogEntry[] = [];
    const errors: string[] = [];
    const broken = {
      ...graph(),
      pages: new Proxy(
        {},
        {
          get() {
            throw new TypeError("graph broken");
          },
        },
      ),
    } as SiteGraph;
    const response = await createNetlifyHandler(broken, {
      logEvent: (entry) => events.push(entry),
      log: (line) => errors.push(line),
    })(get("/dashboard", { headers: { "x-nf-request-id": "req-setup" } }));
    expect(response.status).toBe(500);
    expect(events[0]?.event).toBe("request.start");
    const entry = JSON.parse(errors[0]!);
    expect(entry.event).toBe("request.error");
    expect(entry.requestId).toBe("req-setup");
    expect(entry.stack).toContain("TypeError: graph broken");
    expect(response.headers.get("x-bascik-handler")).toBe("bascik-pages");
  });

  it("reports a segment whose job is missing from the graph", async () => {
    const errors: string[] = [];
    const response = await createNetlifyHandler(
      graph(page({ jobs: {} }), { onServerScriptError: "error" }),
      { log: (line) => errors.push(line), logEvent: () => {} },
    )(get("/dashboard"));
    expect(response.status).toBe(500);
    expect(errors.join("\n")).toContain("missing from the deployment graph");
  });

  it("logs stream exceptions with a stack and request ID after the shell is ready", async () => {
    const errors: string[] = [];
    const p = page({
      segments: [
        { kind: "static", text: "<h1>Account</h1>" },
        { kind: "script", id: "billing" },
      ],
      jobs: {
        billing: job("billing", "stream", () => {
          throw new Error("invoice stream failed");
        }),
      },
    });
    let finished: Promise<unknown> = Promise.resolve();
    const response = await createNetlifyHandler(
      graph(p, { onServerScriptError: "error" }),
      {
        log: (line) => errors.push(line),
      },
    )(get("/dashboard", { headers: { "x-nf-request-id": "req-stream" } }), {
      waitUntil: (promise) => {
        finished = promise;
      },
    });
    expect(await response.text()).toContain("<h1>Account</h1>");
    await finished;
    expect(
      errors.some((line) => {
        const entry = JSON.parse(line);
        return (
          entry.event === "script.error" &&
          entry.scriptId === "billing" &&
          entry.requestId === "req-stream" &&
          entry.stack.includes("invoice stream failed")
        );
      }),
    ).toBe(true);
    expect(response.headers.get("x-bascik-handler")).toBe("bascik-pages");
  });

  it("finds pages by clean, .html and trailing-slash URLs", () => {
    const g = graph();
    expect(findPage(g, "/dashboard")).toBeDefined();
    expect(findPage(g, "/dashboard.html")).toBeDefined();
    expect(findPage(g, "/dashboard/")).toBeDefined();
    expect(findPage(g, "/other")).toBeUndefined();
  });

  it("renders server-script output with private, no-store headers", async () => {
    const res = await createNetlifyHandler(graph())(get("/dashboard?n=ann"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<p>hi ann</p>");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("content-type")).toContain("text/html");
  });

  it("streams pages with stream scripts", async () => {
    const p = page({
      segments: [
        { kind: "static", text: "a" },
        { kind: "script", id: "s1" },
        { kind: "static", text: "b" },
        { kind: "script", id: "s2" },
      ],
      jobs: {
        s1: job("s1", "server", () => "1"),
        s2: job("s2", "stream", async () => "2"),
      },
    });
    const waitUntil = vi.fn((_p: Promise<unknown>) => {});
    const res = await createNetlifyHandler(graph(p))(get("/dashboard"), {
      waitUntil,
    });
    expect(await res.text()).toBe("a1b2");
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });

  it("answers HEAD without a body and rejects other methods", async () => {
    const handler = createNetlifyHandler(graph());
    const head = await handler(get("/dashboard", { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const postRes = await handler(get("/dashboard", { method: "POST" }));
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get("allow")).toBe("GET, HEAD");
  });

  it("returns 404 for unknown paths and 400 for malformed ones", async () => {
    const entries: { status: number }[] = [];
    const handler = createNetlifyHandler(graph(), {
      logRequest: (entry) => entries.push(entry),
    });
    expect((await handler(get("/nope"))).status).toBe(404);
    expect((await handler(get("/%E0%A4%A"))).status).toBe(400);
    expect((await handler(get("/dashboard", { method: "POST" }))).status).toBe(
      405,
    );
    expect(entries.map(({ status }) => status)).toEqual([404, 400, 405]);
  });

  it('logs and blanks a failing script when onServerScriptError is "warn"', async () => {
    const log = vi.fn((_m: string) => {});
    const p = page({
      jobs: {
        s1: job("s1", "server", () => {
          throw new Error("kaboom");
        }),
      },
    });
    const res = await createNetlifyHandler(graph(p), { log })(
      get("/dashboard"),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<p></p>");
    expect(log.mock.calls[0]![0]).toContain("kaboom");
  });

  it('returns a 500 page when onServerScriptError is "error"', async () => {
    const log = vi.fn((_m: string) => {});
    const p = page({
      jobs: {
        s1: job("s1", "server", () => {
          throw new Error("kaboom");
        }),
      },
    });
    const res = await createNetlifyHandler(
      graph(p, { onServerScriptError: "error" }),
      { log },
    )(get("/dashboard"));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("kaboom");
  });

  it("logs one line per request with cookie sizes but never cookie values", async () => {
    const entries: unknown[] = [];
    const handler = createNetlifyHandler(graph(), {
      logRequest: (e) => entries.push(e),
    });
    await handler(
      get("/dashboard", {
        headers: {
          cookie: "nf_jwt=secret-token; theme=dark",
          "x-nf-request-id": "req-1",
        },
      }),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      fn: "bascik-pages",
      requestId: "req-1",
      method: "GET",
      path: "/dashboard",
      status: 200,
      mode: "buffered",
      cookies: { nf_jwt: 12, theme: 4 },
    });
    expect(JSON.stringify(entries[0])).not.toContain("secret-token");
  });

  it("logs streamed requests when the stream finishes, and failures with their message", async () => {
    const entries: { status: number; mode: string; error?: string }[] = [];
    const logRequest = (e: (typeof entries)[number]) => entries.push(e);
    const p = page({
      segments: [
        { kind: "script", id: "s1" },
        { kind: "script", id: "s2" },
      ],
      jobs: {
        s1: job("s1", "server", () => "1"),
        s2: job("s2", "stream", async () => "2"),
      },
    });
    let finished: Promise<unknown> = Promise.resolve();
    const res = await createNetlifyHandler(graph(p), { logRequest })(
      get("/dashboard"),
      {
        waitUntil: (pr) => {
          finished = pr;
        },
      },
    );
    await res.text();
    await finished;
    expect(entries).toMatchObject([{ status: 200, mode: "stream" }]);

    const failing = page({
      jobs: {
        s1: job("s1", "server", () => {
          throw new Error("kaboom");
        }),
      },
    });
    await createNetlifyHandler(
      graph(failing, { onServerScriptError: "error" }),
      { log: () => {}, logRequest },
    )(get("/dashboard"));
    expect(entries[1]).toMatchObject({ status: 500, mode: "buffered" });
    expect(entries[1]!.error).toContain("kaboom");
  });
});

describe("createNetlifyHandler: a script that yields", () => {
  const listPage = (
    mode: "server" | "stream",
    fn: (req: Request) => unknown,
  ): GraphPage =>
    page({
      path: "/orders",
      segments: [
        { kind: "static", text: "<ul>" },
        { kind: "script", id: "rows" },
        { kind: "static", text: "</ul><footer>foot</footer>" },
      ],
      jobs: { rows: job("rows", mode, fn) },
    });

  const reads = async (res: Response): Promise<string[]> => {
    const decoder = new TextDecoder();
    const out: string[] = [];
    const reader = res.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return out;
      out.push(decoder.decode(value));
    }
  };

  const quiet = { log: () => {}, logEvent: () => {}, logRequest: () => {} };

  it("a stream script that is an async generator sends each yielded value as its own chunk", async () => {
    const res = await createNetlifyHandler(
      graph(
        listPage("stream", async function* () {
          for (const title of ["Dune", "Emma", "Ulysses"]) {
            await new Promise((r) => setTimeout(r, 1));
            yield `<li>${title}</li>`;
          }
        }),
      ),
      quiet,
    )(get("/orders"));
    expect(await reads(res)).toEqual([
      "<ul>",
      "<li>Dune</li>",
      "<li>Emma</li>",
      "<li>Ulysses</li>",
      "</ul><footer>foot</footer>",
    ]);
  });

  it("each yielded value is printed by the rules for a returned one", async () => {
    const res = await createNetlifyHandler(
      graph(
        listPage("stream", async function* () {
          yield ["<li>a</li>", ["<li>b</li>"]];
          yield null;
          yield 7;
        }),
      ),
      quiet,
    )(get("/orders"));
    expect(await res.text()).toBe(
      "<ul><li>a</li><li>b</li>7</ul><footer>foot</footer>",
    );
  });

  it("logs the script's start once and its completion after the last chunk, not when the generator is made", async () => {
    const events: DiagnosticLogEntry[] = [];
    let produced = 0;
    const res = await createNetlifyHandler(
      graph(
        listPage("stream", async function* () {
          for (let i = 1; i <= 3; i++) {
            produced = i;
            yield `<li>${i}</li>`;
          }
        }),
      ),
      {
        ...quiet,
        logEvent: (entry) => {
          if (entry.event === "script.complete")
            events.push({ ...entry, ms: produced });
          else events.push(entry);
        },
      },
    )(get("/orders"));
    await res.text();
    const forRows = events.filter((entry) => entry.scriptId === "rows");
    expect(forRows.map((entry) => entry.event)).toEqual([
      "script.start",
      "script.complete",
    ]);
    // `ms` was replaced above by how many rows existed when it was logged.
    expect(forRows[1].ms).toBe(3);
  });

  it('a failure while yielding under "error" keeps the rows sent and logs a script.error with the script id and stack', async () => {
    const errors: string[] = [];
    let finished: Promise<unknown> = Promise.resolve();
    const res = await createNetlifyHandler(
      graph(
        listPage("stream", async function* () {
          yield "<li>one</li>";
          throw new Error("row two failed");
        }),
        { onServerScriptError: "error" },
      ),
      { ...quiet, log: (line) => errors.push(line) },
    )(get("/orders", { headers: { "x-nf-request-id": "req-rows" } }), {
      waitUntil: (promise) => {
        finished = promise;
      },
    });
    expect(await res.text()).toBe("<ul><li>one</li></ul><footer>foot</footer>");
    await finished;
    expect(
      errors.some((line) => {
        const entry = JSON.parse(line);
        return (
          entry.event === "script.error" &&
          entry.scriptId === "rows" &&
          entry.requestId === "req-rows" &&
          String(entry.stack).includes("row two failed")
        );
      }),
    ).toBe(true);
  });

  it("misuse: a yielded value that is not markup is skipped and logged once", async () => {
    const errors: string[] = [];
    const handler = createNetlifyHandler(
      graph(
        listPage("stream", async function* () {
          yield "<li>one</li>";
          yield { title: "Dune" };
          yield "<li>three</li>";
        }),
      ),
      { ...quiet, log: (line) => errors.push(line) },
    );
    for (let i = 0; i < 2; i++)
      expect(await (await handler(get("/orders"))).text()).toBe(
        "<ul><li>one</li><li>three</li></ul><footer>foot</footer>",
      );
    const refused = errors.filter((line) => line.includes("yielded an object"));
    expect(refused).toHaveLength(1);
  });

  it("a server script that yields is joined into a buffered page", async () => {
    const res = await createNetlifyHandler(
      graph(
        listPage("server", async function* () {
          yield "<li>1</li>";
          yield "<li>2</li>";
        }),
      ),
      quiet,
    )(get("/orders"));
    expect(res.headers.get("content-length")).not.toBeNull();
    expect(await res.text()).toBe(
      "<ul><li>1</li><li>2</li></ul><footer>foot</footer>",
    );
  });

  it('a server script that fails while yielding under "error" is the 500 page, never partial rows', async () => {
    const res = await createNetlifyHandler(
      graph(
        listPage("server", async function* () {
          yield "<li>1</li>";
          throw new Error("server row failed");
        }),
        { onServerScriptError: "error" },
      ),
      quiet,
    )(get("/orders"));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("<li>1</li>");
  });
});

describe("createNetlifyHandler: the exact bytes of a report (shared output policy)", () => {
  const OWNER = "stream script in src/components/book-card/book-card.html:12";
  const scripted = (fn: () => unknown, owner?: string): GraphPage => {
    const p = page({ jobs: { s1: job("s1", "server", fn) } });
    if (owner) (p.jobs.s1 as { owner?: string }).owner = owner;
    return p;
  };
  /** The `error` of every script.error line the handler logged. */
  const scriptErrors = (lines: string[]): string[] =>
    lines
      .map((line) => {
        try {
          return JSON.parse(line) as { event?: string; error?: string };
        } catch {
          return {};
        }
      })
      .filter((entry) => entry.event === "script.error")
      .map((entry) => String(entry.error));

  it('a failed script under "warn" logs the route line, the stack, then its owner', async () => {
    const lines: string[] = [];
    const boom = new Error("boom");
    const res = await createNetlifyHandler(
      graph(
        scripted(() => {
          throw boom;
        }, OWNER),
      ),
      {
        log: (line) => lines.push(line),
        logEvent: () => {},
        logRequest: () => {},
      },
    )(get("/dashboard"));
    expect(await res.text()).toBe("<p></p>");
    expect(scriptErrors(lines)).toEqual([
      `[bascik] server script error at "/dashboard":\n${boom.stack}\n    in the ${OWNER}`,
    ]);
  });

  it("a page script has no owner, so its report ends with the stack", async () => {
    const lines: string[] = [];
    const boom = new Error("boom");
    await createNetlifyHandler(
      graph(
        scripted(() => {
          throw boom;
        }),
      ),
      {
        log: (line) => lines.push(line),
        logEvent: () => {},
        logRequest: () => {},
      },
    )(get("/dashboard"));
    expect(scriptErrors(lines)).toEqual([
      `[bascik] server script error at "/dashboard":\n${boom.stack}`,
    ]);
  });

  it("a refused value's warning is the shared production message, word for word, the same as the Worker's", async () => {
    const lines: string[] = [];
    await createNetlifyHandler(
      graph(scripted(() => ({ not: "markup" }), OWNER)),
      {
        log: (line) => lines.push(line),
        logEvent: () => {},
        logRequest: () => {},
      },
    )(get("/dashboard"));
    expect(scriptErrors(lines)).toEqual([
      `[bascik] server script error at "/dashboard":\n` +
        `The ${OWNER} returned an object ([object Object]), which is not markup. ` +
        "A server or stream script returns a string, an html`...` value, or an array of them (joined with no separator). " +
        "Return markup built from its fields, for example html`<p>${item.name}</p>`.\n" +
        "The slot is empty. This warning is logged once per script until the server restarts.",
    ]);
  });

  it("terminal color codes are stripped from a script's output unless the graph says to keep them", async () => {
    const colored = () => "<b>\u001b[31mred\u001b[0m</b>";
    const quiet = { log: () => {}, logEvent: () => {}, logRequest: () => {} };
    expect(
      await (
        await createNetlifyHandler(
          graph(scripted(colored)),
          quiet,
        )(get("/dashboard"))
      ).text(),
    ).toBe("<p><b>red</b></p>");
    expect(
      await (
        await createNetlifyHandler(
          graph(scripted(colored), { stripAnsi: false }),
          quiet,
        )(get("/dashboard"))
      ).text(),
    ).toBe("<p><b>\u001b[31mred\u001b[0m</b></p>");
  });
});

describe("the request body limit (http.maxBodySize)", () => {
  const post = (headers: RequestInit["headers"]) =>
    get("/api/books", { method: "POST", headers, body: "x".repeat(30) });
  const answer = (request: Request, maxBodySize?: number) =>
    createNetlifyHandler(
      graph(page(), {
        apiRoutes: [
          {
            path: "/api/books",
            filePath: "src/api/books.ts",
            paramNames: [],
            isDynamic: false,
            maxBodySize,
            load: async () => ({
              POST: async (req: Request) => new Response(await req.text()),
            }),
          },
        ],
      }),
      { logEvent: () => {}, log: () => {} },
    )(request);

  it("413 for a body over the route's limit, whatever its Content-Length says", async () => {
    for (const headers of [
      {},
      { "content-length": "30" },
      { "content-length": "5" },
    ]) {
      const res = await answer(post(headers as RequestInit["headers"]), 20);
      expect(res.status).toBe(413);
      expect(res.headers.get("x-bascik-handler")).toBe("bascik-pages");
      expect(await res.text()).toBe("Payload Too Large");
    }
  });

  it("a body within the limit, and any body without one, is read whole", async () => {
    for (const limit of [30, 0, undefined])
      expect(await (await answer(post({}), limit)).text()).toHaveLength(30);
  });
});
