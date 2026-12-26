# Sitemap & robots.txt

Bascik generates a `sitemap.xml` and `robots.txt` automatically at build time.

Set your site URL and both files appear in `dist/` alongside your compiled pages with no plugins, no extra steps.

Sitemap generation is on by default. The site URL is a per-deployment value, so it comes from the environment rather than the config file:

```sh
# Environment variable
BASCIK_SITE_URL=https://example.com bascik --build

# Or a .env file in the project root (loaded automatically)
echo 'BASCIK_SITE_URL=https://example.com' >> .env

# Or a per-invocation flag (overrides both)
bascik --build --site-url https://example.com
```

That's all, `generate.sitemap` and `generate.robots` both default to `true`, so no other change is needed. See [Configuration](/configuration#configuration-precedence) for the full precedence chain.

This recording builds a new project that has one [dynamic route](/scripts/dynamic-routes) template, then prints the sitemap the build wrote. Each generated blog post is listed, and the 404 page is not:

![A terminal running bascik --build --site-url https://example.com followed by cat dist/sitemap.xml. The build transpiles six pages, including two blog posts generated from one template, and reports generated: dist/sitemap.xml and dist/robots.txt. The printed sitemap lists absolute example.com URLs for the home, about, contact, and both blog post pages](/assets/demos/sitemap@2x.webp)

## What gets generated

**`dist/sitemap.xml`:** an XML sitemap listing every `.html` page in your `src/pages` directory as an absolute URL:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://example.com/</loc>
  </url>
  <url>
    <loc>https://example.com/about</loc>
  </url>
  <url>
    <loc>https://example.com/blog/post</loc>
  </url>
</urlset>
```

**`dist/robots.txt`:** allows all crawlers and points them at the sitemap:

```text
User-agent: *
Allow: /

Sitemap: https://example.com/sitemap.xml
```

## Choosing which crawlers may visit

Bascik cannot work out which crawlers you want, so that is a file you write: `src/pages/robots.txt`. This one asks two AI crawlers to stay away, and every other crawler to skip one folder. Copy it and change it:

```text
User-agent: GPTBot
User-agent: ClaudeBot
Disallow: /

User-agent: *
Disallow: /internal/

Sitemap: https://example.com/sitemap.xml
```

- **Write the `Sitemap:` line yourself**, with your own site's address, and change it when the domain changes. Bascik publishes your file as it is and does not add or update the line.
- **A crawler follows only the group that names it**, not the `*` group as well. To close the site to everyone but one crawler, write `Disallow: /` under `User-agent: *` and give that crawler a group with `Allow: /`.

> **`robots.txt` is a request, not a lock.** Some crawlers ignore it, and a disallowed page can still appear in search results. To keep a page out of results, leave it crawlable and add `<meta name="robots" content="noindex">`.

## Authored file precedence and source-tree checks

If you write your own `src/pages/robots.txt` or `src/pages/sitemap.xml`, Bascik publishes it unchanged and does not generate that file. There is no setting to change, and the dev server serves your file too. If you leave your file out of the build with `assets.exclude` or `pages.excludeFromBuild`, the site has no such file: Bascik does not generate one in its place.

- The two files are separate: writing one does not stop Bascik from generating the other.
- Only a file directly in `src/pages/` counts, not a nested one such as `src/pages/about/robots.txt`.
- Bascik looks in `directory.pages`, never in `directory.out`, so a file left there by an earlier build does not stop it from generating a new one.
- To go back to the generated file, delete yours.

### Composing generated sitemaps with custom additions

Instead of manually maintaining a full `sitemap.xml`, you can use an `exec` script with `phase: 'post'` to read Bascik's freshly generated `dist/sitemap.xml` and append custom external URLs or split into a sitemap index:

```ts
// bascik.config.ts
export default defineConfig({
  pipeline: {
    exec: [{ script: "scripts/augment-sitemap.ts", phase: "post" }],
  },
});
```

Because post-phase scripts run on the newly emitted build output, this pattern remains completely deterministic across builds.

## Per-page sitemap exclusion

To exclude a specific page (such as a legacy URL redirect) from `sitemap.xml`, place a meta tag in the page's HTML:

```html
<meta name="bascik-sitemap" content="exclude" />
```

The `404` and `500` error pages are automatically excluded from `sitemap.xml`, since neither is real content.

## Optional lastmod timestamps

By default, `generate.sitemapLastmod` is `false`. When enabled, `<lastmod>` tags in `sitemap.xml` are populated using the source file's last modified timestamp:

```ts
// bascik.config.ts
export default defineConfig({
  generate: {
    sitemapLastmod: true,
  },
});
```

`sitemapLastmod` is opt-in because filesystem mtimes can vary across CI checkouts, which would create unnecessary diff churn.

Bascik intentionally omits `changefreq` and `priority` elements, as search engines publicly ignore them.

### Dates from git history

A git checkout sets every file's modification time to the checkout time, so mtime-based dates claim that every page changed on each deploy. Search engines stop trusting `<lastmod>` once it proves unreliable.

If your pages live in a git repository, a `post` exec script can use the date of the last commit that touched each page's source files instead:

```sh
git log -1 --format=%cI -- src/pages/about.html content/about.md
```

The script reads `dist/sitemap.xml`, adds a `<lastmod>` to each `<url>`, and writes the file back. Two details matter:

- **Shallow clones:** CI systems often fetch only recent history. A shallow clone treats its oldest visible commit as if it created every file, so dates taken from it are only upper bounds.

  Skip that boundary commit and leave a page undated when no real commit is visible, or fetch the full history (`git fetch --unshallow`, or `fetch-depth: 0` in GitHub Actions).

- **Pages built from content files:** a page whose text comes from a Markdown file changed when either the HTML shell or the Markdown changed, so use the newest date across both.

## URL path rules

Each page is converted from its file path to a URL path following these rules:

| Source file                            | URL                                                                 |
| -------------------------------------- | ------------------------------------------------------------------- |
| `src/pages/index.html`                 | `/`                                                                 |
| `src/pages/about.html`                 | `/about`                                                            |
| `src/pages/blog/index.html`            | `/blog/`                                                            |
| `src/pages/blog/post.html`             | `/blog/post`                                                        |
| `src/pages/blog/[slug].html` (dynamic) | `/blog/hello-world`, `/blog/second-post` (concrete generated paths) |

Directory index URLs include a trailing slash. The sitemap uses the same canonical path as the development and production servers, so crawlers reach the page directly instead of following a redirect from `/blog` to `/blog/`.

> **Duplicate routes.** If both `about.html` and `about/index.html` exist, the build warns that `/about` and `/about/` are served by different pages, and the sitemap lists `/about` only.

When `base` is not `/`, every generated absolute URL composes `BASCIK_SITE_URL`, the normalized base, and the page path.

For example, `BASCIK_SITE_URL=https://example.com`, `base: '/docs/'`, and `src/pages/about.html` produce `https://example.com/docs/about`. The `Sitemap:` line in `robots.txt` uses the same composition and never adds a doubled slash.

> **Crawlers read `robots.txt` only at the root of a host.** With `base: '/docs/'`, the file is published at `https://example.com/docs/robots.txt`, whether Bascik or you wrote it, and crawlers do not look there. Put your rules, and the `Sitemap:` line, in the `robots.txt` of the site at `https://example.com/`.

### Dynamic route expansion and percent-encoding

When using [Dynamic Routes](/scripts/dynamic-routes), Bascik discovers all concrete HTML pages generated from your templates and adds their final URLs to `sitemap.xml`. The unexpanded template path with literal brackets (such as `/blog/[slug]`) is omitted from the sitemap.

Parameter segments containing non-ASCII characters are automatically percent-encoded (for example, `/products/caf%C3%A9` for the param `café`) to ensure valid XML sitemap output.

Spaces and characters such as `#`, `%`, `&` and `+` are rejected in route params (see [Error Handling and Diagnostics](/scripts/dynamic-routes#error-handling-and-diagnostics)), so they never reach the sitemap.

## Opting out

Control sitemap and robots.txt generation independently via the `generate` option:

```js
export default {
  generate: {
    sitemap: true, // default
    robots: true, // default
  },
};
```

Set either to `false` to skip that file:

```js
export default {
  generate: { sitemap: true, robots: false }, // skip robots.txt
};
```

> **Missing site URL with generation enabled.** If Bascik has to generate either file and no site URL is available from any source, the build **fails** with an error showing how to set `BASCIK_SITE_URL`.

The build cannot produce absolute URLs without a base URL, and a warning on every zero-config build would train you to ignore Bascik warnings.

Pages named in [`pages.excludeFromBuild`](/configuration#pagesexcludefrombuild) are not built, so they are never listed.

## Build-only

Sitemap and robots.txt are only generated during a full `bascik --build`. The dev server does not write these files (it serves the ones you wrote yourself), and a targeted `--only` build skips them with a warning that the existing files may be stale.
