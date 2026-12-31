/**
 * Pages whose names hold an accent, a space or another character a URL
 * escapes, built by the real CLI and run in local workerd behind the router
 * and asset layer of Workers. The Pages build runs behind them too, so its
 * `_routes.json` is also checked with the matcher of `wrangler pages dev`,
 * which reads a rule differently. Cloudflare compares `run_worker_first` and
 * `_routes.json` with the request path as sent, so a rule with the raw name
 * matches nothing. It encodes a `_headers` path itself, but not an `&`, which
 * the address it serves the page at has escaped.
 *
 * Every page request carries `Sec-Fetch-Mode: navigate`, as a browser's does:
 * without it, a request no rule matches still reaches the Worker, and the
 * site's 404 page never shows the fault.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { transform } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startHarness,
  type DeployTarget,
  type Harness,
} from "./cloudflare-harness.test-helper.ts";
import {
  buildServerlessFixture,
  cleanupServerlessFixture,
  createServerlessFixture,
} from "./serverless-fixture.test-helper.ts";

const document = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const live = (text: string) =>
  document(
    text,
    `<script data-bascik-server>export default () => "<p>live ${text}</p>";</script>`,
  );

// 30 letters, 270 characters once encoded: past Cloudflare's 100 for a rule.
const LONG = "吾輩は猫である名前はまだ無いどこで生れたかとんと見当がつかぬ";

const PAGES: Record<string, string> = {
  "café.html": live("cafe"),
  "my books.html": live("my-books"),
  "q&a.html": live("q-and-a"),
  "auteurs/zoë.html": live("zoe"),
  "x+y.html": live("x-plus-y"),
  "it's (new)!.html": live("its-new"),
  [`${LONG}.html`]: live("long"),
  "über & co.html": document("About", "<p>static about</p><script>1;</script>"),
  "books/[slug].html": document(
    "Book",
    `<script data-bascik-routes>export default () => [{ params: { slug: "misérables" } }];</script>
<script data-bascik-server>export default () => "<p>live novel</p>";</script>`,
  ),
};

const REQUESTS: [path: string, text: string][] = [
  ["/caf%C3%A9", "live cafe"],
  ["/caf%C3%A9/", "live cafe"],
  ["/caf%C3%A9.html?from=mail", "live cafe"],
  ["/my%20books", "live my-books"],
  // A browser leaves the ampersand alone; sitemap.xml escapes it.
  ["/q&a", "live q-and-a"],
  ["/q%26a", "live q-and-a"],
  ["/auteurs/zo%C3%AB", "live zoe"],
  ["/x+y", "live x-plus-y"],
  ["/x%2By.html", "live x-plus-y"],
  ["/it's%20(new)!", "live its-new"],
  ["/books/mis%C3%A9rables", "live novel"],
  [`/${encodeURIComponent(LONG)}`, "live long"],
];

/** The function `wrangler pages dev` matches a path with a `_routes.json` rule. */
const loadPagesMatcher = async () => {
  const wrangler = dirname(
    createRequire(import.meta.url).resolve("wrangler/package.json"),
  );
  const { code } = await transform(
    await readFile(join(wrangler, "templates/pages-dev-util.ts"), "utf8"),
    { loader: "ts" },
  );
  const { isRoutingRuleMatch } = (await import(
    `data:text/javascript,${encodeURIComponent(code)}`
  )) as { isRoutingRuleMatch(pathname: string, rule: string): boolean };
  return isRoutingRuleMatch;
};

describe.each([
  ["cloudflare-workers", "/"],
  ["cloudflare-pages", "/"],
  ["cloudflare-workers", "/librairie à lyon/"],
] satisfies [DeployTarget, string][])(
  "pages with an accent or a space in their address (%s, base %s)",
  (target, base) => {
    const prefix = encodeURI(base.slice(0, -1));
    let root: string;
    let harness: Harness;

    beforeAll(async () => {
      root = await createServerlessFixture("encoded", { base, csp: true });
      for (const [file, source] of Object.entries(PAGES)) {
        const path = join(root, "src/pages", file);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, source);
      }
      const { stderr } = await buildServerlessFixture(root, target);
      expect(stderr).not.toContain("Error");
      harness = await startHarness({ projectRoot: root, target });
    }, 120_000);

    afterAll(async () => {
      await harness?.dispose();
      if (root) await cleanupServerlessFixture(root);
    });

    const open = async (path: string) => {
      const response = await harness.streamed(`${prefix}${path}`, {
        "sec-fetch-mode": "navigate",
      });
      const body = (await response.all()).map((chunk) => chunk.text).join("");
      return { status: response.status, headers: response.headers, body };
    };

    it.each(REQUESTS)("%s is answered by the Worker", async (path, text) => {
      const { status, body } = await open(path);
      expect(body).toContain(text);
      expect(status).toBe(200);
    });

    it("a static page is served, with its own Content-Security-Policy", async () => {
      const { status, headers, body } = await open("/%C3%BCber%20%26%20co");
      expect(status).toBe(200);
      expect(body).toContain("static about");
      expect(headers["content-security-policy"]).toMatch(/'sha256-/);
    });

    it("an address no page has is still the site's 404", async () => {
      expect((await open("/caf%C3%A8")).status).toBe(404);
    });

    if (target === "cloudflare-pages") {
      it("the matcher of `wrangler pages dev` sends the same requests to the Worker", async () => {
        const matches = await loadPagesMatcher();
        const { include } = JSON.parse(
          await readFile(
            join(root, "dist/.bascik", target, "public/_routes.json"),
            "utf8",
          ),
        ) as { include: string[] };
        const reachesWorker = (path: string) =>
          include.some((rule) => matches(path.split("?")[0]!, rule));
        const paths = REQUESTS.map(([path]) => path);
        expect(paths.filter((path) => !reachesWorker(path))).toEqual([]);
        expect(reachesWorker("/%C3%BCber%20%26%20co")).toBe(false);
      });
    }

    if (base !== "/")
      it("API routes under the base are answered", async () => {
        const { status } = await open("/api/health");
        expect(status).toBe(200);
      });
  },
);
