// The starter site's header (examples/components/site-header) at every width: one row from 320 to 1920 px, the
// links behind a menu button exactly when they do not fit, the menu by keyboard, without JavaScript, with two more
// links in links.ts, and with the accent token changed. Each suite serves its own built copy of the examples. A last test gives the site a long name.
import { test, expect, type Locator, type Page } from "@playwright/test";
import type axe from "axe-core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { serveStarterSite, type StarterServer } from "./starter-server.ts";

const axeScript = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

/** Every width the header is checked at: 320 to 1920 px in 20 px steps. */
const WIDTHS = Array.from({ length: 81 }, (_, index) => 320 + index * 20);
const DEFAULT_LINKS = ["Home", "About", "Blog", "Contact"];
const EXTRA_LINKS = [...DEFAULT_LINKS, "Books", "Authors"];

interface Layout {
  /** Pixels that every visible part of the bar shares vertically; more than 0 means one row. */
  sharedRowHeight: number;
  /** Visible parts whose boxes overlap a neighbor's, as "a/b". */
  overlaps: string[];
  /** Visible parts reaching outside the viewport. */
  outside: string[];
  documentOverflows: boolean;
  menuButtonShown: boolean;
  themeToggleShown: boolean;
  /** Labels of the links shown in the bar (not in an open menu). */
  linksInBar: string[];
  /** The links' box scrolls because they do not fit (only allowed without JavaScript). */
  linksScroll: boolean;
  brandTruncated: boolean;
  headerHeight: number;
}

/** Measure the first site header on the page as it is laid out now. */
function measureHeader(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const header = document.querySelector<HTMLElement>(
      '[data-testid="site-header"]',
    )!;
    const part = (id: string) =>
      header.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const shown = (element: Element | null): element is HTMLElement => {
      if (!element) return false;
      const box = element.getBoundingClientRect();
      return box.width > 2 && box.height > 2;
    };
    const nav = part("site-header-nav")!;
    const inMenu = nav.matches(":popover-open");
    const links = inMenu ? [] : [...nav.querySelectorAll("a")].filter(shown);
    const brand = part("site-header-brand")!;
    const menuButton = part("site-header-menu-button");
    const themeToggle = part("theme-toggle");
    const parts: Array<[string, HTMLElement]> = [
      ["brand", brand],
      ...links.map((link): [string, HTMLElement] => [
        link.textContent!.trim(),
        link,
      ]),
    ];
    if (shown(menuButton)) parts.push(["menu", menuButton]);
    if (!inMenu && shown(themeToggle)) parts.push(["theme", themeToggle]);
    // A link the nav scrolls (only without JavaScript) is seen only inside the nav's box, so clip it there. One
    // scrolled wholly out of the nav (Linux fonts are wider) is an empty box on the nav's edge, not a part outside.
    const navBox = nav.getBoundingClientRect();
    const boxes = parts.map(([name, element]) => {
      const box = element.getBoundingClientRect();
      if (!nav.contains(element)) return { name, box };
      const left = Math.min(Math.max(box.left, navBox.left), navBox.right);
      const right = Math.max(left, Math.min(box.right, navBox.right));
      return {
        name,
        box: new DOMRect(left, box.top, Math.max(0, right - left), box.height),
      };
    });
    const byLeft = [...boxes].sort((a, b) => a.box.left - b.box.left);
    const overlaps: string[] = [];
    for (let index = 1; index < byLeft.length; index++)
      if (byLeft[index].box.left < byLeft[index - 1].box.right - 0.5)
        overlaps.push(`${byLeft[index - 1].name}/${byLeft[index].name}`);
    return {
      sharedRowHeight:
        Math.min(...boxes.map(({ box }) => box.bottom)) -
        Math.max(...boxes.map(({ box }) => box.top)),
      overlaps,
      outside: boxes
        .filter(({ box }) => box.left < 0 || box.right > innerWidth + 0.5)
        .map(({ name }) => name),
      documentOverflows:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
      menuButtonShown: shown(menuButton),
      themeToggleShown: shown(themeToggle),
      linksInBar: links.map((link) => link.textContent!.trim()),
      linksScroll: nav.scrollWidth > nav.clientWidth,
      brandTruncated: brand.scrollWidth > brand.clientWidth,
      headerHeight: Math.round(header.getBoundingClientRect().height),
    };
  });
}

/** Wait two frames, so a ResizeObserver callback and the layout after it have run. */
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );

/** One row, nothing overlapping or outside the viewport, and the links either all in the bar or behind the button. */
function expectOneRow(layout: Layout, width: number, links: string[]): void {
  const at = `at ${width}px`;
  expect(layout.sharedRowHeight, `one row ${at}`).toBeGreaterThan(0);
  expect(layout.overlaps, `overlapping parts ${at}`).toEqual([]);
  expect(layout.outside, `parts outside the viewport ${at}`).toEqual([]);
  expect(layout.documentOverflows, `horizontal scroll ${at}`).toBe(false);
  expect(layout.brandTruncated, `truncated site name ${at}`).toBe(false);
  expect(layout.headerHeight, `header height ${at}`).toBe(61);
  if (layout.menuButtonShown) {
    expect(layout.linksInBar, `links beside the menu button ${at}`).toEqual([]);
    expect(layout.themeToggleShown, `theme toggle in the bar ${at}`).toBe(
      false,
    );
  } else {
    expect(layout.linksInBar, `links in the bar ${at}`).toEqual(links);
    expect(layout.linksScroll, `links clipped ${at}`).toBe(false);
  }
}

/** Run axe on the page as it is now and return each violation as "rule: targets". */
async function axeViolations(page: Page): Promise<string[]> {
  await page.addScriptTag({ path: axeScript });
  return page.evaluate(async () => {
    const { axe: runner } = window as unknown as { axe: typeof axe };
    const result = await runner.run(document, { resultTypes: ["violations"] });
    return result.violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`,
    );
  });
}

/** The narrowest checked width at which the links are in the bar. */
async function firstInlineWidth(page: Page, origin: string): Promise<number> {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${origin}/about`);
    if (!(await measureHeader(page)).menuButtonShown) return width;
  }
  throw new Error("the links never fit in the bar");
}

const header = (page: Page): Locator => page.getByTestId("site-header");

/** How much of a link lies outside the nav it scrolls in, or outside the window. */
const pixelsCutOff = (link: Locator): Promise<number> =>
  link.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    const nav = element.closest("nav")!.getBoundingClientRect();
    return Math.max(
      Math.max(nav.left, 0) - left,
      right - Math.min(nav.right, window.innerWidth),
      0,
    );
  });

test.describe("starter site header", () => {
  test.describe.configure({ mode: "serial" });

  let starter: StarterServer;
  let origin: string;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    starter = await serveStarterSite();
    origin = starter.origin;
  });

  test.afterAll(async () => {
    await starter?.stop();
  });

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
  });

  test("is one row at every width from 320 to 1920 px, loaded at that width, and the menu button shows exactly when the links are hidden", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    let collapsed = 0;
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${origin}/about`);
      const layout = await measureHeader(page);
      expectOneRow(layout, width, DEFAULT_LINKS);
      if (layout.menuButtonShown) collapsed++;
    }
    // Phones get the menu button; desktops get the links.
    expect(collapsed).toBeGreaterThan(0);
    expect(collapsed).toBeLessThan(WIDTHS.length);
  });

  test("stays one row while the window is resized through every width, both ways", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1920, height: 800 });
    await page.goto(`${origin}/about`);
    for (const width of [...WIDTHS].reverse().concat(WIDTHS)) {
      await page.setViewportSize({ width, height: 800 });
      await settle(page);
      expectOneRow(await measureHeader(page), width, DEFAULT_LINKS);
    }
  });

  test("the menu opens and closes from the keyboard and returns focus to its button", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/about`);
    const button = page.getByTestId("site-header-menu-button");
    const nav = page.getByRole("navigation", { name: "Site" });
    await expect(button).toBeVisible();
    await expect(button).toHaveAccessibleName("Menu");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(nav).toBeHidden();

    // Tab order: skip link, site name, menu button. The theme toggle is in the menu at this width.
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("site-header-skip-link")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("site-header-brand")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(button).toBeFocused();
    // A visible focus ring in the accent color.
    const ring = await button.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.outlineStyle, style.outlineWidth];
    });
    expect(ring).toEqual(["solid", "2px"]);

    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(nav.getByRole("link")).toHaveText(DEFAULT_LINKS);
    // The menu's links come right after the button, then the theme switch, then the page.
    for (const name of DEFAULT_LINKS) {
      await page.keyboard.press("Tab");
      await expect(nav.getByRole("link", { name })).toBeFocused();
    }
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("theme-toggle")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(nav).toBeHidden();
    await expect(button).toBeFocused();

    // Space opens it too; moving focus out of the menu with Tab closes it.
    await page.keyboard.press("Space");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    for (let index = 0; index <= DEFAULT_LINKS.length + 1; index++)
      await page.keyboard.press("Tab");
    await expect(nav).toBeHidden();
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("site-header-menu-button")).not.toBeFocused();

    // Choosing a link closes the menu and goes there.
    await button.click();
    await nav.getByRole("link", { name: "Contact" }).click();
    await expect(page).toHaveURL(/\/contact$/);
    await expect(page.getByTestId("site-header-menu-button")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  test("the open menu covers the screen below the bar, holds 44 px rows and the labeled theme switch, and locks the page", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`${origin}/blog/hello-world/`);
    const button = page.getByTestId("site-header-menu-button");
    const nav = page.getByRole("navigation", { name: "Site" });
    await button.click();
    await expect(nav).toBeVisible();
    const headerBox = (await header(page).boundingBox())!;
    const navBox = (await nav.boundingBox())!;
    expect(navBox.y).toBeCloseTo(headerBox.y + headerBox.height, 0);
    expect(navBox.x).toBe(0);
    expect(navBox.width).toBe(320);
    expect(navBox.y + navBox.height).toBeCloseTo(640, 0);
    for (const link of await nav.getByRole("link").all())
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(nav.getByRole("link", { name: "Blog" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).overflow,
      ),
    ).toBe("hidden");

    // The theme switch is the last row, labeled with the theme it switches to; it keeps the menu open.
    const theme = nav.getByTestId("theme-toggle");
    await expect(theme).toHaveAccessibleName("Switch to dark theme");
    await expect(theme).toHaveText("Dark");
    const themeBox = (await theme.boundingBox())!;
    expect(themeBox.height).toBeGreaterThanOrEqual(44);
    expect(themeBox.width).toBeGreaterThan(250);
    await theme.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(theme).toHaveText("Light");
    await expect(nav).toBeVisible();

    // Leaving the collapsed width closes the menu and puts the links back in the bar.
    await page.setViewportSize({ width: 1440, height: 640 });
    await expect(nav).toBeVisible();
    await expect(button).toBeHidden();
    await expect(button).toHaveAttribute("aria-expanded", "false");
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).overflow,
      ),
    ).toBe("visible");
    expectOneRow(await measureHeader(page), 1440, DEFAULT_LINKS);
  });

  test("controls are at least 44 px at phone and desktop widths", async ({
    page,
  }) => {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${origin}/about`);
      const targets =
        width === 390
          ? [page.getByTestId("site-header-menu-button")]
          : [
              ...(await page
                .getByRole("navigation", { name: "Site" })
                .getByRole("link")
                .all()),
              page.getByTestId("theme-toggle"),
            ];
      for (const target of targets) {
        const box = (await target.boundingBox())!;
        expect(box.height, `${width}px`).toBeGreaterThanOrEqual(44);
        expect(box.width, `${width}px`).toBeGreaterThanOrEqual(24);
      }
      if (width === 390) {
        const menu = (await targets[0].boundingBox())!;
        expect(menu.width).toBeGreaterThanOrEqual(44);
      } else {
        // The theme toggle and the menu button are the same 44 px square.
        const theme = (await page.getByTestId("theme-toggle").boundingBox())!;
        expect([theme.width, theme.height]).toEqual([44, 44]);
      }
    }
  });

  test("the current link takes the accent token, so changing the token changes the header", async ({
    page,
  }) => {
    const accent = "rgb(200, 30, 90)";
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${origin}/about`);
      await page.addStyleTag({
        content: `:root { --color-accent: ${accent}; }`,
      });
      if (width === 390)
        await page.getByTestId("site-header-menu-button").click();
      const current = page
        .getByRole("navigation", { name: "Site" })
        .getByRole("link", { name: "About" });
      await expect(current).toHaveAttribute("aria-current", "page");
      const colors = await current.evaluate((link) => [
        getComputedStyle(link).color,
        getComputedStyle(link, "::after").backgroundColor,
      ]);
      expect(colors, `${width}px`).toEqual([accent, accent]);
    }
  });

  test("has no axe violations at 390 and 1440 px, light and dark, with the menu closed and open", async ({
    page,
  }) => {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${origin}/about`);
        expect(
          await axeViolations(page),
          `${width}px ${colorScheme}, closed`,
        ).toEqual([]);
        if (width === 390) {
          await page.getByTestId("site-header-menu-button").click();
          await expect(
            page.getByRole("navigation", { name: "Site" }),
          ).toBeVisible();
          expect(
            await axeViolations(page),
            `${width}px ${colorScheme}, open`,
          ).toEqual([]);
        }
      }
    }
  });

  test("without JavaScript it is one row with every link reachable, and no menu button or theme toggle", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${origin}/about`);
        const layout = await measureHeader(page);
        const at = `at ${width}px`;
        expect(layout.sharedRowHeight, `one row ${at}`).toBeGreaterThan(0);
        expect(layout.overlaps, `overlapping parts ${at}`).toEqual([]);
        expect(layout.outside, `parts outside the viewport ${at}`).toEqual([]);
        expect(layout.documentOverflows, `horizontal scroll ${at}`).toBe(false);
        expect(layout.headerHeight, `header height ${at}`).toBe(61);
        expect(layout.menuButtonShown, `menu button ${at}`).toBe(false);
        expect(layout.themeToggleShown, `theme toggle ${at}`).toBe(false);
      }
      // Where the links do not fit they scroll inside the nav; Tab reaches each, and the focused one shows whole.
      // A browser leaves a partly visible link where it is, so the header keeps the focused link's item inside the
      // nav's box. 260px stands in for wider fonts (Linux), where less of each link fits.
      for (const width of [320, 260]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${origin}/about`);
        expect((await measureHeader(page)).linksScroll).toBe(true);
        const nav = page.getByRole("navigation", { name: "Site" });
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        for (const name of DEFAULT_LINKS) {
          await page.keyboard.press("Tab");
          const link = nav.getByRole("link", { name });
          await expect(link).toBeFocused();
          // In pixels, not as a share of the link: the browser rounds a scroll box to whole pixels, so a link that
          // fits can count as 99% visible.
          await expect
            .poll(() => pixelsCutOff(link), {
              message: `${name} at ${width}px: pixels outside the nav`,
            })
            .toBeLessThan(1);
        }
      }
    } finally {
      await context.close();
    }
  });
});

test.describe("starter site header with two more links", () => {
  test.describe.configure({ mode: "serial" });

  let starter: StarterServer;
  let defaultSite: StarterServer;

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    // A person adds two links to links.ts, and nothing else.
    starter = await serveStarterSite((ws) => {
      const links = join(ws.dir, "components/site-header/links.ts");
      const source = readFileSync(links, "utf8");
      const edited = source.replace(
        '{ label: "Contact", href: "/contact" },',
        '{ label: "Contact", href: "/contact" },\n  { label: "Books", href: "/books" },\n  { label: "Authors", href: "/authors" },',
      );
      if (edited === source) throw new Error("links.ts changed shape");
      ws.write("components/site-header/links.ts", edited);
    });
    defaultSite = await serveStarterSite();
  });

  test.afterAll(async () => {
    await starter?.stop();
    await defaultSite?.stop();
  });

  test("is one row at every width, and collapses at a wider width than the four default links", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: "light" });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${starter.origin}/about`);
      expectOneRow(await measureHeader(page), width, EXTRA_LINKS);
    }
    // The collapse point follows the content: no breakpoint was changed, yet six links collapse sooner.
    expect(await firstInlineWidth(page, starter.origin)).toBeGreaterThan(
      await firstInlineWidth(page, defaultSite.origin),
    );
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`${starter.origin}/about`);
    await page.getByTestId("site-header-menu-button").click();
    await expect(
      page.getByRole("navigation", { name: "Site" }).getByRole("link"),
    ).toHaveText(EXTRA_LINKS);
  });
});

test("a site name of 42 letters with nowhere to break never makes a page scroll sideways", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  // In capitals, so that it is wider than the footer on the narrowest screen too.
  const name = "THEBOOKSHOPWITHALLTHEAUTHORSANDTHEIRREADER";
  const starter = await serveStarterSite((ws) => {
    const site = join(ws.dir, "starter-site/src/lib/site.ts");
    const source = readFileSync(site, "utf8");
    const edited = source.replace('name: "Example Site"', `name: "${name}"`);
    if (edited === source) throw new Error("site.ts changed shape");
    ws.write("starter-site/src/lib/site.ts", edited);
  });
  try {
    for (const javaScriptEnabled of [true, false]) {
      const page = await browser.newPage({ javaScriptEnabled });
      for (const path of ["/", "/about", "/blog", "/contact"]) {
        await page.goto(starter.origin + path);
        await expect(page.getByTestId("site-footer")).toContainText(name);
        for (const width of [320, 340, 360, 414, 480, 560, 641]) {
          await page.setViewportSize({ width, height: 800 });
          expect(
            await page.evaluate(
              () =>
                document.documentElement.scrollWidth -
                document.documentElement.clientWidth,
            ),
            `${path} at ${width}px, JavaScript ${javaScriptEnabled}`,
          ).toBe(0);
        }
      }
      await page.close();
    }
  } finally {
    await starter.stop();
  }
});
