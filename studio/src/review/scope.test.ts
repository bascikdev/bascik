import { expect, test } from "vitest";
import { pagesUsing, scopeOf } from "./scope.ts";
import { testProject } from "../test-project.ts";

const project = () =>
  testProject(
    {
      "src/pages/index.html":
        "<site-header></site-header><hero-band></hero-band>",
      "src/pages/about.html": "<site-header></site-header><about-text />",
      "src/pages/blog.html": "<page-shell></page-shell>",
      "src/components/hero-band/hero-band.html": "<section>Hi</section>",
      "src/components/about-text/about-text.html": "<p>About</p>",
      // Used by blog.html only through page-shell.
      "src/components/page-shell/page-shell.html":
        "<div><site-footer></site-footer></div>",
      "../shared/site-header/site-header.html": "<header>Shop</header>",
      "../shared/site-footer/site-footer.html": "<footer>©</footer>",
    },
    ["src/components", "../shared"],
  );

test("components are counted by the pages that use them, through other components", async () => {
  const using = await pagesUsing(project());
  expect([...using.get("site-header")!].sort()).toEqual([
    "about.html",
    "index.html",
  ]);
  expect([...using.get("site-footer")!]).toEqual(["blog.html"]);
  expect([...using.get("hero-band")!]).toEqual(["index.html"]);
});

test("each finding's file gets the scope the rule states", async () => {
  const p = project();
  const using = await pagesUsing(p);
  const of = (file: string | null) => scopeOf(p, "index.html", file, using);
  expect(of("src/pages/index.html")).toEqual({
    scope: "this page",
    usedByPages: null,
  });
  expect(of(null)).toEqual({ scope: "this page", usedByPages: null });
  // Only index.html uses hero-band: its finding is this page's job.
  expect(of("src/components/hero-band/hero-band.html")).toEqual({
    scope: "this page",
    usedByPages: 1,
  });
  // Used by another page only: still a component other pages use.
  expect(
    scopeOf(
      p,
      "index.html",
      "src/components/about-text/about-text.html",
      using,
    ),
  ).toEqual({ scope: "shared", usedByPages: 1 });
  // A component folder the config names is the project's own, outside its
  // folder too: the fix goes in the component (owner, 11 Dec 2026).
  expect(of("../shared/site-header/site-header.html")).toEqual({
    scope: "shared",
    usedByPages: 2,
  });
  // Outside the folder and every named component folder: another site's.
  expect(of("../elsewhere/widget/widget.html")).toEqual({
    scope: "outside the project",
    usedByPages: null,
  });
  expect(of("src/lib/other.html")).toEqual({
    scope: "shared",
    usedByPages: null,
  });
});

test("a component used by several pages is shared, with how many", async () => {
  const p = testProject({
    "src/pages/index.html": "<book-card />",
    "src/pages/about.html": "<book-card />",
    "src/pages/shop.html": "<book-card />",
    "src/components/book-card/book-card.html": "<article>Book</article>",
  });
  expect(
    scopeOf(
      p,
      "index.html",
      "src/components/book-card/book-card.html",
      await pagesUsing(p),
    ),
  ).toEqual({ scope: "shared", usedByPages: 3 });
});
