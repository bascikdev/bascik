import { test, expect, type Page } from "@playwright/test";

// Guards for the rules on /how-to/surfaces-spacing-motion that this docs site follows itself.

function relativeLuminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.background = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, token);
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: raised surfaces are lighter than the canvas`, async ({
    page,
  }) => {
    await page.goto("/components");
    await page.evaluate(
      (t) => (document.documentElement.dataset.theme = t),
      theme,
    );
    const canvas = relativeLuminance(await tokenColor(page, "--bg"));
    const surface = relativeLuminance(await tokenColor(page, "--surface"));
    const elevated = relativeLuminance(await tokenColor(page, "--elevated"));
    expect(surface).toBeGreaterThan(canvas);
    expect(elevated).toBeGreaterThan(surface);
  });

  test(`${theme}: the hover fill shows on the canvas and on every raised surface`, async ({
    page,
  }) => {
    await page.goto("/components");
    await page.evaluate(
      (t) => (document.documentElement.dataset.theme = t),
      theme,
    );
    for (const under of ["--bg", "--surface", "--elevated"]) {
      // The fill as it is drawn: --hover painted over the surface it lands on.
      const [plain, hovered] = await page.evaluate((name) => {
        const base = document.createElement("div");
        base.style.background = `var(${name})`;
        const fill = document.createElement("div");
        fill.style.cssText =
          "background: var(--hover); width: 4px; height: 4px";
        base.append(fill);
        document.body.append(base);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const context = canvas.getContext("2d")!;
        const paint = (color: string) => {
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
        };
        paint(getComputedStyle(base).backgroundColor);
        const plainPixel = [...context.getImageData(0, 0, 1, 1).data];
        paint(getComputedStyle(fill).backgroundColor);
        const hoveredPixel = [...context.getImageData(0, 0, 1, 1).data];
        base.remove();
        return [plainPixel, hoveredPixel].map(
          ([r, g, b]) => `rgb(${r}, ${g}, ${b})`,
        );
      }, under);
      const [light, dark] = [
        relativeLuminance(plain),
        relativeLuminance(hovered),
      ].sort((a, b) => b - a);
      const ratio = (light + 0.05) / (dark + 0.05);
      expect(ratio, `hover over ${under}`).toBeGreaterThanOrEqual(1.08);
    }
  });
}

for (const path of ["/components", "/how-to/surfaces-spacing-motion"]) {
  test(`${path} has no horizontal scroll from 360 to 7680 pixels wide`, async ({
    page,
  }) => {
    await page.goto(path);
    for (const width of [360, 768, 1024, 1440, 1920, 2560, 3840, 5120, 7680]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      expect(overflow, `at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

// The width of var(--measure) in pixels, read from the page so the test follows the token.
function measureWidth(page: Page): Promise<number> {
  return page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.width = "var(--measure)";
    document.getElementById("main-content")!.append(probe);
    const px = probe.getBoundingClientRect().width;
    probe.remove();
    return px;
  });
}

test("prose stops at the reading measure, while the section label, steps and images keep their own styles", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/getting-started");
  const measure = await measureWidth(page);
  const prose = page.locator("#main-content > p:not([class])").first();
  expect((await prose.boundingBox())!.width).toBeLessThanOrEqual(measure + 1);

  // The section label is a direct child paragraph too, and keeps its accent color.
  const label = page.locator("#main-content > p.section-label");
  const accent = await tokenColor(page, "--accent-fg");
  await expect(label).toHaveCSS("color", accent);

  // A code block inside the styled steps list is shown, inside the column.
  const stepCode = page
    .locator(
      "#main-content > ol.steps code-block, #main-content > ol.steps [data-testid]",
    )
    .first();
  const stepsWidth = (await page
    .locator("#main-content > ol.steps")
    .first()
    .boundingBox())!.width;
  expect(stepsWidth).toBeLessThanOrEqual(measure + 1);
  await expect(stepCode).toBeVisible();
});

// Like Cloudflare's docs: the article is one column, as wide as its text, centered between the sidebar and "On this
// page". Code blocks, tables and demos end where the text ends instead of running on toward the table of contents.
test("every block in the article stops where the text stops, and the article is centered between the rails", async ({
  page,
}) => {
  for (const path of ["/getting-started", "/components", "/configuration"]) {
    for (const width of [1280, 1440, 1920, 2560, 3840]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      const measure = await measureWidth(page);
      const layout = await page.evaluate(() => {
        const main = document.getElementById("main-content")!;
        const style = getComputedStyle(main);
        const box = main.getBoundingClientRect();
        const textLeft = box.left + parseFloat(style.paddingLeft);
        const textRight = box.right - parseFloat(style.paddingRight);
        const blocks = [
          ...main.querySelectorAll(
            ":scope > *, pre, table, code-block, component-demo, .callout, img",
          ),
        ]
          .map((element) => ({
            name: `${element.tagName.toLowerCase()}.${element.className}`,
            box: element.getBoundingClientRect(),
          }))
          .filter(({ box }) => box.width > 0);
        const sidebar = document
          .querySelector("[data-testid=docs-sidebar]")!
          .getBoundingClientRect();
        const toc = document
          .querySelector("[data-testid=docs-toc]")!
          .getBoundingClientRect();
        return {
          textLeft,
          textRight,
          railsMiddle: (sidebar.right + toc.left) / 2,
          overruns: blocks
            .filter(
              ({ box }) => box.left < textLeft - 1 || box.right > textRight + 1,
            )
            .map(
              ({ name, box }) =>
                `${name} ${Math.round(box.left)}..${Math.round(box.right)}`,
            ),
        };
      });
      const where = `${path} at ${width}`;
      expect(layout.overruns, where).toEqual([]);
      expect(layout.textRight - layout.textLeft, where).toBeLessThanOrEqual(
        measure + 1,
      );
      expect(
        Math.abs((layout.textLeft + layout.textRight) / 2 - layout.railsMiddle),
        where,
      ).toBeLessThan(2);
    }
  }
});

test("the output info note opens from the keyboard and closes to nothing", async ({
  page,
}) => {
  await page.goto("/components");
  const demo = page.getByTestId("component-demo").first();
  await demo.getByTestId("demo-tab-output").click();
  const toggle = demo.getByTestId("demo-info-toggle");
  const notice = demo.getByTestId("demo-info-notice");
  await expect(notice).toBeHidden();
  expect((await notice.boundingBox())?.height ?? 0).toBe(0);

  await toggle.focus();
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Space");
  await expect(toggle).toBeChecked();
  await expect(notice).toBeVisible();
  await expect
    .poll(async () => (await notice.boundingBox())!.height)
    .toBeGreaterThan(20);

  await page.keyboard.press("Space");
  await expect(toggle).not.toBeChecked();
  await expect(notice).toBeHidden();
  await expect
    .poll(async () => (await notice.boundingBox())?.height ?? 0)
    .toBe(0);
});

test("the phone menu covers the screen down to its bottom edge and takes no clicks once closed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/components");
  const toggle = page.getByTestId("docs-nav-menu-toggle");
  const menu = page.getByTestId("docs-nav-menu");
  await toggle.click();
  await expect(menu).toBeVisible();
  await expect
    .poll(async () => {
      const box = (await menu.boundingBox())!;
      return Math.round(box.y + box.height);
    })
    .toBe(800);
  await expect(menu).toHaveCSS("pointer-events", "auto");
  await toggle.click();
  await expect(menu).toHaveCSS("pointer-events", "none");
  await expect(menu).toBeHidden();
});

test("the open and close demo slides its panel open and closes it to nothing", async ({
  page,
}) => {
  await page.goto("/how-to/surfaces-spacing-motion");
  const toggle = page.getByTestId("open-close-panel-toggle");
  const panel = page.getByTestId("open-close-panel-panel");
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  expect((await panel.boundingBox())?.height ?? 0).toBe(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveText("Hide details");
  await expect(panel).toBeVisible();
  await expect
    .poll(async () => (await panel.boundingBox())!.height)
    .toBeGreaterThan(40);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  await expect
    .poll(async () => (await panel.boundingBox())?.height ?? 0)
    .toBe(0);
});

test("at 360 pixels a demo's file path ends in an ellipsis inside its header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/how-to/surfaces-spacing-motion");
  const demo = page.getByTestId("component-demo").first();
  const path = demo.getByTestId("demo-file");
  await path.scrollIntoViewIfNeeded();
  await expect(path).toHaveCSS("text-overflow", "ellipsis");
  await expect(path).toHaveCSS("overflow", "hidden");
  const pathBox = (await path.boundingBox())!;
  const demoBox = (await demo.boundingBox())!;
  expect(pathBox.x + pathBox.width).toBeLessThanOrEqual(
    demoBox.x + demoBox.width,
  );
});

test("the sidebar, the content and the table of contents start on one line", async ({
  page,
}) => {
  for (const width of [1024, 1440, 1920, 3840]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/getting-started");
    const label = (await page
      .locator("#main-content > p.section-label")
      .boundingBox())!;
    const heading = (await page
      .getByTestId("docs-sidebar-heading")
      .first()
      .boundingBox())!;
    expect(Math.abs(heading.y - label.y), `sidebar at ${width}`).toBeLessThan(
      1,
    );
    const tocTitle = page.getByTestId("docs-toc-title");
    if (await tocTitle.isVisible()) {
      const toc = (await tocTitle.boundingBox())!;
      expect(Math.abs(toc.y - label.y), `toc at ${width}`).toBeLessThan(1);
    }
  }
});

test("the sidebar's section headings take the color of the page's section label", async ({
  page,
}) => {
  await page.goto("/getting-started");
  for (const theme of ["dark", "light"]) {
    await page
      .locator("html")
      .evaluate((root, value) => root.setAttribute("data-theme", value), theme);
    const label = await page
      .locator("#main-content > p.section-label")
      .evaluate((element) => getComputedStyle(element).color);
    const headings = await page
      .getByTestId("docs-sidebar-heading")
      .evaluateAll((elements) =>
        elements.map((element) => getComputedStyle(element).color),
      );
    expect(headings.length, theme).toBeGreaterThan(1);
    for (const color of headings) expect(color, theme).toBe(label);
  }
});

test("the docs run full width up to 1920px, then center, with the rails at the layout's edges", async ({
  page,
}) => {
  for (const width of [1440, 1920, 3840]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/getting-started");
    const layout = Math.min(width, 1920);
    const left = (width - layout) / 2;
    const logo = (await page
      .getByTestId("docs-nav")
      .locator("a")
      .first()
      .boundingBox())!;
    const sidebar = (await page.getByTestId("docs-sidebar").boundingBox())!;
    const toc = (await page.getByTestId("docs-toc").boundingBox())!;
    // The logo and the sidebar start one gutter in from the layout's left edge, and the table of contents ends one
    // gutter in from its right edge.
    expect(Math.abs(logo.x - (left + 24)), `logo at ${width}`).toBeLessThan(2);
    expect(
      Math.abs(sidebar.x - (left + 24)),
      `sidebar at ${width}`,
    ).toBeLessThan(2);
    expect(
      Math.abs(toc.x + toc.width - (left + layout - 24)),
      `toc at ${width}`,
    ).toBeLessThan(2);
  }
});

test("the home page's logo, hero and section headings share one left edge", async ({
  page,
}) => {
  for (const width of [390, 1024, 1440, 1920, 3840]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const logo = (await page
      .getByTestId("docs-nav")
      .locator("a")
      .first()
      .boundingBox())!;
    const title = (await page.locator(".hero-title").boundingBox())!;
    const heading = (await page
      .locator(".home-section .section-heading")
      .first()
      .boundingBox())!;
    expect(Math.abs(title.x - logo.x), `hero at ${width}`).toBeLessThan(2);
    expect(Math.abs(heading.x - logo.x), `section at ${width}`).toBeLessThan(2);
  }
});

test("the hero's three actions never stack one per row", async ({ page }) => {
  for (const width of [360, 390, 479, 480, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const tops = await page
      .locator(".hero-actions .btn")
      .evaluateAll((buttons) =>
        buttons.map((b) => Math.round(b.getBoundingClientRect().top)),
      );
    expect(new Set(tops).size, `rows at ${width}`).toBeLessThanOrEqual(2);
    // The two ghost links share a row.
    expect(Math.abs(tops[1] - tops[2]), `ghosts at ${width}`).toBeLessThan(2);
  }
});

test("inline code moves to the next line whole instead of splitting at a hyphen", async ({
  page,
}) => {
  for (const path of ["/getting-started", "/components", "/scoped-styles"]) {
    for (const width of [360, 390, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      const split = await page.evaluate(() => {
        return [...document.querySelectorAll("#main-content :not(pre) > code")]
          .filter((code) => !code.closest("table"))
          .filter((code) => {
            // The line the code sits on: its paragraph or list item, inside its padding.
            const block = code.closest("p, li, dd, h2, h3, h4")!;
            const style = getComputedStyle(block);
            const column =
              block.clientWidth -
              parseFloat(style.paddingLeft) -
              parseFloat(style.paddingRight);
            // How wide the code is on one line; one that fits its line but spans two lines was split inside.
            const probe = code.cloneNode(true) as HTMLElement;
            probe.style.cssText =
              "position:absolute;visibility:hidden;white-space:nowrap;max-width:none";
            code.parentElement!.append(probe);
            const oneLine = probe.getBoundingClientRect().width;
            probe.remove();
            const lineHeight = parseFloat(getComputedStyle(code).lineHeight);
            return (
              oneLine <= column &&
              code.getBoundingClientRect().height > lineHeight * 1.6
            );
          })
          .map((code) => code.textContent);
      });
      expect(split, `${path} at ${width}`).toEqual([]);
    }
  }
});

test("callouts stop at the reading measure, like the prose around them", async ({
  page,
}) => {
  for (const width of [1440, 5120]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/components");
    const measure = await measureWidth(page);
    const widths = await page
      .locator("#main-content > .callout")
      .evaluateAll((callouts) =>
        callouts.map((callout) => callout.getBoundingClientRect().width),
      );
    expect(widths.length).toBeGreaterThan(0);
    for (const calloutWidth of widths)
      expect(calloutWidth, `at ${width}`).toBeLessThanOrEqual(measure + 1);
  }
});
