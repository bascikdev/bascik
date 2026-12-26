import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { expect, test } from "vitest";
import { INSTALL_COMMAND } from "./browser.ts";
import {
  isStudioScript,
  label,
  loadFailedMessage,
  MAX_FINDINGS,
  navigatedMessage,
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
    "No findings at 6 widths for the 16 rules checked.",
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
    "No findings at 3 widths for the 16 rules checked.",
  );
  expect(review.checked.map((each) => each.rule)).toHaveLength(16);
  expect(review.checked.every((each) => each.definition.length > 20)).toBe(
    true,
  );
  expect(review.notChecked.length).toBeGreaterThan(0);
  expect(review.notChecked.join(" ")).toMatch(/dark color scheme/);
  // Palette coherence has no measure free of false positives: said, never
  // passed silently.
  expect(
    review.notChecked.some((each) => each.startsWith("Palette coherence:")),
  ).toBe(true);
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
    "No findings at 3 widths for the 16 rules checked; contrast not checked on 1 element.",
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

test("label gives each finding its scope and status, and the summary says them", () => {
  const plain = report({
    page: "index.html",
    url: "http://localhost:4801/",
    widths,
    defects: [imageAt(14), imageAt(30)],
    unchecked: [],
    notes: [],
    screenshots: [],
    reviewedAt: "2026-12-11T10:00:00.000Z",
  });
  const scopes = [
    { scope: "this page" as const, usedByPages: null },
    { scope: "outside the project" as const, usedByPages: 4 },
  ];
  const first = label(plain, scopes, null);
  expect(first.findings.map((f) => [f.scope, f.status])).toEqual([
    ["this page", null],
    ["outside the project", null],
  ]);
  expect(first.baseline).toBeNull();
  expect(first.summary).toBe(
    "2 findings at 3 widths. 1 on this page, 1 outside the project; no earlier review of this page to compare with.",
  );
  // The image at 14 was there before at line 11 (three lines added above);
  // the one at 30 was not; one earlier finding is gone.
  const previous = {
    reviewedAt: "2026-12-11T09:00:00.000Z",
    findings: [
      {
        rule: "image-alt",
        at: "src/pages/index.html:11:5",
        own: true,
        element: "<img>",
        usedAt: null,
        status: "already there" as const,
      },
      {
        rule: "contrast",
        at: "src/pages/index.html:3:5",
        own: true,
        element: "<p> “Hi”",
        usedAt: null,
        status: "already there" as const,
      },
    ],
  };
  const second = label(plain, scopes, previous);
  expect(second.findings.map((f) => f.status)).toEqual([
    "already there",
    "new",
  ]);
  expect(second.baseline).toEqual({
    reviewedAt: "2026-12-11T09:00:00.000Z",
    findings: 2,
    gone: 1,
  });
  expect(second.summary).toBe(
    "2 findings at 3 widths. 1 on this page, 1 outside the project; against the review of 2026-12-11T09:00:00.000Z: 1 new, 1 already there, 1 gone.",
  );
});

test("a page that navigates while it is reviewed gets a stated message, not Playwright's", () => {
  // pricing-page copilot (fix1): "page.evaluate: Execution context was
  // destroyed, most likely because of a navigation."
  expect(
    navigatedMessage(
      new Error(
        "page.evaluate: Execution context was destroyed, most likely because of a navigation.",
      ),
      "http://localhost:4801/contact",
    ),
  ).toBe(
    "http://localhost:4801/contact went to another address while it was reviewed, so nothing was measured. Review it again; if this repeats, the page navigates by itself after it loads.",
  );
  expect(navigatedMessage(new Error("Timeout"), "http://x")).toBeNull();
});

test("the studio's canvas script from another origin is skipped; the page's own file of that name is not", () => {
  const page = "http://127.0.0.1:4801/about";
  for (const name of ["in-frame.js", "typing-in-frame.js"]) {
    const from = (origin: string) =>
      isStudioScript(new URL(name, origin), page);
    expect(from("https://studio.example")).toBe(true);
    expect(from("http://127.0.0.1:4801")).toBe(false);
  }
  expect(isStudioScript(new URL("https://studio.example/other.js"), page)).toBe(
    false,
  );
});

test("a page that does not load says why: the dev server down, or the request it waited for", () => {
  const url = "http://127.0.0.1:4801/";
  expect(
    loadFailedMessage(
      new Error(
        "page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:4801/",
      ),
      url,
      [url],
    ),
  ).toBe(
    "The project's dev server did not answer at http://127.0.0.1:4801/. Start the canvas with bascik-studio, then try again. (page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:4801/)",
  );
  // A hosted studio with no internet (Build Bascik, 2026-12-13): the page
  // answered, and a script from an address it could not reach held its load.
  expect(
    loadFailedMessage(
      new Error("page.goto: Timeout 15000ms exceeded.\nCall log: ..."),
      url,
      [url, "https://fonts.example/a.woff2"],
    ),
  ).toBe(
    "http://127.0.0.1:4801/ did not finish loading in 15 s, so nothing was measured. It was still waiting for: https://fonts.example/a.woff2. A request the studio's machine cannot reach holds the page's load event; load it from the project, or review where that address answers.",
  );
  expect(
    loadFailedMessage(new Error("page.goto: Timeout 15000ms exceeded."), url, [
      url,
    ]),
  ).toMatch(/did not finish loading in 15 s.*too slow/);
});

test("a page whose canvas script is at an address that never answers is still reviewed", async () => {
  // The hosted studio's dev server adds <script src="https://studio-…/in-frame.js">
  // to every page; inside its container that address never answers. Here a
  // server that accepts and never replies stands in for it.
  const hang = createServer(() => {});
  await new Promise<void>((done) => hang.listen(0, "127.0.0.1", done));
  const hangPort = (hang.address() as AddressInfo).port;
  const html = `<!doctype html><html lang="en"><head><title>Home</title><script src="http://localhost:${hangPort}/in-frame.js"></script></head><body><main><h1>Home</h1></main></body></html>`;
  const site = createServer((_, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end(html);
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const project = testProject({ "src/pages/index.html": html });
  try {
    const review = await reviewPage(project, "index.html", siteUrl, {
      screenshots: false,
    });
    expect(review.summary).toMatch(/at \d+ widths/);
  } finally {
    hang.closeAllConnections();
    hang.close();
    site.close();
  }
}, 60_000);
