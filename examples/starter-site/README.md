# Starter Site

A small, complete Bascik site: shared head, header, and footer components, a light and dark theme, per-page SEO tags, a Markdown blog with tags and an Atom feed, `llms.txt`, a contact form with an API route, and a 404 page. Copy it whole or take the parts you need.

```sh
npm install
BASCIK_SITE_URL=https://example.com npx bascik --build
npx bascik --server
```

## Copy It

With the [Bascik agent skills](https://bascik.dev/agent-skills) installed, run from your project root:

```sh
node .agents/skills/bascik/scripts/add-example.mjs starter-site
node .agents/skills/bascik/scripts/add-example.mjs starter-site/src/pages/blog starter-site/src/lib/posts.ts
```

The script prints `bascik.config.ts` and `package.json` instead of copying them; merge their settings and install `marked`. A `src/lib/site.ts` you already have is kept; when it lacks a fact these files read, the script writes nothing and prints the lines to add, or the whole `SITE` object when your file exports none. When other files of yours differ from the ones it would copy, it lists them and writes nothing. `--force` replaces them, and your own pages may then fail to build because they import something the new file does not have, so merge a file such as `src/lib/posts.ts` by hand. It also copies the [example components](https://bascik.dev/example-components) the site uses: [Site Header](https://bascik.dev/example-components/site-header), [Site Footer](https://bascik.dev/example-components/site-footer), [Theme Toggle](https://bascik.dev/example-components/theme-toggle) (with `theme-init`), and [Contact Form](https://bascik.dev/example-components/contact-form).

In this repository the site lists `../components` as a second component folder to reach the shared example components. In your project those components are copied into `src/components/`, so leave that entry out.

## Configuration

`bascik.config.ts`:

- `pages.excludeFromBuild` keeps `src/pages/drafts/` for pages that are not ready: they open in the dev server and are left out of the build, the sitemap, and `llms.txt`. Move a page out of the folder to publish it.
- `pipeline.watchPaths` rebuilds pages in the dev server when a post or a helper in `src/lib/` changes.
- The blog pages and the home page call `getPosts()`, which reads a directory. The [build script cache](https://bascik.dev/scripts/build) keys only on files a script names literally, so those pages are excluded from it; otherwise a new post would not appear.
- Two `post` exec scripts read the finished output: `scripts/feed.ts` writes `feed.xml`, and `scripts/llms-txt.ts` writes `llms.txt`.

## Site Facts

`src/lib/site.ts` holds what is true of the whole site, each fact written once: its name, tagline, description, and email address. Build scripts read it, so one edit changes the header, the footer, every page's title and head tags, the home page's heading, the about page, and the feed. Add a phone number, an address, or opening hours there when a page shows them.

`BASCIK_SITE_URL` stays in the environment, because it differs per deployment.

## Layout Components

Every page is a short shell: `<site-head />` in `<head>`, then `<page-header />`, a `<main id="main">`, and `<page-footer />`. Keep it that way as the site grows: give each new section with its own job (a hero, a pricing table, a signup form) a component and put its tag in `<main>`, so a page reads like a list of tags.

`site-head`, `page-header`, and `page-footer` are the site's own components. `site-head` holds the stylesheet, favicon, and `theme-init`. `page-header` and `page-footer` pass the site's name from `src/lib/site.ts` to the [Site Header](https://bascik.dev/example-components/site-header) and [Site Footer](https://bascik.dev/example-components/site-footer) example components. Edit those components' navigation in `links.ts` next to each component; the header marks the current page at build time and stays one row at every width, moving its links and the theme toggle behind a menu button when they do not fit. `page-header` puts the theme toggle in the header's slot.

Modules live with their users: `links.ts` sits in each component's folder because only that component reads it, and `src/lib/` holds only what several pages share (`site.ts`, `seo.ts`, and `posts.ts`). Add a module the same way: beside its one component or page, or in `src/lib/` once a second one needs it.

Code is TypeScript throughout: the helpers in `src/lib/`, the API route, the exec scripts, and every script in the pages and components, in the browser and at build time (`<script type="text/typescript">` and `<script data-bascik-build type="text/typescript">`, which Bascik strips to JavaScript with no setup).

## SEO Tags

`seo()` in `src/lib/seo.ts` writes the title, description, canonical URL, Open Graph, and Twitter tags for one page. It builds them with `html` from `@bascik/bascik/html`, which escapes every value for where it lands, so the starter has no escaper of its own. Absolute URLs come from `BASCIK_SITE_URL`, `BASCIK_BASE`, and the page path, so the same source works at any domain and base path. Call it from a build script in each page's `<head>` (see `src/pages/about.html`), not from a shared component, so each page gets its own canonical URL.

The helper also exports `jsonLd()` (it writes the data with `json()`, so a value can never close the script tag), `breadcrumbList()`, and `article()`. A page marked `noindex` also needs `<meta name="bascik-sitemap" content="exclude" />` in its source; see [Sitemap](https://bascik.dev/sitemap#per-page-sitemap-exclusion).

## Blog

Posts are Markdown files in `content/posts/`. `src/lib/posts.ts` is the only code that reads them: it parses front matter, validates every post (a missing title, description, or `YYYY-MM-DD` date fails the build with the file name), renders the body with `marked`, and leaves out `draft: true` posts in `bascik --build`.

`src/pages/blog/[slug]/index.html` is a [dynamic route](https://bascik.dev/scripts/dynamic-routes): its routes script returns one route per post with the post as `data`, and the page's head script passes the post's fields to `seo()` and `article()`.

Rendered Markdown is styled by `src/pages/css/prose.css`, a global stylesheet, so plain selectors such as `.prose h2` match the generated HTML. In a component, an element selector only matches elements written in the component's template.

## Contact Form

`src/api/contact.ts` takes the form and `src/lib/messages.ts` keeps what visitors send. Under `bascik --server`, messages go into the SQLite file `.messages/messages.db` in the project folder. Keep that folder on a disk that outlives restarts and deploys, and back it up. Read the messages from the project folder with:

```sh
node src/lib/messages.ts
```

On a host that replaces your server, the messages need a store that host gives the site; without one, visitors are told their message was not sent. See [Contact Form](https://bascik.dev/example-components/contact-form#where-messages-are-kept).

## Feed and llms.txt

`scripts/feed.ts` writes an Atom feed of the latest posts with absolute URLs, and fails a production build without `BASCIK_SITE_URL`. `scripts/llms-txt.ts` lists every indexable page with its title and description, grouped by section, and leaves an authored `src/pages/llms.txt` alone.

## Build and Check It

```sh
BASCIK_SITE_URL=https://example.com npx bascik --build
npx bascik --server
```

`npx bascik --check` runs the per-file checks (scoping, CSS, and script rules) through `@bascik/language-server`, which this example lists in `devDependencies`. Without it, `--check` prints that per-file checks were skipped.

Before launch, check every page:

- Each page has a unique `<title>` and description and one `<h1>`.
- The skip link appears on Tab and jumps to the main content.
- Light and dark themes both have readable contrast, and a reload shows no theme flash.
- Images have `alt`, `width`, and `height`, and the largest image above the fold is not lazy-loaded.
- `dist/sitemap.xml` and `dist/robots.txt` list the real domain.
- An unknown URL shows the 404 page.

The agent skills include scripts that check the build output for broken links, SEO tags, and undeclared CSS tokens, and `audit-components.mjs`, which checks that pages stay lists of component tags and that new code is TypeScript:

```sh
node .agents/skills/bascik/scripts/audit-components.mjs
```
