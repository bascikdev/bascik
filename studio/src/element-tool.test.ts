/**
 * describe_element and change_element: the inspector's controls as MCP
 * tools, so the person's own agent can do what the inspector does.
 */
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { invalidToolInput } from "./mcp.ts";
import { readPage } from "./project.ts";
import { loadSelection, saveSelection } from "./selection.ts";
import { notChecked, testProject } from "./test-project.ts";
import { studioTools } from "./tools.ts";
import { PAGE_STYLE_REFUSED } from "./element.ts";

const CARD =
  '<article class="card">\n  <h2 data-bascik-prop-title>Untitled</h2>\n</article>\n<style>\n  .card {\n    padding: 1rem;\n  }\n</style>\n';

function setup(page: string) {
  const project = testProject({
    "src/pages/index.html": page,
    "src/components/book-card/book-card.html": CARD,
  });
  const tools = studioTools(project);
  const run = async (name: string, input: Record<string, unknown> = {}) => {
    const tool = tools.find((each) => each.name === name)!;
    expect(invalidToolInput(tool.inputSchema, input)).toBeNull();
    const answer = await tool.run(input);
    return typeof answer === "string" ? answer : answer.text;
  };
  const describe = async (at: string) =>
    JSON.parse(await run("describe_element", { at })) as {
      at: string;
      version: string;
      text: string | null;
      style: Record<string, string> | null;
      variant: { version: string } | null;
    };
  /** The element's new mark and version, from a change's answer. */
  const moved = (answer: string) =>
    JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1));
  const component = () =>
    readFileSync(
      join(project.root, "src/components/book-card/book-card.html"),
      "utf8",
    );
  return { project, tools, run, describe, moved, component };
}

const PAGE = "<main>\n  <p>One</p>\n  <p>Two</p>\n</main>\n";
const ONE = "src/pages/index.html:2:3";
const TWO = "src/pages/index.html:3:3";

test("describe_element returns the version a change names", async () => {
  const { describe } = setup(PAGE);
  const details = await describe(ONE);
  expect(details).toMatchObject({ at: ONE, text: "One", style: null });
  expect(details.version).toMatch(/^[0-9a-f]{10}$/);
});

test("change_element sets text, and answers with the new at and version", async () => {
  const { project, run, describe, moved } = setup(PAGE);
  const { version } = await describe(ONE);
  const answer = await run("change_element", {
    at: ONE,
    version,
    op: "text",
    text: "First",
  });
  expect(answer.startsWith("Set its text.")).toBe(true);
  expect(answer.endsWith(notChecked("index.html"))).toBe(true);
  const next = moved(answer);
  expect(next.at).toBe(ONE);
  expect(next.version).not.toBe(version);
  expect(await readPage(project, "index.html")).toBe(
    PAGE.replace("One", "First"),
  );
  // The new version chains the next change.
  await run("change_element", { ...next, op: "text", text: "1" });
  expect(await readPage(project, "index.html")).toContain("<p>1</p>");
});

test("change_element sets a prop, and an empty value clears it", async () => {
  const { project, run, describe, moved } = setup(
    "<main>\n  <book-card />\n</main>\n",
  );
  const at = "src/pages/index.html:2:3";
  const set = moved(
    await run("change_element", {
      at,
      version: (await describe(at)).version,
      op: "prop",
      name: "title",
      value: "Shipping Small Changes",
    }),
  );
  expect(await readPage(project, "index.html")).toContain(
    '<book-card data-bascik-prop-title="Shipping Small Changes" />',
  );
  await run("change_element", { ...set, op: "prop", name: "title", value: "" });
  expect(await readPage(project, "index.html")).toBe(
    "<main>\n  <book-card />\n</main>\n",
  );
});

test("change_element styles a component's element, and refuses a page's", async () => {
  const { run, describe, component } = setup(PAGE);
  const at = "src/components/book-card/book-card.html:1:1";
  const added = await run("change_element", {
    at,
    version: (await describe(at)).version,
    op: "style",
    property: "color",
    value: "red",
  });
  expect(added).toContain("Set the style in the component's scoped style.");
  expect(component()).toContain("color: red;");
  // An empty value removes the declaration.
  await run("change_element", {
    at,
    version: (await describe(at)).version,
    op: "style",
    property: "color",
    value: "",
  });
  expect(component()).not.toContain("color");
  await expect(
    run("change_element", {
      at: ONE,
      version: (await describe(ONE)).version,
      op: "style",
      property: "color",
      value: "red",
    }),
  ).rejects.toThrow(PAGE_STYLE_REFUSED);
});

test("change_element steps an element by -1 and 1, and says when it cannot", async () => {
  const { project, run, describe, moved } = setup(PAGE);
  const up = moved(
    await run("change_element", {
      at: TWO,
      version: (await describe(TWO)).version,
      op: "step",
      by: -1,
    }),
  );
  expect(up.at).toBe(ONE);
  expect(await readPage(project, "index.html")).toBe(
    "<main>\n  <p>Two</p>\n  <p>One</p>\n</main>\n",
  );
  await expect(
    run("change_element", { ...up, op: "step", by: -1 }),
  ).rejects.toThrow("It is already the first.");
  const down = moved(await run("change_element", { ...up, op: "step", by: 1 }));
  expect(down.at).toBe(TWO);
  expect(await readPage(project, "index.html")).toBe(PAGE);
});

test("change_element duplicates, inserts and removes", async () => {
  const { project, run, describe, moved } = setup(PAGE);
  const copied = moved(
    await run("change_element", {
      at: TWO,
      version: (await describe(TWO)).version,
      op: "duplicate",
    }),
  );
  expect(await readPage(project, "index.html")).toBe(
    "<main>\n  <p>One</p>\n  <p>Two</p>\n  <p>Two</p>\n</main>\n",
  );
  const inserted = moved(
    await run("change_element", {
      ...copied,
      op: "insert",
      name: "book-card",
    }),
  );
  expect(await readPage(project, "index.html")).toContain(
    "<p>Two</p>\n  <book-card />",
  );
  const removed = moved(
    await run("change_element", { ...inserted, op: "remove" }),
  );
  expect(removed.at).toBeNull();
  expect((await readPage(project, "index.html")).match(/<p>/g)).toHaveLength(2);
});

test("change_element makes a variant and sets its style in the component", async () => {
  const { run, describe, moved, component } = setup(
    "<main>\n  <book-card />\n</main>\n",
  );
  const at = "src/pages/index.html:2:3";
  const before = await describe(at);
  const made = moved(
    await run("change_element", {
      at,
      version: before.version,
      op: "new-variant",
      name: "featured",
      componentVersion: before.variant!.version,
    }),
  );
  const after = await describe(made.at);
  await run("change_element", {
    ...made,
    op: "variant-style",
    property: "color",
    value: "red",
    componentVersion: after.variant!.version,
  });
  expect(component()).toMatch(
    /\.card\[data-variant="featured"\] \{\s*color: red;/,
  );
  // An empty variant name picks none.
  await run("change_element", {
    at: made.at,
    version: (await describe(made.at)).version,
    op: "variant",
    name: "",
  });
  expect((await describe(at)).variant).toMatchObject({ current: null });
});

test("change_element refuses a stale version and an unknown op", async () => {
  const { run, describe, tools } = setup(PAGE);
  const { version } = await describe(ONE);
  await run("change_element", { at: ONE, version, op: "text", text: "New" });
  await expect(
    run("change_element", { at: ONE, version, op: "text", text: "Again" }),
  ).rejects.toThrow("changed since this was drawn");
  const latest = (await describe(ONE)).version;
  // The MCP server refuses an op outside the enum before the tool runs;
  // the tool refuses it too, for a caller that skips the schema.
  const tool = tools.find((each) => each.name === "change_element")!;
  for (const op of ["extract", "words", "rename"]) {
    const input = { at: ONE, version: latest, op };
    expect(invalidToolInput(tool.inputSchema, input)).toContain('"op"');
    await expect(tool.run(input)).rejects.toThrow(
      "That is not a change the studio makes.",
    );
  }
  // An op without its own fields is refused the same way.
  await expect(
    run("change_element", { at: ONE, version: latest, op: "step" }),
  ).rejects.toThrow("That is not a change the studio makes.");
});

test("the person's selection follows a step", async () => {
  const { project, run, describe } = setup(PAGE);
  const { version } = await describe(TWO);
  await saveSelection(project, { frame: "f1", at: TWO, version });
  await run("change_element", { at: TWO, version, op: "step", by: -1 });
  const selection = await loadSelection(project);
  expect(selection).toMatchObject({ frame: "f1", at: ONE });
  expect(selection!.version).toBe((await describe(ONE)).version);
});
