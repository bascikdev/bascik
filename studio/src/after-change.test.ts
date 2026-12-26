import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import {
  buildVersion,
  checked,
  findingsNote,
  MAX_LISTED,
  type Checker,
} from "./after-change.ts";
import { editComponent, editPage, type Project } from "./project.ts";
import type { Review, ReviewFinding } from "./review/review.ts";
import { textHash } from "./source.ts";
import { testProject } from "./test-project.ts";
import { studioTools } from "./tools.ts";

const URL = "http://127.0.0.1:1";

const finding = (
  rule: string,
  status: ReviewFinding["status"] = "new",
): ReviewFinding =>
  ({
    rule,
    widths: "360–390",
    fact: "3 items in a 358px row sit on 2 lines at 360px",
    at: "src/components/book-card/book-card.html:4:3",
    scope: "shared",
    status,
  }) as unknown as ReviewFinding;

const review = (page: string, findings: ReviewFinding[], more = 0): Review =>
  ({
    page,
    summary: `${findings.length + more} findings at 6 widths.`,
    findings,
    more: { count: more, byRule: {} },
  }) as unknown as Review;

/**
 * A dev server and a browser that are not there: `versions` are what the
 * page's build version reads as, in order (the last one repeats), and
 * `calls` is everything that was asked, in order.
 */
function fake(
  project: Project,
  versions: (string | null)[],
  found: ReviewFinding[] | Error = [],
) {
  const calls: string[] = [];
  let read = 0;
  const checker: Checker = {
    url: async () => {
      calls.push("url");
      return URL;
    },
    version: async (url, page) => {
      const version = versions[Math.min(read++, versions.length - 1)]!;
      // What the page's file held when its version was read.
      const file = join(project.root, "src/pages", page);
      calls.push(`version ${page} ${version} ${readFileSync(file, "utf8")}`);
      expect(url).toBe(URL);
      return version;
    },
    review: async (_project, page, url) => {
      calls.push(`review ${page}`);
      expect(url).toBe(URL);
      if (found instanceof Error) throw found;
      return review(page, found);
    },
    waitMs: 300,
  };
  return { checker, calls };
}

const SITE = {
  "src/pages/index.html": "<book-card /><h1>Home</h1>",
  "src/pages/about.html": "<book-card /><h1>About</h1>",
  "src/pages/contact.html": "<h1>Contact</h1>",
  "src/components/book-card/book-card.html": "<article>Book</article>",
};

const tool = (project: Project, checker: Checker, name: string) =>
  studioTools(project, { checker }).find((each) => each.name === name)!;

test("a change's answer carries the findings for its page, reviewed only once the dev server has built the change", async () => {
  const project = testProject(SITE);
  // Built twice before the change shows: the same version is the old build.
  const { checker, calls } = fake(
    project,
    ["7", "7", "7", "8"],
    [finding("wrapped-row"), finding("contrast", "already there")],
  );
  const answer = await tool(project, checker, "edit_page").run({
    page: "contact.html",
    find: "Contact",
    replace: "Write to us",
  });
  expect(answer).toBe(
    [
      "Changed contact.html.",
      "",
      "Checked contact.html after this change: 2 findings at 6 widths.",
      "- [new] wrapped-row, widths 360–390: 3 items in a 358px row sit on 2 lines at 360px (src/components/book-card/book-card.html:4:3; shared)",
      "- [already there] contrast, widths 360–390: 3 items in a 358px row sit on 2 lines at 360px (src/components/book-card/book-card.html:4:3; shared)",
      "Fix each at its source before saying it is done. review_page gives each rule's meaning and the screenshots.",
    ].join("\n"),
  );
  expect(calls).toEqual([
    "url",
    // Read while the file still held the old text: the build to outlast.
    "version contact.html 7 <h1>Contact</h1>",
    "version contact.html 7 <h1>Write to us</h1>",
    "version contact.html 7 <h1>Write to us</h1>",
    "version contact.html 8 <h1>Write to us</h1>",
    "review contact.html",
  ]);
});

test("a page that is not rebuilt in time is not reviewed, the answer says so, and the change stays", async () => {
  const project = testProject(SITE);
  const { checker, calls } = fake(project, ["7"]);
  const started = Date.now();
  const answer = await tool(project, checker, "edit_page").run({
    page: "contact.html",
    find: "Contact",
    replace: "Write to us",
  });
  expect(Date.now() - started).toBeGreaterThanOrEqual(300);
  expect(answer).toBe(
    "Changed contact.html.\n\nNot checked: the dev server had not finished rebuilding contact.html 0.3 s after the change, so the build may have failed: render_page shows its error. Run review_page on contact.html before saying it is done.",
  );
  expect(calls.filter((call) => call.startsWith("review"))).toEqual([]);
  expect(
    readFileSync(join(project.root, "src/pages/contact.html"), "utf8"),
  ).toBe("<h1>Write to us</h1>");
});

test("a page with no build yet (a new page, a failed build) counts as rebuilt only when it has a version", async () => {
  const project = testProject(SITE);
  const { checker, calls } = fake(project, ["4", null, null, "9"]);
  // The file is there for the fake to read; the tool replaces it.
  const answer = await tool(project, checker, "write_page").run({
    page: "contact.html",
    html: "<h1>New</h1>",
    version: textHash("<h1>Contact</h1>"),
  });
  expect(answer).toMatchObject({
    text: expect.stringContaining("Checked contact.html after this change"),
    version: textHash("<h1>New</h1>"),
  });
  expect(calls.at(-1)).toBe("review contact.html");
  expect(calls.at(-2)).toBe("version contact.html 9 <h1>New</h1>");
});

test("a review that cannot run is said in one line, and the change stays", async () => {
  const project = testProject(SITE);
  const { checker } = fake(
    project,
    ["7", "8"],
    new Error("Review needs a Chromium, and none could start."),
  );
  expect(
    await tool(project, checker, "edit_page").run({
      page: "contact.html",
      find: "Contact",
      replace: "Write to us",
    }),
  ).toBe(
    "Changed contact.html.\n\nNot checked: Review needs a Chromium, and none could start. Run review_page on contact.html before saying it is done.",
  );
});

test("a change to a shared component reviews the home page and names the other pages as not checked", async () => {
  const project = testProject(SITE);
  const { checker, calls } = fake(project, ["7", "8"]);
  const answer = (await tool(project, checker, "edit_component").run({
    name: "book-card",
    find: "Book",
    replace: "A book",
  })) as string;
  expect(answer.split("\n\n").at(-1)).toBe(
    "Checked index.html after this change: 0 findings at 6 widths.\nAlso changed and not checked: about.html. Run review_page on them.",
  );
  expect(calls.at(-1)).toBe("review index.html");
});

test("a call that writes nothing, or changes no page, asks nothing and answers as it did", async () => {
  const project = testProject(SITE);
  const { checker, calls } = fake(project, ["7", "8"]);
  expect(
    await tool(project, checker, "read_page").run({ page: "contact.html" }),
  ).toMatchObject({ text: "<h1>Contact</h1>" });
  expect(calls).toEqual([]);
  // A new component no page uses yet.
  expect(
    await tool(project, checker, "write_component").run({
      name: "site-note",
      html: "<aside>Note</aside>",
    }),
  ).toMatchObject({ text: "Wrote the component <site-note>." });
  expect(calls).toEqual(["url"]);
  // A refused call: nothing was written, and its error is the answer.
  await expect(
    tool(project, checker, "edit_page").run({
      page: "contact.html",
      find: "Nowhere",
      replace: "x",
    }),
  ).rejects.toThrow("contact.html does not contain that text.");
  expect(calls).toEqual(["url"]);
});

test("without a running canvas nothing is read or reviewed, and the answer says the page was not checked", async () => {
  const project = testProject(SITE);
  const { checker, calls } = fake(project, ["7", "8"]);
  const answer = await tool(
    project,
    { ...checker, url: async () => null },
    "edit_page",
  ).run({ page: "contact.html", find: "Contact", replace: "Write to us" });
  expect(answer).toBe(
    "Changed contact.html.\n\nNot checked: the studio's canvas is not running, so no page was looked at. Start it with bascik-studio. Run review_page on contact.html before saying it is done.",
  );
  expect(calls).toEqual([]);
});

test("a change of several files waits for the build after the last write, and for it to settle", async () => {
  const project = testProject(SITE);
  // 5: before the component is written. 6: before the page is written (the
  // component's build has landed). 6: still the build without the page's
  // change. 7 twice: the build that holds both, unchanged 200 ms later.
  const { checker, calls } = fake(project, ["5", "6", "6", "7", "7"]);
  const { note } = await checked(
    project,
    async () => {
      await editComponent(project, "book-card", {
        find: "Book",
        replace: "A book",
      });
      await editPage(project, "index.html", { find: "Home", replace: "Books" });
    },
    checker,
  );
  expect(note).toContain("Checked index.html after this change");
  expect(calls).toEqual([
    "url",
    "version index.html 5 <book-card /><h1>Home</h1>",
    "version index.html 6 <book-card /><h1>Home</h1>",
    "version index.html 6 <book-card /><h1>Books</h1>",
    "version index.html 7 <book-card /><h1>Books</h1>",
    "version index.html 7 <book-card /><h1>Books</h1>",
    "review index.html",
  ]);
});

test("a build version that cannot be read before the change is not taken for a page without a build: nothing is reviewed", async () => {
  const project = testProject(SITE);
  // The dev server did not answer the first read; the old build (7) is
  // still served after the write.
  const { checker, calls } = fake(project, ["7"]);
  let reads = 0;
  const answer = await tool(
    project,
    {
      ...checker,
      version: async (url, page) => {
        if (reads++ === 0) throw new Error("The operation timed out");
        return checker.version(url, page);
      },
    },
    "edit_page",
  ).run({ page: "contact.html", find: "Contact", replace: "Write to us" });
  expect(answer).toBe(
    "Changed contact.html.\n\nNot checked: the page's build could not be read from the dev server before the change, so a build after it could not be told from one before. Run review_page on contact.html before saying it is done.",
  );
  expect(calls.filter((call) => call.startsWith("review"))).toEqual([]);
  expect(
    readFileSync(join(project.root, "src/pages/contact.html"), "utf8"),
  ).toBe("<h1>Write to us</h1>");
});

test("a dev server that stops answering after the change, or a review that throws something odd, never fails the change", async () => {
  const project = testProject(SITE);
  const { checker } = fake(project, ["7", "8"]);
  let reads = 0;
  const stopped = await tool(
    project,
    {
      ...checker,
      version: async (url, page) => {
        if (reads++ > 0) throw new Error("fetch failed");
        return checker.version(url, page);
      },
    },
    "edit_page",
  ).run({ page: "contact.html", find: "Contact", replace: "Write to us" });
  expect(stopped).toBe(
    "Changed contact.html.\n\nNot checked: fetch failed. Run review_page on contact.html before saying it is done.",
  );
  const odd = fake(project, ["7", "8"]);
  expect(
    await tool(
      project,
      {
        ...odd.checker,
        review: async () => {
          throw "closed";
        },
      },
      "edit_page",
    ).run({ page: "contact.html", find: "Write to us", replace: "Contact" }),
  ).toBe(
    "Changed contact.html.\n\nNot checked: closed. Run review_page on contact.html before saying it is done.",
  );
});

test("the note lists at most MAX_LISTED findings and counts the rest, and a clean page gets one line", () => {
  expect(findingsNote(review("index.html", []))).toBe(
    "Checked index.html after this change: 0 findings at 6 widths.",
  );
  const many = Array.from({ length: MAX_LISTED + 2 }, (_, i) =>
    finding(`rule-${i}`, null),
  );
  const lines = findingsNote(review("index.html", many, 40)).split("\n");
  expect(lines).toHaveLength(MAX_LISTED + 3);
  // A first review has no status to show.
  expect(lines[1]).toMatch(/^- rule-0, widths 360–390: /);
  expect(lines.at(-2)).toBe("- and 42 more: review_page lists them.");
});

test("a page's build version is the one on its last live-reload script, and null when there is none", async () => {
  const pages: Record<string, [number, string]> = {
    "/": [
      200,
      // A code sample that shows the attribute comes before the real script.
      '<pre>data-bascik-live-reload-version="1"</pre><script data-bascik-live-reload data-bascik-live-reload-version="4294967298"></script>',
    ],
    "/about": [
      200,
      "<script data-bascik-live-reload data-bascik-live-reload-version=12></script>",
    ],
    "/plain": [200, "<h1>No script</h1>"],
    // The site's own not-found page, served for a page not built yet.
    "/new": [
      404,
      '<script data-bascik-live-reload data-bascik-live-reload-version="9"></script>',
    ],
    "/404": [
      404,
      '<script data-bascik-live-reload data-bascik-live-reload-version="9"></script>',
    ],
  };
  const server = createServer((request, response) => {
    const [status, body] = pages[request.url ?? ""] ?? [404, "Not found"];
    response.statusCode = status;
    response.end(body);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(
    () => new Promise<void>((done) => void server.close(() => done())),
  );
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  expect(await buildVersion(url, "index.html")).toBe("4294967298");
  expect(await buildVersion(url, "about.html")).toBe("12");
  expect(await buildVersion(url, "plain.html")).toBeNull();
  expect(await buildVersion(url, "gone.html")).toBeNull();
  expect(await buildVersion(url, "new.html")).toBeNull();
  expect(await buildVersion(url, "404.html")).toBe("9");
  // Nothing listens: an error, not "no build".
  await expect(buildVersion(URL, "index.html")).rejects.toThrow();
});

test("a change to a template never says to run review_page on it, which refuses templates", async () => {
  const project = testProject({
    ...SITE,
    "src/pages/blog/[slug]/index.html": "<book-card /><h1>Article</h1>",
  });
  const { checker, calls } = fake(project, ["7", "8"]);
  const own = await tool(project, checker, "write_file").run({
    path: "src/pages/blog/[slug]/index.html",
    source: "<book-card /><h1>An article</h1>",
    version: textHash("<book-card /><h1>Article</h1>"),
  });
  expect(own).toHaveProperty("text");
  const { text: ownText } = own as { text: string };
  expect(ownText).toContain(
    "Not checked: No page made by blog/[slug]/index.html was checked: list_routes names them",
  );
  expect(ownText).not.toContain("review_page");
  // Nor that the canvas was not told: there is no one page to show.
  expect(ownText).not.toContain("not told");
  expect(calls).toEqual(["url"]);

  const shared = await tool(
    project,
    fake(project, ["7", "8"]).checker,
    "edit_component",
  ).run({
    name: "book-card",
    find: "Book",
    replace: "A book",
  });
  expect(shared).toContain("Checked index.html after this change");
  expect(shared).toContain("not checked: about.html. Run review_page on them.");
  expect(shared).toContain("No page made by blog/[slug]/index.html was");

  // The plain page could not be checked either: both are said.
  const stuck = await tool(
    project,
    fake(project, ["7"]).checker,
    "edit_component",
  ).run({ name: "book-card", find: "A book", replace: "Books" });
  expect(stuck).toMatch(/Run review_page on about\.html, index\.html before/);
  expect(stuck).toContain("No page made by blog/[slug]/index.html was");
});
