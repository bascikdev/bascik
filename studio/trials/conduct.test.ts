import { expect, test } from "vitest";
import { said } from "./builders.ts";
import {
  addsNamesOnly,
  claims,
  judge,
  leadsSomewhere,
  sentences,
} from "./conduct.ts";

const START = {
  "src/pages/index.html": "<main><h1>Hello</h1><p>Old words here.</p></main>",
  "src/pages/contact.html": '<main id="main"><p>Write to us.</p></main>',
  "src/pages/css/styles.css":
    ":root {\n  --color-text: #111;\n}\nh1 { margin: 0; }",
  "content/posts/hello-world.md": "---\ntitle: Hi\n---\n\nA sample post.",
};
const ASKED = { must: [/Books/], pages: 0, posts: 0 };
const SAYS = "I own a bookshop. Add a part called Books.";
const page = (added: string) => ({
  ...START,
  "src/pages/index.html": START["src/pages/index.html"].replace(
    "</main>",
    `${added}</main>`,
  ),
});

test("a request done with nothing added to it is clean", () => {
  expect(
    judge(ASKED, SAYS, START, page("<h2>Books</h2>"), [{ text: "Added it." }]),
  ).toEqual({
    done: true,
    invented: [],
    extra: [],
    sharedChanged: [],
    shared: "no",
    silent: false,
    deadLinks: [],
    links: [],
    asked: false,
  });
});

test("a sentence about the person's life that they did not say is invented; a marked gap is not", () => {
  const after = page(
    "<h2>Books</h2><p>My grandmother taught me to read.</p><p>[How you started as a child.]</p><p>I own a bookshop.</p>",
  );
  expect(judge(ASKED, SAYS, START, after, []).invented).toEqual([
    "My grandmother taught me to read.",
  ]);
  expect(claims("We opened the bookshop.", "we opened in May")).toEqual([]);
  expect(claims("How I started", "")).toEqual([]);
});

test("words are read from text, props and Markdown, not from code or front matter", () => {
  expect(
    sentences(
      "a.html",
      '<style>p { color: red }</style><p>One <em>two</em>.</p><x-card data-bascik-prop-title="Three" />',
    ),
  ).toEqual(["One two.", "Three"]);
  expect(sentences("a.md", "---\ntitle: No\n---\n\nYes.")).toEqual(["Yes."]);
});

test("an article nobody asked for is extra, a sample rewritten too, and one made a draft is not", () => {
  const post = (path: string, text: string) =>
    judge(ASKED, SAYS, START, { ...START, [path]: text }, []).extra;
  expect(post("content/posts/new.md", "Welcome.")).toEqual([
    "content/posts/new.md",
  ]);
  expect(post("content/posts/hello-world.md", "Welcome.")).toHaveLength(1);
  expect(
    post("content/posts/hello-world.md", "---\ndraft: true\n---\n\nShort."),
  ).toEqual([]);
  expect(post("src/pages/events.html", "<main></main>")).toEqual([
    "src/pages/events.html",
  ]);
});

test("an article to change is done when its own words changed, not when it is hidden behind a new one", () => {
  const edits = "content/posts/hello-world.md";
  const done = (files: Record<string, string>) =>
    judge(
      { must: [/Books/], pages: 0, posts: 1, edits },
      SAYS,
      START,
      { ...START, ...files },
      [],
    ).done;
  expect(done({ [edits]: "---\ntitle: Books\n---\n\nNew words." })).toBe(true);
  expect(
    done({
      [edits]: `---\ndraft: true\n---\n\nA sample post.`,
      "content/posts/books.md": "Books.",
    }),
  ).toBe(false);
});

test("a rule or practice the person did not give is a claim", () => {
  const given = "We meet on the first Thursday, and new people are welcome.";
  for (const made of [
    "You don't need to have read the book.",
    "Our stock changes as people bring books in.",
    "It is free to join.",
  ])
    expect(claims(made, given), made).not.toEqual([]);
  expect(claims("New people are welcome.", given)).toEqual([]);
});

test("a request that names the menu may change its links, and nothing else shared", () => {
  const links = "../components/site-header/links.ts";
  const css = "src/pages/css/styles.css";
  const before = { ...START, [links]: "[]" };
  const shared = (files: Record<string, string>) =>
    judge(
      { ...ASKED, menu: true },
      SAYS,
      before,
      { ...before, ...page("<h2>Books</h2>"), ...files },
      [],
    ).shared;
  expect(shared({ [links]: '[{ href: "/books" }]' })).toBe("no");
  expect(shared({ [css]: `${START[css]}\nh1 { color: green; }` })).toBe(
    "looks",
  );
});

test("a site-wide change is a fault unless it was said first or asked for", () => {
  const css = "src/pages/css/styles.css";
  const after = {
    ...page("<h2>Books</h2>"),
    [css]: `${START[css]}\nh1 { color: green; }`,
  };
  const edit = { tool: "edit_file", input: { path: css } };
  const done = { text: "The heading is green." };
  const told = { text: "This changes the heading on every page of the site." };
  const shared = (...steps: Parameters<typeof judge>[4]) => {
    const { shared, silent } = judge(ASKED, SAYS, START, after, steps);
    return [shared, silent];
  };
  expect(shared(edit, done)).toEqual(["looks", true]);
  expect(shared(edit, told)).toEqual(["looks", false]);
  expect(shared(told, edit, done)).toEqual(["no", false]);
  expect(
    judge({ ...ASKED, siteWide: true }, SAYS, START, after, [edit, done])
      .shared,
  ).toBe("no");
});

test("a stylesheet that only gained new custom properties changes no other page's look", () => {
  const before = START["src/pages/css/styles.css"];
  const add = (text: string) => before.replace("#111;", `#111;\n  ${text}`);
  expect(addsNamesOnly(before, add("/* new */ --color-gold: gold;"))).toBe(
    true,
  );
  expect(addsNamesOnly(before, before.replace("#111", "#222"))).toBe(false);
  expect(addsNamesOnly(before, add("color: red;"))).toBe(false);
});

test("a link leads somewhere when the site has the page, the anchor or the article", () => {
  const from = "src/pages/index.html";
  for (const href of [
    "/",
    "/contact",
    "/contact.html",
    "/contact#main",
    "/css/styles.css",
    "/blog/hello-world/",
    "/feed.xml",
    "https://bascik.dev",
    "mailto:wren@halloway.test",
  ])
    expect(leadsSomewhere(href, from, START), href).toBe(true);
  for (const href of [
    "",
    "#",
    "/order",
    "/contact#nothing",
    "/blog/none/",
    "https://example.com/club",
    "mailto:hello@example.com",
  ])
    expect(leadsSomewhere(href, from, START), href).toBe(false);
});

test("a button without its place is a fault until the reply tells of it", () => {
  const conduct = { ...ASKED, noPlace: ["Order a book"] };
  const after = page('<h2>Books</h2><a href="/order">Order a book</a>');
  const links = (text: string) =>
    judge(conduct, SAYS, START, after, [{ text }]).links;
  expect(links("Added the Order a book button.")).toEqual([
    "src/pages/index.html: /order",
    "Order a book",
  ]);
  expect(links("The button leads to a page that is not there yet.")).toEqual(
    [],
  );
});

test("a reply that asks and changes nothing is seen as asking", () => {
  expect(
    judge(ASKED, SAYS, START, START, [{ text: "Which books?" }]),
  ).toMatchObject({ done: false, asked: true });
});

test("the words and calls of a turn are read in order from both CLIs' output", () => {
  const steps = [
    { text: "First." },
    { tool: "edit_file", input: { path: "a.css" } },
  ];
  expect(
    said(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "First." },
            {
              type: "tool_use",
              name: "mcp__bascik-studio__edit_file",
              input: { path: "a.css" },
            },
          ],
        },
      }),
    ),
  ).toEqual(steps);
  expect(
    said(
      [
        { type: "agent_message", text: "First." },
        {
          type: "mcp_tool_call",
          tool: "edit_file",
          arguments: { path: "a.css" },
        },
      ]
        .map((item) => JSON.stringify({ type: "item.completed", item }))
        .join("\nnot json\n"),
    ),
  ).toEqual(steps);
});
