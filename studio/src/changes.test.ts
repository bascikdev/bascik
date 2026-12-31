import { expect, test } from "vitest";
import { lastChange, noteChange, pagesOf } from "./changes.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_CHANGE_MARKS } from "./changes.ts";
import { withSaves } from "./saves.ts";
import { testProject } from "./test-project.ts";
import { studioTools } from "./tools.ts";

const project = () =>
  testProject(
    {
      "src/pages/index.html": "<site-header></site-header><book-card />",
      "src/pages/about.html": "<site-header></site-header>",
      "src/pages/css/styles.css": ":root { --x: 1px; }",
      "src/components/book-card/book-card.html": "<article>Book</article>",
      "../shared/site-header/site-header.html": "<header>Shop</header>",
      "../shared/site-header/links.ts": "export const links = [];",
    },
    ["src/components", "../shared"],
  );

test("a change names the pages it affects, by the rule in changes.ts", async () => {
  const p = project();
  expect(await pagesOf(p, ["src/pages/about.html"])).toEqual(["about.html"]);
  expect(await pagesOf(p, ["src/components/book-card/book-card.html"])).toEqual(
    ["index.html"],
  );
  // A file beside a shared component: every page that uses it.
  expect(await pagesOf(p, ["../shared/site-header/links.ts"])).toEqual([
    "about.html",
    "index.html",
  ]);
  // A global stylesheet names no page.
  expect(await pagesOf(p, ["src/pages/css/styles.css"])).toEqual([]);
});

test("an agent's write is recorded once per change, and a change to no page is not", async () => {
  const p = project();
  expect(await lastChange(p)).toBeNull();
  await noteChange(p, ["src/pages/css/styles.css"]);
  expect(await lastChange(p)).toBeNull();
  const write = studioTools(p).find((tool) => tool.name === "edit_page")!;
  await write.run({
    page: "about.html",
    find: "<site-header>",
    replace: "<site-header >",
  });
  const first = await lastChange(p);
  expect(first?.pages).toEqual(["about.html"]);
  const component = studioTools(p).find(
    (tool) => tool.name === "edit_component",
  )!;
  await component.run({ name: "site-header", find: "Shop", replace: "Books" });
  const second = await lastChange(p);
  expect(second?.pages).toEqual(["about.html", "index.html"]);
  expect(second?.id).not.toBe(first?.id);
});

test("a change names where on the page it was, when the tool's writes are kept", async () => {
  const p = project();
  const edit = studioTools(p).find((tool) => tool.name === "edit_page")!;
  const run = async () =>
    edit.run({
      page: "about.html",
      find: "<site-header>",
      replace: '<site-header class="top">',
    });
  // As the MCP server runs a tool: its writes are kept while it runs.
  await withSaves("edit_page", undefined, run, () => undefined);
  const change = await lastChange(p);
  expect(change?.pages).toEqual(["about.html"]);
  expect(change?.marks).toHaveLength(1);
  expect(change?.marks[0]).toMatch(/^src\/pages\/about\.html:\d+:\d+$/);
  // Not kept (a tool run outside the server): the page is named, no place.
  await edit.run({
    page: "about.html",
    find: '<site-header class="top">',
    replace: "<site-header>",
  });
  expect((await lastChange(p))?.marks).toEqual([]);
});

test("a change file from before places were kept, or with too many, reads safely", async () => {
  const p = project();
  const file = join(p.root, ".bascik", "studio", "changed.json");
  mkdirSync(join(p.root, ".bascik", "studio"), { recursive: true });
  writeFileSync(file, JSON.stringify({ id: "1", at: "x", pages: ["a.html"] }));
  expect((await lastChange(p))?.marks).toEqual([]);
  writeFileSync(
    file,
    JSON.stringify({
      id: "2",
      at: "x",
      pages: ["a.html"],
      marks: [1, null, ...Array.from({ length: 60 }, (_, i) => `f:${i}:1`)],
    }),
  );
  const marks = (await lastChange(p))!.marks;
  expect(marks).toHaveLength(MAX_CHANGE_MARKS);
  expect(marks[0]).toBe("f:0:1");
});
