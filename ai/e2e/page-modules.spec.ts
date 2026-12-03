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

test.describe("fragments and islands", () => {
  test("placed markup runs no script and its components come to life as islands", async ({
    page,
  }) => {
    test.skip(!withScripts(), "JavaScript case");
    await page.goto("/fixtures/islands");
    const styles = await page.locator("head style").count();
    await page.getByTestId("place-fragment").click();
    const target = page.getByTestId("fragment-target");
    await expect(target.getByTestId("fragment")).toHaveCount(2);

    // Nothing in the fragment ran, and nothing in it can.
    expect(
      await page.evaluate(
        () => (window as { __fragmentRan?: string }).__fragmentRan,
      ),
    ).toBeUndefined();
    await expect(target.locator("script")).toHaveCount(0);
    await target.getByTestId("fragment-handler").first().click();
    expect(
      await page.evaluate(
        () => (window as { __fragmentRan?: string }).__fragmentRan,
      ),
    ).toBeUndefined();
    await expect(
      target.getByTestId("fragment-handler").first(),
    ).not.toHaveAttribute("onclick");

    // Its component styles moved to <head>, once for the two placements.
    expect(await page.locator("head style").count()).toBe(styles + 1);
    await expect(target.locator("style")).toHaveCount(0);

    // Each frame-view was set up once, by its island, and loads its frame.
    const log = page.getByTestId("islands-log");
    await expect(log).toHaveText("frame-view:shelf frame-view:shelf");
    const card = target.getByTestId("frame-view").first();
    await card.getByTestId("frame-view-load").click();
    await expect(card.getByTestId("frame-view-frame")).toHaveAttribute(
      "src",
      /\/frame-sample$/,
    );

    // A host action needs no island: the page module hears it.
    await target.getByTestId("book-actions-open").first().click();
    await expect(log).toContainText("action:open-book");

    // The map is an island too: its pins stay a list, and its canvas starts.
    const map = target.getByTestId("map-view").first();
    await expect(map.getByTestId("map-view-list")).toContainText(
      "Richard Booth",
    );
  });
});

test.describe("frame channel", () => {
  test("the page and its frame take only accepted messages from each other", async ({
    page,
  }) => {
    test.skip(!withScripts(), "JavaScript case");
    await page.goto("/fixtures/frame-channel");
    const log = page.getByTestId("channel-log");
    await expect(log).toHaveText(
      `${JSON.stringify({ type: "ready" })} ${JSON.stringify({ type: "pong", echo: "hello" })}`,
    );
    // The page's own message and the frame's unaccepted one never arrived.
    await page.waitForTimeout(300);
    await expect(log).not.toContainText("steal");
  });
});
