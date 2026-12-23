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

test("a tag in a comment is not a use; one a build script returns, or in a template, is", async () => {
  const p = testProject({
    "src/pages/index.html": `<!-- <book-card /> was here -->
<!--
  <template><book-card /></template>
-->
<page-shell />`,
    "src/pages/list.html": `<script data-bascik-build>
  return books.map((book) => \`<book-card data-bascik-prop-title="\${book}" />\`).join("");
</script>`,
    "src/pages/later.html": "<template><book-card /></template>",
    // The note at the top of a component names its own tag and others.
    "src/components/page-shell/page-shell.html":
      "<!-- @bascik\nGoes well with <book-card />.\n-->\n<main></main>",
    "src/components/book-card/book-card.html": "<article>Book</article>",
  });
  const using = await pagesUsing(p);
  expect([...using.get("book-card")!].sort()).toEqual([
    "later.html",
    "list.html",
  ]);
  expect([...using.get("page-shell")!]).toEqual(["index.html"]);
});

test("a <!-- in a script, a style or an attribute hides nothing after it", async () => {
  const p = testProject({
    "src/pages/script.html": `<script>const open = "<!--";</script><book-card /><!-- end -->`,
    "src/pages/style.html": `<style>p::before { content: "<!--"; }</style><book-card /><!-- end -->`,
    "src/pages/attribute.html": `<p title="<!--"></p><book-card /><!-- end -->`,
    "src/components/book-card/book-card.html": "<article>Book</article>",
  });
  expect([...(await pagesUsing(p)).get("book-card")!].sort()).toEqual([
    "attribute.html",
    "script.html",
    "style.html",
  ]);
});
