import { describe, it, expect } from "vitest";
import { NAV, HOME_SITELINKS } from "./nav.js";
import { renderSectionLabel, renderPagination } from "./render-nav.js";

describe("NAV structure", () => {
  it("puts the showcase first under Community", () => {
    expect(
      NAV.find((section) => section.section === "Community")?.pages[0],
    ).toEqual({
      href: "/showcase",
      label: "Showcase",
    });
  });

  it("contains non-empty sections and pages", () => {
    expect(NAV.length).toBeGreaterThan(0);
    for (const section of NAV) {
      expect(section.section).toBeTruthy();
      expect(section.pages.length).toBeGreaterThan(0);
      for (const page of section.pages) {
        expect(page.label).toBeTruthy();
        // Internal pages are root-relative; external pages are absolute URLs
        // and must be flagged so the nav renders them with an external indicator.
        if (page.external) {
          expect(page.href).toMatch(/^https?:\/\//);
        } else {
          expect(page.href).toMatch(/^\//);
        }
      }
    }
  });

  it("has unique hrefs across all sections", () => {
    const hrefs = NAV.flatMap((s) => s.pages.map((p) => p.href));
    const uniqueHrefs = new Set(hrefs);
    expect(uniqueHrefs.size).toEqual(hrefs.length);
  });

  it("keeps every Home search sitelink as a unique, internal NAV page", () => {
    const internal = new Set(
      NAV.flatMap((s) => s.pages.filter((p) => !p.external).map((p) => p.href)),
    );
    expect(HOME_SITELINKS.length).toBeGreaterThan(0);
    expect(new Set(HOME_SITELINKS).size).toBe(HOME_SITELINKS.length);
    for (const href of HOME_SITELINKS) {
      expect(internal.has(href)).toBe(true);
    }
  });
});

describe("renderSectionLabel", () => {
  it("returns section label for valid page paths", () => {
    expect(renderSectionLabel("/why-bascik")).toBe(
      '<p class="section-label">Overview</p>',
    );
    expect(renderSectionLabel("/components")).toBe(
      '<p class="section-label">Components</p>',
    );
    expect(renderSectionLabel("/scripts/imports")).toBe(
      '<p class="section-label">Scripts & Routing</p>',
    );
    expect(renderSectionLabel("/environment-variables")).toBe(
      '<p class="section-label">Reference</p>',
    );
    expect(renderSectionLabel("/testing")).toBe(
      '<p class="section-label">Testing & Debugging</p>',
    );
    expect(renderSectionLabel("/testing/unit-testing")).toBe(
      '<p class="section-label">Testing & Debugging</p>',
    );
    expect(renderSectionLabel("/testing/build-scripts")).toBe(
      '<p class="section-label">Testing & Debugging</p>',
    );
    expect(renderSectionLabel("/testing/server-scripts")).toBe(
      '<p class="section-label">Testing & Debugging</p>',
    );
    expect(renderSectionLabel("/testing/exec-scripts")).toBe(
      '<p class="section-label">Testing & Debugging</p>',
    );
    expect(renderSectionLabel("/how-to/markdown")).toBe(
      '<p class="section-label">How-to</p>',
    );
  });

  it("escapes labels and sections as attribute values, and never emits the old inline spans", () => {
    const html = renderPagination("/testing/unit-testing");
    expect(html).toContain(
      'data-bascik-prop-section="Testing &amp; Debugging"',
    );
    expect(html).not.toContain("<span");
    expect(html).not.toMatch(/data-pg-(dir|section|label)/);
  });

  it("passes the direction text as a prop so each link component can render it", () => {
    const html = renderPagination("/components");
    expect(html).toContain('data-bascik-prop-dir="\u2190 Previous"');
    expect(html).toContain('data-bascik-prop-dir="Next \u2192"');
  });

  it("returns empty string for unknown paths", () => {
    expect(renderSectionLabel("/nonexistent-page")).toBe("");
  });

  it("reads process.env.BASCIK_PAGE_PATH directly when no argument is provided", () => {
    const originalPath = process.env.BASCIK_PAGE_PATH;
    process.env.BASCIK_PAGE_PATH = "/components";
    try {
      expect(renderSectionLabel()).toBe(
        '<p class="section-label">Components</p>',
      );
    } finally {
      process.env.BASCIK_PAGE_PATH = originalPath;
    }
  });
});

describe("renderPagination", () => {
  it("returns next only on the first page", () => {
    const html = renderPagination("/why-bascik");
    expect(html).toContain('data-pg="next"');
    expect(html).not.toContain('data-pg="prev"');
    expect(html).toContain('data-bascik-prop-section="Overview"');
    expect(html).toContain('data-bascik-prop-label="Developer Experience"');
  });

  it("returns prev only on the last page", () => {
    const html = renderPagination("/sponsor");
    expect(html).toContain('data-pg="prev"');
    expect(html).not.toContain('data-pg="next"');
    expect(html).toContain('data-bascik-prop-section="Community"');
    expect(html).toContain('data-bascik-prop-label="Press Resources"');
  });

  it("links showcase to the previous section and to releases", () => {
    const html = renderPagination("/showcase");
    expect(html).toContain('data-bascik-prop-section="Switch to Bascik"');
    expect(html).toContain('data-bascik-prop-label="From WordPress"');
    expect(html).toContain('href="/releases"');
  });

  it("links releases to showcase and to the newsletter", () => {
    const html = renderPagination("/releases");
    expect(html).toContain('data-bascik-prop-section="Community"');
    expect(html).toContain('data-bascik-prop-label="Showcase"');
    expect(html).toContain('href="/newsletter"');
  });

  it("links the newsletter to releases and to press", () => {
    const html = renderPagination("/newsletter");
    expect(html).toContain('data-bascik-prop-section="Community"');
    expect(html).toContain('data-bascik-prop-label="Releases"');
    expect(html).toContain('href="/press"');
  });

  it("links press to the newsletter and to sponsor", () => {
    const html = renderPagination("/press");
    expect(html).toContain('data-bascik-prop-section="Community"');
    expect(html).toContain('data-bascik-prop-label="Newsletter"');
    expect(html).toContain('href="/sponsor"');
  });

  it("keeps social profile links out of the nav data", () => {
    const hrefs = NAV.flatMap((s) => s.pages.map((p) => p.href));
    // The only off-site nav entries are NPM and the Merch shop. Social
    // profiles stay in social-links.ts and must never appear here.
    const external = hrefs.filter((h) => /^https?:\/\//.test(h));
    expect(external).toEqual([
      "https://www.npmjs.com/org/bascik",
      "https://shop.bascik.dev",
    ]);
    for (const social of [
      "youtube.com",
      "instagram.com",
      "x.com",
      "/discord",
    ]) {
      expect(hrefs.some((h) => h.includes(social))).toBe(false);
    }
    expect(hrefs).toContain("/press");
    expect(hrefs).toContain("/sponsor");
  });

  it("marks the Merch nav entry as external and excludes it from pagination", () => {
    const merch = NAV.flatMap((s) => s.pages).find(
      (p) => p.href === "https://shop.bascik.dev",
    );
    expect(merch?.external).toBe(true);
    expect(merch?.label).toBe("Merch");
    // Sponsor is the last internal page, so it stays the pagination tail: the
    // external Merch entry must not appear as a prev/next link.
    const html = renderPagination("/sponsor");
    expect(html).not.toContain("shop.bascik.dev");
    expect(html).not.toContain('data-pg="next"');
  });

  it("includes section names and labels for prev and next across section transitions", () => {
    const html = renderPagination("/production-server");
    expect(html).toContain('data-pg="prev"');
    expect(html).toContain('data-pg="next"');
    expect(html).toContain('data-bascik-prop-section="Reference"');
    expect(html).toContain('data-bascik-prop-label="Development Server"');
    expect(html).toContain('data-bascik-prop-section="Tooling"');
    expect(html).toContain('data-bascik-prop-label="Overview"');
  });

  it("includes section names within the same section", () => {
    const html = renderPagination("/testing/unit-testing");
    expect(html).toContain(
      'data-bascik-prop-section="Testing &amp; Debugging"',
    );
    expect(html).toContain('data-bascik-prop-label="Overview"');
    expect(html).toContain('data-bascik-prop-label="Component Testing"');
  });

  it("returns empty string for unknown paths", () => {
    expect(renderPagination("/nonexistent-page")).toBe("");
  });

  it("reads process.env.BASCIK_PAGE_PATH directly when no argument is provided", () => {
    const originalPath = process.env.BASCIK_PAGE_PATH;
    process.env.BASCIK_PAGE_PATH = "/scripts/dynamic-routes";
    try {
      const html = renderPagination();
      expect(html).toContain('data-pg="prev"');
      expect(html).toContain('data-pg="next"');
      expect(html).toContain('href="/scripts/security"');
      expect(html).toContain('href="/api-routes"');
    } finally {
      process.env.BASCIK_PAGE_PATH = originalPath;
    }
  });

  it("auto-detects route path from process.env.BASCIK_SOURCE_FILE when no argument is provided", () => {
    const originalFile = process.env.BASCIK_SOURCE_FILE;
    const originalPageFile = process.env.BASCIK_PAGE_FILE;
    const originalDir = process.env.BASCIK_PAGES_DIR;
    const originalPath = process.env.BASCIK_PAGE_PATH;

    delete process.env.BASCIK_PAGE_PATH;
    process.env.BASCIK_PAGES_DIR = "/abs/docs/src/pages";
    process.env.BASCIK_SOURCE_FILE =
      "/abs/docs/src/pages/scripts/dynamic-routes.html";

    try {
      const html = renderPagination();
      expect(html).toContain('data-pg="prev"');
      expect(html).toContain('data-pg="next"');
      expect(html).toContain('href="/scripts/security"');
      expect(html).toContain('href="/api-routes"');
    } finally {
      process.env.BASCIK_SOURCE_FILE = originalFile;
      process.env.BASCIK_PAGE_FILE = originalPageFile;
      process.env.BASCIK_PAGES_DIR = originalDir;
      process.env.BASCIK_PAGE_PATH = originalPath;
    }
  });

  it('handles process.env.BASCIK_PAGE_PATH = "/components" correctly', () => {
    const originalPath = process.env.BASCIK_PAGE_PATH;
    process.env.BASCIK_PAGE_PATH = "/components";
    try {
      const html = renderPagination();
      // The <nav> and its styles belong to the docs-pagination component; the
      // script only emits the link components, whose styles are scoped too.
      expect(html).not.toContain("<nav");
      expect(html).toContain(
        '<pagination-link data-bascik-prop-href="/getting-started" data-pg="prev"',
      );
      expect(html).toContain('data-bascik-prop-href="/scoped-styles"');
    } finally {
      process.env.BASCIK_PAGE_PATH = originalPath;
    }
  });

  it("handles first item in NAV correctly via BASCIK_PAGE_PATH", () => {
    const originalPath = process.env.BASCIK_PAGE_PATH;
    process.env.BASCIK_PAGE_PATH = "/why-bascik";
    try {
      const html = renderPagination();
      expect(html).toContain('data-pg="next"');
      expect(html).not.toContain('data-pg="prev"');
      expect(html).toContain('href="/developer-experience"');
    } finally {
      process.env.BASCIK_PAGE_PATH = originalPath;
    }
  });

  it("handles last item in NAV correctly via BASCIK_PAGE_PATH", () => {
    const originalPath = process.env.BASCIK_PAGE_PATH;
    process.env.BASCIK_PAGE_PATH = "/sponsor";
    try {
      const html = renderPagination();
      expect(html).toContain('data-pg="prev"');
      expect(html).not.toContain('data-pg="next"');
      expect(html).toContain('href="/press"');
    } finally {
      process.env.BASCIK_PAGE_PATH = originalPath;
    }
  });

  it("returns empty string for unknown path via BASCIK_PAGE_PATH", () => {
    const originalPath = process.env.BASCIK_PAGE_PATH;
    process.env.BASCIK_PAGE_PATH = "/nonexistent-page";
    try {
      const html = renderPagination();
      expect(html).toBe("");
    } finally {
      process.env.BASCIK_PAGE_PATH = originalPath;
    }
  });

  it("handles renderSectionLabel with process.env.BASCIK_PAGE_PATH", () => {
    const originalPath = process.env.BASCIK_PAGE_PATH;
    process.env.BASCIK_PAGE_PATH = "/components";
    try {
      expect(renderSectionLabel()).toBe(
        '<p class="section-label">Components</p>',
      );
    } finally {
      process.env.BASCIK_PAGE_PATH = originalPath;
    }
  });
});
