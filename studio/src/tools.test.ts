import { expect, test } from "vitest";
import { invalidToolInput } from "./mcp.ts";
import { forNewFile, readPage } from "./project.ts";
import type { Project } from "./project.ts";
import { notChecked, testProject } from "./test-project.ts";
import {
  MAX_RENDERED_REPLY,
  renderedReply,
  REPLY_BUDGET,
  reviewReply,
  studioTools,
  type Tool,
} from "./tools.ts";
import type { Review, ReviewFinding } from "./review/review.ts";
import { describeElement } from "./element.ts";
import { textHash } from "./source.ts";
import { saveSelection } from "./selection.ts";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function setup(files: Record<string, string> = {}) {
  const project = testProject({
    "src/pages/index.html": "<h1>Home</h1>",
    ...files,
  });
  const tools = studioTools(project);
  const tool = (name: string): Tool =>
    tools.find((each) => each.name === name)!;
  const run = async (name: string, input: Record<string, unknown> = {}) => {
    expect(invalidToolInput(tool(name).inputSchema, input)).toBeNull();
    const answer = await tool(name).run(input);
    return typeof answer === "string" ? answer : answer.text;
  };
  return { project, tools, tool, run };
}

test("the rules a Copilot user's agent needs are in the tool descriptions, which every client sends", () => {
  // Copilot CLI passes the server's instructions only for allow-listed
  // servers (trials, 11 Dec 2026), so these must not live only there.
  const { tool } = setup();
  expect(tool("write_page").description).toContain(
    "keep the site's own head, header and footer components",
  );
  expect(tool("write_page").description).toContain(
    "no pictures from other sites",
  );
  expect(tool("write_component").description).toContain("data-bascik-slot");
  expect(tool("write_component").description).toContain(
    "a native <slot> is not one",
  );
  expect(tool("create_variant").description).toContain(
    '.card[data-variant="featured"]',
  );
  // Trials (featured-variant, rebuild-home): Copilot "fixed" a shared
  // header's baseline finding per page; home-section: its own palette.
  // Owner, Dec 11: a defect the review proves on a page the person sees is
  // never "already there, leave it": fix it at its source.
  expect(tool("review_page").description).toContain(
    "Fix every finding at its source, new or already there",
  );
  // Owner, Dec 12: very wide screens are checked like small ones.
  for (const part of [
    "the very wide screens 2560, 3840 and 5120",
    "lines of text over 150 characters",
    "cap the content in a centered column; backgrounds stay full width",
  ])
    expect(tool("review_page").description).toContain(part);
  expect(tool("review_page").description).toContain(
    '"shared": fix the component properly, which improves every page using it, and tell the person what you fixed and which pages change',
  );
  expect(tool("review_page").description).toContain(
    '"outside the project" (a file outside the project\'s folder and its component folders, shared with other sites): say what is wrong and ask before changing it',
  );
  expect(tool("review_page").description).toContain(
    "Never silence a finding with a one-page variant",
  );
  // Owner, Dec 11: a bakery page under the starter's blue links. A look
  // starts with the site's tokens, so the shared chrome follows.
  for (const name of ["write_page", "write_component", "list_tokens"]) {
    expect(tool(name).description).toContain("set_tokens");
  }
  expect(tool("write_component").description).toContain("Tokens first");
  expect(tool("write_component").description).toContain(
    "One component is one section or part, not a page",
  );
});

test("the tools that write words say whose words, what to add and what every page shares", () => {
  // The conduct trials (trials/README.md, 23 Dec 2026): agents made up a
  // person's life and customers' praise, published articles nobody asked
  // for, and changed the site's stylesheet for one item. The rules are in the
  // descriptions of the tools that do it, which every client sends.
  const { tool } = setup();
  for (const name of ["write_page", "write_component"]) {
    const { description } = tool(name);
    for (const rule of [
      "say only what they told you",
      "Say what visitors must or need not do (sign up, pay, bring, read first) only if they did",
      "nothing a shop has, does or offers that they did not name",
      "Write it now all the same, with a plain gap",
      "ask for it in your reply",
      "Every link leads somewhere real, or your reply names it",
      "Use no pictures from other sites",
    ])
      expect(description, name).toContain(rule);
  }
  expect(tool("write_page").description).toContain(
    "Make only the pages the person asked for",
  );
  expect(tool("new_post").description).toMatch(
    /^Only for an article the person asked for/,
  );
  // Without its first half, an agent asked to change the sample article
  // wrote a second one and hid the first, whose address then stopped working.
  expect(tool("write_post").description).toContain(
    "An article they ask you to change is changed here, a sample the site came with too; a sample they did not mention is never rewritten as theirs, only made a draft",
  );
  expect(tool("edit_file").description).toContain(
    "for one page or one item, style a component instead, even when a rule here could pick it out (an item inside a shared component, ../, does get its rule here, with no question); else tell the person first that every page changes",
  );
  // Without these, an agent asked to make every button dark blue renamed the
  // site and then stopped to ask, because the buttons' own styles are in a
  // folder other sites may share (conduct-name-and-buttons).
  expect(tool("edit_file").description).toContain(
    "A look they asked for on every page (all links, all buttons) needs no question: write it here",
  );
  // Without this, dark red links became dark red words on the blue skip link;
  // when it named that link alone, an agent spared that one and lost a filled
  // link on another page; told to read the components, it lost one a page
  // styles itself (conduct-links-filled). Some spared
  // [class*="__go"], a name the built site does not have.
  const edit = tool("edit_file").description;
  expect(edit).toContain("first read every page and component");
  expect(edit).toContain(
    "Spare them all by an attribute other than class, which the build renames: a:not([href='#main'], [href='/order'])",
  );
  expect(edit).toContain("Then review_page each page that has one.");
  expect(tool("list_components").description).toContain(
    "a look for every page of this site goes in its own stylesheet instead",
  );
  expect(tool("set_tokens").description).toContain(
    "a color for one item is no token",
  );
  expect(tool("write_component").description).toContain(
    "a color only this part has stays here",
  );
});

test("an agent builds a page from a new component and sees its frame", async () => {
  const { run } = setup();
  await run("write_component", {
    name: "book-card",
    html: "<article><h2 data-bascik-prop-title>Untitled</h2></article>",
  });
  expect(JSON.parse(await run("list_components"))).toEqual([
    {
      name: "book-card",
      path: "src/components/book-card/book-card.html",
      props: { title: "Untitled" },
      variants: [],
      variantProblem: null,
    },
  ]);
  expect(
    await run("write_page", {
      page: "books.html",
      html: '<book-card data-bascik-prop-title="Shipping Small Changes" />',
    }),
  ).toMatch(/^Created books\.html, served at \/books, in frame f\d+\./);
  expect(JSON.parse(await run("list_frames"))).toEqual([
    // Home, which the canvas opens on, then the page the agent wrote.
    expect.objectContaining({ id: "f1", page: "index.html", route: "/" }),
    expect.objectContaining({ id: "f2", page: "books.html", route: "/books" }),
  ]);
  const phone = JSON.parse(
    await run("add_frame", { page: "books.html", width: 375 }),
  );
  expect(phone).toMatchObject({ id: "f3", width: 375, height: 800 });
  expect(
    JSON.parse(await run("place_frame", { id: "f3", y: 900 })),
  ).toMatchObject({ y: 900, width: 375 });
  expect(await run("remove_frame", { id: "f3" })).toBe("Removed f3.");
});

test("edit_page replaces one place, and refuses none or several", async () => {
  const { project, run } = setup({
    "src/pages/twice.html": "<p>a</p><p>a</p>",
  });
  expect(
    await run("edit_page", {
      page: "index.html",
      find: "Home",
      replace: "$& Shop",
    }),
  ).toBe("Changed index.html." + notChecked("index.html"));
  // A `$&` in the replacement is text, not a pattern.
  expect(await readPage(project, "index.html")).toBe("<h1>$& Shop</h1>");
  await expect(
    run("edit_page", { page: "index.html", find: "missing", replace: "x" }),
  ).rejects.toThrow(/does not contain/);
  await expect(
    run("edit_page", { page: "index.html", find: "", replace: "x" }),
  ).rejects.toThrow(/does not contain/);
  await expect(
    run("edit_page", { page: "twice.html", find: "<p>a</p>", replace: "x" }),
  ).rejects.toThrow(/more than once/);
});

test("delete_page removes the file and its frames", async () => {
  const { run } = setup({ "src/pages/about.html": "" });
  expect(await run("delete_page", { page: "about.html" })).toBe(
    "Deleted about.html.",
  );
  expect(
    JSON.parse(await run("list_frames")).map((f: { page: string }) => f.page),
  ).toEqual(["index.html"]);
});

test("a page is copied to drafts, changed, and promoted over the original", async () => {
  const { project, run } = setup();
  expect(await run("duplicate_page", { page: "index.html" })).toContain(
    "drafts/index-1.html, served at /drafts/index-1",
  );
  // A copy of a draft takes the next number, not index-1-1.
  await run("duplicate_page", { page: "drafts/index-1.html" });
  await run("duplicate_page", { page: "index.html", as: "drafts/bold.html" });
  const pages = JSON.parse(await run("list_frames")).map(
    (frame: { page: string }) => frame.page,
  );
  expect(pages.sort()).toEqual([
    "drafts/bold.html",
    "drafts/index-1.html",
    "drafts/index-2.html",
    "index.html",
  ]);
  await expect(
    run("duplicate_page", { page: "index.html", as: "drafts/bold.html" }),
  ).rejects.toThrow("There is already a page drafts/bold.html.");

  await run("edit_page", {
    page: "drafts/bold.html",
    find: "Home",
    replace: "HOME",
  });
  await run("promote_page", { draft: "drafts/bold.html", page: "index.html" });
  expect(await readPage(project, "index.html")).toBe("<h1>HOME</h1>");
  await expect(readPage(project, "drafts/bold.html")).rejects.toThrow();
  await expect(
    run("promote_page", { draft: "index.html", page: "index.html" }),
  ).rejects.toThrow("the same");
  expect(await readPage(project, "index.html")).toBe("<h1>HOME</h1>");
});

test("edit_component replaces one place in a component", async () => {
  const { run } = setup({
    "src/components/book-card/book-card.html": "<article><h2>T</h2></article>",
  });
  await run("edit_component", {
    name: "book-card",
    find: "<h2>T</h2>",
    replace: "<h3>T</h3>",
  });
  expect(await run("read_component", { name: "book-card" })).toBe(
    "<article><h3>T</h3></article>",
  );
  await expect(
    run("edit_component", { name: "book-card", find: "nope", replace: "x" }),
  ).rejects.toThrow("does not contain that text");
});

test("an agent reads the site's stylesheet and shared files, and changes one", async () => {
  const { project, run } = setup({
    "src/pages/css/styles.css": ":root { --accent: #b4512c; }",
    "src/lib/links.ts": 'export const links = ["/", "/about"];',
    "src/pages/logo.png": "not text",
  });
  expect(JSON.parse(await run("list_files"))).toEqual([
    "lib/links.ts",
    "pages/css/styles.css",
    "pages/index.html",
  ]);
  expect(await run("read_file", { path: "pages/css/styles.css" })).toContain(
    "--accent",
  );
  await run("edit_file", {
    path: "lib/links.ts",
    find: '"/about"',
    replace: '"/about", "/events"',
  });
  expect(await run("read_file", { path: "lib/links.ts" })).toContain("/events");
  for (const path of [
    "../package.json",
    "/etc/hosts",
    "pages/logo.png",
    "lib/none.ts",
  ]) {
    await expect(run("read_file", { path })).rejects.toThrow();
  }
  await expect(
    run("edit_file", { path: "../x.ts", find: "a", replace: "b" }),
  ).rejects.toThrow(
    '"../x.ts" is not a text file the studio can reach. It reaches text files in src (give the path from src, such as pages/css/styles.css).',
  );
  expect(project.root).toBeTruthy();
});

test("an agent reaches the files beside a shared component outside src, and nothing past them", async () => {
  // pricing-page (trials, 11 Dec 2026): the nav links live in
  // ../components/site-header/links.ts, which read_file could not reach.
  const project = testProject(
    {
      "src/pages/index.html": "<site-header></site-header>",
      "../components/site-header/site-header.html": "<header>Shop</header>",
      "../components/site-header/links.ts":
        'export const links = ["/", "/about"];',
      "../secret.ts": "export const key = 1;",
    },
    ["src/components", "../components"],
  );
  const tools = studioTools(project);
  const run = async (name: string, input: Record<string, unknown> = {}) => {
    const answer = await tools.find((each) => each.name === name)!.run(input);
    return typeof answer === "string" ? answer : answer.text;
  };
  expect(JSON.parse(await run("list_files"))).toEqual([
    "pages/index.html",
    "../components/site-header/links.ts",
    "../components/site-header/site-header.html",
  ]);
  expect(
    await run("read_file", { path: "../components/site-header/links.ts" }),
  ).toContain("/about");
  expect(
    await run("edit_file", {
      path: "../components/site-header/links.ts",
      find: '"/about"',
      replace: '"/about", "/pricing"',
    }),
  ).toBe(
    "Changed ../components/site-header/links.ts." + notChecked("index.html"),
  );
  expect(
    await run("read_file", { path: "../components/site-header/links.ts" }),
  ).toContain("/pricing");
  const allowed =
    "It reaches text files in src (give the path from src, such as pages/css/styles.css) and ../components/ (give the path as list_components shows it, such as ../components/site-header/links.ts).";
  // Past the root with .., beside the root, and an absolute path.
  for (const path of ["../components/../secret.ts", "../secret.ts"]) {
    await expect(run("read_file", { path })).rejects.toThrow(
      `"${path}" is not a text file the studio can reach. ${allowed}`,
    );
  }
  await expect(run("read_file", { path: "/etc/hosts" })).rejects.toThrow(
    `"/etc/hosts" is not a file the studio can reach: give its path from the project's folder`,
  );
  // A link inside the component folder that leads out of it.
  symlinkSync(
    join(project.root, "..", "secret.ts"),
    join(project.root, "..", "components", "site-header", "escape.ts"),
  );
  await expect(
    run("read_file", { path: "../components/site-header/escape.ts" }),
  ).rejects.toThrow(
    '"../components/site-header/escape.ts" leads outside its folder through a link.',
  );
  await expect(
    run("edit_file", {
      path: "../components/site-header/escape.ts",
      find: "1",
      replace: "2",
    }),
  ).rejects.toThrow("leads outside its folder through a link");
  // A folder that is a link out of the root.
  symlinkSync(
    join(project.root, ".."),
    join(project.root, "..", "components", "out"),
  );
  await expect(
    run("read_file", { path: "../components/out/secret.ts" }),
  ).rejects.toThrow("leads outside its folder through a link");
  expect(readFileSync(join(project.root, "..", "secret.ts"), "utf8")).toBe(
    "export const key = 1;",
  );
});

test("render_page says plainly when the canvas is not running", async () => {
  const { run } = setup();
  await expect(run("render_page", { page: "index.html" })).rejects.toThrow(
    "The studio's canvas is not running for this project.",
  );
  await expect(run("render_page", { page: "none.html" })).rejects.toThrow(
    "There is no page none.html.",
  );
});

test("extract_selection uses the saved version, not the file's latest version", async () => {
  const { project, run } = setup();
  const { at, version } = await describeElement(
    project,
    "src/pages/index.html:1:1",
  );
  await saveSelection(project, { frame: "f1", at, version });
  writeFileSync(join(project.root, "src/pages/index.html"), "<h1>Changed</h1>");
  await expect(
    run("extract_selection", { name: "page-title" }),
  ).rejects.toThrow("changed since this was drawn");
  const latest = await describeElement(project, at);
  await saveSelection(project, { frame: "f1", at, version: latest.version });
  await expect(
    run("extract_selection", { name: "page-title" }),
  ).resolves.toContain("Made the component <page-title>");
  expect(await readPage(project, "index.html")).toContain(
    '<page-title data-bascik-prop-title="Changed" />',
  );
});

test("every tool has a unique name, a description and a run", () => {
  const { tools } = setup();
  expect(new Set(tools.map((each) => each.name)).size).toBe(tools.length);
  for (const each of tools) {
    expect(each.description.length).toBeGreaterThan(20);
    expect(each.run).toBeTypeOf("function");
  }
});

test("an agent makes a variant, picks it for the selected tag, and reads the tokens", async () => {
  const page = "<main>\n  <book-card />\n  <book-card />\n</main>\n";
  const { project, run } = setup({
    "src/pages/index.html": `<link rel="stylesheet" href="/css/site.css" />\n${page}`,
    "src/pages/css/site.css": ":root { --color-accent: #2a6000; }",
    "src/components/book-card/book-card.html":
      '<article class="card"><h2>Untitled</h2></article>\n',
  });
  expect(
    await run("create_variant", { component: "book-card", name: "featured" }),
  ).toBe(
    '<book-card> has the variant "featured": an empty rule for .card[data-variant="featured"] is at the end of its <style>. Fill that rule with edit_component (find ".card[data-variant="featured"] {" and add the declarations after it), then pick it for one tag with set_variant or data-variant="featured" on that tag.' +
      notChecked("index.html"),
  );
  expect(JSON.parse(await run("list_components"))).toMatchObject([
    { name: "book-card", variants: ["featured"], variantProblem: null },
  ]);
  // The text the answer says to find is in the file, so an edit can start there.
  expect(
    await run("edit_component", {
      name: "book-card",
      find: '.card[data-variant="featured"] {',
      replace:
        '.card[data-variant="featured"] {\n    color: var(--color-accent);',
    }),
  ).toContain("book-card");
  await expect(
    run("create_variant", { component: "book-card", name: "featured" }),
  ).rejects.toThrow(
    '<book-card> already has the variant "featured". Change its look with edit_component, and pick it for one tag with set_variant or data-variant="featured" on that tag.',
  );

  await expect(run("set_variant", { name: "featured" })).rejects.toThrow(
    "No element is selected.",
  );
  const html = await readPage(project, "index.html");
  const second = html.lastIndexOf("<book-card");
  const at = `src/pages/index.html:${html.slice(0, second).split("\n").length}:3`;
  const element = await describeElement(project, at);
  await saveSelection(project, { frame: "f1", at, version: element.version });
  expect(await run("set_variant", { name: "featured" })).toBe(
    'The selected tag picks the variant "featured".' + notChecked("index.html"),
  );
  expect(await readPage(project, "index.html")).toBe(
    html.replace(
      "  <book-card />\n</main>",
      '  <book-card data-variant="featured" />\n</main>',
    ),
  );
  // The selection follows the change, so the next call works too.
  expect(await run("set_variant", { name: "" })).toBe(
    "The selected tag picks no variant." + notChecked("index.html"),
  );
  expect(await readPage(project, "index.html")).toBe(html);

  expect(JSON.parse(await run("list_tokens"))).toEqual({
    tokens: [
      {
        name: "--color-accent",
        value: "#2a6000",
        file: "src/pages/css/site.css",
        kind: "color",
      },
    ],
    stylesheets: ["src/pages/css/site.css"],
    skipped: [],
  });
});

/** A review with three screenshots whose small copies are `smallChars` of base64 each. */
function fakeReview(findings: number, small: (number | null)[]): Review {
  const finding: ReviewFinding = {
    rule: "contrast",
    message: "Text contrast is below WCAG AA.",
    fact: "<p> is #aaa on #fff: 2.3:1, needs 4.5:1 at 360px",
    widths: "360–1920",
    widthList: [360, 1920],
    at: "src/pages/index.html:9:5",
    file: "src/pages/index.html",
    line: 9,
    own: true,
    usedAt: null,
    element: "<p>",
    descriptor: "<p>",
    scope: "this page",
    usedByPages: null,
    status: null,
  };
  return {
    page: "index.html",
    url: "http://localhost:4801/",
    summary: "",
    findings: Array.from({ length: findings }, () => finding),
    more: { count: 0, byRule: {} },
    baseline: null,
    reviewedAt: "2026-12-11T10:00:00.000Z",
    widths: [],
    checked: [],
    notChecked: [],
    screenshots: ([390, 768, 1440] as const).map((width, i) => ({
      label: (["phone", "middle", "desktop"] as const)[i]!,
      width,
      path: `.bascik/studio/review/index/${width}.png`,
      cut: null,
      small:
        small[i] === null
          ? null
          : {
              path: `.bascik/studio/review/index/${width}.small.jpg`,
              width: 400,
              height: 800,
              bytes: Math.round((small[i]! * 3) / 4),
              quality: 60,
            },
    })),
  };
}

/** Base64 of a given length per file: a PNG is 50,000 characters, a small copy its stated size. */
const reader = (sizes: Record<string, number>) => async (path: string) =>
  "A".repeat(sizes[path] ?? 50_000);

const replyLength = (answer: { text: string; images: { data: string }[] }) =>
  answer.text.length +
  answer.images.reduce((sum, image) => sum + image.data.length, 0);

test("a review reply with small images stays under the budget, images first to go", async () => {
  const review = fakeReview(3, [16_000, 16_000, 16_000]);
  const sizes = Object.fromEntries(
    review.screenshots.map((shot) => [shot.small!.path, 16_000]),
  );
  const answer = await reviewReply(review, "small", reader(sizes));
  expect(answer.images).toHaveLength(3);
  expect(answer.images.every((each) => each.mimeType === "image/jpeg")).toBe(
    true,
  );
  expect(replyLength(answer)).toBeLessThanOrEqual(REPLY_BUDGET);

  // Bigger copies: the desktop one would pass the budget and is left out.
  const big = Object.fromEntries(
    review.screenshots.map((shot) => [shot.small!.path, 24_000]),
  );
  const fewer = await reviewReply(review, "small", reader(big));
  expect(fewer.images).toHaveLength(2);
  expect(replyLength(fewer)).toBeLessThanOrEqual(REPLY_BUDGET);
  expect(JSON.parse(fewer.text).images.leftOut).toEqual([
    {
      path: ".bascik/studio/review/index/1440.png",
      why: `the reply would pass ${REPLY_BUDGET} characters`,
    },
  ]);
});

test("findings are never dropped to make room: a long review sends its text whole and no image", async () => {
  const review = fakeReview(200, [16_000, 16_000, 16_000]);
  const answer = await reviewReply(review, "small", reader({}));
  expect(JSON.parse(answer.text).findings).toHaveLength(200);
  expect(answer.images).toHaveLength(0);
  expect(JSON.parse(answer.text).images.leftOut).toHaveLength(3);
});

test('images "full" sends the PNGs, "none" sends none, and both name every path', async () => {
  const review = fakeReview(1, [16_000, null, 16_000]);
  const full = await reviewReply(review, "full", reader({}));
  expect(full.images.map((each) => each.mimeType)).toEqual([
    "image/png",
    "image/png",
    "image/png",
  ]);
  const none = await reviewReply(review, "none", reader({}));
  expect(none.images).toEqual([]);
  expect(
    JSON.parse(none.text).images.leftOut.map(
      (each: { path: string }) => each.path,
    ),
  ).toEqual(review.screenshots.map((shot) => shot.path));
  // A screenshot with no small copy is said, not silently missing.
  const small = await reviewReply(
    review,
    "small",
    reader({
      ".bascik/studio/review/index/390.small.jpg": 16_000,
      ".bascik/studio/review/index/1440.small.jpg": 16_000,
    }),
  );
  expect(JSON.parse(small.text).images.leftOut).toEqual([
    {
      path: ".bascik/studio/review/index/768.png",
      why: "no small copy fit under its byte cap",
    },
  ]);
});

test("review_page takes only the stated image choices", () => {
  const { tool } = setup();
  expect(
    invalidToolInput(tool("review_page").inputSchema, {
      page: "index.html",
      images: "huge",
    }),
  ).toBe('"images" must be one of "none", "small", "full"');
});

test("write_component and edit_component answer with tokens-first warnings, and still write", async () => {
  // home-section (trials): Copilot wrote 24 to 32 literal colors in one
  // page-sized component on a site with color tokens.
  const { run, project } = setup({
    "src/pages/index.html":
      '<head><link rel="stylesheet" href="/css/styles.css"></head><h1>Home</h1>',
    "src/pages/css/styles.css":
      ":root { --color-accent: #b4512c; --space-3: 1rem; }",
  });
  const answer = await run("write_component", {
    name: "promo-band",
    html: '<style>.band { color: #b4512c; padding: 1rem; }</style><section class="band">Sale</section>',
  });
  expect(answer).toBe(
    [
      "Wrote the component <promo-band>.",
      "Warnings (written anyway; fix these):",
      "- token-value: line 1: #b4512c is the site's token --color-accent. Write var(--color-accent).",
      "- token-value: line 1: 1rem is the site's token --space-3. Write var(--space-3).",
    ].join("\n"),
  );
  expect(
    readFileSync(
      join(project.root, "src/components/promo-band/promo-band.html"),
      "utf8",
    ),
  ).toContain("#b4512c");
  expect(
    await run("edit_component", {
      name: "promo-band",
      find: "color: #b4512c; padding: 1rem;",
      replace: "color: var(--color-accent); padding: var(--space-3);",
    }),
  ).toBe("Changed the component <promo-band>.");
});

test("render_page's reply stays under Copilot CLI's 20 KB tool output, quotes and all", () => {
  // fix1 trials: a page cut at 20,000 characters made a 20.3 KB reply,
  // which Copilot CLI saved to a file the agent could not read.
  const html = '<a href="/x" class="y">"quoted"</a>\n'.repeat(2000);
  const reply = renderedReply(200, html);
  expect(reply.length).toBeLessThanOrEqual(MAX_RENDERED_REPLY);
  expect(Buffer.byteLength(reply)).toBeLessThan(20_000);
  const parsed = JSON.parse(reply);
  expect(parsed.status).toBe(200);
  expect(
    parsed.html.endsWith(`… (cut: ${html.length} characters in all)`),
  ).toBe(true);
  // A short page is whole.
  expect(JSON.parse(renderedReply(404, "<p>Gone</p>"))).toEqual({
    status: 404,
    html: "<p>Gone</p>",
  });
});

test("the navigator's tools: list_pages, list_routes, open_page, with their guards", async () => {
  const { project, run } = setup({
    "src/pages/about.html": "<h1>About</h1>",
    "src/pages/journal/[slug]/index.html": "<article></article>",
    "src/pages/404.html": "<h1>Not here</h1>",
    "dist/journal/the-winter-list/index.html": "",
  });
  const tree = JSON.parse(await run("list_pages"));
  expect(tree.rows.map((row: { name: string }) => row.name)).toEqual([
    "Home",
    "About",
    // journal/ holds only the template, so its row stands for the folder.
    "Pages in Journal",
    "Page not found",
  ]);
  expect(
    JSON.parse(await run("list_pages", { limit: 1, offset: 1 })).rows,
  ).toHaveLength(1);
  const routes = JSON.parse(
    await run("list_routes", { template: "journal/[slug]/index.html" }),
  );
  expect(routes).toMatchObject({
    total: 1,
    routes: [{ url: "/journal/the-winter-list/", name: "The winter list" }],
  });
  expect(
    await run("open_page", {
      page: "journal/[slug]/index.html",
      route: "/journal/the-winter-list/",
    }),
  ).toMatch(
    /^Opened journal\/\[slug\]\/index\.html at \/journal\/the-winter-list\/ in frame f2\./,
  );
  expect(
    JSON.parse(
      readFileSync(join(project.root, ".bascik/studio/opened.json"), "utf8"),
    ),
  ).toMatchObject({ frame: "f2" });
  expect(await run("open_page", { page: "index.html" })).toMatch(
    /^Showed index\.html at \/ in frame f1\./,
  );
  await expect(run("open_page", { page: "../x.html" })).rejects.toThrow(
    /not a page of this site/,
  );
  await expect(run("list_routes", { template: "about.html" })).rejects.toThrow(
    /not one of this site's dynamic routes/,
  );
});

test("write_file creates and replaces files in the project's reach, and refuses the rest", async () => {
  const { project, run } = setup();
  expect(
    await run("write_file", {
      path: "scripts/llms-txt.ts",
      source: "// a",
      version: "",
    }),
  ).toMatch(/^Created scripts\/llms-txt\.ts\./);
  expect(
    await run("write_file", {
      path: "scripts/llms-txt.ts",
      source: "// b",
      version: textHash("// a"),
    }),
  ).toMatch(/^Replaced scripts\/llms-txt\.ts\./);
  expect(readFileSync(join(project.root, "scripts/llms-txt.ts"), "utf8")).toBe(
    "// b",
  );
  expect(await run("read_file", { path: "scripts/llms-txt.ts" })).toBe("// b");
  for (const path of [".env", "node_modules/a.js", "dist/a.html", "../x.ts"]) {
    await expect(
      run("write_file", { path, source: "x" }),
      path,
    ).rejects.toThrow(/not a (text )?file the studio can reach/);
  }
  // Without src/, a page, component or form handler still goes where the site
  // looks, and the answer names that file.
  for (const [path, at] of [
    ["pages/tours.html", "src/pages/tours.html"],
    ["components/a-b/a-b.html", "src/components/a-b/a-b.html"],
    ["api/contact.ts", "src/api/contact.ts"],
    ["Pages/hours.html", "src/pages/hours.html"],
  ] as const) {
    expect(await run("write_file", { path, source: "x" })).toContain(
      `Created ${at}.`,
    );
    expect(existsSync(join(project.root, path)), path).toBe(false);
  }
  const files = JSON.parse(await run("list_files", { all: true }));
  expect(files).toContain("scripts/llms-txt.ts");
  expect(files).toContain("src/pages/index.html");
});

test("write_file puts pages, components and form handlers where the project keeps them", async () => {
  const directory = (named: object) =>
    `export default { directory: ${JSON.stringify(named)} };`;
  const contact = "api/contact.ts";
  const band = "components/hero-band/hero-band.html";
  for (const [config, roots, there, path, at] of [
    // Named at the top level, with the folder not made yet.
    [directory({ api: "api" }), undefined, [], contact, contact],
    [directory({ api: "api" }), undefined, [], "API/contact.ts", contact],
    ["", ["components"], [], band, band],
    ["", ["components"], [], `C${band.slice(1)}`, band],
    // Under another name.
    [
      directory({ api: "handlers" }),
      undefined,
      [],
      contact,
      "handlers/contact.ts",
    ],
    ["", ["widgets"], [], band, "widgets/hero-band/hero-band.html"],
    ["", ["../shared"], [], band, "../shared/hero-band/hero-band.html"],
    // The dev server reads the dev export first.
    [
      `export const dev = { directory: { api: "api" } };\n${directory({ api: "src/api" })}`,
      undefined,
      [],
      contact,
      contact,
    ],
    // A root inside a folder of that name: only what is in the root stays.
    ["", ["src/components", "components/shared"], [], band, `src/${band}`],
    [
      "",
      ["src/components", "components/shared"],
      ["components/shared/a-b/a-b.html"],
      band,
      `src/${band}`,
    ],
    [
      "",
      ["src/components", "components/shared"],
      [],
      "components/shared/c-d/c-d.html",
      "components/shared/c-d/c-d.html",
    ],
    // A folder of that name that is something else is left alone.
    ["", undefined, ["api/old.ts"], contact, contact],
    // A config that does not load is the dev server's error to show.
    ["throw new Error('x');", undefined, [], contact, `src/${contact}`],
  ] as [string, string[] | undefined, string[], string, string][]) {
    const project = testProject(
      Object.fromEntries([
        ...(config ? [["bascik.config.mjs", config]] : []),
        ...there.map((file) => [file, ""]),
      ]),
      roots,
    );
    const answer = await studioTools(project)
      .find((each) => each.name === "write_file")!
      .run({ path, source: "x" });
    expect(answer, `${config} ${roots} ${path}`).toMatchObject({
      text: expect.stringContaining(`Created ${at}.`),
    });
    expect(existsSync(join(project.root, at)), at).toBe(true);
  }
});

test("write_file replaces the file a path already names, also beside the folder the site reads", async () => {
  for (const [config, roots, path] of [
    [
      'export default { directory: { api: "api/v1" } };',
      undefined,
      "api/helpers.ts",
    ],
    ["", ["components/shared"], "components/tokens.ts"],
  ] as [string, string[] | undefined, string][]) {
    const project = testProject(
      { ...(config ? { "bascik.config.mjs": config } : {}), [path]: "old" },
      roots,
    );
    const answer = await studioTools(project)
      .find((each) => each.name === "write_file")!
      .run({ path, source: "new", version: textHash("old") });
    expect(answer).toMatchObject({
      text: expect.stringContaining(`Replaced ${path}.`),
    });
    expect(readFileSync(join(project.root, path), "utf8")).toBe("new");
  }
});

test("a component root outside the project refuses names starting with . too", async () => {
  const project = testProject({}, ["../shared"]);
  const write = studioTools(project).find(
    (each) => each.name === "write_file",
  )!;
  for (const path of [
    "../shared/.env.json",
    "../shared/a/.git/x.json",
    "../shared//x.ts",
    "components/.env.json",
    "components/./x.ts",
    "../shared/node_modules/x.ts",
  ]) {
    await expect(write.run({ path, source: "x" }), path).rejects.toThrow(
      /not a text file the studio can reach/,
    );
  }
});

test("every file list_files names in a component root outside the project can be read", async () => {
  const project = testProject(
    {
      "src/pages/.well-known/security.txt": "x",
      "../shared/hero-band/links.ts": "x",
      "../shared/hero-band/dist/kept.ts": "x",
      "../shared/hero-band/.storybook/main.ts": "x",
      "../shared/.env.json": "{}",
      "../shared/node_modules/left/index.js": "x",
      "../shared/dist/index.js": "x",
    },
    ["../shared"],
  );
  const tools = studioTools(project);
  const run = (name: string, input: Record<string, unknown>) =>
    tools.find((each) => each.name === name)!.run(input);
  for (const all of [false, true]) {
    const listed: string[] = JSON.parse(
      (await run("list_files", { all })) as string,
    );
    expect(listed.filter((file) => file.startsWith("../"))).toEqual([
      "../shared/hero-band/dist/kept.ts",
      "../shared/hero-band/links.ts",
    ]);
    expect(listed.join()).not.toContain(".well-known");
    for (const path of listed) await run("read_file", { path });
  }
});

test("write_file names a file by the folder the site reads, whatever its capitals", async () => {
  const project = testProject({ "components/hero-band/hero-band.html": "a" }, [
    "components",
  ]);
  expect(await forNewFile(project, "Components/hero-band/hero-band.html")).toBe(
    "components/hero-band/hero-band.html",
  );
});

test("explain_block says what made the selected block", async () => {
  const { project, run } = setup({
    "src/pages/about.html":
      '<main>\n  <section>\n    <script data-bascik-stream>export default async () => "";</script>\n  </section>\n</main>',
  });
  await expect(run("explain_block")).rejects.toThrow(/No element is selected/);
  const at = "src/pages/about.html:2:3";
  const { version } = await describeElement(project, at);
  await saveSelection(project, { frame: "f1", at, version });
  expect(JSON.parse(await run("explain_block"))).toMatchObject({
    kind: "stream",
    plain: "Some of it arrives after the page appears.",
    file: "src/pages/about.html",
    scripts: [{ kind: "stream", line: 3 }],
  });
});

test("the instructions' essential rules are in their first 512 characters, which every client shows", async () => {
  const { STUDIO_INSTRUCTIONS } = await import("./tools.ts");
  const head = STUDIO_INSTRUCTIONS.slice(0, 512);
  for (const rule of [
    // An agent that asks before it reads a tool's description must know it
    // here (conduct trials): the work first, the questions after.
    "Do all they ask, and only that, in one go; leave a plain gap for a fact you lack, then ask",
    "plain words",
    "open_page",
    "Never write a style attribute",
    "review findings",
    "list_pages",
  ]) {
    expect(head, rule).toContain(rule);
  }
});

test("every new tool's description says what to tell the person after", () => {
  const { tools } = setup();
  for (const name of [
    "open_page",
    "build_site",
    "explain_block",
    "write_file",
    "edit_file",
    "list_pages",
    "list_routes",
    "read_file",
  ]) {
    expect(tools.find((tool) => tool.name === name)!.description, name).toMatch(
      /[Tt]ell the person/,
    );
  }
});

test("build_site says a site it builds may still need its web address to publish", () => {
  const { tools } = setup();
  expect(
    tools.find((tool) => tool.name === "build_site")!.description,
  ).toContain("publishing can still stop until BASCIK_SITE_URL is set");
});

test("set_tokens says how a design from another tool comes in: tokens first, never that tool's code", () => {
  const tool = studioTools(testProject({})).find(
    (each) => each.name === "set_tokens",
  )!;
  expect(tool.description).toContain("Given a design made in another tool");
  expect(tool.description).toContain("never paste that tool's generated code");
});
