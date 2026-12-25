/**
 * `</style` in a stylesheet and `</script` in a script are text there, not the end of the
 * element Bascik writes them into: the rules and code after them count, and nothing of them is
 * printed on the page (raw-text.ts).
 */
import { test, expect } from "@playwright/test";

test("an end tag in a stylesheet or script stays inside its element", async ({
  page,
}) => {
  await page.goto("/raw-text-end-test");

  // Nothing is printed, and nothing is swallowed.
  await expect(page.locator("body")).toHaveText(
    /^\s*Kindred\s+Octavia Butler\s+Parable of the Sower\s+Last\s*$/,
    { useInnerText: true },
  );

  const title = page.getByTestId("raw-text-end-title");
  const global = page.getByTestId("global");
  for (const element of [title, global]) {
    const styles = await element.evaluate((el) => ({
      before: getComputedStyle(el, "::before").content,
      image: getComputedStyle(el).backgroundImage,
    }));
    expect(styles.before).toBe('"</style>"');
    expect(styles.image).toContain("<style>a{}</style></svg>");
  }
  // The rule after each of them.
  await expect(page.getByTestId("raw-text-end-author")).toHaveCSS(
    "color",
    "rgb(1, 2, 3)",
  );
  await expect(global).toHaveCSS("color", "rgb(3, 2, 1)");

  // A companion file, a TypeScript block that imports a file, and a page's own .ts file.
  expect(
    await page.evaluate(() => ({ ...document.documentElement.dataset })),
  ).toMatchObject({
    companion: "</script>",
    componentBlock: "<!-- <script>",
    pageScript: "</script>",
  });
});
