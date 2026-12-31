import { expect, test } from "vitest";
import {
  comparePages,
  isErrorPage,
  routeMatches,
  routeOf,
  sortPages,
  templateFor,
  TEMPLATE_NAME,
} from "./page-order.ts";

test("Home first, error pages last, the rest by URL (the starter site)", () => {
  expect(
    sortPages([
      "404.html",
      "about.html",
      "blog/[slug]/index.html",
      "blog/index.html",
      "blog/tags/[tag]/index.html",
      "blog/tags/index.html",
      "contact.html",
      "index.html",
    ]),
  ).toEqual([
    "index.html",
    "about.html",
    "blog/index.html",
    "blog/tags/index.html",
    "blog/tags/[tag]/index.html",
    "blog/[slug]/index.html",
    "contact.html",
    "404.html",
  ]);
});

test("500 is an error page too; blog/404.html is an ordinary page", () => {
  expect(
    sortPages(["500.html", "blog/404.html", "404.html", "x.html"]),
  ).toEqual(["blog/404.html", "x.html", "404.html", "500.html"]);
  expect(isErrorPage("404.html")).toBe(true);
  expect(isErrorPage("404/index.html")).toBe(false);
  expect(isErrorPage("blog/404.html")).toBe(false);
});

test("a folder's own page comes before what is inside it", () => {
  expect(
    sortPages(["blog/tags/index.html", "blog/a.html", "blog/index.html"]),
  ).toEqual(["blog/index.html", "blog/a.html", "blog/tags/index.html"]);
});

test("[param] after the static pages beside it, [...rest] after [param]", () => {
  expect(
    sortPages([
      "docs/[...rest].html",
      "docs/[page].html",
      "docs/zebra.html",
      "docs/about.html",
    ]),
  ).toEqual([
    "docs/about.html",
    "docs/zebra.html",
    "docs/[page].html",
    "docs/[...rest].html",
  ]);
});

test("code-unit order, not the locale's: a name before its longer forms, digits as text", () => {
  expect(
    sortPages(["b.html", "a-2.html", "a.html", "a-10.html", "B.html"]),
  ).toEqual(["B.html", "a.html", "a-10.html", "a-2.html", "b.html"]);
});

test("two files for one URL sort by file name, so the order is total", () => {
  expect(sortPages(["about/index.html", "about.html"])).toEqual([
    "about.html",
    "about/index.html",
  ]);
  expect(comparePages("about.html", "about.html")).toBe(0);
});

test("0, 1 and 1000 pages: no error, the same order from any start", () => {
  expect(sortPages([])).toEqual([]);
  expect(sortPages(["about.html"])).toEqual(["about.html"]);
  // A made-up site: 1000 pages over folders up to 4 deep, some dynamic.
  const words = ["blog", "docs", "shop", "[slug]", "a", "b", "index"];
  const pages = new Set<string>(["index.html", "404.html"]);
  for (let i = 0; pages.size < 1000; i++) {
    const depth = 1 + (i % 4);
    const parts = Array.from(
      { length: depth },
      (_, d) => words[(i * 7 + d * 3 + (i >> d)) % words.length]!,
    );
    pages.add(`${parts.join("/")}-${i}.html`);
  }
  const list = [...pages];
  const once = sortPages(list);
  const shuffled = [...list].reverse();
  expect(sortPages(shuffled)).toEqual(once);
  expect(once[0]).toBe("index.html");
  expect(once.at(-1)).toBe("404.html");
  // Every neighbouring pair is in order: the comparison is consistent.
  for (let i = 1; i < once.length; i++) {
    expect(comparePages(once[i - 1]!, once[i]!)).toBeLessThan(0);
  }
});

test("routes: a folder's index is its folder, dynamic parts kept", () => {
  expect(routeOf("index.html")).toBe("/");
  expect(routeOf("blog/index.html")).toBe("/blog/");
  expect(routeOf("blog/[slug]/index.html")).toBe("/blog/[slug]/");
  expect(routeOf("[slug].html")).toBe("/[slug]");
});

test("a URL matches its template, and only its own", () => {
  const template = "blog/[slug]/index.html";
  expect(routeMatches(template, "/blog/hello-world/")).toBe(true);
  expect(routeMatches(template, "/blog/hello-world")).toBe(false);
  expect(routeMatches(template, "/other/hello-world/")).toBe(false);
  expect(routeMatches(template, "/blog/hello-world/extra/")).toBe(false);
  expect(routeMatches("[slug].html", "/hello")).toBe(true);
  expect(routeMatches("docs/[...rest].html", "/docs/a/b")).toBe(true);
  expect(routeMatches("docs/[...rest].html", "/docs")).toBe(false);
  expect(
    templateFor(
      ["blog/[slug]/index.html", "[a]/[b]/index.html"],
      "/blog/hello/",
    ),
  ).toBe("blog/[slug]/index.html");
  expect(templateFor(["blog/[slug]/index.html"], "/shop/x/")).toBeNull();
});

test("template names: brackets allowed, traversal and backslashes refused", () => {
  for (const good of [
    "blog/[slug]/index.html",
    "[slug].html",
    "docs/[...rest].html",
    "[lang]/[page].html",
    "about.html",
  ]) {
    expect(TEMPLATE_NAME.test(good), good).toBe(true);
  }
  for (const bad of [
    "../[slug].html",
    "blog/[slug]/../../index.html",
    "blog\\[slug].html",
    "/blog/[slug].html",
    "blog/[slug]",
    "blog/[sl/ug].html",
    "blog/x[slug].html",
  ]) {
    expect(TEMPLATE_NAME.test(bad), bad).toBe(false);
  }
});
