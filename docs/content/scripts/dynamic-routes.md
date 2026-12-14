# Dynamic Routes

Dynamic routes allow you to generate multiple static HTML pages from a single template file at build time.

By combining bracket syntax in filenames with a route generation script, you can prerender blogs, product catalogs, documentation sets, and localized sites with zero runtime JavaScript overhead.

## How It Works

When Bascik processes your `src/pages` directory, any file containing square brackets in its name, such as `src/pages/blog/[slug].html` or `src/pages/[category]/[id].html`, is treated as a dynamic route template.

Only the path inside `src/pages` counts: brackets in the folders that hold your project (`~/Projects [2026]/site/`) do not make a page a template.

During the build or development startup:

1. Bascik discovers the dynamic route template and extracts all parameter placeholders inside brackets.
2. Bascik executes the `<script data-bascik-routes>` script inside the template.
3. The script returns an array of route objects defining parameters and optional payload data.
4. Bascik expands the single template into multiple concrete HTML files, writing them to `dist/` and updating the sitemap.

## data-bascik-routes

To define the routes to generate, place a `<script data-bascik-routes>` element inside the template file.

The script runs in Node.js at build time and must export a callable default function that returns an array of route objects directly (or a promise resolving to an array).

```html
<script data-bascik-routes>
  export default async function () {
    const posts = [
      { slug: "hello-world", title: "Hello World", date: "2026-01-15" },
      { slug: "second-post", title: "Second Post", date: "2026-02-01" },
    ];

    return posts.map((post) => ({
      params: { slug: post.slug },
      data: post,
    }));
  }
</script>
```

In this recording, `src/pages/blog/[slug].html` lists two posts, so `/blog/third-post` is a 404 in the dev server.

Adding a third entry to the routes script and saving makes the same URL render the template with that entry's data:

![An editor above a browser. The editor shows src/pages/blog/[slug].html with a data-bascik-routes script listing hello-world and second-post. The browser at localhost:8080/blog/third-post shows the 404 Page not found page. The second-post line is duplicated and renamed to third-post with the title Third post, the file is saved, and the browser now shows the heading Third post](/assets/demos/dynamic-routes@2x.webp)

### Route Object Format

Each element in the returned array must be an object with:

- `params` (required): An object whose keys match the bracket names in the template filename.
  - For `[slug].html`, `params` must contain `{ slug: "..." }`.
  - Values must be strings or numbers; numbers are converted to strings.
- `data` (optional): Any JSON-serializable value (object, array, string, number, or boolean) to pass directly to build scripts across the process boundary without re-fetching.

```json
[
  {
    "params": { "slug": "getting-started" },
    "data": { "title": "Getting Started", "author": "Alice" }
  },
  {
    "params": { "slug": "advanced-patterns" },
    "data": { "title": "Advanced Patterns", "author": "Bob" }
  }
]
```

> **Strict validation.** If the default export does not return an array, the build halts with a descriptive error (under the default `scripts.onRoutesScriptError: 'error'`).
>
> A route entry that lacks a `params` object, misses a bracket parameter, or has an invalid value is skipped with a warning naming its index, and the other entries still build.
>
> To generate no pages from a template, return an explicit empty array `return []`.

## Accessing Route Data in Build Scripts

Inside your template, `<script data-bascik-build>` blocks can read the current route parameters and associated data from the `BASCIK_ROUTE` environment variable.

```html
<!DOCTYPE html>
<html lang="en">
  <head>
    <script data-bascik-build>
      import { html } from "@bascik/bascik/html";

      export default function () {
        const route = JSON.parse(process.env.BASCIK_ROUTE || "{}");
        const { title } = route.data || {};
        return html`<title>${title || "Blog"} - My Site</title>`;
      }
    </script>
  </head>
  <body>
    <article>
      <script data-bascik-build>
        import { html } from "@bascik/bascik/html";

        export default function () {
          const route = JSON.parse(process.env.BASCIK_ROUTE || "{}");
          const { params, data } = route;
          return html`<h1>${data.title}</h1>
            <p class="slug">Slug: ${params.slug}</p>
            <p class="date">Published: ${data.date}</p>`;
        }
      </script>
    </article>
  </body>
</html>
```

## Common How-to Examples

### 1. Markdown Blog Posts

Generate blog posts from local Markdown files:

```html
<script data-bascik-routes>
  import { readdir, readFile } from "node:fs/promises";
  import { join } from "node:path";

  export default async function () {
    const files = await readdir("./content/posts");
    const posts = [];

    for (const file of files) {
      if (!file.endsWith(".md")) continue;
      const slug = file.replace(/\.md$/, "");
      const content = await readFile(join("./content/posts", file), "utf8");
      posts.push({
        params: { slug },
        data: { content },
      });
    }

    return posts;
  }
</script>
```

### 2. Product Catalog from an API

Fetch product listings from a CMS or REST API:

```html
<script data-bascik-routes>
  export default async function () {
    const res = await fetch("https://api.example.com/products");
    const products = await res.json();

    return products.map((product) => ({
      params: { id: String(product.id) },
      data: product,
    }));
  }
</script>
```

### 3. Multi-Language / i18n Pages

Generate localized pages using multiple parameters in filenames such as `src/pages/[lang]/[page].html`:

```html
<script data-bascik-routes>
  export default async function () {
    const languages = ["en", "es", "fr", "de"];
    const pages = ["about", "pricing", "contact"];

    const routes = [];
    for (const lang of languages) {
      for (const page of pages) {
        routes.push({
          params: { lang, page },
          data: { lang, page },
        });
      }
    }

    return routes;
  }
</script>
```

## Coexistence with Server Scripts

Dynamic route templates can contain both `<script data-bascik-build>` and `<script data-bascik-server>` blocks.

- The `<script data-bascik-routes>` script expands the template into concrete HTML files at build time (for example, `dist/blog/hello-world.html` and `dist/blog/second-post.html`).
- The `<script data-bascik-server>` blocks remain in the generated HTML files and execute per request when served by the dev server, `bascik --server`, or a serverless target such as the [Cloudflare Adapter](/deployment/cloudflare).
- Note that `<script data-bascik-routes>` cannot be combined with `<script data-bascik-build>` or `<script data-bascik-server>` on the same script tag.

## Cache Invalidation

Bascik caches build script executions to optimize build performance.

When compiling dynamic routes, the current `BASCIK_ROUTE` environment payload is incorporated into the build script cache key.

This ensures that build scripts in the same template re-execute accurately for each unique route without returning stale cached content from preceding routes.

## Worker Pool Parallelization

When compiling large sets of dynamic routes, Bascik distributes page rendering jobs across all available worker threads in the worker pool.

Each route job receives its specific parameters and data payload, enabling fast parallel static generation across multi-core CPUs.

## Sitemap Integration

Dynamic routes automatically integrate into Bascik's built-in sitemap generator (`sitemap.xml` and `robots.txt`).

- Concrete generated paths (such as `/blog/hello-world` and `/blog/second-post`) are included in `sitemap.xml`.
- The template file with literal brackets (like `/blog/[slug]`) is never added to the sitemap.
- Non-ASCII or special characters in route parameters are percent-encoded according to the XML sitemap standard.

## Error Handling and Diagnostics

Bascik validates routes scripts, route parameters, and output destinations during the build:

- **Collision Detection:** Bascik fails the build with an error naming both sources, with or without `pipeline.workers`, when:
  - a dynamic route and a static page resolve to the same output path (e.g. `src/pages/blog/hello.html` and `src/pages/blog/[slug].html` with `slug: "hello"`)
  - two dynamic templates produce colliding paths
  - Paths that differ only in letter case (`About.html` and `about.html`) collide too, because case-insensitive file systems and hosts would serve one file for both.
- **URL-Safe Route Parameters:** Route parameter values must be valid filename and URL tokens.
  - Characters such as `#`, `%`, `&`, `'`, `+`, spaces, leading dots, and Windows reserved names (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`) are rejected: the entry is skipped with a warning that names it.
- **Zero Routes:** If a routes script returns an empty array `[]`, Bascik emits a warning indicating the template produced 0 routes.
- **Missing Parameters:** If a template is named `[category]/[id].html` and a route object only provides `{ category: "news" }`, Bascik skips that entry with a warning that parameter `id` is missing.
- **Invalid Output Format:** If the default export does not resolve to an array, Bascik throws a descriptive error detailing the invalid return value. An entry without a `params` object is skipped with a warning.
- **Conflicting Directives:** Specifying `data-bascik-routes` alongside `data-bascik-build` or `data-bascik-server` on a single script tag is prevented with a validation error.
