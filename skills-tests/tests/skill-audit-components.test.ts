// Tests for skills/bascik/scripts/audit-components.mjs: one fixture project per finding, a clean project that must
// report nothing, the misuse cases (typo'd flags, a root that is not a project), and the repository's starter site.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditProject,
  suggestTagName,
} from "../../skills/bascik/scripts/audit-components.mjs";
import { handWrittenEscapers } from "../../skills/bascik/scripts/lib/escapers.mjs";
import { parseMarkup } from "../../skills/bascik/scripts/lib/markup.mjs";
import { buildComponentFiles } from "../../skills/bascik/scripts/new-component.mjs";

const script = fileURLToPath(
  new URL("../../skills/bascik/scripts/audit-components.mjs", import.meta.url),
);
const starterSite = fileURLToPath(
  new URL("../../examples/starter-site", import.meta.url),
);

type Finding = {
  rule: string;
  level: "warn" | "info";
  file: string;
  line: number;
  message: string;
  suggestion: string;
};

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** Write a throwaway Bascik project. Paths are relative to its root. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "bascik-audit-components-"));
  made.push(root);
  const all = {
    "package.json": JSON.stringify({
      private: true,
      type: "module",
      dependencies: { "@bascik/bascik": "*" },
    }),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const page = (body: string, head = "") =>
  `<!doctype html>
<html lang="en">
  <head>
    <site-head />
${head}  </head>
  <body>
    <site-header />
    <main id="main">
${body}
    </main>
    <site-footer />
  </body>
</html>
`;

/** The layout components every fixture page uses, written the way the skill teaches. */
const layout = {
  "src/components/site-head/site-head.html": `<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="stylesheet" href="/css/styles.css" />
`,
  "src/components/site-header/site-header.html": `<style>
  .bar {
    display: flex;
  }
</style>
<header class="bar" data-testid="site-header">
  <a href="/">Milk frother</a>
  <nav aria-label="Main">
    <a href="/about">About</a>
    <a href="/contact">Contact</a>
  </nav>
</header>
`,
  "src/components/site-footer/site-footer.html": `<footer data-testid="site-footer">
  <p>Milk frother, since 2026.</p>
  <p><a href="/privacy">Privacy</a></p>
</footer>
`,
};

const clean = {
  ...layout,
  "src/pages/index.html": page(`      <home-hero />
      <feature-card data-bascik-prop-title="Quiet" data-bascik-prop-body="Under 40 dB." />
      <feature-card data-bascik-prop-title="Fast" data-bascik-prop-body="Foam in 60 seconds." />
      <signup-form />`),
  "src/pages/about.html": page(`      <h1>About</h1>
      <p>We make one thing well.</p>
      <feature-card data-bascik-prop-title="Repairable" data-bascik-prop-body="Every part is sold separately." />`),
  "src/components/home-hero/home-hero.html": `<section class="hero" data-testid="home-hero">
  <h1>Silky milk at home</h1>
  <p>A frother that fits on a shelf and cleans itself.</p>
  <a class="cta" href="/shop">Shop now</a>
</section>
`,
  "src/components/feature-card/feature-card.html": `<article class="card" data-testid="feature-card">
  <h2 data-bascik-prop-title>Feature</h2>
  <p data-bascik-prop-body></p>
</article>
`,
  "src/components/signup-form/signup-form.html": `<form class="signup" id="form" data-testid="signup-form">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" required />
  <button type="submit">Sign up</button>
  <p id="status" role="status"></p>
</form>
<script src="signup-form.ts"></script>
`,
  "src/components/signup-form/signup-form.ts": `const form = document.getElementById("form") as HTMLFormElement;
const status = document.getElementById("status") as HTMLElement;
form.addEventListener("submit", (event: SubmitEvent) => {
  event.preventDefault();
  status.textContent = "Thanks";
});
`,
  "src/lib/greeting.ts": `export const greeting = (name: string): string => \`Hello \${name}\`;\n`,
  "src/pages/css/styles.css": "body { margin: 0; }\n",
};

const audit = async (root: string, options = {}) =>
  (await auditProject(root, options)) as {
    findings: Finding[];
    stats: Record<string, any>;
  };
const rules = (findings: Finding[]) => findings.map((f) => f.rule);

describe("parseMarkup", () => {
  it("records tags, attributes, and 1-based lines, and never parses script or comment bodies", () => {
    const tree = parseMarkup(`<div class="a b">
  <!-- <section class="fake"> -->
  <script>const x = "<section>";</script>
  <img src="a.png" alt="">
  <my-card data-bascik-prop-title="T" />
  <p>one
  <p>two
</div>`);
    const div = tree.children[0];
    expect(div.tag).toBe("div");
    expect(div.attrs.class).toBe("a b");
    expect(div.line).toBe(1);
    expect(div.endLine).toBe(8);
    expect(div.children.map((c: { tag: string }) => c.tag)).toEqual([
      "script",
      "img",
      "my-card",
      "p",
      "p",
    ]);
    expect(div.children[0].body).toBe('const x = "<section>";');
    expect(div.children[2].line).toBe(5);
    expect(div.children[2].attrs["data-bascik-prop-title"]).toBe("T");
  });

  it("closes unclosed elements at the end instead of throwing on broken markup", () => {
    const tree = parseMarkup("<section><div><p>open\n</section></span>");
    expect(tree.children[0].tag).toBe("section");
    expect(tree.children[0].children[0].tag).toBe("div");
  });
});

describe("suggestTagName", () => {
  it("builds a hyphenated, lowercase tag name from a class, id, label, or heading", () => {
    expect(suggestTagName("section", "Pricing")).toBe("pricing-section");
    expect(suggestTagName("article", "feature")).toBe("feature-card");
    expect(suggestTagName("section", "customer-quotes")).toBe(
      "customer-quotes",
    );
    expect(suggestTagName("form", "Join the waitlist today!")).toBe(
      "join-waitlist-form",
    );
    expect(suggestTagName("div", "")).toBe("page-block");
  });
});

describe("audit-components", () => {
  it("reports nothing for a page composed of components with TypeScript scripts", async () => {
    const result = await audit(project(clean));
    expect(result.findings).toEqual([]);
    expect(result.stats.pages).toBe(2);
    expect(result.stats.components).toBe(6);
    expect(result.stats.tsScripts).toBe(1);
    expect(result.stats.jsScripts).toBe(0);
  });

  it("flags a page longer than the limit with the line count and a way to split it", async () => {
    const paragraphs = Array.from(
      { length: 90 },
      (_, i) => `      <p>Paragraph ${i} about the frother.</p>`,
    ).join("\n");
    const root = project({
      ...layout,
      "src/pages/index.html": page(paragraphs),
    });
    const { findings } = await audit(root);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "oversized-page",
      level: "warn",
      file: "src/pages/index.html",
      line: 1,
    });
    expect(findings[0].message).toMatch(/\d+ lines of markup \(limit 80\)/);
    expect(findings[0].suggestion).toMatch(/content\/.*\.md/);

    const raised = await audit(root, { maxPageLines: 200 });
    expect(raised.findings).toEqual([]);
  });

  it("flags an oversized component and points at slots, child components, and companion files", async () => {
    const rows = Array.from(
      { length: 130 },
      (_, i) => `  <span class="cell">Cell ${i}</span>`,
    ).join("\n");
    const root = project({
      ...clean,
      "src/components/spec-sheet/spec-sheet.html": `<div class="sheet">\n${rows}\n</div>\n`,
      "src/pages/specs.html": page("      <spec-sheet />"),
    });
    const { findings } = await audit(root);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "oversized-component",
      file: "src/components/spec-sheet/spec-sheet.html",
      line: 1,
    });
    expect(findings[0].message).toMatch(/limit 120/);
  });

  it("flags an inline section with a nameable job on its own line and suggests a tag name", async () => {
    const root = project({
      ...clean,
      "src/pages/pricing.html": page(`      <h1>Pricing</h1>
      <section class="plans" aria-labelledby="plans-title">
        <h2 id="plans-title">Plans</h2>
        <div class="plan">
          <h3>Home</h3>
          <p>One frother.</p>
          <p>$49</p>
        </div>
        <div class="plan-pro">
          <h3>Cafe</h3>
          <p>Three frothers and a stand.</p>
          <p>$129</p>
        </div>
        <p class="note">Prices include shipping.</p>
      </section>`),
    });
    const { findings } = await audit(root);
    expect(rules(findings)).toEqual(["inline-section"]);
    expect(findings[0]).toMatchObject({
      file: "src/pages/pricing.html",
      line: 10,
      level: "warn",
    });
    expect(findings[0].message).toMatch(/<section class="plans">/);
    expect(findings[0].suggestion).toContain("<plans-section />");
  });

  it("leaves short sections, <main>, and unnamed wrappers alone", async () => {
    const root = project({
      ...clean,
      "src/pages/faq.html": page(`      <section>
        <h2>Short</h2>
        <p>Two lines is not a component.</p>
      </section>`),
    });
    expect((await audit(root)).findings).toEqual([]);
  });

  it("flags the same block pasted several times, with every location, and not its children again", async () => {
    const card = (title: string) => `      <article class="review">
        <h2>${title}</h2>
        <p class="stars">5 stars</p>
        <p class="quote">Great foam.</p>
      </article>`;
    const root = project({
      ...clean,
      "src/pages/reviews.html": page(
        [card("Ana"), card("Ben"), card("Cy")].join("\n"),
      ),
      "src/pages/press.html": page(card("Daily Brew")),
    });
    const { findings } = await audit(root);
    expect(rules(findings)).toEqual(["repeated-block"]);
    expect(findings[0]).toMatchObject({
      file: "src/pages/press.html",
      line: 9,
    });
    expect(findings[0].message).toMatch(/4 times in 2 files/);
    expect(findings[0].message).toMatch(/src\/pages\/reviews\.html:9/);
    expect(findings[0].suggestion).toContain("<review-card");
    expect(findings[0].suggestion).toContain("data-bascik-prop-");
  });

  // Found in a real-site evaluation: four sections each hand-wrote the same eyebrow, heading, and intro, with a
  // modifier class on one and a link inside another, so the exact-structure check never matched.
  it("flags the same heading group hand-written in three or more files despite modifier classes and inline links", async () => {
    const head = (cls: string, extra = "") => `<section class="block">
  <div${cls}>
    <p class="eyebrow">Label</p>
    <h2>Heading</h2>
    <p>Intro text${extra}.</p>
  </div>
</section>
`;
    const root = project({
      ...clean,
      "src/components/feature-grid/feature-grid.html": head(
        ' class="section-head centered"',
      ),
      "src/components/how-it-works/how-it-works.html": head(""),
      "src/components/faq-section/faq-section.html": head(
        "",
        ' <a href="mailto:hi@example.com">Email us</a>',
      ),
      "src/pages/features.html": page(
        "      <feature-grid />\n      <how-it-works />\n      <faq-section />",
      ),
    });
    const { findings } = await audit(root);
    expect(rules(findings)).toEqual(["repeated-pattern"]);
    expect(findings[0]).toMatchObject({
      file: "src/components/faq-section/faq-section.html",
      line: 2,
    });
    expect(findings[0].message).toMatch(/3 files/);
    expect(findings[0].message).toContain(
      "src/components/how-it-works/how-it-works.html:2",
    );
    expect(findings[0].suggestion).toContain("<section-head");
    expect(findings[0].suggestion).toContain("data-bascik-prop-");
  });

  it("leaves a heading group that appears in only two files alone (a 404 and a home page may both open with h1 and p)", async () => {
    const root = project({
      ...clean,
      "src/pages/404.html": page(
        "      <section>\n        <h1>Not found</h1>\n        <p>Gone.</p>\n        <p><a href='/'>Home</a></p>\n      </section>",
      ),
      "src/pages/thanks.html": page(
        "      <section>\n        <h1>Thanks</h1>\n        <p>Sent.</p>\n        <p>Back soon.</p>\n      </section>",
      ),
    });
    expect((await audit(root)).findings).toEqual([]);
  });

  // Found in a real-site evaluation: a bakery's street address was typed into three components.
  it("flags the same fact typed into several files, with every location", async () => {
    const address = "214 Larkspur Avenue, Millbrook, OR 97000";
    const root = project({
      ...clean,
      "src/components/visit-info/visit-info.html": `<section class="visit">\n  <h2>Visit</h2>\n  <address>${address}</address>\n  <p>Park on the side street.</p>\n  <a href="/map">Map</a>\n</section>\n`,
      "src/components/hours-section/hours-section.html": `<section class="hours">\n  <h2>Hours</h2>\n  <p>Daily 7 to 3</p>\n  <p class="where">${address}</p>\n</section>\n`,
      "src/pages/visit.html": page(
        "      <visit-info />\n      <hours-section />",
      ),
    });
    const { findings } = await audit(root);
    expect(rules(findings)).toEqual(["repeated-text"]);
    expect(findings[0]).toMatchObject({
      file: "src/components/hours-section/hours-section.html",
      line: 4,
    });
    expect(findings[0].message).toContain(address);
    expect(findings[0].message).toContain(
      "src/components/visit-info/visit-info.html:3",
    );
    expect(findings[0].suggestion).toMatch(/one place/);
  });

  it("ignores short repeated text, text in the head, and text repeated inside one file", async () => {
    const root = project({
      ...clean,
      "src/components/plan-a/plan-a.html": `<article class="a">\n  <a href="/buy">Choose plan</a>\n  <p>Billed monthly, cancel any time.</p>\n  <p>Billed monthly, cancel any time.</p>\n</article>\n`,
      "src/components/plan-b/plan-b.html": `<article class="b">\n  <a href="/buy">Choose plan</a>\n</article>\n`,
      "src/pages/plans.html": page(
        "      <plan-a />\n      <plan-b />",
        "    <title>Milk frother plans and prices</title>\n",
      ),
      "src/pages/prices.html": page(
        "      <plan-a />\n      <plan-b />",
        "    <title>Milk frother plans and prices</title>\n",
      ),
    });
    expect((await audit(root)).findings).toEqual([]);
  });

  // Found in a real-site evaluation: every page passed the same brand name to the header and the footer.
  it("flags a prop that every use passes with the same value", async () => {
    const pageWith = (title: string) =>
      page(
        `      <page-title data-bascik-prop-text="${title}" data-bascik-prop-brand="Mara Lindqvist" />`,
      );
    const root = project({
      ...clean,
      "src/components/page-title/page-title.html": `<header class="page-title">\n  <p class="brand" data-bascik-prop-brand>My Site</p>\n  <h1 data-bascik-prop-text></h1>\n</header>\n`,
      "src/pages/work.html": pageWith("Work"),
      "src/pages/team.html": pageWith("Team"),
      "src/pages/press.html": pageWith("Press"),
    });
    const { findings } = await audit(root);
    expect(rules(findings)).toEqual(["constant-prop"]);
    expect(findings[0]).toMatchObject({
      file: "src/components/page-title/page-title.html",
    });
    expect(findings[0].message).toContain("brand");
    expect(findings[0].message).toContain('"Mara Lindqvist"');
    expect(findings[0].message).toMatch(/all 3 uses/);
    expect(findings[0].suggestion).toContain("Mara Lindqvist");
  });

  it("does not flag a prop whose value differs, or one used fewer than three times", async () => {
    const root = project({
      ...clean,
      "src/components/page-title/page-title.html": `<header class="page-title">\n  <p class="brand" data-bascik-prop-brand>My Site</p>\n  <h1 data-bascik-prop-text></h1>\n</header>\n`,
      "src/pages/work.html": page(
        `      <page-title data-bascik-prop-text="Work" data-bascik-prop-brand="Mara" />`,
      ),
      "src/pages/team.html": page(
        `      <page-title data-bascik-prop-text="Team" data-bascik-prop-brand="Mara" />`,
      ),
    });
    expect((await audit(root)).findings).toEqual([]);
  });

  it("flags a tiny component used once and suggests inlining it into the one place that uses it", async () => {
    const root = project({
      ...clean,
      "src/components/hero-title/hero-title.html": `<h1 data-bascik-prop-text></h1>\n`,
      "src/pages/story.html": page(
        `      <hero-title data-bascik-prop-text="Our story" />\n      <p>It started with bad foam.</p>`,
      ),
    });
    const { findings } = await audit(root);
    expect(rules(findings)).toEqual(["tiny-component"]);
    expect(findings[0]).toMatchObject({
      file: "src/components/hero-title/hero-title.html",
      line: 1,
    });
    expect(findings[0].message).toContain("src/pages/story.html:9");
    expect(findings[0].suggestion).toMatch(/inline/i);
  });

  it("keeps tiny components that are reused, own a script, or compose other components", async () => {
    const root = project({
      ...clean,
      "src/components/price-tag/price-tag.html": `<span class="price" data-bascik-prop-amount></span>\n`,
      "src/components/live-clock/live-clock.html": `<time id="t"></time>\n<script type="text/typescript">\n  const t = document.getElementById("t") as HTMLTimeElement;\n  t.textContent = new Date().toISOString();\n</script>\n`,
      "src/components/deal-row/deal-row.html": `<div class="deals"><price-tag data-bascik-prop-amount="$9" /></div>\n`,
      "src/pages/shop.html": page(
        `      <price-tag data-bascik-prop-amount="$49" />\n      <price-tag data-bascik-prop-amount="$129" />\n      <live-clock />\n      <deal-row />`,
      ),
    });
    expect((await audit(root)).findings).toEqual([]);
  });

  it("counts a component printed by a build helper as a use", async () => {
    const root = project({
      ...clean,
      "src/components/post-link/post-link.html": `<a class="post" data-bascik-attr-href="href" data-bascik-prop-title></a>\n`,
      "src/lib/posts.ts": `export const links = (slugs: string[]): string => slugs.map((s) => \`<post-link data-bascik-prop-href="/\${s}" />\`).join("");\n`,
      "src/pages/blog.html": page(
        `      <post-link data-bascik-prop-href="/a" data-bascik-prop-title="A" />`,
      ),
    });
    expect(rules((await audit(root)).findings)).toEqual([]);
  });

  it("flags a prop a component only forwards to a child, naming the whole chain", async () => {
    const root = project({
      ...clean,
      "src/components/product-panel/product-panel.html": `<section class="panel">
  <h2>Product</h2>
  <product-body data-bascik-attr-data-bascik-prop-price="price" />
</section>
`,
      "src/components/product-body/product-body.html": `<div class="body">
  <p>Ships in a day.</p>
  <price-line data-bascik-attr-data-bascik-prop-amount="price" />
</div>
`,
      "src/components/price-line/price-line.html": `<p class="line">Price: <span data-bascik-prop-amount></span></p>\n<p class="line">Tax included.</p>\n`,
      "src/pages/product.html": page(
        `      <product-panel data-bascik-prop-price="$49" />\n      <product-panel data-bascik-prop-price="$129" />\n      <product-body data-bascik-prop-price="$9" />\n      <price-line data-bascik-prop-amount="$1" />`,
      ),
    });
    const { findings } = await audit(root);
    expect(rules(findings)).toEqual(["prop-drilling", "prop-drilling"]);
    const [body, panel] = findings;
    expect(panel).toMatchObject({
      file: "src/components/product-panel/product-panel.html",
      line: 3,
    });
    expect(panel.message).toContain(
      "<product-panel> -> <product-body> -> <price-line>",
    );
    expect(panel.suggestion).toMatch(/slot/);
    expect(body.file).toBe("src/components/product-body/product-body.html");
  });

  it("does not flag a prop the component renders itself and also hands to a child", async () => {
    const root = project({
      ...clean,
      "src/components/plan-box/plan-box.html": `<div class="box">
  <h2 data-bascik-prop-name></h2>
  <plan-price data-bascik-attr-data-bascik-prop-label="name" />
</div>
`,
      "src/components/plan-price/plan-price.html": `<p class="price"><span data-bascik-prop-label></span> costs more.</p>\n<p>Monthly.</p>\n`,
      "src/pages/plans.html": page(
        `      <plan-box data-bascik-prop-name="Home" />\n      <plan-box data-bascik-prop-name="Cafe" />\n      <plan-price data-bascik-prop-label="Solo" />`,
      ),
    });
    expect((await audit(root)).findings).toEqual([]);
  });

  it("flags browser JavaScript and .js helpers where TypeScript is expected, and stays quiet with allowJs", async () => {
    const root = project({
      ...clean,
      "src/components/like-button/like-button.html": `<button id="btn" type="button">Like</button>
<script>
  const btn = document.getElementById("btn");
  btn.addEventListener("click", () => btn.classList.toggle("on"));
</script>
`,
      "src/components/old-widget/old-widget.html": `<div id="w">Old</div>\n<script src="old-widget.js"></script>\n`,
      "src/components/old-widget/old-widget.js": `document.getElementById("w").hidden = false;\n`,
      "src/lib/format.mjs": `export const format = (n) => String(n);\n`,
      "src/pages/likes.html": page(
        `      <like-button />\n      <like-button />\n      <old-widget />\n      <script type="application/ld+json">{"@type":"WebPage"}</script>\n      <script data-bascik-build>\n        export default () => "<p>built</p>";\n      </script>\n      <script type="text/typescript">\n        const n: number = 1;\n      </script>\n      <script>\n        console.log("page");\n      </script>\n      <script src="https://cdn.example.com/lib.js"></script>`,
      ),
    });
    const { findings, stats } = await audit(root);
    const js = findings.filter((f) => f.rule === "js-not-ts");
    expect(js.map((f) => `${f.file}:${f.line}`).sort()).toEqual([
      "src/components/like-button/like-button.html:2",
      "src/components/old-widget/old-widget.html:2",
      "src/lib/format.mjs:1",
      "src/pages/likes.html:19",
    ]);
    const like = js.find((f) => f.file.includes("like-button"))!;
    expect(like.suggestion).toContain('type="text/typescript"');
    expect(like.suggestion).toContain("like-button.ts");
    const pageScript = js.find((f) => f.file.includes("likes.html"))!;
    expect(pageScript.suggestion).toContain('type="text/typescript"');
    expect(js.find((f) => f.file.includes("old-widget"))!.suggestion).toContain(
      "old-widget.ts",
    );
    expect(js.find((f) => f.file.endsWith(".mjs"))!.suggestion).toContain(
      "format.ts",
    );
    expect(stats.jsScripts).toBe(3);
    expect(stats.tsScripts).toBe(2);

    const allowed = await audit(root, { allowJs: true });
    expect(allowed.findings.filter((f) => f.rule === "js-not-ts")).toEqual([]);
  });

  it("flags bascik.config.js and an inline module script with the TypeScript way to write each", async () => {
    const root = project({
      ...clean,
      "bascik.config.js": "export default {};\n",
      "src/components/confetti-button/confetti-button.html": `<button id="go" type="button">Party</button>
<script type="module">
  import { celebrate } from "/assets/js/confetti-bundle.mjs";
  document.getElementById("go").addEventListener("click", celebrate);
</script>
`,
      "src/pages/party.html": page("      <confetti-button />"),
    });
    const { findings } = await audit(root);
    const js = findings.filter((f) => f.rule === "js-not-ts");
    expect(js.map((f) => f.file).sort()).toEqual([
      "bascik.config.js",
      "src/components/confetti-button/confetti-button.html",
    ]);
    expect(js.find((f) => f.file === "bascik.config.js")!.suggestion).toContain(
      "bascik.config.ts",
    );
    expect(js.find((f) => f.file.includes("confetti"))!.suggestion).toContain(
      '<script type="module" src="confetti-button.ts">',
    );
  });

  it("flags a page's inline JavaScript module and warns that a relative import in its .ts file fails the build", async () => {
    const root = project({
      ...clean,
      "src/pages/tool.html": page(`      <script type="module">
        import { start } from "./util.js";
        start();
      </script>`),
    });
    const { findings } = await audit(root);
    const js = findings.filter((f) => f.rule === "js-not-ts");
    expect(js).toHaveLength(1);
    expect(js[0]).toMatchObject({ file: "src/pages/tool.html", line: 9 });
    expect(js[0].suggestion).toContain('<script type="module" src="name.ts">');
    expect(js[0].suggestion).toMatch(/relative.*import fails the build/);
    expect(js[0].suggestion).toMatch(/esbuild/);
  });

  it('accepts a page <script src="x.ts">, which Bascik compiles and inlines, and counts it as TypeScript', async () => {
    const root = project({
      ...clean,
      "src/pages/app.ts": `const n: number = 1;\n`,
      "src/pages/tool.html": page(
        `      <script src="app.ts"></script>\n      <script type="module" src="app.ts" defer></script>`,
      ),
    });
    const before = (await audit(project(clean))).stats;
    for (const allowJs of [false, true]) {
      const { findings, stats } = await audit(root, { allowJs });
      expect(findings).toEqual([]);
      expect(stats.tsScripts).toBe(before.tsScripts + 2);
      expect(stats.jsScripts).toBe(before.jsScripts);
    }
  });

  it('misuse: flags a classic page <script src="x.ts" defer> or async, which the build refuses, even with allowJs', async () => {
    const root = project({
      ...clean,
      "src/pages/app.ts": `const n: number = 1;\n`,
      "src/pages/tool.html": page(
        `      <script src="app.ts" defer></script>\n      <script src="app.ts" async></script>`,
      ),
    });
    for (const allowJs of [false, true]) {
      const { findings } = await audit(root, { allowJs });
      expect(findings).toHaveLength(2);
      expect(findings[0]).toMatchObject({
        rule: "js-not-ts",
        file: "src/pages/tool.html",
        line: 9,
      });
      expect(findings[1]).toMatchObject({ line: 10 });
      expect(findings[0].message).toMatch(/defer/);
      expect(findings[1].message).toMatch(/async/);
      expect(findings[0].message).toMatch(/fails the build/);
      expect(findings[0].suggestion).toMatch(/type="module"/);
    }
  });

  it("reads directory.pages and directory.components from the config", async () => {
    const root = project({
      "bascik.config.ts": `export default { directory: { pages: "site/pages", components: ["site/parts"] } };\n`,
      "site/parts/site-head/site-head.html":
        layout["src/components/site-head/site-head.html"],
      "site/parts/site-header/site-header.html":
        layout["src/components/site-header/site-header.html"],
      "site/parts/site-footer/site-footer.html":
        layout["src/components/site-footer/site-footer.html"],
      "site/parts/x-y/x-y.html": `<b>x</b>\n`,
      "site/pages/index.html": page("      <x-y />"),
    });
    const { findings, stats } = await audit(root);
    expect(stats.pages).toBe(1);
    expect(rules(findings)).toEqual(["tiny-component"]);
    expect(findings[0].file).toBe("site/parts/x-y/x-y.html");
  });
});

describe("audit-components: build-once and once-reads-page", () => {
  const footer = (script: string) => `<footer data-testid="site-footer">
  <p>
    &copy;
    ${script}
  </p>
</footer>
`;
  const withFooter = (script: string, extra: Record<string, string> = {}) =>
    project({
      ...clean,
      "src/components/site-footer/site-footer.html": footer(script),
      ...extra,
    });

  it("flags a component's data-bascik-build script that reads no page context, at its file:line", async () => {
    const root = withFooter(`<script data-bascik-build>
      export default () => String(new Date().getFullYear());
    </script>`);
    const { findings } = await audit(root);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "build-once",
      level: "warn",
      file: "src/components/site-footer/site-footer.html",
      line: 4,
    });
    expect(findings[0].message).toMatch(
      /<site-footer> reads no page context \(BASCIK_PAGE_PATH, BASCIK_PAGE_FILE, BASCIK_ROUTE\)/,
    );
    expect(findings[0].suggestion).toMatch(
      /Use <script data-bascik-build-once>/,
    );
  });

  it("keeps data-bascik-build when the script, or a local module it imports at any depth, reads page context", async () => {
    for (const [script, extra] of [
      [
        `<script data-bascik-build>export default () => process.env.BASCIK_PAGE_PATH ?? "";</script>`,
        {},
      ],
      [
        `<script data-bascik-build>import { trail } from "./trail.ts"; export default () => trail();</script>`,
        {
          "src/components/site-footer/trail.ts": `import { here } from "./here.ts";\nexport const trail = (): string => here();\n`,
          "src/components/site-footer/here.ts": `export const here = (): string => process.env.BASCIK_ROUTE ?? "";\n`,
        },
      ],
      [
        `<script data-bascik-build src="./year.ts"></script>`,
        {
          "src/components/site-footer/year.ts": `export default (): string => process.env.BASCIK_PAGE_FILE ?? "";\n`,
        },
      ],
    ] as const) {
      const { findings } = await audit(withFooter(script, extra));
      expect(rules(findings), script).toEqual([]);
    }
  });

  it("follows a src= file: one that reads no page context is flagged at the tag's line", async () => {
    const root = withFooter(
      `<script data-bascik-build src="./year.ts"></script>`,
      {
        "src/components/site-footer/year.ts": `export default (): string => String(new Date().getFullYear());\n`,
      },
    );
    const { findings } = await audit(root);
    expect(rules(findings)).toEqual(["build-once"]);
    expect(findings[0].line).toBe(4);
  });

  it("misuse: stays quiet when an import or src= cannot be read, leaving the missing file to the build", async () => {
    for (const script of [
      `<script data-bascik-build>import { x } from "./gone.ts"; export default () => x;</script>`,
      `<script data-bascik-build src="./gone.ts"></script>`,
    ]) {
      expect(rules((await audit(withFooter(script))).findings)).toEqual([]);
    }
  });

  it("leaves a page's data-bascik-build alone (a page runs it once anyway), and a script in a comment", async () => {
    const root = withFooter(
      `<!-- <script data-bascik-build>export default () => "x";</script> -->`,
      {
        "src/pages/year.html": page(
          `      <script data-bascik-build>export default () => String(new Date().getFullYear());</script>`,
        ),
      },
    );
    expect(rules((await audit(root)).findings)).toEqual([]);
  });

  it("misuse: flags a data-bascik-build-once script that reads page context, naming the variable and the module", async () => {
    const root = withFooter(
      `<script data-bascik-build-once>import { hero } from "@/components/site-footer/hero.ts"; export default () => hero();</script>`,
      {
        "src/components/site-footer/hero.ts": `export const hero = (): string => \`<link rel="preload" href="\${process.env.BASCIK_PAGE_PATH}.webp">\`;\n`,
        "src/pages/post.html": page(
          `      <script data-bascik-build-once>export default () => process.env.BASCIK_ROUTE ?? "";</script>`,
        ),
      },
    );
    const { findings } = await audit(root);
    expect(rules(findings)).toEqual(["once-reads-page", "once-reads-page"]);
    expect(findings[0].file).toBe(
      "src/components/site-footer/site-footer.html",
    );
    expect(findings[0].message).toMatch(
      /reads BASCIK_PAGE_PATH \(in src\/components\/site-footer\/hero\.ts\), which is empty there/,
    );
    // The script may not use the export that reads the page, so the advice covers that too.
    expect(findings[0].suggestion).toMatch(
      /move that part to a file of its own/,
    );
    expect(findings[1].suggestion).not.toMatch(/a file of its own/);
    expect(findings[1].file).toBe("src/pages/post.html");
    expect(findings[1].message).toMatch(/this page reads BASCIK_ROUTE/);
    expect(findings[1].suggestion).toMatch(/Use <script data-bascik-build>/);
  });

  it("resolves @/ from scripts.importRoot in the config", async () => {
    const root = withFooter(
      `<script data-bascik-build>import { here } from "@/here.ts"; export default () => here();</script>`,
      {
        "bascik.config.ts": `export default { scripts: { importRoot: "shared" } };\n`,
        "shared/here.ts": `export const here = (): string => process.env.BASCIK_PAGE_PATH ?? "";\n`,
      },
    );
    expect(rules((await audit(root)).findings)).toEqual([]);
  });

  it("the CLI prints the build-once finding with file:line and exits 1", () => {
    const root = withFooter(`<script data-bascik-build>
      export default () => "same everywhere";
    </script>`);
    const run = spawnSync(process.execPath, [script, "--root", root], {
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(
      /warn {2}build-once {2}src\/components\/site-footer\/site-footer\.html:4 /,
    );
    expect(run.stdout).toMatch(/-> Use <script data-bascik-build-once>/);
  });
});

describe("audit-components: semantic HTML", () => {
  const only = (findings: Finding[], rule: string) =>
    findings.filter((f) => f.rule === rule);

  it("reports no semantic findings for the clean project, whose roots, headings, labels, and main are all right", async () => {
    const { findings } = await audit(project(clean));
    expect(findings).toEqual([]);
  });

  it("flags a div or span with onclick, or with role=button, at its file:line and names <button>", async () => {
    const root = project({
      ...clean,
      "src/components/like-toggle/like-toggle.html": `<div class="like" onclick="this.classList.toggle('on')" data-testid="like-toggle">Like</div>
<span class="more" role="button" tabindex="0">More</span>
`,
      "src/pages/likes.html": page(
        `      <h1>Likes</h1>\n      <like-toggle />\n      <like-toggle />`,
      ),
    });
    const found = only((await audit(root)).findings, "clickable-element");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/like-toggle/like-toggle.html:1",
      "src/components/like-toggle/like-toggle.html:2",
    ]);
    expect(found[0]).toMatchObject({ level: "warn" });
    expect(found[0].message).toMatch(/<div class="like">.*onclick/);
    expect(found[1].message).toMatch(/role="button"/);
    for (const f of found)
      expect(f.suggestion).toContain('<button type="button">');
  });

  it("says what role=button and role=link really give: announced, but the keyboard handling is hand-written", async () => {
    const root = project({
      ...clean,
      "src/components/tab-strip/tab-strip.html": `<div class="tabs" data-testid="tab-strip">
  <span class="tab" role="button" tabindex="0" id="t">Tab</span>
  <span class="tab" role="button">Other</span>
  <div class="go" role="link" tabindex="0">Go</div>
</div>
`,
      "src/pages/tabs.html": page(
        `      <h1>Tabs</h1>\n      <tab-strip />\n      <tab-strip />`,
      ),
    });
    const found = only((await audit(root)).findings, "clickable-element");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/tab-strip/tab-strip.html:2",
      "src/components/tab-strip/tab-strip.html:3",
      "src/components/tab-strip/tab-strip.html:4",
    ]);
    for (const f of found) {
      // A role does make a screen reader announce it, and tabindex makes it reachable: the old message said otherwise.
      expect(f.message).not.toMatch(/keyboard cannot reach|does not announce/);
      expect(f.message).toMatch(/is announced as a (button|link)/);
    }
    expect(found[0].message).toMatch(/Enter and Space/);
    expect(found[0].message).not.toMatch(/tabindex/);
    expect(found[1].message).toMatch(/tabindex/);
    expect(found[0].suggestion).toContain('<button type="button">');
    expect(found[2].message).toMatch(/role="link"/);
    expect(found[2].message).not.toMatch(/tabindex/);
    expect(found[2].suggestion).toContain("<a href");
  });

  it("flags an <a> or <area> with no href that gets a click handler, since it is plain text to a keyboard", async () => {
    const root = project({
      ...clean,
      "src/components/more-link/more-link.html": `<p class="more-wrap" data-testid="more-link">
  <a class="more" onclick="toggle()">More</a>
  <a class="next" href="/next" onclick="track()">Next</a>
  <a class="prop" data-bascik-attr-href="url" onclick="track()">Prop</a>
  <a class="opener" id="opener">Open</a>
</p>
<map name="m"><area shape="rect" coords="0,0,10,10" alt="Spot" onclick="pick()" /></map>
<script type="text/typescript">
  const opener = document.getElementById("opener") as HTMLAnchorElement;
  opener.addEventListener("click", () => {
    document.title = "Opened";
  });
</script>
`,
      "src/pages/more.html": page(
        `      <h1>More</h1>\n      <more-link data-bascik-prop-url="/x" />\n      <more-link data-bascik-prop-url="/y" />`,
      ),
    });
    const found = only((await audit(root)).findings, "clickable-element");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/more-link/more-link.html:2",
      "src/components/more-link/more-link.html:5",
      "src/components/more-link/more-link.html:7",
    ]);
    expect(found[0].message).toMatch(/<a class="more">.*no href/);
    expect(found[0].suggestion).toContain('<button type="button">');
    expect(found[0].suggestion).toMatch(/href/);
  });

  it("flags a click listener on a div found by id, in an inline script and in a companion .ts file", async () => {
    const root = project({
      ...clean,
      "src/components/menu-card/menu-card.html": `<article class="card" data-testid="menu-card">
  <h2>Menu</h2>
  <div class="opener" id="opener">Open</div>
  <div class="panel" id="panel" hidden>Items</div>
</article>
<script type="text/typescript">
  const opener = document.getElementById("opener") as HTMLElement;
  opener.addEventListener("click", () => {
    (document.getElementById("panel") as HTMLElement).hidden = false;
  });
</script>
`,
      "src/components/tip-card/tip-card.html": `<article class="card" data-testid="tip-card">
  <h2>Tip</h2>
  <span class="close" id="close">x</span>
</article>
<script src="tip-card.ts"></script>
`,
      "src/components/tip-card/tip-card.ts": `document.getElementById("close")!.onclick = () => {};
`,
      "src/pages/menu.html": page(
        `      <h1>Menu</h1>\n      <menu-card />\n      <tip-card />`,
      ),
    });
    const found = only((await audit(root)).findings, "clickable-element");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/menu-card/menu-card.html:3",
      "src/components/tip-card/tip-card.html:3",
    ]);
    expect(found[0].message).toMatch(/click listener/);
  });

  it("leaves click listeners on buttons, links, and summary alone, and delegation that reads the event target", async () => {
    const root = project({
      ...clean,
      "src/components/todo-card/todo-card.html": `<article class="card" data-testid="todo-card">
  <h2>Todo</h2>
  <button type="button" id="add">Add</button>
  <ul class="items" id="items"></ul>
</article>
<script type="text/typescript">
  const add = document.getElementById("add") as HTMLButtonElement;
  add.addEventListener("click", () => {});
  const items = document.getElementById("items") as HTMLUListElement;
  items.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest("button");
    if (button) button.remove();
  });
</script>
`,
      "src/pages/todo.html": page(`      <h1>Todo</h1>\n      <todo-card />`),
    });
    expect(only((await audit(root)).findings, "clickable-element")).toEqual([]);
  });

  it("leaves a popover container, a click-to-dismiss backdrop, and a container of links or buttons alone", async () => {
    const root = project({
      ...clean,
      "src/components/menu-popover/menu-popover.html": `<div class="wrap" data-testid="menu-popover">
  <button type="button" popovertarget="menu">Menu</button>
  <div id="menu" popover class="menu">
    <a href="/a">A</a>
    <a href="/b">B</a>
  </div>
  <div id="backdrop" class="backdrop" hidden></div>
  <div id="sheet" class="sheet" hidden></div>
  <ul id="links" class="links">
    <li><a href="/c">C</a></li>
  </ul>
</div>
<script type="text/typescript">
  const menu = document.getElementById("menu") as HTMLElement;
  menu.addEventListener("click", () => menu.hidePopover());
  const backdrop = document.getElementById("backdrop") as HTMLElement;
  backdrop.addEventListener("click", () => {
    backdrop.hidden = true;
  });
  const sheet = document.getElementById("sheet") as HTMLElement;
  sheet.addEventListener("click", function () {
    sheet.classList.remove("open");
    sheet.hidden = true;
  });
  const links = document.getElementById("links") as HTMLElement;
  links.addEventListener("click", () => {
    document.body.dataset.navigating = "true";
  });
</script>
`,
      "src/pages/menu.html": page(
        `      <h1>Menu</h1>\n      <menu-popover />\n      <menu-popover />`,
      ),
    });
    expect(only((await audit(root)).findings, "clickable-element")).toEqual([]);
  });

  it("misuse: still flags a hidden-looking div whose click handler does more than hide it", async () => {
    const root = project({
      ...clean,
      "src/components/promo-banner/promo-banner.html": `<div class="promo" data-testid="promo-banner">
  <div id="deal" class="deal">Half price today</div>
</div>
<script type="text/typescript">
  const deal = document.getElementById("deal") as HTMLElement;
  deal.addEventListener("click", () => {
    deal.hidden = true;
    location.assign("/shop");
  });
</script>
`,
      "src/pages/promo.html": page(
        `      <h1>Promo</h1>\n      <promo-banner />\n      <promo-banner />`,
      ),
    });
    const found = only((await audit(root)).findings, "clickable-element");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/promo-banner/promo-banner.html:2",
    ]);
  });

  it("flags a generic div root where the component's job has its own element, and the wrapper around one", async () => {
    const root = project({
      ...clean,
      "src/components/main-nav/main-nav.html": `<div class="nav" data-testid="main-nav">
  <a href="/">Home</a>
  <a href="/shop">Shop</a>
</div>
`,
      "src/components/page-footer/page-footer.html": `<div class="outer">
  <footer data-testid="page-footer"><p>Bye</p></footer>
</div>
`,
      "src/components/customer-review/customer-review.html": `<div class="card"><h2 data-bascik-prop-title></h2></div>\n`,
      // A card is not always an article (WHATWG: article is a self-contained, independently distributable composition):
      // a stat card or feature card is fine as a <div>, so *-card is not flagged on its name alone.
      "src/components/product-card/product-card.html": `<div class="card"><h2 data-bascik-prop-title></h2></div>\n`,
      "src/components/plans-section/plans-section.html": `<div class="plans"><h2>Plans</h2><p>Pick one.</p></div>\n`,
      "src/components/trust-section/trust-section.html": `<div class="logos"><img src="/a.png" alt="A" /><img src="/b.png" alt="B" /></div>\n`,
      "src/pages/shop.html": page(`      <h1>Shop</h1>
      <main-nav />
      <customer-review data-bascik-prop-title="Ana" />
      <customer-review data-bascik-prop-title="Ben" />
      <product-card data-bascik-prop-title="Frother" />
      <product-card data-bascik-prop-title="Jug" />
      <plans-section />
      <trust-section />
      <page-footer />`),
    });
    const found = only((await audit(root)).findings, "generic-root");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/customer-review/customer-review.html:1",
      "src/components/main-nav/main-nav.html:1",
      "src/components/page-footer/page-footer.html:1",
      "src/components/plans-section/plans-section.html:1",
    ]);
    const byFile = Object.fromEntries(found.map((f) => [f.file, f]));
    expect(
      byFile["src/components/main-nav/main-nav.html"].suggestion,
    ).toContain("<nav");
    expect(
      byFile["src/components/page-footer/page-footer.html"].suggestion,
    ).toMatch(/Make the <footer> inside it the root/);
    expect(
      byFile["src/components/customer-review/customer-review.html"].suggestion,
    ).toContain("<article");
    expect(
      byFile["src/components/plans-section/plans-section.html"].suggestion,
    ).toContain("<section");
  });

  it("follows headings through components and slots, and flags a skipped level in the page's output", async () => {
    const root = project({
      ...clean,
      "src/components/fact-card/fact-card.html": `<article class="fact" data-testid="fact-card">
  <h3 data-bascik-prop-title></h3>
</article>
`,
      "src/components/info-panel/info-panel.html": `<section class="panel" data-testid="info-panel">
  <h2>Info</h2>
  <div data-bascik-slot></div>
</section>
`,
      "src/pages/facts.html": page(`      <h1>Facts</h1>
      <fact-card data-bascik-prop-title="Quiet" />`),
      "src/pages/info.html": page(`      <h1>Info</h1>
      <info-panel>
        <fact-card data-bascik-prop-title="Fast" />
      </info-panel>`),
    });
    const found = only((await audit(root)).findings, "skipped-heading");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: "src/pages/facts.html", line: 10 });
    expect(found[0].message).toContain(
      "src/components/fact-card/fact-card.html:2",
    );
    expect(found[0].message).toMatch(/<h3>.*after.*<h1>/);
    expect(found[0].suggestion).toMatch(/<h2>/);
  });

  it("follows a named slot a component passes to a child, even when the page passes the same slot name to the parent", async () => {
    // Bascik drops a named wrapper and fills the child's slot with what is inside it; the wrapper is the outer
    // template's own content for the child, never a placeholder for the page's same-named slot.
    const root = project({
      ...clean,
      "src/components/inner-card/inner-card.html": `<article class="card" data-testid="inner-card">
  <header data-bascik-slot="title"></header>
</article>
`,
      "src/components/outer-section/outer-section.html": `<section class="outer" data-testid="outer-section">
  <div data-bascik-slot="title"></div>
  <inner-card>
    <div data-bascik-slot="title"><h4>Inner</h4></div>
  </inner-card>
</section>
`,
      "src/components/main-shell/main-shell.html": `<div class="shell" data-testid="main-shell">
  <div data-bascik-slot="title"></div>
  <inner-card>
    <div data-bascik-slot="title"><main id="main"><h2>Body</h2></main></div>
  </inner-card>
</div>
`,
      "src/pages/nested.html": page(`      <h1>Nested</h1>
      <outer-section>
        <div data-bascik-slot="title"><h2>Outer</h2></div>
      </outer-section>`),
      "src/pages/shell.html": `<!doctype html>
<html lang="en">
  <head><site-head /></head>
  <body>
    <h1>Shell</h1>
    <main-shell>
      <div data-bascik-slot="title"><p>Lead</p></div>
    </main-shell>
  </body>
</html>
`,
    });
    const { findings } = await audit(root);
    const skipped = only(findings, "skipped-heading");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ file: "src/pages/nested.html" });
    expect(skipped[0].message).toContain(
      "src/components/outer-section/outer-section.html:4",
    );
    expect(skipped[0].message).toMatch(/<h2>.*to <h4>/);
    expect(
      only(findings, "missing-main").filter(
        (f) => f.file === "src/pages/shell.html",
      ),
    ).toEqual([]);
  });

  it("follows a component tag that carries a named slot, self-closing or paired, as it follows the wrapper form", async () => {
    // The build keeps a component tag that carries data-bascik-slot="name" and renders it in that slot, so its
    // template is part of the page: the audit used to read the tag as a wrapper and walk only its children.
    const components = {
      "src/components/deep-title/deep-title.html": `<h4 data-testid="deep-title">Dune</h4>
`,
      "src/components/book-shelf/book-shelf.html": `<section class="shelf" data-testid="book-shelf">
  <div data-bascik-slot="start"></div>
  <div data-bascik-slot></div>
</section>
`,
    };
    const shelf = (usage: string) =>
      page(`      <h1>Books</h1>
      <book-shelf>
        ${usage}
        <p>text</p>
      </book-shelf>`);
    const root = project({
      ...clean,
      ...components,
      "src/pages/self-closing.html": shelf(
        '<deep-title data-bascik-slot="start" />',
      ),
      "src/pages/paired.html": shelf(
        '<deep-title data-bascik-slot="start"></deep-title>',
      ),
      "src/pages/wrapper.html": shelf(
        '<span data-bascik-slot="start"><deep-title /></span>',
      ),
    });
    const skipped = only((await audit(root)).findings, "skipped-heading");
    expect(skipped.map((f) => f.file).sort()).toEqual([
      "src/pages/paired.html",
      "src/pages/self-closing.html",
      "src/pages/wrapper.html",
    ]);
    for (const finding of skipped) {
      expect(finding.message).toContain(
        "src/components/deep-title/deep-title.html:1",
      );
      expect(finding.message).toMatch(/<h1>.*to <h4>/);
    }
  });

  it("follows only the last fill of a named slot, as the build renders only that one", async () => {
    // A usage that fills one named slot twice renders the last fill (extractNamedSlotContent keeps the last value
    // for a name), so an <h4> in a discarded earlier fill is never on the page.
    const root = project({
      ...clean,
      "src/components/deep-title/deep-title.html": `<h4 data-testid="deep-title">Dune</h4>
`,
      "src/components/near-title/near-title.html": `<h2 data-testid="near-title">Emma</h2>
`,
      "src/components/book-shelf/book-shelf.html": `<section class="shelf" data-testid="book-shelf">
  <div data-bascik-slot="start"></div>
  <div data-bascik-slot></div>
</section>
`,
      "src/pages/tags.html": page(`      <h1>Books</h1>
      <book-shelf>
        <deep-title data-bascik-slot="start" />
        <near-title data-bascik-slot="start" />
        <p>text</p>
      </book-shelf>`),
      "src/pages/wrappers.html": page(`      <h1>Books</h1>
      <book-shelf>
        <div data-bascik-slot="start"><deep-title /></div>
        <div data-bascik-slot="start"><near-title /><h3>Persuasion</h3></div>
        <p>text</p>
      </book-shelf>`),
      "src/pages/last-skips.html": page(`      <h1>Books</h1>
      <book-shelf>
        <near-title data-bascik-slot="start" />
        <deep-title data-bascik-slot="start" />
        <p>text</p>
      </book-shelf>`),
    });
    const skipped = only((await audit(root)).findings, "skipped-heading");
    expect(skipped.map((f) => f.file)).toEqual(["src/pages/last-skips.html"]);
    expect(skipped[0].message).toMatch(/<h1>.*to <h4>/);
  });

  it("forwards the page's default slot through a named wrapper a component passes to a child", async () => {
    // A valueless marker inside a child's usage content is the outer template's own default slot, even inside a
    // named wrapper: the build fills it with the page's default content (component-expansion-core forwards it).
    const root = project({
      ...clean,
      "src/components/inner-frame/inner-frame.html": `<article class="frame" data-testid="inner-frame">
  <div data-bascik-slot="body"></div>
</article>
`,
      "src/components/outer-frame/outer-frame.html": `<section class="outer" data-testid="outer-frame">
  <inner-frame>
    <div data-bascik-slot="body"><div data-bascik-slot></div></div>
  </inner-frame>
</section>
`,
      "src/pages/forwarded-main.html": `<!doctype html>
<html lang="en">
  <head><site-head /></head>
  <body>
    <outer-frame>
      <main id="main"><h1>Forwarded</h1></main>
    </outer-frame>
  </body>
</html>
`,
      "src/pages/forwarded-heading.html": page(`      <h1>Forwarded</h1>
      <outer-frame>
        <h3>Skip</h3>
      </outer-frame>`),
    });
    const { findings } = await audit(root);
    expect(
      only(findings, "missing-main").filter(
        (f) => f.file === "src/pages/forwarded-main.html",
      ),
    ).toEqual([]);
    const skipped = only(findings, "skipped-heading").filter(
      (f) => f.file === "src/pages/forwarded-heading.html",
    );
    expect(skipped).toHaveLength(1);
    expect(skipped[0].message).toMatch(/<h1>.*to <h3>/);
  });

  it("misuse: does not guess past headings a build script prints, and skips missing-main when a script may print <main>", async () => {
    const root = project({
      ...clean,
      "src/components/note-card/note-card.html": `<article class="note" data-testid="note-card">
  <h3 data-bascik-prop-title></h3>
</article>
`,
      // The <h1> and <h2> come from Markdown rendered at build time, which the audit cannot see.
      "src/pages/guide.html": page(`      <script data-bascik-build>
        export default () => "<h1>Guide</h1><h2>Setup</h2>";
      </script>
      <note-card data-bascik-prop-title="Tip" />`),
      "src/pages/printed.html": `<!doctype html>
<html lang="en">
  <head><site-head /></head>
  <body>
    <script data-bascik-build>
      export default () => "<main><h1>Printed</h1></main>";
    </script>
  </body>
</html>
`,
    });
    const { findings } = await audit(root);
    expect(
      findings.filter((f) =>
        ["skipped-heading", "missing-main"].includes(f.rule),
      ),
    ).toEqual([]);
  });

  it("still flags a skip after a build script once the audit has seen a heading again", async () => {
    const root = project({
      ...clean,
      "src/pages/later.html": page(`      <script data-bascik-build>
        export default () => "<p>Intro</p>";
      </script>
      <h2>Seen</h2>
      <h4>Skipped</h4>`),
    });
    const found = (await audit(root)).findings.filter(
      (f) => f.rule === "skipped-heading",
    );
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/pages/later.html:13",
    ]);
  });

  it("names the job in a generic-root message with correct grammar", async () => {
    const root = project({
      ...clean,
      "src/components/news-sidebar/news-sidebar.html": `<div class="side"><p>News</p></div>\n`,
      "src/pages/news.html": page(
        `      <h1>News</h1>\n      <news-sidebar />\n      <news-sidebar />`,
      ),
    });
    const [finding] = (await audit(root)).findings.filter(
      (f) => f.rule === "generic-root",
    );
    expect(finding.message).toContain("a sidebar has its own element, <aside>");
    expect(finding.message).not.toMatch(/\ba aside\b/);
  });

  it('flags an <img> with no alt, and accepts alt="" and an alt that comes from a prop', async () => {
    const root = project({
      ...clean,
      "src/components/photo-card/photo-card.html": `<article class="photo" data-testid="photo-card">
  <h2>Photo</h2>
  <img src="/a.webp" />
  <img src="/divider.svg" alt="" />
  <img data-bascik-attr-src="image" data-bascik-attr-alt="caption" />
</article>
`,
      "src/pages/photos.html": page(
        `      <h1>Photos</h1>\n      <photo-card data-bascik-prop-image="/b.webp" data-bascik-prop-caption="Foam" />\n      <img src="/c.webp">`,
      ),
    });
    const found = only((await audit(root)).findings, "missing-alt");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/photo-card/photo-card.html:3",
      "src/pages/photos.html:11",
    ]);
    expect(found[0].suggestion).toMatch(/alt=""/);
  });

  it("flags form controls with no label, and accepts label for, a wrapping label, and aria-label", async () => {
    const root = project({
      ...clean,
      "src/components/order-form/order-form.html": `<form class="order" data-testid="order-form">
  <label for="qty">Quantity</label>
  <input id="qty" type="number" />
  <label>Note <textarea name="note"></textarea></label>
  <input type="search" aria-label="Search" />
  <input type="hidden" name="token" value="x" />
  <input type="email" placeholder="Email" />
  <select name="size"><option>Small</option></select>
  <button type="submit">Order</button>
</form>
`,
      "src/pages/order.html": page(
        `      <h1>Order</h1>\n      <order-form />`,
      ),
    });
    const found = only((await audit(root)).findings, "unlabeled-control");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/order-form/order-form.html:7",
      "src/components/order-form/order-form.html:8",
    ]);
    expect(found[0].message).toMatch(/placeholder/);
    expect(found[0].suggestion).toMatch(/<label for=/);
  });

  it("accepts a component control that every use wraps in a <label>, through a slot too, and flags it where one use is bare", async () => {
    const root = project({
      ...clean,
      "src/components/agree-checkbox/agree-checkbox.html": `<input class="box" type="checkbox" name="agree" />\n`,
      "src/components/news-checkbox/news-checkbox.html": `<input class="box" type="checkbox" name="news" />\n`,
      "src/components/terms-checkbox/terms-checkbox.html": `<input class="box" type="checkbox" name="terms" />\n`,
      "src/components/field-label/field-label.html": `<label class="field" data-testid="field-label">
  <span data-bascik-slot="text"></span>
  <div data-bascik-slot></div>
</label>
`,
      "src/pages/terms.html": page(`      <h1>Terms</h1>
      <label>I agree to the terms <agree-checkbox /></label>
      <label>Send me news <news-checkbox /></label>
      <field-label>
        <span data-bascik-slot="text">Accept</span>
        <terms-checkbox />
      </field-label>`),
      "src/pages/news.html": page(
        `      <h1>News</h1>\n      <news-checkbox />`,
      ),
    });
    const found = only((await audit(root)).findings, "unlabeled-control");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/news-checkbox/news-checkbox.html:1",
    ]);
  });

  it("flags a page with no <main>, also when a layout component would supply it, and accepts one from a component", async () => {
    const root = project({
      ...clean,
      "src/components/page-shell/page-shell.html": `<main id="main" data-testid="page-shell"><div data-bascik-slot></div></main>\n`,
      "src/pages/bare.html": `<!doctype html>
<html lang="en">
  <head><site-head /></head>
  <body>
    <site-header />
    <h1>Bare</h1>
    <site-footer />
  </body>
</html>
`,
      "src/pages/shelled.html": `<!doctype html>
<html lang="en">
  <head><site-head /></head>
  <body>
    <site-header />
    <page-shell><h1>Shelled</h1></page-shell>
    <site-footer />
  </body>
</html>
`,
      "src/pages/old.html": `<!doctype html>
<html lang="en">
  <head><meta http-equiv="refresh" content="0; url=/new" /></head>
  <body></body>
</html>
`,
    });
    const found = only((await audit(root)).findings, "missing-main");
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/pages/bare.html:4",
    ]);
    expect(found[0].suggestion).toMatch(/<main id="main">/);
  });

  it("misuse: a component that uses itself, an unclosed tag, and a missing slot never crash the heading walk", async () => {
    const root = project({
      ...clean,
      "src/components/loop-card/loop-card.html": `<article class="loop"><h2>Loop</h2><loop-card /></article>\n`,
      "src/pages/loop.html": page(
        `      <h1>Loop</h1>\n      <loop-card />\n      <section><h2>Open`,
      ),
    });
    const { findings } = await audit(root);
    expect(only(findings, "skipped-heading")).toEqual([]);
  });

  it("the CLI prints a semantic finding with file:line and a fix, and exits 1", () => {
    const root = project({
      ...clean,
      "src/pages/gallery.html": page(
        `      <h1>Gallery</h1>\n      <img src="/a.webp">`,
      ),
    });
    const run = spawnSync(process.execPath, [script, "--root", root], {
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(
      /warn {2}missing-alt {2}src\/pages\/gallery\.html:10/,
    );
    expect(run.stdout).toMatch(/-> .*alt=/);
  });
});

describe("handWrittenEscapers", () => {
  const lines = (code: string) =>
    handWrittenEscapers(code).map((e: { line: number }) => e.line);

  it("finds a character-class escaper, a replace chain, an entity map, and a replaceAll chain, once each", () => {
    expect(
      lines(`const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) => ENTITIES[ch]);`),
    ).toEqual([1]);
    expect(
      lines(`export function esc2(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}`),
    ).toEqual([1]);
    expect(
      lines(`const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
};
const escapeHtml = (value: string): string =>
  value.replace(/[&<>]/g, (ch) => ENTITIES[ch]);`),
    ).toEqual([1]);
    expect(
      lines(
        `const clean = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;");`,
      ),
    ).toEqual([1]);
    expect(
      lines(
        `const escape = (s) => String(s).replace(/[<&]/g, (c) => \`&#\${c.charCodeAt(0)};\`);`,
      ),
    ).toEqual([1]);
  });

  it("finds numeric-entity, negative-lookahead, and split/join escapers", () => {
    expect(
      lines(
        `const enc = (s: string) => s.replace(/&/g, "&#38;").replace(/</g, "&#60;");`,
      ),
    ).toEqual([1]);
    expect(
      lines(`const enc = (s: string) => s.replaceAll("&", "&#x26;");`),
    ).toEqual([1]);
    expect(
      lines(
        `const enc = (s: string) => s.replace(/&(?!amp;)/g, "&amp;").replace(/</g, "&lt;");`,
      ),
    ).toEqual([1]);
    expect(
      lines(`const enc = (s: string) => s.replace(/&(?!#?\\w+;)/g, "&amp;");`),
    ).toEqual([1]);
    expect(
      lines(`const enc = (s: string) => s.split("&").join("&amp;");`),
    ).toEqual([1]);
    expect(lines(`const MAP = { "&": "&#38;", "<": "&#60;" };`)).toEqual([1]);
    // Splitting on & for a query string is not an escaper.
    expect(lines(`const pairs = query.split("&").join("\\n");`)).toEqual([]);
  });

  it("calls code that deletes the characters a stripper, and names only a function, never the variable a result lands in", () => {
    const strip = handWrittenEscapers(`export default function (request) {
  const user = url.searchParams.get("user") ?? "Developer";
  const role = url.searchParams.get("role") ?? "Admin";
  return (
    "Hello, <strong>" +
    user.replace(/[<>&"']/g, "") +
    "</strong>"
  );
}`);
    expect(strip).toEqual([{ line: 6, name: undefined, kind: "strip" }]);
    const named = handWrittenEscapers(`const clean = (s: string) =>
  s.replace(/[&<>]/g, '');`);
    expect(named).toEqual([{ line: 1, name: "clean", kind: "strip" }]);
    expect(
      handWrittenEscapers(`const role = "Admin";
const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => ENTITIES[c]);`),
    ).toEqual([{ line: 2, name: "escapeHtml", kind: "escape" }]);
  });

  it("takes an XML name as the explanation, but not a nearby comment that is not about the escaper", () => {
    expect(
      lines(`function escapeXml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}`),
    ).toEqual([]);
    expect(
      lines(
        `const svgText = (s: string) => s.replace(/[&<>"']/g, (c) => ENTITIES[c]);`,
      ),
    ).toEqual([]);
    // A comment that also speaks of HTML is not an XML explanation.
    expect(
      lines(`// Builds the sitemap link and the html card.
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ENTITIES[c]);`),
    ).toEqual([2]);
    // A comment separated from the escaper by code explains that code, not the escaper.
    expect(
      lines(`// Writes sitemap.xml.
const out = "sitemap.xml";
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ENTITIES[c]);`),
    ).toEqual([3]);
  });

  it("names the escaper when it can", () => {
    expect(
      handWrittenEscapers(`const escapeAttr = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");`)[0].name,
    ).toBe("escapeAttr");
  });

  it("reports two escapers far apart in one file separately", () => {
    const filler = "const x = 1;\n".repeat(20);
    expect(
      lines(
        `const a = (s: string) => s.replace(/[&<]/g, "");\n${filler}const b = (s: string) => s.replace(/&/g, "&amp;");`,
      ),
    ).toEqual([1, 22]);
  });

  it("reports an HTML escaper even when an XML escaper sits a few lines below it", () => {
    const found = handWrittenEscapers(`function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

function escapeXml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}`);
    expect(
      found.map((e: { line: number; name?: string }) => [e.line, e.name]),
    ).toEqual([[1, "escapeHtml"]]);
    // The other order too: the XML escaper first does not hide the HTML one after it.
    expect(
      lines(`const escapeXml = (s: string) => s.replace(/&/g, "&amp;");
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;");`),
    ).toEqual([2]);
  });

  it("judges an inline escape beside an XML escaper on its own, and never borrows a name from an earlier function", () => {
    // An XML escaper above an inline HTML escape does not explain it.
    expect(
      handWrittenEscapers(`function escapeXml(s) {
  return s.replace(/&/g, "&amp;");
}

const title = "x";
const items = load();

const body = userText.replace(/&/g, "&amp;").replace(/</g, "&lt;");
out += "<p>" + body + "</p>";`).map((e: { line: number; name?: string }) => [
        e.line,
        e.name,
      ]),
    ).toEqual([[8, undefined]]);
    // Nor does an XML escaper below it.
    expect(
      lines(`const body = userText.replace(/&/g, "&amp;").replace(/</g, "&lt;");
document.querySelector("main").innerHTML = "<p>" + body + "</p>";

// Sitemap entries are XML.
const escapeSitemap = (s) => s.replace(/&/g, "&amp;");`),
    ).toEqual([1]);
    // An inline escape right after an XML-commented function is reported without that function's name.
    expect(
      handWrittenEscapers(`// Escape for the RSS feed.
function esc(s) {
  return s.replace(/&/g, "&amp;");
}
const body = userText.replace(/&/g, "&amp;");`).map(
        (e: { line: number; name?: string }) => [e.line, e.name],
      ),
    ).toEqual([[5, undefined]]);
    // A statement before the escape inside an XML function keeps the function's name, so it stays exempt.
    expect(
      lines(`function escapeXml(s: unknown) {
  const text = String(s);
  return text.replace(/&/g, "&amp;");
}`),
    ).toEqual([]);
    // An XML entity map does not explain a replace chain below it that does not read it.
    expect(
      lines(`// The five XML characters, for sitemap.xml.
const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
};
const body = userText.replace(/&/g, "&amp;");`),
    ).toEqual([6]);
    // An entity map below the XML function that reads it still belongs to it.
    expect(
      lines(`function escapeXml(s: string) {
  return s.replace(/[&<]/g, (c) => ENTITIES[c]);
}
const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
};`),
    ).toEqual([]);
    // An XML-commented map below an inline replace that writes its own entities does not hide that replace.
    expect(
      lines(`const a = x.replace(/&/g, "&amp;");
// rss xml
const M = { "&": "&amp;" };`),
    ).toEqual([1]);
    // An HTML entity map under an escapeXml that does not read it is reported, though no character class reads it.
    expect(
      lines(`function escapeXml(s) {
  return s.replace(/&/g, "&amp;");
}

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
export const escapeHtml = (s) => [...s].map((c) => ENTITIES[c] ?? c).join("");`),
    ).toEqual([5]);
    // An HTML switch inside an anonymous callback right after escapeXml is reported, at its statement, with the
    // return on the case's line or, as Prettier writes it, on the next.
    expect(
      lines(`function escapeXml(s) {
  return s.replace(/&/g, "&amp;");
}
const out = list.map((c) => { switch (c) { case "&": return "&amp;"; default: return c; } });`),
    ).toEqual([4]);
    expect(
      lines(`function escapeXml(s) {
  return s.replace(/&/g, "&amp;");
}
const out = list.map((c) => {
  switch (c) {
    case "&":
      return "&amp;";
    default:
      return c;
  }
});`),
    ).toEqual([4]);
  });

  it("joins an entity map only to a replace that names it, and never lends an XML explanation to an HTML escaper", () => {
    // A character-class replace that writes its own entities reads no map, so an XML map below it explains nothing.
    expect(
      lines(`const escape = (s) => s.replace(/[<&]/g, (c) => "&#" + c.charCodeAt(0) + ";");
// rss xml entities
const XML_ENTITIES = { "&": "&amp;" };`),
    ).toEqual([1]);
    // Nor does a replace with its own inline object, beside an XML map that a later escapeXml reads.
    expect(
      lines(`function escapeHtml(s) { return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]); }
// sitemap xml
const XML = { "&": "&amp;" };
export const escapeXml = (s) => s.split("").map((c) => XML[c] ?? c).join("");`),
    ).toEqual([1]);
    // An escapeXml that reads another map does not take an HTML map below it.
    expect(
      lines(`function escapeXml(s) { return s.replace(/[&<>]/g, (c) => X[c]); }
const ENTITIES = { "&": "&amp;", "<": "&lt;" };
export const escapeHtml = (s) => [...s].map((c) => ENTITIES[c] ?? c).join("");`),
    ).toEqual([2]);
    // Nor when the XML map it does read sits between them.
    expect(
      lines(`function escapeXml(s) { return s.replace(/[&<>]/g, (c) => X[c]); }
const X = { "&": "&amp;", "<": "&lt;" };
const ENTITIES = { "&": "&amp;", "<": "&lt;" };
export const escapeHtml = (s) => [...s].map((c) => ENTITIES[c] ?? c).join("");`),
    ).toEqual([3]);
    // A map above a replace that does not name it stays apart from it.
    expect(
      lines(`// The XML characters, for the feed.
const XML_ENTITIES = { "&": "&amp;", "<": "&lt;" };
const escape = (s) => s.replace(/[&<]/g, (c) => "&#" + c.charCodeAt(0) + ";");`),
    ).toEqual([3]);
    // A replace whose own name says HTML is reported even when it reads a map a comment calls XML.
    expect(
      lines(`// rss xml
const M = { "&": "&amp;", "<": "&lt;" };
const escapeHtml = (s) => s.replace(/[&<]/g, (c) => M[c]);`),
    ).toEqual([2]);
    // A map read through Map.get, and a reader wrapped onto the next line, still join.
    expect(
      lines(`// The XML characters, for sitemap.xml.
const XML_ENTITIES = new Map([["&", "&amp;"], ["<", "&lt;"]]);
const esc = (s: string) =>
  s.replace(/[&<]/g, (c) =>
    XML_ENTITIES.get(c));`),
    ).toEqual([]);
  });

  it("judges each function that reads a shared entity map by its own name, so an escapeXml read first never hides an escapeHtml", () => {
    const found = (code: string) =>
      handWrittenEscapers(code).map(
        (e: { line: number; name?: string }) => `${e.line} ${e.name}`,
      );
    // The map between the two readers.
    expect(
      found(`function escapeXml(s) { return s.replace(/[&<]/g, (c) => X[c]); }
const X = { "&": "&amp;" };
function escapeHtml(s) { return s.replace(/[&<]/g, (c) => X[c]); }`),
    ).toEqual(["3 escapeHtml"]);
    // The map above both, no comment.
    expect(
      found(`const ENT = { "&": "&amp;", "<": "&lt;" };
export function escapeXml(s) {
  return s.replace(/[&<]/g, (c) => ENT[c]);
}
export function escapeHtml(s) {
  return s.replace(/[&<]/g, (c) => ENT[c]);
}`),
    ).toEqual(["5 escapeHtml"]);
    // An XML comment on the map, blank lines between the functions.
    expect(
      found(`// XML entities
const ENT = { "&": "&amp;", "<": "&lt;" };

export function escapeXml(s) {
  return s.replace(/[&<]/g, (c) => ENT[c]);
}

export function escapeHtml(s) {
  return s.replace(/[&<]/g, (c) => ENT[c]);
}`),
    ).toEqual(["8 escapeHtml"]);
    // One-line arrow functions.
    expect(
      found(`// XML entities
const ENT = { "&": "&amp;", "<": "&lt;" };
export const escapeXml = (s) => s.replace(/[&<]/g, (c) => ENT[c]);
export const escapeHtml = (s) => s.replace(/[&<]/g, (c) => ENT[c]);`),
    ).toEqual(["4 escapeHtml"]);
    // In the other order the HTML escaper is still the one reported, and the XML one stays hidden.
    expect(
      found(`// XML entities
const ENT = { "&": "&amp;", "<": "&lt;" };
export const escapeHtml = (s) => s.replace(/[&<]/g, (c) => ENT[c]);
export const escapeXml = (s) => s.replace(/[&<]/g, (c) => ENT[c]);`),
    ).toEqual(["2 escapeHtml"]);
    // A second reader with a neutral name takes no XML explanation from the first reader's map.
    expect(
      found(`// XML entities
const ENT = { "&": "&amp;", "<": "&lt;" };
export const escapeXml = (s) => s.replace(/[&<]/g, (c) => ENT[c]);
export const escapeText = (s) => s.replace(/[&<]/g, (c) => ENT[c]);`),
    ).toEqual(["4 escapeText"]);
    // Two XML readers of an XML map stay hidden.
    expect(
      found(`// XML entities
const ENT = { "&": "&amp;", "<": "&lt;" };
export const escapeXml = (s) => s.replace(/[&<]/g, (c) => ENT[c]);
export const escapeSvg = (s) => s.replace(/[&<]/g, (c) => ENT[c]);`),
    ).toEqual([]);
  });

  it("matches an entity map whose name contains a regex metacharacter", () => {
    expect(
      handWrittenEscapers(`const $ENTITIES = { "&": "&amp;", "<": "&lt;" };
const escapeHtml = (s) => s.replace(/[&<]/g, (c) => $ENTITIES[c]);`).map(
        (e: { line: number; name?: string }) => [e.line, e.name],
      ),
    ).toEqual([[1, "escapeHtml"]]);
  });

  it("reports two HTML escapers close together separately, each at its own line with its own name", () => {
    const found =
      handWrittenEscapers(`const escapeText = (s: string) => s.replace(/[&<>]/g, (c) => ENTITIES[c]);
const escapeAttr = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");`);
    expect(
      found.map((e: { line: number; name?: string }) => [e.line, e.name]),
    ).toEqual([
      [1, "escapeText"],
      [2, "escapeAttr"],
    ]);
  });

  it("still reports an entity map and the function that reads it as one escaper", () => {
    const found =
      handWrittenEscapers(`const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
};
export function escapeHtml(s: string) {
  return s.replace(/[&<]/g, (c) => ENTITIES[c]);
}`);
    expect(
      found.map((e: { line: number; name?: string }) => [e.line, e.name]),
    ).toEqual([[1, "escapeHtml"]]);
    // A comment above the map that says XML explains the function that reads it.
    expect(
      lines(`// The five XML characters, for sitemap.xml.
const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
};
const escape = (s: string) => s.replace(/[&<]/g, (c) => ENTITIES[c]);`),
    ).toEqual([]);
  });

  it("leaves decoders, slug helpers, html, esc, and plain & alone", () => {
    expect(
      lines(`const decode = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");`),
    ).toEqual([]);
    expect(lines(`const ENTITIES = { "&amp;": "&", "&lt;": "<" };`)).toEqual(
      [],
    );
    expect(
      lines(`export const slugify = (t: string) => t.replace(/&/g, " and ");`),
    ).toEqual([]);
    expect(
      lines(`import { esc, html } from "@bascik/bascik/html";
export const card = (t: string) => html\`<p>\${t}</p>\`;
export const label = (t: string) => esc(t);`),
    ).toEqual([]);
    expect(lines(`const a = b && c < d;`)).toEqual([]);
  });

  it("keeps an escaper whose comment says it writes XML, and only then", () => {
    expect(
      lines(`// Atom is XML, not HTML: html's URL and context rules do not apply, so escape the five XML characters here.
const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ENTITIES[c]);`),
    ).toEqual([]);
    expect(
      lines(`/**
 * Escape text for the RSS feed.
 */
function escapeXml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}`),
    ).toEqual([]);
    // "xml" in code, not in a comment, is not an explanation.
    expect(
      lines(`const out = "feed.xml";
const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => ENTITIES[c]);`),
    ).toEqual([2]);
  });
});

describe("audit-components: hand-written-escaper", () => {
  const withFiles = (extra: Record<string, string>) =>
    project({ ...clean, ...extra });
  const escaperFindings = (findings: Finding[]) =>
    findings.filter((f) => f.rule === "hand-written-escaper");

  it("warns about an escaper in a src/lib helper, at its file:line, and points to @bascik/bascik/html", async () => {
    const root = withFiles({
      "src/lib/cards.ts": `export interface Card { title: string }
const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
export const card = (c: Card) => \`<h2>\${escapeHtml(c.title)}</h2>\`;
`,
    });
    const found = escaperFindings((await audit(root)).findings);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      rule: "hand-written-escaper",
      level: "warn",
      file: "src/lib/cards.ts",
      line: 2,
    });
    expect(found[0].message).toMatch(
      /escapeHtml\(\) is a hand-written HTML escaper/,
    );
    expect(found[0].suggestion).toContain(
      'import { html } from "@bascik/bascik/html"',
    );
    expect(found[0].suggestion).toMatch(/raw\(\)/);
    expect(found[0].suggestion).toMatch(/json\(\)/);
  });

  it("warns about an escapeHtml that reads the same entity map as an escapeXml above it", async () => {
    const root = withFiles({
      "src/scripts/shared.ts": `function escapeXml(s: string) { return s.replace(/[&<]/g, (c) => X[c]); }
const X: Record<string, string> = { "&": "&amp;", "<": "&lt;" };
export function escapeHtml(s: string) { return s.replace(/[&<]/g, (c) => X[c]); }
export const feed = (t: string) => escapeXml(t);
`,
    });
    const found = escaperFindings((await audit(root)).findings);
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/scripts/shared.ts:3",
    ]);
    expect(found[0].message).toMatch(/escapeHtml\(\)/);
  });

  it("warns about an escaper in a component's .ts companion that a build script imports", async () => {
    const root = withFiles({
      "src/components/site-footer/site-footer.html": `<footer data-testid="site-footer">
  <script data-bascik-build-once type="text/typescript">
    import { links } from "./links.ts";
    export default () => links();
  </script>
</footer>
`,
      "src/components/site-footer/links.ts": `const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
export const links = () => \`<a href="/about">\${esc("About")}</a>\`;
`,
    });
    const found = escaperFindings((await audit(root)).findings);
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/site-footer/links.ts:1",
    ]);
    expect(found[0].suggestion).toContain("@bascik/bascik/html");
  });

  it("warns about an escaper in an inline build or server script, at the page line", async () => {
    const root = withFiles({
      "src/pages/search.html": page(`      <h1>Search</h1>
      <script data-bascik-server type="text/typescript">
        const escape = (s: string) => s.replace(/[&<>]/g, (c) => \`&#\${c.charCodeAt(0)};\`);
        export default (request: Request) =>
          \`<p>\${escape(new URL(request.url).searchParams.get("q") ?? "")}</p>\`;
      </script>`),
    });
    const found = escaperFindings((await audit(root)).findings);
    expect(found).toHaveLength(1);
    expect(found[0].file).toBe("src/pages/search.html");
    expect(found[0].line).toBe(11);
    expect(found[0].suggestion).toContain("@bascik/bascik/html");
  });

  it("says a server script that deletes <, >, & and quotes strips them, without naming the variable it lands in", async () => {
    const root = withFiles({
      "src/pages/hello.html": page(`      <h1>Hello</h1>
      <script data-bascik-server type="text/typescript">
        export default (request: Request) => {
          const user = new URL(request.url).searchParams.get("user") ?? "Guest";
          const role = "Admin";
          return "<p>" + user.replace(/[<>&"']/g, "") + "</p>";
        };
      </script>`),
    });
    const found = escaperFindings((await audit(root)).findings);
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(/^This code strips/);
    expect(found[0].message).not.toMatch(/role\(\)/);
    expect(found[0].suggestion).toContain("@bascik/bascik/html");
  });

  it("tells a browser script to use textContent, since a client script cannot import @bascik/bascik/html", async () => {
    const root = withFiles({
      "src/components/signup-form/signup-form.ts": `const status = document.getElementById("status") as HTMLElement;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => \`&#\${c.charCodeAt(0)};\`);
status.innerHTML = \`<b>\${escapeHtml(location.hash)}</b>\`;
`,
    });
    const found = escaperFindings((await audit(root)).findings);
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual([
      "src/components/signup-form/signup-form.ts:2",
    ]);
    expect(found[0].message).toMatch(/browser script/);
    expect(found[0].suggestion).toMatch(/textContent/);
    expect(found[0].suggestion).not.toContain("import { html }");
  });

  it("leaves an XML escaper with a comment, a test file, a decoder, and code that uses html alone", async () => {
    const root = withFiles({
      "scripts/feed.ts": `// Atom is XML, not HTML, so html does not apply: escape the five XML characters by hand.
const xml = (s: string) => s.replace(/[&<>"']/g, (c) => \`&#\${c.charCodeAt(0)};\`);
export const entry = (t: string) => \`<title>\${xml(t)}</title>\`;
`,
      "src/lib/cards.test.ts": `const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
export const expected = escapeHtml("<b>");
`,
      "src/lib/decode.ts": `export const decode = (t: string) => t.replace(/&lt;/g, "<").replace(/&amp;/g, "&");
`,
      "src/lib/card.ts": `import { html, type SafeHtml } from "@bascik/bascik/html";
export const card = (t: string): SafeHtml => html\`<h2>\${t}</h2>\`;
`,
    });
    expect(escaperFindings((await audit(root)).findings)).toEqual([]);
  });

  it("does not read dist/ or node_modules", async () => {
    const escaper = `export const e = (s) => s.replace(/[&<>]/g, (c) => "&#" + c.charCodeAt(0) + ";");\n`;
    const root = withFiles({
      "dist/js/app.js": escaper,
      "node_modules/some-lib/index.js": escaper,
    });
    expect(
      escaperFindings((await audit(root, { allowJs: true })).findings),
    ).toEqual([]);
  });
});

describe("audit-components: single-use-module", () => {
  const withFiles = (extra: Record<string, string>) =>
    project({ ...clean, ...extra });
  const moduleFindings = (findings: Finding[]) =>
    findings.filter((f) => f.rule === "single-use-module");
  const faqList = (script: string) => `<section data-testid="faq-list">
  <h2>Questions</h2>
${script}</section>
`;
  const entries = `export const faqs: { q: string; a: string }[] = [
  { q: "Does it froth oat milk?", a: "Yes." },
];
`;

  it("warns about a src/lib module that one component's inline build script imports through @/, and names the folder to move it to", async () => {
    const root = withFiles({
      "src/lib/faqs.ts": entries,
      "src/components/faq-list/faq-list.html":
        faqList(`  <script data-bascik-build-once type="text/typescript">
    import { html } from "@bascik/bascik/html";
    import { faqs } from "@/lib/faqs.ts";
    export default () => html\`\${faqs.map((f) => html\`<h3>\${f.q}</h3>\`)}\`;
  </script>
`),
      "src/pages/help.html": page(`      <faq-list />`),
    });
    const found = moduleFindings((await audit(root)).findings);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      rule: "single-use-module",
      level: "warn",
      file: "src/lib/faqs.ts",
      line: 1,
    });
    expect(found[0].message).toContain("<faq-list>");
    expect(found[0].suggestion).toContain("src/components/faq-list/");
    expect(found[0].suggestion).toContain('"./faqs.ts"');
    expect(found[0].suggestion).toMatch(/several components or pages/);
  });

  it("follows a relative import from a component's .ts companion, and moves the module's test with it", async () => {
    const root = withFiles({
      "src/lib/faqs.ts": entries,
      "src/lib/faqs.test.ts": `import { faqs } from "./faqs.ts";\nexport const count = faqs.length;\n`,
      "src/components/faq-list/faq-list.html": faqList(
        `  <script data-bascik-build-once src="./faq-list.ts"></script>\n`,
      ),
      "src/components/faq-list/faq-list.ts": `import { html } from "@bascik/bascik/html";
import { faqs } from "../../lib/faqs.ts";
export default () => html\`\${faqs.map((f) => html\`<h3>\${f.q}</h3>\`)}\`;
`,
      "src/pages/help.html": page(`      <faq-list />`),
    });
    const found = moduleFindings((await audit(root)).findings);
    expect(found.map((f) => f.file)).toEqual(["src/lib/faqs.ts"]);
    expect(found[0].suggestion).toContain("faqs.test.ts");
  });

  it("counts a script's src= naming a src/lib file as a use", async () => {
    const root = withFiles({
      "src/lib/nav.ts": `import { html } from "@bascik/bascik/html";
export default () => html\`<a href="/">Home</a>\`;
`,
      "src/components/main-nav/main-nav.html": `<nav aria-label="Main" data-testid="main-nav">
  <script data-bascik-build-once src="@/lib/nav.ts"></script>
</nav>
`,
      "src/pages/help.html": page(`      <main-nav />`),
    });
    const found = moduleFindings((await audit(root)).findings);
    expect(found.map((f) => f.file)).toEqual(["src/lib/nav.ts"]);
    expect(found[0].message).toContain("<main-nav>");
  });

  it("tells a module that one page uses to sit beside that page as a .ts file, never .json, which the pages folder publishes", async () => {
    const root = withFiles({
      "src/lib/pricing.ts": `export const plans = ["Basic", "Barista"];\n`,
      "src/lib/hours.json": `{ "open": "9:00" }\n`,
      "src/pages/pricing/index.html": page(
        `      <h1>Pricing</h1>
      <script data-bascik-build type="text/typescript">
        import { html } from "@bascik/bascik/html";
        import { plans } from "@/lib/pricing.ts";
        import hours from "@/lib/hours.json" with { type: "json" };
        export default () => html\`<p>\${plans.join(", ")} from \${hours.open}</p>\`;
      </script>`,
      ),
    });
    const found = moduleFindings((await audit(root)).findings);
    expect(found.map((f) => f.file)).toEqual([
      "src/lib/hours.json",
      "src/lib/pricing.ts",
    ]);
    const [json, ts] = found;
    expect(ts.message).toContain("src/pages/pricing/index.html");
    expect(ts.suggestion).toContain("src/pages/pricing/");
    expect(ts.suggestion).toContain('"./pricing.ts"');
    expect(json.suggestion).toMatch(/\.ts module/);
    expect(json.suggestion).toMatch(/public/);
  });

  it("follows one src/lib module into another: both serve the one component", async () => {
    const root = withFiles({
      "src/lib/faqs.ts": `import { raw } from "./faq-data.ts";\nexport const faqs = raw;\n`,
      "src/lib/faq-data.ts": `export const raw = [{ q: "Is it loud?" }];\n`,
      "src/components/faq-list/faq-list.html":
        faqList(`  <script data-bascik-build-once type="text/typescript">
    import { faqs } from "@/lib/faqs.ts";
    export default () => String(faqs.length);
  </script>
`),
      "src/pages/help.html": page(`      <faq-list />`),
    });
    expect(
      moduleFindings((await audit(root)).findings).map((f) => f.file),
    ).toEqual(["src/lib/faq-data.ts", "src/lib/faqs.ts"]);
  });

  it("leaves shared, unused, and test-only modules, and modules that config, exec scripts, or API routes also import", async () => {
    const use = (
      spec: string,
    ) => `  <script data-bascik-build-once type="text/typescript">
    import { value } from "${spec}";
    export default () => String(value);
  </script>
`;
    const root = withFiles({
      // Two components.
      "src/lib/site.ts": `export const value = "Milk frother";\n`,
      // One component and the config.
      "src/lib/routes.ts": `export const value = ["/drafts/**"];\n`,
      // One page and an exec script.
      "src/lib/posts.ts": `export const value = [];\n`,
      // One component and an API route.
      "src/lib/stock.ts": `export const value = 3;\n`,
      // One component, reached only through a shared lib module.
      "src/lib/format.ts": `export const value = "x";\n`,
      "src/lib/money.ts": `import { value as f } from "./format.ts";\nexport const value = f;\n`,
      // Nobody, and a test only.
      "src/lib/unused.ts": `export const value = 0;\n`,
      "src/lib/tested.ts": `export const value = 1;\n`,
      "src/lib/tested.test.ts": `import { value } from "./tested.ts";\nexport const v = value;\n`,
      // An import that names a missing file is the build's to report.
      "src/components/brand-mark/brand-mark.html": `<p data-testid="brand-mark">
${use("@/lib/site.ts")}${use("@/lib/routes.ts")}${use("@/lib/money.ts")}${use("@/lib/missing.ts")}</p>
`,
      "src/components/brand-line/brand-line.html": `<p data-testid="brand-line">
${use("@/lib/site.ts")}${use("@/lib/stock.ts")}${use("@/lib/money.ts")}</p>
`,
      "src/pages/help.html": page(`      <brand-mark />
      <brand-line />
${use("@/lib/posts.ts")}`),
      "bascik.config.ts": `import { value } from "./src/lib/routes.ts";
export default { sitemap: { exclude: value } };
`,
      "scripts/feed.ts": `import { value } from "../src/lib/posts.ts";\nconsole.log(value);\n`,
      "src/api/stock.ts": `import { value } from "@/lib/stock.ts";\nexport const GET = () => Response.json(value);\n`,
      // A module already beside its component is where it belongs.
      "src/components/faq-list/faqs.ts": entries,
      "src/components/faq-list/faq-list.html": faqList(use("./faqs.ts")),
    });
    expect(moduleFindings((await audit(root)).findings)).toEqual([]);
  });

  it("warns about data that one component renders and a page also reads for JSON-LD, and says the page imports it from the component's folder", async () => {
    const root = withFiles({
      "src/lib/faqs.ts": entries,
      "src/components/faq-list/faq-list.html":
        faqList(`  <script data-bascik-build-once type="text/typescript">
    import { html } from "@bascik/bascik/html";
    import { faqs } from "@/lib/faqs.ts";
    export default () => html\`\${faqs.map((f) => html\`<h3>\${f.q}</h3>\`)}\`;
  </script>
`),
      "src/pages/help.html": page(
        `      <faq-list />`,
        `    <script data-bascik-build type="text/typescript">
      import { faqs } from "@/lib/faqs.ts";
      export default () => JSON.stringify(faqs.length);
    </script>
`,
      ),
    });
    const found = moduleFindings((await audit(root)).findings);
    expect(found.map((f) => f.file)).toEqual(["src/lib/faqs.ts"]);
    expect(found[0].message).toContain("<faq-list>");
    expect(found[0].message).toContain("src/pages/help.html");
    expect(found[0].suggestion).toContain("src/components/faq-list/");
    expect(found[0].suggestion).toContain('"./faqs.ts"');
    expect(found[0].suggestion).toContain('"@/components/faq-list/faqs.ts"');
  });

  it("stays quiet when one component and a page share a helper with functions, or two components share data a page also reads", async () => {
    const use = (
      spec: string,
    ) => `  <script data-bascik-build-once type="text/typescript">
    import { value } from "${spec}";
    export default () => String(value);
  </script>
`;
    const root = withFiles({
      "src/lib/format.ts": `export const value = (n: number) => n.toFixed(2);\n`,
      "src/lib/slugs.ts": `export function value() {\n  return "milk-frother";\n}\n`,
      "src/lib/plans.ts": `export const value = ["Basic", "Barista"];\n`,
      "src/components/price-tag/price-tag.html": `<p data-testid="price-tag">
${use("@/lib/format.ts")}${use("@/lib/slugs.ts")}${use("@/lib/plans.ts")}</p>
`,
      "src/components/plan-list/plan-list.html": `<p data-testid="plan-list">
${use("@/lib/plans.ts")}</p>
`,
      "src/pages/help.html": page(`      <price-tag />
      <plan-list />
${use("@/lib/format.ts")}${use("@/lib/slugs.ts")}${use("@/lib/plans.ts")}`),
    });
    expect(moduleFindings((await audit(root)).findings)).toEqual([]);
  });

  it("counts a page and the src= module beside it as one user", async () => {
    const root = withFiles({
      "src/lib/pricing.ts": `export const plans = ["Basic", "Barista"];\n`,
      "src/pages/about/index.html": page(
        `      <h1>About</h1>
      <script data-bascik-build src="./pricing.ts"></script>
      <script data-bascik-build type="text/typescript">
        import { plans } from "@/lib/pricing.ts";
        export default () => String(plans.length);
      </script>`,
      ),
      "src/pages/about/pricing.ts": `import { html } from "@bascik/bascik/html";
import { plans } from "../../lib/pricing.ts";
export default () => html\`<p>\${plans.join(", ")}</p>\`;
`,
    });
    const found = moduleFindings((await audit(root)).findings);
    expect(found.map((f) => f.file)).toEqual(["src/lib/pricing.ts"]);
    expect(found[0].message).toContain("src/pages/about/index.html");
    expect(found[0].suggestion).toContain("src/pages/about/");
  });

  it("tells a component written straight into the components root to get a folder of its own first", async () => {
    const root = withFiles({
      "src/lib/faqs.ts": entries,
      "src/components/faq-list.html":
        faqList(`  <script data-bascik-build-once type="text/typescript">
    import { faqs } from "@/lib/faqs.ts";
    export default () => String(faqs.length);
  </script>
`),
      "src/pages/help.html": page(`      <faq-list />`),
    });
    const found = moduleFindings((await audit(root)).findings);
    expect(found.map((f) => f.file)).toEqual(["src/lib/faqs.ts"]);
    expect(found[0].suggestion).toContain("src/components/faq-list/");
    expect(found[0].suggestion).toMatch(/folder of its own/);
    expect(found[0].suggestion).not.toMatch(/into src\/components\/[,. ]/);
  });

  it("reads FAQ text that says function, class or => as text, not code", async () => {
    const root = withFiles({
      "src/lib/faqs.ts": `// Answers quote code, so the words function and class appear in them.
export const faqs = [
  { q: "Is the frother a class of its own?", a: "Yes: no other function => needed." },
  { q: 'What does "function" mean here?', a: \`It means the class of steam wand.\` },
  /* A block comment: () => {} */
];
`,
      "src/components/faq-list/faq-list.html":
        faqList(`  <script data-bascik-build-once type="text/typescript">
    import { faqs } from "@/lib/faqs.ts";
    export default () => String(faqs.length);
  </script>
`),
      "src/pages/help.html": page(
        `      <faq-list />`,
        `    <script data-bascik-build type="text/typescript">
      import { faqs } from "@/lib/faqs.ts";
      export default () => JSON.stringify(faqs.length);
    </script>
`,
      ),
    });
    expect(
      moduleFindings((await audit(root)).findings).map((f) => f.file),
    ).toEqual(["src/lib/faqs.ts"]);
  });

  it("treats content built with html as content, and an exported function as a helper", async () => {
    const component = (spec: string) =>
      faqList(`  <script data-bascik-build-once type="text/typescript">
    import { value } from "${spec}";
    export default () => value;
  </script>
`);
    const pageReads = (
      spec: string,
    ) => `    <script data-bascik-build type="text/typescript">
      import { value } from "${spec}";
      export default () => String(value);
    </script>
`;
    const root = withFiles({
      // Content: the values are built with html, arrows and all.
      "src/lib/faq-items.ts": `import { html } from "@bascik/bascik/html";
const items = [{ q: "Is it loud?", a: "No." }];
export const value = html\`\${items.map((f) => html\`<h3>\${f.q}</h3><p>\${f.a}</p>\`)}\`;
`,
      // Helpers: an exported arrow, a function exported by name, a function typed const.
      "src/lib/format.ts": `const format = (n: number) => n.toFixed(2);\nexport { format as value };\n`,
      "src/lib/typed.ts": `export const value: (n: number) => string = String;\n`,
      "src/components/faq-list/faq-list.html": component("@/lib/faq-items.ts"),
      "src/components/price-tag/price-tag.html": `<p data-testid="price-tag">
${component("@/lib/format.ts")}${component("@/lib/typed.ts")}</p>
`,
      "src/pages/help.html": page(
        `      <faq-list />
      <price-tag />`,
        `${pageReads("@/lib/faq-items.ts")}${pageReads("@/lib/format.ts")}${pageReads("@/lib/typed.ts")}`,
      ),
    });
    expect(
      moduleFindings((await audit(root)).findings).map((f) => f.file),
    ).toEqual(["src/lib/faq-items.ts"]);
  });

  it("treats an exported object of functions as a helper, and an object of plain values as content", async () => {
    const component = (
      spec: string,
    ) => `  <script data-bascik-build-once type="text/typescript">
    import value from "${spec}";
    export default () => String(value);
  </script>
`;
    const helpers: Record<string, string> = {
      "src/lib/arrows.ts": `const value = { render: (x: string) => x };\nexport default value;\n`,
      "src/lib/methods.ts": `const value = {\n  render() {\n    return 1;\n  },\n};\nexport default value;\n`,
      "src/lib/default-object.ts": `export default { value: () => 1 };\n`,
      "src/lib/function-member.ts": `export default { value: function () { return 1; } };\n`,
      "src/lib/named.ts": `export const value = { render: (x: string) => x };\nexport default value;\n`,
      "src/lib/named-method.ts": `export const value: { render(): number } = { render() { return 1; } };\nexport default value;\n`,
      "src/lib/renamed.ts": `const tools = { slug: (t: string) => t.toLowerCase() };\nexport { tools as value };\nexport default tools;\n`,
      "src/lib/shorthand.ts": `function render(x: string) {\n  return x;\n}\nconst draw = (x: string) => x;\nexport const value = { render, paint: draw };\nexport default value;\n`,
    };
    const content: Record<string, string> = {
      // Content: plain values, and markup built with html whose holes hold arrows.
      "src/lib/site.ts": `export default { name: "Milk frother", note: "() => {} is text" };\n`,
      // Content: a shorthand member that names a local value, not a function.
      "src/lib/shorthand-value.ts": `const name = "Milk frother";\nexport const value = { name, price: 129 };\nexport default value;\n`,
      "src/lib/cards.ts": `import { html } from "@bascik/bascik/html";
const items = ["Quiet", "Fast"];
export default { body: html\`\${items.map((i) => html\`<li>\${i}</li>\`)}\` };
`,
      // Content: values computed with a callback are still values, not helpers.
      "src/lib/computed.ts": `const list = [{ name: "Quiet", published: true }];
export const value = {
  items: list.map((d) => d.name),
  shown: list.filter(function (d) {
    return d.published;
  }),
  nested: { names: list.map((d) => d.name) },
};
export default value;
`,
    };
    const all = { ...helpers, ...content };
    const uses = Object.keys(all)
      .map((file) => component(file.replace(/^src\//, "@/")))
      .join("");
    const root = withFiles({
      ...all,
      "src/components/price-tag/price-tag.html": `<p data-testid="price-tag">\n${uses}</p>\n`,
      "src/pages/help.html": page(
        `      <price-tag />`,
        uses.replaceAll("build-once", "build"),
      ),
    });
    expect(
      moduleFindings((await audit(root)).findings)
        .map((f) => f.file)
        .sort(),
    ).toEqual([
      "src/lib/cards.ts",
      "src/lib/computed.ts",
      "src/lib/shorthand-value.ts",
      "src/lib/site.ts",
    ]);
  });

  it("leaves a src/lib module that two other src/lib modules import, even when one page reaches both", async () => {
    const root = withFiles({
      "src/lib/site.ts": `export const site = { name: "Milk frother", url: "https://example.com" };\n`,
      "src/lib/seo.ts": `import { site } from "./site.ts";\nexport const title = (t: string) => \`\${t} | \${site.name}\`;\n`,
      "src/lib/schema.ts": `import { site } from "./site.ts";\nexport const org = () => ({ "@type": "Organization", url: site.url });\n`,
      "src/pages/help.html": page(
        `      <h1>Help</h1>`,
        `    <script data-bascik-build type="text/typescript">
      import { title } from "@/lib/seo.ts";
      import { org } from "@/lib/schema.ts";
      export default () => title("Help") + JSON.stringify(org());
    </script>
`,
      ),
    });
    const files = moduleFindings((await audit(root)).findings).map(
      (f) => f.file,
    );
    expect(files).not.toContain("src/lib/site.ts");
    expect(files).toEqual(["src/lib/schema.ts", "src/lib/seo.ts"]);
  });

  it("does not flag the starter site's shared seo and posts helpers", async () => {
    const { findings } = await audit(starterSite);
    expect(moduleFindings(findings)).toEqual([]);
  });
});

describe("audit-components CLI", () => {
  const cli = (args: string[], cwd?: string) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: "utf8",
    });

  it("prints file:line, the finding, and the suggestion, and exits 1 on a warning", () => {
    const root = project({
      ...clean,
      "src/components/hero-title/hero-title.html": `<h1 data-bascik-prop-text></h1>\n`,
      "src/pages/story.html": page(
        `      <hero-title data-bascik-prop-text="Our story" />`,
      ),
    });
    const run = cli(["--root", root]);
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(
      /warn {2}tiny-component {2}src\/components\/hero-title\/hero-title\.html:1/,
    );
    expect(run.stdout).toMatch(/\n {4}-> /);
  });

  it("exits 0 and says so for a clean project, and prints JSON with stats", () => {
    const root = project(clean);
    const run = cli([], root);
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(
      /No component structure or semantic HTML problems found/,
    );
    const json = cli(["--json", "--root", root]);
    expect(json.status).toBe(0);
    const parsed = JSON.parse(json.stdout);
    expect(parsed.findings).toEqual([]);
    expect(parsed.stats.medianPageLines).toBeGreaterThan(0);
    expect(parsed.stats.largestFile.file).toMatch(/\.html$/);
  });

  it("misuse: rejects a typo'd flag, a non-numeric limit, and a root without pages, with exit code 2", () => {
    const typo = cli(["--alow-js"]);
    expect(typo.status).toBe(2);
    expect(typo.stderr).toMatch(/audit-components: .*--alow-js/);
    const limit = cli(["--max-page-lines", "eighty"]);
    expect(limit.status).toBe(2);
    expect(limit.stderr).toMatch(
      /--max-page-lines must be a positive whole number/,
    );
    const empty = mkdtempSync(join(tmpdir(), "bascik-audit-empty-"));
    made.push(empty);
    const missing = cli(["--root", empty]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toMatch(/no pages directory at src\/pages/);
  });

  it("--help explains every rule", () => {
    const run = cli(["--help"]);
    expect(run.status).toBe(0);
    for (const rule of [
      "oversized-page",
      "oversized-component",
      "inline-section",
      "repeated-block",
      "repeated-pattern",
      "repeated-text",
      "constant-prop",
      "tiny-component",
      "prop-drilling",
      "js-not-ts",
      "build-once",
      "once-reads-page",
      "clickable-element",
      "generic-root",
      "skipped-heading",
      "missing-alt",
      "unlabeled-control",
      "missing-main",
      "hand-written-escaper",
      "single-use-module",
    ])
      expect(run.stdout).toContain(rule);
  });
});

describe("new-component scaffolds TypeScript by default", () => {
  it("writes an inline script as text/typescript, and plain JavaScript only with inline-js", () => {
    const ts = buildComponentFiles("nav-toggle", { script: "inline" });
    expect(ts["nav-toggle.html"]).toContain('<script type="text/typescript">');
    expect(ts["nav-toggle.html"]).toContain(
      'document.getElementById("root") as HTMLElement',
    );
    const js = buildComponentFiles("nav-toggle", { script: "inline-js" });
    expect(js["nav-toggle.html"]).toMatch(/<script>\n/);
    expect(js["nav-toggle.html"]).not.toContain(" as HTMLElement");
    const companion = buildComponentFiles("nav-toggle", { script: "ts" });
    expect(companion["nav-toggle.html"]).toContain(
      '<script src="nav-toggle.ts"></script>',
    );
    expect(companion["nav-toggle.ts"]).toContain("as HTMLElement");
  });

  it("puts a data-testid on the component root", () => {
    const files = buildComponentFiles("feature-card", { props: ["title"] });
    expect(files["feature-card.html"]).toMatch(
      /<div class="feature-card" id="root" data-testid="feature-card">/,
    );
  });

  it("picks the semantic root element from the last word of the name, and a div otherwise", () => {
    const root = (tag: string) =>
      /\n<([a-z]+)[^>]*data-testid=/.exec(
        buildComponentFiles(tag)[`${tag}.html`],
      )?.[1];
    expect(root("site-nav")).toBe("nav");
    expect(root("site-header")).toBe("header");
    expect(root("site-footer")).toBe("footer");
    expect(root("signup-form")).toBe("form");
    expect(root("customer-review")).toBe("article");
    expect(root("blog-post")).toBe("article");
    // A card is an <article> only when it stands on its own; the name alone does not say so.
    expect(root("product-card")).toBe("div");
    expect(root("pricing-section")).toBe("section");
    expect(root("docs-sidebar")).toBe("aside");
    // Only the last word counts: a nav toggle is a control, not a navigation landmark.
    expect(root("nav-toggle")).toBe("div");
    // The label belongs on the usage tag (<site-nav aria-label="Main" />): an aria-label on the root would win over
    // it, and every copy would announce the scaffold's placeholder.
    const nav = buildComponentFiles("site-nav")["site-nav.html"];
    expect(nav).toContain(
      '<nav class="site-nav" id="root" data-testid="site-nav">',
    );
    expect(nav).not.toMatch(/<nav\b[^>]*aria-label/);
    expect(nav).toMatch(/<!--[^]*?usage tag[^]*?aria-label="[^"]*"[^]*?-->/);
  });

  it("scaffolds every semantic root the audit accepts, with no generic-root finding", async () => {
    const files: Record<string, string> = { ...clean };
    const tags = [
      "main-nav",
      "promo-section",
      "customer-testimonial",
      "news-sidebar",
    ];
    for (const tag of tags)
      for (const [name, text] of Object.entries(
        buildComponentFiles(tag, { props: ["title"] }) as Record<
          string,
          string
        >,
      ))
        files[`src/components/${tag}/${name}`] = text;
    files["src/pages/parts.html"] = page(
      `      <h1>Parts</h1>\n${tags.map((tag) => `      <${tag} data-bascik-prop-title="T" />\n      <${tag} data-bascik-prop-title="U" />`).join("\n")}`,
    );
    const { findings } = await audit(project(files));
    expect(findings.filter((f) => f.rule === "generic-root")).toEqual([]);
  });

  it("scaffolds components the audit accepts, and flags the inline-js one", async () => {
    const files: Record<string, string> = { ...clean };
    for (const [tag, script] of [
      ["menu-toggle", "inline"],
      ["menu-panel", "ts"],
      ["old-toggle", "inline-js"],
    ]) {
      for (const [name, text] of Object.entries(
        buildComponentFiles(tag, { script, props: ["label"] }) as Record<
          string,
          string
        >,
      ))
        files[`src/components/${tag}/${name}`] = text;
    }
    files["src/pages/menu.html"] = page(
      "      <menu-toggle />\n      <menu-panel />\n      <old-toggle />",
    );
    const { findings } = await audit(project(files));
    expect(findings.map((f) => `${f.rule} ${f.file}`)).toEqual([
      "js-not-ts src/components/old-toggle/old-toggle.html",
    ]);
  });
});

describe("the repo's own Bascik code builds markup with html", () => {
  // Agents read the examples, the docs site, and the Cloudflare demo Worker as reference code, so none of them
  // may carry the escaper the skills tell agents to delete.
  const roots = ["examples", "docs/src", "adapters/cloudflare/e2e/fixture/src"];
  it.each(roots)("%s has no hand-written HTML escaper or stripper", (root) => {
    const base = fileURLToPath(new URL(`../../${root}`, import.meta.url));
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (
          /\.(?:ts|mts|js|mjs|html)$/.test(entry.name) &&
          !/\.(?:test|spec)\.[cm]?[jt]s$/.test(entry.name)
        )
          for (const escaper of handWrittenEscapers(readFileSync(full, "utf8")))
            found.push(`${root}/${relative(base, full)}:${escaper.line}`);
      }
    };
    walk(base);
    expect(found).toEqual([]);
  });
});

describe("the starter site follows the composition and TypeScript rules", () => {
  it("has no audit findings, including the shared example components it uses", async () => {
    const { findings, stats } = await audit(starterSite);
    expect(findings).toEqual([]);
    expect(stats.jsScripts).toBe(0);
    expect(stats.tsScripts).toBeGreaterThan(0);
  });
});
