# Sitemap Dates from Git

Give each page in `sitemap.xml` the day its text last changed, read from your git history. This works for pages whose text is a Markdown file, such as a blog or a set of guides.

A sitemap does not need dates (see [Dates are optional](/sitemap#dates-are-optional)). Add them when you want search engines to know which pages changed.

## 1. Add the script

It runs after the build, reads the sitemap Bascik wrote, and adds a `<lastmod>` to each page whose Markdown file git knows:

```ts
// scripts/sitemap-dates.ts
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Which Markdown file holds a page's text. Change this to match your site.
// Here /books/salt-road is content/books/salt-road.md, and / is content/index.md.
const markdownFor = (path: string) =>
  `content${path.replace(/\/$/, "/index")}.md`;

const sitemap = join(process.env.BASCIK_OUT_DIR ?? "dist", "sitemap.xml");
const base = process.env.BASCIK_BASE ?? "/";

const git = (...args: string[]) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 2 ** 30,
    stdio: "pipe",
  });

// A shallow clone holds only the newest commits, so its dates would be wrong.
function hasFullHistory(): boolean {
  try {
    git("rev-parse", "--verify", "HEAD");
    return git("rev-parse", "--is-shallow-repository").trim() === "false";
  } catch {
    return false; // no git, no git repository here, or no commit in it yet
  }
}

// Every Markdown file with the time of the last commit that touched it, from one run of git.
// git prints each commit's time in seconds, then the files it touched. quotePath=off keeps
// the letters of a name such as café.md as they are.
function lastCommitTimes(): Map<string, number> {
  const command =
    "-c core.quotePath=off log --relative --name-only --format=%ct -- *.md";
  const times = new Map<string, number>();
  let time = 0;
  for (const line of git(...command.split(" ")).split("\n")) {
    if (/^\d+$/.test(line)) time = Number(line);
    else if (time > (times.get(line) ?? 0)) times.set(line, time);
  }
  return times;
}

if (!existsSync(sitemap)) {
  console.log("sitemap dates: there is no sitemap.xml to add dates to.");
} else if (!hasFullHistory()) {
  console.warn("sitemap dates: no full git history here, so no page is dated.");
} else {
  const times = lastCommitTimes();
  let dated = 0;
  const xml = readFileSync(sitemap, "utf8").replace(
    /<loc>([^<]*)<\/loc>(?!\s*<lastmod>)/g,
    (loc, url: string) => {
      const address = new URL(url.replaceAll("&apos;", "'"));
      const path = decodeURIComponent(address.pathname);
      const file = markdownFor(path.slice(base.length - 1));
      const time = existsSync(file) ? times.get(file) : undefined;
      if (time === undefined) return loc;
      dated++;
      const day = new Date(time * 1000).toISOString().slice(0, 10); // in UTC
      return `${loc}\n    <lastmod>${day}</lastmod>`;
    },
  );
  writeFileSync(sitemap, xml);
  console.log(`sitemap dates: ${dated} added.`);
}
```

Change `markdownFor` if your site keeps its text elsewhere. For posts in `content/posts/` that are published under `/blog/`, it is:

```ts
const markdownFor = (path: string) =>
  `content${path.replace("/blog/", "/posts/")}.md`;
```

If some pages keep their text in an `index.md`, such as `/guides` in `content/guides/index.md`, look there when there is no `content/guides.md`:

```ts
const markdownFor = (path: string) => {
  const file = `content${path.replace(/\/$/, "/index")}.md`;
  return existsSync(file) ? file : file.replace(/\.md$/, "/index.md");
};
```

## 2. Run it after each build

Add it to your config as a `post` [exec script](/exec-scripts):

```ts
// bascik.config.ts
import { defineConfig } from "@bascik/bascik/config";

export default defineConfig({
  pipeline: {
    exec: [{ script: "scripts/sitemap-dates.ts", phase: "post" }],
  },
});
```

Then build, and look in `dist/sitemap.xml`:

```xml
<url>
  <loc>https://example.com/books/salt-road</loc>
  <lastmod>2026-03-14</lastmod>
</url>
```

If another `post` script adds addresses of other sites to the sitemap, list it after this one. This script looks only at the path, so it could date such an address like your own page.

The dev server runs the script too, and it only says that there is no sitemap.

## 3. Give GitHub Actions the whole history

`actions/checkout` fetches only the newest commit unless you ask for more. In the job that builds your site, set `fetch-depth: 0`:

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 0
```

Without it the build still succeeds, but no page gets a date. The script says so in the build output.

## What the dates mean

- **The date is the day of the last commit that touched the page's Markdown file**, in UTC. A change to a component or to the page's HTML does not count.
- **One commit that touches every file dates every page anew**, such as a reformat or a move to another folder. The script cannot tell it from an edit.
- **A page stays undated when its date is not known:** it has no Markdown file, the file is not committed yet, or the clone does not have the full history.
