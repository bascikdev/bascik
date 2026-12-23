# End-to-End Testing

End-to-end (E2E) testing with Playwright verifies full application workflows, browser DOM event handling, CSS `:has()` pseudo-class rendering, and multi-page routing in real browser engines (Chromium, Firefox, WebKit).

## Playwright Setup

If your project was scaffolded with `create-bascik`, Playwright is pre-configured. To install Playwright manually:

```sh
npm install -D @playwright/test
```

## Configuration (`e2e/playwright.config.ts`)

Configure Playwright to build and serve your compiled Bascik application before running tests:

```ts
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "@playwright/test";

// The build needs a site URL for the sitemap and robots.txt. Yours wins, from
// BASCIK_SITE_URL or the project's .env, so dist/ keeps its real sitemap; only
// a project with neither builds one for the server this test run starts.
const envFile = new URL("../.env", import.meta.url);
const siteUrl =
  process.env.BASCIK_SITE_URL ||
  (existsSync(envFile) &&
    parseEnv(readFileSync(envFile, "utf8")).BASCIK_SITE_URL) ||
  "http://localhost:8080";

export default defineConfig({
  testDir: "./",
  use: {
    baseURL: "http://localhost:8080",
    headless: true,
  },
  webServer: {
    // Playwright runs the command beside this config; the site is one up.
    cwd: "..",
    command: "npx bascik --build && npx bascik --server --port 8080",
    // A handler that sends mail or calls a paid service can skip it when
    // process.env.BASCIK_CHECKS is "1".
    env: { BASCIK_SITE_URL: siteUrl, BASCIK_CHECKS: "1" },
    url: "http://localhost:8080",
    // Never test a server that is already running, such as `npm run dev`: it is
    // not this production build, and its handlers would send for real.
    reuseExistingServer: false,
  },
});
```

## Keep Tests from Sending Real Messages

The config above starts the site with `BASCIK_CHECKS=1`. Bascik itself does nothing with it; it is there for your code to read. In a handler that sends mail, charges a card, or calls another service, skip that one call and answer as usual, so the test still covers validation and the reply:

```ts
// src/api/contact.ts
import { sendEmail } from "../lib/email.ts";

export async function POST(request: Request) {
  const form = await request.formData();
  const email = String(form.get("email") ?? "");
  if (!email.includes("@")) {
    return Response.json({ error: "Enter an email address." }, { status: 400 });
  }

  if (process.env.BASCIK_CHECKS !== "1") await sendEmail({ email });
  return Response.json({ ok: true });
}
```

> **Stop your own server first.** While something else answers on port 8080, such as `npm run dev`, Playwright stops before any test and says that `http://localhost:8080` is already used. Stop that server and run the tests again. The message also offers `reuseExistingServer: true`; do not use it here. That server is not the production build, and it runs without `BASCIK_CHECKS`, so its handlers would send for real.

Projects created with `create-bascik` 1.1.5 or newer have both settings. In an older one, change `webServer` in `e2e/playwright.config.ts`: add `BASCIK_CHECKS: "1"` to `env`, and set `reuseExistingServer: false`.

## Identifier Minification & Locator Strategy

In production builds (`bascik --build`), identifier minification (`minify.identifiers: true`) hashes and compresses element IDs and class names (for example, `.card` becomes a 12-character name such as `.b2Y4G9eD1K8b`). Behavior-oriented E2E tests should avoid depending on raw compiled class or ID selectors.

### Recommended Pattern: `data-testid` Attributes

Add `data-testid` attributes to interactive elements and target them using Playwright's native `page.getByTestId(...)` API. Bascik never scopes or hashes `data-testid`, so the same locator works in dev and in a production build.

Name them after the component:

- Its root gets `data-testid="<component-name>"`.
- Each interactive part (a button, field, `<summary>`, or element with an ARIA widget role) gets `data-testid="<component-name>-<part>"`.
- Forms, dialogs, and landmarks such as `<main>` and `<nav>` get one too.

Every instance of a component shares its test ids, so pick one with `.filter({ hasText: "..." })`, or give one its own by putting `data-testid` on the usage tag, which replaces the root's (see [Attribute Inheritance](/attribute-inheritance#what-gets-inherited)).

> **Stable ids.** Never put request data or random values in a test id.

```html
<!-- src/components/search-overlay/search-overlay.html -->
<div data-testid="search-overlay" class="overlay">
  <input
    data-testid="search-overlay-input"
    type="search"
    placeholder="Search docs..."
  />
  <button data-testid="search-overlay-submit" type="submit">Search</button>
</div>
```

```ts
// e2e/search.spec.ts
import { test, expect } from "@playwright/test";

test("search modal opens and filters results", async ({ page }) => {
  await page.goto("/");

  const modal = page.getByTestId("search-overlay");
  const input = page.getByTestId("search-overlay-input");

  await page.keyboard.press("Control+k");
  await expect(modal).toBeVisible();

  await input.fill("scoped styles");
  await expect(page.getByTestId("search-overlay-result").first()).toContainText(
    "Scoped Styles",
  );
});
```

For accessibility-oriented flows, role and label queries are equally strong defaults:

- `page.getByRole('button', { name: 'Search' })`
- `page.getByLabel('Email')`

### When Transform-Aware Selectors Are Correct

If your test intent is compiler-output verification, selector assertions may intentionally target transformed output. For example, in Bascik's compiler fixture suite, tests may assert generated scoped class tokens or rewritten IDs to verify the transpiler itself.

Use this only when transformed identifiers are the explicit subject under test. For ordinary behavior tests, keep the resilient user-facing locator strategy above.

## Running E2E Tests

Execute your Playwright test suite:

```sh
npx playwright test --config e2e/playwright.config.ts
```

## Multi-Environment Testing Matrix

Depending on the features under test, configure Playwright to run against the appropriate execution mode:

| Environment Mode        | Command                 | What to Verify                                                                    |
| ----------------------- | ----------------------- | --------------------------------------------------------------------------------- |
| **Static Production**   | `bascik --build`        | Static HTML rendering, slot replacement, compiled assets, client JS interactivity |
| **Dev Server (Live)**   | `bascik`                | SSE live-reload connection, fast recompilation, open-page prioritization          |
| **HTTP/1.1 Production** | `bascik --server`       | Request-time `<script data-bascik-server>` scripts, query parameters, cookies     |
| **HTTP/2 Production**   | `bascik --server` (TLS) | TLS termination, HTTP/2 multiplexed streaming, encrypted server scripts           |

### Example: Testing Live Dev Server Reloading

```ts
// e2e/dev-reload.spec.ts
import { test, expect } from "@playwright/test";

test("dev server establishes Server-Sent Events stream for live reload", async ({
  page,
}) => {
  await page.goto("/");

  // Verify SSE live reload client script injected in dev mode
  const sseScript = page.locator("script[data-bascik-live-reload]");
  await expect(sseScript).toBeAttached();
});
```
