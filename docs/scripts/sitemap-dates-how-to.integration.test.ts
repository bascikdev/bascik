/**
 * Runs the script and the config of content/how-to/sitemap-dates.md exactly as a reader copies them: in a made-up
 * bookshop whose commits have known dates, through a real `bascik --build`, in a full clone, in a shallow one, and in
 * copies that have no commit or no git at all.
 * The site is a folder of its repository, not the whole of it, and is published under a base path.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const REPO = resolve(import.meta.dirname, "../..");
const HOW_TO = readFileSync(
  join(REPO, "docs/content/how-to/sitemap-dates.md"),
  "utf8",
);

/** The `ts` code block of the how-to that starts with `// <file>`. */
const codeBlock = (file: string): string => {
  const block = [...HOW_TO.matchAll(/```ts\n([\s\S]*?)```/g)]
    .map((match) => match[1])
    .find((code) => code.startsWith(`// ${file}\n`));
  if (!block) throw new Error(`the how-to shows no ${file}`);
  return block;
};

/** The how-to's other markdownFor, the one that also looks for an index.md. */
const markdownForIndexFiles = (): string => {
  const block =
    /```ts\n(const markdownFor = (?:(?!```)[\s\S])*index\.md(?:(?!```)[\s\S])*)```/.exec(
      HOW_TO,
    )?.[1];
  if (!block) throw new Error("the how-to shows no markdownFor for index.md");
  return block;
};

const page = (title: string, head = "") =>
  `<!doctype html><html lang="en"><head>${head}<title>${title}</title></head><body><h1>${title}</h1></body></html>`;

const BOOK_ROUTES = `<script data-bascik-routes type="text/typescript">
  export default () =>
    ["salt-road", "café"].map((slug) => ({ params: { slug } }));
</script>`;

let folder = "";
let origin = "";

const git = (date: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd: origin,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_COMMITTER_DATE: date,
    },
  });

const commit = (date: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    const file = join(origin, "site", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  git(date, "add", "-A");
  git(date, "commit", "-qm", "Books");
};

/** Clones the bookshop and returns the folder of its site. */
const clone = (name: string, ...cloneOptions: string[]) => {
  const target = join(folder, name);
  execFileSync("git", [
    "clone",
    "-q",
    ...cloneOptions,
    pathToFileURL(origin).href,
    target,
  ]);
  return join(target, "site");
};

/** Copies the bookshop without its git history and returns the folder of its site. */
const copyWithoutGit = (name: string) => {
  const site = join(folder, name, "site");
  cpSync(join(origin, "site"), site, { recursive: true });
  return site;
};

/** Builds a site and returns each page's date with the build's output. */
const buildSite = (site: string) => {
  // Not committed yet, so no commit dates it.
  writeFileSync(join(site, "content/new.md"), "# Not committed\n");
  symlinkSync(
    join(REPO, "node_modules"),
    join(site, "node_modules"),
    "junction",
  );
  const build = spawnSync(
    process.execPath,
    [
      join(REPO, "pkg/src/index.ts"),
      "--build",
      "--site-url",
      "https://books.example",
    ],
    {
      cwd: site,
      encoding: "utf8",
      // Commits here fall on another day in Los Angeles than in UTC, so a date in local time shows.
      env: {
        ...process.env,
        NO_COLOR: "1",
        VITEST: "",
        TZ: "America/Los_Angeles",
      },
      timeout: 60_000,
      killSignal: "SIGKILL",
    },
  );
  const output = build.stdout + build.stderr;
  expect(build.status, output).toBe(0);
  const sitemap = join(site, "dist/sitemap.xml");
  const dates = () =>
    Object.fromEntries(
      [
        ...readFileSync(sitemap, "utf8").matchAll(
          /<url>\s*<loc>([^<]*)<\/loc>\s*(?:<lastmod>([^<]*)<\/lastmod>\s*)?<\/url>/g,
        ),
      ].map(([, loc, day]) => [loc.replace("https://books.example", ""), day]),
    );
  return { output, dates, sitemap };
};

const expectNoDates = ({ output, dates }: ReturnType<typeof buildSite>) => {
  expect(Object.keys(dates())).toHaveLength(8);
  expect(Object.values(dates()).filter(Boolean)).toEqual([]);
  expect(output).toContain(
    "sitemap dates: no full git history here, so no page is dated.",
  );
  // git's own words for the same thing would read like a broken build.
  expect(output).not.toContain("fatal:");
};

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "sitemap-dates-"));
  origin = join(folder, "origin");
  mkdirSync(origin);
  git("2026-01-01T00:00:00Z", "init", "-q");
  commit("2026-01-05T12:00:00Z", {
    "package.json": '{ "type": "module" }',
    ".gitignore": "node_modules\ndist\n.bascik\n",
    "bascik.config.ts": codeBlock("bascik.config.ts").replace(
      "defineConfig({",
      'defineConfig({\n  base: "/shop/",',
    ),
    "scripts/sitemap-dates.ts": codeBlock("scripts/sitemap-dates.ts"),
    "content/index.md": "# Books\n",
    "content/about.md": "# About\n",
    "content/contact.md": "# Contact, before the page had a form\n",
    "content/guides/index.md": "# Reading guides\n",
    "content/books/salt-road.md": "# Salt Road\n",
    "content/books/café.md": "# Café\n",
    "content/reader's-guide.md": "# A Reader's Guide\n",
    "src/pages/index.html": page("Books"),
    "src/pages/about.html": page("About"),
    "src/pages/contact.html": page("Contact"),
    "src/pages/guides.html": page("Reading guides"),
    "src/pages/new.html": page("New"),
    "src/pages/reader's-guide.html": page("A Reader's Guide"),
    "src/pages/books/[slug].html": page("Book", BOOK_ROUTES),
  });
  // Half past eleven at night in Los Angeles is already the next day in UTC.
  commit("2026-03-14T23:30:00-07:00", {
    "content/books/salt-road.md": "# Salt Road, second edition\n",
  });
  commit("2026-04-01T12:00:00Z", {
    "content/about.md": "# About the shop\n",
  });
  // The contact page is plain HTML from here on; its Markdown file is gone.
  rmSync(join(origin, "site/content/contact.md"));
  commit("2026-05-01T12:00:00Z", {
    "src/pages/about.html": page("About us"),
  });
}, 60_000);

afterAll(() => {
  if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

describe("the script in the how-to Sitemap Dates from Git", () => {
  it("dates each page by the last commit of its Markdown file", () => {
    const site = clone("full");
    const { output, dates, sitemap } = buildSite(site);
    const expected = {
      "/shop/": "2026-01-05",
      "/shop/about": "2026-04-01",
      "/shop/books/caf%C3%A9": "2026-01-05",
      // An apostrophe is written as &apos; in a sitemap.
      "/shop/reader&apos;s-guide": "2026-01-05",
      "/shop/books/salt-road": "2026-03-15",
      // Its Markdown file was deleted, so the day of that commit says nothing about the page.
      "/shop/contact": undefined,
      // Its text is content/guides/index.md, which markdownFor as printed does not look for.
      "/shop/guides": undefined,
      "/shop/new": undefined,
    };
    expect(dates()).toEqual(expected);
    expect(output).toContain("sitemap dates: 5 added.");

    // A targeted build keeps the sitemap and runs the script on it again.
    const runAgain = () =>
      execFileSync(process.execPath, ["scripts/sitemap-dates.ts"], {
        cwd: site,
        env: { ...process.env, BASCIK_BASE: "/shop/" },
      });
    const before = readFileSync(sitemap, "utf8");
    runAgain();
    expect(readFileSync(sitemap, "utf8")).toBe(before);

    // With the how-to's markdownFor for index files, the guides are dated too and nothing else changes.
    const script = join(site, "scripts/sitemap-dates.ts");
    const withIndexFiles = readFileSync(script, "utf8").replace(
      /const markdownFor = [\s\S]*?;\n/,
      () => markdownForIndexFiles(),
    );
    writeFileSync(script, withIndexFiles);
    runAgain();
    expect(dates()).toEqual({ ...expected, "/shop/guides": "2026-01-05" });
  }, 90_000);

  it("dates nothing in a shallow clone, and says why", () => {
    expectNoDates(buildSite(clone("shallow", "--depth=1")));
  }, 90_000);

  it("dates nothing in a repository without a commit, and the build succeeds", () => {
    const site = copyWithoutGit("no-commit");
    execFileSync("git", ["init", "-q", dirname(site)]);
    expectNoDates(buildSite(site));
  }, 90_000);

  it("dates nothing outside a git repository, and the build succeeds", () => {
    expectNoDates(buildSite(copyWithoutGit("no-git")));
  }, 90_000);
});

it("tells GitHub Actions to fetch the whole history, with the checkout this repository uses", () => {
  const step = /```yaml\n([\s\S]*?)```/.exec(HOW_TO)?.[1] ?? "";
  expect(step).toContain("fetch-depth: 0");
  const workflow = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
  expect(workflow).toContain(/actions\/checkout@\S+/.exec(step)?.[0]);
});
