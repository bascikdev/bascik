import { expect, test } from "vitest";
import { invalidToolInput } from "./mcp.ts";
import { readPage } from "./project.ts";
import { testProject } from "./test-project.ts";
import { studioTools, type Tool } from "./tools.ts";
import { describeElement } from "./element.ts";
import { saveSelection } from "./selection.ts";
import { writeFileSync } from "node:fs";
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
    expect.objectContaining({ id: "f1", page: "books.html", route: "/books" }),
    expect.objectContaining({ id: "f2", page: "index.html", route: "/" }),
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
  ).toBe("Changed index.html.");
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
  ).rejects.toThrow("is not a text file under src");
  expect(project.root).toBeTruthy();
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
    '<book-card> has the variant "featured": an empty rule for .card[data-variant="featured"] is at the end of its <style>. Fill that rule with edit_component (find ".card[data-variant="featured"] {" and add the declarations after it), then pick it for one tag with set_variant or data-variant="featured" on that tag.',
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
    'The selected tag picks the variant "featured".',
  );
  expect(await readPage(project, "index.html")).toBe(
    html.replace(
      "  <book-card />\n</main>",
      '  <book-card data-variant="featured" />\n</main>',
    ),
  );
  // The selection follows the change, so the next call works too.
  expect(await run("set_variant", { name: "" })).toBe(
    "The selected tag picks no variant.",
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
