import { test, expect } from "@playwright/test";

// Every built page carries a Content-Security-Policy <meta> listing its own inline script hashes. These tests
// prove the hashes match what the browser runs: a mismatch is a blocked script and a securitypolicyviolation
// event. The production server does not send the Cloudflare `_headers` policy, so this covers the <meta> half.
const ROUTES = [
  "/",
  "/components",
  "/scoped-styles",
  "/cli",
  "/configuration",
  "/libraries",
  "/how-to/third-party-web-components",
  "/example-components",
];

test.describe("Content Security Policy", () => {
  for (const route of ROUTES) {
    test(`${route} runs without a CSP violation`, async ({ page }) => {
      const violations: string[] = [];
      const errors: string[] = [];
      await page.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (event) => {
          (
            window as unknown as { __cspViolations: string[] }
          ).__cspViolations ??= [];
          (
            window as unknown as { __cspViolations: string[] }
          ).__cspViolations.push(
            `${event.violatedDirective} ${event.blockedURI} ${event.sample}`.slice(
              0,
              200,
            ),
          );
        });
      });
      page.on("pageerror", (error) => errors.push(error.message));

      await page.goto(route, { waitUntil: "load" });
      violations.push(
        ...((await page.evaluate(
          () =>
            (window as unknown as { __cspViolations?: string[] })
              .__cspViolations,
        )) ?? []),
      );

      expect(violations).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  // The home page carries the newsletter form, so its policy also names Turnstile's host; a page without the
  // form names only the analytics beacon.
  for (const [path, hosts] of [
    [
      "/",
      [
        "https://static.cloudflareinsights.com",
        "https://challenges.cloudflare.com",
      ],
    ],
    ["/components", ["https://static.cloudflareinsights.com"]],
  ] as const)
    test(`the policy on ${path} never allows inline scripts, data:, or a broad source`, async ({
      page,
    }) => {
      await page.goto(path);
      const policy = await page
        .locator('meta[http-equiv="Content-Security-Policy"]')
        .getAttribute("content");
      expect(policy).toMatch(/script-src 'self' 'sha256-/);
      expect(policy).toContain("object-src 'none'");
      expect(policy).not.toMatch(/unsafe-inline|unsafe-eval|data:|\*/);
      expect(policy?.match(/https:\/\/[^\s;]+/g)).toEqual([...hosts]);
    });

  test("allows the analytics beacon injected after the build", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.route("https://static.cloudflareinsights.com/**", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: 'document.documentElement.dataset.cloudflareBeaconLoaded = "true";',
      }),
    );
    await page.route("**/*", async (route) => {
      if (!route.request().isNavigationRequest()) return route.fallback();
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replace(
          "</body>",
          '<script defer src="https://static.cloudflareinsights.com/beacon.min.js/test-version"></script></body>',
        ),
      });
    });

    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute(
      "data-cloudflare-beacon-loaded",
      "true",
    );
    expect(errors).toEqual([]);
  });

  test("the theme toggle still works with the policy applied", async ({
    page,
  }) => {
    await page.goto("/?theme=light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", /light/);
  });
});
