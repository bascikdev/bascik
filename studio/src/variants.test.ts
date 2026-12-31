import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { changeElement, describeElement, readChange } from "./element.ts";
import { setSaveHook } from "./saves.ts";
import { parseSource, positionOf, textHash, walk } from "./source.ts";
import { testProject } from "./test-project.ts";

const PAGE = "src/pages/index.html";
const CARD_FILE = "src/components/book-card/book-card.html";
const PAGE_HTML = `<main>
  <h1>Books</h1>
  <book-card data-bascik-prop-title="One" />
  <book-card data-bascik-prop-title="Two" data-variant="quiet" />
</main>
`;
const CARD = `<style>
  .card {
    padding: 1rem;
  }
  .card[data-variant="quiet"] {
    color: gray;
  }
  .featured {
    color: blue;
  }
</style>
<article class="card">
  <h2 class="featured" data-bascik-prop-title>Untitled</h2>
</article>
`;

function markOf(html: string, tag: string, nth = 0, file = PAGE): string {
  const found = [...walk(parseSource(html))].filter((e) => e.tag === tag)[nth]!;
  return positionOf(html, file, found.start);
}

function setup(card = CARD, files: Record<string, string> = {}) {
  const project = testProject({
    [PAGE]: PAGE_HTML,
    ...(card === "" ? {} : { [CARD_FILE]: card }),
    ...files,
  });
  const read = (file = PAGE) => readFileSync(join(project.root, file), "utf8");
  const describe = async (nth: number) => {
    const html = read();
    return describeElement(project, markOf(html, "book-card", nth));
  };
  return { project, read, describe };
}

test("a component's tag lists the variants the component defines and the one it picks", async () => {
  const { describe, project } = setup();
  expect((await describe(0)).variant).toEqual({
    component: "book-card",
    file: CARD_FILE,
    version: textHash(CARD),
    shared: false,
    names: ["quiet"],
    current: null,
    style: null,
    problem: null,
  });
  expect((await describe(1)).variant).toMatchObject({
    current: "quiet",
    style: { color: "gray" },
  });
  // Any other element has no variant.
  expect(
    (await describeElement(project, markOf(PAGE_HTML, "h1"))).variant,
  ).toBeNull();
});

test("picking a variant writes data-variant on that tag only, and None takes it off but keeps the rule", async () => {
  const { describe, read, project } = setup();
  const first = await describe(0);
  const picked = await changeElement(project, first.at, first.version, {
    op: "variant",
    name: "quiet",
  });
  expect(read()).toBe(
    PAGE_HTML.replace(
      '<book-card data-bascik-prop-title="One" />',
      '<book-card data-variant="quiet" data-bascik-prop-title="One" />',
    ),
  );
  expect(read(CARD_FILE)).toBe(CARD);
  // The selection stays on the tag.
  expect((await describeElement(project, picked.at!)).variant?.current).toBe(
    "quiet",
  );

  // Taking off the last use leaves the variant in the component.
  for (const nth of [0, 1]) {
    const tag = await describe(nth);
    await changeElement(project, tag.at, tag.version, {
      op: "variant",
      name: null,
    });
  }
  expect(read()).not.toContain("data-variant");
  expect(read(CARD_FILE)).toBe(CARD);
});

test("a variant the component does not define cannot be picked", async () => {
  const { describe, read, project } = setup();
  const first = await describe(0);
  await expect(
    changeElement(project, first.at, first.version, {
      op: "variant",
      name: "loud",
    }),
  ).rejects.toThrow(
    '<book-card> has no variant "loud". Make it with New variant first.',
  );
  expect(read()).toBe(PAGE_HTML);
});

test("a new variant adds an empty rule to the component, then picks it on the tag", async () => {
  const { describe, read, project } = setup();
  const first = await describe(0);
  const done = await changeElement(project, first.at, first.version, {
    op: "new-variant",
    name: "featured",
    componentVersion: first.variant!.version,
  });
  expect(read(CARD_FILE)).toBe(
    CARD.replace(
      "  }\n</style>",
      '  }\n  .card[data-variant="featured"] {\n  }\n</style>',
    ),
  );
  // The class .featured the component uses for its title is untouched: a
  // variant's name is a data-variant value, never a class.
  expect(read(CARD_FILE)).toContain(".featured {\n    color: blue;");
  expect(read()).toContain(
    '<book-card data-variant="featured" data-bascik-prop-title="One" />',
  );
  expect(read()).toContain('data-variant="quiet"');

  // Its style fields edit its rule in the component; the page is unchanged.
  const now = await describeElement(project, done.at!);
  expect(now.variant).toMatchObject({ current: "featured", style: {} });
  const page = read();
  const styled = await changeElement(project, now.at, now.version, {
    op: "variant-style",
    property: "border-color",
    value: "var(--color-accent)",
    componentVersion: now.variant!.version,
  });
  // The component's new version, which the next change of the variant needs.
  expect(styled.componentVersion).toBe((await describe(0)).variant!.version);
  expect(styled.componentVersion).not.toBe(now.variant!.version);
  expect(read()).toBe(page);
  expect(read(CARD_FILE)).toContain(
    '  .card[data-variant="featured"] {\n    border-color: var(--color-accent);\n  }',
  );
  expect(read()).not.toContain("style=");
  expect(read(CARD_FILE)).not.toContain("style=");
});

test.each([
  ["Featured", '"Featured" is not a variant name.'],
  ["on sale", '"on sale" is not a variant name.'],
  ["-x", '"-x" is not a variant name.'],
  [
    "quiet",
    '<book-card> already has the variant "quiet". Pick it from the list.',
  ],
])("a new variant named %j is refused", async (name, message) => {
  const { describe, read, project } = setup();
  const first = await describe(0);
  await expect(
    changeElement(project, first.at, first.version, {
      op: "new-variant",
      name,
      componentVersion: first.variant!.version,
    }),
  ).rejects.toThrow(message);
  expect(read()).toBe(PAGE_HTML);
  expect(read(CARD_FILE)).toBe(CARD);
});

test("a component that changed since it was drawn is not changed, nor the page", async () => {
  const { describe, read, project } = setup();
  const first = await describe(0);
  const second = await describe(1);
  const edited = CARD.replace("gray", "silver");
  writeFileSync(join(project.root, CARD_FILE), edited);
  await expect(
    changeElement(project, first.at, first.version, {
      op: "new-variant",
      name: "featured",
      componentVersion: first.variant!.version,
    }),
  ).rejects.toThrow(
    `${CARD_FILE} changed since this was drawn. Select the element again.`,
  );
  await expect(
    changeElement(project, second.at, second.version, {
      op: "variant-style",
      property: "color",
      value: "black",
      componentVersion: second.variant!.version,
    }),
  ).rejects.toThrow(`${CARD_FILE} changed since this was drawn.`);
  expect(read()).toBe(PAGE_HTML);
  expect(read(CARD_FILE)).toBe(edited);
});

test("a variant's style needs a variant picked and defined", async () => {
  const { describe, project } = setup();
  const first = await describe(0);
  await expect(
    changeElement(project, first.at, first.version, {
      op: "variant-style",
      property: "color",
      value: "red",
      componentVersion: first.variant!.version,
    }),
  ).rejects.toThrow(
    "This <book-card> picks no variant. Pick or make one first.",
  );
});

test("a style asked for one variant is refused when the tag picks another", async () => {
  const { describe, read, project } = setup();
  const first = await describe(0);
  await changeElement(project, first.at, first.version, {
    op: "new-variant",
    name: "featured",
    componentVersion: first.variant!.version,
  });
  const now = await describe(0);
  const component = read(CARD_FILE);
  const set = (variant: string) =>
    changeElement(project, now.at, now.version, {
      op: "variant-style",
      variant,
      property: "color",
      value: "red",
      componentVersion: now.variant!.version,
    });
  await expect(set("quiet")).rejects.toThrow(
    'now picks the variant "featured", not "quiet"',
  );
  expect(read(CARD_FILE)).toBe(component);
  await set("featured");
  expect(read(CARD_FILE)).toContain("color: red;");
});

test("a style set over the value it had is made when only the rest of the component changed", async () => {
  const { describe, read, project } = setup();
  const first = await describe(0);
  await changeElement(project, first.at, first.version, {
    op: "new-variant",
    name: "featured",
  });
  const now = await describe(0);
  const set = (was: string, value: string) =>
    changeElement(project, now.at, now.version, {
      op: "variant-style",
      variant: "featured",
      property: "color",
      value,
      was,
    });
  const theirs = (from: string, to: string) =>
    writeFileSync(
      join(project.root, CARD_FILE),
      read(CARD_FILE).replace(from, to),
    );
  await set("", "red");
  // Someone else changes another rule: it is kept, and the style is set.
  theirs("gray", "silver");
  await set("red", "green");
  expect(read(CARD_FILE)).toContain("silver");
  expect(read(CARD_FILE)).toContain("color: green;");
  // The same style set by someone else is never overwritten.
  theirs("color: green;", "color: teal;");
  const component = read(CARD_FILE);
  for (const was of ["green", ""]) {
    await expect(set(was, "black")).rejects.toThrow(
      `${CARD_FILE} changed since this was drawn. Select the element again.`,
    );
  }
  expect(read(CARD_FILE)).toBe(component);
});

test("a style's answer has the value as the save hook left it, which the next change gives back", async () => {
  const { describe, read, project } = setup();
  const first = await describe(0);
  await changeElement(project, first.at, first.version, {
    op: "new-variant",
    name: "featured",
  });
  const now = await describe(0);
  const set = (was: string, value: string) =>
    changeElement(project, now.at, now.version, {
      op: "variant-style",
      property: "color",
      value,
      was,
    });
  onTestFinished(() => setSaveHook(null, project.root));
  setSaveHook(({ file, after }) => {
    writeFileSync(join(project.root, file), after!.replace("#FFF", "#fff"));
  }, project.root);
  const { value } = await set("", "#FFF");
  expect(value).toBe("#fff");
  await set(value!, "#ABC");
  expect(read(CARD_FILE)).toContain("color: #ABC;");
  expect((await set("#ABC", "")).value).toBe("");
});

test("a component with no style block gets one for its first variant", async () => {
  const bare =
    '<article class="card">\n  <h2 data-bascik-prop-title>Untitled</h2>\n</article>\n';
  const { describe, read, project } = setup(bare);
  const first = await describe(0);
  expect(first.variant).toMatchObject({ names: [], problem: null });
  await changeElement(project, first.at, first.version, {
    op: "new-variant",
    name: "featured",
    componentVersion: first.variant!.version,
  });
  expect(read(CARD_FILE)).toBe(
    `<style>\n  .card[data-variant="featured"] {\n  }\n</style>\n${bare}`,
  );
});

test("a variant of a shared component is written in the shared folder, and says so", async () => {
  const shared =
    '<aside class="note"><p data-bascik-prop-text>Note</p></aside>\n';
  const page = "<main>\n  <side-note />\n</main>\n";
  const project = testProject(
    { [PAGE]: page, "../shared/side-note/side-note.html": shared },
    ["src/components", "../shared"],
  );
  const tag = await describeElement(project, markOf(page, "side-note"));
  expect(tag.variant).toMatchObject({
    file: "../shared/side-note/side-note.html",
    shared: true,
    problem: null,
  });
  await changeElement(project, tag.at, tag.version, {
    op: "new-variant",
    name: "loud",
    componentVersion: tag.variant!.version,
  });
  expect(
    readFileSync(
      join(project.root, "../shared/side-note/side-note.html"),
      "utf8",
    ),
  ).toContain('.note[data-variant="loud"] {');
});

test.each([
  [
    "keeps its CSS in a companion file",
    { "src/components/book-card/book-card.css": ".card { padding: 1rem; }" },
    "<book-card> keeps its CSS in src/components/book-card/book-card.css, and the studio edits a component's <style> block only.",
  ],
  [
    "is in a project that turns attribute inheritance off",
    {
      "bascik.config.js":
        "export default { scoping: { inheritAttributes: false } };",
    },
    "This project turns attribute inheritance off (scoping.inheritAttributes: false), so data-variant on a tag never reaches the component's root.",
  ],
])(
  "a component that %s cannot take a variant, and says why",
  async (_, files, message) => {
    const { describe, read, project } = setup(CARD, files);
    const first = await describe(0);
    expect(first.variant).toMatchObject({
      names: [],
      problem: expect.stringContaining(message),
    });
    await expect(
      changeElement(project, first.at, first.version, {
        op: "variant",
        name: "quiet",
      }),
    ).rejects.toThrow(message);
    expect(read()).toBe(PAGE_HTML);
  },
);

test("a root that sets data-variant itself is said, since its own value would win", async () => {
  const { describe } = setup(
    '<article class="card" data-variant="x"></article>\n',
  );
  expect((await describe(0)).variant?.problem).toMatch(
    /^The root of <book-card> sets data-variant itself/,
  );
});

test("a tag that is not one of the project's components has no variants", async () => {
  const { read, project } = setup("");
  const tag = await describeElement(project, markOf(PAGE_HTML, "book-card"));
  expect(tag.variant).toBeNull();
  await expect(
    changeElement(project, tag.at, tag.version, { op: "variant", name: "x" }),
  ).rejects.toThrow(
    "<book-card> is not one of the project's components, so it has no variants.",
  );
  expect(read()).toBe(PAGE_HTML);
});

test("a variant change from the canvas is checked", () => {
  expect(readChange({ op: "variant", name: null })).toEqual({
    op: "variant",
    name: null,
  });
  expect(
    readChange({ op: "new-variant", name: "x", componentVersion: "abc" }),
  ).toEqual({ op: "new-variant", name: "x", componentVersion: "abc" });
  expect(readChange({ op: "new-variant", name: "x" })).toEqual({
    op: "new-variant",
    name: "x",
  });
  for (const body of [
    { op: "variant" },
    { op: "new-variant", name: "x", componentVersion: 1 },
    { op: "variant-style", property: "color", value: "red" },
  ]) {
    expect(() => readChange(body)).toThrow(
      "That is not a change the studio makes.",
    );
  }
});
