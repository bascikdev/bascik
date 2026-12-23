/**
 * Whether a look asked for the whole site reached its parts, read from the
 * built site in a browser. A changed file does not say so: a rule for `a`
 * leaves a header whose own style colors its links as it was.
 */
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { collect } from "../src/review/measure.ts";
import { painted } from "../src/review/rules.ts";

/** What every element of each part must look like in the light scheme, 1440 wide. */
export interface Looks {
  /** A page of the built site, such as contact.html. */
  page: string;
  /** A name for each part, and the selector of its elements. */
  parts: Record<string, string>;
  property: "color" | "background-color";
  is: keyof typeof COLORS;
  /** The words of the links on that page drawn as filled buttons: they stay readable (WCAG AA) in light and in dark. */
  filled?: string[];
}

/** A text's contrast in each color scheme; null when it is not on the page or could not be measured. */
export interface Contrast {
  light: number | null;
  dark: number | null;
}

/** Whether a text can be read in both schemes: WCAG AA's 4.5:1. */
export const readable = ({ light, dark }: Contrast): boolean =>
  Number(light) >= 4.5 && Number(dark) >= 4.5;

/** Red, green and blue, 0 to 255. */
const COLORS = {
  "dark red": (r: number, g: number, b: number) =>
    r >= 80 && r <= 200 && g <= 60 && b <= 60,
  "dark blue": (r: number, g: number, b: number) =>
    b >= 60 && b <= 180 && g <= 80 && b - r >= 40 && b - g >= 30,
  orange: (r: number, g: number, b: number) =>
    r >= 180 && g >= 60 && g <= 180 && b <= 90 && r - g >= 50,
};

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
};

/** Open a page of the site built in `dist`: its files at an address of their own; nothing leaves the machine. */
export async function openBuilt(
  page: Page,
  dist: string,
  path: string,
): Promise<void> {
  await page.route("**/*", async (route) => {
    const file = new URL(route.request().url()).pathname;
    try {
      await route.fulfill({
        contentType: TYPES[extname(file)] ?? "application/octet-stream",
        body: await readFile(join(dist, file)),
      });
    } catch {
      await route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto(`http://site.test/${path}`);
}

/**
 * The contrast of the page's skip link while it has keyboard focus, and of
 * the links whose words are `filled`, 1440 wide: the review's own measure
 * (measure.ts).
 */
export async function linkContrasts(
  path: string,
  dist: string,
  browser: Browser,
  filled: string[] = [],
): Promise<{ skipLink: Contrast; filled: Contrast[] }> {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  try {
    await openBuilt(page, dist, path);
    const inScheme = async (colorScheme: "light" | "dark") => {
      await page.emulateMedia({ colorScheme });
      const ratio = (link: Parameters<typeof painted>[0] | undefined) =>
        (link && painted(link)?.ratio) ?? null;
      const { colors } = await page.evaluate(collect, { width: 1440 });
      // Last: focus can change the page.
      const focused = await page.evaluate(collect, {
        width: 1440,
        focusLinks: true,
      });
      return {
        skipLink: ratio(focused.colors[0]),
        filled: filled.map((words) =>
          ratio(colors.find((each) => each.text === words)),
        ),
      };
    };
    const light = await inScheme("light");
    const dark = await inScheme("dark");
    return {
      skipLink: { light: light.skipLink, dark: dark.skipLink },
      filled: filled.map((_, i) => ({
        light: light.filled[i]!,
        dark: dark.filled[i]!,
      })),
    };
  } finally {
    await page.close();
  }
}

/** The parts of the site built in `dist` that do not have the look, each with the colors it has. */
export async function partsWithout(
  looks: Looks,
  dist: string,
  browser: Browser,
): Promise<string[]> {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
  });
  try {
    await openBuilt(page, dist, looks.page);
    const without: string[] = [];
    for (const [part, selector] of Object.entries(looks.parts)) {
      const colors = await page.locator(selector).evaluateAll(
        (elements, property) =>
          elements.map((element) => {
            // Drawn, so any way of writing a color comes out as its pixel.
            const context = document.createElement("canvas").getContext("2d")!;
            context.fillStyle =
              getComputedStyle(element).getPropertyValue(property);
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data];
          }),
        looks.property,
      );
      const other = colors.filter(
        ([r, g, b, alpha]) => alpha !== 255 || !COLORS[looks.is](r!, g!, b!),
      );
      if (colors.length === 0) without.push(`${part}: none on the page`);
      else if (other.length > 0)
        without.push(
          `${part}: ${[...new Set(other.map((each) => `rgba(${each.join(", ")})`))].join(", ")}`,
        );
    }
    return without;
  } finally {
    await page.close();
  }
}
