/**
 * What every template must hold on every page, measured in a browser on a real
 * build: words can be read in light and in dark, nothing scrolls sideways,
 * buttons stand apart and in line, and without JavaScript no control is dead
 * and the phone header is in its place and does not cover the page.
 */
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { globSync } from "node:fs";
import { join } from "node:path";
import {
  deadControls,
  grayFields,
  headerTopSpace,
  misplacedControls,
  readWords,
  sidewaysOverflow,
  spilledWords,
  wrappedLinks,
  type WordsReading,
} from "../../e2e/page-faults.ts";
import { withServedSite } from "../../e2e/served-site.ts";
import { TEMPLATES } from "../templates.ts";

const names = TEMPLATES.map((template) => template.name);

/** 42 letters with nowhere to break: wider than a phone, in the header, a heading and the footer. */
const SITE_NAME = "thebookshopwithalltheauthorsandtheirreader";

/** The tallest header that is still one row: the corporate template's is 69px. */
const ONE_ROW = 72;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

/** The URL path of every page the site built, the 404 page included. */
const pagesOf = (site: string): string[] =>
  globSync("**/*.html", { cwd: join(site, "dist") })
    .map((file) => file.replaceAll("\\", "/"))
    .map((file) => `/${file.replace(/(^|\/)index\.html$|\.html$/, "")}`)
    .sort();

/** Below, at and beside the templates' breakpoints, and a very wide screen. */
const WIDTHS = [320, 360, 414, 480, 560, 641, 761, 901, 1024, 1440, 3840];

/** Puts 99 of every product in the shop's cart, the most it holds, so that the pages after it show a full cart. */
async function fillCart(
  page: Page,
  origin: string,
  paths: string[],
): Promise<void> {
  for (const path of paths) {
    if (!path.startsWith("/products/")) continue;
    await page.goto(origin + path);
    await page.getByTestId("book-detail-add").click();
  }
  await page.goto(`${origin}/cart`);
  const quantities = page.getByTestId("cart-list-quantity");
  for (const quantity of await quantities.all()) {
    await quantity.fill("99");
    await quantity.press("Tab");
  }
  await expect
    .poll(() =>
      quantities.evaluateAll((all) =>
        all.map((field) => (field as HTMLInputElement).value),
      ),
    )
    .toEqual(
      paths.filter((path) => path.startsWith("/products/")).map(() => "99"),
    );
}

/** Every width where a word in the shop's cart or on a product's page fits its column only by breaking inside it. */
async function crampedShop(
  page: Page,
  origin: string,
  paths: string[],
): Promise<string[]> {
  const faults: string[] = [];
  for (const path of paths) {
    if (path !== "/cart" && !path.startsWith("/products/")) continue;
    await page.goto(origin + path);
    await page.addStyleTag({
      content: "main * { overflow-wrap: normal !important; }",
    });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      for (const fault of await spilledWords(page))
        faults.push(`${path} at ${width}: ${fault}`);
    }
  }
  return faults;
}

/**
 * Every width where a line of the shop's cart is out of shape: the quantity, the amount and Remove share a row from
 * 480px up, and at any width Remove ends the line and the amount stands before it or, on a phone, above it. The
 * book's name is one long word, which must not widen the page.
 */
async function untidyCart(page: Page, origin: string): Promise<string[]> {
  const faults: string[] = [];
  await page.goto(`${origin}/cart`);
  const line = page.locator("[data-testid=cart-list-line]:visible").first();
  await line
    .locator("a")
    .evaluate((name, long) => (name.textContent = long), SITE_NAME);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    const [end, name, quantity, amount, remove] = await line.evaluate((item) =>
      [item, ...item.querySelectorAll("a, input, strong, button")].map(
        (element) => {
          const { top, bottom, left, right } = element.getBoundingClientRect();
          return { middle: (top + bottom) / 2, left, right };
        },
      ),
    );
    const near = (one: number, other: number) => Math.abs(one - other) <= 1;
    const oneRow =
      near(quantity.middle, amount.middle) &&
      near(amount.middle, remove.middle);
    if (width >= 480 && !oneRow)
      faults.push(`at ${width}: the controls are on more than one row`);
    if (!near(remove.right, end.right))
      faults.push(`at ${width}: Remove does not end the line`);
    if (!near(amount.right, oneRow ? remove.left - 16 : end.right))
      faults.push(`at ${width}: the amount is not beside or above Remove`);
    if (name.left < end.left + 56 || (await sidewaysOverflow(page)) > 0)
      faults.push(`at ${width}: a long name leaves its place`);
  }
  return faults;
}

/** All the words in the site under 4.5:1, and those of filled links and buttons under the pointer. */
async function unreadable(
  page: Page,
  origin: string,
  paths: string[],
): Promise<{ filled: number; faults: string[] }> {
  const faults = new Set<string>();
  const hovered = new Set<string>();
  let filled = 0;
  const note = (reading: WordsReading, state: string, path: string): void => {
    if (reading.ratio < 4.5)
      faults.add(`${path} ${reading.words} ${state}: ${reading.ratio}:1`);
  };
  for (const path of paths) {
    await page.goto(origin + path);
    // A color that is still changing would be read halfway.
    await page.addStyleTag({ content: "* { transition: none !important; }" });
    for (const reading of await readWords(page)) {
      note(reading, "at rest", path);
      const { control } = reading;
      if (!control) continue;
      filled += 1;
      if (!control.canHover || hovered.has(control.look)) continue;
      hovered.add(control.look);
      await page.locator(`[data-filled="${control.number}"]`).hover();
      for (const after of await readWords(page))
        if (after.control?.number === control.number)
          note(after, "hovered", path);
    }
    // What a form says when it is sent empty has to be readable too.
    const send = page.locator(
      "main form[method=post] button:enabled:not([type=button])",
    );
    if ((await send.count()) === 0) continue;
    await send.first().click();
    for (const reading of await readWords(page))
      note(reading, "after an empty form is sent", path);
  }
  return { filled, faults: [...faults] };
}

/** Every page and width where the page scrolls sideways or its controls are misplaced. */
async function misplaced(
  page: Page,
  origin: string,
  paths: string[],
): Promise<string[]> {
  const faults: string[] = [];
  for (const path of paths) {
    await page.goto(origin + path);
    for (const fault of await grayFields(page))
      faults.push(`${path}: ${fault}`);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await sidewaysOverflow(page);
      if (overflow > 0)
        faults.push(`${path} at ${width}: ${overflow}px too wide`);
      for (const fault of [
        ...(await misplacedControls(page)),
        ...(await spilledWords(page)),
        ...(await wrappedLinks(page)),
      ])
        faults.push(`${path} at ${width}: ${fault}`);
    }
  }
  return faults;
}

/** How much of the screen's top the header still takes once the page is scrolled to its end. */
async function headerLeftOnScreen(page: Page, url: string): Promise<number> {
  await page.goto(url);
  return page.evaluate(() => {
    window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
    const header = document.querySelector("header")!;
    // A page too short to scroll its header away shows it where it belongs.
    if (window.scrollY < header.offsetHeight) return 0;
    return Math.max(0, Math.round(header.getBoundingClientRect().bottom));
  });
}

const WITH_MENU_IN_A_STICKY_HEADER = [
  "default",
  "docs",
  "landing",
  "corporate",
  "shop",
];

describe("every template", () => {
  // One build and server per template, with every fault in it reported at once.
  it.each(names)(
    "%s: words are readable, controls stand apart and work, and the phone header leaves the page in view",
    async (template) => {
      await withServedSite(
        template,
        async (origin, site) => {
          const paths = pagesOf(site);
          for (const colorScheme of ["light", "dark"] as const) {
            const page = await browser.newPage({
              colorScheme,
              viewport: { width: 1440, height: 900 },
            });
            if (template === "shop") await fillCart(page, origin, paths);
            const { filled, faults } = await unreadable(page, origin, paths);
            expect(filled, `filled controls, ${colorScheme}`).toBeGreaterThan(
              0,
            );
            expect.soft(faults, `under 4.5:1, ${colorScheme}`).toEqual([]);
            if (colorScheme === "light")
              expect
                .soft(await misplaced(page, origin, paths), "misplaced")
                .toEqual([]);
            if (template === "shop" && colorScheme === "light") {
              expect
                .soft(await untidyCart(page, origin), "cart lines")
                .toEqual([]);
              expect
                .soft(await crampedShop(page, origin, paths), "cramped")
                .toEqual([]);
            }
            await page.close();
          }

          const phone = { viewport: { width: 360, height: 640 } };
          const plain = await browser.newPage({
            ...phone,
            javaScriptEnabled: false,
          });
          const covering: string[] = [];
          const atTheEdge: string[] = [];
          const dead: string[] = [];
          for (const path of paths) {
            const height = await headerLeftOnScreen(plain, origin + path);
            // The docs header holds one link, never its menu, without JavaScript.
            const allowed = template === "docs" ? ONE_ROW : 0;
            if (height > allowed) covering.push(`${path}: ${height}px`);
            const space = await headerTopSpace(plain);
            if (space < 8) atTheEdge.push(`${path}: ${space}px`);
            // Some controls show only on a phone, others only beside a wide page.
            for (const width of [1440, 360]) {
              await plain.setViewportSize({ width, height: 640 });
              for (const control of await deadControls(plain))
                dead.push(`${path} at ${width}: ${control}`);
            }
          }
          expect
            .soft(atTheEdge, "header words at the top edge, without JavaScript")
            .toEqual([]);
          expect.soft(dead, "without JavaScript").toEqual([]);
          expect
            .soft(await misplaced(plain, origin, paths), "without JavaScript")
            .toEqual([]);
          await plain.close();
          expect
            .soft(covering, "header over the page, without JavaScript")
            .toEqual([]);

          if (!WITH_MENU_IN_A_STICKY_HEADER.includes(template)) return;
          const scripted = await browser.newPage(phone);
          await scripted.goto(origin);
          await scripted.getByTestId("site-header-nav-toggle").waitFor();
          const height = await headerLeftOnScreen(scripted, origin);
          await scripted.close();
          expect(height, "sticky header, with JavaScript").toBeGreaterThan(40);
          expect(height).toBeLessThanOrEqual(ONE_ROW);
        },
        SITE_NAME,
      );
    },
    180_000,
  );
});
