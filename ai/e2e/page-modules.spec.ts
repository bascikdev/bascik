/// <reference lib="dom" />
/**
 * The page modules in components/page/, on the demo's fixture pages: host
 * actions, fragments placed with their islands, and the frame channel. Each
 * is all script, so the cases run with JavaScript on; with it off, a spec
 * checks only that the markup stays inert.
 */
import { expect, test } from "@playwright/test";

const withScripts = (): boolean => test.info().project.name === "js";

test.describe("host actions", () => {
  test("a click on an action element is one bascik:action event, with the element's data props", async ({
    page,
  }) => {
    await page.goto("/fixtures/actions");
    const open = page.getByTestId("book-actions-open");
    await expect(open).toHaveAttribute("data-bascik-action", "open-book");
    await expect(open).toHaveAttribute("data-book", "dune");
    test.skip(!withScripts(), "JavaScript case");
    await open.click();
    const log = page.getByTestId("action-log");
    await expect(log).toHaveText(
      JSON.stringify({
        name: "open-book",
        props: { book: "dune" },
        component: "book-actions",
      }),
      { useInnerText: true },
    );
    // Listening twice still sends one event per click.
    await open.click();
    await expect
      .poll(async () => (await log.textContent())!.trim().split("\n").length)
      .toBe(2);
  });
});
