/**
 * Prompt 65 step 7: planner and streamer unit tests, independent of the HTTP
 * handler. ScriptRegistry.invoke is mocked so each job is a controllable
 * deferred keyed by a marker in its source.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { invokeMock, configState } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  configState: {
    scripts: {
      timeout: 30000,
      onServerScriptError: "error" as "error" | "warn" | "ignore",
    },
    directory: { out: "dist" },
    minify: { html: false, css: false, js: false, identifiers: false },
    scoping: {
      scriptBlocks: true,
      attributes: { class: true, id: true, name: true },
      deduplicateCss: true,
      preserve: ["code"],
    },
  },
}));

vi.mock("./config.js", () => ({ BascikConfig: configState }));
vi.mock("./script-registry.js", () => ({
  scriptRegistry: { invoke: invokeMock, clear: vi.fn() },
}));

import {
  planServerScripts,
  streamServerScripts,
  executeServerScriptPlan,
  executeServerScripts,
  type ScriptSegment,
} from "./server-scripts.ts";
import {
  extractServerScriptsToSidecar,
  serverSidecarRegistry,
} from "./server-sidecar.ts";
import { encodeOutputScope } from "./output-scope.ts";
import type { ComponentManifest } from "./component-manifest.ts";

const req = new Request("http://localhost/x");
const ctx = { remoteIp: "127.0.0.1" };

type D = {
  promise: Promise<{ ok: true; value: string }>;
  resolve: (v: string) => void;
};
const deferred = (): D => {
  let resolve!: (v: string) => void;
  const promise = new Promise<{ ok: true; value: string }>((r) => {
    resolve = (v) => r({ ok: true, value: v });
  });
  return { promise, resolve };
};
const route = (routes: Record<string, D | { fail: Error }>) => {
  invokeMock.mockImplementation(async (spec: string) => {
    const src = decodeURIComponent(String(spec));
    for (const [marker, target] of Object.entries(routes)) {
      if (src.includes(marker))
        return "fail" in target
          ? { ok: false, error: target.fail }
          : target.promise;
    }
    throw new Error("unrouted invoke");
  });
};
const makeSink = () => {
  const writes: Buffer[] = [];
  return {
    writes,
    sink: {
      write: vi.fn(async (b: Buffer) => {
        writes.push(b);
      }),
    },
  };
};
const tick = () => new Promise<void>((r) => setImmediate(r));

beforeEach(() => {
  invokeMock.mockReset();
  serverSidecarRegistry.clear();
  configState.scripts.onServerScriptError = "error";
});

describe("planServerScripts", () => {
  it("yields alternating static and script segments in document order with the right modes", () => {
    const html =
      `<p>a</p><script data-bascik-server>export default function() { return 1; }</script><p>b</p>` +
      `<script data-bascik-stream>export default function() { return 2; }</script><p>c</p><script data-bascik-server>export default function() { return 3; }</script><p>d</p>`;
    const plan = planServerScripts(html, "/p.html");
    expect(
      plan.segments.map((s) => (s.kind === "static" ? "static" : s.mode)),
    ).toEqual([
      "static",
      "server",
      "static",
      "stream",
      "static",
      "server",
      "static",
    ]);
    expect(plan.firstStreamIndex).toBe(3);
    const staticBytes = plan.segments
      .filter((s) => s.kind === "static")
      .reduce((n, s: any) => n + s.bytes.length, 0);
    const scriptBytes = plan.segments
      .filter((s): s is ScriptSegment => s.kind === "script")
      .reduce((n, s) => n + s.job.length, 0);
    expect(staticBytes + scriptBytes).toBe(Buffer.byteLength(html));
  });

  it("reports firstStreamIndex -1 for a server-only page", () => {
    expect(
      planServerScripts(
        `<script data-bascik-server>export default function() { return 1; }</script>`,
      ).firstStreamIndex,
    ).toBe(-1);
  });

  it.each([
    ["server", "build", "data-bascik-server and data-bascik-build"],
    ["server", "routes", "data-bascik-server and data-bascik-routes"],
    ["stream", "server", "data-bascik-server and data-bascik-stream"],
    ["stream", "build", "data-bascik-stream and data-bascik-build"],
    ["stream", "routes", "data-bascik-stream and data-bascik-routes"],
  ])(
    "throws in the planner (not the executor) for data-bascik-%s + data-bascik-%s",
    (a, b, expected) => {
      expect(() =>
        planServerScripts(
          `<script data-bascik-${a} data-bascik-${b}>x</script>`,
          "/p.html",
        ),
      ).toThrow(`both ${expected}`);
      expect(invokeMock).not.toHaveBeenCalled();
    },
  );

  it("reads the open tag correctly when the end tag carries whitespace or junk", () => {
    for (const endTag of ["</script >", "</script\n foo>", "</script/>"]) {
      expect(() =>
        planServerScripts(
          `<script data-bascik-server data-bascik-build>x${endTag}`,
          "/p.html",
        ),
      ).toThrow("both data-bascik-server and data-bascik-build");
      const html = `<p>a</p><script data-bascik-stream>export default function() { return 1; }${endTag}<p>b</p>`;
      const plan = planServerScripts(html);
      expect(
        plan.segments.map((s) => (s.kind === "static" ? "static" : s.mode)),
      ).toEqual(["static", "stream", "static"]);
      expect((plan.segments[2] as any).bytes.toString()).toBe("<p>b</p>");
    }
  });

  it("throws for a missing sidecar id", () => {
    expect(() =>
      planServerScripts(
        `<script type="text/bascik-server" data-bascik-server-id="nope"></script>`,
      ),
    ).toThrow(/could not be resolved from sidecar/);
  });

  it("throws when a placeholder's stream marker disagrees with its sidecar entry", () => {
    serverSidecarRegistry.recordScript(
      "p1",
      "export default function() { return 'x'; }",
      undefined,
      undefined,
      undefined,
      "server",
    );
    expect(() =>
      planServerScripts(
        `<script type="text/bascik-server" data-bascik-server-id="p1" data-bascik-stream></script>`,
      ),
    ).toThrow(/stale sidecar/);
  });

  it("takes the mode from the sidecar entry for a placeholder", () => {
    const html = extractServerScriptsToSidecar(
      `<script data-bascik-server>1</script><script data-bascik-stream>2</script>`,
      "pages/x.html",
    );
    expect(html).toMatch(
      /data-bascik-server-id="[^"]+" data-bascik-stream><\/script>$/,
    );
    const entries = Object.values(serverSidecarRegistry.getAllScripts());
    expect(entries.map((e) => e.mode)).toEqual(["server", "stream"]);
    const plan = planServerScripts(html);
    expect(
      plan.segments.map((s) => (s.kind === "script" ? s.mode : "static")),
    ).toEqual(["server", "stream"]);
    // Re-running extraction over placeholders is a no-op (step 0).
    expect(extractServerScriptsToSidecar(html, "pages/x.html")).toBe(html);
  });

  describe("with the stored page named, as mem.ts names it", () => {
    const stage = (pagePath: string) =>
      extractServerScriptsToSidecar(
        `<script data-bascik-server>export default () => "${pagePath}"</script>`,
        pagePath,
      );

    it("plans the page's own placeholders", () => {
      const html = stage("pages/blog/post.html");
      const plan = planServerScripts(html, "/p.html", "pages/blog/post.html");
      expect(plan.segments.map((segment) => segment.kind)).toEqual(["script"]);
    });

    it("refuses a placeholder staged for another page, even with a sidecar entry", () => {
      const admin = stage("pages/admin.html");
      expect(() =>
        planServerScripts(`<p>post</p>${admin}`, "/p.html", "pages/index.html"),
      ).toThrow(
        /names a server script of "pages\/admin\.html", not of "pages\/index\.html"/,
      );
      // Without the page, as before: the placeholder resolves.
      expect(
        planServerScripts(`<p>post</p>${admin}`).segments.some(
          (segment) => segment.kind === "script",
        ),
      ).toBe(true);
    });

    it("refuses a placeholder that appears twice", () => {
      const own = stage("pages/index.html");
      expect(() =>
        planServerScripts(`${own}${own}`, "/p.html", "pages/index.html"),
      ).toThrow(/appears more than once/);
    });

    it("compares page paths with Windows separators as written with slashes", () => {
      const html = stage("pages\\blog\\post.html");
      expect(() =>
        planServerScripts(html, "/p.html", "pages/blog/post.html"),
      ).not.toThrow();
    });

    it("leaves component and undecodable ids to the sidecar lookup", () => {
      serverSidecarRegistry.recordScript(
        "s1",
        "export default () => 1",
        undefined,
        undefined,
        undefined,
        "server",
      );
      expect(() =>
        planServerScripts(
          `<script type="text/bascik-server" data-bascik-server-id="s1"></script>`,
          "/p.html",
          "pages/index.html",
        ),
      ).not.toThrow();
    });
  });

  it("round-trips multi-byte UTF-8 static content byte-exact", async () => {
    const html = `<p>héllo 日本 🚀</p><script data-bascik-stream>export default function() { return '/*T*/'; }</script><p>ünïcode</p>`;
    const t = deferred();
    route({ "/*T*/": t });
    const plan = planServerScripts(html);
    const { writes, sink } = makeSink();
    const s = streamServerScripts(plan, req, ctx, 1000, undefined, sink);
    await s.ready;
    s.commit();
    t.resolve("<b>ok</b>");
    await s.done;
    expect(Buffer.concat(writes).toString("utf8")).toBe(
      `<p>héllo 日本 🚀</p><b>ok</b><p>ünïcode</p>`,
    );
  });
});

describe("streamServerScripts", () => {
  const TWO = `<p>a</p><script data-bascik-stream>export default function() { return '/*T1*/'; }</script><p>b</p><script data-bascik-stream>export default function() { return '/*T2*/'; }</script><p>c</p>`;

  it("ready rejects when a server job throws under 'error' and nothing was written", async () => {
    route({ "/*S*/": { fail: new Error("boom") } });
    const { writes, sink } = makeSink();
    const s = streamServerScripts(
      planServerScripts(
        `<p>a</p><script data-bascik-server>export default function() { return '/*S*/'; }</script>`,
      ),
      req,
      ctx,
      1000,
      undefined,
      sink,
    );
    await expect(s.ready).rejects.toThrow(/boom/);
    expect(writes).toHaveLength(0);
    // `done` resolves quietly after a phase-one failure: the failure was
    // already reported through `ready`, and a caller that never commits must
    // not be left with an unhandled rejection.
    await expect(s.done).resolves.toBeUndefined();
  });

  it("writes in document order even when a later stream job resolves first", async () => {
    const t1 = deferred();
    const t2 = deferred();
    route({ "/*T1*/": t1, "/*T2*/": t2 });
    const { writes, sink } = makeSink();
    const s = streamServerScripts(
      planServerScripts(TWO),
      req,
      ctx,
      1000,
      undefined,
      sink,
    );
    await s.ready;
    s.commit();
    await tick();
    expect(Buffer.concat(writes).toString()).toBe("<p>a</p>");
    t2.resolve("<i>2</i>");
    await tick();
    await tick();
    expect(Buffer.concat(writes).toString()).toBe("<p>a</p>");
    t1.resolve("<i>1</i>");
    await s.done;
    expect(Buffer.concat(writes).toString()).toBe(
      "<p>a</p><i>1</i><p>b</p><i>2</i><p>c</p>",
    );
  });

  it.each(["error", "warn", "ignore"] as const)(
    "a stream job failing under '%s' after commit yields an empty slot and a complete document",
    async (policy) => {
      configState.scripts.onServerScriptError = policy;
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const t2 = deferred();
        route({ "/*T1*/": { fail: new Error("kaput") }, "/*T2*/": t2 });
        const { writes, sink } = makeSink();
        const s = streamServerScripts(
          planServerScripts(TWO),
          req,
          ctx,
          1000,
          undefined,
          sink,
        );
        await s.ready;
        s.commit();
        t2.resolve("<i>2</i>");
        await s.done;
        expect(Buffer.concat(writes).toString()).toBe(
          "<p>a</p><p>b</p><i>2</i><p>c</p>",
        );
        if (policy === "error") expect(errorSpy).toHaveBeenCalled();
        if (policy === "warn") expect(warnSpy).toHaveBeenCalled();
        if (policy === "ignore") {
          expect(errorSpy).not.toHaveBeenCalled();
          expect(warnSpy).not.toHaveBeenCalled();
        }
      } finally {
        errorSpy.mockRestore();
        warnSpy.mockRestore();
      }
    },
  );

  it("stops writing after the signal aborts and never calls the sink again", async () => {
    const t1 = deferred();
    const t2 = deferred();
    route({ "/*T1*/": t1, "/*T2*/": t2 });
    const { sink } = makeSink();
    const abort = new AbortController();
    const s = streamServerScripts(
      planServerScripts(TWO),
      req,
      ctx,
      1000,
      undefined,
      sink,
      abort.signal,
    );
    await s.ready;
    s.commit();
    await tick();
    const callsBefore = sink.write.mock.calls.length;
    abort.abort();
    t1.resolve("<i>1</i>");
    t2.resolve("<i>2</i>");
    await s.done;
    expect(sink.write.mock.calls.length).toBe(callsBefore);
  });
});

describe("stream scripts share the server-script machinery", () => {
  it("executeServerScripts still treats a stream script as a script (same output)", async () => {
    const t = deferred();
    route({ "/*T*/": t });
    t.resolve("<b>x</b>");
    expect(
      await executeServerScripts(
        `<p>a</p><script data-bascik-stream>export default function() { return '/*T*/'; }</script>`,
        req,
        ctx,
      ),
    ).toBe("<p>a</p><b>x</b>");
  });

  it("class names inside a component's stream-script source are scoped like server-script source", async () => {
    const { prefixElementAttribute } = await import("./javascript.ts");
    const make = (directive: string) =>
      ({
        name: "swap-card",
        fileContent: `<div class="card"><script data-bascik-${directive}>export default function() { return '<h2 class="result">x</h2>'; }</script></div>`,
        cssFileContent: ".card{} .result{}",
      }) as any;
    const server = prefixElementAttribute(make("server"), "class", "abc", true)
      .fileContent as string;
    const stream = prefixElementAttribute(make("stream"), "class", "abc", true)
      .fileContent as string;
    expect(stream).toContain(`class="bascik__swap-card__result"`);
    expect(stream.replace("data-bascik-stream", "data-bascik-server")).toBe(
      server,
    );
  });
});

/**
 * Prompt 157: a server or stream script inside a component carries the
 * component's output scope in its sidecar entry, and `runServerScriptJob`
 * applies it to the script's output the way a build script's output receives
 * element classes. This holds for a component placed statically on a page
 * (its placeholder is a `component_script_*` entry in the page's HTML) and
 * for a component rendered at request time from another script's output.
 */
describe("component server-script output receives the output scope (prompt 157)", () => {
  const COMPONENT_JOB_ID = `component_script_${Buffer.from("srv-card::1").toString("hex")}`;
  const outputScope = encodeOutputScope({
    classes: { line: "bascik__srv-card__line", wrap: "bascik__srv-card__wrap" },
    elements: { b: "bascik__srv-card__b" },
  });
  const recordComponentScript = () =>
    serverSidecarRegistry.recordScript(
      COMPONENT_JOB_ID,
      "export default function() { return '/*C*/'; }",
      undefined,
      "src/components/srv-card.html",
      2,
      "server",
      undefined,
      outputScope,
    );
  const componentOutput = `<b>x</b><p class="line other">y</p><!-- <p class="line"> --><script>var s = "<p class=\\"line\\">";</script>`;
  const scopedOutput = `<b class="bascik__srv-card__b">x</b><p class="bascik__srv-card__line other">y</p><!-- <p class="line"> --><script>var s = "<p class=\\"line\\">";</script>`;

  it("statically placed: a component_script placeholder on a page comes back with the element class and the class mapping", async () => {
    recordComponentScript();
    const c = deferred();
    route({ "/*C*/": c });
    c.resolve(componentOutput);
    const html = `<div><script type="text/bascik-server" data-bascik-server-id="${COMPONENT_JOB_ID}"></script></div>`;
    expect(await executeServerScripts(html, req, ctx)).toBe(
      `<div>${scopedOutput}</div>`,
    );
  });

  it("a page-level entry without an output scope is spliced in untouched", async () => {
    serverSidecarRegistry.recordScript(
      "server_script_page",
      "export default function() { return '/*P*/'; }",
      undefined,
      "src/pages/x.html",
      1,
      "server",
    );
    const p = deferred();
    route({ "/*P*/": p });
    p.resolve(componentOutput);
    const html = `<div><script type="text/bascik-server" data-bascik-server-id="server_script_page"></script></div>`;
    expect(await executeServerScripts(html, req, ctx)).toBe(
      `<div>${componentOutput}</div>`,
    );
  });

  it("request-rendered: a page script returning <srv-card> renders the component and its nested job's output with the scope applied", async () => {
    recordComponentScript();
    // A hand-written manifest: the template's one token is the instance id,
    // placed verbatim (identifiers off), and its server script is the
    // staged placeholder, never the source.
    const manifest: ComponentManifest = {
      schema: 1,
      identifiers: false,
      minifyHtml: false,
      base: "/",
      inheritAttributes: true,
      components: {
        "srv-card": {
          name: "srv-card",
          filePath: "src/components/srv-card.html",
          template: {
            instanceId: "rsentinel",
            tokenCount: 1,
            steps: [],
            fileContent: {
              parts: [
                `<div class="bascik__srv-card__wrap" data-rid="`,
                `"><script type="text/bascik-server" data-bascik-server-id="${COMPONENT_JOB_ID}"></script></div>`,
              ],
              tokens: [0],
            },
            cssFileContent: undefined,
            scopedIdNames: undefined,
            requiresPerInstanceCss: undefined,
            size: 0,
          },
          css: null,
          jobs: [
            {
              id: COMPONENT_JOB_ID,
              mode: "server",
              ordinal: 1,
              sourceFile: "src/components/srv-card.html",
              sourceLine: 2,
              outputScope,
            },
          ],
          cspStable: { style: true, script: true },
          scriptHashes: [],
        },
      },
    };
    const page = deferred();
    const nested = deferred();
    route({ "/*P*/": page, "/*C*/": nested });
    page.resolve(`<srv-card></srv-card>`);
    nested.resolve(componentOutput);
    const html = `<main><script data-bascik-server>export default function() { return '/*P*/'; }</script></main>`;
    const out = (
      await executeServerScriptPlan(
        planServerScripts(html, "src/pages/catalog.html"),
        req,
        ctx,
        1000,
        "src/pages/catalog.html",
        manifest,
      )
    ).toString("utf8");
    expect(out).toMatch(
      new RegExp(
        `^<main><div class="bascik__srv-card__wrap" data-rid="r[0-9a-f]{7}">${scopedOutput.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</div></main>$`,
      ),
    );
    expect(out).not.toContain("text/bascik-server");
    expect(out).not.toContain("bascik-job");

    // Without a manifest the tag is the author's text, as before.
    page.resolve(`<srv-card></srv-card>`);
    expect(
      (
        await executeServerScriptPlan(
          planServerScripts(html, "src/pages/catalog.html"),
          req,
          ctx,
          1000,
          "src/pages/catalog.html",
        )
      ).toString("utf8"),
    ).toBe(`<main><srv-card></srv-card></main>`);
  });
});
