import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PROJECT_PORT } from "../playwright.config.ts";
import { choose } from "./menu.ts";

// The studio's own surfaces and buttons, measured in the browser, in both
// color schemes and in the states a person sees most. The rules:
//
// 1. An enabled button never looks disabled: its fill differs from the
//    surface behind it by FILL_STEP or more, or its border is 3:1 or more
//    against that surface; and its colors (fill, border, text) are never the
//    disabled button's. In light, a neutral (not accent) enabled button is a
//    white or near-white surface: its fill's relative luminance is
//    WHITE_FILL or more, never the panel's gray showing through. A button
//    showing a state (aria-current, or aria-expanded open: the current
//    path step, the open More menu) is drawn pressed, a step darker, on
//    purpose.
// 2. At most one primary action (the accent fill) per view; Select's
//    pressed state (aria-pressed) is the active mode, not an action.
// 3. The panel and the canvas are told apart by their fill, not a hairline:
//    in light, the canvas is darker than the panel by PANEL_STEP or more.
//    Dark keeps its steps (the owner's choice): checked at DARK_PANEL_STEP.
// 4. Text contrast is AA: axe's color-contrast, no violations.
// 5. A color swatch in a style row (the inspector's color picker) reads as a
//    control whatever color it holds: its edge is 3:1 or more against the
//    field or panel behind it, so a white swatch in a white field, or a
//    black one in a dark field, still shows. Checked at 1440 and at 360
//    wide, with a swatch in the field and with a light and a dark one
//    under it.
// 6. A menu's items (the menu bar's names, the rows of its menus) are words
//    in a row, as a desktop app's menu bar is, not buttons, so rule 1 does
//    not read them; instead an item that can be used has its words at 4.5:1
//    or more on its surface and never in the disabled color, and an item
//    that is off has its words in the disabled color, so the two are never
//    confused. Checked with each menu open, and in the sheet on a phone.
//
// axe-core comes from the workspace's root node_modules (the docs depend on
// it); the studio does not list it, so its version is the docs'.

const FILL_STEP = 1.3;
const WHITE_FILL = 0.9;
const BORDER_STEP = 3;
const PANEL_STEP = 1.25;
const DARK_PANEL_STEP = 1.05;

const AXE = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);

interface Measured {
  buttons: {
    name: string;
    fill: number;
    border: number;
    disabledLook: boolean;
    accent: boolean;
    showsState: boolean;
    lightness: number;
  }[];
  primaries: string[];
  panelStep: number;
  swatches: { name: string; border: number }[];
  menuItems: {
    name: string;
    off: boolean;
    contrast: number;
    inDisabledColor: boolean;
  }[];
}

/** Measure every visible button, the primaries and the panel's step. */
function measure(): Measured {
  // A computed color is rgb(r, g, b) or rgba(r, g, b, a) for every sRGB
  // value the studio uses; anything else is said, not guessed.
  const parse = (color: string): [number, number, number, number] => {
    const numbers = /^rgba?\(([^)]*)\)$/
      .exec(color)?.[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    if (!numbers || numbers.length < 3 || numbers.some(Number.isNaN)) {
      throw new Error(`Not an sRGB color: ${color}`);
    }
    return [numbers[0], numbers[1], numbers[2], numbers[3] ?? 1];
  };
  const luminance = ([r, g, b]: number[]) => {
    const [R, G, B] = [r, g, b].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * R + 0.7152 * G + 0.0722 * B;
  };
  const ratio = (a: number[], b: number[]) => {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const over = (top: number[], under: number[]) =>
    top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3]));
  /** The solid color behind an element: its ancestors' fills, composited. */
  const behind = (element: Element): number[] => {
    const layers: number[][] = [];
    for (let at = element.parentElement; at; at = at.parentElement) {
      const color = parse(getComputedStyle(at).backgroundColor);
      if (color[3] > 0) layers.push(color);
      if (color[3] === 1) break;
    }
    return layers.reduceRight<number[]>(
      (under, layer) => over(layer, under),
      [255, 255, 255],
    );
  };
  const visible = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      getComputedStyle(element).visibility !== "hidden"
    );
  };
  const look = (style: CSSStyleDeclaration) =>
    [style.backgroundColor, style.borderTopColor, style.color].join(" ");
  // A frame's title is a drag handle drawn as the frame's name, as in a
  // design tool, not a button to press: not checked.
  const isMenuItem = (button: HTMLButtonElement) =>
    /^menuitem/.test(button.getAttribute("role") ?? "") ||
    button.closest('[data-testid="studio-header-menu-sections"]') !== null;
  const all = [...document.querySelectorAll<HTMLButtonElement>("button")]
    .filter((button) => button.dataset.testid !== "studio-frame-title")
    .filter((button) => !isMenuItem(button))
    .filter(visible);
  const disabledLooks = new Set(
    all
      .filter((button) => button.disabled)
      .map((b) => look(getComputedStyle(b))),
  );
  // The accent as a computed color: a custom property reads as written.
  const swatch = document.createElement("i");
  swatch.style.color = "var(--accent)";
  document.body.append(swatch);
  const accentRgb = parse(getComputedStyle(swatch).color).slice(0, 3).join(",");
  swatch.remove();
  const isAccent = (button: HTMLButtonElement) =>
    parse(getComputedStyle(button).backgroundColor).slice(0, 3).join(",") ===
    accentRgb;
  const buttons = all
    .filter((button) => !button.disabled)
    .map((button) => {
      const style = getComputedStyle(button);
      const under = behind(button);
      const fill = over(parse(style.backgroundColor), under);
      const borderWidth = parseFloat(style.borderTopWidth);
      const borderColor = over(parse(style.borderTopColor), under);
      return {
        name:
          button.getAttribute("aria-label") ??
          button.textContent!.trim().replace(/\s+/g, " "),
        fill: ratio(fill, under),
        border: borderWidth > 0 ? ratio(borderColor, under) : 1,
        disabledLook: disabledLooks.has(look(style)),
        accent: isAccent(button),
        showsState:
          button.getAttribute("aria-current") === "true" ||
          button.getAttribute("aria-expanded") === "true",
        lightness: luminance(fill),
      };
    });
  const primaries = all
    .filter(
      (button) =>
        !button.disabled &&
        button.getAttribute("aria-pressed") === null &&
        isAccent(button),
    )
    .map((button) => button.textContent!.trim());
  const panel = document.querySelector(".studio > aside");
  const canvas = document.querySelector('[data-testid="studio-canvas"]');
  const panelStep =
    panel && canvas && visible(panel as HTMLElement)
      ? ratio(
          parse(getComputedStyle(panel).backgroundColor),
          parse(getComputedStyle(canvas).backgroundColor),
        )
      : Infinity;
  const swatches = [
    ...document.querySelectorAll<HTMLInputElement>('input[type="color"]'),
  ]
    .filter(visible)
    .map((input) => {
      const style = getComputedStyle(input);
      const under = behind(input);
      return {
        name: input.getAttribute("aria-label") ?? "",
        border:
          parseFloat(style.borderTopWidth) > 0
            ? ratio(over(parse(style.borderTopColor), under), under)
            : 1,
      };
    });
  // The disabled text color, as a computed color.
  const probe = document.createElement("i");
  probe.style.color = "var(--disabled-text)";
  document.body.append(probe);
  const disabledText = getComputedStyle(probe).color;
  probe.remove();
  const menuItems = [...document.querySelectorAll<HTMLButtonElement>("button")]
    .filter(isMenuItem)
    .filter(visible)
    .map((button) => {
      const words =
        button.querySelector<HTMLElement>('[data-part="label"]') ?? button;
      const color = getComputedStyle(words).color;
      const under = behind(words);
      return {
        name: words.textContent!.trim(),
        off: button.getAttribute("aria-disabled") === "true",
        contrast: ratio(over(parse(color), under), under),
        inDisabledColor: color === disabledText,
      };
    });
  return { buttons, primaries, panelStep, swatches, menuItems };
}

/** The broken rules in the window as it is now, one line each. */
async function problems(page: Page, where: string): Promise<string[]> {
  const scheme = await page.evaluate(() =>
    matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  );
  const found: string[] = [];
  const measured = await page.evaluate(measure);
  for (const button of measured.buttons) {
    if (button.fill < FILL_STEP && button.border < BORDER_STEP) {
      found.push(
        `${where}: "${button.name}" fill ${button.fill.toFixed(2)}:1, border ${button.border.toFixed(2)}:1 against its surface`,
      );
    }
    if (
      scheme === "light" &&
      !button.accent &&
      !button.showsState &&
      button.lightness < WHITE_FILL
    ) {
      found.push(
        `${where}: "${button.name}" is gray (fill luminance ${button.lightness.toFixed(2)}), not a white button`,
      );
    }
    if (button.disabledLook) {
      found.push(`${where}: "${button.name}" looks like a disabled button`);
    }
  }
  for (const swatch of measured.swatches) {
    if (swatch.name === "" || swatch.border < BORDER_STEP) {
      found.push(
        `${where}: swatch "${swatch.name}" edge ${swatch.border.toFixed(2)}:1 against its surface`,
      );
    }
  }
  for (const item of measured.menuItems) {
    if (!item.off && (item.contrast < 4.5 || item.inDisabledColor)) {
      found.push(
        `${where}: menu item "${item.name}" ${item.contrast.toFixed(2)}:1${item.inDisabledColor ? ", in the disabled color" : ""}`,
      );
    }
    if (item.off && !item.inDisabledColor) {
      found.push(`${where}: menu item "${item.name}" is off but not drawn off`);
    }
  }
  if (measured.primaries.length > 1) {
    found.push(
      `${where}: ${measured.primaries.length} primaries: ${measured.primaries.join(", ")}`,
    );
  }
  const step = scheme === "light" ? PANEL_STEP : DARK_PANEL_STEP;
  if (measured.panelStep < step) {
    found.push(
      `${where}: panel against canvas ${measured.panelStep.toFixed(2)}:1, under ${step}:1`,
    );
  }
  await page.addScriptTag({ content: AXE });
  const contrast = await page.evaluate(async () => {
    const result = await (
      window as unknown as {
        axe: {
          run: (
            context: Document,
            options: object,
          ) => Promise<{ violations: { nodes: { target: string[] }[] }[] }>;
        };
      }
    ).axe.run(document, { runOnly: ["color-contrast"] });
    return result.violations.flatMap((violation) =>
      violation.nodes.map((node) => node.target.join(" ")),
    );
  });
  for (const target of contrast)
    found.push(`${where}: text contrast at ${target}`);
  return found;
}

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const CARD = join(PROJECT, "src", "components", "book-card", "book-card.html");
const STYLES = join(PROJECT, "src", "pages", "css", "styles.css");
const CARD_HTML = readFileSync(CARD, "utf8");
const STYLES_CSS = readFileSync(STYLES, "utf8");
/** A token with a light and a dark color, for a row with a swatch for each. */
const WITH_INK = STYLES_CSS.replace(
  "  --color-surface:",
  "  --color-ink: light-dark(#1a1a1a, #f0f0f0);\n  --color-surface:",
);
test.afterAll(() => {
  writeFileSync(CARD, CARD_HTML);
  writeFileSync(STYLES, STYLES_CSS);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`${colorScheme}: buttons look enabled, one primary, the panel stands off the canvas, text is AA`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    writeFileSync(CARD, CARD_HTML);
    writeFileSync(STYLES, WITH_INK);
    // Served as written before the frames load it (they get no reload for
    // a stylesheet that changed while they were loading).
    await expect
      .poll(async () =>
        (await fetch(`http://localhost:${PROJECT_PORT}/css/styles.css`)).text(),
      )
      .toBe(WITH_INK);
    await page.goto("/");
    await page.evaluate(() =>
      localStorage.removeItem("bascik-studio-connect-dismissed"),
    );
    await page.reload();
    const home = page
      .getByTestId("studio-frame")
      .filter({ hasText: "index.html" })
      .frameLocator("iframe");
    await expect(home.locator("h1")).toBeVisible();
    await expect(page.getByTestId("studio-connect")).toBeVisible();
    const found: string[] = [];
    found.push(...(await problems(page, "nothing selected")));

    await home.locator("h1").click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<h1>",
    );
    found.push(...(await problems(page, "element selected")));

    // Color rows: a swatch in the field, then a token's light and dark
    // swatches under it with what a pick changes, wide and at 360.
    await home.getByText("Grace Lin").dblclick();
    const swatch = page.getByTestId("studio-inspector-color-pick");
    await expect(swatch).toBeVisible();
    found.push(...(await problems(page, "a color row")));
    const color = page.getByTestId("studio-inspector-color");
    await color.fill("var(--color-ink)");
    await color.press("Enter");
    await expect(
      page.getByTestId("studio-inspector-color-pick-dark"),
    ).toBeVisible();
    await expect(
      page.getByTestId("studio-inspector-color-token-note"),
    ).toBeVisible();
    found.push(...(await problems(page, "a token's color row")));
    await page.setViewportSize({ width: 360, height: 800 });
    await page
      .getByTestId("studio-inspector-color-token-note")
      .scrollIntoViewIfNeeded();
    found.push(...(await problems(page, "360, a token's color row")));
    await page.setViewportSize({ width: 1440, height: 900 });
    await choose(page, "view", "zoom-fit");
    await home.locator("h1").click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<h1>",
    );

    // Each menu of the menu bar, open, with something selected.
    for (const menu of ["edit", "view", "insert", "site"]) {
      await page.getByTestId(`studio-menu-${menu}`).click();
      await expect(page.getByTestId(`studio-menu-${menu}-list`)).toBeVisible();
      // Off the items: a hovered item is a step darker on purpose.
      await page.mouse.move(1000, 700);
      found.push(...(await problems(page, `the ${menu} menu open`)));
      await page.keyboard.press("Escape");
    }

    // A narrow window: the menus are sections of the menu button's sheet.
    await page.setViewportSize({ width: 520, height: 800 });
    await page.getByTestId("studio-header-menu-button").click();
    for (const menu of ["edit", "view"]) {
      await page
        .getByTestId(`studio-menu-sheet-${menu}`)
        .locator("summary")
        .click();
    }
    await page.mouse.move(510, 790);
    found.push(...(await problems(page, "520, the menu sheet open")));

    console.log(`${colorScheme}: ${found.length} broken\n${found.join("\n")}`);
    expect(found).toEqual([]);
  });
}
