import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_PORT } from "../playwright.config.ts";
import { addReviewPages, removeReviewPages } from "./review-fixture.ts";
import { collect } from "../src/review/measure.ts";
import { detect, type Defect } from "../src/review/rules.ts";
import { heightFor } from "../src/review/widths.ts";
import { openBuilt } from "../trials/looks.ts";

// The review's nav-no-collapse, default-control, select-arrow and theme-switch rules,
// and contrast's for links shown only on keyboard focus,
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

/** The links shown only on focus whose text cannot be read, in the page's color scheme. */
async function unreadableOnFocus(page: Page, width = 1440): Promise<string[]> {
  await page.setViewportSize({ width, height: heightFor(width) });
  return detect(await page.evaluate(collect, width))
    .defects.filter((each) => each.fact.includes("keyboard focus"))
    .map((each) => each.fact);
}

test("a link shown only on keyboard focus is measured focused, in either scheme; one focus does not show is not", async ({
  page,
}) => {
  await page.setContent(fixture("focus-links.html"));
  const names = async () =>
    (await unreadableOnFocus(page)).map((fact) => /“(.*?)”/.exec(fact)![1]);
  expect(await names()).toEqual([
    "Red skip link",
    "Red hidden link",
    "Red faded link",
  ]);
  // Left as it was found.
  expect(await page.evaluate(() => document.activeElement?.localName)).toBe(
    "body",
  );
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await names()).toEqual([
    "Red skip link",
    "Red hidden link",
    "Pink on pink",
    "Red faded link",
  ]);
});

test("the starter's skip link: readable as it ships, and found once every link is made dark red", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const examples = join(import.meta.dirname, "..", "..", "examples");
  const site = testInfo.outputPath("starter-site");
  for (const folder of ["starter-site", "components"])
    cpSync(join(examples, folder), testInfo.outputPath(folder), {
      recursive: true,
    });
  execFileSync(
    process.execPath,
    [
      join(import.meta.dirname, "..", "..", "pkg", "bin", "bascik.js"),
      "--build",
      "--site-url",
      "https://example.com",
    ],
    { cwd: site, stdio: "pipe" },
  );
  for (const file of ["index.html", "about.html", "contact.html"]) {
    await openBuilt(page, join(site, "dist"), file);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of EVERY_WIDTH) {
        const all = await page.evaluate(collect, width);
        // It was measured, not passed over.
        expect(
          all.colors
            .filter((each) => each.focused)
            .map((each) => [each.text, each.focused, each.why]),
        ).toEqual([["Skip to content", colorScheme, null]]);
        expect(await unreadableOnFocus(page, width)).toEqual([]);
      }
    }
    await page.addStyleTag({
      content: "a { color: light-dark(#8b0000, #ff8a80) !important }",
    });
    expect(await unreadableOnFocus(page)).toEqual([
      expect.stringMatching(/dark color scheme is #ff8a80 on #8ab0ff: 1\.0/),
    ]);
    await page.emulateMedia({ colorScheme: "light" });
    expect(await unreadableOnFocus(page)).toEqual([
      "<a> “Skip to content” when it has keyboard focus is #8b0000 on #2457d6: 1.62:1, needs 4.5:1 (16px, weight 400)",
    ]);
  }
});

/** Every defect at one width, at the height the review pairs with it. */
async function everything(page: Page, width: number): Promise<Defect[]> {
  await page.setViewportSize({ width, height: heightFor(width) });
  return detect(await page.evaluate(collect, width)).defects;
}
const WIDE_RULES = ["long-line", "edge-content"];
const EVERY_WIDTH = [360, 390, 768, 1440, 1920, 2560, 3840, 5120];

test("a page with no cap on its content is found on very wide screens, and not at 1920 or under", async ({
  page,
}) => {
  await page.setContent(fixture("wide-uncapped.html"));
  const wide = async (width: number) =>
    (await everything(page, width))
      .filter((each) => WIDE_RULES.includes(each.rule))
      .map((each) => [each.rule, each.spot?.tag, each.fact]);
  for (const width of [360, 390, 768, 1440, 1920]) {
    expect(await wide(width), `${width}`).toEqual([]);
  }
  for (const width of [2560, 3840, 5120]) {
    const found = await wide(width);
    expect(
      found.map(([rule, tag]) => [rule, tag]),
      `${width}`,
    ).toEqual([
      ["long-line", "p"],
      ["edge-content", "h1"],
    ]);
    // The paragraph's line: far past 150 characters (how many depends on the machine's fonts).
    const characters = Number(
      /has a line of about (\d+) characters/.exec(found[0]![2]!)?.[1],
    );
    expect(characters, `${width}`).toBeGreaterThan(200);
    // The heading, 16px in; with it the paragraph, both ends of the
    // two-column band, the label and the field: not the header's links,
    // and not the ticker, which clips on purpose.
    expect(found[1]![2], `${width}`).toBe(
      `<h1> “Books this month” starts 16px from the left edge of a ${width}px window; 5 more text elements and controls sit within ${Math.round(width * 0.05)}px of an edge`,
    );
  }
  // 5120 holds the whole paragraph on one line: every character of it.
  const [line] = await wide(5120);
  const written = await page
    .locator("p.long")
    .evaluate((p) => (p as HTMLElement).innerText.length);
  expect(
    Math.abs(Number(/about (\d+) characters/.exec(line![2]!)![1]) - written),
  ).toBeLessThanOrEqual(2);

  // Capped and centered, the same page is clean.
  await page.addStyleTag({
    content:
      "main { max-width: 70rem; margin-inline: auto; } main p { max-width: 65ch; }",
  });
  for (const width of [2560, 3840, 5120]) {
    expect(await wide(width), `capped ${width}`).toEqual([]);
  }
});

test("a capped, centered page with full-width bands, an edge-to-edge header, footer and ticker, and a pinned button is clean at every width", async ({
  page,
}) => {
  await page.setContent(fixture("wide-capped.html"));
  for (const width of EVERY_WIDTH) {
    expect(await everything(page, width), `${width}`).toEqual([]);
  }
  // The bands' backgrounds do run the full width.
  for (const band of await page.locator(".band, .ticker").all()) {
    expect((await band.boundingBox())!.width).toBe(5120);
  }
  // The same header's links outside a header element are content at the edge.
  await page
    .locator("header")
    .evaluate(
      (header) =>
        (header.outerHTML = header.outerHTML.replace(/header/g, "div")),
    );
  expect(
    (await everything(page, 2560)).map((each) => [each.rule, each.spot?.text]),
  ).toEqual([["edge-content", "Corner Bookshop"]]);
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
      for (const width of EVERY_WIDTH) {
        expect(
          (await everything(page, width)).filter((each) =>
            WIDE_RULES.includes(each.rule),
          ),
          `${route} at ${width}`,
        ).toEqual([]);
      }
    }
  }
});
