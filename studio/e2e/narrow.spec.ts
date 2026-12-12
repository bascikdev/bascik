import { expect, test, type Page } from "@playwright/test";

// The studio's main use is a narrow window beside the person's agent, so
// the canvas gets the room there (studio-canvas/narrow.ts):
// - the inspector is a panel with a button in the toolbar ("Inspector",
//   aria-expanded); in a window under 1024 wide it is closed while nothing
//   is selected, opens when something is, and closes again after; from 1024
//   up it is open until the person closes it, and that is remembered;
// - "fit" under 1024 shows one frame's width at 50% or more, and the frame
//   switcher jumps between frames or back to all of them;
// - under 1024, a page with no phone frame is offered "+ Phone".

const frameOf = (page: Page, name: string) =>
  page.getByTestId("studio-frame").filter({
    has: page.getByTestId("studio-frame-title").filter({ hasText: name }),
  });

const zoom = async (page: Page) =>
  Number(
    (await page.getByTestId("studio-canvas-fit").textContent())!.replace(
      "%",
      "",
    ),
  );

/** True when at least half of the frame's page is inside the canvas. */
async function mostlyInCanvas(page: Page, name: string): Promise<boolean> {
  const frame = await frameOf(page, name).locator("iframe").boundingBox();
  const canvas = await page.getByTestId("studio-canvas").boundingBox();
  if (!frame || !canvas) return false;
  const across =
    Math.min(frame.x + frame.width, canvas.x + canvas.width) -
    Math.max(frame.x, canvas.x);
  const down =
    Math.min(frame.y + frame.height, canvas.y + canvas.height) -
    Math.max(frame.y, canvas.y);
  return (
    Math.max(0, across) * Math.max(0, down) >= 0.5 * frame.width * frame.height
  );
}

/** Choose in the frame switcher, from the More menu when it is there. */
async function showFrame(page: Page, label: string): Promise<void> {
  const switcher = page.getByTestId("studio-canvas-frames");
  if (!(await switcher.isVisible())) {
    await page.getByTestId("studio-canvas-more").click();
  }
  await switcher.selectOption({ label });
}

test("in a narrow window the inspector starts closed, opens for a selection and closes after it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 800 });
  await page.goto("/");
  const toggle = page.getByTestId("studio-canvas-panel");
  const panel = page.locator("aside");
  await expect(toggle).toHaveAccessibleName("Inspector");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  await expect(page.getByTestId("studio-canvas")).toHaveJSProperty(
    "clientWidth",
    720,
  );

  const index = frameOf(page, "index.html").frameLocator("iframe");
  await index.getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  // A sheet under the canvas, 40% of the window's height.
  const sheet = (await panel.boundingBox())!;
  expect(sheet.y).toBeGreaterThanOrEqual(800 * 0.6 - 1);
  expect(sheet.height).toBeLessThanOrEqual(800 * 0.4 + 1);

  // A press on the canvas's background clears the selection: the panel the
  // selection opened closes.
  await page.mouse.click(6, 200);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();

  // Opened by the person, it stays open with nothing selected, for this
  // visit; a narrow window starts closed again.
  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("studio-inspector-empty")).toBeVisible();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});

test("beside the canvas the inspector is open until closed, and that is remembered", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const toggle = page.getByTestId("studio-canvas-panel");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("aside")).toBeVisible();
  await toggle.click();
  await expect(page.locator("aside")).toBeHidden();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("aside")).toBeHidden();
  // Narrower than 1024 and back, with nothing selected: each layout's own
  // resting state.
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});

test("fit in a narrow window shows one frame's width, never under 50%, and the switcher jumps between frames", async ({
  page,
}) => {
  await page.setViewportSize({ width: 520, height: 800 });
  await page.goto("/");
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
  await page.getByTestId("studio-canvas-fit").click();
  // A 1280 frame in 520: 50%, its left edge 16px in, the rest by panning.
  expect(await zoom(page)).toBe(50);
  const box = (await frameOf(page, "index.html").boundingBox())!;
  expect(Math.round(box.x)).toBe(16);
  expect(await mostlyInCanvas(page, "about.html")).toBe(false);

  await showFrame(page, "about.html · 1280");
  await expect.poll(() => mostlyInCanvas(page, "about.html")).toBe(true);
  await expect(
    frameOf(page, "about.html").getByTestId("studio-frame-title"),
  ).toHaveAccessibleName("about.html · 1280 × 800");
  expect(await zoom(page)).toBe(50);

  await showFrame(page, "All frames");
  expect(await zoom(page)).toBeLessThan(50);
});

test("a narrow window offers + Phone for a page with no phone frame, and the phone frame fills the canvas", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
  const offer = page.getByTestId("studio-canvas-offer");
  await expect(offer).toBeHidden();

  await page.setViewportSize({ width: 640, height: 800 });
  await expect(offer).toBeVisible();
  await expect(page.getByTestId("studio-canvas-offer-text")).toHaveText(
    "index.html on a phone:",
  );
  let added: string | undefined;
  try {
    await page.getByTestId("studio-canvas-offer-phone").click();
    const phone = page.getByTestId("studio-frame").filter({
      has: page.getByRole("button", { name: "index.html · 375 × 812" }),
    });
    await expect(phone).toHaveCount(1);
    added = (await phone.getAttribute("data-frame"))!;
    await expect(phone).toHaveClass(/selected/);
    await expect(
      phone.frameLocator("iframe").getByRole("heading", { level: 1 }),
    ).toHaveText("Corner Bookshop");
    // 375 fits 640 whole: 100%, never enlarged.
    expect(await zoom(page)).toBe(100);
    await expect(offer).toBeHidden();
  } finally {
    if (added) await page.request.delete("/api/frame", { data: { id: added } });
  }
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
});
