import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { changeElement, describeElement, readChange } from "./element.ts";
import { describeSelection, saveSelection } from "./selection.ts";
import {
  parseSource,
  positionOf,
  textHash,
  walk,
  writeMark,
} from "./source.ts";
import { testProject } from "./test-project.ts";

const PAGE = "src/pages/index.html";
const HTML = `<main>
  <h1>Books</h1>
  <book-card data-bascik-prop-title="One" style="color: red" />
  <book-card data-bascik-prop-title="Two" />
</main>
`;

/** The position of the nth element with a tag in the author's file. */
function markOf(html: string, tag: string, nth = 0, file = PAGE): string {
  const found = [...walk(parseSource(html))].filter((e) => e.tag === tag)[nth]!;
  return positionOf(html, file, found.start);
}

const read = (root: string) => readFileSync(join(root, PAGE), "utf8");

test("an element is described with its line, text and props, and a page's element with no style", async () => {
  const project = testProject({ [PAGE]: HTML });
  expect(await describeElement(project, markOf(HTML, "h1"))).toMatchObject({
    tag: "h1",
    version: textHash(HTML),
    file: PAGE,
    line: 2,
    text: "Books",
    props: {},
    kind: "page",
    shared: false,
    style: null,
  });
  // A style attribute the author wrote is not read as the element's style:
  // the studio keeps styles in components.
  expect(
    await describeElement(project, markOf(HTML, "book-card")),
  ).toMatchObject({
    tag: "book-card",
    line: 3,
    text: null,
    props: { title: "One" },
    style: null,
  });
});

test("text and a prop are changed in the file, and nothing else", async () => {
  const project = testProject({ [PAGE]: HTML });
  const { at, version } = await changeElement(
    project,
    markOf(HTML, "h1"),
    textHash(HTML),
    {
      op: "text",
      text: "Shelf",
    },
  );
  expect(read(project.root)).toBe(HTML.replace("Books", "Shelf"));
  // The returned mark is good for the next change.
  expect((await describeElement(project, at!)).text).toBe("Shelf");
  expect(version).toBe(textHash(read(project.root)));

  let now = read(project.root);
  await changeElement(project, markOf(now, "book-card", 1), textHash(now), {
    op: "prop",
    name: "title",
    value: "Second",
  });
  expect(read(project.root)).toBe(
    HTML.replace("Books", "Shelf").replace('"Two"', '"Second"'),
  );
});

test("a prop named with an underscore or a digit first, as Bascik allows, is set", async () => {
  const project = testProject({ [PAGE]: HTML });
  for (const name of ["short_name", "2nd"]) {
    const now = read(project.root);
    await changeElement(
      project,
      markOf(now, "book-card", 1),
      textHash(now),
      readChange({ op: "prop", name, value: "x" }),
    );
    expect(read(project.root)).toContain(` data-bascik-prop-${name}="x"`);
  }
});

test("a style is never written on a page's element", async () => {
  const project = testProject({ [PAGE]: HTML });
  for (const [tag, value] of [
    ["h1", "blue"],
    ["book-card", "blue"],
    // Not even to take off a style attribute the author wrote.
    ["book-card", null],
  ] as const) {
    await expect(
      changeElement(project, markOf(HTML, tag), textHash(HTML), {
        op: "style",
        property: "color",
        value,
      }),
    ).rejects.toThrow("Styles live in components");
  }
  expect(read(project.root)).toBe(HTML);
});

test("a step moves past the sibling, keeps the selection, and stops at the ends", async () => {
  const project = testProject({ [PAGE]: HTML });
  const moved = await changeElement(
    project,
    markOf(HTML, "book-card", 1),
    textHash(HTML),
    {
      op: "step",
      by: -1,
    },
  );
  const now = read(project.root);
  expect(now.indexOf('"Two"')).toBeLessThan(now.indexOf('"One"'));
  expect((await describeElement(project, moved.at!)).props.title).toBe("Two");
  await expect(
    changeElement(project, markOf(now, "h1"), textHash(now), {
      op: "step",
      by: -1,
    }),
  ).rejects.toThrow("It is already the first.");
  await expect(
    changeElement(project, markOf(now, "book-card", 1), textHash(now), {
      op: "step",
      by: 1,
    }),
  ).rejects.toThrow("It is already the last.");
  expect(read(project.root)).toBe(now);
});

test("a moved element that reads the same as another loses the selection", async () => {
  const twins = `<ul>\n  <li>a</li>\n  <li>b</li>\n  <li>a</li>\n</ul>\n`;
  const project = testProject({ [PAGE]: twins });
  const moved = await changeElement(
    project,
    markOf(twins, "li", 0),
    textHash(twins),
    {
      op: "step",
      by: 1,
    },
  );
  expect(read(project.root)).toBe(
    `<ul>\n  <li>b</li>\n  <li>a</li>\n  <li>a</li>\n</ul>\n`,
  );
  expect(moved.at).toBeNull();
});

test("duplicate and remove", async () => {
  const project = testProject({ [PAGE]: HTML });
  await changeElement(project, markOf(HTML, "h1"), textHash(HTML), {
    op: "duplicate",
  });
  const two = read(project.root);
  expect(two.match(/<h1>Books<\/h1>/g)).toHaveLength(2);
  const gone = await changeElement(
    project,
    markOf(two, "h1", 1),
    textHash(two),
    {
      op: "remove",
    },
  );
  expect(gone.at).toBeNull();
  expect(read(project.root).match(/<h1>Books<\/h1>/g)).toHaveLength(1);
});

test("a file that changed since the mark was made is not changed", async () => {
  const project = testProject({ [PAGE]: HTML });
  const at = markOf(HTML, "h1");
  const edited = HTML.replace("Books", "Novels");
  writeFileSync(join(project.root, PAGE), edited);
  await expect(
    changeElement(project, at, textHash(HTML), { op: "text", text: "Mine" }),
  ).rejects.toThrow("changed since this was drawn");
  expect(read(project.root)).toBe(edited);
});

test("missing versions and positions without a start tag refuse changes", async () => {
  const project = testProject({ [PAGE]: HTML });
  const { at, version } = await describeElement(project, markOf(HTML, "h1"));
  await expect(
    changeElement(project, at, "", { op: "remove" }),
  ).rejects.toThrow("changed since this was drawn");
  for (const position of [`${PAGE}:2:4`, `${PAGE}:2:100`, `${PAGE}:99:1`]) {
    await expect(describeElement(project, position)).rejects.toThrow(
      "changed since this was drawn",
    );
    await expect(
      changeElement(project, position, version, { op: "remove" }),
    ).rejects.toThrow("changed since this was drawn");
  }
  expect(read(project.root)).toBe(HTML);
});

test("BOM, CRLF and UTF-16 positions preserve every other byte through edits", async () => {
  const html =
    "\uFEFF<main>\r\n\u{1F600}<h1>Books</h1><p>Authors</p>\r\n</main>";
  const project = testProject({ [PAGE]: html });
  const at = `${PAGE}:2:3`;
  const details = await describeElement(project, at);
  expect(details).toMatchObject({ tag: "h1", text: "Books", line: 2 });
  const changed = await changeElement(project, at, details.version, {
    op: "text",
    text: "More\nbooks",
  });
  expect(read(project.root)).toBe(html.replace("Books", "More\nbooks"));
  expect(changed).toEqual({ at, version: textHash(read(project.root)) });
  await changeElement(project, changed.at!, changed.version, {
    op: "text",
    text: "Books",
  });
  expect(read(project.root)).toBe(html);
  const root = await describeElement(project, `${PAGE}:1:1`);
  expect(root.tag).toBe("main");
});

test("a mark that names a file outside the pages folder and the component roots is refused", async () => {
  const project = testProject({ [PAGE]: HTML, "secret.html": "<p>x</p>" });
  const mark = (file: string) => writeMark({ file, line: 1, column: 1 });
  for (const file of [
    "secret.html",
    "src/pages/../../secret.html",
    "src/lib/x.html",
    "src/pages/index.txt",
    "../components/shared-card.html",
    "shared/components/shared-card.html",
  ]) {
    await expect(describeElement(project, mark(file))).rejects.toThrow(
      "not an element of this project",
    );
  }
  symlinkSync(
    join(project.root, "secret.html"),
    join(project.root, "src", "pages", "link.html"),
  );
  await expect(
    changeElement(project, mark("src/pages/link.html"), textHash("<p>x</p>"), {
      op: "remove",
    }),
  ).rejects.toThrow("not an element of this project");
  await expect(describeElement(project, "nonsense")).rejects.toThrow();
});

test("an element moves only within its own file", async () => {
  const other = "<p>x</p>";
  const project = testProject({ [PAGE]: HTML, "src/pages/about.html": other });
  await expect(
    changeElement(project, markOf(HTML, "h1"), textHash(HTML), {
      op: "move",
      target: markOf(other, "p", 0, "src/pages/about.html"),
      where: "after",
    }),
  ).rejects.toThrow("only within its own file");
});

test("a change from the canvas is checked", () => {
  expect(readChange({ op: "text", text: "a" })).toEqual({
    op: "text",
    text: "a",
  });
  expect(readChange({ op: "style", property: "color", value: null })).toEqual({
    op: "style",
    property: "color",
    value: null,
  });
  for (const bad of [
    {},
    { op: "text" },
    { op: "prop", name: 1, value: "x" },
    { op: "prop", name: "", value: "x" },
    { op: "prop", name: "a b", value: "x" },
    { op: "step", by: 2 },
    { op: "move", target: "x", where: "inside" },
    { op: "write" },
  ]) {
    expect(() => readChange(bad)).toThrow("not a change the studio makes");
  }
});

test("the selection is read back as an agent sees it", async () => {
  const project = testProject({ [PAGE]: HTML });
  expect(await describeSelection(project)).toEqual({ selected: "nothing" });
  await saveSelection(project, { frame: "f1", at: null });
  expect(await describeSelection(project)).toEqual({
    selected: "frame",
    frame: "f1",
  });
  await saveSelection(project, {
    frame: "f1",
    at: markOf(HTML, "h1"),
    version: textHash(HTML),
  });
  expect(await describeSelection(project)).toMatchObject({
    selected: "element",
    element: { tag: "h1", file: PAGE, line: 2, text: "Books" },
  });
  writeFileSync(join(project.root, PAGE), HTML.replace("Books", "Novels"));
  expect(await describeSelection(project)).toMatchObject({
    selected: "changed",
  });
  await saveSelection(project, null);
  expect(await describeSelection(project)).toEqual({ selected: "nothing" });
});

test("two changes at once are made one after the other, and the second is refused", async () => {
  const two = "<p>a</p><p>b</p>";
  const project = testProject({ [PAGE]: two });
  const results = await Promise.allSettled([
    changeElement(project, markOf(two, "p", 0), textHash(two), {
      op: "text",
      text: "A",
    }),
    changeElement(project, markOf(two, "p", 1), textHash(two), {
      op: "text",
      text: "B",
    }),
  ]);
  expect(results[0].status).toBe("fulfilled");
  // The second was drawn from the file before the first: it is refused.
  expect(results[1]).toMatchObject({
    status: "rejected",
    reason: {
      message: expect.stringContaining("changed since this was drawn"),
    },
  });
  expect(read(project.root)).toBe("<p>A</p><p>b</p>");
});

test("a file that is not UTF-8 is not changed", async () => {
  const project = testProject({ [PAGE]: "" });
  const bytes = Buffer.from("<h1>Caf\u00e9</h1><p>x</p>", "latin1");
  writeFileSync(join(project.root, PAGE), bytes);
  const html = bytes.toString("utf8");
  await expect(
    changeElement(project, markOf(html, "p"), textHash(html), {
      op: "text",
      text: "y",
    }),
  ).rejects.toThrow("is not UTF-8 text");
  expect(readFileSync(join(project.root, PAGE)).equals(bytes)).toBe(true);
});

test("a folder in pages that links to another part of src is not followed", async () => {
  const project = testProject({ [PAGE]: HTML, "src/lib/x.html": "<p>x</p>" });
  symlinkSync(
    join(project.root, "src", "lib"),
    join(project.root, "src", "pages", "lib"),
  );
  await expect(
    changeElement(
      project,
      writeMark({
        file: "src/pages/lib/x.html",
        line: 1,
        column: 1,
      }),
      textHash("<p>x</p>"),
      { op: "remove" },
    ),
  ).rejects.toThrow("not an element of this project");
  expect(readFileSync(join(project.root, "src/lib/x.html"), "utf8")).toBe(
    "<p>x</p>",
  );
});

const CARD_FILE = "src/components/book-card/book-card.html";
const CARD = `<style>
  .title {
    margin: 0;
  }
</style>
<article>
  <h2 class="title">T</h2>
</article>
<aside>More</aside>
`;

test("a style on a component's element goes to the component's style block", async () => {
  const project = testProject({ [PAGE]: HTML, [CARD_FILE]: CARD });
  const at = markOf(CARD, "h2", 0, CARD_FILE);
  expect(await describeElement(project, at)).toMatchObject({
    kind: "component",
    style: { margin: "0" },
    styleProblem: null,
  });
  const changed = await changeElement(project, at, textHash(CARD), {
    op: "style",
    property: "color",
    value: "#b4512c",
  });
  const now = readFileSync(join(project.root, CARD_FILE), "utf8");
  expect(now).toBe(
    CARD.replace("    margin: 0;\n", "    margin: 0;\n    color: #b4512c;\n"),
  );
  // No style attribute, and the selection is still the heading.
  expect(await describeElement(project, changed.at!)).toMatchObject({
    tag: "h2",
    style: { margin: "0", color: "#b4512c" },
  });
  // A page's element has no style of its own.
  expect(await describeElement(project, markOf(HTML, "h1"))).toMatchObject({
    kind: "page",
    style: null,
  });
});

test("top-level elements of a component step past each other, not past its style", async () => {
  const project = testProject({ [CARD_FILE]: CARD });
  mkdirSync(join(project.root, "src", "pages"), { recursive: true });
  await expect(
    changeElement(
      project,
      markOf(CARD, "article", 0, CARD_FILE),
      textHash(CARD),
      {
        op: "step",
        by: -1,
      },
    ),
  ).rejects.toThrow("It is already the first.");
  await changeElement(
    project,
    markOf(CARD, "article", 0, CARD_FILE),
    textHash(CARD),
    {
      op: "step",
      by: 1,
    },
  );
  const now = readFileSync(join(project.root, CARD_FILE), "utf8");
  expect(now.indexOf("<aside>")).toBeLessThan(now.indexOf("<article>"));
  expect(now.startsWith("<style>")).toBe(true);
});

test("a part of a page becomes a component, and the page keeps its tag", async () => {
  const project = testProject({ [PAGE]: HTML, [CARD_FILE]: CARD });
  const made = await changeElement(
    project,
    markOf(HTML, "h1"),
    textHash(HTML),
    {
      op: "extract",
      name: "page-title",
    },
  );
  expect(read(project.root)).toBe(
    HTML.replace(
      "<h1>Books</h1>",
      '<page-title data-bascik-prop-title="Books" />',
    ),
  );
  expect(
    readFileSync(
      join(project.root, "src/components/page-title/page-title.html"),
      "utf8",
    ),
  ).toBe('<h1 data-testid="page-title" data-bascik-prop-title>Books</h1>\n');
  expect(await describeElement(project, made.at!)).toMatchObject({
    tag: "page-title",
    props: { title: "Books" },
  });

  const now = read(project.root);
  for (const [name, reason] of [
    ["title", "needs two words joined by a hyphen"],
    ["book-card", "There is already a component <book-card>."],
    ["Bad-Name", "is not a component name"],
  ]) {
    await expect(
      changeElement(project, markOf(now, "main"), textHash(now), {
        op: "extract",
        name: name!,
      }),
    ).rejects.toThrow(reason!);
  }
  await expect(
    changeElement(project, markOf(CARD, "h2", 0, CARD_FILE), textHash(CARD), {
      op: "extract",
      name: "card-title",
    }),
  ).rejects.toThrow("inside a component already");
  expect(read(project.root)).toBe(now);
});

test("the selection follows a style change when the style block is written <STYLE>", async () => {
  const html = "<p class=a>A</p><p>B</p><STYLE>.a{color:red}</STYLE>";
  const project = testProject({ [CARD_FILE]: html });
  const changed = await changeElement(
    project,
    markOf(html, "p", 0, CARD_FILE),
    textHash(html),
    {
      op: "style",
      property: "color",
      value: "var(--a-long-token-name)",
    },
  );
  expect(await describeElement(project, changed.at!)).toMatchObject({
    tag: "p",
    text: "A",
  });
});

test("a component's tag lists the props its template declares, with defaults", async () => {
  const card = `<article>
  <h2 data-bascik-prop-title>Untitled</h2>
  <p data-bascik-prop-author>Unknown author</p>
</article>
`;
  const project = testProject({ [PAGE]: HTML, [CARD_FILE]: card });
  expect(
    await describeElement(project, markOf(HTML, "book-card", 1)),
  ).toMatchObject({
    props: { title: "Two" },
    defaults: { title: "Untitled", author: "Unknown author" },
  });
  expect((await describeElement(project, markOf(HTML, "h1"))).defaults).toEqual(
    {},
  );
});

test("a component's tag is added after the selected element", async () => {
  const project = testProject({ [PAGE]: HTML, [CARD_FILE]: CARD });
  await changeElement(project, markOf(HTML, "h1"), textHash(HTML), {
    op: "insert",
    name: "book-card",
  });
  expect(read(project.root)).toBe(
    HTML.replace("<h1>Books</h1>\n", "<h1>Books</h1>\n  <book-card />\n"),
  );
  const now = read(project.root);
  await expect(
    changeElement(project, markOf(now, "h1"), textHash(now), {
      op: "insert",
      name: "no-such",
    }),
  ).rejects.toThrow("There is no component <no-such>.");
  expect(read(project.root)).toBe(now);
});

test("every component root the config names is editable, and one outside the project is shared", async () => {
  const shared = "<article><h2>Shared</h2></article>\n";
  const local = "<aside><p>Local</p></aside>\n";
  const project = testProject(
    {
      [PAGE]: HTML,
      "../shared/shared-card/shared-card.html": shared,
      "lib/components/side-note.html": local,
    },
    ["src/components", "lib/components", "../shared"],
  );
  const sharedFile = "../shared/shared-card/shared-card.html";
  const outside = await describeElement(
    project,
    markOf(shared, "h2", 0, sharedFile),
  );
  expect(outside).toMatchObject({
    file: sharedFile,
    kind: "component",
    shared: true,
    style: {},
  });
  expect(
    await describeElement(
      project,
      markOf(local, "p", 0, "lib/components/side-note.html"),
    ),
  ).toMatchObject({ kind: "component", shared: false });
  await changeElement(project, outside.at, outside.version, {
    op: "text",
    text: "Changed",
  });
  expect(
    readFileSync(
      join(project.root, "..", "shared/shared-card/shared-card.html"),
      "utf8",
    ),
  ).toBe(shared.replace("Shared", "Changed"));
});

test("a link out of a component root is not followed", async () => {
  const project = testProject(
    {
      [PAGE]: HTML,
      "../shared/card.html": "<p>x</p>",
      "../secret/x.html": "<p>secret</p>",
    },
    ["src/components", "../shared"],
  );
  const base = join(project.root, "..");
  // A file, and a folder, in the root that are links to somewhere else.
  symlinkSync(
    join(base, "secret", "x.html"),
    join(base, "shared", "link.html"),
  );
  symlinkSync(join(base, "secret"), join(base, "shared", "away"));
  for (const file of [
    "../shared/link.html",
    "../shared/away/x.html",
    "../secret/x.html",
    "../shared/../secret/x.html",
  ]) {
    await expect(
      changeElement(
        project,
        writeMark({ file, line: 1, column: 1 }),
        textHash("<p>secret</p>"),
        { op: "remove" },
      ),
    ).rejects.toThrow("not an element of this project");
  }
  expect(readFileSync(join(base, "secret", "x.html"), "utf8")).toBe(
    "<p>secret</p>",
  );
  // The root's own file is still editable.
  expect(
    (
      await describeElement(
        project,
        writeMark({ file: "../shared/card.html", line: 1, column: 1 }),
      )
    ).tag,
  ).toBe("p");
});

test("a component is made in the first root, and a name in any root is taken", async () => {
  const project = testProject(
    { [PAGE]: HTML, "../shared/book-shelf.html": "<ul></ul>" },
    ["src/components", "../shared"],
  );
  await expect(
    changeElement(project, markOf(HTML, "h1"), textHash(HTML), {
      op: "extract",
      name: "book-shelf",
    }),
  ).rejects.toThrow("There is already a component <book-shelf>.");
  await changeElement(project, markOf(HTML, "h1"), textHash(HTML), {
    op: "extract",
    name: "page-title",
  });
  expect(
    readFileSync(
      join(project.root, "src/components/page-title/page-title.html"),
      "utf8",
    ),
  ).toContain("Books");
  // A component from the shared root is added like any other.
  const now = read(project.root);
  await changeElement(project, markOf(now, "page-title"), textHash(now), {
    op: "insert",
    name: "book-shelf",
  });
  expect(read(project.root)).toContain("<book-shelf />");
});

test("slotsOf lists a component's slots", async () => {
  const { slotsOf } = await import("./element.ts");
  expect(
    slotsOf(
      `<header><div data-bascik-slot></div><p data-bascik-slot="note"></p><i data-bascik-slot='note'></i><b data-bascik-slot=aside></b></header>`,
    ),
  ).toEqual(["default", "note", "aside"]);
  expect(slotsOf("<header></header>")).toEqual([]);
  // An empty name is not no name: Bascik puts nothing there.
  for (const none of ['=""', "=''", ' = ""', "="])
    expect(slotsOf(`<p data-bascik-slot${none}>x</p>`)).toEqual([]);
});
