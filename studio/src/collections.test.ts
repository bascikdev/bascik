import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  listCollections,
  listEntries,
  newEntry,
  readEntry,
  saveEntry,
} from "./collections.ts";
import { invalidToolInput } from "./mcp.ts";
import { rememberUndo } from "./own-changes.ts";
import { testProject } from "./test-project.ts";
import { studioTools } from "./tools.ts";

const ADA = `---
name: Ada Okafor
role: "Editor: fiction"
# Shown on the team page in this order.
order: 2
joined: 2021-03-04
remote: true
genres: [fiction, essays]
social:
  site: https://example.com/ada
languages:
  - English
  - Igbo
bio: |
  Reads everything.
  Twice.
---

Ada edits the **fiction** list.
`;
const files = {
  "content/team/ada-okafor.md": ADA,
  "content/team/ben-ito.md": "---\nname: Ben Ito\nrole: Buyer\n---\n\nBen.\n",
  "content/team/broken.md": "no front matter\n",
  "content/team/Not A Name.md": "---\nname: x\n---\n",
  "content/team/notes.txt": "not an entry",
  "content/events/.gitkeep": "",
  "content/posts/hello.md": "---\ntitle: Hello\ndraft: true\n---\n\nHi.\n",
  "content/notes/hello.md": "---\ntitle: Hello\ndraft: true\n---\n\nHi.\n",
  "content/Bad Folder/x.md": "---\ntitle: x\n---\n",
  "content/loose.md": "---\ntitle: loose\n---\n",
};
const project = () => testProject(files);
const read = (p: ReturnType<typeof project>, file: string) =>
  readFileSync(join(p.root, file), "utf8");

test("a collection is a folder in content/, and an entry a .md file in it", async () => {
  const p = project();
  expect(await listCollections(p)).toEqual([
    { collection: "events", entries: 0 },
    { collection: "notes", entries: 1 },
    { collection: "team", entries: 3 },
  ]);
  expect(await listEntries(p, "team")).toEqual([
    { slug: "ada-okafor", title: "Ada Okafor", draft: false },
    { slug: "ben-ito", title: "Ben Ito", draft: false },
    {
      slug: "broken",
      title: null,
      problem: "The entry needs front matter between two --- lines.",
    },
  ]);
  await expect(listEntries(p, "posts")).rejects.toThrow(
    "content/posts holds the site's articles: use Articles",
  );
  expect(await listEntries(p, "events")).toEqual([]);
  expect(await listCollections(testProject({}))).toEqual([]);
});

test("names that are not names, and folders that are not there, are refused", async () => {
  const p = project();
  for (const name of ["../src", "Team", "a/b", "", "a--b", "x".repeat(81)]) {
    await expect(listEntries(p, name)).rejects.toThrow(
      "A collection is named with at most 80 characters",
    );
    await expect(readEntry(p, "team", name)).rejects.toThrow(
      "An entry's file is named with at most 80 characters",
    );
  }
  await expect(listEntries(p, "nope")).rejects.toThrow(
    "This project has no content/nope folder.",
  );
  await expect(readEntry(p, "team", "nobody")).rejects.toThrow(
    "There is no entry named nobody.",
  );
});

test("fields are read from how the file writes them; the rest is not a field", async () => {
  const entry = await readEntry(project(), "team", "ada-okafor");
  expect(entry.fields).toEqual([
    { key: "name", kind: "text", value: "Ada Okafor" },
    { key: "role", kind: "text", value: "Editor: fiction" },
    { key: "order", kind: "number", value: 2 },
    { key: "joined", kind: "date", value: "2021-03-04" },
    { key: "remote", kind: "switch", value: true },
    { key: "genres", kind: "list", value: ["fiction", "essays"] },
    { key: "languages", kind: "list", value: ["English", "Igbo"] },
  ]);
  expect(entry.body).toBe("\nAda edits the **fiction** list.\n");
});

test("a save changes only the lines of the fields that changed", async () => {
  const p = project();
  const entry = await readEntry(p, "team", "ada-okafor");
  const saved = await saveEntry(
    p,
    "team",
    "ada-okafor",
    {
      fields: {
        name: "Ada Okafor",
        role: "Fiction editor",
        order: 3,
        remote: false,
        genres: ["fiction"],
        languages: ["English", "Igbo", "French: some"],
      },
    },
    entry.version,
  );
  expect(read(p, "content/team/ada-okafor.md")).toBe(
    ADA.replace('role: "Editor: fiction"', "role: Fiction editor")
      .replace("order: 2", "order: 3")
      .replace("remote: true", "remote: false")
      .replace("genres: [fiction, essays]", "genres: [fiction]")
      .replace("  - Igbo\n", '  - Igbo\n  - "French: some"\n'),
  );
  expect(saved.version).not.toBe(entry.version);
  // The words alone; and the same again writes nothing.
  const again = await saveEntry(
    p,
    "team",
    "ada-okafor",
    { fields: {}, body: "\nNew words.\n" },
    saved.version,
  );
  expect(read(p, "content/team/ada-okafor.md")).toContain(
    "---\n\nNew words.\n",
  );
  expect(
    (await saveEntry(p, "team", "ada-okafor", { fields: {} }, again.version))
      .version,
  ).toBe(again.version);
});

test("a field keeps its kind, and a refused save writes nothing", async () => {
  const p = project();
  const { version } = await readEntry(p, "team", "ada-okafor");
  const refused = async (fields: Record<string, unknown>, why: string) => {
    await expect(
      saveEntry(p, "team", "ada-okafor", { fields }, version),
    ).rejects.toThrow(why);
    expect(read(p, "content/team/ada-okafor.md")).toBe(ADA);
  };
  await refused(
    { joined: "2021-02-30" },
    "joined is a real date written YYYY-MM-DD.",
  );
  await refused({ order: "3" }, "order is a number, written with digits only.");
  await refused({ order: Infinity }, "order is a number");
  await refused({ order: 1e21 }, "order is a number");
  await refused({ name: "a\u2028b" }, "name is one line");
  await refused({ remote: "yes" }, "remote is true or false.");
  await refused(
    { name: "two\nlines" },
    "name is one line of at most 2000 characters.",
  );
  await refused({ genres: [""] }, "genres is a list of at most 100 items");
  await refused({ genres: "fiction" }, "genres is a list of at most 100 items");
  await refused(
    { bio: "x" },
    'This entry has no field "bio". Its fields: name, role, order, joined, remote, genres, languages. A field is added in the file.',
  );
  await refused({ social: "x" }, 'This entry has no field "social".');
  await expect(
    saveEntry(p, "team", "ada-okafor", { fields: {}, body: 5 }, version),
  ).rejects.toThrow("The words must be Markdown text");
  // Changed since it was read: refused.
  writeFileSync(join(p.root, "content/team/ada-okafor.md"), ADA + "More.\n");
  await expect(
    saveEntry(p, "team", "ada-okafor", { fields: { order: 9 } }, version),
  ).rejects.toThrow("This entry changed since you opened it.");
});

test("text is written so it reads back the same, with the file's line endings", async () => {
  const crlf = "---\r\ntitle: One\r\nplace: Hall\r\n---\r\n\r\nWords.\r\n";
  const p = testProject({ "content/events/one.md": crlf });
  let { version } = await readEntry(p, "events", "one");
  for (const value of [
    "$1 $& and `back`",
    'He said "hi": twice',
    "true",
    "2026-01-02",
    "42",
    "# not a comment",
    "",
    "  padded  ",
  ]) {
    ({ version } = await saveEntry(
      p,
      "events",
      "one",
      { fields: { place: value } },
      version,
    ));
    const entry = await readEntry(p, "events", "one");
    // A place stays text, whatever its words look like.
    expect(entry.fields[1]).toMatchObject({ key: "place" });
    expect(String(entry.fields[1]!.value)).toBe(value.trim());
    expect(read(p, "content/events/one.md")).toMatch(
      /^---\r\ntitle: One\r\nplace:.*\r\n---\r\n\r\nWords\.\r\n$/,
    );
  }
});

test("a value sent back as it was read is kept as the file has it", async () => {
  const text = "---\ntitle: T\nwho:\n  - Ito, Ben\n---\n";
  const p = testProject({ "content/events/t.md": text });
  const entry = await readEntry(p, "events", "t");
  expect(entry.fields[1]).toEqual({
    key: "who",
    kind: "list",
    value: ["Ito, Ben"],
  });
  await saveEntry(
    p,
    "events",
    "t",
    { fields: { title: "T2", who: ["Ito, Ben"] } },
    entry.version,
  );
  expect(read(p, "content/events/t.md")).toBe(text.replace("T\n", "T2\n"));
});

test("words sent back with other line ends only are kept as the file has them", async () => {
  const text = "---\ntitle: T\n---\n\nOne\r\ntwo\nthree\n";
  const p = testProject({ "content/events/t.md": text });
  const { version } = await readEntry(p, "events", "t");
  await saveEntry(
    p,
    "events",
    "t",
    { fields: { title: "T2" }, body: "\nOne\ntwo\nthree\n" },
    version,
  );
  expect(read(p, "content/events/t.md")).toBe(text.replace("T\n", "T2\n"));
});

test("a person's save of an entry is made after they took back their own, and never over anyone else's", async () => {
  const me = "mara@example.com";
  const p = project();
  const path = join(p.root, "content/team/ada-okafor.md");
  const { version: opened } = await readEntry(p, "team", "ada-okafor");
  const save = (name: string, version: string, person?: string) =>
    saveEntry(p, "team", "ada-okafor", { fields: { name } }, version, person);
  const stale = "This entry changed since you opened it.";
  const { version } = await save("First", opened, me);
  const first = readFileSync(path, "utf8");
  // Another window of theirs still shows the entry without that save.
  await expect(save("Other window", opened, me)).rejects.toThrow(stale);
  writeFileSync(path, ADA);
  rememberUndo(me, path, first, ADA);
  await expect(save("Again", version)).rejects.toThrow(stale);
  await expect(save("Again", version, "sam@example.com")).rejects.toThrow(
    stale,
  );
  // What the file has already is saved, as the version it has.
  expect((await save("Ada Okafor", version, me)).version).toBe(opened);
  const again = await save("Again", version, me);
  expect(readFileSync(path, "utf8")).toBe(ADA.replace("Ada Okafor", "Again"));
  // The same text put back, and not by their Undo.
  writeFileSync(path, ADA);
  await expect(save("More", again.version, me)).rejects.toThrow(stale);
  expect(readFileSync(path, "utf8")).toBe(ADA);
});

test("a new entry takes the collection's own fields, empty, with its title", async () => {
  const p = project();
  const made = await newEntry(p, "team", "Cy Brandt", "2026-12-21");
  expect(made.slug).toBe("cy-brandt");
  expect(read(p, "content/team/cy-brandt.md")).toBe(
    '---\nname: Cy Brandt\nrole: ""\norder: 0\njoined: 2026-12-21\nremote: false\ngenres: []\nlanguages: []\n---\n\n',
  );
  expect(
    (await readEntry(p, "team", "cy-brandt")).fields.map((f) => f.kind),
  ).toEqual(["text", "text", "number", "date", "switch", "list", "list"]);
  // The same title again gets the next file name; nothing is overwritten.
  expect((await newEntry(p, "team", "Cy Brandt", "2026-12-21")).slug).toBe(
    "cy-brandt-2",
  );
  // An empty collection starts with a title; a draft switch starts on.
  await newEntry(p, "events", "Winter Reading Night!", "2026-12-21");
  expect(read(p, "content/events/winter-reading-night.md")).toBe(
    "---\ntitle: Winter Reading Night!\n---\n\n",
  );
  expect(await listEntries(p, "notes")).toEqual([
    { slug: "hello", title: "Hello", draft: true },
  ]);
  await newEntry(p, "notes", "Second", "2026-12-21");
  expect(read(p, "content/notes/second.md")).toBe(
    "---\ntitle: Second\ndraft: true\n---\n\n",
  );
  await expect(newEntry(p, "team", "!!!", "2026-12-21")).rejects.toThrow(
    "The title needs a letter from A to Z or a digit",
  );
  await expect(newEntry(p, "team", " ", "2026-12-21")).rejects.toThrow(
    "The title is one line of 1 to 200 characters.",
  );
  expect(existsSync(join(p.root, "content/team/.md"))).toBe(false);
});

test("the MCP tools list, read, change and start entries", async () => {
  const p = project();
  const tools = studioTools(p);
  async function run(name: string, input: Record<string, unknown>) {
    const tool = tools.find((each) => each.name === name)!;
    expect(invalidToolInput(tool.inputSchema, input)).toBeNull();
    const result = await tool.run(input);
    if (typeof result !== "string") throw new Error("Expected a text answer.");
    return JSON.parse(result);
  }
  expect(await run("list_collections", {})).toContainEqual({
    collection: "team",
    entries: 3,
  });
  expect(await run("list_entries", { collection: "team" })).toHaveLength(3);
  const entry = await run("read_entry", {
    collection: "team",
    slug: "ben-ito",
  });
  expect(entry.fields).toEqual([
    { key: "name", kind: "text", value: "Ben Ito" },
    { key: "role", kind: "text", value: "Buyer" },
  ]);
  // The words are left out: only the role's line changes.
  await run("write_entry", {
    collection: "team",
    slug: "ben-ito",
    fields: JSON.stringify({ role: "Head buyer" }),
    version: entry.version,
  });
  expect(read(p, "content/team/ben-ito.md")).toBe(
    "---\nname: Ben Ito\nrole: Head buyer\n---\n\nBen.\n",
  );
  const write = tools.find((each) => each.name === "write_entry")!;
  await expect(
    write.run({
      collection: "team",
      slug: "ben-ito",
      fields: "[]",
      version: "x",
    }),
  ).rejects.toThrow("fields must be a JSON object");
  expect(
    (await run("new_entry", { collection: "team", title: "Dee Park" })).slug,
  ).toBe("dee-park");
});

test("only a value that would be written back the same way is a field", async () => {
  const text = `---
a: 2 # note
b: "Hello" # c
c: [x, y] # c
d: "caf\\xe9"
e: True
f: yes
g: ~
h: 2021-03-04T10:00:00Z
i: 007
j: 1.0
k: 1e3
l: [[1, 2], [3]]
m: [{a: 1}, b]
n: [a, b,]
o: "  padded "
p: "line\\nbreak"
q: 1
q: 2
r:
  - a

  - b
s:
  - a # first
t: -5
u: 'it''s'
v: ["a, b", c, 2020, true]
w:
- x
- 2021
---
Body`;
  const p = testProject({ "content/odd/one.md": text });
  const entry = await readEntry(p, "odd", "one");
  expect(entry.fields).toEqual([
    { key: "t", kind: "number", value: -5 },
    { key: "u", kind: "text", value: "it's" },
    { key: "v", kind: "list", value: ["a, b", "c", "2020", "true"] },
    { key: "w", kind: "list", value: ["x", "2021"] },
  ]);
  // Items that stay are written as they were; only the new one is new.
  await saveEntry(
    p,
    "odd",
    "one",
    {
      fields: {
        v: ["a, b", "2020", "true", "d, e"],
        w: ["2021", "z"],
        u: "",
      },
    },
    entry.version,
  );
  expect(read(p, "content/odd/one.md")).toBe(
    text
      .replace(`v: ["a, b", c, 2020, true]`, `v: ["a, b", 2020, true, "d, e"]`)
      .replace("w:\n- x\n- 2021\n", "w:\n- 2021\n- z\n")
      .replace("u: 'it''s'", 'u: ""'),
  );
  expect((await readEntry(p, "odd", "one")).fields[1]).toEqual({
    key: "u",
    kind: "text",
    value: "",
  });
});

test("a save keeps a byte order mark and the closing line as written", async () => {
  for (const text of [
    "\uFEFF---\nname: A\n---\nBody\n",
    "---\nname: A\n---",
    "---\r\nname: A\r\n---\n\nBody.\n",
    "---\n---\n",
  ]) {
    const p = testProject({ "content/odd/one.md": text });
    const entry = await readEntry(p, "odd", "one");
    expect(
      (await saveEntry(p, "odd", "one", { fields: {} }, entry.version)).version,
    ).toBe(entry.version);
    if (entry.fields.length === 0) continue;
    await saveEntry(p, "odd", "one", { fields: { name: "B" } }, entry.version);
    expect(read(p, "content/odd/one.md")).toBe(text.replace("A", "B"));
  }
});

test("a new entry's title is text, whatever the first entry wrote there", async () => {
  const p = testProject({
    "content/years/first.md": "---\ntitle: 2024\nrole: x\n---\n",
    "content/people/first.md": "---\nrole: x\n---\n",
  });
  await newEntry(p, "years", "Hello", "2026-12-21");
  expect(read(p, "content/years/hello.md")).toBe(
    '---\ntitle: Hello\nrole: ""\n---\n\n',
  );
  await newEntry(p, "people", "Hello", "2026-12-21");
  expect(read(p, "content/people/hello.md")).toBe(
    '---\ntitle: Hello\nrole: ""\n---\n\n',
  );
  await expect(newEntry(p, "people", "a\u2028b", "2026-12-21")).rejects.toThrow(
    "The title is one line",
  );
  await expect(newEntry(p, "people", "Ok", "2026-99-99")).rejects.toThrow(
    "today is a real date",
  );
});

test("links are not followed: a linked folder or file is not content", async () => {
  const p = project();
  const outside = testProject({ "x/secret.md": "---\ntitle: S\n---\n" });
  symlinkSync(join(outside.root, "x"), join(p.root, "content/linked"));
  symlinkSync(
    join(outside.root, "x/secret.md"),
    join(p.root, "content/team/secret.md"),
  );
  expect(
    (await listCollections(p)).map((each) => each.collection),
  ).not.toContain("linked");
  await expect(listEntries(p, "linked")).rejects.toThrow("no content/linked");
  expect((await listEntries(p, "team")).map((each) => each.slug)).not.toContain(
    "secret",
  );
  await expect(readEntry(p, "team", "secret")).rejects.toThrow(
    "must be a regular file",
  );
});
