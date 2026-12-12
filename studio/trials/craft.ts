/**
 * Craft: numbers for what makes a page look designed rather than assembled,
 * read from the built page in a browser at 1440 wide. They come from a study
 * of seven award-level sites (11 Dec 2026), which share these traits whatever
 * their style:
 *
 * - Display type is a graphic: the largest text is 4 to 10 times the body
 *   size, set tight (line height 0.8 to 1.1, letter spacing at or below 0).
 * - Two type families: one with character for display, one quiet for text.
 * - A small palette that owns whole sections: full-width bands change
 *   background down the page (2 to 5 different ones), never cards on white
 *   from top to bottom.
 * - One drawn or photographed thing per screen: an illustration, a product,
 *   a film. Not text alone.
 * - Motion that costs little: a reveal on load, a loop, a hover that answers.
 *   (Hover is not measured: a pointer over the first button proved nothing
 *   on the seven sites, whose hovers are scripted.)
 *   (Four of the seven had no prefers-reduced-motion rule; ours must.)
 *
 * None of these is a gate: a number says what is there, a person looking at
 * the screenshots says whether it is good. Run on any address with
 * `node trials/craft.ts <url>...`.
 */
import type { Browser } from "playwright-core";

export interface Craft {
  /** Font size of the body text, px. */
  bodyPx: number;
  /** The largest text on the page: its size, and how it is set. */
  display: {
    px: number;
    /** Line height over font size. */
    leading: number;
    /** Letter spacing over font size (em). */
    tracking: number;
    text: string;
  } | null;
  /** display.px over bodyPx. */
  displayRatio: number | null;
  /** First family of every text run that is shown, most used first. */
  families: string[];
  /** Different backgrounds among bands at least 90% of the page wide and 200px tall, top to bottom. */
  bandBackgrounds: string[];
  /** Drawn graphics: inline SVGs of at least 4 shapes and 64px on a side. */
  drawings: number;
  /** Pictures and films at least 200px on a side (img, picture, video, canvas). */
  pictures: number;
  /** Rules that animate: @keyframes in use, and transitions declared. */
  keyframes: number;
  transitions: number;
  /** Whether a prefers-reduced-motion rule is there. Must be true when anything moves. */
  reducedMotionRule: boolean;
}

/** The lines a report shows for a page's craft. */
export function craftLines(craft: Craft): string[] {
  const moves = craft.keyframes + craft.transitions > 0;
  return [
    craft.display
      ? `- Largest text: ${Math.round(craft.display.px)}px, ${craft.displayRatio!.toFixed(1)} times the body (${craft.bodyPx}px), line height ${craft.display.leading.toFixed(2)}, letter spacing ${craft.display.tracking.toFixed(3)}em: "${craft.display.text}"`
      : "- No text.",
    `- Type families shown: ${craft.families.length} (${craft.families.join(", ") || "none"})`,
    `- Full-width bands with their own background: ${craft.bandBackgrounds.length} (${craft.bandBackgrounds.join(", ") || "none"})`,
    `- Drawn graphics: ${craft.drawings}; pictures and films: ${craft.pictures}`,
    `- Motion: ${craft.keyframes} keyframe animations in use, ${craft.transitions} transitions${moves ? `; reduced-motion rule: ${craft.reducedMotionRule ? "yes" : "NO"}` : ""}`,
  ];
}

export async function measureCraft(
  browser: Browser,
  url: string,
  settleMs = 800,
): Promise<Craft> {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: "light",
  });
  try {
    await page.goto(url, { waitUntil: "load", timeout: 45_000 });
    await page.waitForTimeout(settleMs);
    const measured = await page.evaluate(() => {
      const shown = (element: Element) => {
        const r = element.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          element.checkVisibility({
            visibilityProperty: true,
            opacityProperty: true,
          })
        );
      };
      // Text: every element with a text node of its own. O(elements).
      const families = new Map<string, number>();
      let display: {
        px: number;
        leading: number;
        tracking: number;
        text: string;
      } | null = null;
      for (const element of document.body.querySelectorAll("*")) {
        const own = [...element.childNodes]
          .filter((node) => node.nodeType === 3)
          .map((node) => node.textContent ?? "")
          .join("")
          .trim();
        if (!own || !shown(element)) continue;
        const style = getComputedStyle(element);
        const px = parseFloat(style.fontSize);
        const family = style.fontFamily
          .split(",")[0]!
          .trim()
          .replace(/^["']|["']$/g, "");
        families.set(family, (families.get(family) ?? 0) + own.length);
        if (!display || px > display.px) {
          const lineHeight = parseFloat(style.lineHeight);
          display = {
            px,
            leading: Number.isNaN(lineHeight) ? 1.2 : lineHeight / px,
            tracking: (parseFloat(style.letterSpacing) || 0) / px,
            text: own.replace(/\s+/g, " ").slice(0, 40),
          };
        }
      }
      // Bands: wide, tall boxes that paint a background of their own.
      const pageWidth = document.documentElement.clientWidth;
      const bands: { top: number; background: string }[] = [];
      for (const element of document.body.querySelectorAll("*")) {
        const r = element.getBoundingClientRect();
        if (r.width < pageWidth * 0.9 || r.height < 200) continue;
        const style = getComputedStyle(element);
        const color = style.backgroundColor;
        const painted =
          (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") ||
          style.backgroundImage !== "none";
        if (!painted) continue;
        bands.push({
          top: r.top + scrollY,
          background:
            style.backgroundImage !== "none"
              ? style.backgroundImage.slice(0, 24)
              : color,
        });
      }
      bands.sort((a, b) => a.top - b.top);
      const body = getComputedStyle(document.body).backgroundColor;
      const bandBackgrounds = [
        ...new Set(bands.map((band) => band.background)),
      ].filter((background) => background !== body);
      // Graphics.
      let drawings = 0;
      for (const svg of document.querySelectorAll("svg")) {
        const r = svg.getBoundingClientRect();
        if (r.width < 64 || r.height < 64) continue;
        if (
          svg.querySelectorAll("path, circle, rect, ellipse, polygon, line")
            .length >= 4
        )
          drawings++;
      }
      let pictures = 0;
      for (const element of document.querySelectorAll("img, video, canvas")) {
        const r = element.getBoundingClientRect();
        if (r.width >= 200 && r.height >= 200) pictures++;
      }
      // Motion: what the stylesheets declare.
      const declared = new Set<string>();
      let transitions = 0;
      let reducedMotionRule = false;
      const walk = (rules: CSSRuleList) => {
        for (const rule of rules) {
          if (rule instanceof CSSKeyframesRule) declared.add(rule.name);
          else if (rule instanceof CSSMediaRule) {
            if (rule.conditionText.includes("prefers-reduced-motion"))
              reducedMotionRule = true;
            walk(rule.cssRules);
          } else if (rule instanceof CSSStyleRule) {
            const duration = rule.style.transitionDuration;
            if (duration && !/^(0s(, )?)+$/.test(duration)) transitions++;
            if (rule.cssRules?.length) walk(rule.cssRules);
          } else if ("cssRules" in rule) {
            walk((rule as CSSGroupingRule).cssRules);
          }
        }
      };
      for (const sheet of document.styleSheets) {
        try {
          walk(sheet.cssRules);
        } catch {
          // A stylesheet from another origin cannot be read; it is not counted.
        }
      }
      const used = new Set<string>();
      for (const element of document.body.querySelectorAll("*")) {
        const name = getComputedStyle(element).animationName;
        if (name && name !== "none")
          for (const each of name.split(", ")) used.add(each);
      }
      return {
        bodyPx: parseFloat(getComputedStyle(document.body).fontSize),
        display,
        families: [...families]
          .sort((a, b) => b[1] - a[1])
          .map(([family]) => family),
        bandBackgrounds,
        drawings,
        pictures,
        keyframes: [...used].filter((name) => declared.has(name)).length,
        transitions,
        reducedMotionRule,
      };
    });
    return {
      ...measured,
      displayRatio: measured.display
        ? measured.display.px / measured.bodyPx
        : null,
    };
  } finally {
    await page.close();
  }
}

if (import.meta.main) {
  const { launchChromium } = await import("../src/review/browser.ts");
  const browser = await launchChromium();
  try {
    for (const url of process.argv.slice(2)) {
      console.log(`\n${url}`);
      try {
        console.log(
          craftLines(await measureCraft(browser, url, 7000)).join("\n"),
        );
      } catch (error) {
        console.log(
          `- Not measured: ${(error as Error).message.split("\n")[0]}`,
        );
      }
    }
  } finally {
    await browser.close();
  }
}
