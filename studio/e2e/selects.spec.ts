import { expect, test, type Page } from "@playwright/test";

// Every select the studio shows draws its own arrow. The browser's arrow
// ignores padding and sits against the right border, so a select given the
// studio's field look (style.css) would show it flush right. The rules, for
// every visible select, idle and with something selected, at three widths,
// in both color schemes:
//
// 1. Its computed appearance is none: the browser's arrow is gone.
// 2. It draws a chevron in its place: a background image whose right edge is
//    MIN_INSET or more inside the right border, or (the compact token
//    choice in a style row) a chevron element in its wrapper, drawn inside
//    the select's own box.
// 3. Its text never runs under the chevron: its padding at the end is at
//    least the inset plus the chevron's width, or, with a chevron element,
//    reaches the chevron's start; a select that shows no text (transparent,
//    as the token choice is) has none to run under it.
// 4. The background chevron is 3:1 or more against the field (WCAG 1.4.11),
//    so the dark scheme has its own chevron and not the light one.

const MIN_INSET = 6;
const CHEVRON_CONTRAST = 3;
const WIDTHS = [1440, 720, 520];

/** The broken rules of every visible select, and which selects were seen. */
function audit(limits: { minInset: number; contrast: number }): {
  seen: string[];
  problems: string[];
} {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext("2d", { willReadFrequently: true })!;
  const rgba = (css: string): number[] => {
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = css;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const luminance = (color: number[]) => {
    const [r, g, b] = color.slice(0, 3).map((value) => {
      const c = value / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number[], b: number[]) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };
  const seen: string[] = [];
  const problems: string[] = [];
  for (const select of document.querySelectorAll("select")) {
    const box = select.getBoundingClientRect();
    if (
      box.width === 0 ||
      box.height === 0 ||
      !select.checkVisibility({ visibilityProperty: true })
    )
      continue;
    const name =
      select.dataset.testid ?? select.dataset.part ?? select.id ?? "select";
    seen.push(name);
    const style = getComputedStyle(select);
    const padding = parseFloat(style.paddingInlineEnd);
    if (style.appearance !== "none") {
      problems.push(`${name}: appearance is ${style.appearance}, not none`);
    }
    if (style.backgroundImage !== "none") {
      // "right 8px" computes to calc(100% - 8px).
      const x = /^calc\(100% - ([\d.]+)px\)$/.exec(style.backgroundPositionX);
      const size = parseFloat(style.backgroundSize);
      if (!x || Number.isNaN(size)) {
        problems.push(
          `${name}: cannot place its chevron (${style.backgroundPositionX}, ${style.backgroundSize})`,
        );
        continue;
      }
      const inset = Number(x[1]);
      if (inset < limits.minInset) {
        problems.push(
          `${name}: chevron ${inset}px from the right border, under ${limits.minInset}px`,
        );
      }
      if (padding < inset + size) {
        problems.push(
          `${name}: text runs under the chevron (padding ${padding}px, chevron ${size}px at ${inset}px)`,
        );
      }
      if (box.width < padding + parseFloat(style.paddingInlineStart) + size) {
        problems.push(`${name}: ${box.width}px wide, no room for its text`);
      }
      const stroke = /stroke='%23([0-9a-f]{6})'/i.exec(style.backgroundImage);
      const contrast = stroke
        ? ratio(rgba(`#${stroke[1]}`), rgba(style.backgroundColor))
        : 0;
      if (contrast < limits.contrast) {
        problems.push(
          `${name}: chevron ${contrast.toFixed(2)}:1 against the field, under ${limits.contrast}:1`,
        );
      }
      continue;
    }
    // No background chevron: a chevron element in the select's wrapper.
    const chevron = select.parentElement!.querySelector("svg");
    const at = chevron?.getBoundingClientRect();
    if (!chevron || !at || at.width === 0 || !chevron.checkVisibility()) {
      problems.push(`${name}: no background image and no chevron element`);
      continue;
    }
    if (at.left < box.left || at.right > box.right - 1) {
      problems.push(`${name}: its chevron element is outside its box`);
    }
    const showsText = rgba(style.color)[3] > 0;
    if (showsText && padding < box.right - at.left) {
      problems.push(`${name}: text runs under its chevron element`);
    }
  }
  return { seen, problems };
}

/** Audit at every width, the inspector open when `panel` says so. */
async function sweep(
  page: Page,
  state: string,
  expected: string[],
  panel: boolean,
): Promise<string[]> {
  const found: string[] = [];
  const toggle = page.getByTestId("studio-canvas-panel");
  const switcher = page.getByTestId("studio-canvas-frames");
  const more = page.getByTestId("studio-canvas-more");
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    // The resize event has run once the layout is the new one.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(done)),
    );
    if (panel && (await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click();
    }
    // The frame switcher moves into the More menu when the toolbar is full.
    const inMenu = !(await switcher.isVisible());
    if (inMenu) await more.click();
    await expect(switcher).toBeVisible();
    const { seen, problems } = await page.evaluate(audit, {
      minInset: MIN_INSET,
      contrast: CHEVRON_CONTRAST,
    });
    for (const name of expected) {
      if (!seen.includes(name)) {
        found.push(`${state} ${width}: ${name} is not shown (${seen})`);
      }
    }
    for (const problem of problems) found.push(`${state} ${width}: ${problem}`);
    if (inMenu) await page.keyboard.press("Escape");
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  await page.getByTestId("studio-canvas-fit").click();
  return found;
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`${colorScheme}: every select draws a chevron inside its padding, at 1440, 720 and 520`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const home = page
      .getByTestId("studio-frame")
      .filter({ hasText: "index.html" })
      .frameLocator("iframe");
    await expect(home.getByTestId("book-card")).toHaveCount(2);
    const found: string[] = [];
    found.push(...(await sweep(page, "idle", ["studio-canvas-frames"], false)));

    // A component: its variant select and the "Add a component" select.
    await home.getByText("Ada Okafor").click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<book-card>",
    );
    found.push(
      ...(await sweep(
        page,
        "component",
        [
          "studio-canvas-frames",
          "studio-inspector-variant",
          "studio-inspector-insert-name",
        ],
        true,
      )),
    );

    // An element inside a component: style rows, each with the compact
    // token choice and its chevron element.
    await home.getByText("Grace Lin").dblclick();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<p>",
    );
    await expect(page.getByTestId("studio-inspector-color")).toBeVisible();
    found.push(
      ...(await sweep(
        page,
        "element in a component",
        [
          "studio-canvas-frames",
          "studio-inspector-add-style",
          "studio-inspector-color-token",
        ],
        true,
      )),
    );

    console.log(`${colorScheme}: ${found.length} broken\n${found.join("\n")}`);
    expect(found).toEqual([]);
  });
}
