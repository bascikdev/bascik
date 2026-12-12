import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_PORT } from "../playwright.config.ts";
import { addReviewPages, removeReviewPages } from "./review-fixture.ts";
import { collect } from "../src/review/measure.ts";
import { detect, type Defect } from "../src/review/rules.ts";

// The review's nav-no-collapse, default-control, select-arrow and theme-switch rules,
// measured in a real browser on pages that have them and pages that must
// not: the starter's home as it was on 11 Dec 2026, a header that collapses
// into a menu, a page with a plain button, a page of selects, and the
// studio's own fixture pages.

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const HERE = join(import.meta.dirname, "review-rules");
const fixture = (name: string) => readFileSync(join(HERE, name), "utf8");

/** The defects of the rules under test at one width. */
async function found(page: Page, width: number): Promise<Defect[]> {
  await page.setViewportSize({ width, height: 812 });
  const snapshot = await page.evaluate(collect, width);
  return detect(snapshot).defects.filter((defect) =>
    [
      "nav-no-collapse",
      "default-control",
      "select-arrow",
      "theme-switch",
    ].includes(defect.rule),
  );
}

test("the starter's old header at 390: every link shown, the theme button on a second row", async ({
  page,
}) => {
  await page.setContent(fixture("starter-home-2026-12-11.html"));
  const phone = await found(page, 390);
  expect(phone.map((each) => [each.rule, each.spot?.tag])).toEqual([
    ["nav-no-collapse", "header"],
    ["theme-switch", "button"],
  ]);
  expect(phone[1]!.fact).toBe("it shows text, not an icon alone");
  expect(phone[0]!.fact).toMatch(
    // How many lines depends on the machine's fonts (2 here, 3 on CI's); that it wraps is the finding.
    /^5 links all shown; its 6 controls sit on [2-6] lines/,
  );
  expect(await found(page, 360)).toHaveLength(2);
  // From 480 wide a header may show its links; its text theme button is still a finding.
  expect((await found(page, 768)).map((each) => each.rule)).toEqual([
    "theme-switch",
  ]);
});

test("a header whose links are behind a menu button on a phone: nothing", async ({
  page,
}) => {
  await page.setContent(fixture("menu-header.html"));
  expect(await found(page, 390)).toEqual([]);
  expect(await found(page, 360)).toEqual([]);
});

test("a button with the browser's default look is found, a styled one is not, in either scheme", async ({
  page,
}) => {
  await page.setContent(fixture("plain-button.html"));
  const light = await found(page, 390);
  expect(light.map((each) => [each.rule, each.spot?.text])).toEqual([
    ["default-control", "Order for pickup"],
  ]);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(
    () => (document.documentElement.style.colorScheme = "dark"),
  );
  expect((await found(page, 390)).map((each) => each.rule)).toEqual([
    "default-control",
  ]);
});

test("a styled select with the browser's arrow is found; one that draws its chevron, an untouched one and a list box are not, in either scheme", async ({
  page,
}) => {
  await page.setContent(fixture("styled-select.html"));
  const names = async (width: number) =>
    (await found(page, width)).map((each) => [
      each.rule,
      each.spot?.tag,
      each.spot?.text.split(" ")[0],
    ]);
  for (const width of [360, 768, 1440]) {
    expect(await names(width), `light ${width}`).toEqual([
      ["select-arrow", "select", "Hardcover"],
    ]);
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(
    () => (document.documentElement.style.colorScheme = "dark"),
  );
  expect(await names(390)).toEqual([["select-arrow", "select", "Hardcover"]]);

  // The same select once it draws its own chevron: nothing.
  await page
    .locator('select[name="format"]')
    .evaluate((select) => select.classList.add("chevron"));
  expect(await names(390)).toEqual([]);
  // appearance: none with no chevron at all cannot be judged: not reported.
  await page
    .locator('select[name="format"]')
    .evaluate((select) => (select.style.backgroundImage = "none"));
  expect(await names(390)).toEqual([]);
});

test("a theme switch that reads as text is found at every width; as an icon it is found only beside a menu button on a phone", async ({
  page,
}) => {
  await page.setContent(fixture("theme-switch.html"));
  const facts = async (width: number) =>
    (await found(page, width)).map((each) => [each.rule, each.fact]);
  expect(await facts(390)).toEqual([
    [
      "theme-switch",
      "it shows text, not an icon alone; it sits in the bar beside a menu button",
    ],
  ]);
  expect(await facts(1440)).toEqual([
    ["theme-switch", "it shows text, not an icon alone"],
  ]);
  // Inside a nav that is a popover the page lays out in its bar while closed (the starter's header): still the bar.
  await page.locator("button.theme").evaluate((button) => {
    const nav = document.querySelector("nav")!;
    nav.setAttribute("popover", "");
    nav.style.cssText =
      "display: flex; position: static; border: 0; padding: 0";
    nav.append(button);
  });
  expect(await facts(1440)).toEqual([
    ["theme-switch", "it shows text, not an icon alone"],
  ]);
  await page
    .locator("button.theme")
    .evaluate((button) => button.classList.add("icon"));
  expect(await facts(1440)).toEqual([]);
  expect(await facts(390)).toEqual([
    ["theme-switch", "it sits in the bar beside a menu button"],
  ]);
});

// Added before the tests, so the dev server has built them (and its live
// reload is quiet) by the time the last test loads them.
test.beforeAll(() => addReviewPages(PROJECT));
test.afterAll(() => removeReviewPages(PROJECT));

test("no false findings on the studio's fixture pages", async ({ page }) => {
  {
    for (const route of ["/", "/about", "/review-broken", "/review-clean"]) {
      const url = `http://localhost:${PROJECT_PORT}${route}`;
      // A page just added is served once the dev server has built it.
      await expect
        .poll(async () => (await page.goto(url))?.status(), { timeout: 15_000 })
        .toBe(200);
      await expect(page.locator("h1").first()).toBeVisible({ timeout: 15_000 });
      for (const width of [360, 390, 768, 1440]) {
        expect(await found(page, width), `${route} at ${width}`).toEqual([]);
      }
    }
  }
});
