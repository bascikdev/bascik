import { expect, test, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { addReviewPages, lineOf, removeReviewPages } from "./review-fixture.ts";

// Review in the real studio: the canvas's Review action, the inspector's
// findings, and the review_page tool over MCP, on a page broken on purpose
// and on a clean one.

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const BROKEN = "src/pages/review-broken.html";
const ACTIONS = "src/components/review-actions/review-actions.html";

test.beforeAll(() => addReviewPages(PROJECT));
test.afterAll(() => removeReviewPages(PROJECT));

const frameOf = (page: Page, name: string) =>
  page.getByTestId("studio-frame").filter({
    has: page.getByTestId("studio-frame-title").filter({ hasText: name }),
  });

/** Select a page's frame and run Review on it; the review's JSON. */
async function review(page: Page, name: string) {
  await page.goto("/");
  const title = frameOf(page, name).getByTestId("studio-frame-title");
  await expect(title).toBeVisible({ timeout: 15_000 });
  // The frame's page has to be built before it can be reviewed.
  await expect(
    frameOf(page, name)
      .frameLocator("iframe")
      .getByRole("heading", { level: 1 }),
  ).toBeVisible({ timeout: 15_000 });
  await title.click();
  const answered = page.waitForResponse(
    (response) => response.url().endsWith("/api/review"),
    { timeout: 60_000 },
  );
  await page.getByTestId("studio-canvas-review").click();
  await expect(page.getByTestId("studio-review-summary")).toHaveText(
    `Reviewing ${name} at every width…`,
  );
  const response = await answered;
  expect(response.status()).toBe(200);
  return response.json();
}

test("Review finds exactly what is broken, at the widths it is broken, at its file and line", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const result = await review(page, "review-broken.html");
  // The one breakpoint is the component's @media (min-width: 600px).
  expect(result.widths.map((each: { width: number }) => each.width)).toEqual([
    360, 390, 480, 599, 600, 601, 768, 1260, 1440, 1920,
  ]);
  expect(
    result.widths.find((each: { width: number }) => each.width === 599).why,
  ).toEqual(["B - 1 of @media (min-width: 600px)"]);
  const at = (file: string, text: string) =>
    expect.stringMatching(new RegExp(`^${file}:${lineOf(file, text)}:\\d+$`));
  expect(
    result.findings.map(
      (each: {
        rule: string;
        widths: string;
        at: string | null;
        usedAt: string | null;
      }) => ({
        rule: each.rule,
        widths: each.widths,
        at: each.at,
        usedAt: each.usedAt,
      }),
    ),
  ).toEqual([
    { rule: "page-overflow", widths: "360–480", at: null, usedAt: null },
    {
      rule: "past-viewport",
      widths: "360–480",
      at: at(BROKEN, 'class="wide"'),
      usedAt: null,
    },
    {
      rule: "wrapped-row",
      widths: "360–390",
      at: at(ACTIONS, "<menu"),
      usedAt: at(BROKEN, "<review-actions"),
    },
    {
      rule: "contrast",
      widths: "360–1920",
      at: at(BROKEN, 'class="faint"'),
      usedAt: null,
    },
    {
      rule: "image-alt",
      widths: "360–1920",
      at: at(BROKEN, "<img"),
      usedAt: null,
    },
  ]);
  expect(result.findings.map((each: { fact: string }) => each.fact)).toEqual([
    "the page is 500px wide in a 360px window at 360px",
    "<div> is 500px wide and ends 140px past the right edge of a 360px window at 360px",
    "3 items in a 360px row sit on 2 lines (2 + 1), the last control alone on its line at 360px",
    "<p> “Ada Okafor, Practical Type Systems” is #aaaaaa on #ffffff: 2.32:1, needs 4.5:1 (16px, weight 400) at 360px",
    "<img> has no alt attribute at 360px",
  ]);
  expect(result.summary).toBe("5 findings at 10 widths.");

  // The inspector lists them, with the summary line.
  await expect(page.getByTestId("studio-review-title")).toHaveText(
    "Review of review-broken.html",
  );
  await expect(page.getByTestId("studio-review-summary")).toHaveText(
    "5 findings at 10 widths.",
  );
  const findings = page.getByTestId("studio-review-finding");
  await expect(findings).toHaveCount(5);
  await expect(findings.nth(2)).toContainText(
    "A row of controls wrapped onto more than one line.",
  );
  await expect(findings.nth(2)).toContainText(
    `at 360–390 px · ${ACTIONS}:${lineOf(ACTIONS, "<menu")} · used at ${BROKEN}:${lineOf(BROKEN, "<review-actions")}`,
  );
  // The page as a whole has no element to select: text, not a button.
  await expect(
    page.getByRole("button", { name: /The page scrolls sideways/ }),
  ).toHaveCount(0);

  // Choosing a finding selects its element in the frame.
  await page
    .getByRole("button", { name: /Text contrast is below WCAG AA/ })
    .click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<p>");
  await expect(page.getByTestId("studio-inspector-where")).toHaveText(
    `${BROKEN}, line ${lineOf(BROKEN, 'class="faint"')}`,
  );

  // Screenshots at a phone, a middle and a desktop width, in the project.
  expect(result.screenshots.map((each: { path: string }) => each.path)).toEqual(
    [
      ".bascik/studio/review/review-broken/390.png",
      ".bascik/studio/review/review-broken/768.png",
      ".bascik/studio/review/review-broken/1440.png",
    ],
  );
  for (const shot of result.screenshots) {
    expect(existsSync(join(PROJECT, shot.path))).toBe(true);
  }
});

test("a clean page has no findings, and says what was checked and what was not", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const result = await review(page, "review-clean.html");
  expect(result.findings).toEqual([]);
  expect(result.summary).toBe(
    "No findings at 6 widths for the 10 rules checked.",
  );
  expect(result.checked.map((each: { rule: string }) => each.rule)).toEqual([
    "page-overflow",
    "past-viewport",
    "text-clipped",
    "text-overflow",
    "overlap",
    "wrapped-row",
    "contrast",
    "input-name",
    "image-alt",
    "target-size",
  ]);
  expect(result.notChecked.length).toBeGreaterThan(0);
  await expect(page.getByTestId("studio-review-summary")).toHaveText(
    "No findings at 6 widths for the 10 rules checked.",
  );
  await expect(page.getByTestId("studio-review-finding")).toHaveCount(0);
  await page.getByTestId("studio-review-lists").locator("summary").click();
  await expect(
    page.getByTestId("studio-review-checked").locator("li"),
  ).toHaveCount(10);
  await expect(page.getByTestId("studio-review-hide")).toBeVisible();
  await page.getByTestId("studio-review-hide").click();
  await expect(page.getByTestId("studio-review")).toBeHidden();
});

test("review_page over MCP answers with the findings and three screenshots as images", async () => {
  test.setTimeout(90_000);
  const server = spawn(
    process.execPath,
    [join(import.meta.dirname, "..", "src", "cli.ts"), "mcp", PROJECT],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  let written = "";
  server.stdout.on("data", (chunk: Buffer) => (written += chunk.toString()));
  server.stdin.end(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "review_page",
        arguments: { page: "review-broken.html" },
      },
    }) + "\n",
  );
  await new Promise((resolve) => server.once("exit", resolve));
  const reply = JSON.parse(written);
  expect(reply.result.isError).toBe(false);
  const [text, ...images] = reply.result.content;
  expect(JSON.parse(text.text).summary).toBe("5 findings at 10 widths.");
  expect(images).toHaveLength(3);
  for (const image of images) {
    expect(image.type).toBe("image");
    expect(image.mimeType).toBe("image/png");
    // A PNG's signature, base64.
    expect(image.data.startsWith("iVBORw0KGgo")).toBe(true);
  }
});
