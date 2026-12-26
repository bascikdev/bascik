# Getting Started

Bascik runs on Node.js 24.21 or newer; Node.js 26, the current LTS, is recommended.

## Quick Start

Create a new site with Bascik:

```sh
npm create bascik my-site -y
```

That scaffolds the default site, installs dependencies, and starts the dev server in one shot. To choose another starting point, browse the [template gallery](/templates).

Open **http://localhost:8080** in your browser to see your live site.

Edit a page or a component and save. The browser updates on its own, with no manual refresh:

![An editor above a browser showing the starter site. A heading is edited and saved and the browser updates. A component's border color is edited and saved and every card updates](/assets/demos/live-reload-stacked@2x.webp)

## Create Bascik Command

```sh
npm create bascik my-site
```

The name you pass becomes both the directory name and the site title.

Without `-y`, the CLI steps through the setup prompts. Run `npm create bascik -- --help` to list every option.

### Choosing the Folder

- The name is a new folder under the current one, such as `my-site` or `sites/my-site`.
- `.`, `..`, an absolute path, and spaces are refused.
- If the folder already has a file the starter would replace, such as `package.json` or `src/pages/index.html`, nothing is written.

To add Bascik to an existing project instead, see [Manual Setup](#manual-setup).

### What the Starter Includes

`npm create bascik` scaffolds a complete starter site:

- Pages, and components with unit tests
- `src/lib/site.ts`, the site's name and description: change them there and every page follows
- Playwright E2E browser tests
- Global CSS and a `vite.config.ts`
- `.vscode/extensions.json`, recommending the official Bascik extension
- `.vscode/settings.json`, which turns off a VS Code check that gives false errors on Bascik pages
- A `.gitignore`
- Vitest, `npm run lint` (`bascik --check`, with the `@bascik/language-server` linter installed), E2E testing, and code coverage, all pre-configured

Its component scripts are TypeScript (`<script type="text/typescript">`). Every component root and interactive part carries a `data-testid` for tests.

Its `bascik.config.ts` inlines the global CSS and watches `src/lib/`.

### Set the Site URL Before Building

A fresh project passes `npm run lint`. Until you set the site's production URL:

- `bascik --check` warns that `BASCIK_SITE_URL` is not set.
- `npm run build` fails, because the sitemap and `robots.txt` need the URL.

Set it where the site is built (see [Environment files and the site URL](/cli#environment-files-and-the-site-url)), turn off `generate.sitemap` and `generate.robots`, or [write both files yourself](/sitemap#authored-file-precedence-and-source-tree-checks).

> **`npm run e2e` works before that.** While neither `BASCIK_SITE_URL` nor `.env` sets a URL, its Playwright config gives the test build `http://localhost:8080`, the server it runs.
>
> Once you set one, the e2e build uses it, so the `dist/` it leaves behind keeps your real sitemap.

### Files for Coding Assistants

- `AGENTS.md`, a brief with the project's commands and house rules. See [Project Brief](/agent-skills#project-brief) for what it says.
- `CLAUDE.md`, which imports `AGENTS.md` for Claude Code.

The CLI then asks whether to install the [Bascik agent skills](/agent-skills#new-projects). The answer is yes by default and with `-y`. Pass `--no-skills` to skip them.

### Start with a Cloudflare or Netlify Adapter

```sh
npm create bascik my-site -- --adapter cloudflare
```

Each adapter gives you the same starter, plus:

- **`--adapter cloudflare`:** the [Cloudflare adapter](/deployment/cloudflare) and Wrangler as dev dependencies, a `build` script that emits the Workers bundle, `preview` and `deploy` scripts, and a demo page with a server script and an API route that run in the Worker.
- **`--adapter netlify`:** the same for Netlify, with the [Netlify adapter](/deployment/netlify), a `netlify.toml`, and the demo page and API route running in a Netlify Function.

Without `--adapter`, the interactive prompts ask the same questions. You can also add an adapter to the project later ([Cloudflare](/deployment/cloudflare#prerequisites), [Netlify](/deployment/netlify#prerequisites)).

### Placing Flags Around the Double Dash

- **After `--` only:** `--adapter` and `--no-dev`. npm keeps flags placed before `--` for itself and does not pass them on, and it treats `--no-dev` as one of its own settings.
- **Either side:** `-y`, `--no-skills`, and `--no-install`. `-y` works on either side because `create-bascik` also reads npm's own `yes` setting.

So this scaffolds, installs, and starts the dev server without a single prompt:

```sh
npm create bascik my-site -y -- --adapter cloudflare
```

## Manual Setup

To add Bascik to an existing project, install it:

```sh
npm install @bascik/bascik
```

Then run `bascik init` to create the starter directory structure. Or add the two scripts to your `package.json` yourself:

```json
{
  "scripts": {
    "dev": "bascik",
    "build": "bascik --build"
  }
}
```

### Set the Site URL

`bascik --build` also generates `sitemap.xml` and `robots.txt`, so it needs your site's URL. It exits with an error until you set one in any of these ways:

- Put `BASCIK_SITE_URL=https://example.com` in a `.env` file.
- Set it in the environment.
- Pass `--site-url`.

If the site needs no sitemap or `robots.txt`, set `generate.sitemap: false` and `generate.robots: false` instead. A file you write yourself in `src/pages/` needs no URL either. The dev server does not need a URL. See [Environment files and the site URL](/cli#environment-files-and-the-site-url).

### Project Brief and Skills

`bascik init` also adds the `AGENTS.md` and `CLAUDE.md` [project brief](/agent-skills#project-brief), appending to files you already have. Then it asks whether to install the [agent skills](/agent-skills#new-projects):

- `bascik init -y` installs them without asking.
- `bascik init --no-skills` skips them.

### Editor Setup

`bascik init` also sets up VS Code. It adds to files you already have and keeps what is in them:

- `.vscode/settings.json`, with the setting below
- `.vscode/extensions.json`, recommending the [Bascik extension](/tools/vscode-extension)

If you set up the project by hand, add this to `.vscode/settings.json`:

```json
{
  "html.validate.scripts": false
}
```

VS Code's built-in HTML checker joins every classic `<script>` (one without `type="module"`) in a file into one JavaScript file. So a page with two Bascik scripts that each `export default` shows the false error "A module cannot have multiple default exports." Bascik runs each script on its own.

The setting turns off only VS Code's check of code inside `<script>` tags in `.html` files. See [Several Scripts in One File](/tools/vscode-extension#several-scripts-in-one-file) for what it changes.

The Bascik extension offers to add the setting to a Bascik workspace the first time it starts there. It changes nothing unless you click.

### Third-Party Linters

Third-party linters such as Webhint are optional. Neither `npm create bascik` nor `bascik init` installs them or creates or changes their config files.

If you use one, [Editor Linters Read Source](/testing/linting#editor-linters-read-source) has copyable settings for warnings about head tags and prop-filled attributes that Bascik adds at build time.

## What a Build Produces

A component, a page that uses it, and the page Bascik writes to `dist/`.

<!-- demo:component-html -->

```html
<!-- src/components/site-nav.html -->
<style>
  .nav {
    display: flex;
    gap: 1rem;
  }
</style>
<nav class="nav">
  <a href="/">Home</a>
  <a href="/about">About</a>
</nav>
```

<!-- demo:page-html -->

```html
<!-- src/pages/index.html -->
<!DOCTYPE html>
<html lang="en">
  <head>
    <title>Home</title>
  </head>
  <body>
    <site-nav></site-nav>
    <main>
      <h1>Hello world</h1>
    </main>
  </body>
</html>
```

At build time, Bascik replaces `<site-nav>` with its component markup and scopes the class names its CSS uses into `dist/index.html`.

The `<nav>` you wrote is the `<nav>` that ships. The `lang` attribute and `<main>` landmark tell browsers and screen readers what the page is: see [Component Best Practices](/component-best-practices#use-htmls-elements) for the elements to pick.

<!-- demo:page-output-html -->

```html
<!-- dist/index.html -->
<!DOCTYPE html>
<html lang="en">
  <head>
    <title>Home</title>

    <style>
      .bascik__site-nav__nav {
        display: flex;
        gap: 1rem;
      }
    </style>
  </head>
  <body>
    <!-- src/components/site-nav.html -->

    <nav class="bascik__site-nav__nav">
      <a href="/">Home</a>
      <a href="/about">About</a>
    </nav>

    <main>
      <h1>Hello world</h1>
    </main>
  </body>
</html>
```

## See Working Components

The [Example Components](/example-components) are tested components to read and learn from, from a site header to a contact form.
