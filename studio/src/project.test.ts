import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { textHash } from "./source.ts";
import { rmSync } from "node:fs";
import {
  configuredComponentRoots,
  deletePage,
  fromProjectOrSrc,
  listProjectFiles,
  listSitePages,
  listTemplates,
  readProjectFile,
  saveProjectFile,
  listComponents,
  listPages,
  MAX_SOURCE_BYTES,
  openProject,
  pageExists,
  readComponent,
  readPage,
  routeOf,
  saveComponent,
  writePage,
} from "./project.ts";
import { testProject } from "./test-project.ts";

test("a folder with no src/pages is not a project", () => {
  expect(() => openProject(mkdtempSync(join(tmpdir(), "not-bascik-")))).toThrow(
    /no src\/pages folder/,
  );
});

test("pages are listed Home first (R1), without dynamic routes or other files", async () => {
  const project = testProject({
    "src/pages/404.html": "missing",
    "src/pages/index.html": "home",
    "src/pages/blog/first-post.html": "post",
    "src/pages/blog/[slug].html": "template",
    "src/pages/style.css": "body{}",
  });
  expect(await listPages(project)).toEqual([
    "index.html",
    "blog/first-post.html",
    "404.html",
  ]);
  expect(await listTemplates(project)).toEqual(["blog/[slug].html"]);
  expect(await listSitePages(project)).toEqual([
    "index.html",
    "blog/first-post.html",
    "blog/[slug].html",
    "404.html",
  ]);
});

test("the project-wide reach: config, scripts and articles in; secrets, packages, build output and links out", async () => {
  const project = testProject({
    "bascik.config.ts": "export default {};",
    "scripts/feed.ts": "// feed",
    "content/posts/hello.md": "# Hello",
    ".env": "SECRET=1",
    "node_modules/x/index.js": "",
    "dist/index.html": "",
    "src/pages/index.html": "home",
    "src/pages/logo.png": "",
  });
  expect(await listProjectFiles(project)).toEqual([
    "bascik.config.ts",
    "content/posts/hello.md",
    "scripts/feed.ts",
    "src/pages/index.html",
  ]);
  expect(await readProjectFile(project, "scripts/feed.ts")).toBe("// feed");
  expect(await saveProjectFile(project, "scripts/llms-txt.ts", "// llms")).toBe(
    "scripts/llms-txt.ts",
  );
  expect(
    await saveProjectFile(
      project,
      "scripts/llms-txt.ts",
      "// llms 2",
      textHash("// llms"),
    ),
  ).toBe("scripts/llms-txt.ts");
  for (const [path, why] of [
    [".env", /secrets/],
    ["src/.env", /secrets/],
    ["node_modules/x/index.js", /not the site's own code/],
    ["dist/index.html", /not the site's own code/],
    ["/etc/hosts", /from the project's folder/],
    ["src/../../x.ts", /without \. or \.\./],
    ["src\\pages\\index.html", /from the project's folder/],
    ["src/pages/logo.png", /text files/],
  ] as const) {
    await expect(readProjectFile(project, path), path).rejects.toThrow(why);
    await expect(saveProjectFile(project, path, "x"), path).rejects.toThrow(
      why,
    );
  }
  await expect(
    saveProjectFile(
      project,
      "scripts/big.ts",
      "x".repeat(MAX_SOURCE_BYTES + 1),
    ),
  ).rejects.toThrow(/larger than 1 MiB/);
  symlinkSync(tmpdir(), join(project.root, "outside"));
  await expect(saveProjectFile(project, "outside/x.ts", "x")).rejects.toThrow(
    /outside the project's folder/,
  );
});

test("read_file's paths: from the project's folder when the first part is at its root, else from src", () => {
  const project = testProject({
    "bascik.config.ts": "",
    "src/pages/css/styles.css": "",
  });
  expect(fromProjectOrSrc(project, "pages/css/styles.css")).toBe(
    "src/pages/css/styles.css",
  );
  expect(fromProjectOrSrc(project, "src/pages/css/styles.css")).toBe(
    "src/pages/css/styles.css",
  );
  expect(fromProjectOrSrc(project, "bascik.config.ts")).toBe(
    "bascik.config.ts",
  );
  expect(fromProjectOrSrc(project, "../components/a/a.html")).toBe(
    "../components/a/a.html",
  );
});

test.each([
  ["index.html", "/"],
  ["about.html", "/about"],
  ["blog/index.html", "/blog/"],
  ["blog/first-post.html", "/blog/first-post"],
])("%s is served at %s", (page, route) => {
  expect(routeOf(page)).toBe(route);
});

test.each([
  "../outside.html",
  "/etc/passwd.html",
  "a/../../b.html",
  "blog\\post.html",
  "About.html",
  "notes.txt",
  "[slug].html",
  ".hidden.html",
  "",
])("the page name %j is refused before the disk is touched", async (name) => {
  const project = testProject();
  await expect(writePage(project, name, "x")).rejects.toThrow(
    /not a page name/,
  );
  await expect(readPage(project, name)).rejects.toThrow(/not a page name/);
});

test("a page is written whole, read back and deleted", async () => {
  const project = testProject();
  await writePage(project, "blog/first-post.html", "<h1>First</h1>");
  expect(await readPage(project, "blog/first-post.html")).toBe(
    "<h1>First</h1>",
  );
  // No temporary file is left beside it.
  expect(readdirSync(join(project.pagesDir, "blog"))).toEqual([
    "first-post.html",
  ]);
  await deletePage(project, "blog/first-post.html");
  await expect(readPage(project, "blog/first-post.html")).rejects.toThrow(
    "There is no page blog/first-post.html.",
  );
  await expect(deletePage(project, "blog/first-post.html")).rejects.toThrow(
    /no page/,
  );
});

test("a source over 1 MiB is refused and nothing is written", async () => {
  const project = testProject();
  await expect(
    writePage(project, "big.html", "x".repeat(MAX_SOURCE_BYTES + 1)),
  ).rejects.toThrow(/larger than 1 MiB/);
  expect(existsSync(join(project.pagesDir, "big.html"))).toBe(false);
});

test("a folder that links out of the project is refused", async () => {
  const project = testProject();
  const outside = mkdtempSync(join(tmpdir(), "outside-"));
  symlinkSync(outside, join(project.pagesDir, "linked"));
  await expect(writePage(project, "linked/page.html", "x")).rejects.toThrow(
    /outside/,
  );
  expect(readdirSync(outside)).toEqual([]);
});

test("a component is found where it is, and a new one gets its own folder", async () => {
  const project = testProject({
    "src/components/site-nav.html": "<nav>old</nav>",
  });
  await saveComponent(
    project,
    "site-nav",
    "<nav>new</nav>",
    textHash("<nav>old</nav>"),
  );
  await saveComponent(project, "book-card", "<article></article>");
  expect(await readComponent(project, "site-nav")).toBe("<nav>new</nav>");
  expect(await listComponents(project)).toEqual([
    { name: "book-card", path: "src/components/book-card/book-card.html" },
    { name: "site-nav", path: "src/components/site-nav.html" },
  ]);
  await expect(saveComponent(project, "../x", "x")).rejects.toThrow(
    /not a component name/,
  );
  await expect(readComponent(project, "missing-one")).rejects.toThrow(
    "There is no component missing-one.",
  );
});

test("components are listed from every root, and a new one goes in the first", async () => {
  const project = testProject(
    {
      "src/components/site-nav.html": "<nav></nav>",
      "../shared/theme-toggle/theme-toggle.html": "<button></button>",
    },
    ["src/components", "../shared"],
  );
  expect(project.componentRoots).toEqual([
    join(project.root, "src", "components"),
    realpathSync(join(project.root, "..", "shared")),
  ]);
  expect(await listComponents(project)).toEqual([
    { name: "site-nav", path: "src/components/site-nav.html" },
    {
      name: "theme-toggle",
      path: "../shared/theme-toggle/theme-toggle.html",
    },
  ]);
  expect(await readComponent(project, "theme-toggle")).toBe(
    "<button></button>",
  );
  // An existing component is written where it is, in whichever root.
  await saveComponent(
    project,
    "theme-toggle",
    "<button>new</button>",
    textHash("<button></button>"),
  );
  expect(
    readFileSync(
      join(project.root, "..", "shared/theme-toggle/theme-toggle.html"),
      "utf8",
    ),
  ).toBe("<button>new</button>");
  await saveComponent(project, "book-card", "<article></article>");
  expect(
    existsSync(join(project.root, "src/components/book-card/book-card.html")),
  ).toBe(true);
});

test("two components with one name in two roots are refused, as Bascik refuses them", async () => {
  const project = testProject(
    {
      "src/components/book-card.html": "<article>a</article>",
      "../shared/book-card.html": "<article>b</article>",
    },
    ["src/components", "../shared"],
  );
  await expect(readComponent(project, "book-card")).rejects.toThrow(
    "Two component files define <book-card>: src/components/book-card.html and ../shared/book-card.html. Rename one.",
  );
  await expect(saveComponent(project, "book-card", "x")).rejects.toThrow(
    "Two component files",
  );
});

test("a component file in a root that links out of it is refused", async () => {
  const project = testProject({ "../secret/away.html": "<p>secret</p>" }, [
    "../shared",
  ]);
  const base = join(project.root, "..");
  mkdirSync(join(base, "shared"));
  symlinkSync(join(base, "secret"), join(base, "shared", "linked"));
  // A new component named "linked" would go in shared/linked/, which is a
  // link out of the root.
  await expect(saveComponent(project, "linked", "x")).rejects.toThrow(
    /outside/,
  );
  expect(readdirSync(join(base, "secret"))).toEqual(["away.html"]);
  await saveComponent(project, "fresh-card", "<p></p>");
  expect(existsSync(join(base, "shared/fresh-card/fresh-card.html"))).toBe(
    true,
  );
});

/** A project folder with a config file, for reading its roots. */
function withConfig(name: string, text: string): string {
  const root = mkdtempSync(join(tmpdir(), "bascik-studio-config-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src", "pages"), { recursive: true });
  writeFileSync(join(root, name), text);
  return root;
}

test("the component roots are read from the config as the dev server reads them", async () => {
  const none = mkdtempSync(join(tmpdir(), "bascik-studio-config-"));
  onTestFinished(() => rmSync(none, { recursive: true, force: true }));
  expect(await configuredComponentRoots(none)).toEqual(["src/components"]);
  expect(
    await configuredComponentRoots(
      withConfig(
        "bascik.config.ts",
        'export default { directory: { components: ["src/components", "../components"] } };',
      ),
    ),
  ).toEqual(["src/components", "../components"]);
  // The dev export's list wins: the studio's dev server runs in dev.
  expect(
    await configuredComponentRoots(
      withConfig(
        "bascik.config.mjs",
        'export default { directory: { components: "a" } };\nexport const dev = { directory: { components: "b" } };',
      ),
    ),
  ).toEqual(["b"]);
  expect(
    await configuredComponentRoots(
      withConfig("bascik.config.js", "export default { http: {} };"),
    ),
  ).toEqual(["src/components"]);
});

test("a config whose roots cannot be read stops the start with why", async () => {
  await expect(
    configuredComponentRoots(
      withConfig(
        "bascik.config.mjs",
        "export default { directory: { components: [1] } };",
      ),
    ),
  ).rejects.toThrow(
    /directory\.components in .*bascik\.config\.mjs is not a folder or a list of folders\./,
  );
  await expect(
    configuredComponentRoots(
      withConfig("bascik.config.mjs", "export default {"),
    ),
  ).rejects.toThrow(/bascik\.config\.mjs could not be read: /);
});

test("a write that fails removes its temporary file", async () => {
  const project = testProject();
  // A folder where the file should go: the last step, the rename, fails.
  mkdirSync(join(project.pagesDir, "taken.html"));
  const before = readdirSync(project.pagesDir);
  await expect(writePage(project, "taken.html", "words")).rejects.toThrow();
  expect(readdirSync(project.pagesDir)).toEqual(before);
});

test("a delete waits for a save of the same page already begun, so the page is gone after both", async () => {
  const project = testProject();
  for (let round = 0; round < 20; round++) {
    await writePage(project, "ink.html", "old");
    const saving = writePage(project, "ink.html", "new");
    await Promise.resolve();
    await Promise.all([saving, deletePage(project, "ink.html")]);
    expect(pageExists(project, "ink.html")).toBe(false);
  }
});

test("a page that cannot be deleted says why in plain words", async () => {
  const project = testProject();
  await writePage(project, "drafts/ink.html", "words");
  const folder = join(project.pagesDir, "drafts");
  chmodSync(folder, 0o500);
  try {
    await expect(deletePage(project, "drafts/ink.html")).rejects.toThrow(
      /^drafts\/ink\.html could not be deleted \(no permission\)\.$/,
    );
  } finally {
    chmodSync(folder, 0o700);
  }
  expect(await readPage(project, "drafts/ink.html")).toBe("words");
});
