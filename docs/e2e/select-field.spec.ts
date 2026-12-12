// The select-field example component, measured in a browser on the starter site's test page (starter-site.ts), where
// it reads the starter site's real tokens. The defect this guards against: a styled <select> that keeps the browser's
// arrow, which ignores padding and sits against the right border.
import { test, expect, type Locator } from "@playwright/test";
import { serveStarterSite, type StarterSite } from "./starter-site.ts";

/** The chevron sits at least this far inside the right border, in CSS px. */
const MIN_INSET = 8;
/** WCAG 2.2 AA: 4.5:1 for text (1.4.3), 3:1 for a control's edge and its glyphs (1.4.11). */
const TEXT_CONTRAST = 4.5;
const EDGE_CONTRAST = 3;
/** The label's bottom edge is at most this far above the select. */
const LABEL_GAP = 8;
/** WCAG 2.5.5's target size, which the component meets at every width. */
const TARGET = 44;

interface Measured {
  appearance: string;
  backgroundImage: string;
  /** From the chevron's right edge to the inside of the right border. */
  chevronInset: number;
  chevronSize: number;
  paddingInlineEnd: number;
  /** How far the select's right edge is past its container's; 0 or less when it fits. */
  pastContainer: number;
  /** How far the page scrolls sideways. */
  pageOverflow: number;
  /** From the label's bottom edge to the select's top edge. */
  labelGap: number;
  /** From the label's left edge to the select's left edge. */
  labelOffset: number;
  height: number;
  textOverflow: string;
  textContrast: number;
  borderContrast: number;
  chevronContrast: number;
  fill: string;
  cursor: string;
  outline: string;
}

/** Runs in the page: everything the rules below need from one select. */
function measure(select: HTMLSelectElement): Measured {
  // Colors are read through a canvas, so light-dark() and color-mix() values become sRGB.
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
  const over = (top: number[], under: number[]) => [
    ...[0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])),
    1,
  ];
  const luminance = (color: number[]) => {
    const [r, g, b] = color.slice(0, 3).map((value) => {
      const c = value / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: number[], b: number[]) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };
  /** The solid color behind an element: its ancestors' fills over the white of a bare page. */
  const behind = (element: Element): number[] => {
    const layers: number[][] = [];
    for (let at = element.parentElement; at; at = at.parentElement) {
      const color = rgba(getComputedStyle(at).backgroundColor);
      if (color[3] > 0) layers.push(color);
      if (color[3] === 1) break;
    }
    return layers.reduceRight(
      (under, layer) => over(layer, under),
      [255, 255, 255, 1],
    );
  };

  const style = getComputedStyle(select);
  const box = select.getBoundingClientRect();
  const px = (value: string) => parseFloat(value);
  const paddingBox =
    box.width - px(style.borderLeftWidth) - px(style.borderRightWidth);
  const chevronSize = px(style.backgroundSize);
  // "right 12px" computes to calc(100% - 12px); a length or a percentage counts from the left.
  const x = style.backgroundPositionX;
  const fromRight = /^calc\(100% - ([\d.]+)px\)$/.exec(x);
  const percent = /^([\d.]+)%$/.exec(x);
  const length = /^([\d.]+)px$/.exec(x);
  let chevronInset: number;
  if (fromRight) chevronInset = Number(fromRight[1]);
  else if (percent)
    chevronInset = (1 - Number(percent[1]) / 100) * (paddingBox - chevronSize);
  else if (length) chevronInset = paddingBox - Number(length[1]) - chevronSize;
  else throw new Error(`Cannot read background-position-x: ${x}`);

  const under = behind(select);
  const fill = over(rgba(style.backgroundColor), under);
  // The chevron's stroke is written into its data URI as %23rrggbb.
  const stroke = /stroke='%23([0-9a-f]{6})'/i.exec(style.backgroundImage);
  const label = select.labels[0].getBoundingClientRect();
  const container = select
    .closest('[data-testid="select-field"]')!
    .parentElement!.getBoundingClientRect();
  const root = document.documentElement;
  return {
    appearance: style.appearance,
    backgroundImage: style.backgroundImage,
    chevronInset,
    chevronSize,
    paddingInlineEnd: px(style.paddingInlineEnd),
    pastContainer: box.right - container.right,
    pageOverflow: root.scrollWidth - root.clientWidth,
    labelGap: box.top - label.bottom,
    labelOffset: Math.abs(box.left - label.left),
    height: box.height,
    textOverflow: style.textOverflow,
    textContrast: contrast(over(rgba(style.color), fill), fill),
    borderContrast: contrast(over(rgba(style.borderTopColor), under), under),
    chevronContrast: stroke ? contrast(rgba(`#${stroke[1]}`), fill) : 0,
    fill: fill.slice(0, 3).map(Math.round).join(","),
    cursor: style.cursor,
    outline: `${style.outlineStyle} ${style.outlineWidth}`,
  };
}

/** The rules every select-field holds to, at any width and in either theme. */
function expectPaddedChevron(measured: Measured, where: string): void {
  expect(measured.appearance, `${where}: appearance`).toBe("none");
  expect(measured.backgroundImage, `${where}: background-image`).toContain(
    "data:image/svg+xml",
  );
  expect(
    measured.chevronInset,
    `${where}: chevron inside the right border`,
  ).toBeGreaterThanOrEqual(MIN_INSET);
  expect(
    measured.paddingInlineEnd,
    `${where}: room for the chevron with its inset on both sides`,
  ).toBeGreaterThanOrEqual(measured.chevronSize + 2 * measured.chevronInset);
  expect(
    measured.pastContainer,
    `${where}: inside its container`,
  ).toBeLessThanOrEqual(0);
  expect(measured.pageOverflow, `${where}: no sideways scroll`).toBe(0);
  expect(measured.textOverflow, `${where}: text-overflow`).toBe("ellipsis");
  expect(
    measured.labelGap,
    `${where}: label above the select`,
  ).toBeGreaterThanOrEqual(0);
  expect(
    measured.labelGap,
    `${where}: label on the select`,
  ).toBeLessThanOrEqual(LABEL_GAP);
  expect(measured.labelOffset, `${where}: label's left edge`).toBeLessThan(1);
  expect(measured.height, `${where}: target height`).toBeGreaterThanOrEqual(
    TARGET,
  );
  expect(
    measured.chevronContrast,
    `${where}: chevron contrast`,
  ).toBeGreaterThanOrEqual(EDGE_CONTRAST);
}

test.describe("select-field example", () => {
  test.describe.configure({ mode: "serial" });

  let site: StarterSite;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    site = await serveStarterSite();
  });

  test.afterAll(async () => {
    await site?.stop();
  });

  const select = (scope: Locator) => scope.getByTestId("select-field-select");

  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [360, 768, 1440]) {
      test(`${colorScheme} at ${width}: the chevron is set in by the padding, a long option is cut, and contrast is AA`, async ({
        page,
      }) => {
        await page.emulateMedia({ colorScheme });
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${site.origin}/example-components`);
        const enabled = select(page.getByTestId("select-a"));
        const where = `${colorScheme} ${width}`;

        const short = await enabled.evaluate(measure);
        expectPaddedChevron(short, where);
        expect(
          short.textContrast,
          `${where}: text contrast`,
        ).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        expect(
          short.borderContrast,
          `${where}: border contrast`,
        ).toBeGreaterThanOrEqual(EDGE_CONTRAST);

        // A 200-character option, chosen, must not widen the select past its container.
        await enabled.evaluate((element: HTMLSelectElement) => {
          element.add(new Option("Middlemarch ".repeat(17).slice(0, 200)));
          element.selectedIndex = element.options.length - 1;
        });
        await expect(enabled.locator("option:checked")).toHaveText(/^.{200}$/);
        expectPaddedChevron(
          await enabled.evaluate(measure),
          `${where}, long option`,
        );

        // The disabled select keeps the chevron and never shares the enabled one's fill.
        const disabled = select(page.getByTestId("select-b"));
        await expect(disabled).toBeDisabled();
        const off = await disabled.evaluate(measure);
        expectPaddedChevron(off, `${where}, disabled`);
        expect(off.fill, `${where}: disabled fill`).not.toBe(short.fill);
        expect(off.cursor, `${where}: disabled cursor`).toBe("not-allowed");
        expect(short.cursor, `${where}: enabled cursor`).toBe("pointer");
      });
    }
  }

  test("the chevron follows a saved theme, not only the system setting", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`${site.origin}/example-components`);
    const enabled = select(page.getByTestId("select-a"));
    const light = await enabled.evaluate(measure);

    await page.evaluate(() =>
      document.documentElement.setAttribute("data-theme", "dark"),
    );
    const savedDark = await enabled.evaluate(measure);
    expect(savedDark.backgroundImage).not.toBe(light.backgroundImage);
    expectPaddedChevron(savedDark, "saved dark on a light system");

    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() =>
      document.documentElement.setAttribute("data-theme", "light"),
    );
    const savedLight = await enabled.evaluate(measure);
    expect(savedLight.backgroundImage).toBe(light.backgroundImage);
    expectPaddedChevron(savedLight, "saved light on a dark system");
  });

  test("each field has its own label, name, and options, and shows a focus ring from the keyboard", async ({
    page,
  }) => {
    await page.goto(`${site.origin}/example-components`);
    const a = page.getByTestId("select-a").getByLabel("Format A");
    const b = page.getByTestId("select-b").getByLabel("Format B");
    await expect(a).toHaveAttribute("name", "format-a");
    await expect(b).toHaveAttribute("name", "format-b");
    await expect(a.locator("option")).toHaveText(["Hardcover", "Paperback"]);
    await expect(b.locator("option")).toHaveText(["Audiobook"]);
    await expect(a).toBeEnabled();

    await a.selectOption("paperback");
    await expect(a).toHaveValue("paperback");
    await expect(b).toHaveValue("audiobook");

    // Tab from the control before it, so the focus comes from the keyboard.
    await a.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(a).toBeFocused();
    expect((await a.evaluate(measure)).outline).toBe("solid 2px");
  });
});
