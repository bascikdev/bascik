// Unit tests for the pure functions in the public agent skills' scripts and the starter site's helpers.
// The end-to-end checks (copy, build, lint, audit) are in examples.integration.test.ts.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  componentTagOf,
  destinationFor,
  loadBundle,
  missingSiteFacts,
  selectFiles,
  withLibImports,
} from "../../skills/bascik/scripts/add-example.mjs";
import { auditConfig } from "../../skills/bascik-config/scripts/audit-config.mjs";
import {
  analyzeTemplate,
  tagNameProblem,
} from "../../skills/bascik/scripts/lib/components.mjs";
import {
  auditPages,
  inspectPage,
  pagePathOf,
  siteUrlFromEnv,
} from "../../skills/bascik-seo/scripts/audit-seo.mjs";
import {
  checkSite,
  extractLinks,
  fileFor,
  resolveLink,
  siteOriginOf,
} from "../../skills/bascik/scripts/check-links.mjs";
import {
  analyzeTokens,
  cssOf,
  propertiesSetInMarkup,
} from "../../skills/bascik-components/scripts/check-tokens.mjs";
import {
  postSource,
  slugify,
} from "../../skills/bascik-scripts/scripts/new-post.mjs";
import { createExamplesBundle } from "../../docs/scripts/examples-bundle.ts";

const examplesDir = fileURLToPath(new URL("../../examples", import.meta.url));
const starterDir = join(examplesDir, "starter-site");

// The starter site's .ts helpers live outside docs/ (outside this tsconfig's rootDir), so load them by computed path.
const starter = (path: string): Promise<any> => import(join(starterDir, path));
const posts = await starter("src/lib/posts.ts");
const { groupByTag, parseFrontMatter, postList, toPost } = posts;
const { isCurrent, navLinks } = await import(
  join(examplesDir, "components/site-header/links.ts")
);
const { footerLinks } = await import(
  join(examplesDir, "components/site-footer/links.ts")
);
const { absoluteUrl, jsonLd, seo } = await starter("src/lib/seo.ts");
const bundle = await createExamplesBundle(examplesDir);

// create-bascik's sources, outside this tsconfig too.
const { TEMPLATES } = await import(
  fileURLToPath(new URL("../../create/src/templates.ts", import.meta.url))
);
/** The src/lib/site.ts a new project made from this template has. */
const siteFileOf = (template: string): string =>
  TEMPLATES.find(({ name }: { name: string }) => name === template)
    .files({ siteName: "Harbor Lane Books" })
    .find(([path]: [string]) => path === "src/lib/site.ts")[1];
const templatesWithoutSite = [
  "docs",
  "landing",
  "portfolio",
  "shop",
  "reports",
  "dashboard",
];

type TagGroup = { tag: string; posts: Array<{ slug: string }> };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("add-example", () => {
  const layout = {
    root: "/p",
    componentRoot: "/p/src/components",
    pagesDir: "/p/src/pages",
    importRoot: "/p/src",
    apiDir: "/p/src/api",
  };

  const site = { name: "starter-site", kind: "site" };
  const component = { name: "tab-group", kind: "component" };
  const picked = (references: string[]) =>
    selectFiles(bundle, references).map(
      ({
        example,
        file,
      }: {
        example: { name: string };
        file: { path: string };
      }) => `${example.name}/${file.path}`,
    );

  it("the starter site declares @bascik/bascik and @bascik/language-server with the ranges create-bascik uses, so `bascik --check` runs the per-file checks", () => {
    const starterPackage = JSON.parse(
      readFileSync(join(starterDir, "package.json"), "utf8"),
    );
    const scaffold = readFileSync(
      join(examplesDir, "../create/src/scaffold.ts"),
      "utf8",
    );
    // The scaffold names each first-party range through a constant.
    expect(scaffold).toMatch(
      /"@bascik\/language-server":\s*LANGUAGE_SERVER_RANGE,/,
    );
    expect(scaffold).toMatch(/"@bascik\/bascik":\s*BASCIK_RANGE,/);
    const starterRanges = {
      ...starterPackage.dependencies,
      ...starterPackage.devDependencies,
    };
    for (const [name, constant] of [
      ["@bascik/language-server", "LANGUAGE_SERVER_RANGE"],
      ["@bascik/bascik", "BASCIK_RANGE"],
    ]) {
      const range = new RegExp(`export const ${constant} = "([^"]+)"`).exec(
        scaffold,
      )?.[1];
      expect(range, constant).toBeTruthy();
      expect(starterRanges[name], name).toBe(range);
    }
  });

  it("maps site folders to the project folders from its config", () => {
    expect(destinationFor(component, "tab-group.html", layout)).toBe(
      join("/p/src/components", "tab-group", "tab-group.html"),
    );
    expect(
      destinationFor(site, "src/components/site-head/site-head.html", layout),
    ).toBe(join("/p/src/components", "site-head/site-head.html"));
    expect(
      destinationFor(site, "src/pages/blog/[slug]/index.html", layout),
    ).toBe(join("/p/src/pages", "blog/[slug]/index.html"));
    expect(destinationFor(site, "src/lib/seo.ts", layout)).toBe(
      join("/p/src", "lib", "seo.ts"),
    );
    expect(destinationFor(site, "src/api/contact.ts", layout)).toBe(
      join("/p/src/api", "contact.ts"),
    );
    expect(destinationFor(site, "scripts/feed.ts", layout)).toBe(
      join("/p", "scripts/feed.ts"),
    );
    expect(destinationFor(site, "content/posts/a.md", layout)).toBe(
      join("/p", "content/posts/a.md"),
    );
  });

  it("names the component an .html destination under the component root defines, in either layout", () => {
    const root = layout.componentRoot;
    expect(
      componentTagOf(join(root, "site-header/site-header.html"), root),
    ).toBe("site-header");
    expect(componentTagOf(join(root, "site-header.html"), root)).toBe(
      "site-header",
    );
    expect(componentTagOf(join(root, "ui/Tab-Group.HTML"), root)).toBe(
      "tab-group",
    );
    expect(
      componentTagOf(join(root, "site-header/links.ts"), root),
    ).toBeUndefined();
    expect(
      componentTagOf(join("/p/src/pages", "index.html"), root),
    ).toBeUndefined();
    expect(
      componentTagOf(join("/p/src", "..components/x.html"), root),
    ).toBeUndefined();
  });

  it("prints the config, package.json, and README instead of copying them", () => {
    for (const file of [
      "bascik.config.ts",
      "bascik.config.js",
      "package.json",
      "README.md",
    ]) {
      expect(destinationFor(site, file, layout)).toBeUndefined();
    }
  });

  it("refuses paths that would escape the project", () => {
    for (const file of [
      "../x.html",
      "/etc/passwd",
      "src/../../x",
      "a//b",
      "./a",
    ]) {
      expect(() => destinationFor(site, file, layout)).toThrow(/unsafe path/);
    }
  });

  it("selects a component, a site file, or a site folder, and adds the components they use", () => {
    expect(picked(["tab-group"])).toEqual(["tab-group/tab-group.html"]);
    expect(picked(["starter-site/src/lib/seo.ts"])).toEqual([
      "starter-site/src/lib/seo.ts",
    ]);
    const contact = picked(["starter-site/src/pages/contact.html"]);
    expect(contact).toContain("contact-form/contact-form.html");
    expect(contact).toContain(
      "starter-site/src/components/site-head/site-head.html",
    );
    // Site files only: no package.json, config, or README. The posts folder the blog reads comes with it.
    expect(
      picked(["starter-site/src/pages/blog"]).every(
        (ref: string) =>
          !ref.startsWith("starter-site/") ||
          ref.startsWith("starter-site/src/") ||
          ref.startsWith("starter-site/content/posts/"),
      ),
    ).toBe(true);
  });

  it("copies a form with the route it posts to and that route's store, and a page that uses the form with all three", () => {
    const whole = [
      "contact-form/contact-form.html",
      "starter-site/src/api/contact.ts",
      "starter-site/src/lib/messages.ts",
    ];
    expect(picked(["contact-form"])).toEqual(whole);
    expect(picked(["starter-site/src/pages/contact.html"])).toEqual(
      expect.arrayContaining(whole),
    );
  });

  it("misuse: a form whose route the bundle does not have is refused, never copied alone", () => {
    const form = bundle.examples.find((e) => e.name === "contact-form")!;
    for (const examples of [
      [form],
      [form, { ...form, name: "starter-site", kind: "site", files: [] }],
    ])
      expect(() =>
        selectFiles({ version: 1, examples }, ["contact-form"]),
      ).toThrow(
        /contact-form\.html needs starter-site\/src\/api\/contact\.ts, which the examples bundle does not have/,
      );
  });

  it("points a route's lib imports at the project's lib folder, wherever directory.api and importRoot are", () => {
    const route =
      'import { a } from "../lib/a.ts";\nimport { b } from "@bascik/bascik/html";\n// see ../lib/a.ts';
    const importOf = (apiDir: string, importRoot: string) =>
      withLibImports(route, join(apiDir, "contact.ts"), {
        ...layout,
        importRoot,
      });
    expect(importOf("/p/src/api", "/p/src")).toBe(route);
    expect(importOf("/p/server/api", "/p/src")).toBe(
      route.replace('"../lib/', '"../../src/lib/'),
    );
    expect(importOf("/p/api", "/p")).toBe(route);
    expect(importOf("/p", "/p")).toBe(route.replace('"../lib/', '"./lib/'));
  });

  it("copies the @/lib modules a page imports, so a copied page builds, not only passes --check", () => {
    expect(picked(["starter-site/src/pages/blog"])).toEqual(
      expect.arrayContaining([
        "starter-site/src/lib/posts.ts",
        "starter-site/src/lib/seo.ts",
      ]),
    );
    expect(picked(["starter-site/src/pages/blog/index.html"])).toEqual(
      expect.arrayContaining([
        "starter-site/src/lib/posts.ts",
        "starter-site/src/lib/seo.ts",
      ]),
    );
    expect(picked(["starter-site/src/pages/about.html"])).toContain(
      "starter-site/src/lib/seo.ts",
    );
  });

  it("copies the content folder a copied helper reads by its literal path", () => {
    const refs = picked(["starter-site/src/pages/blog/index.html"]);
    expect(refs).toContain("starter-site/content/posts/hello-world.md");
  });

  describe("imports in a copied file", () => {
    const fileOf = (path: string, content: string) => ({
      path,
      content,
      uses: [],
    });
    const fake = (files: Array<[string, string]>) => ({
      version: 1,
      examples: [
        {
          name: "s",
          kind: "site",
          title: "S",
          description: "d",
          docs: "x",
          files: files.map(([path, content]) => fileOf(path, content)),
        },
      ],
    });
    const select = (files: Array<[string, string]>, ref: string) =>
      selectFiles(fake(files), [ref]).map(
        ({ file }: { file: { path: string } }) => file.path,
      );

    it("follows imports through modules, relative and @/ alike, without the extension too", () => {
      const out = select(
        [
          [
            "src/pages/a.html",
            '<script data-bascik-build>import { a } from "@/lib/a";</script>',
          ],
          ["src/lib/a.ts", 'import { b } from "./b.ts"; export const a = b;'],
          ["src/lib/b.ts", 'export * from "../util/c.js";'],
          ["src/util/c.js", "export const c = 1;"],
          ["src/lib/unused.ts", "export const u = 1;"],
        ],
        "s/src/pages/a.html",
      );
      expect(out.sort()).toEqual([
        "src/lib/a.ts",
        "src/lib/b.ts",
        "src/pages/a.html",
        "src/util/c.js",
      ]);
    });

    it("misuse: an import cycle terminates and lists each file once", () => {
      const out = select(
        [
          ["src/lib/a.ts", 'import "./b.ts";'],
          ["src/lib/b.ts", 'import "./a.ts";'],
        ],
        "s/src/lib/a.ts",
      );
      expect(out.sort()).toEqual(["src/lib/a.ts", "src/lib/b.ts"]);
    });

    it("misuse: packages, node: builtins, URLs, and imports that leave the example are not copied or followed", () => {
      const out = select(
        [
          [
            "src/lib/a.ts",
            'import m from "marked"; import f from "node:fs"; import u from "https://x.test/a.js"; import e from "../../../etc/passwd"; import n from "@/lib/missing.ts"; import h from "@bascik/bascik/html";',
          ],
        ],
        "s/src/lib/a.ts",
      );
      expect(out).toEqual(["src/lib/a.ts"]);
    });

    it("misuse: a dynamic import() and a type-only import are followed too", () => {
      const out = select(
        [
          [
            "src/lib/a.ts",
            'import type { T } from "./t.ts"; const m = await import("./d.ts");',
          ],
          ["src/lib/t.ts", "export type T = 1;"],
          ["src/lib/d.ts", "export {};"],
        ],
        "s/src/lib/a.ts",
      );
      expect(out.sort()).toEqual([
        "src/lib/a.ts",
        "src/lib/d.ts",
        "src/lib/t.ts",
      ]);
    });
  });

  it("lists each file once and rejects unknown names and paths", () => {
    const refs = picked([
      "contact-form",
      "starter-site/src/pages/contact.html",
    ]);
    expect(new Set(refs).size).toBe(refs.length);
    expect(() => selectFiles(bundle, ["nope"])).toThrow(
      /no example named "nope"/,
    );
    expect(() => selectFiles(bundle, ["tab-group/missing.html"])).toThrow(
      /no file or folder/,
    );
  });

  it("rejects a bundle version it does not understand", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "bascik-bundle-"));
    const file = join(dir, "examples.json");
    writeFileSync(file, JSON.stringify({ version: 2, examples: [] }));
    try {
      await expect(loadBundle(file)).rejects.toThrow(
        /not a supported examples bundle/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("a source that does not hold the examples bundle", () => {
    const dirs: string[] = [];
    afterAll(() => {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });
    const goodExample = {
      name: "book-card",
      kind: "component",
      description: "A book with its author and rating.",
      docs: "/example-components/book-card",
      files: [
        {
          path: "book-card/book-card.html",
          content: "<article></article>",
          uses: [],
        },
      ],
    };
    const signInPage =
      "<!doctype html>\n<html><head><title>Sign in</title></head><body><form></form></body></html>\n";
    const fileWith = (name: string, content: string) => {
      const dir = mkdtempSync(join(tmpdir(), "bascik-bundle-"));
      dirs.push(dir);
      const file = join(dir, name);
      writeFileSync(file, content);
      return file;
    };
    const messageOf = async (source: string): Promise<string> => {
      const error = await loadBundle(source).then(
        () => undefined,
        (reason: Error) => reason,
      );
      expect(error, `${source} should be rejected`).toBeInstanceOf(Error);
      return error!.message;
    };

    it("misuse: an HTML file names the file and says it is a web page, without the parser's message", async () => {
      const file = fileWith("page.html", signInPage);
      const message = await messageOf(file);
      expect(message).toContain(file);
      expect(message).toContain("does not hold the examples bundle");
      expect(message).toContain("HTML page");
      expect(message).not.toMatch(/Unexpected token|is not valid JSON/);
    });

    it("misuse: a URL that answers 200 with a sign-in page names the URL", async () => {
      const url = "https://docs.example.test/assets/examples.json";
      vi.stubGlobal("fetch", async () => new Response(signInPage));
      const message = await messageOf(url);
      expect(message).toContain(url);
      expect(message).toContain("does not hold the examples bundle");
      expect(message).toContain("HTML page");
      expect(message).not.toMatch(/Unexpected token|is not valid JSON/);
    });

    it.each([
      ["an empty file", "", "it is empty"],
      ["plain text", "Not Found", "it is not JSON"],
      ["cut-off JSON", '{"version":1,"examples":[', "it is not JSON"],
    ])(
      "misuse: %s names the file and says what it holds",
      async (_label, content, reason) => {
        const file = fileWith("examples.json", content);
        const message = await messageOf(file);
        expect(message).toContain(file);
        expect(message).toContain(
          `does not hold the examples bundle: ${reason}.`,
        );
        expect(message).not.toMatch(/Unexpected|is not valid JSON/);
      },
    );

    it.each([
      ["null", "null"],
      ["a string", '"book-card"'],
      ["an array", '[{"name":"book-card"}]'],
      ["another JSON file", '{"name":"bookshop","dependencies":{}}'],
      ["a version with no examples list", '{"version":1}'],
      ["examples that are not a list", '{"version":1,"examples":{}}'],
      ["an entry that is not an example", '{"version":1,"examples":[7]}'],
      [
        "an example with no files",
        '{"version":1,"examples":[{"name":"book-card","kind":"component"}]}',
      ],
    ])(
      "misuse: %s is JSON but not a bundle, and the message says so",
      async (_label, content) => {
        const file = fileWith("examples.json", content);
        const message = await messageOf(file);
        expect(message).toContain(file);
        expect(message).toContain("does not hold the examples bundle");
        expect(message).not.toMatch(/version undefined|Update the skills/);
      },
    );

    it.each([
      ["an entry that is not an example", [7], "an example has no name"],
      [
        "an unknown kind",
        [{ ...goodExample, kind: "widget" }],
        "book-card is neither a component nor a site",
      ],
      [
        "no description",
        [{ ...goodExample, description: undefined }],
        "book-card has no description",
      ],
      [
        "no docs page",
        [{ ...goodExample, docs: undefined }],
        "book-card has no docs page",
      ],
      [
        "files that are not a list",
        [{ ...goodExample, files: "book-card.html" }],
        "book-card has no list of files",
      ],
      [
        "a file with no content",
        [{ ...goodExample, files: [{ path: "book-card.html", uses: [] }] }],
        "a file of book-card lacks its path, content or uses, or its needs are not a list",
      ],
      [
        "a file whose needs are not a list",
        [
          {
            ...goodExample,
            files: [
              { path: "book-card.html", content: "x", uses: [], needs: "x" },
            ],
          },
        ],
        "a file of book-card lacks its path, content or uses, or its needs are not a list",
      ],
    ])(
      "misuse: %s names the example and what it lacks",
      async (_label, examples, reason) => {
        const file = fileWith(
          "examples.json",
          JSON.stringify({ version: 1, examples }),
        );
        const message = await messageOf(file);
        expect(message).toContain(file);
        expect(message).toContain(
          `its examples are not in the form this script reads (${reason})`,
        );
      },
    );

    it("a newer bundle version still says to update the skills, naming the version", async () => {
      const file = fileWith(
        "examples.json",
        JSON.stringify({ version: 2, examples: [] }),
      );
      const message = await messageOf(file);
      expect(message).toContain(file);
      expect(message).toContain("version 2");
      expect(message).toContain("Update the skills");
    });

    it("misuse: the CLI prints one line naming the source and exits 1", () => {
      const file = fileWith("page.html", signInPage);
      const result = spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL(
              "../../skills/bascik/scripts/add-example.mjs",
              import.meta.url,
            ),
          ),
          "--list",
          "--source",
          file,
        ],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr.trim().split("\n")).toHaveLength(1);
      expect(result.stderr).toContain(
        `add-example: ${file} does not hold the examples bundle`,
      );
      expect(result.stderr).not.toContain("Unexpected token");
    });
  });

  describe("the CLI with a site whose component already exists elsewhere", () => {
    const header = `<header data-testid="site-header"><a href="/">Milk frother</a></header>\n`;
    const siteBundle = {
      version: 1,
      examples: [
        {
          name: "mini-site",
          kind: "site",
          docs: "https://github.com/bascikdev/bascik",
          description: "A one-page site.",
          files: [
            {
              path: "src/pages/index.html",
              content: "<site-header />\n",
              uses: ["site-header"],
            },
            {
              path: "src/components/site-header/site-header.html",
              content: header,
              uses: [],
            },
          ],
        },
      ],
    };
    const addSite = (existing: string) => {
      const root = mkdtempSync(join(tmpdir(), "bascik-add-example-"));
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ dependencies: { "@bascik/bascik": "*" } }),
      );
      writeFileSync(join(root, "bundle.json"), JSON.stringify(siteBundle));
      // The flat layout new-component.mjs --flat writes: src/components/<name>.html.
      mkdirSync(join(root, "src/components"), { recursive: true });
      writeFileSync(join(root, "src/components/site-header.html"), existing);
      const result = spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL(
              "../../skills/bascik/scripts/add-example.mjs",
              import.meta.url,
            ),
          ),
          "mini-site",
          "--source",
          join(root, "bundle.json"),
        ],
        { cwd: root, encoding: "utf8" },
      );
      const written = (path: string) => existsSync(join(root, path));
      rmLater.push(root);
      return { result, written };
    };
    const rmLater: string[] = [];
    afterAll(() => {
      for (const dir of rmLater) rmSync(dir, { recursive: true, force: true });
    });

    it("misuse: refuses to write a second <site-header> next to a different flat one, naming it, and writes nothing", () => {
      const { result, written } = addSite("<header>Mine</header>\n");
      expect(result.status, result.stdout).toBe(1);
      expect(result.stderr).toContain(
        "a component named <site-header> already exists at src/components/site-header.html",
      );
      expect(written("src/components/site-header/site-header.html")).toBe(
        false,
      );
      expect(written("src/pages/index.html")).toBe(false);
    });

    it("keeps an identical existing component and adds the rest of the site", () => {
      const { result, written } = addSite(header);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(
        "same  src/components/site-header.html  (already in the project)",
      );
      expect(written("src/components/site-header/site-header.html")).toBe(
        false,
      );
      expect(written("src/pages/index.html")).toBe(true);
    });
  });

  describe("the CLI in a project that has its own src/lib/site.ts", () => {
    const mine = 'export const SITE = { name: "Harbor Lane Books" };\n';
    let root: string;
    const add = (...args: string[]) =>
      spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL(
              "../../skills/bascik/scripts/add-example.mjs",
              import.meta.url,
            ),
          ),
          ...args,
          "--source",
          join(root, "bundle.json"),
        ],
        { cwd: root, encoding: "utf8" },
      );
    const read = (path: string) => readFileSync(join(root, path), "utf8");

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), "bascik-add-example-"));
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ dependencies: { "@bascik/bascik": "*" } }),
      );
      writeFileSync(join(root, "bundle.json"), JSON.stringify(bundle));
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it.each([[[]], [["--force"]]])(
      "keeps it, says so, and still copies the file that reads it (%j)",
      (flags) => {
        mkdirSync(join(root, "src/lib"), { recursive: true });
        writeFileSync(join(root, "src/lib/site.ts"), mine);
        const result = add("starter-site/scripts/feed.ts", ...flags);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("keep  src/lib/site.ts");
        expect(read("src/lib/site.ts")).toBe(mine);
        expect(read("scripts/feed.ts")).toContain("SITE.name");
      },
    );

    it("names every fact it lacks, with the example's value, and writes nothing, with --force too", () => {
      mkdirSync(join(root, "src/lib"), { recursive: true });
      writeFileSync(join(root, "src/lib/site.ts"), mine);
      const result = add("starter-site", "--force");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("nothing was written");
      expect(result.stderr).toContain('  tagline: "Fast pages, plain HTML",\n');
      expect(result.stderr).toMatch(/^ {2}description:\s+"We build/m);
      expect(result.stderr).toContain('  email: "hello@example.com",\n');
      expect(result.stderr).not.toContain("name:");
      expect(read("src/lib/site.ts")).toBe(mine);
      expect(existsSync(join(root, "src/pages"))).toBe(false);
    });

    it("names the facts it lacks and the files that differ in one message", () => {
      mkdirSync(join(root, "src/lib"), { recursive: true });
      writeFileSync(join(root, "src/lib/site.ts"), siteFileOf("docs"));
      const posts = "export const mine = 1;\n";
      writeFileSync(join(root, "src/lib/posts.ts"), posts);
      const result = add(
        "starter-site/src/pages/blog",
        "starter-site/src/lib/posts.ts",
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('export const SITE = {\n  name: "');
      expect(result.stderr).toContain("already exist and differ");
      expect(result.stderr).toContain("  src/lib/posts.ts  (compare with");
      expect(read("src/lib/posts.ts")).toBe(posts);
      expect(existsSync(join(root, "src/pages"))).toBe(false);
    });

    it("says so and writes nothing when it cannot be loaded", () => {
      mkdirSync(join(root, "src/lib"), { recursive: true });
      writeFileSync(join(root, "src/lib/site.ts"), "export const SITE = {");
      const result = add("starter-site/scripts/feed.ts");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("could not load src/lib/site.ts");
      expect(existsSync(join(root, "scripts/feed.ts"))).toBe(false);
    });

    it("checks every create-bascik template whose site.ts exports no SITE", () => {
      const without: string[] = [];
      for (const { name } of TEMPLATES)
        if (!/^export const SITE\b/m.test(siteFileOf(name))) without.push(name);
      expect(without.toSorted()).toEqual(templatesWithoutSite.toSorted());
    });

    it.each(templatesWithoutSite)(
      "prints the whole SITE to add in a new %s project, and copies once it is there",
      (template) => {
        const site = siteFileOf(template);
        // Two of them import from Bascik, which a new project has installed.
        mkdirSync(join(root, "node_modules/@bascik"), { recursive: true });
        symlinkSync(
          fileURLToPath(new URL("../../pkg", import.meta.url)),
          join(root, "node_modules/@bascik/bascik"),
          "junction",
        );
        mkdirSync(join(root, "src/lib"), { recursive: true });
        writeFileSync(join(root, "src/lib/site.ts"), site);
        // The blog, as the starter site's README copies it.
        const blog = [
          "starter-site/src/pages/blog",
          "starter-site/src/lib/posts.ts",
        ];
        const refused = add(...blog);
        expect(refused.status).toBe(1);
        const code = 'export const SITE = {\n  name: "Example Site",\n};\n';
        expect(refused.stderr).toBe(
          `add-example: the copied files read SITE from your src/lib/site.ts, which exports no SITE; nothing was written. Add this to that file, with your own values, and keep what it has now, then rerun:\n${code}`,
        );
        expect(existsSync(join(root, "src/pages"))).toBe(false);

        writeFileSync(join(root, "src/lib/site.ts"), `${site}\n${code}`);
        const copied = add(...blog);
        expect(copied.status, copied.stderr).toBe(0);
        expect(existsSync(join(root, "src/pages/blog/index.html"))).toBe(true);
      },
    );

    it("prints a SITE with every fact the whole starter site reads, which can be pasted as it is", () => {
      mkdirSync(join(root, "src/lib"), { recursive: true });
      writeFileSync(join(root, "src/lib/site.ts"), siteFileOf("docs"));
      const refused = add("starter-site", "--force");
      expect(refused.status).toBe(1);
      const code = refused.stderr.slice(refused.stderr.indexOf("export const"));
      for (const fact of ["name", "tagline", "description", "email"])
        expect(code).toMatch(new RegExp(`^  ${fact}:`, "m"));
      writeFileSync(
        join(root, "src/lib/site.ts"),
        `${siteFileOf("docs")}\n${code}`,
      );
      const copied = add("starter-site", "--force");
      expect(copied.status, copied.stderr).toBe(0);
    });

    it("asks for every field when the file exports no SITE, and by name alone when the example has no value", () => {
      expect(
        missingSiteFacts(
          ["SITE.name SITE.phone SITE.name"],
          undefined,
          '  name: "Example Site",\n',
        ),
      ).toEqual(['name: "Example Site",', 'phone: "",']);
    });

    it("copies the example's into a project without one", () => {
      const result = add("starter-site/scripts/feed.ts");
      expect(result.status, result.stderr).toBe(0);
      expect(read("src/lib/site.ts")).toBe(
        readFileSync(join(starterDir, "src/lib/site.ts"), "utf8"),
      );
    });
  });
});

describe("list-components", () => {
  it("accepts concise build-time names but refuses native, reserved, and malformed names", () => {
    for (const name of ["navigation", "not-found", "page-head", "site-footer"])
      expect(tagNameProblem(name), name).toBeUndefined();
    for (const name of [
      "nav",
      "head",
      "footer",
      "dialog",
      "svg",
      "selectedcontent",
      "blink",
      "isindex",
      "keygen",
      "path",
      "circle",
      "g",
      "lineargradient",
      "foreignobject",
      "fecomponenttransfer",
      "altglyph",
      "glyph",
      "math",
      "mi",
      "mrow",
      "annotation",
      "msubsup",
      "semantics",
      "mfenced",
      "none",
      "font-face",
      "Navigation",
      "not_found",
      "-navigation",
      "navigation-",
      "not--found",
    ])
      expect(tagNameProblem(name), name).toBeDefined();
  });
  it("names each script directive, telling data-bascik-build-once from data-bascik-build", () => {
    const directives = (html: string) => analyzeTemplate(html).directives;
    expect(directives("<script data-bascik-build-once>x</script>")).toEqual([
      "build-once",
    ]);
    expect(directives("<script data-bascik-build>x</script>")).toEqual([
      "build",
    ]);
    expect(
      directives(
        '<script type="text/typescript" data-bascik-build-once="">a</script>\n<script data-bascik-routes>b</script>\n<script data-bascik-server src="s.ts"></script>\n<script data-bascik-stream>c</script>',
      ).sort(),
    ).toEqual(["build-once", "routes", "server", "stream"]);
  });

  it("misuse: a typo'd or made-up directive is not reported as a real one", () => {
    const directives = (html: string) => analyzeTemplate(html).directives;
    expect(directives("<script data-bascik-build-onc>x</script>")).toEqual([]);
    expect(directives("<script data-bascik-builder>x</script>")).toEqual([]);
    expect(directives("<script data-bascik-dev>x</script>")).toEqual([]);
  });

  it("the CLI prints the build-once directive by its own name", () => {
    const root = mkdtempSync(join(tmpdir(), "bascik-list-components-"));
    try {
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ dependencies: { "@bascik/bascik": "*" } }),
      );
      mkdirSync(join(root, "src/components/site-footer"), { recursive: true });
      writeFileSync(
        join(root, "src/components/site-footer/site-footer.html"),
        '<footer data-testid="site-footer"><script data-bascik-build-once>export default () => "x";</script></footer>\n',
      );
      const result = spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL(
              "../../skills/bascik/scripts/list-components.mjs",
              import.meta.url,
            ),
          ),
        ],
        { cwd: root, encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("  scripts: data-bascik-build-once\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("audit-seo", () => {
  const page = (path: string, head: string, body = "<h1>Title</h1>") => ({
    path,
    file: path === "/" ? "index.html" : `${path.slice(1)}.html`,
    html: `<!doctype html><html lang=en><head><meta name=viewport content="width=device-width">${head}</head><body>${body}</body></html>`,
  });
  const good = (path: string, title: string, description: string) =>
    page(
      path,
      `<title>${title}</title><meta name=description content="${description}"><link rel=canonical href=https://example.com${path}>` +
        `<meta property=og:title content=x><meta property=og:description content=x><meta property=og:url content=x>`,
    );

  it("reads unquoted attributes from minified output", () => {
    const facts = inspectPage(
      "<html lang=en><head><meta name=robots content=noindex><link rel=canonical href=https://e.com/a></head></html>",
    );
    expect(facts.lang).toBe("en");
    expect(facts.robots).toBe("noindex");
    expect(facts.canonical).toBe("https://e.com/a");
  });

  it("ignores headings and images inside case-insensitive script and style elements", () => {
    const facts = inspectPage(
      '<html><body><SCRIPT>"<h1>fake</h1><img src=x>"</SCRIPT><style>/* <h1>fake</h1> */</style><h1>real</h1></body></html>',
    );
    expect(facts.h1Count).toBe(1);
    expect(facts.imagesWithoutAlt).toBe(0);
  });

  it("counts no heading inside a template, which is not in the document until a script clones it", () => {
    const h1Count = (body: string) => inspectPage(`<body>${body}`).h1Count;
    expect(
      h1Count("<h1>One</h1><template id=sent><h1>Two</h1></template>"),
    ).toBe(1);
    expect(
      h1Count(
        "<TEMPLATE><template><h1>a</h1></template><h1>b</h1></TEMPLATE\n><h1>One</h1>",
      ),
    ).toBe(1);
    expect(
      h1Count("<template shadowrootmode=open><h1>One</h1></template>"),
    ).toBe(1);
  });

  it("does not take a tag's name in an attribute value, a comment, a title or a textarea for a tag", () => {
    // Bascik leaves "<" and ">" as written in the attribute values of a built page.
    const facts = inspectPage(
      '<head><title>The <template> and <h1> tags</title><meta name="description" content="How the <template> element works, with examples"></head>' +
        "<body><!-- a <template> and an <h1> --><h1 title='the <template> tag'>One</h1>" +
        "<a title='<h1>, <img>'>x</a><textarea><h1><template></textarea><img src=x></body>",
    );
    expect(facts.h1Count).toBe(1);
    expect(facts.imagesWithoutAlt).toBe(1);
    expect(facts.description).toBe(
      "How the <template> element works, with examples",
    );
    expect(
      inspectPage(
        "<body><h1>One</h1><p title='the <template> tag'>x</p><h1>Two</h1></body>",
      ).h1Count,
    ).toBe(2);
  });

  it("reads past a script or style whose lowercase is longer, such as one holding a dotted capital I", () => {
    // "İ".toLowerCase() is two characters: an end found in a lowercased copy of the page lands past the next tag.
    const facts = inspectPage(
      `<body><script>${"İ".repeat(12)}</script><h1>real</h1><style>${"İ".repeat(12)}</style><img src=x></body>`,
    );
    expect(facts.h1Count).toBe(1);
    expect(facts.imagesWithoutAlt).toBe(1);
  });

  it("does not form new HTML from either side of a script or style", () => {
    const facts = inspectPage(
      '<body><h<script>inert</script>1>fake</h1><SCRIPT>"<h1>ignored</h1>"</script\t\n data-test><h1>real</h1></body>',
    );
    expect(facts.h1Count).toBe(1);
  });

  it("flags image properties placed before their image tag", () => {
    const image = "https://example.com/og.jpg";
    expect(
      inspectPage(
        `<head><meta name=twitter:image:alt content=a><meta property=og:image:alt content=a>` +
          `<meta property=og:image content=${image}><meta property=og:image:width content=1200>` +
          `<meta name=twitter:image content=${image}></head>`,
      ).imageTagsBeforeRoot,
    ).toEqual([
      { tag: "twitter:image:alt", root: "twitter:image" },
      { tag: "og:image:alt", root: "og:image" },
    ]);
    expect(
      inspectPage(
        `<head><meta property=og:image content=${image}><meta property=og:image:alt content=a>` +
          `<meta name=twitter:image content=${image}><meta name=twitter:image:alt content=a></head>`,
      ).imageTagsBeforeRoot,
    ).toEqual([]);
    const findings = auditPages(
      [
        page(
          "/",
          `<title>Home - Example Site</title><meta name=twitter:image:alt content=a><meta property=og:image content=${image}>`,
        ),
      ],
      { siteUrl: "https://example.com" },
    );
    expect(findings).toContainEqual({
      level: "error",
      page: "/",
      message:
        "twitter:image:alt comes before twitter:image; put it after the image tag or iMessage link previews drop the image",
    });
  });

  it("maps dist files to the same paths the sitemap and BASCIK_PAGE_PATH use", () => {
    expect(pagePathOf("index.html")).toBe("/");
    expect(pagePathOf("about.html")).toBe("/about");
    expect(pagePathOf(join("blog", "post", "index.html"))).toBe("/blog/post/");
  });

  it("passes a complete page and flags duplicates and a wrong canonical", () => {
    const description =
      "A description that is comfortably longer than fifty characters.";
    expect(
      auditPages([good("/", "Home - Example Site", description)], {
        siteUrl: "https://example.com",
      }).filter((f: { level: string }) => f.level !== "info"),
    ).toEqual([]);

    const findings = auditPages(
      [
        good("/a", "Same title here", description),
        good("/b", "Same title here", description),
        page(
          "/c",
          "<title>Third page title</title><link rel=canonical href=https://example.com/a>",
        ),
      ],
      { siteUrl: "https://example.com" },
    );
    const messages = findings
      .map((f: { message: string }) => f.message)
      .join("\n");
    expect(messages).toContain("share the same title");
    expect(messages).toContain("share the same description");
    expect(messages).toContain("does not point at this page");
    expect(
      findings.some(
        (f: { level: string; message: string }) =>
          f.level === "error" && f.message.includes("description"),
      ),
    ).toBe(true);
  });

  it("labels title and description length warnings as editorial targets", () => {
    const findings = auditPages([
      page(
        "/short",
        '<title>Short</title><meta name=description content="Too brief">',
      ),
    ]);
    const messages = findings.map(
      (finding: { message: string }) => finding.message,
    );
    expect(
      messages.some((message: string) => message.includes("editorial target")),
    ).toBe(true);
  });

  it("includes the base in the expected canonical and flags noindex pages listed in the sitemap", () => {
    const description =
      "A description that is comfortably longer than fifty characters.";
    const noindex = page(
      "/thanks",
      `<title>Thanks - Example</title><meta name=description content="${description}"><meta name=robots content=noindex><link rel=canonical href=https://example.com/sub/thanks>`,
    );
    const findings = auditPages([noindex], {
      siteUrl: "https://example.com",
      base: "/sub/",
      sitemapUrls: ["https://example.com/sub/thanks"],
    });
    const messages = findings.map((f: { message: string }) => f.message);
    expect(
      messages.some((m: string) =>
        m.includes("noindex page is listed in sitemap.xml"),
      ),
    ).toBe(true);
    expect(
      messages.some((m: string) => m.includes("does not point at this page")),
    ).toBe(false);
  });

  it("reports invalid JSON-LD and only checks the basics on error pages", () => {
    const broken = page(
      "/x",
      '<title>Broken JSON-LD page</title><script type="application/ld+json">{nope</script>',
    );
    expect(
      auditPages([broken]).some(
        (f: { level: string; message: string }) =>
          f.level === "error" && f.message.includes("JSON-LD"),
      ),
    ).toBe(true);
    const notFound = {
      ...page("/404", "<title>Not found</title>", ""),
      file: "404.html",
    };
    expect(auditPages([notFound])).toEqual([]);
  });

  it("reads BASCIK_SITE_URL from a CRLF .env without the carriage return, as Bascik's parseEnv does", () => {
    expect(siteUrlFromEnv("BASCIK_SITE_URL=https://example.com\r\n")).toBe(
      "https://example.com",
    );
    expect(
      siteUrlFromEnv(
        '# site\r\nOTHER=1\r\nBASCIK_SITE_URL="https://example.com"\r\n',
      ),
    ).toBe("https://example.com");
    expect(siteUrlFromEnv("BASCIK_SITE_URL=https://example.com # prod\n")).toBe(
      "https://example.com",
    );
  });

  it("misuse: an empty or missing BASCIK_SITE_URL in .env reads as unset", () => {
    expect(siteUrlFromEnv("BASCIK_SITE_URL=\r\n")).toBeUndefined();
    expect(siteUrlFromEnv("OTHER=1\n")).toBeUndefined();
    expect(siteUrlFromEnv("")).toBeUndefined();
  });

  it("the CLI matches canonicals against a site URL read from a CRLF .env", () => {
    const root = mkdtempSync(join(tmpdir(), "bascik-audit-seo-"));
    try {
      writeFileSync(join(root, "package.json"), "{}");
      writeFileSync(
        join(root, ".env"),
        "BASCIK_SITE_URL=https://example.com\r\n",
      );
      mkdirSync(join(root, "dist"));
      writeFileSync(
        join(root, "dist/about.html"),
        good("/about", "About us", "x".repeat(80)).html,
      );
      const env = { ...process.env };
      delete env.BASCIK_SITE_URL;
      const result = spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL(
              "../../skills/bascik-seo/scripts/audit-seo.mjs",
              import.meta.url,
            ),
          ),
          "--json",
        ],
        { cwd: root, encoding: "utf8", env },
      );
      const report = JSON.parse(result.stdout);
      expect(report.siteUrl).toBe("https://example.com");
      expect(
        report.findings.filter((f: { message: string }) =>
          /canonical/.test(f.message),
        ),
      ).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("check-links", () => {
  it("resolves links against the page and strips the base", () => {
    expect(
      resolveLink("/sub/about#team", "/sub/blog/", { base: "/sub/" }),
    ).toEqual({ path: "/about", fragment: "team" });
    expect(resolveLink("post/", "/sub/blog/", { base: "/sub/" })).toEqual({
      path: "/blog/post/",
      fragment: "",
    });
    expect(resolveLink("#main", "/sub/about", { base: "/sub/" })).toEqual({
      path: "/about",
      fragment: "main",
    });
    expect(resolveLink("/about", "/sub/", { base: "/sub/" })).toEqual({
      error: "outside the deployment base /sub/",
    });
  });

  it("skips external links and non-http schemes", () => {
    expect(resolveLink("https://other.example/", "/", {})).toEqual({
      skip: "external",
    });
    expect(resolveLink("mailto:a@b.c", "/", {})).toEqual({ skip: "scheme" });
    expect(
      resolveLink("https://example.com/a", "/", {
        origin: "https://example.com",
      }),
    ).toEqual({ path: "/a", fragment: "" });
  });

  it("finds the served file the way Bascik does", () => {
    const files = new Set([
      "index.html",
      "about.html",
      "blog/index.html",
      "css/styles.css",
    ]);
    const exists = (file: string) => files.has(file);
    expect(fileFor("/", exists)).toBe("index.html");
    expect(fileFor("/about", exists)).toBe("about.html");
    expect(fileFor("/blog/", exists)).toBe("blog/index.html");
    expect(fileFor("/blog", exists)).toBe("blog/index.html");
    expect(fileFor("/css/styles.css", exists)).toBe("css/styles.css");
    expect(fileFor("/missing", exists)).toBeUndefined();
  });

  it("reports missing pages and fragments, and ignores /api/ and inline scripts", () => {
    const pages = [
      {
        file: "index.html",
        html:
          '<a href="/about#team">a</a><a href="/gone">b</a><a href="#top">c</a><form action="/api/x"></form><a href="/api/contact">d</a>' +
          '<script>const s = "<a href=\'/fake\'>";</script><img srcset="/a.png 1x, /b.png 2x">',
      },
      { file: "about.html", html: '<h2 id="team">Team</h2>' },
    ];
    const files = new Set(["index.html", "about.html", "a.png"]);
    const { problems } = checkSite(pages, {
      exists: (f: string) => files.has(f),
    });
    expect(problems.map((p: { url: string }) => p.url).sort()).toEqual([
      "#top",
      "/b.png",
      "/gone",
    ]);
  });

  it("extracts every srcset candidate", () => {
    expect(
      extractLinks('<img src="/a.png" srcset="/a.png 1x, /a@2x.png 2x">').map(
        (l: { url: string }) => l.url,
      ),
    ).toEqual(["/a.png", "/a.png", "/a@2x.png"]);
  });

  it("reads past a masked element whose lowercase is longer, such as one holding a dotted capital I", () => {
    // "İ".toLowerCase() is two characters: an end found in a lowercased copy of the page lands past the next tag.
    const links = extractLinks(
      `<pre>${"İ".repeat(12)}</pre><a href="/after-pre">a</a><script>${"İ".repeat(12)}</script><a href="/after-script">b</a>`,
    );
    expect(links.map((link: { url: string }) => link.url)).toEqual([
      "/after-pre",
      "/after-script",
    ]);
  });

  it("decodes entities once and ignores links in masked elements", () => {
    const links = extractLinks(
      '<!-- <a href="/comment"> --><SCRIPT>"<a href=\'/script\'>"</SCRIPT><pre><a href="/pre">x</a></pre><a href="/a&amp;lt;b&amp;gt;">real</a>',
    );
    expect(links.map((link: { url: string }) => link.url)).toEqual([
      "/a&lt;b&gt;",
    ]);
  });

  it("never joins visible segments into a new link or scans hidden elements", () => {
    const links = extractLinks(
      '<a hr<!-- ignored -->ef="/fake"><script src="/app.js">"<a href=\'/in-script\'>"</script\t\n data-test><pre><a href="/in-pre"></pre><a href="/real">here</a>',
    );
    expect(links.map((link: { url: string }) => link.url)).toEqual([
      "/app.js",
      "/real",
    ]);
  });

  it("reads the site origin from an absolute http(s) URL", () => {
    expect(siteOriginOf("https://example.com")).toBe("https://example.com");
    expect(siteOriginOf("https://example.com/docs/")).toBe(
      "https://example.com",
    );
    expect(siteOriginOf("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("misuse: a schemeless or non-http site URL fails once, naming the URL, instead of every link being unparsable", () => {
    for (const bad of [
      "example.com",
      "//example.com",
      "ftp://example.com",
      "not a url",
    ]) {
      expect(() => siteOriginOf(bad)).toThrow(
        `must be an absolute http(s) URL such as https://example.com, got "${bad}"`,
      );
    }
    const pages = [
      { file: "index.html", html: '<a href="https://github.com/x">x</a>' },
    ];
    expect(() =>
      checkSite(pages, { exists: () => true, origin: "example.com" }),
    ).toThrow('got "example.com"');
  });

  it("misuse: the CLI exits 2 on a schemeless --site-url or BASCIK_SITE_URL, naming where it came from", () => {
    const root = mkdtempSync(join(tmpdir(), "bascik-check-links-"));
    try {
      writeFileSync(join(root, "package.json"), "{}");
      mkdirSync(join(root, "dist"));
      writeFileSync(
        join(root, "dist/index.html"),
        '<a href="https://github.com/x">x</a>',
      );
      const script = fileURLToPath(
        new URL("../../skills/bascik/scripts/check-links.mjs", import.meta.url),
      );
      const env = { ...process.env };
      delete env.BASCIK_SITE_URL;
      const flag = spawnSync(
        process.execPath,
        [script, "--site-url", "example.com"],
        {
          cwd: root,
          encoding: "utf8",
          env,
        },
      );
      expect(flag.status).toBe(2);
      expect(flag.stdout).not.toContain("unparsable URL");
      expect(flag.stderr).toContain(
        'check-links: --site-url must be an absolute http(s) URL such as https://example.com, got "example.com"',
      );
      const fromEnv = spawnSync(process.execPath, [script], {
        cwd: root,
        encoding: "utf8",
        env: { ...env, BASCIK_SITE_URL: "example.com" },
      });
      expect(fromEnv.status).toBe(2);
      expect(fromEnv.stderr).toContain("check-links: BASCIK_SITE_URL must be");
      const good = spawnSync(
        process.execPath,
        [script, "--site-url", "https://example.com"],
        {
          cwd: root,
          encoding: "utf8",
          env,
        },
      );
      expect(good.status, good.stdout).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("check-tokens", () => {
  it("separates undeclared tokens, fallbacks, and component :root declarations", () => {
    const { findings, unused } = analyzeTokens({
      globals: [
        {
          file: "styles.css",
          css: ":root { --color-text: #000; --unused: 1px; }",
        },
      ],
      components: [
        {
          file: "card.html",
          css: ".card { color: var(--color-text); border: var(--color-border, red); margin: var(--gap); }",
        },
        {
          file: "bad.html",
          css: ":root { --brand: blue; } .x { color: var(--brand); }",
        },
      ],
    });
    const byToken = Object.fromEntries(
      findings.map((f: { token: string; level: string }) => [
        `${f.level}:${f.token}`,
        true,
      ]),
    );
    expect(byToken["info:--color-border"]).toBe(true);
    expect(byToken["error:--gap"]).toBe(true);
    expect(byToken["warn:--brand"]).toBe(true);
    expect(byToken["error:--brand"]).toBeUndefined();
    expect(unused).toEqual(["--unused"]);
  });

  it("accepts a property that a style attribute, a prop or a script sets", () => {
    const setInMarkup = [
      [
        "a.html",
        '<style>.a { --in-css: 1px; }</style><p style="color: red; --width: 4px"></p>',
      ],
      [
        "a.ts",
        'html`<a href="https://e.com" data-bascik-prop-fill="--fill: ${n > 1 ? "9" : "2"}%; --rest: 1"></a>`',
      ],
      ["b.ts", 'bar.style.setProperty("--done", value);'],
      ["c.ts", 'el.animate({ "--turn": ["0deg", "90deg"] }, 200);'],
    ].flatMap(([file, source]) => propertiesSetInMarkup(file, source));
    expect(setInMarkup).toEqual([
      "--width",
      "--fill",
      "--rest",
      "--done",
      "--turn",
    ]);
    const { findings } = analyzeTokens({
      globals: [],
      components: [
        { file: "a.css", css: ".a { width: var(--fill); gap: var(--typo); }" },
      ],
      setInMarkup,
    });
    expect(findings.map((f: { token: string }) => f.token)).toEqual(["--typo"]);
  });

  it("still reports a property that only a comment or an unrelated string names", () => {
    const root = mkdtempSync(join(tmpdir(), "check-tokens-comments-"));
    const card = join(root, "src/components/info-card");
    mkdirSync(card, { recursive: true });
    writeFileSync(join(root, "package.json"), "{}");
    writeFileSync(
      join(card, "info-card.html"),
      `<!-- @bascik
A card. style="--card-gap: 1rem" sets
--card-gap: the space between rows
-->
<style>.card { gap: var(--card-gap); color: var(--accent); margin: var(--a); }</style>
<div class="card"></div>
<script>
  // uses --accent: brand, once set with setProperty("--accent", brand)
  /* { "--accent": brand } */
</script>`,
    );
    writeFileSync(
      join(card, "names.ts"),
      `// --card-gap: rows\nexport const names = ["--a", "--b"];\nexport const pick = (on: boolean) => (on ? "--a" : "--b");\n`,
    );
    try {
      const run = spawnSync(
        process.execPath,
        [
          fileURLToPath(
            new URL(
              "../../skills/bascik-components/scripts/check-tokens.mjs",
              import.meta.url,
            ),
          ),
          "--json",
          "--root",
          root,
        ],
        { encoding: "utf8" },
      );
      const { findings } = JSON.parse(run.stdout);
      expect(
        findings.map((f: { level: string; token: string }) => [
          f.level,
          f.token,
        ]),
      ).toEqual([
        ["error", "--card-gap"],
        ["error", "--accent"],
        ["error", "--a"],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("check-tokens end tags", () => {
  it("ends a style or a script where a browser does, with a space or a line break in the end tag too", () => {
    expect(
      cssOf("a.html", "<style>.a { gap: var(--gap); }</style\n>"),
    ).toContain("var(--gap)");
    expect(
      propertiesSetInMarkup(
        "a.html",
        '<style>.a { gap: 0; }</style ><p style="--width: 4px"></p><script>// setProperty("--accent", brand)\n</script >',
      ),
    ).toEqual(["--width"]);
  });
});

describe("new-post and posts.ts", () => {
  const script = fileURLToPath(
    new URL(
      "../../skills/bascik-scripts/scripts/new-post.mjs",
      import.meta.url,
    ),
  );

  it.each([
    "2026-02-31",
    "2026-02-29",
    "1900-02-29",
    "2026-04-31",
    "2026-13-01",
    "2026-01-00",
    "2026-2-01",
    "not-a-date",
  ])("rejects invalid date %s without creating a post directory", (date) => {
    const root = mkdtempSync(join(tmpdir(), "bascik-new-post-"));
    try {
      const result = spawnSync(
        process.execPath,
        [script, "New post", "--date", date],
        {
          cwd: root,
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe(
        `new-post: date "${date}" must be YYYY-MM-DD\n`,
      );
      expect(result.stdout).toBe("");
      expect(existsSync(join(root, "content"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["2026-02-28", "2024-02-29", "2000-02-29", "2026-04-30"])(
    "writes valid date %s unchanged",
    (date) => {
      const root = mkdtempSync(join(tmpdir(), "bascik-new-post-"));
      try {
        const result = spawnSync(
          process.execPath,
          [script, "New post", "--date", date],
          {
            cwd: root,
            encoding: "utf8",
            timeout: 30_000,
          },
        );
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        const source = readFileSync(
          join(root, "content/posts/new-post.md"),
          "utf8",
        );
        expect(toPost("new-post", source).date).toBe(date);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("slugifies titles into URL-safe names", () => {
    expect(slugify("Hello, World!")).toBe("hello-world");
    expect(slugify("Crème brûlée & tea")).toBe("creme-brulee-and-tea");
    expect(slugify("  --  ")).toBe("");
  });

  it("writes front matter that posts.ts accepts, including titles with colons and quotes", () => {
    const source = postSource({
      title: 'Release: "v2" is out',
      description: "What changed: everything.",
      date: "2026-03-01",
      tags: ["news", "release"],
      draft: true,
    });
    const post = toPost("release-v2", source);
    expect(post).toMatchObject({
      title: 'Release: "v2" is out',
      description: "What changed: everything.",
      date: "2026-03-01",
      tags: ["news", "release"],
      draft: true,
    });
    expect(post.html).toContain("<p>Write the post here.</p>");
  });

  it("parses inline lists, dash lists, booleans, numbers, and quoted strings", () => {
    const { data, body } = parseFrontMatter(
      "---\ntitle: 'It''s here'\ntags:\n  - a\n  - b\norder: 3\ndraft: false\n---\nBody",
    );
    expect(data).toEqual({
      title: "It's here",
      tags: ["a", "b"],
      order: 3,
      draft: false,
    });
    expect(body).toBe("Body");
  });

  it("rejects posts that would build broken pages", () => {
    const fm = (lines: string) => `---\n${lines}\n---\nBody`;
    expect(() =>
      toPost("Bad_Slug", fm("title: T\ndescription: D\ndate: 2026-01-01")),
    ).toThrow(/file names/);
    expect(() => toPost("ok", fm("description: D\ndate: 2026-01-01"))).toThrow(
      /title/,
    );
    expect(() =>
      toPost("ok", fm("title: T\ndescription: D\ndate: Jan 1")),
    ).toThrow(/YYYY-MM-DD/);
    expect(() =>
      toPost(
        "ok",
        fm("title: T\ndescription: D\ndate: 2026-01-01\ntags: [Two Words]"),
      ),
    ).toThrow(/tag/);
  });

  it("groups posts by tag and escapes HTML", () => {
    const a = toPost(
      "a",
      "---\ntitle: A\ndescription: D\ndate: 2026-01-01\ntags: [x, y]\n---\n",
    );
    const b = toPost(
      "b",
      "---\ntitle: B\ndescription: D\ndate: 2026-01-02\ntags: [x]\n---\n",
    );
    expect(
      groupByTag([b, a]).map((g: TagGroup) => [
        g.tag,
        g.posts.map((p) => p.slug),
      ]),
    ).toEqual([
      ["x", ["b", "a"]],
      ["y", ["a"]],
    ]);
  });

  it("builds the post list with html, escaping titles and descriptions, and exports no escaper of its own", () => {
    const post = toPost(
      "a",
      "---\ntitle: \"<b>A</b> & 'B'\"\ndescription: D <i>\ndate: 2026-01-01\n---\n",
    );
    const list = postList([post]);
    expect(typeof list).toBe("object");
    expect(String(list)).toContain(
      '<a href="/blog/a/">&lt;b&gt;A&lt;/b&gt; &amp; &#39;B&#39;</a>',
    );
    expect(String(list)).toContain("<p>D &lt;i&gt;</p>");
    expect(String(list)).toMatch(/^<ul class="post-list">/);
    expect(String(postList([]))).toBe("<p>No posts yet.</p>");
    expect(posts.escapeHtml).toBeUndefined();
  });
});

describe("site-footer links.ts", () => {
  it("escapes labels and hrefs", () => {
    // Whitespace between tags is Prettier's layout of the template, not part of the contract.
    const list = String(footerLinks([{ label: "A & B", href: '/a?x="1"' }]));
    expect(list.replace(/>\s+</g, "><")).toBe(
      '<ul class="links"><li><a href="/a?x=&quot;1&quot;">A &amp; B</a></li></ul>',
    );
  });

  it("turns a javascript: link from an edited list into about:invalid", () => {
    expect(
      String(footerLinks([{ label: "Oops", href: "javascript:alert(1)" }])),
    ).toContain('href="about:invalid"');
  });
});

describe("site-header links.ts", () => {
  it("marks the current page and its section", () => {
    expect(isCurrent("/", "/")).toBe(true);
    expect(isCurrent("/", "/about")).toBe(false);
    expect(isCurrent("/blog/", "/blog/hello/")).toBe(true);
    expect(isCurrent("/blog/", "/blogroll")).toBe(false);
    const html = String(navLinks("/blog/hello/"));
    expect(html).toContain('<a href="/blog/" aria-current="true">Blog</a>');
    expect(String(navLinks("/about"))).toContain(
      '<a href="/about" aria-current="page">About</a>',
    );
  });
});

describe("seo.ts", () => {
  it("builds absolute canonical and Open Graph URLs from the site URL, base, and page path", () => {
    vi.stubEnv("BASCIK_SITE_URL", "https://example.com/");
    vi.stubEnv("BASCIK_BASE", "/sub/");
    vi.stubEnv("BASCIK_PAGE_PATH", "/about");
    const html = String(
      seo({
        title: "About <us>",
        description: 'Who "we" are.',
        image: "/og.png",
      }),
    );
    expect(html).toContain("<title>About &lt;us&gt;</title>");
    expect(html).toContain(
      '<link rel="canonical" href="https://example.com/sub/about" />',
    );
    expect(html).toContain(
      '<meta property="og:image" content="https://example.com/sub/og.png" />',
    );
    expect(html).toContain('content="Who &quot;we&quot; are."');
    expect(html).toContain(
      '<meta name="twitter:card" content="summary_large_image" />',
    );
  });

  it("escapes quotes in an og:image URL and keeps the canonical absolute", () => {
    vi.stubEnv("BASCIK_SITE_URL", "https://example.com");
    const html = String(
      seo({
        title: "T",
        description: "D",
        path: "/x",
        image: 'https://cdn.example.com/a.png?q="1"',
      }),
    );
    expect(html).toContain(
      '<link rel="canonical" href="https://example.com/x" />',
    );
    expect(html).toContain(
      'content="https://cdn.example.com/a.png?q=&quot;1&quot;"',
    );
  });

  it("omits the canonical without a site URL", () => {
    vi.stubEnv("BASCIK_SITE_URL", "");
    const html = String(seo({ title: "T", description: "D" }));
    expect(html).not.toContain("canonical");
    expect(absoluteUrl("/x")).toBe("/x");
  });

  it("escapes < in JSON-LD so data cannot close the script tag", () => {
    const block = String(
      jsonLd({ name: "</script><script>alert(1)</script>" }),
    );
    expect(block).not.toContain("</script><script>");
    expect(block).toMatch(/^<script type="application\/ld\+json">/);
    expect(JSON.parse(block.slice(block.indexOf(">") + 1, -9))).toEqual({
      "@context": "https://schema.org",
      name: "</script><script>alert(1)</script>",
    });
  });
});

describe("audit-config defaults", () => {
  const messages = (config: Record<string, unknown>) =>
    (
      auditConfig(
        { default: config },
        { root: "/project", exists: () => true },
      ) as { where: string; message: string }[]
    ).map((finding) => `${finding.where}: ${finding.message}`);

  it("flags restated http.timeouts defaults and says to delete a config that only restates defaults", () => {
    const found = messages({
      http: { timeouts: { request: 30000, keepAlive: 5000 } },
    });
    expect(found.some((m) => /http\.timeouts\.request.*restates/.test(m))).toBe(
      true,
    );
    expect(
      found.some((m) => /http\.timeouts\.keepAlive.*restates/.test(m)),
    ).toBe(true);
    expect(found.some((m) => /every value equals a default/.test(m))).toBe(
      true,
    );
  });

  it("misuse: keeps a changed timeout as meaningful", () => {
    const found = messages({ http: { timeouts: { request: 60000 } } });
    expect(found.some((m) => /restates/.test(m))).toBe(false);
    expect(found.some((m) => /every value equals a default/.test(m))).toBe(
      false,
    );
  });
});

describe("audit-config exec entries", () => {
  const root = "/project";
  const execFindings = (entry: Record<string, unknown>, files: string[]) =>
    (
      auditConfig(
        { default: { pipeline: { exec: [entry] } } },
        { root, exists: (path: string) => files.includes(path) },
      ) as { level: string; where: string; message: string }[]
    ).filter((finding) => finding.where.includes("pipeline.exec"));

  it("checks a relative script from the project root even when cwd is set, as Bascik runs it", () => {
    expect(
      execFindings({ script: "scripts/sync.ts", cwd: "packages/site" }, [
        "/project/scripts/sync.ts",
        "/project/packages/site",
      ]),
    ).toEqual([]);
    // A script that only exists under cwd is not where Bascik looks for it.
    const underCwd = execFindings(
      { script: "scripts/local.ts", cwd: "packages/site" },
      ["/project/packages/site/scripts/local.ts", "/project/packages/site"],
    );
    expect(underCwd).toHaveLength(1);
    expect(underCwd[0].message).toContain(
      'script "scripts/local.ts" does not exist',
    );
  });

  it("warns (not errors) about a cwd that does not exist, as Bascik does", () => {
    const findings = execFindings(
      { script: "scripts/sync.ts", cwd: "packagez/site" },
      ["/project/scripts/sync.ts"],
    );
    expect(findings).toEqual([
      expect.objectContaining({
        level: "warn",
        message: expect.stringContaining('cwd "packagez/site" does not exist'),
      }),
    ]);
  });

  it("accepts a post script whose cwd is inside the output directory the build creates", () => {
    expect(
      execFindings({ script: "scripts/post.ts", phase: "post", cwd: "dist" }, [
        "/project/scripts/post.ts",
      ]),
    ).toEqual([]);
    expect(
      execFindings(
        { script: "scripts/post.ts", phase: "post", cwd: "dist/assets" },
        ["/project/scripts/post.ts"],
      ),
    ).toEqual([]);
  });
});

describe("skill scripts that load bascik.config", () => {
  it.each([
    ["check-links", "bascik/scripts/check-links.mjs"],
    ["audit-seo", "bascik-seo/scripts/audit-seo.mjs"],
    ["check-tokens", "bascik-components/scripts/check-tokens.mjs"],
  ])(
    "misuse: %s names the config file and the error when it cannot be loaded, with no stack trace",
    (name, script) => {
      const root = mkdtempSync(join(tmpdir(), "bascik-broken-config-"));
      try {
        writeFileSync(join(root, "package.json"), "{}");
        // Non-erasable TypeScript: Node's type stripping refuses it.
        writeFileSync(
          join(root, "bascik.config.ts"),
          "enum Mode { Fast }\nexport default { directory: { out: 'dist' } };\n",
        );
        mkdirSync(join(root, "dist"));
        writeFileSync(join(root, "dist/index.html"), "<h1>x</h1>");
        const result = spawnSync(
          process.execPath,
          [fileURLToPath(new URL(`../../skills/${script}`, import.meta.url))],
          { cwd: root, encoding: "utf8" },
        );
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(
          new RegExp(`^${name}: could not load bascik\\.config\\.ts: \\S`),
        );
        expect(result.stderr).not.toMatch(/\n\s+at /);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
