import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  blocksOf,
  comparePage,
  compareSources,
  comparisonText,
  MAX_BLOCKS,
  noteDraft,
  originalOf,
  promoteDraft,
} from "./compare.ts";
import { copyPage, listPages } from "./project.ts";
import { testProject } from "./test-project.ts";

const page = (body: string, title = "Staff picks") => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
    <meta name="description" content="Books the staff liked." />
  </head>
  <body>
    <site-header />
    <main>
${body}
    </main>
    <site-footer />
  </body>
</html>
`;
const card = (title: string) =>
  `      <book-card data-bascik-prop-title="${title}" data-bascik-prop-author="Ada Okafor" />`;
const BASE = page(
  [
    "      <h1>Staff picks</h1>",
    card("Dune"),
    card("Emma"),
    card("Ulysses"),
  ].join("\n"),
);
const compare = (after: string, before = BASE) =>
  compareSources(
    before,
    "src/pages/index.html",
    after,
    "src/pages/drafts/index-1.html",
  );
const kinds = (after: string) =>
  compare(after).changes.map((each) => `${each.kind} ${each.what}`);

test("a page's blocks are the children of body, and of main", () => {
  expect(blocksOf(BASE).map((each) => each.element.tag)).toEqual([
    "site-header",
    "h1",
    "book-card",
    "book-card",
    "book-card",
    "site-footer",
  ]);
  // No body: the top-level elements. Scripts and styles are not blocks.
  expect(
    blocksOf("<h1>A</h1><script>1</script><p>B</p>").map((b) => b.element.tag),
  ).toEqual(["h1", "p"]);
});

test("the same but for white space is the same", () => {
  expect(compare(BASE.replace(/\n {6}/g, "\n\t"))).toEqual({
    same: true,
    changes: [],
  });
});

test("a changed block says what differs, where it is and where it was", () => {
  const result = compare(BASE.replace('title="Emma"', 'title="Persuasion"'));
  expect(result.same).toBe(false);
  expect(result.changes).toEqual([
    {
      kind: "changed",
      what: '<book-card> "Persuasion"',
      tag: "book-card",
      words: "Persuasion",
      detail: 'title: "Emma" is now "Persuasion"',
      plain: 'Title: "Emma" is now "Persuasion"',
      at: "src/pages/drafts/index-1.html:13:7",
      was: "src/pages/index.html:13:7",
    },
  ]);
  expect(
    compare(BASE.replace("<h1>Staff picks</h1>", "<h1>Our picks</h1>"))
      .changes[0],
  ).toMatchObject({
    kind: "changed",
    what: '<h1> "Our picks"',
    detail: 'text: "Staff picks" is now "Our picks"',
  });
});

test("added, removed and moved blocks are told apart", () => {
  expect(kinds(BASE.replace(card("Emma") + "\n", ""))).toEqual([
    'removed <book-card> "Emma"',
  ]);
  expect(
    kinds(
      BASE.replace(card("Emma"), card("Emma") + "\n" + card("Middlemarch")),
    ),
  ).toEqual(['added <book-card> "Middlemarch"']);
  // Ulysses first: the same block, in another place.
  const moved = BASE.replace("\n" + card("Ulysses"), "").replace(
    card("Dune"),
    card("Ulysses") + "\n" + card("Dune"),
  );
  expect(kinds(moved)).toEqual(['moved <book-card> "Ulysses"']);
  // A different kind of block in the same place is one removed, one added.
  expect(kinds(BASE.replace(card("Emma"), "      <p>Sold out.</p>"))).toEqual([
    'added <p> "Sold out."',
    'removed <book-card> "Emma"',
  ]);
});

test("the title and description are compared, and a difference found nowhere else is said", () => {
  expect(
    compare(BASE.replace("<title>Staff picks", "<title>Picks")).changes,
  ).toEqual([
    {
      kind: "changed",
      what: "The page's title",
      detail: '"Staff picks" is now "Picks"',
      at: "src/pages/drafts/index-1.html:5:5",
      was: "src/pages/index.html:5:5",
    },
  ]);
  expect(
    compare(BASE.replace("Books the staff liked.", "Our favorites."))
      .changes[0],
  ).toMatchObject({ what: "The page's description" });
  const result = compare(
    BASE.replace(
      '<meta charset="utf-8" />',
      '<meta charset="utf-8" /><link rel="stylesheet" href="/x.css" />',
    ),
  );
  expect(result.same).toBe(false);
  expect(result.changes).toEqual([
    expect.objectContaining({
      what: "The page's code outside its blocks",
      at: null,
    }),
  ]);
});

test("values with $ tokens, quotes and long text are shown as written, cut to length", () => {
  const long = "A".repeat(80);
  const result = compare(
    BASE.replace('title="Dune"', () => `title="$1 $& &quot;${long}"`),
  );
  expect(result.changes[0]!.detail).toBe(
    `title: "Dune" is now "$1 $& "${"A".repeat(32)}…"`,
  );
});

test("too many blocks is refused with the counts", () => {
  const many = page(
    Array.from({ length: MAX_BLOCKS + 1 }, (_, i) => `<p>${i}</p>`).join("\n"),
  );
  expect(() => compare(many)).toThrow(
    `A page with more than ${MAX_BLOCKS} blocks is not compared here (these have 6 and ${MAX_BLOCKS + 3}).`,
  );
});

test("a draft is compared with the page it was copied from, noted or by name", async () => {
  const project = testProject({
    "src/pages/index.html": BASE,
    "src/pages/blog/index.html": page("      <h1>Blog</h1>", "Blog"),
    "src/pages/about.html": page("      <h1>About</h1>", "About"),
  });
  // By name: about has one page; index has two, so nothing is guessed.
  const about = await copyPage(project, "about.html");
  expect(about).toBe("drafts/about-1.html");
  expect(await originalOf(project, about, await listPages(project))).toBe(
    "about.html",
  );
  const blog = await copyPage(project, "blog/index.html");
  expect(await originalOf(project, blog, await listPages(project))).toBeNull();
  await expect(
    comparePage(project, blog, await listPages(project)),
  ).rejects.toThrow(
    "drafts/index-1.html is not a copy of another page that the studio knows of, so there is nothing to compare it with. Name the page to compare it with.",
  );
  // Noted: the note decides.
  await noteDraft(project, blog, "blog/index.html");
  expect(await originalOf(project, blog, await listPages(project))).toBe(
    "blog/index.html",
  );
  expect(await comparePage(project, blog, await listPages(project))).toEqual({
    draft: blog,
    page: "blog/index.html",
    same: true,
    changes: [],
  });
  // A page that is no draft has no original, and none compares with itself.
  expect(
    await originalOf(project, "about.html", await listPages(project)),
  ).toBeNull();
  await expect(
    comparePage(project, about, await listPages(project), about),
  ).rejects.toThrow("A page is not compared with itself.");
  // A note that cannot be read is no note.
  writeFileSync(join(project.root, ".bascik/studio/drafts.json"), "{nope");
  expect(await originalOf(project, blog, await listPages(project))).toBeNull();
  expect(await originalOf(project, about, await listPages(project))).toBe(
    "about.html",
  );
});

test("using a draft replaces its page and deletes the draft", async () => {
  const project = testProject({ "src/pages/about.html": BASE });
  const draft = await copyPage(project, "about.html");
  await noteDraft(project, draft, "about.html");
  const changed = BASE.replace("<h1>Staff picks</h1>", "<h1>Our picks</h1>");
  writeFileSync(join(project.root, "src/pages", draft), changed);
  const result = await comparePage(project, draft, await listPages(project));
  expect(comparisonText(result)).toBe(
    [
      "drafts/about-1.html against about.html: 1 difference.",
      '- changed: <h1> "Our picks" (text: "Staff picks" is now "Our picks") at src/pages/drafts/about-1.html:11:7',
      "Components are shared by both pages, so a change inside a component is not listed: it shows on both.",
    ].join("\n"),
  );
  expect(await promoteDraft(project, draft, await listPages(project))).toBe(
    "about.html",
  );
  expect(readFileSync(join(project.root, "src/pages/about.html"), "utf8")).toBe(
    changed,
  );
  expect(existsSync(join(project.root, "src/pages", draft))).toBe(false);
  await expect(
    promoteDraft(project, "about.html", await listPages(project)),
  ).rejects.toThrow("about.html is not a copy of another page");
  await expect(
    promoteDraft(project, "about.html", await listPages(project), "about.html"),
  ).rejects.toThrow("The draft and the page are the same.");
});

test("only a draft replaces a page: another page named as the draft is refused, nothing deleted", async () => {
  const project = testProject({
    "src/pages/index.html": BASE,
    "src/pages/about.html": BASE.replace("Staff picks", "About"),
    "src/pages/drafts/idea.html": BASE.replace("Staff picks", "Idea"),
  });
  const file = (name: string) => join(project.root, "src/pages", name);
  await expect(
    promoteDraft(project, "index.html", await listPages(project), "about.html"),
  ).rejects.toThrow(
    "index.html is not a draft (it is not under drafts/ and was not made as a copy), so it does not replace about.html: using it would delete index.html.",
  );
  expect(existsSync(file("index.html"))).toBe(true);
  expect(readFileSync(file("about.html"), "utf8")).toContain("About");
  // A page kept under drafts/ by hand is a draft, with its page named.
  expect(
    await promoteDraft(
      project,
      "drafts/idea.html",
      await listPages(project),
      "about.html",
    ),
  ).toBe("about.html");
  expect(readFileSync(file("about.html"), "utf8")).toContain("Idea");
});

test("what differs is also said in plain words", () => {
  const link = (attributes: string) => `<body><a ${attributes}>Read</a></body>`;
  expect(
    compareSources(
      link('href="/a" data-bascik-prop-call-to-action="Go" data-x="1"'),
      "a.html",
      link('href="/b" data-bascik-prop-call-to-action="Read on" data-x="2"'),
      "b.html",
    ).changes[0],
  ).toMatchObject({
    detail:
      'href: "/a" is now "/b"; call-to-action: "Go" is now "Read on"; data-x: "1" is now "2"',
    plain:
      'Goes to: "/a" is now "/b"; Call to action: "Go" is now "Read on"; A setting in its code (data-x): "1" is now "2"',
  });
  expect(
    compareSources(
      "<body><p>a</p></body>",
      "a.html",
      "<body><p>b</p></body>",
      "b.html",
    ).changes[0],
  ).toMatchObject({ plain: 'Its words: "a" is now "b"' });
});

test("a prop emptied is told from one not given; another attribute needs no value", () => {
  const card = (attributes: string) =>
    `<body><book-card ${attributes}></book-card></body>`;
  const detail = (before: string, after: string) =>
    compareSources(card(before), "a.html", card(after), "b.html").changes[0]!
      .detail;
  expect(detail("data-bascik-prop-title", 'data-bascik-prop-title=""')).toBe(
    'title added: ""',
  );
  expect(detail("", "hidden")).toBe('hidden added: ""');
});

test("a difference outside the blocks is said even when blocks changed too", () => {
  const before = "<body><p>a</p><script>one()</script></body>";
  const after = "<body><p>b</p><script>two()</script></body>";
  expect(
    compareSources(before, "a.html", after, "b.html").changes.map(
      (each) => each.what,
    ),
  ).toEqual(['<p> "b"', "The page's code outside its blocks"]);
  // A robots rule added to the head, with a block changed.
  const robots = compare(
    BASE.replace(
      '<meta charset="utf-8" />',
      () => '<meta charset="utf-8" /><meta name="robots" content="noindex" />',
    ).replace("<h1>Staff picks</h1>", "<h1>Picks</h1>"),
  );
  expect(robots.changes.map((each) => each.what)).toEqual([
    '<h1> "Picks"',
    "The page's code outside its blocks",
  ]);
  // Blocks only: no such line.
  expect(
    compare(BASE.replace("<h1>Staff picks</h1>", "<h1>Picks</h1>")).changes,
  ).toHaveLength(1);
});

test("an empty main lists its new blocks; text is shown as it reads; many attributes are counted", () => {
  expect(
    compareSources(
      "<body><main></main></body>",
      "a.html",
      "<body><main><p>Tom &amp; Jerry &#8212; &lt;live&gt;</p></main></body>",
      "b.html",
    ).changes,
  ).toEqual([
    expect.objectContaining({
      kind: "added",
      what: '<p> "Tom & Jerry — <live>"',
    }),
  ]);
  expect(
    compareSources(
      '<body><a href="/a" id="a" title="a" rel="a" lang="en">x</a></body>',
      "a.html",
      '<body><a href="/b" id="b" title="b" rel="b" lang="fr">x</a></body>',
      "b.html",
    ).changes[0]!.detail,
  ).toBe(
    'href: "/a" is now "/b"; id: "a" is now "b"; title: "a" is now "b"; and 2 more',
  );
  // An <svg>'s <title> is not the page's title.
  expect(
    compareSources(
      "<body><svg><title>One</title></svg></body>",
      "a.html",
      "<body><svg><title>Two</title></svg></body>",
      "b.html",
    ).changes.map((each) => each.what),
  ).toEqual(['<svg> "Two"']);
});

test("a note is dropped with its draft, and names that could be two pages are not guessed", async () => {
  const project = testProject({
    "src/pages/pricing.html": BASE,
    "src/pages/plan.html": BASE,
    "src/pages/plan-2.html": BASE,
    "src/pages/contact.html": BASE,
  });
  const pages = () => listPages(project);
  const file = (name: string) => join(project.root, "src/pages", name);
  // Used: the note goes, so a page made later under the draft's name is
  // not taken for a copy of pricing.html.
  const draft = await copyPage(project, "pricing.html", "drafts/x.html");
  await noteDraft(project, draft, "pricing.html");
  await promoteDraft(project, draft, await pages());
  writeFileSync(file("drafts/x.html"), BASE);
  expect(await originalOf(project, "drafts/x.html", await pages())).toBeNull();
  // drafts/plan-1.html may be plan.html's or plan-2.html's: no guess.
  const plan = await copyPage(project, "plan-2.html");
  expect(plan).toBe("drafts/plan-1.html");
  expect(await originalOf(project, plan, await pages())).toBeNull();
  // A note that names no page, or nothing a page can be named, is no note:
  // the name decides.
  const contact = await copyPage(project, "contact.html");
  for (const noted of ["gone.html", "../../../etc/x.html", "constructor"]) {
    writeFileSync(
      join(project.root, ".bascik/studio/drafts.json"),
      JSON.stringify({ [contact]: noted }),
    );
    expect(await originalOf(project, contact, await pages())).toBe(
      "contact.html",
    );
  }
  expect(await originalOf(project, "constructor", await pages())).toBeNull();
  // A second note keeps the first while its draft is there, and drops it
  // once the draft is gone.
  await noteDraft(project, contact, "contact.html");
  await noteDraft(project, plan, "plan-2.html");
  const read = () =>
    JSON.parse(
      readFileSync(join(project.root, ".bascik/studio/drafts.json"), "utf8"),
    );
  expect(read()).toEqual({ [contact]: "contact.html", [plan]: "plan-2.html" });
  expect(await originalOf(project, plan, await pages())).toBe("plan-2.html");
  await promoteDraft(project, plan, await pages());
  expect(read()).toEqual({ [contact]: "contact.html" });
  // Using a draft whose page or own file is gone is refused, nothing lost.
  await expect(
    promoteDraft(project, contact, await pages(), "gone.html"),
  ).rejects.toThrow("There is no page gone.html.");
  expect(existsSync(file(contact))).toBe(true);
  await expect(
    promoteDraft(project, "drafts/none.html", await pages(), "contact.html"),
  ).rejects.toThrow();
  expect(readFileSync(file("contact.html"), "utf8")).toBe(BASE);
});
