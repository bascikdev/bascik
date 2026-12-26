// A reader who wants dates in the sitemap goes from the sitemap page to the how-to and copies its script.
// scripts/sitemap-dates-how-to.integration.test.ts runs that script in a real project.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const howTo = readFileSync(
  fileURLToPath(new URL("../content/how-to/sitemap-dates.md", import.meta.url)),
  "utf8",
);
const script = /```ts\n(\/\/ scripts\/sitemap-dates\.ts\n[\s\S]*?)```/.exec(
  howTo,
)?.[1];

test("the sitemap page leads to a script that is copied whole", async ({
  page,
  context,
  baseURL,
}) => {
  const outside: string[] = [];
  await context.route(
    (url) => url.origin !== baseURL,
    (route) => {
      outside.push(route.request().url());
      return route.abort();
    },
  );
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/sitemap");
  await page
    .getByRole("main")
    .getByRole("link", { name: "Sitemap Dates from Git" })
    .click();
  await expect(page).toHaveURL(/\/how-to\/sitemap-dates$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Sitemap Dates from Git",
  );

  const block = page
    .getByTestId("code-block")
    .filter({ hasText: "// scripts/sitemap-dates.ts" });
  await block.hover();
  await block.getByTestId("code-block-copy").click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(script?.trimEnd());
  expect(outside).toEqual([]);
});
