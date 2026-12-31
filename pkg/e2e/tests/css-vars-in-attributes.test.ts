/**
 * A component's custom properties are renamed in its stylesheet, so the
 * `var()` references in its SVG presentation attributes (`fill`, `stroke`,
 * `stop-color`, ...) must be renamed with them. When they were not, the
 * browser found no such property and painted black.
 *
 * Fixtures: src/components/drawn-mark/, on a page that writes the tag itself
 * and on one whose server script returns it.
 */
import { expect, test } from "@playwright/test";

const PAGE_PAINT = "rgb(0, 0, 250)";
const TONES = { rust: "rgb(200, 0, 0)", teal: "rgb(0, 128, 128)" };

for (const [how, path] of [
  ["written in the page", "/css-vars-in-attributes-test"],
  ["returned by a server script", "/css-vars-in-attributes-server-test"],
]) {
  test.describe(`custom properties in attributes, ${how}`, () => {
    test.skip(
      path.includes("server") && process.env.BASCIK_E2E_OUT === "dist-static",
      "the static harness does not run server scripts",
    );

    test.beforeEach(async ({ page }) => {
      await page.goto(path);
    });

    for (const [tone, color] of Object.entries(TONES)) {
      test(`${tone}: every attribute takes the component's color`, async ({
        page,
      }) => {
        const mark = page.getByTestId(tone).getByTestId("drawn-mark");
        for (const [part, property] of [
          ["fill", "fill"],
          ["stroke", "stroke"],
          ["stop", "stop-color"],
          ["flood", "flood-color"],
          ["light", "lighting-color"],
          ["color", "fill"],
          ["printed", "fill"],
          ["script", "fill"],
        ])
          await expect(mark.getByTestId(`drawn-mark-${part}`), part).toHaveCSS(
            property,
            color,
          );
        await expect(mark.getByTestId("drawn-mark-stroke")).toHaveCSS(
          "stroke-width",
          "6px",
        );
      });
    }

    test("a color the page passes is the page's, and text stays text", async ({
      page,
    }) => {
      const mark = page.getByTestId("rust").getByTestId("drawn-mark");
      await expect(mark.getByTestId("drawn-mark-tint")).toHaveCSS(
        "flood-color",
        PAGE_PAINT,
      );
      await expect(mark.getByTestId("drawn-mark-title")).toHaveText(
        "var(--paint)",
      );
    });
  });
}
