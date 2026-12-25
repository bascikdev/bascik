import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  existsSync: vi.fn((_p?: any) => false),
  statSync: vi.fn((_p?: any) => ({ mtime: new Date("2026-08-15T12:00:00Z") })),
  readFile: vi.fn(async (_p?: any) => ""),
}));

vi.mock("node:fs", () => ({
  existsSync: mocks.existsSync,
  statSync: mocks.statSync,
  readFileSync: vi.fn(() => ""),
}));

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(async () => {}),
  writeFile: vi.fn(async () => {}),
  readFile: mocks.readFile,
}));

import {
  encodeUrlPath,
  buildSitemapXml,
  buildRobotsTxt,
  escapeXml,
  is404Page,
  is500Page,
  generateSitemapFiles,
} from "./sitemap.ts";
import { composeSiteUrl } from "./base-path.ts";
import { getHttpPath } from "./paths.ts";
import { listPages } from "./file-system.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { BascikConfig } from "./config.ts";

// ─── Mocks ───────────────────────────────────────────────────────────────────

vi.mock("./config.js", () => ({
  BascikConfig: {
    base: "/",
    generate: { sitemap: true, robots: true, sitemapLastmod: false },
    directory: {
      pages: "/project/src/pages",
      components: ["/project/src/components"],
      out: "dist",
    },
    isBuild: true,
  },
}));

vi.mock("./file-system.js", () => ({
  listPages: vi.fn(async () => []),
  getRelativePath: vi.fn((p: string) => `pages/${p.split("/").pop()}`),
}));

// ─────────────────────────────────────────────────────────────────────────────

let savedSiteUrl: string | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  savedSiteUrl = process.env.BASCIK_SITE_URL;
  process.env.BASCIK_SITE_URL = "https://example.com";
});

afterEach(() => {
  if (savedSiteUrl === undefined) {
    delete process.env.BASCIK_SITE_URL;
  } else {
    process.env.BASCIK_SITE_URL = savedSiteUrl;
  }
});

describe("canonical sitemap paths", () => {
  it("maps root index.html to /", () => {
    expect(encodeUrlPath(getHttpPath("pages/index.html"))).toBe("/");
  });

  it("maps a top-level page to /slug", () => {
    expect(encodeUrlPath(getHttpPath("pages/about.html"))).toBe("/about");
  });

  it("maps a nested page to /section/slug", () => {
    expect(encodeUrlPath(getHttpPath("pages/blog/post.html"))).toBe(
      "/blog/post",
    );
  });

  it("maps a nested index to the parent path", () => {
    expect(encodeUrlPath(getHttpPath("pages/blog/index.html"))).toBe("/blog/");
  });

  it("drops index only when it is the final path segment", () => {
    expect(encodeUrlPath(getHttpPath("pages/index/deep.html"))).toBe(
      "/index/deep",
    );
  });

  it("handles deeply nested paths", () => {
    expect(encodeUrlPath(getHttpPath("pages/docs/api/reference.html"))).toBe(
      "/docs/api/reference",
    );
  });

  it("percent-encodes sitemap segments and round-trips to the server path", () => {
    const canonicalPath = getHttpPath("pages/blog/résumé #100%.html");
    const sitemapPath = encodeUrlPath(canonicalPath);
    expect(sitemapPath).toBe("/blog/r%C3%A9sum%C3%A9%20%23100%25");
    expect(decodeURIComponent(sitemapPath)).toBe(canonicalPath);
  });

  it("percent-encodes typographic punctuation", () => {
    expect(encodeUrlPath(getHttpPath("pages/blog/author’s-post.html"))).toBe(
      "/blog/author%E2%80%99s-post",
    );
  });
});

describe("buildSitemapXml", () => {
  it("produces valid XML sitemap structure", () => {
    const xml = buildSitemapXml("https://example.com", ["/", "/about"]);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain(
      'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"',
    );
    expect(xml).toContain("<loc>https://example.com/</loc>");
    expect(xml).toContain("<loc>https://example.com/about</loc>");
  });

  it("handles an empty URL list", () => {
    const xml = buildSitemapXml("https://example.com", []);
    expect(xml).toContain("<urlset");
    expect(xml).not.toContain("<url>");
  });

  it("does not double-slash when base URL has trailing slash stripped", () => {
    const xml = buildSitemapXml("https://example.com", ["/blog"]);
    expect(xml).toContain("<loc>https://example.com/blog</loc>");
    expect(xml).not.toContain("//blog");
  });

  it("composes the site URL, base, and page path", () => {
    const xml = buildSitemapXml(
      "https://example.com/",
      ["/", "/about"],
      "/sub/",
    );
    expect(xml).toContain("<loc>https://example.com/sub/</loc>");
    expect(xml).toContain("<loc>https://example.com/sub/about</loc>");
    expect(xml).not.toContain("/sub//");
  });

  it("strips trailing slash from base URL to prevent double slashes in sitemap", () => {
    const xml = buildSitemapXml("https://example.com/", ["/", "/about"]);
    expect(xml).toContain("<loc>https://example.com/</loc>");
    expect(xml).toContain("<loc>https://example.com/about</loc>");
    expect(xml).not.toContain("https://example.com//");
  });

  it("XML-escapes the base URL", () => {
    const xml = buildSitemapXml("https://example.com/?a=1&b=2", ["/x"]);
    expect(xml).toContain("<loc>https://example.com/?a=1&amp;b=2/x</loc>");
    expect(xml).not.toContain("a=1&b=2");
  });

  it("XML-escapes angle brackets and quotes in the base URL", () => {
    const xml = buildSitemapXml('https://example.com/<script>"x"', ["/"]);
    expect(xml).toContain(
      "<loc>https://example.com/&lt;script&gt;&quot;x&quot;/</loc>",
    );
    expect(xml).not.toContain("<script>");
  });

  it("XML-escapes apostrophes in the base URL", () => {
    const xml = buildSitemapXml("https://example.com/it's", ["/"]);
    expect(xml).toContain("<loc>https://example.com/it&apos;s/</loc>");
  });

  it("XML-escapes URL paths", () => {
    const xml = buildSitemapXml("https://example.com", ["/a&b"]);
    expect(xml).toContain("<loc>https://example.com/a&amp;b</loc>");
  });
});

describe("escapeXml", () => {
  it("escapes all five XML metacharacters", () => {
    expect(escapeXml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&apos;");
  });

  it("escapes ampersands first so entities are not double-escaped", () => {
    expect(escapeXml("&amp;")).toBe("&amp;amp;");
  });

  it("leaves safe strings unchanged", () => {
    expect(escapeXml("https://example.com/path?q=1")).toBe(
      "https://example.com/path?q=1",
    );
  });
});

describe("is404Page", () => {
  it("matches pages/404.html", () => {
    expect(is404Page("pages/404.html")).toBe(true);
  });

  it("does not match a nested 404 page", () => {
    expect(is404Page("pages/blog/404.html")).toBe(false);
  });

  it("does not match a regular page", () => {
    expect(is404Page("pages/about.html")).toBe(false);
  });

  it("does not match the root index", () => {
    expect(is404Page("pages/index.html")).toBe(false);
  });
});

describe("is500Page", () => {
  it("matches pages/500.html", () => {
    expect(is500Page("pages/500.html")).toBe(true);
  });

  it("does not match a nested 500 page", () => {
    expect(is500Page("pages/blog/500.html")).toBe(false);
  });

  it("does not match a regular page", () => {
    expect(is500Page("pages/about.html")).toBe(false);
  });

  it("does not match the root index", () => {
    expect(is500Page("pages/index.html")).toBe(false);
  });
});

describe("buildRobotsTxt", () => {
  it("generates robots.txt pointing to sitemap", () => {
    const robots = buildRobotsTxt("https://example.com");
    expect(robots).toContain("Sitemap: https://example.com/sitemap.xml");
  });

  it("strips trailing slash from base URL in robots.txt", () => {
    const robots = buildRobotsTxt("https://example.com/");
    expect(robots).toContain("Sitemap: https://example.com/sitemap.xml");
    expect(robots).not.toContain("//sitemap.xml");
  });

  it("includes the configured base in the sitemap URL", () => {
    expect(buildRobotsTxt("https://example.com/", "/sub/")).toContain(
      "Sitemap: https://example.com/sub/sitemap.xml",
    );
  });
});

describe("buildRobotsTxt with generate.robots.rules", () => {
  const SITEMAP = "Sitemap: https://example.com/sitemap.xml";

  /** Whether `crawler` may visit `path`, read as RFC 9309 says: its own group or else `*`, longest match, allow on a tie. */
  const mayVisit = (robotsTxt: string, crawler: string, path: string) => {
    const groups = new Map<string, { allow: boolean; path: string }[]>();
    let names: string[] = [];
    let inRules = false;
    for (const line of robotsTxt.split("\n")) {
      const at = line.indexOf(":");
      if (at === -1) continue;
      const field = line.slice(0, at).toLowerCase();
      const value = line.slice(at + 1).trim();
      if (field === "user-agent") {
        if (inRules) names = [];
        inRules = false;
        names.push(value.toLowerCase());
        if (!groups.has(names.at(-1)!)) groups.set(names.at(-1)!, []);
      } else if (field === "allow" || field === "disallow") {
        inRules = true;
        for (const name of names)
          groups.get(name)!.push({ allow: field === "allow", path: value });
      }
    }
    const group = groups.get(crawler.toLowerCase()) ?? groups.get("*") ?? [];
    const best = group
      .filter((rule) => path.startsWith(rule.path))
      .sort(
        (a, b) =>
          b.path.length - a.path.length || Number(b.allow) - Number(a.allow),
      )[0];
    return best?.allow ?? true;
  };

  it("writes the same file as before with no rules", () => {
    const expected = `User-agent: *\nAllow: /\n\n${SITEMAP}\n`;
    expect(buildRobotsTxt("https://example.com")).toBe(expected);
    expect(buildRobotsTxt("https://example.com", "/", [])).toBe(expected);
  });

  it("writes one group per rule, in order, then the sitemap", () => {
    expect(
      buildRobotsTxt("https://example.com", "/", [
        { userAgent: ["GPTBot", "CCBot"], disallow: "/" },
        { userAgent: "*", allow: "/drafts/open", disallow: ["/drafts/", "/x"] },
      ]),
    ).toBe(
      "User-agent: GPTBot\nUser-agent: CCBot\nDisallow: /\n\n" +
        "User-agent: *\nAllow: /drafts/open\nDisallow: /drafts/\nDisallow: /x\n\n" +
        `${SITEMAP}\n`,
    );
  });

  const AI = ["GPTBot", "ClaudeBot"];
  it.each([
    ["everyone", [], true, true],
    ["search engines only", [{ userAgent: AI, disallow: "/" }], true, false],
    ["no one", [{ userAgent: "*", disallow: "/" }], false, false],
    [
      "AI crawlers only",
      [
        { userAgent: "*", disallow: "/" },
        { userAgent: AI, allow: "/" },
      ],
      false,
      true,
    ],
  ])("a parser reads back: %s", (_name, rules, search, ai) => {
    const robotsTxt = buildRobotsTxt("https://example.com", "/", rules);
    expect(mayVisit(robotsTxt, "Googlebot", "/about")).toBe(search);
    expect(mayVisit(robotsTxt, "GPTBot", "/about")).toBe(ai);
    expect(mayVisit(robotsTxt, "ClaudeBot", "/about")).toBe(ai);
    expect(robotsTxt).toContain(SITEMAP);
  });
});

describe("composeSiteUrl", () => {
  it.each([
    ["https://example.com", "/", "/about", "https://example.com/about"],
    [
      "https://example.com/",
      "/sub/",
      "/about",
      "https://example.com/sub/about",
    ],
    ["https://example.com/", "/sub/", "/", "https://example.com/sub/"],
  ])("composes %s, %s, and %s", (siteUrl, base, pagePath, expected) => {
    expect(composeSiteUrl(siteUrl, base, pagePath)).toBe(expected);
  });
});

describe("generateSitemapFiles", () => {
  it("creates the output directory before writing a zero-page sitemap", async () => {
    await generateSitemapFiles([]);

    expect(mkdir).toHaveBeenCalledWith("dist", { recursive: true });
    expect(vi.mocked(mkdir).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(writeFile).mock.invocationCallOrder[0],
    );
  });

  describe("generated: lines", () => {
    const run = async (level: string | undefined) => {
      (BascikConfig as Record<string, unknown>).logging =
        level === undefined ? undefined : { level };
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      await generateSitemapFiles([]);
      return log.mock.calls.map((call) => String(call[0]));
    };
    afterEach(() => {
      delete (BascikConfig as Record<string, unknown>).logging;
      vi.restoreAllMocks();
    });

    it("prints one line per generated file at the default level", async () => {
      const lines = await run(undefined);
      expect(
        lines.filter((l) => l.startsWith("generated:")).length,
      ).toBeGreaterThan(0);
    });

    it("prints none at warn, which is what --quiet selects, and still writes the files", async () => {
      expect(await run("warn")).toEqual([]);
      expect(writeFile).toHaveBeenCalled();
    });
  });

  it("excludes the 404 page from sitemap.xml", async () => {
    vi.mocked(listPages).mockResolvedValue([
      "/project/src/pages/index.html",
      "/project/src/pages/about.html",
      "/project/src/pages/404.html",
    ]);
    await generateSitemapFiles();
    const sitemapCall = vi
      .mocked(writeFile)
      .mock.calls.find(([file]) => String(file).includes("sitemap.xml"));
    expect(sitemapCall).toBeDefined();
    const xml = String(sitemapCall?.[1]);
    expect(xml).toContain("<loc>https://example.com/</loc>");
    expect(xml).toContain("<loc>https://example.com/about</loc>");
    expect(xml).not.toContain("/404");
  });

  // The custom 500 error page (prompt 38) is not real content and, like
  // /404, must not be advertised to crawlers as a canonical URL.
  it("excludes the 500 page from sitemap.xml", async () => {
    vi.mocked(listPages).mockResolvedValue([
      "/project/src/pages/index.html",
      "/project/src/pages/about.html",
      "/project/src/pages/500.html",
    ]);
    await generateSitemapFiles();
    const sitemapCall = vi
      .mocked(writeFile)
      .mock.calls.find(([file]) => String(file).includes("sitemap.xml"));
    expect(sitemapCall).toBeDefined();
    const xml = String(sitemapCall?.[1]);
    expect(xml).toContain("<loc>https://example.com/</loc>");
    expect(xml).toContain("<loc>https://example.com/about</loc>");
    expect(xml).not.toContain("/500");
  });

  // Audit 159 finding 51: one canonical <loc> when about.html and
  // about/index.html both exist.
  it("lists /about once when about.html and about/index.html both exist", async () => {
    await generateSitemapFiles([
      "pages/index.html",
      "pages/about.html",
      "pages/about/index.html",
    ]);
    const xml = String(
      vi
        .mocked(writeFile)
        .mock.calls.find(([file]) => String(file).includes("sitemap.xml"))?.[1],
    );
    expect(xml.match(/<loc>[^<]*\/about\/?<\/loc>/g)).toEqual([
      "<loc>https://example.com/about</loc>",
    ]);
  });

  it("includes passed transpiled routes and does not contain literal bracket placeholders", async () => {
    const transpiledPaths = [
      "pages/index.html",
      "pages/blog/first-post.html",
      "pages/blog/author’s-post.html",
    ];

    await generateSitemapFiles(transpiledPaths);

    const sitemapCall = vi
      .mocked(writeFile)
      .mock.calls.find(([file]) => String(file).includes("sitemap.xml"));
    expect(sitemapCall).toBeDefined();
    const xml = String(sitemapCall?.[1]);

    expect(xml).toContain("<loc>https://example.com/</loc>");
    expect(xml).toContain("<loc>https://example.com/blog/first-post</loc>");
    expect(xml).toContain(
      "<loc>https://example.com/blog/author%E2%80%99s-post</loc>",
    );
    expect(xml).not.toContain("[");
    expect(xml).not.toContain("]");
  });
});

describe("buildRobotsTxt", () => {
  it("allows all user agents", () => {
    const txt = buildRobotsTxt("https://example.com");
    expect(txt).toContain("User-agent: *");
    expect(txt).toContain("Allow: /");
  });

  it("includes the sitemap URL", () => {
    const txt = buildRobotsTxt("https://example.com");
    expect(txt).toContain("Sitemap: https://example.com/sitemap.xml");
  });
});

describe("generateSitemapFiles – early-return branches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset to default enabled state
    (BascikConfig as Record<string, unknown>).generate = {
      sitemap: true,
      robots: true,
    };
    vi.mocked(listPages).mockResolvedValue([]);
  });

  it("returns without writing files when both sitemap and robots are disabled", async () => {
    (BascikConfig as Record<string, unknown>).generate = {
      sitemap: false,
      robots: false,
    };
    delete process.env.BASCIK_SITE_URL;
    await generateSitemapFiles();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("fails the build with a teaching error when BASCIK_SITE_URL is not set", async () => {
    (BascikConfig as Record<string, unknown>).generate = {
      sitemap: true,
      robots: false,
    };
    delete process.env.BASCIK_SITE_URL;
    await expect(generateSitemapFiles()).rejects.toThrow(
      /BASCIK_SITE_URL is not set, but generate\.sitemap is enabled/,
    );
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("the teaching error shows all three ways to set the value and how to opt out", async () => {
    delete process.env.BASCIK_SITE_URL;
    await expect(generateSitemapFiles()).rejects.toThrow(
      /BASCIK_SITE_URL=https:\/\/example\.com bascik --build/,
    );
    await expect(generateSitemapFiles()).rejects.toThrow(
      /echo 'BASCIK_SITE_URL=https:\/\/example\.com' >> \.env/,
    );
    await expect(generateSitemapFiles()).rejects.toThrow(
      /bascik --build --site-url https:\/\/example\.com/,
    );
    await expect(generateSitemapFiles()).rejects.toThrow(
      /generate\.sitemap: false/,
    );
  });

  it("names every enabled feature that requires the site URL", async () => {
    delete process.env.BASCIK_SITE_URL;
    await expect(generateSitemapFiles()).rejects.toThrow(
      /generate\.sitemap and generate\.robots are enabled/,
    );
  });

  it("names generate.robots when only robots is enabled", async () => {
    (BascikConfig as Record<string, unknown>).generate = {
      sitemap: false,
      robots: true,
    };
    delete process.env.BASCIK_SITE_URL;
    await expect(generateSitemapFiles()).rejects.toThrow(
      /BASCIK_SITE_URL is not set, but generate\.robots is enabled/,
    );
  });

  it("rejects an invalid site URL, naming the value", async () => {
    process.env.BASCIK_SITE_URL = "example.com";
    await expect(generateSitemapFiles()).rejects.toThrow(/"example\.com"/);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("writes only robots.txt when sitemap is disabled but robots is enabled", async () => {
    (BascikConfig as Record<string, unknown>).generate = {
      sitemap: false,
      robots: true,
    };
    await generateSitemapFiles();
    const writtenPaths = vi
      .mocked(writeFile)
      .mock.calls.map(([f]) => String(f));
    expect(writtenPaths.some((p) => p.includes("sitemap.xml"))).toBe(false);
    expect(writtenPaths.some((p) => p.includes("robots.txt"))).toBe(true);
  });

  it("writes only sitemap.xml when robots is disabled but sitemap is enabled", async () => {
    (BascikConfig as Record<string, unknown>).generate = {
      sitemap: true,
      robots: false,
    };
    await generateSitemapFiles();
    const writtenPaths = vi
      .mocked(writeFile)
      .mock.calls.map(([f]) => String(f));
    expect(writtenPaths.some((p) => p.includes("sitemap.xml"))).toBe(true);
    expect(writtenPaths.some((p) => p.includes("robots.txt"))).toBe(false);
  });

  it("trims trailing slash from the site URL before writing", async () => {
    process.env.BASCIK_SITE_URL = "https://example.com/";
    (BascikConfig as Record<string, unknown>).generate = {
      sitemap: false,
      robots: true,
    };
    await generateSitemapFiles();
    const robotsCall = vi
      .mocked(writeFile)
      .mock.calls.find(([f]) => String(f).includes("robots.txt"));
    expect(String(robotsCall?.[1])).toContain(
      "https://example.com/sitemap.xml",
    );
    expect(String(robotsCall?.[1])).not.toContain(
      "https://example.com//sitemap.xml",
    );
  });

  it("writes generate.robots.rules with the sitemap address of this build", async () => {
    process.env.BASCIK_SITE_URL = "https://example.com";
    (BascikConfig as Record<string, unknown>).generate = {
      sitemap: false,
      robots: { rules: [{ userAgent: "GPTBot", disallow: "/" }] },
    };
    await generateSitemapFiles();
    const robotsCall = vi
      .mocked(writeFile)
      .mock.calls.find(([f]) => String(f).includes("robots.txt"));
    expect(robotsCall?.[1]).toBe(
      "User-agent: GPTBot\nDisallow: /\n\nSitemap: https://example.com/sitemap.xml\n",
    );
  });

  it("warns and skips generated robots.txt when authored src/pages/robots.txt exists", async () => {
    mocks.existsSync.mockImplementation((p: any) => {
      return (
        String(p).endsWith("pages/robots.txt") ||
        String(p).endsWith("pages\\robots.txt")
      );
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await generateSitemapFiles();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "robots.txt exists, so generate.robots did not write",
      ),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        'Your authored robots.txt should include its own "Sitemap:" line',
      ),
    );

    const writtenPaths = vi
      .mocked(writeFile)
      .mock.calls.map(([f]) => String(f));
    expect(writtenPaths.some((p) => p.includes("robots.txt"))).toBe(false);
  });

  it("warns and skips generated sitemap.xml when authored src/pages/sitemap.xml exists", async () => {
    mocks.existsSync.mockImplementation((p: any) => {
      return (
        String(p).endsWith("pages/sitemap.xml") ||
        String(p).endsWith("pages\\sitemap.xml")
      );
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await generateSitemapFiles();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "sitemap.xml exists, so generate.sitemap did not write",
      ),
    );

    const writtenPaths = vi
      .mocked(writeFile)
      .mock.calls.map(([f]) => String(f));
    expect(writtenPaths.some((p) => p.includes("sitemap.xml"))).toBe(false);
  });

  it("ignores nested src/pages/about/robots.txt and generates dist/robots.txt", async () => {
    mocks.existsSync.mockImplementation((p: any) => {
      return String(p).includes("about/robots.txt");
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await generateSitemapFiles();

    expect(warnSpy).not.toHaveBeenCalled();
    const writtenPaths = vi
      .mocked(writeFile)
      .mock.calls.map(([f]) => String(f));
    expect(writtenPaths.some((p) => p.includes("robots.txt"))).toBe(true);
  });

  it("excludes pages with <meta name='bascik-sitemap' content='exclude'>", async () => {
    mocks.existsSync.mockImplementation((p: any) => {
      if (String(p).endsWith("sitemap.xml") || String(p).endsWith("robots.txt"))
        return false;
      return true;
    });
    mocks.readFile.mockImplementation(async (p: any) => {
      if (String(p).includes("redirect.html")) {
        return '<meta name="bascik-sitemap" content="exclude"><p>Redirect</p>';
      }
      return "<p>Normal</p>";
    });

    const transpiledPaths = ["pages/index.html", "pages/redirect.html"];
    await generateSitemapFiles(transpiledPaths);

    const sitemapCall = vi
      .mocked(writeFile)
      .mock.calls.find(([f]) => String(f).includes("sitemap.xml"));
    expect(sitemapCall).toBeDefined();
    const xml = String(sitemapCall?.[1]);
    expect(xml).toContain("<loc>https://example.com/</loc>");
    expect(xml).not.toContain("redirect");
  });

  it("does not exclude a page whose exclude meta tag only appears inside an HTML comment or <pre>/<code>/<script>", async () => {
    mocks.existsSync.mockImplementation((p: any) => {
      if (String(p).endsWith("sitemap.xml") || String(p).endsWith("robots.txt"))
        return false;
      return true;
    });
    mocks.readFile.mockImplementation(
      async () =>
        '<!-- <meta name="bascik-sitemap" content="exclude"> -->' +
        '<script>const example = \'<meta name="bascik-sitemap" content="exclude">\';</script>' +
        '<textarea><meta name="bascik-sitemap" content="exclude"></textarea><p>Docs</p>',
    );

    await generateSitemapFiles(["pages/seo-guide.html"]);
    const sitemapCall = vi
      .mocked(writeFile)
      .mock.calls.find(([f]) => String(f).includes("sitemap.xml"));
    const xml = String(sitemapCall?.[1]);
    expect(xml).toContain("<loc>https://example.com/seo-guide</loc>");
  });

  it("excludes a dynamic route page when its emitted dist HTML carries the exclude meta tag", async () => {
    mocks.existsSync.mockImplementation((p: any) => {
      const s = String(p);
      if (s.endsWith("sitemap.xml") || s.endsWith("robots.txt")) return false;
      // Source file does not exist (was [slug].html), but dist file exists
      if (s.includes("/src/pages/")) return false;
      return true;
    });
    mocks.readFile.mockImplementation(async (p: any) => {
      if (String(p).includes("draft-post.html")) {
        return '<head><meta name="bascik-sitemap" content="exclude"></head><body>Draft</body>';
      }
      return "<head></head><body>Published</body>";
    });

    await generateSitemapFiles([
      "pages/blog/published.html",
      "pages/blog/draft-post.html",
    ]);
    const sitemapCall = vi
      .mocked(writeFile)
      .mock.calls.find(([f]) => String(f).includes("sitemap.xml"));
    const xml = String(sitemapCall?.[1]);
    expect(xml).toContain("<loc>https://example.com/blog/published</loc>");
    expect(xml).not.toContain("draft-post");
  });

  it("includes <lastmod> when generate.sitemapLastmod is enabled", async () => {
    (BascikConfig as any).generate.sitemapLastmod = true;
    mocks.existsSync.mockImplementation((p: any) => {
      if (String(p).endsWith("sitemap.xml") || String(p).endsWith("robots.txt"))
        return false;
      return true;
    });
    mocks.statSync.mockReturnValue({
      mtime: new Date("2026-08-15T12:00:00Z"),
    } as any);

    const transpiledPaths = ["pages/index.html"];
    await generateSitemapFiles(transpiledPaths);

    const sitemapCall = vi
      .mocked(writeFile)
      .mock.calls.find(([f]) => String(f).includes("sitemap.xml"));
    expect(sitemapCall).toBeDefined();
    const xml = String(sitemapCall?.[1]);
    expect(xml).toContain("<lastmod>2026-08-15</lastmod>");
  });

  it("deduplicates duplicate route paths in sitemap.xml", async () => {
    mocks.existsSync.mockImplementation((p: any) => {
      if (String(p).endsWith("sitemap.xml") || String(p).endsWith("robots.txt"))
        return false;
      return false;
    });
    const transpiledPaths = [
      "pages/index.html",
      "pages/index.html",
      "pages/blog/post.html",
      "pages/blog/post.html",
    ];
    await generateSitemapFiles(transpiledPaths);

    const sitemapCall = vi
      .mocked(writeFile)
      .mock.calls.find(([f]) => String(f).includes("sitemap.xml"));
    expect(sitemapCall).toBeDefined();
    const xml = String(sitemapCall?.[1]);
    const matches = xml.match(/<loc>/g);
    expect(matches).toHaveLength(2);
  });
});
