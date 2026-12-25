/**
 * What every template must hold on every page, measured in a browser on a real
 * build: the words on a filled button or link can be read in light and in dark,
 * and on a phone without JavaScript the header does not cover the page.
 */
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { globSync } from "node:fs";
import { join } from "node:path";
import { withServedSite } from "../../e2e/served-site.ts";
import { TEMPLATES } from "../templates.ts";

const names = TEMPLATES.map((template) => template.name);

/** Long enough that a header of plain links needs a second row on a phone. */
const SITE_NAME = "books-and-their-authors";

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

interface Reading {
  /** The control and its words, for the failure message. */
  control: string;
  /** Its class and colors: controls that share them are hovered once. */
  look: string;
  /** False for one that is off, not displayed, or clipped away until focused. */
  canHover: boolean;
  ratio: number;
}

/**
 * Marks every link and button that has a background of its own with
 * `data-filled`, its number, and returns the lowest contrast ratio of the words
 * in each. Hidden ones count too: the skip link shows only when focused.
 */
const readFilledControls = (page: Page): Promise<Reading[]> =>
  page.evaluate(() => {
    type Color = [red: number, green: number, blue: number, alpha: number];
    const canvas = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    })!;
    const parse = (css: string): Color => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = css;
      canvas.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
      return [red, green, blue, alpha / 255];
    };
    const over = (top: Color, under: Color): Color => {
      const mix = (i: 0 | 1 | 2) => top[i] * top[3] + under[i] * (1 - top[3]);
      return [mix(0), mix(1), mix(2), 1];
    };
    const behind = (element: Element | null): Color => {
      if (!element) return parse("Canvas");
      const own = parse(getComputedStyle(element).backgroundColor);
      return own[3] === 1 ? own : over(own, behind(element.parentElement));
    };
    const luminance = (color: Color): number => {
      const [red, green, blue] = color.slice(0, 3).map((channel) => {
        const value = channel / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const contrast = (first: Color, second: Color): number => {
      const [dark, light] = [luminance(first), luminance(second)].sort(
        (a, b) => a - b,
      );
      return (light + 0.05) / (dark + 0.05);
    };

    const readings: Reading[] = [];
    for (const control of document.querySelectorAll<HTMLElement>(
      "a, button, summary, [role=button]",
    )) {
      const style = getComputedStyle(control);
      if (parse(style.backgroundColor)[3] === 0) continue;
      const ratios: number[] = [];
      const words = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
      while (words.nextNode()) {
        const { parentElement, textContent } = words.currentNode;
        const holder = parentElement!;
        // Text in a drawing takes its color from fill, not from color.
        if (!textContent!.trim() || holder.closest("svg")) continue;
        const fill = behind(holder);
        const text = over(parse(getComputedStyle(holder).color), fill);
        ratios.push(contrast(text, fill));
      }
      if (ratios.length === 0) continue;
      control.dataset.filled = String(readings.length);
      readings.push({
        control: `${control.dataset.testid ?? control.className} "${control.textContent.trim().replace(/\s+/g, " ")}"`,
        look: `${control.className} ${style.color} ${style.backgroundColor}`,
        canHover:
          control.checkVisibility({ visibilityProperty: true }) &&
          style.clipPath === "none" &&
          !control.matches(":disabled"),
        ratio: Math.round(Math.min(...ratios) * 100) / 100,
      });
    }
    return readings;
  });

/** Every filled control in the site whose words are under 4.5:1, at rest or under the pointer. */
async function unreadable(
  origin: string,
  paths: string[],
  colorScheme: "light" | "dark",
): Promise<{ measured: number; faults: string[] }> {
  const page = await browser.newPage({
    colorScheme,
    viewport: { width: 1440, height: 900 },
  });
  const faults = new Set<string>();
  const hovered = new Set<string>();
  let measured = 0;
  const note = (reading: Reading, state: string, path: string): void => {
    measured += 1;
    if (reading.ratio < 4.5)
      faults.add(`${path} ${reading.control} ${state}: ${reading.ratio}:1`);
  };
  for (const path of paths) {
    await page.goto(origin + path);
    // A color that is still changing would be read halfway.
    await page.addStyleTag({ content: "* { transition: none !important; }" });
    const atRest = await readFilledControls(page);
    for (const [index, reading] of atRest.entries()) {
      note(reading, "at rest", path);
      if (!reading.canHover || hovered.has(reading.look)) continue;
      hovered.add(reading.look);
      await page.locator(`[data-filled="${index}"]`).hover();
      note((await readFilledControls(page))[index], "hovered", path);
    }
  }
  await page.close();
  return { measured, faults: [...faults] };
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
    "%s: filled buttons and links are readable, and the phone header leaves the page in view",
    async (template) => {
      await withServedSite(
        template,
        async (origin, site) => {
          const paths = pagesOf(site);
          for (const scheme of ["light", "dark"] as const) {
            const { measured, faults } = await unreadable(
              origin,
              paths,
              scheme,
            );
            expect(measured, `controls measured, ${scheme}`).toBeGreaterThan(0);
            expect.soft(faults, `under 4.5:1, ${scheme}`).toEqual([]);
          }

          const phone = { viewport: { width: 360, height: 640 } };
          const plain = await browser.newPage({
            ...phone,
            javaScriptEnabled: false,
          });
          const covering: string[] = [];
          for (const path of paths) {
            const height = await headerLeftOnScreen(plain, origin + path);
            // The docs header holds one link, never its menu, without JavaScript.
            const allowed = template === "docs" ? ONE_ROW : 0;
            if (height > allowed) covering.push(`${path}: ${height}px`);
          }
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
