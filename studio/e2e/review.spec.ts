import { expect, test, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addReviewPages, lineOf, removeReviewPages } from "./review-fixture.ts";
import { choose, openPages } from "./menu.ts";

// Review in the real studio: the canvas's Review action, the inspector's
// findings, and the review_page tool over MCP, on a page broken on purpose
// and on a clean one.

const PROJECT = process.env.STUDIO_E2E_PROJECT!;
const BROKEN = "src/pages/review-broken.html";
const ACTIONS = "src/components/review-actions/review-actions.html";
const WIDE = "src/pages/review-wide.html";

test.beforeAll(() => addReviewPages(PROJECT));
test.afterAll(() => removeReviewPages(PROJECT));

const frameOf = (page: Page, name: string) =>
  page.getByTestId("studio-frame").filter({
    has: page.getByTestId("studio-frame-title").filter({ hasText: name }),
  });

/** Select a page's frame and run Review on it; the review's JSON. */
async function review(page: Page, name: string) {
  // The page this spec writes is opened, as the navigator opens it.
  await openPages(page, name);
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
  await choose(page, "site", "check-widths");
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
    360, 390, 480, 599, 600, 601, 768, 1260, 1440, 1920, 2560, 3840, 5120,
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
      widths: "360–5120",
      at: at(BROKEN, 'class="faint"'),
      usedAt: null,
    },
    {
      rule: "image-alt",
      widths: "360–5120",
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
  expect(result.summary).toBe(
    "5 findings at 13 widths. 5 on this page; no earlier review of this page to compare with.",
  );
  // Every element is in the page or in a component only it uses; the first
  // review of a page has nothing to compare with.
  expect(
    result.findings.map(
      (each: { scope: string; status: string | null }) =>
        `${each.scope}/${each.status}`,
    ),
  ).toEqual(Array(5).fill("this page/null"));
  expect(result.baseline).toBeNull();

  // The inspector lists them, with the summary line.
  await expect(page.getByTestId("studio-review-title")).toHaveText(
    "Review of review-broken.html",
  );
  await expect(page.getByTestId("studio-review-summary")).toHaveText(
    "5 findings at 13 widths. 5 on this page; no earlier review of this page to compare with.",
  );
  const findings = page.getByTestId("studio-review-finding");
  await expect(findings).toHaveCount(5);
  await expect(findings.nth(2)).toContainText(
    "A row of controls wrapped onto more than one line.",
  );
  await expect(
    findings.nth(2).getByTestId("studio-review-finding-labels"),
  ).toHaveText("On this page");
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

test("a file saved while a page is reviewed does not reload the page under the review", async ({
  page,
}) => {
  // pricing-page copilot (fix1): the dev server's live reload reloaded the
  // page mid-review, and the review failed with Playwright's "Execution
  // context was destroyed". The review never opens that connection.
  test.setTimeout(90_000);
  const file = join(PROJECT, BROKEN);
  const original = readFileSync(file, "utf8");
  try {
    const reviewing = page.request.post("/api/review", {
      data: { page: "review-broken.html" },
      timeout: 60_000,
    });
    for (const delay of [300, 600, 900]) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      writeFileSync(file, `${original}\n<!-- saved ${delay} -->\n`);
    }
    const response = await reviewing;
    expect(response.status(), await response.text()).toBe(200);
  } finally {
    writeFileSync(file, original);
  }
});

test("a clean page has no findings, and says what was checked and what was not", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const result = await review(page, "review-clean.html");
  expect(result.findings).toEqual([]);
  expect(result.summary).toBe(
    "No findings at 9 widths for the 16 rules checked. No earlier review of this page to compare with.",
  );
  expect(result.checked.map((each: { rule: string }) => each.rule)).toEqual([
    "page-overflow",
    "past-viewport",
    "text-clipped",
    "text-overflow",
    "overlap",
    "wrapped-row",
    "nav-no-collapse",
    "long-line",
    "edge-content",
    "default-control",
    "select-arrow",
    "theme-switch",
    "contrast",
    "input-name",
    "image-alt",
    "target-size",
  ]);
  expect(result.notChecked.length).toBeGreaterThan(0);
  await expect(page.getByTestId("studio-review-summary")).toHaveText(
    "No findings at 9 widths for the 16 rules checked. No earlier review of this page to compare with.",
  );
  await expect(page.getByTestId("studio-review-finding")).toHaveCount(0);
  await page.getByTestId("studio-review-lists").locator("summary").click();
  await expect(
    page.getByTestId("studio-review-checked").locator("li"),
  ).toHaveCount(16);
  await expect(page.getByTestId("studio-review-hide")).toBeVisible();
  await page.getByTestId("studio-review-hide").click();
  await expect(page.getByTestId("studio-review")).toBeHidden();
});

test("a page with no content cap: found on the very wide screens only, at its file and line", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const result = await review(page, "review-wide.html");
  expect(result.widths.map((each: { width: number }) => each.width)).toEqual([
    360, 390, 768, 1140, 1440, 1920, 2560, 3840, 5120,
  ]);
  const at = (text: string) =>
    expect.stringMatching(new RegExp(`^${WIDE}:${lineOf(WIDE, text)}:\\d+$`));
  expect(
    result.findings.map(
      (each: {
        rule: string;
        widths: string;
        at: string | null;
        scope: string;
      }) => ({
        rule: each.rule,
        widths: each.widths,
        at: each.at,
        scope: each.scope,
      }),
    ),
  ).toEqual([
    {
      rule: "long-line",
      widths: "2560–5120",
      at: at('class="long"'),
      scope: "this page",
    },
    {
      rule: "edge-content",
      widths: "2560–5120",
      at: at("<h1>"),
      scope: "this page",
    },
  ]);
  expect(result.findings[0].fact).toMatch(
    /^<p> “Grace Lin spent two years taking one la…” has a line of about \d{3} characters \(25\d\dpx of text\) at 2560px$/,
  );
  expect(result.findings[1].fact).toBe(
    "<h1> “Books this month” starts 16px from the left edge of a 2560px window; 1 more text element or control sits within 128px of an edge at 2560px",
  );
  expect(result.findings[1].message).toContain("centered column");
  expect(result.summary).toBe(
    "2 findings at 9 widths. 2 on this page; no earlier review of this page to compare with.",
  );
  // The screenshots stay the three: none is taken on the very wide screens.
  expect(
    result.screenshots.map((each: { width: number }) => each.width),
  ).toEqual([390, 768, 1440]);
});

test("a skip link nobody can read once it has focus: found in light and in dark, at its line", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const result = await review(page, "review-skip.html");
  const facts = result.findings.map(
    (each: { rule: string; widths: string; at: string; fact: string }) => [
      each.rule,
      each.widths,
      each.at.replace(/:\d+$/, ""),
      each.fact,
    ],
  );
  const line = `src/pages/review-skip.html:${lineOf("src/pages/review-skip.html", 'class="skip"')}`;
  expect(facts).toEqual([
    [
      "contrast",
      "360–5120",
      line,
      "<a> “Skip to content” when it has keyboard focus is #8b0000 on #2457d6: 1.62:1, needs 4.5:1 (16px, weight 400) at 360px",
    ],
    [
      "contrast",
      "360–5120",
      line,
      "<a> “Skip to content” when it has keyboard focus, in the dark color scheme is #ff8a80 on #8ab0ff: 1.05:1, needs 4.5:1 (16px, weight 400) at 360px",
    ],
  ]);
});

test("a skip link that can be measured in dark only is counted as not checked, never passed", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const result = await review(page, "review-skip-gradient.html");
  expect(result.findings).toEqual([]);
  expect(result.notChecked[0]).toBe(
    "Contrast of 1 element (1: a background image or gradient under it).",
  );
});

test("a skip link that fades out as the window widens is still given focus and measured", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const result = await review(page, "review-skip-fades.html");
  expect(
    result.findings.map((each: { rule: string; fact: string }) => [
      each.rule,
      each.fact.replace(/: 1(\.0+)?:1,.*/, ""),
    ]),
  ).toContainEqual([
    "contrast",
    "<a> “Skip to content” when it has keyboard focus is #2457d6 on #2457d6",
  ]);
});

test("a drawer that focus opens and leaves open: closed in every screenshot, and while the rest is measured", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const result = await review(page, "review-drawer.html");
  expect(result.findings).toEqual([]);
  // The drawer's link only: measured at 360 as focus opened it, and not at
  // the widths after that, where it was open. Had the drawer stayed open
  // while the page was measured, the heading under it would be here too.
  expect(result.notChecked[0]).toBe(
    "Contrast of 1 element (1: outside the window).",
  );
  for (const { path } of result.screenshots as { path: string }[]) {
    const png = readFileSync(join(PROJECT, path)).toString("base64");
    // Down the left edge, where the open drawer is blue.
    const color = await page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const context = document.createElement("canvas").getContext("2d")!;
      context.drawImage(image, 4, 100, 1, 1, 0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    }, png);
    expect(color, path).toEqual([255, 255, 255, 255]);
  }
});

test("review_page over MCP answers with the findings, compared with the last review, and three small screenshots under the budget", async () => {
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
  const result = JSON.parse(text.text);
  // The second review of the page: every finding was there at the first.
  expect(result.summary).toMatch(
    /^5 findings at 13 widths\. 5 on this page; against the review of \S+: 0 new, 5 already there, 0 gone\.$/,
  );
  expect(
    result.findings.map((each: { status: string }) => each.status),
  ).toEqual(Array(5).fill("already there"));
  expect(images).toHaveLength(3);
  for (const image of images) {
    expect(image.type).toBe("image");
    expect(image.mimeType).toBe("image/jpeg");
    // A JPEG's signature, base64.
    expect(image.data.startsWith("/9j/")).toBe(true);
  }
  // The whole reply, text and images, under the budget (tools.ts).
  const length =
    text.text.length +
    images.reduce(
      (sum: number, image: { data: string }) => sum + image.data.length,
      0,
    );
  console.log(
    `review_page reply: ${length} characters (text ${text.text.length}, images ${images.map((image: { data: string }) => image.data.length).join(" + ")})`,
  );
  expect(length).toBeLessThanOrEqual(60_000);
  // The full PNGs stay on disk, with their paths.
  for (const shot of result.screenshots) {
    expect(existsSync(join(PROJECT, shot.path))).toBe(true);
  }
});
