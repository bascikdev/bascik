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

test.describe("fragments that try to run or retarget", () => {
  test("placeFragment keeps nothing that runs script or changes the page", async ({
    page,
  }) => {
    test.skip(!withScripts(), "JavaScript case");
    await page.goto("/fixtures/islands");
    const baseURI = await page.evaluate(() => document.baseURI);
    await page.evaluate(() => {
      const scope = window as unknown as {
        hits: string[];
        __placeFragment: (target: Element, html: string) => Node[];
      };
      scope.hits = [];
      const target = document.querySelector('[data-testid="fragment-target"]')!;
      scope.__placeFragment(
        target,
        [
          `<a data-testid="tab" href="java&#9;script:hits.push('tab')">tab</a>`,
          `<a data-testid="ctl" href="&#1;javascript:hits.push('ctl')">ctl</a>`,
          `<a data-testid="newline" href="java&#10;script:hits.push('newline')">newline</a>`,
          `<iframe data-testid="srcdoc" srcdoc="<script>parent.hits.push('srcdoc')</script>"></iframe>`,
          `<iframe data-testid="same-origin" sandbox="allow-scripts allow-same-origin" srcdoc="<script>parent.hits.push('same-origin')</script>"></iframe>`,
          `<iframe data-testid="isolated" sandbox="allow-scripts" srcdoc="<p>ok</p>"></iframe>`,
          `<object data-testid="object" data="javascript:hits.push('object')"></object>`,
          `<embed data-testid="embed" src="/fixtures/frame-sample">`,
          `<svg><a data-testid="svg-link"><set attributeName="href" to="javascript:hits.push('set')"/><animate attributeName="xlink:href" values="javascript:hits.push('animate')"/><text y="20">set</text></a></svg>`,
          `<base href="https://evil.example/">`,
          `<meta http-equiv="refresh" content="0;url=https://evil.example/">`,
          `<template data-testid="template"><b onclick="hits.push('template')">x</b></template>`,
        ].join(""),
      );
    });
    const target = page.getByTestId("fragment-target");

    // The page's base URL is its own, so its forms post where they should.
    expect(await page.evaluate(() => document.baseURI)).toBe(baseURI);
    await expect(target.locator("base, meta, object, embed")).toHaveCount(0);

    // Links keep their text and lose the script.
    for (const id of ["tab", "ctl", "newline"]) {
      await expect(target.getByTestId(id)).not.toHaveAttribute("href");
      await target.getByTestId(id).click();
    }
    await expect(target.locator("set, animate")).toHaveCount(0);
    await target.locator("svg text").click();

    // Only a frame that cannot reach the page stays.
    await expect(target.locator("iframe")).toHaveCount(1);
    await expect(target.getByTestId("isolated")).toHaveCount(1);
    expect(
      await page.evaluate(() =>
        document
          .querySelector<HTMLTemplateElement>('[data-testid="template"]')!
          .content.querySelector("b")!
          .getAttribute("onclick"),
      ),
    ).toBeNull();

    await page.waitForTimeout(300);
    expect(
      await page.evaluate(() => (window as unknown as { hits: string[] }).hits),
    ).toEqual([]);
    await expect(page).toHaveURL(/\/fixtures\/islands$/);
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
