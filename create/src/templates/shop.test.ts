/**
 * Unit tests for the `shop` template: what it writes, the rules its markup and
 * scripts follow, and the catalog and cart logic of the generated site, which is
 * loaded from a temporary folder and called directly.
 *
 * The rules every template shares (paths, declared folders, shared files) are in
 * `template registry` in scaffold.test.ts; building the site is in
 * scaffold.integration.test.ts and shop.integration.test.ts.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  ADAPTERS,
  SITE_HEADER_CSS,
  type Adapter,
  type TemplateFile,
} from "../scaffold.ts";
import { TEMPLATES, templateNamed } from "../templates.ts";
import { SHOP_BRAND, siteTs } from "./shop/data.ts";
import { SHOP_TEMPLATE } from "./shop.ts";

/** Applies `pattern` until nothing changes, so removing one match cannot leave another behind. */
const stripRepeatedly = (text: string, pattern: RegExp): string => {
  let previous: string;
  do {
    previous = text;
    text = text.replace(pattern, "");
  } while (text !== previous);
  return text;
};

/** The select arrow is an SVG written into the stylesheet as a data URI: no image file and no request. */
const withoutInlineChevron = (css: string): string =>
  css.replaceAll(/url\("data:image\/svg\+xml,[^"]*"\)/g, "");

const filesFor = (adapter?: Adapter, siteName = SHOP_BRAND): TemplateFile[] =>
  SHOP_TEMPLATE.files({ siteName, adapter });

/** Every generated file as text, by path. The template writes no binary files. */
const textFiles = (adapter?: Adapter, siteName?: string): Map<string, string> =>
  new Map(
    filesFor(adapter, siteName).map(([path, data]) => [path, String(data)]),
  );

const file = (path: string, adapter?: Adapter): string => {
  const content = textFiles(adapter).get(path);
  if (content === undefined) throw new Error(`The template has no ${path}`);
  return content;
};

const ANY_ADAPTER = [undefined, ...ADAPTERS] as const;

describe("shop feedback regressions", () => {
  it("uses plain shop branding and inlines the global stylesheet", () => {
    expect(SHOP_BRAND).toBe("shop");
    expect(file("bascik.config.ts")).toContain(
      'inlineStyles: ["src/pages/css/styles.css"]',
    );
    expect(textFiles().has("src/components/home-hero/home-hero.html")).toBe(
      false,
    );
  });

  it("provides an icon-only accessible theme control and pre-paint saved theme", () => {
    const header = file("src/components/site-header/site-header.html");
    expect(header).toMatch(
      /<button[^>]*aria-label="Switch to dark mode"[^>]*data-testid="site-header-theme"[^>]*>/,
    );
    expect(header).toContain('aria-hidden="true"');
    expect(header).toMatch(/\.menu a \{[^}]*text-decoration: none/);
    expect(file("src/components/site-header/site-header.ts")).toContain(
      'localStorage.setItem("shop-theme"',
    );
    expect(file("src/components/site-meta/site-meta.html")).toContain(
      'localStorage.getItem("shop-theme")',
    );
  });

  it("keeps initial content visible and gives detail a viewport-sized desktop panel", () => {
    expect(file("src/pages/css/styles.css")).not.toContain("shop-enter");
    expect(file("src/components/product-art/product-art.html")).not.toContain(
      "art-enter",
    );
    expect(file("src/components/book-detail/book-detail.html")).toContain(
      "100svh",
    );
    for (const field of ["material", "fit", "specification", "availability"]) {
      expect(
        file("catalog/books.ts").match(new RegExp(`${field}:`, "g")),
      ).toHaveLength(8);
      expect(file("src/components/book-detail/book-detail.html")).toContain(
        `data-bascik-prop-${field}`,
      );
      expect(file("src/pages/products/book-page.ts")).toContain(
        `book.${field}`,
      );
    }
  });
});
const COMPONENTS = [
  "site-meta",
  "site-header",
  "site-footer",
  "product-art",
  "book-card",
  "book-catalog",
  "book-detail",
  "cart-list",
  "form-field",
  "checkout-form",
  "order-summary",
  "order-confirmation",
];
const PAGES = [
  "src/pages/index.html",
  "src/pages/products/[slug].html",
  "src/pages/cart.html",
  "src/pages/checkout.html",
  "src/pages/order-confirmed.html",
  "src/pages/404.html",
];

// ─── The generated site's modules, loaded from a temporary folder ─────────────

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(
    tempDirs.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** Write some of the template's files into a new temporary folder, with replacements. */
async function writeSite(
  paths: readonly string[],
  replace: Record<string, string> = {},
  siteName?: string,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bascik-shop-template-"));
  tempDirs.push(root);
  const files = textFiles(undefined, siteName);
  for (const path of paths) {
    const content = replace[path] ?? files.get(path);
    if (content === undefined) throw new Error(`The template has no ${path}`);
    const target = join(root, ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

const load = <T>(root: string, path: string): Promise<T> =>
  import(pathToFileURL(join(root, ...path.split("/"))).href) as Promise<T>;

interface Book {
  slug: string;
  title: string;
  description: string;
  format: string;
  priceCents: number;
  rating: number;
  featured?: boolean;
}

const CATALOG_FILES = ["catalog/books.ts", "src/lib/catalog.ts"];

/** The generated catalog module, with `catalog/books.ts` replaced when `books` is given. */
async function loadCatalog(books?: string): Promise<{ books: Book[] }> {
  const root = await writeSite(
    CATALOG_FILES,
    books === undefined ? {} : { "catalog/books.ts": books },
  );
  return load(root, "src/lib/catalog.ts");
}

/** `catalog/books.ts` with one edit, which must change the file. */
function editedCatalog(find: string | RegExp, replacement: string): string {
  const original = file("catalog/books.ts");
  const edited = original.replace(find, () => replacement);
  expect(edited, `nothing in catalog/books.ts matched ${find}`).not.toBe(
    original,
  );
  return edited;
}

interface CartModule {
  MAX_QUANTITY: number;
  sanitizeCart: (data: unknown, catalog: unknown[]) => unknown[];
  checkCart: (data: unknown, catalog: unknown[]) => Record<string, unknown>;
  addToCart: (lines: unknown[], id: string, quantity?: number) => unknown[];
  setQuantity: (lines: unknown[], id: string, quantity: number) => unknown[];
  priceCart: (
    lines: unknown[],
    catalog: unknown[],
  ) => { lines: unknown[]; totalCents: number };
}

// ─── What the template writes ─────────────────────────────────────────────────

describe("shop template", () => {
  it("is registered under the name shop with the summary --help prints", () => {
    expect(TEMPLATES).toContain(SHOP_TEMPLATE);
    expect(templateNamed("shop")).toBe(SHOP_TEMPLATE);
    expect(templateNamed("SHOP")).toBe(SHOP_TEMPLATE);
    expect(SHOP_TEMPLATE.summary).toBe(
      "A shop: a product catalog, product pages, a cart, and a demo checkout",
    );
    // Nothing beyond the starter's own packages: the site needs no install of its own.
    expect(SHOP_TEMPLATE.dependencies).toBeUndefined();
    expect(SHOP_TEMPLATE.devDependencies).toBeUndefined();
    expect(SHOP_TEMPLATE.scripts).toEqual({
      "db:seed": "node scripts/seed-database.ts",
    });
  });

  it("writes the catalog, the shared logic, every page, and each component with its test", () => {
    const paths = filesFor().map(([path]) => path);
    expect(paths).toEqual(
      expect.arrayContaining([
        "bascik.config.ts",
        "tsconfig.json",
        "scripts/browser-modules.ts",
        "scripts/seed-database.ts",
        "data/racing.sql",
        "catalog/books.ts",
        "src/lib/site.ts",
        "src/lib/catalog.ts",
        "src/lib/catalog.test.ts",
        "src/lib/seo.ts",
        "src/lib/racing-db.ts",
        "src/browser/cart.ts",
        "src/browser/cart.test.ts",
        "src/browser/money.ts",
        "src/browser/money.test.ts",
        "src/pages/css/styles.css",
        "src/pages/products/book-page.ts",
        "e2e/app.spec.ts",
        ...PAGES,
        ...COMPONENTS.flatMap((name) => [
          `src/components/${name}/${name}.html`,
          `src/components/${name}/${name}.test.ts`,
        ]),
      ]),
    );
    // Every component folder is one this test knows, so a new component gets its checks.
    const folders = new Set(
      paths
        .filter((path) => path.startsWith("src/components/"))
        .map((path) => path.split("/")[2]),
    );
    expect([...folders].sort()).toEqual([...COMPONENTS].sort());
  });

  it("brands the store, gives the page room, and matches each product with original art", () => {
    const header = file("src/components/site-header/site-header.html");
    const styles = file("src/pages/css/styles.css");
    const art = file("src/components/product-art/product-art.html");
    const catalog = file("catalog/books.ts");

    expect(file("src/lib/site.ts")).toContain(
      'export const siteName = "shop";',
    );
    expect(header).toContain('import { siteName } from "@/lib/site.ts";');
    expect(styles).toMatch(/\.shop-main\s*\{[^}]*padding:\s*clamp\(/s);
    expect(art).toContain('role="img"');
    expect(art).toContain('data-bascik-attr-data-format="format"');
    expect(art).toContain('data-bascik-attr-data-product="product"');
    for (const [slug, illustration] of [
      ["pit-lane-coach-jacket", "jacket"],
      ["gridline-driver-suit", "suit"],
      ["brake-cooling-duct-kit", "duct"],
      ["aero-display-panel", "panel"],
      ["helmet-number-decal-set", "helmet-decals"],
      ["interval-chronograph", "chronograph"],
      ["door-number-decal-pack", "door-decals"],
      ["wheel-fastener-kit", "fasteners"],
    ]) {
      expect(art).toContain(
        `.artwork[data-product="${slug}"] .${illustration}`,
      );
      expect(art).toContain(`<svg class="${illustration}"`);
    }
    expect(catalog).not.toMatch(/\bauthor\s*:/);
    expect(catalog).not.toMatch(
      /Porsche|Penske|Martini|Hurley Haywood|Paul Newman|Jordan Taylor|Ross Bentley/i,
    );
  });

  it("writes only text, in TypeScript, with no image files", () => {
    for (const [path, data] of filesFor("cloudflare")) {
      expect(typeof data, path).toBe("string");
      expect(path).toMatch(/\.(?:ts|html|css|json|sql)$/);
    }
    const all = [...textFiles("cloudflare")];
    for (const [path, content] of all) {
      if (path.startsWith("e2e/")) continue;
      expect(content.length, path).toBeGreaterThan(0);
      expect(
        /<img\b|url\(|\.(?:jpe?g|webp|gif)\b/.test(
          withoutInlineChevron(content),
        ),
        path,
      ).toBe(false);
    }
  });

  it.each(ANY_ADAPTER)(
    "marks every script tag as TypeScript or loads a .ts file (adapter %s)",
    (adapter) => {
      for (const [path, content] of textFiles(adapter)) {
        if (!path.endsWith(".html")) continue;
        const tags = content.match(/<script\b[^>]*>/gi) ?? [];
        for (const tag of tags) {
          expect(tag, path).toMatch(/type="text\/typescript"|src="[^"]+\.ts"/);
        }
      }
    },
  );

  it("adds the server-priced cart only with an adapter, and no request without one", () => {
    const plain = textFiles();
    expect(plain.has("src/api/cart.ts")).toBe(false);
    for (const [path, content] of plain) {
      expect(content, path).not.toMatch(/\bfetch\(|\/api\//);
    }
    expect(
      plain.get("src/components/order-summary/order-summary.ts"),
    ).toContain("priceCart(cart, books)");

    for (const adapter of ADAPTERS) {
      const hosted = textFiles(adapter);
      const added = [...hosted.keys()].filter((path) => !plain.has(path));
      expect(added).toEqual(["src/api/cart.ts"]);
      expect(
        hosted.get("src/components/order-summary/order-summary.ts"),
      ).toContain('fetch("/api/cart"');
      expect(hosted.get("e2e/app.spec.ts")).toContain("/api/cart");
      // Everything else is the same site.
      const changed = [...plain.keys()].filter(
        (path) => plain.get(path) !== hosted.get(path),
      );
      expect(changed.sort()).toEqual([
        "e2e/app.spec.ts",
        "src/components/order-summary/order-summary.ts",
      ]);
    }
  });

  it("needs no secret, account or outside service", () => {
    for (const [path, content] of textFiles("netlify")) {
      // The only environment the site reads is what Bascik sets for a build.
      for (const [, name] of content.matchAll(/process\.env\.(\w+)/g)) {
        expect(name, path).toMatch(/^BASCIK_/);
      }
      // No URL but the docs link in a comment and the schema.org vocabulary.
      for (const [url] of withoutInlineChevron(content).matchAll(
        /https?:\/\/[^\s"'`)]+/g,
      )) {
        expect(url, path).toMatch(
          /^https:\/\/(?:bascik\.dev\/how-to\/bundling-npm-packages|schema\.org)$/,
        );
      }
      if (path !== "data/racing.sql" && path !== "catalog/books.ts") {
        expect(content, path).not.toMatch(
          /stripe|printful|shopify|paypal|api[_-]?key|secret/i,
        );
      }
    }
  });
});

// ─── Markup rules ─────────────────────────────────────────────────────────────

describe("shop template markup", () => {
  it.each(PAGES)(
    "%s has the shared head, one main landmark, and the header first",
    (path) => {
      const page = file(path);
      expect(page).toMatch(/^<!doctype html>\n<html lang="en">/);
      expect(page).toContain("<site-meta />");
      expect(page.match(/<main\b/g)).toHaveLength(1);
      expect(page).toMatch(/<main\b[^>]*id="main"[^>]*data-testid="/);
      expect(page.indexOf("<site-header />")).toBeLessThan(
        page.indexOf("<main"),
      );
      expect(page.indexOf("<site-footer />")).toBeGreaterThan(
        page.indexOf("</main>"),
      );
      // The title and description come from seo(), never typed into the page.
      expect(page).not.toContain("<title>");
      expect(page).toMatch(/import \{ (?:seo|bookHead) \}/);
    },
  );

  it("keeps the cart, the checkout, the confirmation and the 404 out of search and the sitemap", () => {
    for (const path of [
      "src/pages/cart.html",
      "src/pages/checkout.html",
      "src/pages/order-confirmed.html",
      "src/pages/404.html",
    ]) {
      const page = file(path);
      expect(page, path).toContain(
        '<meta name="bascik-sitemap" content="exclude" />',
      );
      expect(page, path).toContain("noindex: true");
    }
    for (const path of ["src/pages/index.html"]) {
      expect(file(path), path).not.toContain("noindex");
    }
  });

  it("pages read as lists of component tags", () => {
    expect(file("src/pages/index.html")).toContain("data-bascik-server");
    expect(file("src/pages/index.html")).toContain(
      "export default catalogPage",
    );
    expect(file("src/pages/cart.html")).toContain("<cart-list />");
    expect(file("src/pages/checkout.html")).toMatch(
      /<h1>Checkout<\/h1>[\s\S]*<checkout-form \/>\s*<order-summary \/>/,
    );
    expect(file("src/pages/order-confirmed.html")).toContain(
      "<order-confirmation />",
    );
  });

  it("puts the skip link first in the header, hidden by clipping like the default starter's", () => {
    const header = file("src/components/site-header/site-header.html");
    expect(header).toContain(SITE_HEADER_CSS);
    expect(header).toMatch(
      /<header data-testid="site-header">\s*<a href="#main" class="skip-link"/,
    );
    expect(SITE_HEADER_CSS).toMatch(
      /\.skip-link:not\(:focus\) \{[^}]*clip-path: inset\(50%\)/,
    );
  });

  it("leaves each page's description to the page", () => {
    const meta = file("src/components/site-meta/site-meta.html");
    expect(meta).not.toContain('name="description"');
    expect(meta).toContain('<meta charset="UTF-8" />');
    expect(meta).not.toContain('rel="stylesheet"');
  });

  it.each(COMPONENTS.filter((name) => name !== "site-meta"))(
    "<%s> has a semantic root with its data-testid",
    (name) => {
      const html = stripRepeatedly(
        stripRepeatedly(
          file(`src/components/${name}/${name}.html`),
          /<!--[\s\S]*?-->/g,
        ),
        /<style>[\s\S]*?<\/style>/gi,
      );
      const root = /<([a-z]+)\b[^>]*>/.exec(html);
      expect(root?.[0]).toContain(`data-testid="${name}"`);
      // A wrapper <div> is the root only where no element names the job (one form field).
      if (name !== "form-field") expect(root?.[1]).not.toBe("div");
    },
  );

  it("gives every button a type, and every control a test id", () => {
    for (const [path, content] of textFiles("cloudflare")) {
      if (!/\.html$|\/lines\.ts$/.test(path)) continue;
      for (const tag of content.match(/<(?:button|input|select)\b[^>]*>/g) ??
        []) {
        expect(tag, path).toMatch(/data-testid="[a-z-]+"/);
        if (tag.startsWith("<button")) {
          expect(tag, path).toMatch(/type="(?:button|submit)"/);
        }
      }
    }
  });

  it("labels every form control", () => {
    const catalog = file("src/components/book-catalog/listing.ts");
    expect(catalog).toContain('<label>Sort by<select name="sort"');
    expect(catalog).toContain('<label>Category<select name="format"');
    // The select draws its own arrow, inset from the border, in each theme's text color.
    const styles = file("src/pages/css/styles.css");
    const rule = /\.filters select \{([^}]*)\}/.exec(styles)?.[1] ?? "";
    for (const declaration of [
      "appearance: none",
      "min-width: 0",
      "padding: 8px 3rem 8px 12px",
      // A gray fill is for a control that is off.
      "background-color: var(--surface)",
      "background-image: var(--select-chevron)",
      "background-position: right 1rem center",
      "text-overflow: ellipsis",
    ])
      expect(rule).toContain(declaration);
    expect(catalog).toContain(
      '<button type="submit" class="btn btn-ghost" data-testid="book-catalog-apply">',
    );
    expect(
      styles.match(/--select-chevron: url\("data:image\/svg\+xml,/g),
    ).toHaveLength(3);
    expect(styles).toContain("stroke='%23252820'");
    expect(styles.match(/stroke='%23edf1e8'/g)).toHaveLength(2);
    expect(file("src/components/form-field/form-field.html")).toMatch(
      /<label for="input"[^>]*><\/label>[\s\S]*<input id="input" required/,
    );
    // The quantity field sits inside its label, which names the book.
    expect(file("src/components/cart-list/lines.ts")).toMatch(
      /<label class="quantity">\s*Quantity<span class="visually-hidden"> of \$\{book\.title\}<\/span>\s*<input/,
    );
  });

  it("keeps the word on the cart's Remove button centered beside its hidden product name", () => {
    expect(file("src/components/cart-list/cart-list.html")).toMatch(
      /\.line > button \{ gap: 0; \}/,
    );
  });

  it("announces cart and form changes in live regions", () => {
    for (const name of [
      "book-detail",
      "cart-list",
      "order-summary",
      "book-catalog",
    ]) {
      expect(file(`src/components/${name}/${name}.html`), name).toMatch(
        /<p[^>]*role="status"/,
      );
    }
    expect(file("src/components/checkout-form/checkout-form.html")).toMatch(
      /<p id="alert"[^>]*role="alert"/,
    );
  });

  it("keeps script-only controls inert until ready without moving product actions", () => {
    expect(file("src/components/book-catalog/listing.ts")).toContain(
      'method="get"',
    );
    expect(file("src/components/book-catalog/listing.ts")).not.toContain(
      " hidden",
    );
    expect(file("src/components/book-detail/book-detail.html")).toMatch(
      /<button id="add"[^>]*\bdisabled\b/,
    );
    expect(file("src/components/checkout-form/checkout-form.html")).toMatch(
      /<form id="form"[^>]*\bhidden\b/,
    );
    // Hidden with the attribute, which a component's display rule must not undo.
    expect(file("src/pages/css/styles.css")).toContain(
      "[hidden] { display: none !important; }",
    );
  });

  it("draws product-appropriate illustrations without image files", () => {
    const art = file("src/components/product-art/product-art.html");
    expect(art).toMatch(
      /<span class="artwork" role="img" data-bascik-attr-aria-label="label"/,
    );
    expect(art).toContain('data-bascik-attr-data-product="product"');
    expect(art).toContain(
      '.artwork[data-product="pit-lane-coach-jacket"] .jacket',
    );
    expect(art).toContain(
      '.artwork[data-product="gridline-driver-suit"] .suit',
    );
    expect(art).toContain(
      '.artwork[data-product="interval-chronograph"] .chronograph',
    );
    expect(file("src/components/product-art/art.ts")).toContain(
      "const label = `${book.title} product illustration`;",
    );
    expect(file("src/components/product-art/art.ts")).toContain(
      'data-bascik-prop-product="${book.slug}"',
    );
  });

  it("labels the end of the checkout as a demo and says where a payment provider goes", () => {
    expect(
      file("src/components/order-confirmation/order-confirmation.html"),
    ).toContain("No payment is taken; connect a payment provider here.");
    expect(
      file("src/components/order-confirmation/order-confirmation.html"),
    ).toContain("src/components/checkout-form/checkout-form.ts");
    const submit = file("src/components/checkout-form/checkout-form.ts");
    expect(submit).toContain("Connect a payment provider here.");
    expect(submit).toContain('window.location.assign("/order-confirmed")');
    expect(file("src/components/checkout-form/checkout-form.html")).toContain(
      "No payment is taken",
    );
  });
});

// ─── Escaping and markup built in code ────────────────────────────────────────

describe("shop template output safety", () => {
  it("never builds markup in the browser or escapes by hand", () => {
    for (const [path, content] of textFiles("cloudflare")) {
      expect(content, path).not.toMatch(
        /innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment/,
      );
      expect(content, path).not.toMatch(
        /&amp;|&lt;|escapeHtml|\.replace\(\/[&<]/,
      );
    }
  });

  it("builds every piece of markup from data with html from @bascik/bascik/html", () => {
    const builders = [...textFiles("cloudflare")].filter(
      ([path, content]) =>
        path.endsWith(".ts") &&
        !path.endsWith(".test.ts") &&
        !path.startsWith("e2e/") &&
        /html`/.test(content),
    );
    expect(builders.map(([path]) => path).sort()).toEqual([
      "src/components/book-card/card.ts",
      "src/components/book-catalog/listing.ts",
      "src/components/cart-list/lines.ts",
      "src/components/order-summary/lines.ts",
      "src/components/product-art/art.ts",
      "src/lib/seo.ts",
      "src/pages/products/book-page.ts",
    ]);
    for (const [path, content] of builders) {
      expect(content, path).toMatch(
        /import \{ html,[^}]*\} from "@bascik\/bascik\/html";/,
      );
      // An interpolated value only ever sits in an html template.
      expect(content, path).not.toMatch(/\.join\(/);
    }
    // No browser script imports the helper: it runs in Node.
    for (const name of [
      "site-header",
      "book-detail",
      "cart-list",
      "checkout-form",
      "order-summary",
    ]) {
      expect(
        file(`src/components/${name}/${name}.ts`, "cloudflare"),
        name,
      ).not.toContain("@bascik/bascik");
    }
  });

  it("browser scripts write text, never markup, from what the cart holds", () => {
    for (const name of ["book-detail", "cart-list", "order-summary"]) {
      const script = file(`src/components/${name}/${name}.ts`, "cloudflare");
      expect(script, name).toContain("textContent");
      expect(script, name).not.toMatch(/createElement|cloneNode/);
    }
    expect(file("src/components/site-header/cart-count.ts")).toContain(
      "textContent",
    );
  });

  it.each([
    `Porsche & Sons "Racing" <script>alert(1)</script>`,
    "</script><img src=x onerror=alert(1)>",
    "back\\slash `tick` ${dollar}",
    "line\nbreakseparator",
  ])(
    "misuse: writes the site name %j once, as a string literal",
    async (siteName) => {
      const files = textFiles(undefined, siteName);
      expect(files.get("src/lib/site.ts")).toContain(
        `export const siteName = ${JSON.stringify(SHOP_BRAND)};`,
      );
      // The template brand is fixed; the site module still safely serializes a later edit.
      expect(siteTs(siteName)).toContain(
        `export const siteName = ${JSON.stringify(siteName)};`,
      );
      const root = await writeSite(
        ["src/lib/site.ts"],
        { "src/lib/site.ts": siteTs(siteName) },
        siteName,
      );
      const site = await load<{ siteName: string }>(root, "src/lib/site.ts");
      expect(site.siteName).toBe(siteName);
    },
  );

  it("prints the site name through html in the header, the footer and every title", () => {
    for (const path of [
      "src/components/site-header/site-header.html",
      "src/components/site-footer/site-footer.html",
    ]) {
      const component = file(path);
      expect(component).toContain('import { siteName } from "@/lib/site.ts";');
      expect(component).toMatch(
        /export default \(\) => html`[^`]*\$\{siteName\}`/,
      );
    }
    expect(file("src/lib/seo.ts")).toContain(
      "const title = `${options.title} - ${siteName}`;",
    );
  });
});

// ─── The catalog ──────────────────────────────────────────────────────────────

describe("shop template catalog", () => {
  it("has six to eight racing products with whole-cent prices and unique slugs", async () => {
    const { books } = await loadCatalog();
    expect(books.length).toBeGreaterThanOrEqual(6);
    expect(books.length).toBeLessThanOrEqual(8);
    expect(new Set(books.map((book) => book.slug)).size).toBe(books.length);
    expect(new Set(books.map((book) => book.title)).size).toBe(books.length);
    for (const book of books) {
      expect(Number.isInteger(book.priceCents), book.slug).toBe(true);
      expect(book.priceCents, book.slug).toBeGreaterThan(0);
      expect(book.rating, book.slug).toBeGreaterThanOrEqual(0);
      expect(book.rating, book.slug).toBeLessThanOrEqual(5);
      expect(["Racewear", "Parts", "Accessories"]).toContain(book.format);
      for (const text of [book.title, book.description]) {
        expect(text.trim().length, book.slug).toBeGreaterThan(0);
        // Nothing borrowed from this repository's own names.
        expect(text, book.slug).not.toMatch(/bascik|merch/i);
      }
      // A description doubles as the page's meta description.
      expect(book.description.length, book.slug).toBeGreaterThanOrEqual(50);
      expect(book.description.length, book.slug).toBeLessThanOrEqual(160);
    }
    expect(books.filter((book) => book.featured)).toHaveLength(3);
  });

  it("the E2E spec's sample products and totals match the catalog", async () => {
    const { books } = await loadCatalog();
    const spec = file("e2e/app.spec.ts");
    expect(spec).toContain(`const PRODUCT_COUNT = ${books.length};`);
    const price = (slug: string): number =>
      books.find((book) => book.slug === slug)!.priceCents;
    expect(price("pit-lane-coach-jacket")).toBe(24000);
    expect(price("aero-display-panel")).toBe(14999);
    expect(Math.min(...books.map((book) => book.priceCents))).toBe(8500);
    expect(Math.max(...books.map((book) => book.priceCents))).toBe(32000);
    expect(books.filter((book) => book.format === "Parts")).toHaveLength(4);
  });

  it("makes one page per book from the catalog with a dynamic route", () => {
    const page = file("src/pages/products/[slug].html");
    expect(page).toMatch(
      /<script data-bascik-routes type="text\/typescript">\s*import \{ books \} from "@\/lib\/catalog\.ts";/,
    );
    expect(page).toContain(
      "books.map((book) => ({ params: { slug: book.slug } }))",
    );
    const helper = file("src/pages/products/book-page.ts");
    expect(helper).toContain('"@type": "Product"');
    expect(helper).toContain("price: (book.priceCents / 100).toFixed(2),");
    expect(helper).toContain("<book-detail");
  });

  it("formats prices from whole cents with Intl.NumberFormat", async () => {
    const root = await writeSite(["src/browser/money.ts"]);
    const { formatCents } = await load<{
      formatCents: (cents: number) => string;
    }>(root, "src/browser/money.ts");
    expect(file("src/browser/money.ts")).toContain("new Intl.NumberFormat(");
    expect(formatCents(1499)).toBe("$14.99");
    expect(formatCents(8500 * 2 + 32000)).toBe("$490.00");
    expect(formatCents(0)).toBe("$0.00");
  });

  it("misuse: an item with a missing description fails, naming the item and field", async () => {
    await expect(
      loadCatalog(
        editedCatalog(
          /\n\s+description:\s*\n\s+"A relaxed-fit one-piece suit in durable cotton twill, finished with a subtle contrast seam\.",/,
          "",
        ),
      ),
    ).rejects.toThrow(
      'catalog/books.ts: item 2 ("gridline-driver-suit") is missing "description".',
    );
    await expect(
      loadCatalog(editedCatalog('title: "Wheel Fastener Kit"', 'title: ""')),
    ).rejects.toThrow('item 8 ("wheel-fastener-kit") is missing "title".');
  });

  it("misuse: an item with no slug is named by its title", async () => {
    await expect(
      loadCatalog(editedCatalog(/\n\s+slug: "brake-cooling-duct-kit",/, "")),
    ).rejects.toThrow('item 3 ("Brake Cooling Duct Kit") is missing "slug".');
  });

  it.each([
    ["negative", "-1650"],
    ["zero", "0"],
    ["not a whole number of cents", "16.5"],
    ["a string", '"1650"'],
    ["not a number", "Number.NaN"],
  ])(
    "misuse: a price that is %s fails, naming the item",
    async (_kind, price) => {
      await expect(
        loadCatalog(editedCatalog("priceCents: 16500", `priceCents: ${price}`)),
      ).rejects.toThrow(
        /catalog\/books\.ts: item 2 \("gridline-driver-suit"\) needs "priceCents" as a whole number of cents above zero/,
      );
    },
  );

  it("misuse: a duplicate slug fails, naming the second item", async () => {
    await expect(
      loadCatalog(
        editedCatalog(
          'slug: "pit-lane-coach-jacket"',
          'slug: "gridline-driver-suit"',
        ),
      ),
    ).rejects.toThrow(
      'catalog/books.ts: item 2 ("gridline-driver-suit") repeats the slug of an earlier item.',
    );
  });

  it("misuse: a slug that would not make a URL, or an unknown format, fails", async () => {
    await expect(
      loadCatalog(
        editedCatalog(
          'slug: "wheel-fastener-kit"',
          'slug: "Wheel Fastener Kit"',
        ),
      ),
    ).rejects.toThrow('item 8 ("Wheel Fastener Kit") has a slug that is not');
    await expect(
      loadCatalog(editedCatalog('format: "Racewear"', 'format: "Audiobook"')),
    ).rejects.toThrow(
      /item 1 .* needs "format" to be one of: Racewear, Parts, Accessories\./,
    );
  });
});

// ─── The cart ─────────────────────────────────────────────────────────────────

describe("shop template cart", () => {
  const catalog = [
    { slug: "alpha", priceCents: 1499 },
    { slug: "beta", priceCents: 850 },
  ];
  const loadCart = async (): Promise<CartModule> =>
    load(await writeSite(["src/browser/cart.ts"]), "src/browser/cart.ts");

  it("treats anything stored that is not a cart as an empty cart", async () => {
    const { sanitizeCart } = await loadCart();
    for (const data of [null, undefined, "{not json", 42, {}, { lines: [] }]) {
      expect(sanitizeCart(data, catalog)).toEqual([]);
    }
  });

  it("drops unknown products and quantities that are zero, negative, fractional or huge", async () => {
    const { sanitizeCart } = await loadCart();
    expect(
      sanitizeCart(
        [
          { id: "no-such-product", quantity: 1 },
          { id: "__proto__", quantity: 1 },
          { id: "alpha", quantity: 0 },
          { id: "alpha", quantity: -2 },
          { id: "alpha", quantity: 1.5 },
          { id: "alpha", quantity: "3" },
          { id: "alpha", quantity: 1e12 },
          null,
          { id: "beta", quantity: 2, priceCents: 1 },
        ],
        catalog,
      ),
    ).toEqual([{ id: "beta", quantity: 2 }]);
  });

  it("changes quantities within bounds", async () => {
    const { MAX_QUANTITY, addToCart, setQuantity } = await loadCart();
    const cart = [{ id: "alpha", quantity: 2 }];
    expect(setQuantity(cart, "alpha", 0)).toEqual([]);
    expect(setQuantity(cart, "alpha", -5)).toEqual([]);
    expect(setQuantity(cart, "alpha", 1e9)).toEqual([
      { id: "alpha", quantity: MAX_QUANTITY },
    ]);
    expect(setQuantity(cart, "alpha", 2.5)).toEqual(cart);
    expect(addToCart(cart, "alpha", 1e9)).toEqual([
      { id: "alpha", quantity: MAX_QUANTITY },
    ]);
    expect(addToCart(cart, "alpha", -1)).toEqual(cart);
  });

  it("prices from the catalog only, in whole cents", async () => {
    const { priceCart } = await loadCart();
    expect(
      priceCart(
        [
          { id: "alpha", quantity: 3, priceCents: 1 },
          { id: "gone", quantity: 1 },
        ],
        catalog,
      ),
    ).toEqual({
      lines: [{ id: "alpha", quantity: 3, unitCents: 1499, lineCents: 4497 }],
      totalCents: 4497,
    });
  });

  it("the server's check refuses bad input without repeating it", async () => {
    const { checkCart } = await loadCart();
    expect(checkCart("alpha", catalog)).toEqual({
      error: '"lines" must be an array.',
    });
    const refused = checkCart([{ id: "<b>", quantity: 1 }], catalog);
    expect(refused).toEqual({
      error: "Line 1 names a product that is not in the catalog.",
    });
    expect(checkCart([{ id: "alpha", quantity: -1 }], catalog)).toHaveProperty(
      "error",
    );
    expect(
      checkCart(
        Array.from({ length: 51 }, () => ({ id: "alpha", quantity: 1 })),
        catalog,
      ),
    ).toHaveProperty("error");
  });

  it("guards storage that is missing, blocked or damaged", () => {
    const cart = file("src/browser/cart.ts");
    // Reading the global can itself throw, and so can getItem, setItem and JSON.parse.
    expect(cart).toMatch(
      /try \{\s*return globalThis\.localStorage;\s*\} catch/,
    );
    expect(cart).toMatch(
      /export function loadCart[\s\S]*?try \{[\s\S]*?JSON\.parse\(saved\)[\s\S]*?\} catch \{\s*return \[\];/,
    );
    expect(cart).toMatch(
      /export function saveCart[\s\S]*?try \{[\s\S]*?setItem[\s\S]*?\} catch \{\s*return false;/,
    );
  });

  it("the API route validates on the server and prices from the server's catalog", () => {
    const route = file("src/api/cart.ts", "netlify");
    expect(route).toContain("export const POST = async");
    expect(route).toContain("await request.json()");
    expect(route).toContain(
      "checkCart((body as { lines?: unknown }).lines, books)",
    );
    expect(route).toContain("priceCart(checked.lines, books)");
    expect(route).toContain("{ status: 400 }");
  });

  it("publishes the browser's modules from the same sources the tests and the server use", () => {
    const publish = file("scripts/browser-modules.ts");
    for (const source of [
      "catalog/books.ts",
      "src/browser/cart.ts",
      "src/browser/money.ts",
    ]) {
      expect(publish).toContain(`"${source}"`);
      // A published module is served as written, so it imports nothing at run time.
      expect(file(source)).not.toMatch(/^import (?!type )/m);
    }
    expect(publish).toContain("process.env.BASCIK_OUT_DIR");
    expect(file("bascik.config.ts")).toContain(
      'script: "scripts/browser-modules.ts"',
    );
    const tsconfig = JSON.parse(file("tsconfig.json")) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(tsconfig.compilerOptions.paths).toMatchObject({
      "/js/books.js": ["./catalog/books.ts"],
      "/js/cart.js": ["./src/browser/cart.ts"],
      "/js/money.js": ["./src/browser/money.ts"],
    });
    // Every /js/ import in a browser script names a module that is published.
    for (const [path, content] of textFiles("cloudflare")) {
      for (const [, name] of content.matchAll(/from "\/js\/([\w-]+\.js)"/g)) {
        expect(publish, path).toContain(`"${name}":`);
      }
    }
  });
});
