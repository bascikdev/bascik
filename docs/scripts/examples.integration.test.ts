// Builds the repo-root examples with the real compiler and runs the agent skill scripts against the output:
//  - the starter site, at the root and under a base path
//  - a fresh project that copies every example with add-example.mjs, the way an assistant would
// The browser half is e2e/examples.spec.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  SITE_URL,
  buildStarterSite,
  copyExamples,
  createWorkspace,
  examplesDir,
  output,
  repoRoot,
  skillsDir,
  writeExamplesBundle,
  type Workspace,
} from "./example-fixtures.ts";

const script = (path: string) => join(skillsDir, path);
const canonicalOf = (html: string) =>
  /<link rel="?canonical"? href="?([^"\s>]+)/.exec(html)?.[1];
/** The merge an assistant does by hand: the starter's settings without the repository-only ../components root. */
const mergedStarterConfig = () =>
  readFileSync(
    join(examplesDir, "starter-site/bascik.config.ts"),
    "utf8",
  ).replace(/  directory: \{[\s\S]*?\n  \},\n/, "");
const componentNames = readdirSync(join(examplesDir, "components")).sort();

describe("starter site at the site root", () => {
  let ws: Workspace;
  const read = (path: string) =>
    readFileSync(join(ws.dir, "starter-site/dist", path), "utf8");

  beforeAll(() => {
    ws = copyExamples();
    // A post written with the skill's script, and a draft that must never reach the build.
    const created = ws.node("starter-site", [
      script("bascik-scripts/scripts/new-post.mjs"),
      "Shipping the redesign",
      "--tags",
      "news,design",
      "--date",
      "2026-04-01",
      "--description",
      "What changed in the redesign and why we made each change.",
    ]);
    if (created.status !== 0) throw new Error(output(created));
    ws.write(
      "starter-site/content/posts/secret-plans.md",
      "---\ntitle: Secret plans\ndescription: Not ready yet.\ndate: 2026-05-01\ndraft: true\n---\nHidden.\n",
    );
    buildStarterSite(ws);
  }, 180_000);

  afterAll(() => ws?.remove());

  it("passes bascik --check and the linter, including the shared ../components folder", () => {
    const verified = ws.node(
      "starter-site",
      [script("bascik/scripts/verify.mjs")],
      { BASCIK_SITE_URL: SITE_URL },
    );
    expect(verified.status, output(verified)).toBe(0);
    expect(verified.stdout).toContain(
      "== PASS  bascik-language-server --check ../components",
    );
  }, 120_000);

  it("passes the SEO audit with warnings treated as failures", () => {
    const audited = ws.node(
      "starter-site",
      [script("bascik-seo/scripts/audit-seo.mjs"), "--strict", "--json"],
      { BASCIK_SITE_URL: SITE_URL },
    );
    expect(audited.status, output(audited)).toBe(0);
    expect(
      JSON.parse(audited.stdout).findings.filter(
        (f: { level: string }) => f.level !== "info",
      ),
    ).toEqual([]);
  });

  it("has no broken internal links and uses only declared tokens", () => {
    const links = ws.node(
      "starter-site",
      [script("bascik/scripts/check-links.mjs"), "--json"],
      { BASCIK_SITE_URL: SITE_URL },
    );
    expect(links.status, output(links)).toBe(0);
    expect(JSON.parse(links.stdout).checked).toBeGreaterThan(50);
    const tokens = ws.node("starter-site", [
      script("bascik-components/scripts/check-tokens.mjs"),
    ]);
    expect(tokens.status, output(tokens)).toBe(0);
  });

  it("gives every sitemap URL a page whose canonical is that URL", () => {
    const locs = [...read("sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (m) => m[1],
    );
    expect(locs).toContain(`${SITE_URL}/blog/shipping-the-redesign/`);
    expect(locs).toContain(`${SITE_URL}/contact`);
    for (const loc of locs) {
      const path = loc.slice(SITE_URL.length);
      const file =
        path === "/"
          ? "index.html"
          : path.endsWith("/")
            ? `${path.slice(1)}index.html`
            : `${path.slice(1)}.html`;
      expect(canonicalOf(read(file)), file).toBe(loc);
    }
  });

  it("marks the current page in the shared header on every page", () => {
    expect(read("about.html")).toMatch(
      /href="?\/about"? aria-current="?page"?/,
    );
    expect(read("blog/hello-world/index.html")).toMatch(
      /href="?\/blog\/"? aria-current="?true"?/,
    );
    expect(read("index.html")).not.toMatch(/href="?\/about"? aria-current/);
  });

  it("leaves drafts out of pages, the feed, llms.txt, and the sitemap", () => {
    expect(
      existsSync(
        join(ws.dir, "starter-site/dist/blog/secret-plans/index.html"),
      ),
    ).toBe(false);
    for (const file of [
      "blog/index.html",
      "feed.xml",
      "llms.txt",
      "sitemap.xml",
    ])
      expect(read(file), file).not.toContain("secret-plans");
  });

  it("writes an Atom feed and llms.txt with absolute URLs", () => {
    const feed = read("feed.xml");
    expect(feed.match(/<entry>/g)).toHaveLength(3);
    expect(feed).toContain(
      `<link href="${SITE_URL}/blog/shipping-the-redesign/" />`,
    );
    const llms = read("llms.txt");
    expect(llms).toMatch(/^# Example Site/);
    expect(llms).toContain(`(${SITE_URL}/about)`);
    expect(llms).not.toContain("Page not found");
  });

  it("keeps the theme script in <head> and the contact form field names literal", () => {
    const home = read("index.html");
    const themeScript = home.search(/localStorage\.getItem\(["']theme["']\)/);
    expect(themeScript).toBeGreaterThan(0);
    expect(themeScript).toBeLessThan(home.indexOf("</head>"));
    expect(read("contact.html")).toMatch(/name="?email"?[\s>]/);
  });
});

describe("starter site under a base path", () => {
  let ws: Workspace;
  const read = (path: string) =>
    readFileSync(join(ws.dir, "starter-site/dist", path), "utf8");

  beforeAll(() => {
    ws = copyExamples();
    const config = join(ws.dir, "starter-site/bascik.config.ts");
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace(
        "export default defineConfig({",
        "export default defineConfig({\n  base: '/sub/',",
      ),
    );
    buildStarterSite(ws);
  }, 180_000);

  afterAll(() => ws?.remove());

  it("has no broken links and passes the SEO audit with base-aware canonical URLs", () => {
    const links = ws.node(
      "starter-site",
      [script("bascik/scripts/check-links.mjs")],
      { BASCIK_SITE_URL: SITE_URL },
    );
    expect(links.status, output(links)).toBe(0);
    const audited = ws.node(
      "starter-site",
      [script("bascik-seo/scripts/audit-seo.mjs"), "--strict"],
      { BASCIK_SITE_URL: SITE_URL },
    );
    expect(audited.status, output(audited)).toBe(0);
    expect(canonicalOf(read("about.html"))).toBe(`${SITE_URL}/sub/about`);
    expect(read("feed.xml")).toContain(`${SITE_URL}/sub/blog/hello-world/`);
  });
});

describe("starter site after an edit of src/lib/site.ts", () => {
  let ws: Workspace;

  beforeAll(() => {
    ws = copyExamples();
    const facts = join(ws.dir, "starter-site/src/lib/site.ts");
    writeFileSync(
      facts,
      readFileSync(facts, "utf8")
        .replace('"Example Site"', () => `'Tom & "Runa" $& Books'`)
        .replace("hello@example.com", "desk@books.example")
        .replace("Fast pages, plain HTML", "Used & rare books"),
    );
    buildStarterSite(ws);
  }, 180_000);

  afterAll(() => ws?.remove());

  it("shows the new name, tagline and email everywhere, and the old ones nowhere", () => {
    const dist = join(ws.dir, "starter-site/dist");
    const files = readdirSync(dist, { recursive: true, encoding: "utf8" });
    const pages = files.filter((file) => file.endsWith(".html"));
    expect(pages.length).toBeGreaterThan(8);
    for (const file of files.filter((f) => /\.(html|xml|txt)$/.test(f)))
      expect(readFileSync(join(dist, file), "utf8"), file).not.toMatch(
        /Example Site|hello@example\.com|Fast pages, plain HTML/,
      );
    const name = "Tom &amp; &quot;Runa&quot; $&amp; Books";
    for (const page of pages) {
      const html = readFileSync(join(dist, page), "utf8");
      expect(html.match(/<title>[^<]*/)?.[0], page).toContain(name);
      // The header's link and the footer's line.
      expect(html.split(`<span>${name}</span>`), page).toHaveLength(3);
    }
    const home = readFileSync(join(dist, "index.html"), "utf8");
    expect(home).toMatch(/<h1>\s*Used &amp; rare books\s*<\/h1>/);
    expect(readFileSync(join(dist, "feed.xml"), "utf8")).toContain(
      `<title>${name}</title>`,
    );
    expect(readFileSync(join(dist, "about.html"), "utf8")).toContain(
      '<a href="mailto:desk@books.example">desk@books.example</a>',
    );
  });
});

describe("starter site in the dev server", () => {
  let ws: Workspace;
  beforeAll(() => {
    ws = copyExamples();
  });
  afterAll(() => ws?.remove());

  it("writes the feed again when src/lib/site.ts changes", async () => {
    const site = join(ws.dir, "starter-site");
    const feed = () => {
      const path = join(site, "dist/feed.xml");
      return existsSync(path) ? readFileSync(path, "utf8") : "";
    };
    // Outside this package's tsconfig, so loaded by a computed path.
    const { freePort } = await import(
      join(repoRoot, "pkg/src/lib/free-port.test-helper.ts")
    );
    let log = "";
    const dev = spawn(
      process.execPath,
      [
        join(ws.dir, "node_modules/@bascik/bascik/bin/bascik.js"),
        "--port",
        String(await freePort()),
      ],
      { cwd: site, env: { ...process.env, BASCIK_SITE_URL: SITE_URL } },
    );
    const closed = once(dev, "close");
    dev.stdout.on("data", (data) => (log += data));
    dev.stderr.on("data", (data) => (log += data));
    try {
      await expect
        .poll(feed, { timeout: 60_000, message: "the first feed" })
        .toContain("<title>Example Site</title>");
      await expect
        .poll(() => log, { timeout: 60_000 })
        .toContain("Server running at");
      const facts = join(site, "src/lib/site.ts");
      writeFileSync(
        facts,
        readFileSync(facts, "utf8").replace("Example Site", "Juno Books"),
      );
      await expect
        .poll(feed, { timeout: 60_000, message: "the feed after the edit" })
        .toContain("<title>Juno Books</title>");
    } finally {
      dev.kill();
      await closed;
    }
  }, 180_000);
});

describe("add-example.mjs starter-site into a new create-bascik project", () => {
  let ws: Workspace;
  beforeAll(() => {
    ws = createWorkspace();
  });
  afterAll(() => ws?.remove());

  it("asks for the facts the new project's site.ts lacks, then builds pages that have every one", async () => {
    // Outside this package's tsconfig, so loaded by a computed path.
    const { scaffold } = await import(join(repoRoot, "create/src/scaffold.ts"));
    await scaffold("my-site", ws.dir);
    const bundle = await writeExamplesBundle(ws.dir);
    const add = () =>
      ws.node("my-site", [
        script("bascik/scripts/add-example.mjs"),
        "--source",
        bundle,
        "starter-site",
        "--force",
      ]);
    const facts = join(ws.dir, "my-site/src/lib/site.ts");
    const home = join(ws.dir, "my-site/src/pages/index.html");
    const before = readFileSync(home, "utf8");

    const refused = add();
    expect(refused.status, output(refused)).toBe(1);
    const lines = refused.stderr.match(/^ {2}\w+:.*,$/gm) ?? [];
    expect(lines.toSorted()).toEqual([
      '  email: "hello@example.com",',
      '  tagline: "Fast pages, plain HTML",',
    ]);
    expect(readFileSync(home, "utf8")).toBe(before);

    writeFileSync(
      facts,
      readFileSync(facts, "utf8").replace(
        "export const SITE = {\n",
        (start) => `${start}${lines.join("\n")}\n`,
      ),
    );
    const copied = add();
    expect(copied.status, output(copied)).toBe(0);
    ws.write("my-site/bascik.config.ts", mergedStarterConfig());
    const built = ws.bascik("my-site", ["--build"], {
      BASCIK_SITE_URL: SITE_URL,
    });
    expect(built.status, output(built)).toBe(0);

    const dist = join(ws.dir, "my-site/dist");
    const pages = readdirSync(dist, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".html"))
      .map((file) => [file, readFileSync(join(dist, file), "utf8")]);
    expect(pages.length).toBeGreaterThan(8);
    for (const [file, html] of pages) {
      // Markup only: a page's own scripts may say `undefined`.
      const markup = html
        .split(/<script\b/i)
        .map((part, i) => (i ? part.slice(part.search(/<\/script\b/i)) : part))
        .join("");
      expect(markup, file).not.toContain("undefined");
      expect(markup, file).not.toMatch(/mailto:["'>\s]/);
    }
    const page = Object.fromEntries(pages);
    expect(page["index.html"]).toContain(
      "<title>my-site - Fast pages, plain HTML</title>",
    );
    expect(page["about.html"]).toContain("mailto:hello@example.com");
  }, 180_000);
});

describe("add-example.mjs into a fresh project", () => {
  let ws: Workspace;
  let bundle: string;
  const addExample = (args: string[]) =>
    ws.node("site", [
      script("bascik/scripts/add-example.mjs"),
      "--source",
      bundle,
      ...args,
    ]);

  beforeAll(async () => {
    ws = createWorkspace();
    bundle = await writeExamplesBundle(ws.dir);
    ws.write(
      "site/package.json",
      JSON.stringify({
        type: "module",
        dependencies: { "@bascik/bascik": "*" },
      }),
    );
    ws.write("site/.env", `BASCIK_SITE_URL=${SITE_URL}\n`);
  }, 60_000);

  afterAll(() => ws?.remove());

  it("lists every example", () => {
    const listed = addExample(["--list"]);
    expect(listed.status, output(listed)).toBe(0);
    for (const name of [...componentNames, "starter-site"])
      expect(listed.stdout).toContain(name);
  });

  it("copies the whole starter site and every component it uses, then builds and verifies", () => {
    const copied = addExample(["starter-site"]);
    expect(copied.status, output(copied)).toBe(0);
    for (const used of [
      "site-header",
      "site-footer",
      "theme-init",
      "theme-toggle",
      "contact-form",
    ]) {
      expect(
        readFileSync(
          join(ws.dir, "site/src/components", used, `${used}.html`),
          "utf8",
        ),
      ).toBe(
        readFileSync(
          join(examplesDir, "components", used, `${used}.html`),
          "utf8",
        ),
      );
    }
    expect(existsSync(join(ws.dir, "site/bascik.config.ts"))).toBe(false);
    expect(copied.stdout).toContain(
      "--- starter-site/bascik.config.ts (not copied",
    );
    expect(copied.stdout).toContain("npm install");

    ws.write("site/bascik.config.ts", mergedStarterConfig());
    const built = ws.bascik("site", ["--build"]);
    expect(built.status, output(built)).toBe(0);
    const verified = ws.node("site", [script("bascik/scripts/verify.mjs")]);
    expect(verified.status, output(verified)).toBe(0);
  }, 180_000);

  it("copies every component, and two instances of each pass the checks", () => {
    const copied = addExample(componentNames);
    expect(copied.status, output(copied)).toBe(0);
    const usage = [
      '<tab-group data-bascik-prop-label="A"><section data-tab="One"><p>1</p></section><section data-tab="Two"><p>2</p></section></tab-group>',
      '<modal-dialog data-bascik-prop-trigger="Open" data-bascik-prop-title="Title"><p>Body</p></modal-dialog>',
      '<popover-menu data-bascik-prop-label="Menu"><a href="/">Home</a></popover-menu>',
      '<copy-button data-bascik-prop-text="copied text" />',
      '<filter-list data-bascik-prop-label="Filter"><li>One</li><li>Two</li></filter-list>',
      "<contact-form />",
      '<select-field data-bascik-prop-label="Format" data-bascik-prop-name="format"><option value="hardcover">Hardcover</option><option value="paperback">Paperback</option></select-field>',
      "<theme-toggle />",
      "<site-header><theme-toggle /></site-header>",
      "<site-footer />",
    ].join("\n");
    ws.write(
      "site/src/pages/widgets.html",
      `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <site-head />\n  <title>Every example widget, twice</title>\n  <meta name="description" content="Two instances of every Bascik example component on one page, used to check that each copy is independent." />\n</head>\n<body>\n  <main id="main">\n    <h1>Widgets</h1>\n${usage}\n${usage}\n  </main>\n</body>\n</html>\n`,
    );
    const built = ws.bascik("site", ["--build"]);
    expect(built.status, output(built)).toBe(0);
    const verified = ws.node("site", [script("bascik/scripts/verify.mjs")]);
    expect(verified.status, output(verified)).toBe(0);
    const html = readFileSync(join(ws.dir, "site/dist/widgets.html"), "utf8");
    const ids = [...html.matchAll(/\sid="?([^"\s>]+)/g)].map((m) => m[1]);
    expect(new Set(ids).size, "every id on the page is unique").toBe(
      ids.length,
    );
  }, 180_000);

  it("refuses to overwrite an edited file and writes nothing", () => {
    const navFile = join(ws.dir, "site/src/components/site-header/links.ts");
    writeFileSync(navFile, "// edited by the user\n");
    const again = addExample(["site-header"]);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("src/components/site-header/links.ts");
    expect(again.stderr).toContain("nothing was written");
    expect(readFileSync(navFile, "utf8")).toBe("// edited by the user\n");
  });

  it("rejects unknown examples and paths", () => {
    expect(output(addExample(["no-such-example"]))).toContain(
      'no example named "no-such-example"',
    );
    expect(output(addExample(["starter-site/src/nope"]))).toContain(
      'has no file or folder "src/nope"',
    );
  });
});
