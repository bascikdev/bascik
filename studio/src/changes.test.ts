import { expect, test } from "vitest";
import { lastChange, noteChange, pagesOf } from "./changes.ts";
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
