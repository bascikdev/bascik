/**
 * @module scaffold
 *
 * Core file-creation logic for create-bascik.
 * Separated from the CLI entry so it can be unit-tested without I/O.
 */

import { lstat, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as defaultIcons from "./default-icons.js";
import { agentFilesReportLines, writeAgentFiles } from "./agent-setup.js";
import { vscodeReportLines, writeVscodeFiles } from "./vscode-settings.js";
import { LANDING_ICONS } from "./templates/landing/icons.js";
import { ANSWER_OUTSIDE_POSTS } from "./templates/outside-posts.js";

/**
 * The range a new project depends on `@bascik/bascik` with: the oldest release
 * a new project should run. npm installs the newest release a caret range
 * admits, so a new project starts on the newest 1.x without create-bascik naming
 * it, and a Bascik release needs no create-bascik release. It is 1.4.0 because
 * the default starter sets `pages.excludeFromBuild`, which an older release
 * rejects as an unknown key.
 */
export const BASCIK_RANGE = "^1.4.0";

/**
 * The range a new project depends on `@bascik/language-server` with: the
 * oldest release the templates need. The language server is versioned on its
 * own, so it does not follow `BASCIK_RANGE`.
 */
export const LANGUAGE_SERVER_RANGE = "^1.0.0";

// ─── Templates and adapters ───────────────────────────────────────────────────

/**
 * The deploy adapters a starter can be scaffolded with (`--adapter`). Any
 * template takes any adapter: the adapter adds the hosting package, the host's
 * CLI, the scripts that run them, and an API route; the template adds whatever
 * request-time demo page it wants to show.
 */
export const ADAPTERS = ["cloudflare", "netlify"] as const;
export type Adapter = (typeof ADAPTERS)[number];

/** Where each adapter runs request-time code, for the copy that names it. */
export const HOST_RUNTIME: Record<Adapter, string> = {
  cloudflare: "a Cloudflare Worker",
  netlify: "a Netlify Function",
};

/** What a template is told about the project it is writing. */
export interface TemplateContext {
  /** The site's display name, from the last segment of the project name. */
  siteName: string;
  /** The deploy adapter, when one was asked for. */
  adapter?: Adapter;
}

/** One file a template writes, relative to the project root, with `/` separators. */
export type TemplateFile = [path: string, data: string | Buffer];

/**
 * A kind of site create-bascik can scaffold (`--template`). A template owns
 * everything under `src/` except the favicons and `src/api/hello.ts`, plus
 * `e2e/app.spec.ts`. It may also write a `bascik.config.ts` and top-level
 * folders of its own, as the blog does with `content/` and `scripts/`. The root files (package.json, the Vite and Playwright
 * configs, .gitignore, netlify.toml), the favicons and, with an adapter, the
 * `/api/hello` route are written for every template by `scaffold`.
 *
 * Each template is one module in `create/src/templates/`, registered in
 * `create/src/templates.ts`. See "Adding a template" in
 * docs/content/internals/create-app.md.
 */
export interface StarterTemplate {
  /** The `--template` value: lowercase letters and hyphens. */
  name: string;
  /** One line for `--help` and the docs: what kind of site this is. */
  summary: string;
  /** The folders the template's files need, relative to the project root. */
  directories(context: TemplateContext): string[];
  /** The files the template writes as its own. */
  files(context: TemplateContext): TemplateFile[];
  /** Packages the site imports beyond the starter's own, such as a Markdown parser. */
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  /** Read-only fixture files that Netlify must include in its function bundle. */
  netlifyIncludedFiles?: readonly string[];
  gitignoreEntries?: readonly string[];
}

// ─── Root files ───────────────────────────────────────────────────────────────

/**
 * Wrangler is pinned to a recent minor, not just the major, because workerd
 * rejects a compatibility date newer than itself and the adapter pins a recent one.
 */
const WRANGLER_VERSION = "^4.153.0";
const NETLIFY_CLI_VERSION = "^27.20.1";

export const PACKAGE_JSON = (
  name: string,
  adapter?: Adapter,
  extra: Pick<
    StarterTemplate,
    "dependencies" | "devDependencies" | "scripts"
  > = {},
): string => {
  const cloudflare = adapter === "cloudflare";
  const netlify = adapter === "netlify";
  return (
    JSON.stringify(
      {
        name,
        version: "0.1.0",
        type: "module",
        engines: {
          node: ">=24.21.0",
        },
        scripts: {
          // `dev` is always the Bascik dev server: the fastest edit loop, the same in every template. The host's own
          // runtime gets its own script, so nobody has to choose between the two by editing `dev`.
          dev: "bascik",
          ...(cloudflare && { "dev:cloudflare": "bascik --target cloudflare" }),
          ...(netlify && { "dev:netlify": "bascik --target netlify" }),
          build: cloudflare
            ? "bascik --build --target cloudflare"
            : netlify
              ? "bascik --build --target netlify && bascik-netlify-install"
              : "bascik --build",
          // npm puts node_modules/.bin on PATH, so `wrangler` still resolves after the cd.
          ...(cloudflare && {
            preview: "cd dist/.bascik/cloudflare && wrangler dev",
            deploy: "cd dist/.bascik/cloudflare && wrangler deploy",
          }),
          // The Netlify CLI is large and most deploys run on Netlify, so npx fetches it on demand.
          ...(netlify && {
            preview: "npx --yes netlify-cli dev --dir publish",
            deploy: "npx --yes netlify-cli deploy --build --prod",
          }),
          lint: "bascik --check",
          test: "vitest run",
          "test:watch": "vitest",
          "test:coverage": "vitest run --coverage",
          e2e: "playwright test --config e2e/playwright.config.ts",
          ...extra.scripts,
        },
        dependencies: {
          "@bascik/bascik": BASCIK_RANGE,
          ...extra.dependencies,
        },
        devDependencies: {
          ...(cloudflare && { "@bascik/adapter-cloudflare": "^1.0.0" }),
          ...(netlify && { "@bascik/adapter-netlify": "^1.0.0" }),
          "@bascik/language-server": LANGUAGE_SERVER_RANGE,
          "@playwright/test": "^1.62.0",
          "@types/node": "^24.0.0",
          "@vitest/coverage-v8": "^5.0.3",
          vitest: "^5.0.3",
          vite: "^8.3.4",
          ...(cloudflare && { wrangler: WRANGLER_VERSION }),
          ...(netlify && { "netlify-cli": NETLIFY_CLI_VERSION }),
          ...extra.devDependencies,
        },
      },
      null,
      2,
    ) + "\n"
  );
};

export {
  VSCODE_EXTENSIONS_JSON,
  VSCODE_SETTINGS_JSON,
} from "./vscode-settings.js";

export const VSCODE_LAUNCH_JSON =
  JSON.stringify(
    {
      version: "0.2.0",
      configurations: [
        {
          name: "Debug Dev Server",
          type: "node",
          request: "launch",
          runtimeExecutable: "npx",
          runtimeArgs: ["bascik"],
          console: "integratedTerminal",
          restart: true,
          skipFiles: ["<node_internals>/**"],
        },
        {
          name: "Debug Unit Tests",
          type: "node",
          request: "launch",
          runtimeExecutable: "npx",
          runtimeArgs: ["vitest", "run"],
          console: "integratedTerminal",
          skipFiles: ["<node_internals>/**"],
        },
        {
          name: "Launch Chrome",
          type: "chrome",
          request: "launch",
          url: "http://localhost:8080",
          webRoot: "${workspaceFolder}",
        },
      ],
    },
    null,
    2,
  ) + "\n";

/**
 * Imports `defineConfig` from `vitest/config`, Vitest's documented entry point for its config. The project also
 * declares `vite` (Vitest 5 needs it as a peer). Coverage lists `src/**\/*.ts` because Vitest 4 and later only
 * report files a test loads, so a module no test imports would otherwise be missing, not 0%.
 */
export const VITE_CONFIG = `import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // An API route that sends mail or calls a paid service skips that call when
    // process.env.BASCIK_CHECKS is '1', so a test can post to it.
    env: { BASCIK_CHECKS: '1' },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text', 'json', 'html'],
    },
  },
});
`;

export const PLAYWRIGHT_CONFIG = `import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from '@playwright/test';

// The build needs a site URL for the sitemap and robots.txt. Yours wins, from
// BASCIK_SITE_URL or the project's .env, so dist/ keeps its real sitemap; only
// a project with neither builds one for the server this test run starts.
const envFile = new URL('../.env', import.meta.url);
const siteUrl =
  process.env.BASCIK_SITE_URL ||
  (existsSync(envFile) && parseEnv(readFileSync(envFile, 'utf8')).BASCIK_SITE_URL) ||
  'http://localhost:8080';

export default defineConfig({
  testDir: './',
  use: {
    baseURL: 'http://localhost:8080',
    headless: true,
  },
  webServer: {
    // Playwright runs the command beside this config; the site is one up.
    cwd: '..',
    command: 'npx bascik --build && npx bascik --server --port 8080',
    // An API route or server script that sends mail or calls a paid service
    // skips that call when process.env.BASCIK_CHECKS is '1'.
    env: { BASCIK_SITE_URL: siteUrl, BASCIK_CHECKS: '1' },
    url: 'http://localhost:8080',
    // Never test a server that is already running, such as \`npm run dev\`: it is
    // not this production build, and its handlers would send for real.
    reuseExistingServer: false,
  },
});
`;

/** The starter's Playwright spec, with room for a template to append its own tests. */
const e2eAppSpec = (
  extraTests = "",
): string => `import { test, expect } from '@playwright/test';

${ANSWER_OUTSIDE_POSTS}
test.describe('Starter App E2E Tests', () => {
  test('navigates pages and checks titles', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Home/);

    await page.getByRole('link', { name: 'About' }).first().click();
    await expect(page).toHaveURL('/about');
    await expect(page).toHaveTitle(/About/);
  });

  test('counter component increments and decrements count', async ({ page }) => {
    await page.goto('/');

    const val = page.getByTestId('my-counter-value').first();
    const decBtn = page.getByTestId('my-counter-dec').first();
    const incBtn = page.getByTestId('my-counter-inc').first();

    await expect(val).toHaveText('0');

    await incBtn.click();
    await expect(val).toHaveText('1');

    await decBtn.click();
    await expect(val).toHaveText('0');
  });

  test('mobile navigation toggle expands and collapses menu', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/');

    const toggle = page.getByTestId('site-header-nav-toggle').first();
    const menu = page.getByTestId('site-header-nav-menu').first();

    // Assert what the reader sees, not a class name: the build scopes class
    // names (hashed under minify.identifiers), so the state lives in aria-expanded.
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeHidden();
    // At phone width the theme switch is a row in the menu, not an icon in the bar.
    await expect(page.getByTestId('site-header-theme-toggle')).toBeHidden();

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(menu).toBeVisible();

    const themeRow = page.getByTestId('site-header-mobile-theme');
    await expect(themeRow).toBeVisible();
    const before = await themeRow.innerText();
    await themeRow.click();
    await expect(themeRow).not.toHaveText(before);
    await expect(page.locator('html')).toHaveAttribute('data-theme', before.trim().toLowerCase());

    await page.getByTestId('site-header-about').focus();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(toggle).toBeFocused();

    await toggle.click();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeHidden();
  });

  test('mobile navigation still works without JavaScript', async ({ browser, baseURL }) => {
    const page = await browser.newPage({ baseURL, javaScriptEnabled: false, viewport: { width: 375, height: 667 } });
    try {
      await page.goto('/');
      await expect(page.getByTestId('site-header-nav-toggle')).toBeHidden();
      await page.getByTestId('site-header-about').click();
      await expect(page).toHaveURL('/about');
    } finally {
      await page.close();
    }
  });

  test('contact form answers a submit without leaving the page', async ({ page }) => {
    await page.goto('/contact');
    await page.getByTestId('contact-form-name').fill('collin');
    await page.getByTestId('contact-form-email').fill('collin@example.com');
    await page.getByTestId('contact-form-message').fill('Hello from the browser test.');
    await page.getByTestId('contact-form-submit').click();
    await expect(page).toHaveURL('/contact');
    await expect(page.getByTestId('contact-form-status')).toBeVisible();
  });

  test('feature card styles the title and text passed through its slot', async ({ page }) => {
    await page.goto('/');
    // The card's own sizes (1rem, 0.88rem), not the page's h3 and p.
    await expect(page.getByRole('heading', { name: 'No framework overhead' })).toHaveCSS('font-size', '16px');
    await expect(page.getByText('Components compile at build time.')).toHaveCSS('font-size', '14.08px');
  });

  test('shared surfaces support both themes and narrow viewports', async ({ page }) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      for (const width of [1440, 768, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/');
        const card = page.getByTestId('feature-zero-runtime');
        await expect(card).toBeVisible();
        expect(await card.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
        expect(await card.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe('1px');
        expect(await card.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe('none');
        expect(await page.locator('body').evaluate((element) => element.scrollWidth <= innerWidth)).toBe(true);
      }
    }
  });
${extraTests}});
`;

export const E2E_APP_SPEC = e2eAppSpec();

/** The E2E web server is \`bascik --server\`, which runs server scripts on Node, so the edge page is testable here. */
export const CLOUDFLARE_E2E_APP_SPEC = e2eAppSpec(`
  test('edge page renders the request-time greeting', async ({ page }) => {
    await page.goto('/edge?name=collin');
    await expect(page).toHaveTitle(/Edge/);
    await expect(page.getByTestId('edge-greeting')).toContainText('Hello, collin');
  });

  test('edge page renders the <feature-card> its server script returns', async ({ page }) => {
    await page.goto('/edge?name=collin');
    const card = page.getByTestId('edge-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Hello, collin');
    // The component's scoped CSS reaches the browser: its article is a flex column.
    await expect(card).toHaveCSS('flex-direction', 'column');
    // The card's title rule reaches the <h3> the script passes through the slot.
    await expect(page.getByTestId('edge-greeting')).toHaveCSS('font-size', '16px');
    const html = await page.content();
    expect(html).not.toContain('<feature-card');
  });
`);

/** \`.env\` files hold the site URL and secrets, and Bascik loads them, so they stay out of git. */
export const GITIGNORE = `node_modules/
dist/
coverage/
hint-report/
*.pem
.env
.env.*
!.env.example
`;

/** Wrangler keeps its local state (workerd cache, dev vars) in `.wrangler/`. */
export const CLOUDFLARE_GITIGNORE = `${GITIGNORE}.wrangler/
`;

/** \`publish/\` and \`.netlify/\` are build output (\`bascik-netlify-install\`); \`.netlify/\` also holds the CLI's site link. */
export const NETLIFY_GITIGNORE = `${GITIGNORE}publish/
.netlify/
`;

/**
 * Netlify builds with \`npm run build\` and deploys \`publish/\`. Netlify sets
 * \`URL\` to the site's main address in every build, so it becomes the site URL
 * for the sitemap and robots.txt unless \`BASCIK_SITE_URL\` is set.
 */
export const NETLIFY_TOML = `[build]
  command = "BASCIK_SITE_URL=\${BASCIK_SITE_URL:-$URL} npm run build"
  publish = "publish"
`;

// ─── Global CSS ───────────────────────────────────────────────────────────────

export const STYLES_CSS = `/* ── Design system ── */
*, *::before, *::after { box-sizing: border-box; }

:root {
  color-scheme: light dark;
  --bg:           light-dark(#f4f2eb, #141712);
  --surface:      light-dark(#fffefa, #1d211b);
  --surface-top:  light-dark(#fff, #262b24);
  --elevated:     light-dark(#ebe8df, #252a23);
  --border:       light-dark(#d8d4c9, #3c4439);
  --border-hover: light-dark(#9ca391, #788873);
  --accent:       light-dark(#42664d, #a4c99e);
  --accent-hover: light-dark(#35563f, #b8d7b2);
  --accent-dim:   light-dark(#e7eee5, #263128);
  --on-accent:    light-dark(#fffefa, #172018);
  --error:        light-dark(#a33b32, #ffaaa0);
  --text:         light-dark(#252820, #edf1e8);
  --text-muted:   light-dark(#66695f, #b5bdb1);
  --panel: none;
  --sheen: none;
  --shadow: 0 18px 40px -32px light-dark(rgb(35 43 34 / 32%), rgb(0 0 0 / 48%));
  --mono:         'SF Mono','Fira Code',Menlo,monospace;
  --r:            16px;
  --r-sm:         8px;
}

:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; }
/* Navigation paints immediately, including browsers with view transitions. */
::view-transition-group(root),
::view-transition-old(root),
::view-transition-new(root) { animation: none; }

@supports (interpolate-size: allow-keywords) {
  :root { interpolate-size: allow-keywords; }
}

body {
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
  font-size: 16px;
  line-height: 1.7;
  /* A word longer than its line, such as a long site name, breaks instead of widening the page. */
  overflow-wrap: break-word;
  margin: 0;
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
}

main { flex: 1; }

/* ── Layout ── */
.container { max-width: 1200px; margin: 0 auto; padding: 0 28px; }
.section    { padding: 76px 0; }
.section + .section { border-top: 1px solid var(--border); }

/* ── Typography ── */
h1, h2, h3, h4 { margin-top: 0; line-height: 1.2; font-weight: 650; letter-spacing: -0.035em; }
h1 { font-size: clamp(2.4rem, 6vw, 4.5rem); margin-bottom: 18px; }
h2 { font-size: clamp(1.5rem, 3vw, 2.2rem); margin-bottom: 14px; }
h3 { font-size: 1.05rem; margin-bottom: 6px; }
p  { margin-top: 0; color: var(--text-muted); }

a { color: var(--accent); text-decoration: none; }
a:hover { color: var(--accent-hover, var(--accent)); }
p a, li a { text-decoration: underline; text-underline-offset: 3px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }

code {
  font-family: var(--mono);
  font-size: 0.84em;
  background: var(--elevated);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  padding: 2px 7px;
  color: var(--accent);
}

/* ── Buttons ── */
.btn {
  display: inline-flex; align-items: center; gap: 8px;
  min-height: 44px; padding: 10px 20px; border: 1px solid transparent; border-radius: var(--r-sm);
  font-size: 0.9rem; font-weight: 600; cursor: pointer;
  text-decoration: none; line-height: 1.3;
}
.btn-primary { background: var(--accent); color: var(--on-accent); }
.btn-ghost   { background: var(--surface); color: var(--text); border-color: var(--border); }
@media (hover: hover) {
  .btn-primary:hover { background: var(--accent-hover, var(--accent)); color: var(--on-accent); }
  .btn-ghost:hover   { border-color: var(--accent); color: var(--accent); }
}

/* ── Cards ── */
.card {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--r); padding: 24px;
  box-shadow: var(--shadow);
}
.card:hover { border-color: var(--border-hover); }
.card h3 { margin-top: 0; }
.card p  { margin-bottom: 0; }

/* ── Grid ── */
.grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 24px; }
.grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 24px; }

/* ── Callout ── */
.callout {
  background: var(--accent-dim); border: 1px solid var(--border);
  border-radius: var(--r); padding: 18px 22px; margin: 24px 0;
}
.callout p { color: var(--text); margin: 0; }

/* ── Hero ── */
.hero { padding: 112px 0 88px; text-align: left; }
.hero > .container { max-width: 920px; }
.hero h1 span { color: var(--accent); }
.hero > .container > p { font-size: 1.15rem; max-width: 58ch; margin: 0 0 32px; }
.hero-actions { display: flex; gap: 12px; justify-content: flex-start; flex-wrap: wrap; }

/* ── Utilities ── */
.text-accent  { color: var(--accent); }
.text-muted   { color: var(--text-muted); }
.section-label {
  font-size: 0.72rem; font-weight: 700; text-transform: uppercase;
  letter-spacing: .12em; color: var(--accent); margin-bottom: 10px;
}
.page-intro { font-size: 1.05rem; color: var(--text-muted); max-width: 600px; margin-bottom: 40px; }
.mt-28 { margin-top: 28px; }
.mt-32 { margin-top: 32px; }
.mt-40 { margin-top: 40px; }
.counter-row { display: flex; gap: 48px; flex-wrap: wrap; margin-top: 24px; }
.theme-switching * { transition: none !important; }

/* ── 404 ── */
.not-found { text-align: center; }
.not-found h1 { margin-bottom: 12px; }
.not-found-code {
  font-size: clamp(4rem, 12vw, 8rem); font-weight: 800; line-height: 1;
  color: var(--accent); margin-bottom: 8px;
}
.not-found-text { margin-bottom: 32px; }

/* ── Edge ── */
.edge-greeting { max-width: 520px; margin-top: 16px; }

/* ── Responsive ── */
@media (max-width: 640px) {
  .section { padding: 52px 0; }
  .hero    { padding: 72px 0 56px; }
  .container { padding: 0 18px; }
  .grid-2, .grid-3 { gap: 18px; }
}
@media (prefers-reduced-motion: no-preference) {
  html { scroll-behavior: smooth; }
  a, button, .card { transition: color 160ms ease, background-color 160ms ease, border-color 160ms ease; }
  button, .btn { transition: scale 150ms ease-out; }
  button:active, .btn:active { scale: 0.97; }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
}
`;

// ─── Components ───────────────────────────────────────────────────────────────

export const FAVICON_SVG = `<svg
  viewBox="0 0 32 32"
  width="32"
  height="32"
  xmlns="http://www.w3.org/2000/svg"
>
  <polygon points="10,3 28,3 23,29 4,29" fill="#d3ff8d" />
  <rect x="15" y="9" width="2" height="14" rx="1" fill="#0e0f10" />
</svg>
`;

/** Original Bascik mark, not a template palette variant. */
export const CANONICAL_FAVICON_SVG = `<svg viewBox="0 0 32 32" width="32" height="32" xmlns="http://www.w3.org/2000/svg">
  <polygon points="10,3 28,3 23,29 4,29" fill="#d3ff8d" />
  <rect x="15" y="9" width="2" height="14" rx="1" fill="#0e0f10" />
</svg>
`;

export const FAVICON_ICO_B64 = `AAABAAMAEBAAAAEAIADIAAAANgAAACAgAAABACAACAEAAP4AAAAwMAAAAQAgAGcBAAAGAgAiVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAeklEQVQ4jWNgoDa4/L93/uX/vf8J4577OAzouU+cAb3zMTSf/9+vQKTm/xf/9yRgGHDxf08CsqINV8vBGJsBIMsI+r+g3Q+MyfZ/AU4DiPR/AQ4DiPL/ZTwGEOX/yzgNICH+C7C7gPj434AlGon2/2UcmGj/0y/9UwoAAEX+8tkvEHwAAAAASUVORK5CYIKJUE5HDQoaCgAAAA1JSERSAAAAIAAAACAIBgAAAHN6evQAAAAJcEhZcwAACxMAAAsTAQCanBgAAAC6SURBVFiF7ZbRDYMwDEQzwcEIDFC6QJXf0jEYKBEjMBJCGYBRXNEFepZshaqx5O+8+HQ+h9DqS22yDEWy2HY6Alu7pNkeIK80QJG8WgOcn1IApMMa4JSVenxr+svF9X88bxKnsZ7+6PpPV/M/1ADG/ocSwNz/UAKY+x8qAIf9D90E7Pc/FAAu+x8KAJf9DxrAKf/BT8An/0ECuOU/SAC3/I/TKPF1r6N/4bvdf4OL/oXqpn/6kfv/r+sNLlrC+A4T1ksAAAAASUVORK5CYIKJUE5HDQoaCgAAAA1JSERSAAAAMAAAADAIBgAAAFcC+YcAAAAJcEhZcwAACxMAAAsTAQCanBgAAAEZSURBVGiB7ZjBDcJADARTAVBCKKKGSwfpgo+PlHDfQDOWSQGpBIwuD/7EVpYIr2Qpr+hGXln2Nk0otL0mzWXSrJii2QGAZhxALqbHsw4t8PEqSskEUH+ABGAdWhNA+F/D/+sV/teY/9vNf3mS0piWerxof/OfxqSH42mpfOv2N//7y/kDUL935//eFSBvv/94Aghi//EEYMT+4wdAmP3fsQMFsv97AQhq//cCYNT+7wNAuPvXqQMFdv96AAjy/vUAYOT9awcgAANi40iAAAn3/00EAB2U7f56m/2eQf30E14yR/0AAAABJRU5ErkJggg==`;

export const FAVICON_32_PNG_B64 = `iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAAAuklEQVRYhe2W0Q2DMAxEM8HBCAxQukCV39IxGCgRIzASQhmAUVzRBXqWbIWqseTvvPh0PofQ6kttsgxFsth2OgJbu6TZHiCvNECRvFoDnJ9SAKTDGuCUlXp8a/rLxfV/PG8Sp7Ge/uj6T1fzP9QAxv6HEsDc/1ACmPsfKgCH/Q/dBOz3PxQALvsfCgCX/Q8awCn/wU/AJ/9BArjlP0gAt/yP0yjxda+jf+G73X+Di/6F6qZ/+pH7/6/rDS5awvgOE9ZLAAAAAElFTkSuQmCC`;

export const APPLE_TOUCH_ICON_PNG_B64 = `iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAYAAAA9zQYyAAAACXBIWXMAAAsTAAALEwEAmpwYAAAGKUlEQVR4nO2bzWqdVRSGN72AtqO0WicWJ1KtoTi0dGjTK8gFGGtnH1ghJpXOw1l0kHoTUvlIU6rQa9Dg2R9W8OcK2guwky0nkIGU0kTfsvZZ63nhnWWwz7ufnTwcSCmEEEIIIYQQQgghhBBCCCGEEEII6SG12Xptsyd0Fm2DrZIxtdlYmzVq0TYYSra0dvfUvM2edTA+bdoNpnZvtWTL4kMDU7zHNG+z54tfViVbFn+WvMen9iY2GEvG4M9hH9RQsgV/jtsJf/a/BGqSDfBnYGrBNsCfO7gE2mQb4M8AZWE2wJ87uARqkg3wZ2CK9pjGkjF8/xy2Q8kWvn+O24nvn/0vgZpkA/wZmKI9prFkDP4ctkPJFvw5bif82f8SqEk2wJ+BKdpjGkvG4M9hO5RswZ/jdsKf/S+BmmQD/BmYoj2msWQM/hy2Q8kW/DluJ/zZ/xKoSTbAn4Ep2mMaS8bgz2E7lGzBn+N2wp/9L4GaZAP8GZiiPaaxZAz+HLZDyRb8OW4n/Nn/EqhJNsCfgSnaYxpLxuDPYTuUbMGf43bCn5evj3/farsPNw77+I9t9/PUToo/L1n3ft1sn3z6YTt95uy/evX65bb3dNP9fNW/+POy9Lufvmzn3l55Ceajnr+w0h4c3HY/Z/Ut/rwM/fnvnfb+6ruvhPmol65cbAcvdtzPW52KPy9Jd/c+ey3MR72/v+F+3upQ/HmJenN77dhAf3Fnzf281af487J0/da1YwO9+Fnv81af4s8dXAJAN81G+HMHoAK0SfbBnzuAFKBNuRH+7A0pQJtyI/zZG1KANtk++HMHkAK0SbbBnzsAFKBNuQ/+7A0oQJtyH/zZG1CANtk2+HMHgAK0SXbBnzuAE6BNuQ3+7A0nQJtyG/zZG04ANtku+HMHcAK0STbBnzsAE6BNuQv+7A0mQJtyF/zZG0yANtkm+HMHYAK0SfbAnzuAEqBNuQn+7A0lQJtyE/zZG0qANtke+HMHUAK0SbbAnzsAEgBNuQf+7A0kQJtyD/zZG0iANtkW+HMHQAK0SXbAnzuAEaBNuQX+7A0jQJtyC/zZG0aANtkO+HMHMAK0STbAnzsAEQBNuQP+7A0iQJtyB/zZG0SANtkG+HMHIAK0ZgP8uQMIAdqUG+DP3hACtCk3wJ+9IQRok22AP3cAIUCbZAP8uQMAAdqUG+DP3gACtCk3wJ+9AQRok22AP3cAIECbZAP8uQP4ANqUG+DP3vABtCk3wJ+94QNok22AP3cAH0CbZAP8uQPwANqUG+DP3uABtCk3wJ+9wQNok22AP3cAHkCbZAP8uQPoANqUG+DP3tABtCk3wJ+9oQNok22AP3cAHUCbZAP8uQPgANqUG+DP3sABtCk3wJ+9gQNok22AP3cAHECbZAP8uQPYANqUG+DP3rABtCk3wJ+9YQNok22AP3cAG0CbZAP8uQPQANqUG+DP3qABtCk3wJ+9QQNok22AP3cAGkCbZAP8uQPIANqUG+DPmXpze62dPnP2WL31zQ3389aTF3/O1N2HG8cG+ttHn7uft56w+HOyHrzYaZeuXHwtzB98/N7hz3qft56g+HPSPji43c5fWHklzG+9c659/8tX7uesJy/+nLV7Tzfb1euXX4L52o2P2v5vX7ufr/634s/Z+8Of2+3+/sZhf/zrjvt56v8o/tzBJVCTbIA/A1O0xzSWjFl88A7Gp02+Af4MWHEe1tTurZZsWXxo7+GpyTfAnwEr2sMaS8bgz2E7lGxp7e6peZs962B82rQb4M9AFeZRzdvs+eKXVcmWxZ8l7/GpvYnW/d2iwC0CBAgAIAAAAAAAAgAAAAAAQIECBAgAIAAAAAAAAgAAAAAAQIECBAgAIAAAAAAAAgAAAAAAQIECBAgAIAAAAAAAAgAAAAAAQIEC`;

/**
 * `src/lib/site.ts`, the one file the site's facts are written in. The name is
 * a JSON string there, which is also a valid TypeScript string for any name;
 * the pages print it with `html`, which escapes it.
 */
export const siteModule = (
  siteName: string,
): string => `// src/lib/site.ts: the facts about this site, each written once. The header, the footer and every page's head
// tags read them from here when the site is built, so a new name or description is one edit.
export const SITE = {
  /** The site's name: the header, the footer, every page's title and the home page's welcome. */
  name: ${JSON.stringify(siteName)},
  /** One or two sentences about the site, for search results: every page's description. */
  description: "A fast, modern website built with Bascik.",
};
`;

/**
 * The site's name as text, from `src/lib/site.ts`. The header, the footer and
 * the home page's welcome use it. No line break at the end: it would print as
 * a space after the name.
 */
export const SITE_NAME_HTML = `<script data-bascik-build-once type="text/typescript">
  import { html } from "@bascik/bascik/html";
  import { SITE } from "@/lib/site.ts";
  export default () => html\`\${SITE.name}\`;
</script>`;

/**
 * Head component: charset, viewport, description, favicon, and pre-paint theme
 * restoration. Other templates take this without its description line; the
 * default starter prints the one in `src/lib/site.ts` (`DEFAULT_SITE_META_HTML`).
 */
export const SITE_META_HTML = `<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="light dark" />
<meta name="description" content="A fast, modern website built with Bascik." />
<link rel="icon" href="/favicon.ico" sizes="any" />
<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32x32.png" />
<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg" />
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png" />
<script type="text/typescript">
  try {
    const saved = localStorage.getItem('theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
  } catch { /* System colors remain available when storage is blocked. */ }
</script>
`;

/** The default starter's `site-meta`: the shared head tags with the description from `src/lib/site.ts`. */
export const DEFAULT_SITE_META_HTML = SITE_META_HTML.replace(
  /<meta name="description".*\n/,
  () => `<script data-bascik-build-once type="text/typescript">
  import { html } from "@bascik/bascik/html";
  import { SITE } from "@/lib/site.ts";
  export default () => html\`<meta name="description" content="\${SITE.description}" />\`;
</script>
`,
);

export const SITE_HEADER_CSS = `.skip-link {
  position: absolute;
  left: 16px;
  top: 8px;
  padding: 8px 14px;
  border-radius: var(--r-sm);
  background: var(--accent);
  color: var(--on-accent, #18191b);
  font-weight: 600;
  z-index: 200;
}
/* Hidden until focused. Clipping, not an offset, keeps it hidden when something sits above the header. */
.skip-link:not(:focus) {
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

header {
  position: sticky;
  top: 0;
  z-index: 100;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.container { max-width: 1200px; margin: 0 auto; padding: 0 28px; }

nav {
  display: flex;
  align-items: center;
  height: 60px;
  gap: 24px;
}

.logo {
  font-weight: 700;
  font-size: 1rem;
  color: var(--text);
  letter-spacing: -0.01em;
  /* A long site name is cut short: the header stays on one line and the page never gets wider. */
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.logo:hover { opacity: 0.8; }

/* The links and, at phone width, the theme row under them. */
.panel { display: flex; align-items: center; margin-left: auto; }

.menu {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  gap: 4px;
}
.menu a {
  display: block;
  padding: 6px 12px;
  font-size: 0.9rem;
  color: var(--text-muted);
  border-radius: var(--r-sm);
  text-decoration: none;
  white-space: nowrap;
}
.menu a:hover { color: var(--text); background: var(--elevated); opacity: 1; }

/* The phone-width menu button: three bars that become a cross while the menu is open. */
.toggle {
  display: none;
  align-items: center;
  justify-content: center;
  flex: 0 0 44px;
  width: 44px;
  height: 44px;
  margin-left: auto;
  padding: 0;
  border: 0;
  border-radius: var(--r-sm);
  background: none;
  cursor: pointer;
  touch-action: manipulation;
}
.toggle:hover { background: var(--elevated); }
.toggle-icon,
.toggle-icon::before,
.toggle-icon::after {
  display: block;
  width: 20px;
  height: 2px;
  border-radius: 2px;
  background: var(--text);
}
.toggle-icon { position: relative; }
.toggle-icon::before,
.toggle-icon::after { content: ""; position: absolute; left: 0; }
.toggle-icon::before { translate: 0 -6px; }
.toggle-icon::after { translate: 0 6px; }
.toggle[aria-expanded="true"] .toggle-icon { background: transparent; }
.toggle[aria-expanded="true"] .toggle-icon::before { translate: 0 0; rotate: 45deg; }
.toggle[aria-expanded="true"] .toggle-icon::after { translate: 0 0; rotate: -45deg; }
@media (prefers-reduced-motion: no-preference) {
  .toggle-icon::before,
  .toggle-icon::after { transition: translate 150ms ease-out, rotate 150ms ease-out; }
}

.theme {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 44px;
  width: 44px;
  height: 44px;
  padding: 10px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.theme[hidden] { display: none; }
.theme:hover { color: var(--text); background: var(--elevated); }
.theme svg { width: 22px; height: 22px; }
.theme .sun { display: none; }
.theme[aria-pressed="true"] .sun { display: block; }
.theme[aria-pressed="true"] .moon { display: none; }

/* The theme row at the bottom of the phone menu. */
.mobile { display: none; }

@media (max-width: 640px) {
  .container { padding: 0 16px; }
  /* Without JavaScript there is no menu button: the links wrap under the logo, and the header scrolls away with
     the page instead of covering it. */
  header:has(.toggle[hidden]) { position: static; }
  /* The site name keeps the place it has beside the menu button. */
  header:has(.toggle[hidden]) nav { flex-wrap: wrap; padding-block: 8px; }
  header:has(.toggle[hidden]) .logo { line-height: 44px; }
  nav { min-height: 60px; height: auto; gap: 8px; }
  .menu { flex-wrap: wrap; }

  .toggle:not([hidden]) { display: flex; }
  /* The theme switch moves into the menu. */
  .toggle:not([hidden]) ~ .theme { display: none; }

  /* The open menu covers the screen below the header. */
  .toggle:not([hidden]) + .panel {
    display: none;
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    /* The script sets the exact height from the header's bottom edge when the menu opens. */
    height: calc(100dvh - 60px);
    overflow-y: auto;
    flex-direction: column;
    align-items: stretch;
    margin: 0;
    padding: 20px 16px 40px;
    background: var(--bg);
  }
  .toggle[aria-expanded="true"] + .panel { display: flex; }
  .toggle:not([hidden]) + .panel .menu { flex-direction: column; flex-wrap: nowrap; }
  .toggle:not([hidden]) + .panel .menu a {
    display: flex;
    align-items: center;
    min-height: 44px;
    padding: 8px 12px;
  }

  .toggle:not([hidden]) + .panel .mobile { display: block; }
  .separator { margin: 16px 0 20px; border: 0; border-top: 1px solid var(--border); }
  .mobile-theme {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 44px;
    padding: 8px 12px;
    border: 0;
    border-radius: var(--r-sm);
    background: none;
    color: var(--text-muted);
    font: inherit;
    font-size: 0.9rem;
    text-align: left;
    cursor: pointer;
  }
  .mobile-theme[hidden] { display: none; }
  .mobile-theme:hover { color: var(--text); background: var(--elevated); }
  .mobile-theme svg { flex: 0 0 18px; width: 18px; height: 18px; }
  .mobile-theme .sun { display: none; }
  .mobile-theme[data-dark="true"] .sun { display: block; }
  .mobile-theme[data-dark="true"] .moon { display: none; }
}
`;

/**
 * Sticky top nav with the site's name. At phone width the links collapse behind a menu button at the top
 * right, and the theme switch moves to the bottom of the open menu, as on the Bascik docs site.
 */
export const SITE_HEADER_HTML = `<style>
${SITE_HEADER_CSS}</style>
<header data-testid="site-header">
  <a href="#main" class="skip-link" data-testid="site-header-skip-link">Skip to content</a>
  <div class="container">
    <nav aria-label="Main" data-testid="site-header-nav">
      <a href="/" class="logo" data-testid="site-header-logo"><site-name /></a>
      <button id="nav-toggle" type="button" class="toggle" aria-label="Toggle menu" aria-controls="nav-menu" aria-expanded="false" data-testid="site-header-nav-toggle" hidden>
        <span class="toggle-icon"></span>
      </button>
      <div id="nav-menu" class="panel" data-testid="site-header-nav-menu">
        <ul class="menu">
          <li><a href="/" data-testid="site-header-home">Home</a></li>
          <li><a href="/about" data-testid="site-header-about">About</a></li>
          <li><a href="/contact" data-testid="site-header-contact">Contact</a></li>
        </ul>
        <div class="mobile">
          <hr class="separator" />
          <button id="mobile-theme" type="button" class="mobile-theme" aria-label="Switch to dark theme" data-testid="site-header-mobile-theme" hidden>
            <svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true" focusable="false"><path d="M20.8 13A9 9 0 0 1 11 3.2 9 9 0 1 0 20.8 13Z" /></svg>
            <svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5" /></svg>
            <span id="mobile-theme-label">Dark</span>
          </button>
        </div>
      </div>
      <button id="theme" type="button" class="theme" aria-label="Toggle dark mode" aria-pressed="false" data-testid="site-header-theme-toggle" hidden>
        <svg class="moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true" focusable="false"><path d="M20.8 13A9 9 0 0 1 11 3.2 9 9 0 1 0 20.8 13Z" /></svg>
        <svg class="sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5" /></svg>
      </button>
    </nav>
  </div>
</header>
<script type="text/typescript">
  const toggle = document.getElementById('nav-toggle') as HTMLButtonElement;
  const panel = document.getElementById('nav-menu') as HTMLElement;
  const header = toggle.closest('header') as HTMLElement;
  const setOpen = (open: boolean): void => {
    if (open) {
      // The menu fills the screen below the header, so bring the header to the top and measure it.
      header.scrollIntoView();
      panel.style.height = 'calc(100dvh - ' + header.getBoundingClientRect().bottom + 'px)';
    } else panel.style.height = '';
    toggle.setAttribute('aria-expanded', String(open));
    // The page behind the open menu does not scroll.
    document.body.style.overflow = open ? 'hidden' : '';
  };
  toggle.addEventListener('click', (): void => {
    setOpen(toggle.getAttribute('aria-expanded') !== 'true');
  });
  header.addEventListener('keydown', (event): void => {
    if (event.key !== 'Escape' || toggle.getAttribute('aria-expanded') !== 'true' || toggle.getClientRects().length === 0) return;
    setOpen(false);
    toggle.focus();
  });
  // Leaving phone width closes the menu, so the page is never left unable to scroll.
  matchMedia('(max-width: 640px)').addEventListener('change', (): void => setOpen(false));
  toggle.hidden = false;

  // Two controls switch the theme: the icon button beside the links, and a labeled row in the phone menu.
  const theme = document.getElementById('theme') as HTMLButtonElement;
  const mobileTheme = document.getElementById('mobile-theme') as HTMLButtonElement;
  const mobileLabel = document.getElementById('mobile-theme-label') as HTMLSpanElement;
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const isDark = (): boolean => root.dataset.theme === 'dark' ||
    (root.dataset.theme !== 'light' && system.matches);
  const sync = (): void => {
    const dark = isDark();
    theme.setAttribute('aria-pressed', String(dark));
    // The row names the theme it switches to.
    mobileTheme.dataset.dark = String(dark);
    mobileTheme.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    mobileLabel.textContent = dark ? 'Light' : 'Dark';
  };
  const switchTheme = (): void => {
    root.classList.add('theme-switching');
    root.dataset.theme = isDark() ? 'light' : 'dark';
    try { localStorage.setItem('theme', root.dataset.theme); } catch { /* Use this choice for the current page. */ }
    sync();
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
  };
  theme.addEventListener('click', switchTheme);
  mobileTheme.addEventListener('click', switchTheme);
  system.addEventListener('change', sync);
  window.addEventListener('pageshow', sync);
  sync();
  theme.hidden = false;
  mobileTheme.hidden = false;
</script>
`;

export const SITE_FOOTER_CSS = `footer {
  border-top: 1px solid var(--border);
  padding: 28px 0;
}

.container { max-width: 1200px; margin: 0 auto; padding: 0 28px; }

.inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

/* "anywhere", not "break-word": a flex item is otherwise as wide as its longest word. */
.copy { font-size: 0.85rem; color: var(--text-muted); overflow-wrap: anywhere; }

nav {
  display: flex;
  gap: 20px;
}
nav a {
  font-size: 0.85rem;
  color: var(--text-muted);
}
nav a:hover { color: var(--text); opacity: 1; }

@media (max-width: 480px) {
  .container { padding: 0 16px; }
  .inner { flex-direction: column; align-items: flex-start; }
}
`;

/** Footer with the site's name and a build-time year. */
export const SITE_FOOTER_HTML = `<style>
${SITE_FOOTER_CSS}</style>
<footer data-testid="site-footer">
  <div class="container">
    <div class="inner">
      <span class="copy">
        &copy; <script data-bascik-build-once type="text/typescript">export default (): string => String(new Date().getFullYear());</script>
        <span><site-name /></span>
      </span>
      <nav aria-label="Footer navigation" data-testid="site-footer-nav">
        <a href="/" data-testid="site-footer-home">Home</a>
        <a href="/about" data-testid="site-footer-about">About</a>
        <a href="/contact" data-testid="site-footer-contact">Contact</a>
      </nav>
    </div>
  </div>
</footer>
`;

export const FEATURE_CARD_CSS = `article {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r);
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: var(--shadow);
}
article:hover {
  border-color: var(--border-hover);
}
@media (prefers-reduced-motion: no-preference) {
  article { transition: border-color 160ms ease, transform 160ms ease; }
  article:hover { transform: translateY(-2px); }
}

header {
  font-size: 0.7rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: .1em;
  color: var(--accent);
}
header:empty { display: none; }

.body { flex: 1; }
/* The h3 and p arrive through the slot from the usage site. Scoping turns a
   bare element selector into a class only this template's own elements get;
   an element name inside :is() is left as written, so these match. */
.body :is(h2, h3) { margin: 0 0 6px; font-size: 1rem; color: var(--text); }
.body :is(p) { margin: 0; font-size: 0.88rem; color: var(--text-muted); }

footer {
  padding-top: 12px;
  border-top: 1px solid var(--border);
  margin-top: auto;
}
footer:empty { display: none; }
`;

/**
 * Card component demonstrating named slots.
 * Slots: header (label/icon area), default (title + body), footer (actions).
 * A slot marker is replaced by the slot content, its own tag and classes
 * included, so each styled zone wraps its marker instead of carrying it.
 * An unfilled slot leaves its zone empty, and `:empty` hides it.
 */
export const FEATURE_CARD_HTML = `<style>
${FEATURE_CARD_CSS}</style>
<article data-testid="feature-card">
  <header><div data-bascik-slot="header"></div></header>
  <div class="body"><div data-bascik-slot></div></div>
  <footer><div data-bascik-slot="footer"></div></footer>
</article>
`;

export const MY_COUNTER_CSS = `.counter {
  display: inline-flex;
  align-items: center;
  gap: 16px;
  font-size: 1.25rem;
}

output {
  font-family: var(--mono);
  font-size: 1.5rem;
  min-width: 2ch;
  text-align: center;
  color: var(--accent);
}
.value[data-value^='-'] { color: var(--error); }

.btn {
  display: inline-flex; align-items: center; gap: 8px;
  min-height: 44px; padding: 10px 22px; border: 1px solid transparent; border-radius: var(--r-sm);
  font-size: 0.9rem; font-weight: 600; cursor: pointer;
  text-decoration: none; line-height: 1.3;
}
.btn-primary { background: var(--accent); color: var(--on-accent, #18191b); }
.btn-ghost   { background: var(--surface) var(--panel); color: var(--text); border-color: var(--border); }
@media (hover: hover) {
  .btn-primary:hover { background: var(--accent-hover, var(--accent)); color: var(--on-accent, #18191b); }
  .btn-ghost:hover   { border-color: var(--accent); color: var(--accent); }
}
.btn:disabled { opacity: 0.5; pointer-events: none; }
`;

/** Interactive counter: two instances on a page stay fully independent. */
export const MY_COUNTER_HTML = `<style>
${MY_COUNTER_CSS}</style>
<div class="counter" role="group" aria-label="Counter" data-testid="my-counter">
  <button id="btn-dec" type="button" class="btn btn-ghost" aria-label="Decrease" data-testid="my-counter-dec" disabled>−</button>
  <output id="count-val" class="value" data-value="0" aria-live="polite" data-testid="my-counter-value">0</output>
  <button id="btn-inc" type="button" class="btn btn-primary" aria-label="Increase" data-testid="my-counter-inc" disabled>+</button>
</div>
<script type="text/typescript">
  // Each instance has scoped ids. Reflect the raw number; CSS alone detects its minus sign.
  let count: number = 0;
  const val = document.getElementById('count-val') as HTMLOutputElement;
  const show = (next: number): void => {
    count = next;
    val.textContent = String(count);
    val.dataset.value = String(count);
  };
  // The buttons do nothing without this script, so they are off until it runs.
  const decrease = document.getElementById('btn-dec') as HTMLButtonElement;
  const increase = document.getElementById('btn-inc') as HTMLButtonElement;
  decrease.addEventListener('click', () => show(count - 1));
  increase.addEventListener('click', () => show(count + 1));
  decrease.disabled = false;
  increase.disabled = false;
</script>
`;

export const CONTACT_FORM_CSS = `.form { max-width: 520px; }

.field { margin-bottom: 20px; }
.field label {
  display: block; font-size: 0.88rem; font-weight: 600;
  color: var(--text); margin-bottom: 6px;
}
.field input,
.field textarea {
  width: 100%; background: var(--elevated); border: 1px solid var(--border);
  border-radius: var(--r-sm); color: var(--text); font-family: inherit;
  font-size: 0.9rem; padding: 10px 14px;
}
.field input::placeholder,
.field textarea::placeholder { color: var(--text-muted); opacity: 1; }
.field input:focus,
.field textarea:focus { border-color: var(--accent); }
.field textarea { min-height: 120px; resize: vertical; }

.btn {
  display: inline-flex; align-items: center; gap: 8px;
  min-height: 44px; padding: 10px 22px; border: 1px solid transparent; border-radius: var(--r-sm);
  font-size: 0.9rem; font-weight: 600; cursor: pointer;
  line-height: 1.3;
  background: var(--accent); color: var(--on-accent, #18191b);
}
@media (hover: hover) {
  .btn:hover { background: var(--accent-hover, var(--accent)); }
}

.status { margin: 16px 0 0; color: var(--accent); }
`;

/**
 * Contact form. The starter has no backend, so submitting shows a note in
 * place of sending: connect the form to your own endpoint in its script.
 * Field names ship as written, so `new FormData(form)` has the keys name,
 * email and message.
 */
export const CONTACT_FORM_HTML = `<style>
${CONTACT_FORM_CSS}</style>
<form id="contact-form" class="form" method="post" data-testid="contact-form">
  <div class="field">
    <label for="name">Name</label>
    <input type="text" id="name" name="name" placeholder="Your name" autocomplete="name" data-testid="contact-form-name" />
  </div>
  <div class="field">
    <label for="email">Email</label>
    <input type="email" id="email" name="email" placeholder="you@example.com" autocomplete="email" data-testid="contact-form-email" />
  </div>
  <div class="field">
    <label for="message">Message</label>
    <textarea id="message" name="message" placeholder="How can we help?" data-testid="contact-form-message"></textarea>
  </div>
  <button type="submit" class="btn" data-testid="contact-form-submit">Send message</button>
  <p id="contact-status" class="status" role="status" data-testid="contact-form-status" hidden></p>
  <noscript><p class="status">This form needs JavaScript to send.</p></noscript>
</form>
<script type="text/typescript">
  const form = document.getElementById('contact-form') as HTMLFormElement;
  const status = document.getElementById('contact-status') as HTMLParagraphElement;
  form.addEventListener('submit', (event: SubmitEvent): void => {
    // Nothing receives the form yet: send it to your own endpoint here.
    // e2e/app.spec.ts submits this form, so a route in src/api/ must skip the
    // real send when process.env.BASCIK_CHECKS is '1'.
    event.preventDefault();
    status.textContent = 'Thanks! This starter form does not send anything yet.';
    status.hidden = false;
  });
</script>
`;

// ─── Component Tests ──────────────────────────────────────────────────────────

export const SITE_META_TEST = `import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

describe('site-meta component', () => {
  const path = join(process.cwd(), 'src/components/site-meta/site-meta.html');

  it('contains head metadata and uses the inline global stylesheet config', async () => {
    const html = await readFile(path, 'utf8');
    expect(html).toContain('charset="UTF-8"');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('<meta name="color-scheme" content="light dark"');
    expect(html).toContain('name="description"');
    expect(html).toContain('SITE.description');
    expect(html).toContain('favicon.ico');
    expect(html).toContain('favicon-32x32.png');
    expect(html).toContain('favicon.svg');
    expect(html).toContain('apple-touch-icon.png');
    expect(html).not.toContain('rel="stylesheet"');
    const config = await readFile(join(process.cwd(), 'bascik.config.ts'), 'utf8');
    expect(config).toContain("inlineStyles: ['src/pages/css/styles.css']");
  });
});
`;

export const SITE_NAME_TEST = `import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

describe('site-name component', () => {
  const path = join(process.cwd(), 'src/components/site-name/site-name.html');

  it('prints the name from src/lib/site.ts', async () => {
    const html = await readFile(path, 'utf8');
    expect(html).toContain('from "@/lib/site.ts"');
    expect(html).toContain('SITE.name');
  });
});
`;

export const SITE_HEADER_TEST = `import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

describe('site-header component', () => {
  const path = join(process.cwd(), 'src/components/site-header/site-header.html');

  it('renders the site name and navigation links', async () => {
    const html = await readFile(path, 'utf8');
    expect(html).toContain('<site-name />');
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/about"');
    expect(html).toContain('href="/contact"');
    expect(html).toContain('id="nav-toggle"');
  });

  it('keeps the phone menu state in aria-expanded and puts a labeled theme row in the menu', async () => {
    const html = await readFile(path, 'utf8');
    expect(html).toMatch(/<button id="nav-toggle"[^>]*aria-controls="nav-menu"[^>]*aria-expanded="false"[^>]*hidden>/);
    expect(html).toContain('.toggle[aria-expanded="true"] + .panel');
    expect(html).toMatch(/<button id="mobile-theme"[^>]*data-testid="site-header-mobile-theme"[^>]*hidden>/);
    expect(html).toContain('<span id="mobile-theme-label">');
  });
});
`;

export const SITE_FOOTER_TEST = `import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

describe('site-footer component', () => {
  const path = join(process.cwd(), 'src/components/site-footer/site-footer.html');

  it('renders the site name and build-once year script', async () => {
    const html = await readFile(path, 'utf8');
    expect(html).toContain('<site-name />');
    expect(html).toContain('data-bascik-build-once');
    expect(html).toContain('getFullYear');
  });
});
`;

export const FEATURE_CARD_TEST = `import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

describe('feature-card component', () => {
  const path = join(process.cwd(), 'src/components/feature-card/feature-card.html');

  it('defines header, default, and footer slots', async () => {
    const html = await readFile(path, 'utf8');
    expect(html).toContain('data-bascik-slot="header"');
    expect(html).toContain('data-bascik-slot');
    expect(html).toContain('data-bascik-slot="footer"');
  });
});
`;

export const MY_COUNTER_TEST = `import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

describe('my-counter component', () => {
  const path = join(process.cwd(), 'src/components/my-counter/my-counter.html');

  it('renders increment and decrement controls with scoped script', async () => {
    const html = await readFile(path, 'utf8');
    expect(html).toContain('id="btn-dec"');
    expect(html).toContain('id="btn-inc"');
    expect(html).toContain('id="count-val"');
    expect(html).toContain('addEventListener');
    expect(html).toContain('data-value="0"');
    expect(html).toContain("val.dataset.value = String(count)");
    expect(html).toContain(".value[data-value^='-']");
    expect(html).not.toContain("dataset.state");
  });
});
`;

export const CONTACT_FORM_TEST = `import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

describe('contact-form component', () => {
  const path = join(process.cwd(), 'src/components/contact-form/contact-form.html');

  it('labels every field and handles submit in a TypeScript script', async () => {
    const html = await readFile(path, 'utf8');
    for (const id of ['name', 'email', 'message']) {
      expect(html).toContain(\`for="\${id}"\`);
      expect(html).toContain(\`id="\${id}"\`);
    }
    expect(html).toContain('data-testid="contact-form-submit"');
    expect(html).toContain('<script type="text/typescript">');
    expect(html).toContain('preventDefault');
  });
});
`;

// ─── Pages ───────────────────────────────────────────────────────────────────

/** Every page of the default starter. `title` goes before the site's name in the page's title. */
const pageShell = (
  title: string,
  body: string,
  page: string,
): string => `<!doctype html>
<html lang="en">
<head>
  <site-meta />
  <script data-bascik-build type="text/typescript">
    import { html } from "@bascik/bascik/html";
    import { SITE } from "@/lib/site.ts";
    export default () => html\`<title>${title} - \${SITE.name}</title>\`;
  </script>
</head>
<body>
  <site-header />
  <main id="main" data-testid="${page}-main">
${body}
  </main>
  <site-footer />
</body>
</html>
`;

/** The extra feature card a hosted template adds, linking to the page its host renders. */
const edgeFeatureCard = (runtime: string): string => `
          <feature-card data-testid="feature-edge">
            <div data-bascik-slot="header">Edge</div>
            <h3>Rendered per request</h3>
            <p>Server scripts and API routes run in ${runtime}. Static pages stay on the CDN.</p>
            <div data-bascik-slot="footer"><a href="/edge" class="btn btn-ghost">See it run →</a></div>
          </feature-card>`;

export const indexPage = (options: { adapter?: Adapter } = {}): string =>
  pageShell(
    "Home",
    `    <section class="hero">
      <div class="container">
        <p class="section-label">Welcome</p>
        <h1>Welcome to <span><site-name /></span></h1>
        <p>A Bascik site. HTML components, scoped CSS, and zero runtime overhead.</p>
        <div class="hero-actions">
          <a href="/about" class="btn btn-primary">About</a>
          <a href="/contact" class="btn btn-ghost">Contact</a>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="container">
        <p class="section-label">Features</p>
        <h2>Why Bascik</h2>
        <p>Each card below is a <code>&lt;feature-card&gt;</code> component with three named slots: <code>header</code>, default, and <code>footer</code>.</p>
        <div class="grid-3 mt-28">
          <feature-card data-testid="feature-zero-runtime">
            <div data-bascik-slot="header">Zero runtime</div>
            <h3>No framework overhead</h3>
            <p>Components compile at build time. Nothing extra ships to the browser.</p>
            <div data-bascik-slot="footer"><a href="/about" class="btn btn-ghost">Learn more →</a></div>
          </feature-card>
          <feature-card data-testid="feature-scoped-css">
            <div data-bascik-slot="header">Scoped CSS</div>
            <h3>Styles that never leak</h3>
            <p>Each component's class names are automatically namespaced at build time.</p>
            <div data-bascik-slot="footer"><a href="/about" class="btn btn-ghost">Learn more →</a></div>
          </feature-card>
          <feature-card data-testid="feature-named-slots">
            <div data-bascik-slot="header">Named slots</div>
            <h3>Flexible composition</h3>
            <p>Pass header, body, and footer content into components from the usage site.</p>
            <div data-bascik-slot="footer"><a href="/about" class="btn btn-ghost">Learn more →</a></div>
          </feature-card>${options.adapter ? edgeFeatureCard(HOST_RUNTIME[options.adapter]) : ""}
        </div>
      </div>
    </section>

    <section class="section">
      <div class="container">
        <p class="section-label">Interactive</p>
        <h2>Counter component</h2>
        <p>Each instance holds its own count and stays independent. CSS monitors the reflected numeric <code>data-value</code>: <code>.value[data-value^='-']</code> turns negative values red. The script only updates the number; Bascik scopes the selector and each instance's IDs.</p>
        <div class="counter-row">
          <my-counter />
          <my-counter />
        </div>
      </div>
    </section>`,
    "home",
  );

export const ABOUT_PAGE: string = pageShell(
  "About",
  `    <div class="container">
      <section class="section">
        <p class="section-label">About</p>
        <h1>About us</h1>
        <p class="page-intro">This is the about page. Tell visitors who you are and what you do.</p>

        <div class="grid-2 mt-32">
          <feature-card data-testid="about-mission">
            <div data-bascik-slot="header">Mission</div>
            <h2>Our mission</h2>
            <p>Describe your mission or purpose here. Keep it concise and genuine.</p>
          </feature-card>
          <feature-card data-testid="about-approach">
            <div data-bascik-slot="header">Approach</div>
            <h2>Our approach</h2>
            <p>Explain how you work or what makes you different from others.</p>
          </feature-card>
        </div>

        <div class="callout mt-40">
          <p>Want to work together? <a href="/contact">Get in touch →</a></p>
        </div>
      </section>
    </div>`,
  "about",
);

export const CONTACT_PAGE: string = pageShell(
  "Contact",
  `    <div class="container">
      <section class="section">
        <p class="section-label">Contact</p>
        <h1>Get in touch</h1>
        <p class="page-intro">Have a question or want to work together? Fill out the form below.</p>

        <contact-form />
      </section>
    </div>`,
  "contact",
);

export const NOT_FOUND_PAGE: string = pageShell(
  "404",
  `    <div class="container">
      <section class="section not-found">
        <p class="section-label">Error</p>
        <p class="not-found-code">404</p>
        <h1>Page not found</h1>
        <p class="not-found-text">The page you're looking for doesn't exist.</p>
        <a href="/" class="btn btn-primary">Go home</a>
      </section>
    </div>`,
  "404",
);

// ─── Hosted templates (Cloudflare, Netlify) ───────────────────────────────────

/**
 * A page with a `data-bascik-server` script. The hosting adapter keeps it out
 * of the static upload and renders it per request (in the Cloudflare Worker
 * or the Netlify Function); `bascik --server` renders it on Node. The script returns the starter's `<feature-card>` around its
 * greeting, and the host renders that tag into the component's markup and
 * scoped CSS per request: this page does not use the card in its own markup.
 * The script builds its markup with `html` from @bascik/bascik/html, which
 * escapes the query parameter for where it lands.
 */
export const edgePage = (runtime = HOST_RUNTIME.cloudflare): string =>
  pageShell(
    "Edge",
    `    <div class="container">
      <section class="section">
        <p class="section-label">Edge</p>
        <h1>Rendered per request</h1>
        <p class="page-intro">The card below comes from a <code>&lt;script data-bascik-server&gt;</code> block. It runs on every request, so the time changes on reload and <a href="/edge?name=collin">?name=collin</a> changes the greeting. The script returns a <code>&lt;feature-card&gt;</code> tag, and the server renders it into the component, scoped CSS included.</p>

        <h2 class="mt-28">Your greeting</h2>
        <div class="edge-greeting">
          <script data-bascik-server type="text/typescript">
            import { html } from "@bascik/bascik/html";

            export default function (request: Request): string {
              // Query parameters are untrusted: html escapes each value for where it lands.
              const name = new URL(request.url).searchParams.get("name") ?? "visitor";
              return html\`<feature-card data-testid="edge-card">
                <div data-bascik-slot="header">Server script</div>
                <h3 data-testid="edge-greeting">Hello, \${name}</h3>
                <p>Rendered at <code>\${new Date().toISOString()}</code></p>
                <div data-bascik-slot="footer"><a href="/edge" class="btn btn-ghost">Reload →</a></div>
              </feature-card>\`;
            }
          </script>
        </div>

        <div class="callout mt-40">
          <p>The same ${runtime.replace(/^a /, "")} answers <a href="/api/hello">/api/hello</a>, an API route in <code>src/api/hello.ts</code>.</p>
        </div>
      </section>
    </div>`,
    "edge",
  );

/**
 * An API route served at /api/hello. \`context.platform\` names the host, so the
 * same handler answers "cloudflare" from the Worker, "netlify" from the Netlify
 * Function and "node" from \`bascik --server\`.
 */
export const HELLO_API_ROUTE = `export const GET = async (
  request: Request,
  context: { remoteIp: string; platform?: { name: string } },
): Promise<Response> =>
  Response.json({
    hello: new URL(request.url).searchParams.get("name") ?? "world",
    platform: context.platform?.name ?? "unknown",
  });
`;

// ─── Validation ───────────────────────────────────────────────────────────────

/**
 * Returns an error message if the name is invalid, or null if it is fine.
 *
 * The name is a new folder under the current directory: one name, or a relative
 * path such as `sites/my-site` whose last segment names the site. `.`, `..`, an
 * absolute path and whitespace are refused, because the folder would be the
 * current or a parent directory, would not be where the printed `cd` points, or
 * would not be a valid npm package name.
 */
export function validateProjectName(name: string): string | null {
  if (!name.trim()) return "Project name cannot be empty.";
  if (!/^[a-z0-9@._/\- ]+$/i.test(name)) {
    return `"${name}" is not a valid directory name.`;
  }
  if (name.includes(" ")) {
    return `"${name}" contains a space. Use dashes instead, such as "${name.trim().replace(/ +/g, () => "-")}".`;
  }
  if (name.startsWith("/")) {
    return `"${name}" is an absolute path. Run create-bascik in the parent folder and pass only the new folder's name.`;
  }
  const segments = name.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return `"${name}" names the current or a parent folder with "." or "..". create-bascik writes a new folder; to add Bascik to an existing project, see ${MANUAL_SETUP_URL}`;
  }
  if (segments.some((segment) => segment === "")) {
    return `"${name}" has an empty path segment. Remove the extra "/".`;
  }
  if (segments.some((segment) => segment.startsWith("."))) {
    return `"${name}" starts a folder name with ".", which hides the folder and is not a valid npm package name.`;
  }
  return null;
}

/** Where the docs explain adding Bascik to a project that already exists. */
export const MANUAL_SETUP_URL =
  "https://bascik.dev/getting-started#manual-setup";

/**
 * The site's name: the last segment of the project name, which is the folder
 * the starter is written to. It is the brand on the pages.
 */
export const siteNameOf = (projectName: string): string =>
  projectName.split("/").pop() ?? projectName;

/**
 * The package.json name for a project name: npm wants it lowercase and without
 * a leading `_`. A scoped `@scope/name` stays scoped; a nested path such as
 * `sites/my-site` uses its last segment.
 */
export const packageNameOf = (projectName: string): string => {
  const name = /^@[^/]+\/[^/]+$/.test(projectName)
    ? projectName
    : siteNameOf(projectName);
  return name.toLowerCase().replace(/^_+/, () => "") || "bascik-app";
};

// ─── Scaffold ─────────────────────────────────────────────────────────────────

/**
 * Scaffold a new Bascik project into `targetDir/<projectName>`.
 *
 * @param projectName  The folder to create, relative to `targetDir` (see `validateProjectName`).
 *                     Its last segment names the site and, lowercased, the package.
 * @param targetDir    Parent directory in which to create the project (defaults to cwd).
 * @param options      `template` is the kind of site (defaults to `DEFAULT_TEMPLATE`; the CLI
 *                     looks a name up in `create/src/templates.ts`). `adapter` adds a deploy adapter.
 */
export async function scaffold(
  projectName: string,
  targetDir: string = process.cwd(),
  options: { template?: StarterTemplate; adapter?: Adapter } = {},
): Promise<ScaffoldResult> {
  const root = join(targetDir, projectName);
  const template = options.template ?? DEFAULT_TEMPLATE;
  const { adapter } = options;
  const context: TemplateContext = {
    siteName: siteNameOf(projectName),
    adapter,
  };
  const notes: string[] = [];

  const dirs = [
    ...new Set([
      ...sharedDirectories(adapter),
      ...template.directories(context),
    ]),
  ];
  const files = [
    ...sharedFiles(packageNameOf(projectName), template, adapter),
    ...template.files(context),
  ];
  assertDistinctPaths(template, files);

  // Nothing is written when the folder already holds a file the starter would replace.
  await assertScaffoldTarget(projectName, root, dirs, files);

  // Create all directories up front
  await Promise.all(
    dirs.map((dir) =>
      mkdir(join(root, ...dir.split("/")), { recursive: true }),
    ),
  );

  await Promise.all([
    // Coding assistants: merged into an AGENTS.md or CLAUDE.md the folder already has.
    // The agent skills are installed afterwards by the CLI, with the skills CLI.
    writeAgentFiles(root, { template: adapter ?? "default" }).then((report) => {
      notes.push(...agentFilesReportLines(report));
    }),

    // Editor: merged into any .vscode files the folder already has, never replaced
    writeVscodeFiles(root).then(async (report) => {
      notes.push(...vscodeReportLines(report));
      if (!(await writeLaunchJsonIfAbsent(root))) {
        notes.push(".vscode/launch.json: could not be written.");
      }
    }),

    // Everything else is the starter's own and is new.
    ...files.map(([path, data]) =>
      typeof data === "string"
        ? writeFile(join(root, ...path.split("/")), data, "utf8")
        : writeFile(join(root, ...path.split("/")), data),
    ),
  ]);

  return { notes };
}

/** The folders every template gets, relative to the project root, with `/` separators. */
const sharedDirectories = (adapter?: Adapter): string[] => [
  "e2e",
  ...(adapter ? ["src/api"] : []),
  "src/pages/assets",
];

/**
 * The files every template gets: the project's root files, the favicons and,
 * with an adapter, the `/api/hello` route. AGENTS.md, CLAUDE.md and the .vscode
 * files are not here: they are merged into what the folder has.
 */
const sharedFiles = (
  packageName: string,
  template: StarterTemplate,
  adapter?: Adapter,
): TemplateFile[] => [
  ["package.json", PACKAGE_JSON(packageName, adapter, template)],
  ["vite.config.ts", VITE_CONFIG],
  [
    ".gitignore",
    (() => {
      const base =
        adapter === "cloudflare"
          ? CLOUDFLARE_GITIGNORE
          : adapter === "netlify"
            ? NETLIFY_GITIGNORE
            : GITIGNORE;
      const entries = template.gitignoreEntries ?? [];
      return entries.length > 0 ? `${base}${entries.join("\n")}\n` : base;
    })(),
  ],
  ...(adapter === "netlify"
    ? ([
        [
          "netlify.toml",
          NETLIFY_TOML +
            (template.netlifyIncludedFiles?.length
              ? `\n[functions]\n  included_files = ${JSON.stringify(template.netlifyIncludedFiles)}\n`
              : ""),
        ],
      ] as TemplateFile[])
    : []),

  // E2E: the web server is \`bascik --server\`, which renders request-time pages on Node
  ["e2e/playwright.config.ts", PLAYWRIGHT_CONFIG],

  [
    "src/pages/favicon.ico",
    Buffer.from(
      template.name === "default"
        ? defaultIcons.FAVICON_ICO_B64
        : template.name === "landing"
          ? LANDING_ICONS.ico
          : FAVICON_ICO_B64,
      "base64",
    ),
  ],
  [
    "src/pages/assets/favicon-32x32.png",
    Buffer.from(
      template.name === "default"
        ? defaultIcons.FAVICON_32_PNG_B64
        : template.name === "landing"
          ? LANDING_ICONS.png32
          : FAVICON_32_PNG_B64,
      "base64",
    ),
  ],
  [
    "src/pages/assets/apple-touch-icon.png",
    Buffer.from(
      template.name === "default"
        ? defaultIcons.APPLE_TOUCH_ICON_PNG_B64
        : template.name === "landing"
          ? LANDING_ICONS.touch
          : APPLE_TOUCH_ICON_PNG_B64,
      "base64",
    ),
  ],
  [
    "src/pages/assets/favicon.svg",
    template.name === "landing"
      ? LANDING_ICONS.svg
      : template.name === "corporate"
        ? CANONICAL_FAVICON_SVG
        : FAVICON_SVG,
  ],

  ...(adapter
    ? ([["src/api/hello.ts", HELLO_API_ROUTE]] as TemplateFile[])
    : []),
];

/** A template that writes a shared file, or one path twice, is a bug in the template. */
const assertDistinctPaths = (
  template: StarterTemplate,
  files: TemplateFile[],
): void => {
  const seen = new Set<string>();
  for (const [path] of files) {
    if (seen.has(path)) {
      throw new Error(
        `The "${template.name}" template writes ${path} twice, or writes a file every template already gets.`,
      );
    }
    seen.add(path);
  }
};

/**
 * What the drafts folder is for. It is also the file that makes `drafts/**`
 * match before the first draft and after the last one is published: the build
 * warns about an entry that matches nothing.
 */
const DRAFTS_README = `# Drafts

Save a page here while you work on it. \`spring-reads.html\` in this folder opens at \`/drafts/spring-reads\` in the dev server, and the build leaves it out. To publish it, move it up into \`src/pages/\`.

Keep this file. With no file here, the build warns that \`drafts/**\` in \`bascik.config.ts\` matches nothing.
`;

/** The folders the default starter creates under `src/`. */
const defaultDirectories = (): string[] => [
  "src/lib",
  "src/pages/css",
  "src/pages/drafts",
  "src/components/site-meta",
  "src/components/site-name",
  "src/components/site-header",
  "src/components/site-footer",
  "src/components/feature-card",
  "src/components/my-counter",
  "src/components/contact-form",
];

/** The files the default starter writes as its own, relative to the project root. */
const defaultFiles = ({
  siteName,
  adapter,
}: TemplateContext): TemplateFile[] => {
  const runtime = adapter && HOST_RUNTIME[adapter];
  return [
    [
      "bascik.config.ts",
      `import { defineConfig } from '@bascik/bascik/config';

export default defineConfig({
  assets: { inlineStyles: ['src/pages/css/styles.css'] },
  // Pages in src/pages/drafts/ open in the dev server and are left out of the build.
  pages: { excludeFromBuild: ['drafts/**'] },
  // Rebuild pages in the dev server when a shared helper or a fact in src/lib/site.ts changes.
  pipeline: { watchPaths: ['src/lib/'] },
});
`,
    ],
    ["e2e/app.spec.ts", runtime ? CLOUDFLARE_E2E_APP_SPEC : E2E_APP_SPEC],

    // The site's facts; the only file that holds its name
    ["src/lib/site.ts", siteModule(siteName)],

    // Global CSS
    ["src/pages/css/styles.css", STYLES_CSS],

    // Pages
    ["src/pages/index.html", indexPage({ adapter })],
    ["src/pages/about.html", ABOUT_PAGE],
    ["src/pages/contact.html", CONTACT_PAGE],
    ["src/pages/404.html", NOT_FOUND_PAGE],
    ["src/pages/drafts/README.md", DRAFTS_README],

    // With an adapter: the edge demo page, next to the shared /api/hello route
    ...(runtime
      ? ([["src/pages/edge.html", edgePage(runtime)]] as TemplateFile[])
      : []),

    // Components
    ["src/components/site-meta/site-meta.html", DEFAULT_SITE_META_HTML],
    ["src/components/site-meta/site-meta.test.ts", SITE_META_TEST],
    ["src/components/site-name/site-name.html", SITE_NAME_HTML],
    ["src/components/site-name/site-name.test.ts", SITE_NAME_TEST],
    ["src/components/site-header/site-header.html", SITE_HEADER_HTML],
    ["src/components/site-header/site-header.test.ts", SITE_HEADER_TEST],
    ["src/components/site-footer/site-footer.html", SITE_FOOTER_HTML],
    ["src/components/site-footer/site-footer.test.ts", SITE_FOOTER_TEST],
    ["src/components/feature-card/feature-card.html", FEATURE_CARD_HTML],
    ["src/components/feature-card/feature-card.test.ts", FEATURE_CARD_TEST],
    ["src/components/my-counter/my-counter.html", MY_COUNTER_HTML],
    ["src/components/my-counter/my-counter.test.ts", MY_COUNTER_TEST],
    ["src/components/contact-form/contact-form.html", CONTACT_FORM_HTML],
    ["src/components/contact-form/contact-form.test.ts", CONTACT_FORM_TEST],
  ];
};

/** The starter you get without `--template`: a small multi-page site that shows components, slots and scoped scripts. */
export const DEFAULT_TEMPLATE: StarterTemplate = {
  name: "default",
  summary: "A small multi-page site: home, about, contact, and a 404 page",
  directories: defaultDirectories,
  files: defaultFiles,
};

/** Thrown before anything is written when the target folder cannot take the starter. */
export class ScaffoldTargetError extends Error {
  override name = "ScaffoldTargetError";
}

/** The file's type, or null when nothing is there (including when a parent is a file). */
const entryAt = async (path: string): Promise<"directory" | "other" | null> => {
  try {
    return (await stat(path)).isDirectory() ? "directory" : "other";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      // A dangling symlink is still in the way of a new file.
      try {
        await lstat(path);
        return "other";
      } catch {
        return null;
      }
    }
    throw err;
  }
};

/**
 * Refuse a target that cannot take the starter without losing something: a file
 * where the project folder goes, or a project folder that already has one of the
 * starter's own files (or a file where one of its folders goes). A folder that
 * holds only unrelated files or files the starter merges into, such as AGENTS.md or .vscode/, is fine.
 */
async function assertScaffoldTarget(
  projectName: string,
  root: string,
  dirs: string[],
  files: TemplateFile[],
): Promise<void> {
  const rootEntry = await entryAt(root);
  if (rootEntry === null) return;
  if (rootEntry !== "directory") {
    throw new ScaffoldTargetError(
      `"${projectName}" already exists and is not a folder. Choose another project name.`,
    );
  }
  const found = await Promise.all([
    ...dirs.map(async (dir) =>
      (await entryAt(join(root, ...dir.split("/")))) === "other" ? dir : null,
    ),
    ...files.map(async ([path]) =>
      (await entryAt(join(root, ...path.split("/")))) === null ? null : path,
    ),
  ]);
  const conflicts = found.filter((path): path is string => path !== null);
  if (conflicts.length === 0) return;
  const shown = conflicts.slice(0, 5).join(", ");
  const more = conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : "";
  throw new ScaffoldTargetError(
    `"${projectName}" already has ${shown}${more}, which the starter would replace. ` +
      `Nothing was written. create-bascik makes new projects: choose another name, ` +
      `or to add Bascik to an existing project see ${MANUAL_SETUP_URL}`,
  );
}

/** What `scaffold` wants the user to know, such as a file it could not merge. */
export interface ScaffoldResult {
  notes: string[];
}

/**
 * Write launch.json unless the folder already has one, which stays as it is.
 * Returns false when it could not be written, such as when `.vscode` is a file.
 */
async function writeLaunchJsonIfAbsent(root: string): Promise<boolean> {
  try {
    await writeFile(join(root, ".vscode", "launch.json"), VSCODE_LAUNCH_JSON, {
      encoding: "utf8",
      flag: "wx",
    });
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EEXIST";
  }
}
