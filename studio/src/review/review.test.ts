import { createRequire } from "node:module";
import { expect, test } from "vitest";
import { INSTALL_COMMAND } from "./browser.ts";
import {
  MAX_FINDINGS,
  report,
  reviewFolder,
  reviewPage,
  summarize,
} from "./review.ts";
import type { Defect } from "./rules.ts";
import { testProject } from "../test-project.ts";

const widths = [360, 390, 768].map((width) => ({ width, why: ["test"] }));

const imageAt = (line: number, width = 360): Defect => ({
  rule: "image-alt",
  width,
  spot: {
    at: `src/pages/index.html:${line}:5`,
    own: true,
    usedAt: null,
    tag: "img",
    text: "",
    path: `1.${line}`,
  },
  fact: "<img> has no alt attribute",
  key: `image-alt|${line}`,
});

test("the summary says what was found, at how many widths, and what contrast was not checked", () => {
  expect(summarize(0, 6, 0)).toBe(
    "No findings at 6 widths for the 10 rules checked.",
  );
  expect(summarize(1, 6, 1)).toBe(
    "1 finding at 6 widths; contrast not checked on 1 element.",
  );
  expect(summarize(3, 12, 4)).toBe(
    "3 findings at 12 widths; contrast not checked on 4 elements.",
  );
});

test("a clean review lists every rule as checked and still says what was not checked", () => {
  const review = report({
    page: "index.html",
    url: "http://localhost:4801/",
    widths,
    defects: [],
    unchecked: [],
    notes: [],
    screenshots: [],
  });
  expect(review.findings).toEqual([]);
  expect(review.summary).toBe(
    "No findings at 3 widths for the 10 rules checked.",
  );
  expect(review.checked.map((each) => each.rule)).toHaveLength(10);
  expect(review.checked.every((each) => each.definition.length > 20)).toBe(
    true,
  );
  expect(review.notChecked.length).toBeGreaterThan(0);
  expect(review.notChecked.join(" ")).toMatch(/dark color scheme/);
});

test("past the most findings, the rest are counted by rule", () => {
  const defects = Array.from({ length: MAX_FINDINGS + 7 }, (_, index) =>
    imageAt(index + 1),
  );
  const review = report({
    page: "index.html",
    url: "http://localhost:4801/",
    widths,
    defects,
    unchecked: [],
    notes: ["A note."],
    screenshots: [],
  });
  expect(review.findings).toHaveLength(MAX_FINDINGS);
  expect(review.more).toEqual({ count: 7, byRule: { "image-alt": 7 } });
  expect(review.summary).toBe(`${MAX_FINDINGS + 7} findings at 3 widths.`);
  expect(review.notChecked[0]).toBe("A note.");
});

test("contrast that could not be computed leads the not-checked list, with its reasons", () => {
  const review = report({
    page: "index.html",
    url: "http://localhost:4801/",
    widths,
    defects: [],
    unchecked: [
      {
        width: 360,
        spot: imageAt(3).spot!,
        why: "a background image or gradient under it",
      },
    ],
    notes: [],
    screenshots: [],
  });
  expect(review.summary).toBe(
    "No findings at 3 widths for the 10 rules checked; contrast not checked on 1 element.",
  );
  expect(review.notChecked[0]).toBe(
    "Contrast of 1 element (1: a background image or gradient under it).",
  );
});

test("screenshots go under .bascik/studio/review/<page>/", () => {
  expect(reviewFolder("index.html")).toBe(".bascik/studio/review/index");
  expect(reviewFolder("blog/first-post.html")).toBe(
    ".bascik/studio/review/blog/first-post",
  );
});

test("a page that is not there is refused before a browser starts", async () => {
  const project = testProject({ "src/pages/index.html": "<h1>Home</h1>" });
  await expect(
    reviewPage(project, "missing.html", "http://localhost:1"),
  ).rejects.toThrow("There is no page missing.html.");
});

test("the review's Playwright is the version CI installs Chromium for", () => {
  // CI runs `npx playwright install chromium` from @playwright/test; the
  // review launches through playwright-core. Equal versions use the same
  // browser build, so the install is the review's too.
  const require = createRequire(import.meta.url);
  const core = require("playwright-core/package.json") as { version: string };
  const runner = require("@playwright/test/package.json") as {
    version: string;
  };
  expect(core.version).toBe(runner.version);
  expect(INSTALL_COMMAND).toBe(
    `npx playwright-core@${core.version} install chromium`,
  );
});
