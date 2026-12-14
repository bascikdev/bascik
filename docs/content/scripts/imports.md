# Script Imports

Every Bascik script tag is a standard Node.js ESM module: `data-bascik-build`, `data-bascik-build-once`, `data-bascik-server`, `data-bascik-stream`, and `data-bascik-routes`, plus the `src="…"` attribute on each of them.

This page covers how those scripts import shared helpers and npm packages. The rules are the same for all five.

## Shared Modules

Write utility functions in your project and import them from any script. No special Bascik API is required:

```ts
// src/lib/render-cards.ts
import { readFile } from "node:fs/promises";
import { html, type SafeHtml } from "@bascik/bascik/html";

interface Card {
  title: string;
  description: string;
}

export async function renderCards(jsonPath: string): Promise<SafeHtml> {
  const items: Card[] = JSON.parse(await readFile(jsonPath, "utf8"));
  // html escapes each value; an array of html values needs no .join().
  return html`${items.map(
    (item) => html`
      <article class="card">
        <h3>${item.title}</h3>
        <p>${item.description}</p>
      </article>
    `,
  )}`;
}
```

Static imports, bare imports, `export ... from`, and dynamic `import()` all work.

- An inline `data-bascik-server` or `data-bascik-stream` block resolves bare packages and package `imports` (`#lib/format.ts`, from the `imports` field of your `package.json`) from the project, as a `src=` file does.
- Bascik rewrites genuine `./` and `../` specifiers relative to the containing page, component, or external script file.
- A query or fragment on one (`./render.ts?v=2`) stays on the rewritten URL, as Node reads it: it names a separate module instance, not part of the file name.

### Where Modules Live

Put a module where its users are:

- One that a single component uses goes in that component's folder and is imported with `./` (`import { faqs } from "./faqs.ts"` in `src/components/faq-list/faq-list.html`).
- One that a single page uses sits beside the page as a `.ts` file.
- `src/lib/` is for modules several components or pages share.

See [Keep Data with Its Component](/component-best-practices#keep-data-with-its-component).

## Import Root Aliases (`@/`)

Relative paths change shape with the depth of the file that contains them (`../lib/x.ts` at one level, `../../lib/x.ts` at the next), so the same helper import cannot be pasted into every page.

For shared helpers, import from the **import root** instead. The default recommendation is `@/`:

```html
<!-- src/pages/cards.html -->
<script data-bascik-build>
  import { renderCards } from "@/lib/render-cards.ts";
  export default async () => await renderCards("./content/cards.json");
</script>
```

`@/` resolves against `scripts.importRoot` (default `src`), so `@/lib/render-cards.ts` is `src/lib/render-cards.ts` from any page or component, at any nesting depth.

The alias works in `<script data-bascik-build>`, `<script data-bascik-build-once>`, `<script data-bascik-server>`, `<script data-bascik-stream>`, `<script data-bascik-routes>`, and in the `src="…"` attribute on those tags.

- **Helper resolution:** Helper `.ts` and `.js` files loaded from disk are executed by Node as-is, so a helper that imports another helper must use standard `./` or `../`. The alias is rewritten only inside script blocks.
- **Data paths:** Quoted data paths passed to functions (`readFile('./content/x.md')`) are not module specifiers and keep their standard `process.cwd()` semantics.
- **Bare leading `/` is an error:** `import x from '/lib/x.ts'` (or `src="/lib/x.ts"`) inside a Bascik script is rejected because a leading slash is ambiguous between the filesystem root and site root.
  - The error names both valid rewrites: `@/lib/x.ts` for the import root or `./lib/x.ts` for a path relative to the file.
  - Plain client `<script>` tags are unaffected.
- **Type-only imports:** Node strips types without checking them, so a type-only import must be written `import type`. tsconfig `paths` do not apply inside scripts.

Set `scripts.importRoot` in `bascik.config.ts` to point the alias at a different directory. See [Configuration](/configuration#scripts) for the option and [Monorepos](/how-to/monorepos) for pointing it at a shared directory.

### Editing Helpers

How an edit to an alias-imported helper takes effect depends on the script kind:

- **Build scripts:** A helper rebuilds the pages that depend on it only when its path is covered by `directory.*` or `pipeline.watchPaths`.
  - A module in a component's folder or in the pages folder is covered already.
  - The import-root watcher invalidates request-time modules but does not trigger compilation, so add build helper directories such as `src/lib/` to `pipeline.watchPaths`. See [Watch Paths](/watch-paths).
- **Server scripts and API routes:** A helper imported at request time by a `src=` script or API route is reloaded on the next request, together with every module that imports it. That holds for a helper anywhere in the project (a root-level `lib/` included) and in a folder outside it that is the import root, a component root, or listed in `pipeline.watchPaths`; list a shared folder beside the project there. See [Server Scripts](/scripts/server#shared-helper-modules) for the inline-script exception.

## npm Packages

A Bascik project is a standard Node.js project, so any npm package can be installed and imported in a script.

Install it once and import it anywhere:

```sh
npm install gray-matter
```

```html
<!-- src/pages/about.html -->
<script data-bascik-build>
  import { readFile } from "node:fs/promises";
  import { html } from "@bascik/bascik/html";
  import matter from "gray-matter";

  export default async function () {
    const source = await readFile("./content/post.md", "utf8");
    const { data } = matter(source);
    return html`<article>
      <h1>${data.title}</h1>
      <p class="date">${data.date}</p>
    </article>`;
  }
</script>
```

Packages run on the server, at build time or request time. To ship a package to the browser, see [Bundling npm Packages](/how-to/bundling-npm-packages).

> **Next:** [Build Scripts](/scripts/build), [Server Scripts](/scripts/server), [Stream Scripts](/scripts/stream), and [Dynamic Routes](/scripts/dynamic-routes) each describe what their script returns and when it runs.
