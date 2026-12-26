import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { CHECKER } from "./after-change.ts";
import { loadCanvas, placeBeside, placeFrame } from "./canvas.ts";
import { changeElement, describeElement } from "./element.ts";
import { promoteDraft } from "./compare.ts";
import { createPage } from "./new-page.ts";
import {
  deletePage,
  listPages,
  watchingWrites,
  type Project,
} from "./project.ts";
import { setSaveHook } from "./saves.ts";
import { loadSelection, saveSelection } from "./selection.ts";
import { textHash } from "./source.ts";
import { testProject } from "./test-project.ts";
import { studioTools } from "./tools.ts";
import { History } from "./undo.ts";

// An assistant's tool never replaces text it has not read. A person (or
// anyone) changes a file at two moments: once the tool has begun and is about
// to write (`meanwhile`), and as late as an editor can be, while the
// new text is being put beside the file (`other.atLast`).
const other = vi.hoisted(() => ({
  /** Run once, as the new text is written to its temporary file. */
  atLast: null as (() => void) | null,
  /** Run once, just before a new file is put in its place. */
  atPlace: null as (() => void) | null,
  /** A disk without links: a file is only put in place by copying it. */
  noLinks: false,
  copies: 0,
  /** Run once, just before such a look. */
  beforeLook: null as (() => void) | null,
  /** Run in order, one after each look at a claim that is in the way. */
  atLook: [] as (() => void)[],
  /** Run once, as a folder is listed. */
  atListing: null as (() => void) | null,
  /** Run once, just after a folder was listed. */
  atListed: null as (() => void) | null,
}));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return {
    ...real,
    writeFileSync: (...args: Parameters<typeof real.writeFileSync>) => {
      real.writeFileSync(...args);
      const { atLast } = other;
      if (!atLast || !String(args[0]).endsWith(".tmp")) return;
      other.atLast = null;
      atLast();
    },
    statSync: (path: string, options: { throwIfNoEntry: false }) => {
      if (!path.endsWith(".saving.tmp")) return real.statSync(path, options);
      const { beforeLook } = other;
      other.beforeLook = null;
      beforeLook?.();
      const stats = real.statSync(path, options);
      other.atLook.shift()?.();
      return stats;
    },
  };
});
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    readdir: async (...args: Parameters<typeof real.readdir>) => {
      const { atListing } = other;
      other.atListing = null;
      atListing?.();
      const found = await real.readdir(...args);
      const { atListed } = other;
      other.atListed = null;
      atListed?.();
      return found;
    },
    link: async (...args: Parameters<typeof real.link>) => {
      const { atPlace } = other;
      other.atPlace = null;
      atPlace?.();
      if (other.noLinks)
        throw Object.assign(new Error("no links"), { code: "EPERM" });
      await real.link(...args);
    },
    copyFile: async (...args: Parameters<typeof real.copyFile>) => {
      other.copies++;
      await real.copyFile(...args);
    },
  };
});
afterEach(() => {
  other.atLast = null;
  other.atPlace = null;
  other.noLinks = false;
  other.copies = 0;
  other.beforeLook = null;
  other.atLook = [];
  other.atListing = null;
  other.atListed = null;
  setSaveHook(null, "");
});

const CARD = `<style>
  .card {
    color: black;
  }
</style>
<article class="card">Book</article>
`;
const PAGE = "<main>\n  <h1>Home</h1>\n  <p>Words</p>\n</main>\n";
const SHEET = ":root {\n  --ink: black;\n}\n";
const FILES = {
  "src/pages/index.html": PAGE,
  "src/pages/drafts/index-1.html": PAGE.replace("Home", "Bold home"),
  "src/pages/shelf.html":
    '<link rel="stylesheet" href="/css/styles.css" />\n<main></main>\n',
  "src/pages/css/styles.css": SHEET,
  "src/components/book-card/book-card.html": CARD,
  "scripts/feed.ts": "// feed\n// by date\n",
};
const CARD_FILE = "src/components/book-card/book-card.html";

/** A project, and a tool of it with `meanwhile` run just before its first write. */
function setup() {
  const project = testProject(FILES);
  const at = (file: string) => join(project.root, file);
  const read = (file: string) => readFileSync(at(file), "utf8");
  const save = (file: string, text: string) => {
    mkdirSync(dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text);
  };
  const run = async (
    name: string,
    input: Record<string, unknown>,
    meanwhile: () => void = () => undefined,
  ): Promise<{ text: string; version?: string }> => {
    const url = async () => {
      meanwhile();
      return null;
    };
    const tools = studioTools(project, { checker: { ...CHECKER, url } });
    const answer = await tools.find((each) => each.name === name)!.run(input);
    return typeof answer === "string" ? { text: answer } : answer;
  };
  /** No temporary file is left beside `file`. */
  const tidy = (file: string) =>
    expect(
      readdirSync(dirname(at(file))).filter((each) => each.endsWith(".tmp")),
    ).toEqual([]);
  return { project, at, read, save, run, tidy };
}

const EDITS: [string, string, Record<string, string>, [string, string]][] = [
  // The tool, its file, its input, and what the person changes elsewhere.
  [
    "edit_component",
    CARD_FILE,
    { name: "book-card", find: "Book<", replace: "A book<" },
    ["color: black;", "color: black;\n    padding: 9px;"],
  ],
  [
    "edit_page",
    "src/pages/index.html",
    { page: "index.html", find: "Home", replace: "Our shop" },
    ["Words", "New words"],
  ],
  [
    "edit_file",
    "scripts/feed.ts",
    { path: "scripts/feed.ts", find: "by date", replace: "by title" },
    ["// feed", "// the feed"],
  ],
];

test.each(EDITS)(
  "%s and a person's change at the same moment are both kept",
  async (name, file, input, [from, to]) => {
    const { read, save, run } = setup();
    const before = read(file);
    await run(name, input, () => save(file, before.replace(from, to)));
    expect(read(file)).toBe(
      before.replace(from, to).replace(input.find!, input.replace!),
    );
  },
);

test.each(EDITS)(
  "%s of a piece the person has just changed is refused, and says to read again",
  async (name, file, input) => {
    const { read, save, run } = setup();
    const theirs = read(file).replace(input.find!, "Theirs<");
    await expect(run(name, input, () => save(file, theirs))).rejects.toThrow(
      "does not contain that text. It may have changed since you read it: read it again.",
    );
    expect(read(file)).toBe(theirs);
  },
);

test.each(EDITS)(
  "%s is refused when an editor saves the file at the last moment",
  async (name, file, input, [from, to]) => {
    const { read, save, run, tidy } = setup();
    const theirs = read(file).replace(from, to);
    other.atLast = () => save(file, theirs);
    await expect(run(name, input)).rejects.toThrow(
      "was saved by someone else at the same moment, so nothing was written. Read it again, then make the change again.",
    );
    expect(read(file)).toBe(theirs);
    tidy(file);
  },
);

test("write_entry and write_post tell an assistant to read again, not to close and open", async () => {
  const { read, save, run } = setup();
  const post = "content/posts/hello.md";
  const entry = "content/team/ada.md";
  save(
    post,
    "---\ntitle: Hello\ndescription: Hello\ndate: 2026-12-24\ntags: []\ndraft: true\n---\n\nWords\n",
  );
  save(entry, "---\nname: Ada\n---\n\nWords\n");
  const words =
    "Read it again, make your change to what it holds now, and send the new version.";
  const team = { collection: "team", slug: "ada" };
  const ada = JSON.parse((await run("read_entry", team)).text);
  const hello = JSON.parse((await run("read_post", { slug: "hello" })).text);
  for (const file of [post, entry]) save(file, `${read(file)}Theirs\n`);
  await expect(
    run("write_entry", { ...team, fields: "{}", version: ada.version }),
  ).rejects.toThrow(`This entry changed since you opened it. ${words}`);
  await expect(
    run("write_post", { ...hello, tags: "", updated: "" }),
  ).rejects.toThrow(`This article changed since you opened it. ${words}`);
});

/** The tools that write a whole file: how each reads it, and its input. */
const WHOLE: [string, string, string, Record<string, string>, string][] = [
  [
    "write_component",
    CARD_FILE,
    "read_component",
    { name: "book-card" },
    "html",
  ],
  [
    "write_page",
    "src/pages/index.html",
    "read_page",
    { page: "index.html" },
    "html",
  ],
  [
    "write_file",
    "scripts/feed.ts",
    "read_file",
    { path: "scripts/feed.ts" },
    "source",
  ],
];
const NEW = "<p>All new</p>\n";
const STALE =
  "changed since that version was read, so nothing was written and the newer text is kept. Read it again, make your change to what it holds now, and send the new version.";

test.each(WHOLE)(
  "%s replaces only the text whose version it is given",
  async (name, file, reader, where, key) => {
    const { read, save, run, tidy } = setup();
    const input = { ...where, [key]: NEW };
    const first = read(file);

    // Never read: refused, and told how.
    await expect(run(name, input)).rejects.toThrow(
      "is already there, so nothing was written. To replace it, read it first and send the version that reading gives with the whole new text.",
    );
    expect(read(file)).toBe(first);

    // Read, and changed by the person long before the write.
    const old = await run(reader, where);
    expect(old.text).toBe(first);
    save(file, `${first}<!-- theirs -->\n`);
    await expect(run(name, { ...input, version: old.version })).rejects.toThrow(
      STALE,
    );

    // Read again, and changed while the tool works, then at the last moment.
    const { version } = await run(reader, where);
    const newer = `${first}<!-- newer -->\n`;
    await expect(
      run(name, { ...input, version }, () => save(file, newer)),
    ).rejects.toThrow(STALE);
    expect(read(file)).toBe(newer);
    const again = await run(reader, where);
    other.atLast = () => save(file, first);
    await expect(
      run(name, { ...input, version: again.version }),
    ).rejects.toThrow(STALE);
    expect(read(file)).toBe(first);
    tidy(file);

    // Read as it is now: replaced, and the answer's version serves the next.
    const now = await run(reader, where);
    const done = await run(name, { ...input, version: now.version });
    expect(read(file)).toBe(NEW);
    await run(name, { ...where, [key]: first, version: done.version });
    expect(read(file)).toBe(first);
  },
);

test.each(WHOLE)(
  "%s does not bring back a file the person deleted meanwhile",
  async (name, file, reader, where, key) => {
    const { at, run } = setup();
    const { version } = await run(reader, where);
    await expect(
      run(name, { ...where, [key]: NEW, version }, () => rmSync(at(file))),
    ).rejects.toThrow(/is (no longer|already) there, so nothing was written/);
    expect(existsSync(at(file))).toBe(false);
  },
);

const THEIRS = "<p>Theirs</p>\n";
const CREATES: [string, string, (project: Project) => Promise<unknown>][] = [
  [
    "write_page",
    "src/pages/new.html",
    (project) => tool(project, "write_page", { page: "new.html", html: NEW }),
  ],
  [
    "write_component",
    "src/components/new-card/new-card.html",
    (project) =>
      tool(project, "write_component", { name: "new-card", html: NEW }),
  ],
  [
    "write_file",
    "scripts/new.ts",
    (project) =>
      tool(project, "write_file", { path: "scripts/new.ts", source: NEW }),
  ],
  [
    "duplicate_page",
    "src/pages/drafts/index-2.html",
    (project) => tool(project, "duplicate_page", { page: "index.html" }),
  ],
  [
    "Insert, New page",
    "src/pages/hours.html",
    (project) => createPage(project, "Hours"),
  ],
  [
    "extract_selection",
    "src/components/new-card/new-card.html",
    async (project) => {
      const at = "src/pages/index.html:3:3";
      const { version } = await describeElement(project, at);
      await saveSelection(project, { frame: "f1", at, version });
      return tool(project, "extract_selection", { name: "new-card" });
    },
  ],
];
async function tool(
  project: Project,
  name: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  // No checker of its own: the writes are heard by the test's.
  return studioTools(project, { checker: { ...CHECKER, url } })
    .find((each) => each.name === name)!
    .run(input);
}
let arrives: () => void = () => undefined;
const url = async () => {
  arrives();
  return null;
};

test.each(CREATES)(
  "%s never takes the place of a file made at the same moment",
  async (_name, file, make) => {
    for (const when of ["first write", "atLast", "atPlace"] as const) {
      const { project, read, save, tidy } = setup();
      const appear = () => save(file, THEIRS);
      arrives = when === "first write" ? appear : () => undefined;
      if (when !== "first write") other[when] = appear;
      await expect(
        watchingWrites(
          async () => arrives(),
          () => make(project),
        ),
      ).rejects.toThrow(/already/);
      expect(read(file)).toBe(THEIRS);
      tidy(file);
    }
  },
);

test("promote_page keeps a change made to the page meanwhile, and the draft", async () => {
  const { read, save, run } = setup();
  const theirs = PAGE.replace("Words", "New words");
  const draft = read("src/pages/drafts/index-1.html");
  await expect(
    run("promote_page", { draft: "drafts/index-1.html" }, () =>
      save("src/pages/index.html", theirs),
    ),
  ).rejects.toThrow(
    "index.html changed at the same moment, so nothing was replaced. Compare drafts/index-1.html with it again before using it.",
  );
  expect(read("src/pages/index.html")).toBe(theirs);
  expect(read("src/pages/drafts/index-1.html")).toBe(draft);
});

test("a draft changed while it is put in the page's place is not deleted", async () => {
  const { project, read, save, run } = setup();
  const draft = read("src/pages/drafts/index-1.html");
  const theirs = draft.replace("Words", "New words");
  // The save hook runs after the page is written, before the draft goes.
  setSaveHook(
    () => save("src/pages/drafts/index-1.html", theirs),
    project.root,
  );
  await expect(
    run("promote_page", { draft: "drafts/index-1.html" }),
  ).rejects.toThrow(
    "index.html now has what drafts/index-1.html had, but drafts/index-1.html changed at the same moment, so it was kept.",
  );
  expect(read("src/pages/index.html")).toBe(draft);
  expect(read("src/pages/drafts/index-1.html")).toBe(theirs);
});

test("a change drawn from a position is refused, and says to read again, not to select", async () => {
  const { project, read, save, run } = setup();
  const at = "src/pages/index.html:2:3";
  const { version } = await describeElement(project, at);
  const theirs = PAGE.replace("Words", "New words");
  await expect(
    run("change_element", { at, version, op: "text", text: "Shop" }, () =>
      save("src/pages/index.html", theirs),
    ),
  ).rejects.toThrow(
    "src/pages/index.html changed since this was drawn. Read it again (describe_element or read_component) and make the change to what it holds now.",
  );
  expect(read("src/pages/index.html")).toBe(theirs);
  // The same for a component's new variant.
  const card = CARD.replace("black", "gray");
  await expect(
    run("create_variant", { component: "book-card", name: "quiet" }, () =>
      save(CARD_FILE, card),
    ),
  ).rejects.toThrow("Read it again (describe_element or read_component)");
  expect(read(CARD_FILE)).toBe(card);
});

test("set_tokens keeps a change made to the stylesheet meanwhile", async () => {
  const { read, save, run } = setup();
  const sheet = "src/pages/css/styles.css";
  const theirs = `${SHEET}a {\n  color: red;\n}\n`;
  await expect(
    run("set_tokens", { tokens: "--ink: navy;" }, () => save(sheet, theirs)),
  ).rejects.toThrow("changed since it was read. Try again.");
  expect(read(sheet)).toBe(theirs);
});

test("a frame the person moves while a tool changes the canvas stays where they put it", async () => {
  const { project, read, save, run } = setup();
  await run("open_page", { page: "index.html" });
  const canvas = JSON.parse(read("studio.json"));
  canvas.frames[0].x = 4321;
  const moved = JSON.stringify(canvas, null, 2) + "\n";
  // While the pages are listed: the tool works on the canvas as it is then.
  const input = { page: "shelf.html" };
  await loadCanvas(project);
  other.atListing = () => save("studio.json", moved);
  await run("add_frame", input);
  const [first, second] = await loadCanvas(project);
  expect(first).toMatchObject({ page: "index.html", x: 4321 });
  expect(second).toMatchObject({ page: "shelf.html" });
  // At the last moment: nothing is written.
  other.atLast = () => save("studio.json", moved);
  await expect(run("add_frame", input)).rejects.toThrow(
    "The canvas was changed by someone else at the same moment, so this change to it was not made. Try again.",
  );
  expect(read("studio.json")).toBe(moved);
});

test.each([false, true])(
  "a new file is put in its place in one step, or copied on a disk without links (%s)",
  async (noLinks) => {
    const { at, read, run, tidy } = setup();
    const file = "scripts/new.ts";
    const make = () => run("write_file", { path: file, source: NEW });
    other.noLinks = noLinks;
    await make();
    expect(read(file)).toBe(NEW);
    expect(other.copies).toBe(noLinks ? 1 : 0);
    tidy(file);
    // Copied, it does not take the place of another either.
    rmSync(at(file));
    other.atPlace = () => writeFileSync(at(file), THEIRS);
    await expect(make()).rejects.toThrow("already there");
    expect(read(file)).toBe(THEIRS);
    tidy(file);
  },
);

/** Every byte stays when a tool refuses a file that is not UTF-8 text. */
test.each([
  ["edit_page", "src/pages/index.html", { page: "index.html" }],
  ["edit_component", CARD_FILE, { name: "book-card" }],
  ["edit_file", "src/pages/css/styles.css", {}],
  ["write_page", "src/pages/index.html", { page: "index.html", html: NEW }],
  ["write_component", CARD_FILE, { name: "book-card", html: NEW }],
  [
    "write_file",
    "src/pages/css/styles.css",
    { path: "src/pages/css/styles.css", source: NEW },
  ],
])("%s refuses a file that is not UTF-8 text", async (name, file, where) => {
  const { at, run, tidy } = setup();
  const latin = Buffer.from([0x61, 0xe9, 0x62]);
  writeFileSync(at(file), latin);
  const input = name.startsWith("edit")
    ? { ...where, path: file, find: "a", replace: "c" }
    : { ...where, version: textHash(latin.toString("utf8")) };
  await expect(run(name, input)).rejects.toThrow(
    `${basename(file)} is not UTF-8 text, so the studio does not change it.`,
  );
  expect(readFileSync(at(file)).equals(latin)).toBe(true);
  tidy(file);
});

test.each(WHOLE)(
  "%s takes a version with the label it was given with",
  async (name, file, reader, where, key) => {
    const { read, run } = setup();
    const { version } = await run(reader, where);
    await run(name, { ...where, [key]: NEW, version: `version: ${version}` });
    expect(read(file)).toBe(NEW);
    await expect(
      run(name, { ...where, [key]: "", version: "version: 0123456789" }),
    ).rejects.toThrow(STALE);
  },
);

/** What another of the studio's processes is told when it edits the page. */
function editElsewhere(project: Project): string {
  const source = `
    const { editPage, openProject } = await import(${JSON.stringify(join(import.meta.dirname, "project.ts"))});
    const project = openProject(${JSON.stringify(project.root)});
    await editPage(project, "index.html", { find: "Words", replace: "Theirs" })
      .then(() => console.log("written"), (error) => console.log(error.message));`;
  return spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", source],
    { encoding: "utf8" },
  ).stdout.trim();
}
const SAVING =
  "index.html is being saved by someone else at this moment, so it was left as it is. Try again.";

test("while one of the studio's processes saves a file, another is refused, and neither change is lost", async () => {
  const { project, read, run, tidy } = setup();
  // A second process, as an agent's MCP server is one beside the canvas, at
  // the moment this one has read the file and is about to replace it.
  let said = "";
  other.atLast = () => {
    said = editElsewhere(project);
  };
  await run("edit_page", {
    page: "index.html",
    find: "Home",
    replace: "Our shop",
  });
  expect(said).toBe(SAVING);
  expect(read("src/pages/index.html")).toBe(PAGE.replace("Home", "Our shop"));
  tidy("src/pages/index.html");
});

test("a claim another process holds stops a save, a delete and an undo; one left by a killed studio does not", async () => {
  const { project, at, read, save, run, tidy } = setup();
  const file = "src/pages/index.html";
  const taken = "index.html is being saved by someone else at this moment";
  const edit = { page: "index.html", find: "Home", replace: "Shop" };
  const history = new History();
  history.record("typing", [{ path: at(file), before: "Before", after: PAGE }]);
  save(`${file}.saving.tmp`, "");
  await expect(run("edit_page", edit)).rejects.toThrow(taken);
  await expect(deletePage(project, "index.html")).rejects.toThrow(taken);
  await expect(history.undo(project.root)).rejects.toThrow(
    `Nothing was undone: ${taken}`,
  );
  expect(read(file)).toBe(PAGE);
  // The step stays: the same undo works once the other is done.
  rmSync(at(`${file}.saving.tmp`));
  expect(await history.undo(project.root)).toBe("typing");
  expect(read(file)).toBe("Before");

  save(file, PAGE);
  save(`${file}.saving.tmp`, "");
  const old = new Date(Date.now() - 11_000);
  utimesSync(at(`${file}.saving.tmp`), old, old);
  await run("edit_page", edit);
  expect(read(file)).toBe(PAGE.replace("Home", "Shop"));
  tidy(file);
});

test("a claim that another process takes while an earlier one is looked at stays, and the save is refused", async () => {
  const { at, read, save, run } = setup();
  const file = "src/pages/index.html";
  const claim = `${file}.saving.tmp`;
  const edit = { page: "index.html", find: "Home", replace: "Shop" };
  const old = new Date(Date.now() - 11_000);
  const claimAnew = () => {
    rmSync(at(claim), { force: true });
    save(claim, "theirs");
  };
  const refused = async () => {
    await expect(run("edit_page", edit)).rejects.toThrow(SAVING);
    expect(read(claim)).toBe("theirs");
    expect(read(file)).toBe(PAGE);
    expect(existsSync(at(`${claim}.tmp`))).toBe(false);
  };

  // Given up just before the look, and taken again just after it.
  save(claim, "");
  other.beforeLook = () => rmSync(at(claim));
  other.atLook = [claimAnew];
  await refused();

  // Left by a killed studio when seen; removed and taken since.
  utimesSync(at(claim), old, old);
  other.atLook = [claimAnew];
  await refused();

  // Removed since, and taken just after the second look.
  utimesSync(at(claim), old, old);
  other.atLook = [() => rmSync(at(claim)), claimAnew];
  await refused();
});

test("a claim that was left is removed by one process at a time", async () => {
  const { project, at, read, save, run, tidy } = setup();
  const file = "src/pages/index.html";
  const claim = `${file}.saving.tmp`;
  save(claim, "");
  const old = new Date(Date.now() - 11_000);
  utimesSync(at(claim), old, old);
  let said = "";
  // Just before this one removes it.
  other.atLook = [() => undefined, () => (said = editElsewhere(project))];
  await run("edit_page", { page: "index.html", find: "Home", replace: "Shop" });
  expect(said).toBe(SAVING);
  expect(read(file)).toBe(PAGE.replace("Home", "Shop"));
  tidy(file);
});

// A command that writes two files says what became of the first when the
// second is refused: another process holds the second one's claim.
const CLAIMED = "is being saved by someone else at this moment";
const pagesIn = (project: Project): string[] =>
  readdirSync(project.pagesDir, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".html"));

test("write_page and duplicate_page answer that the page was made when the canvas is being saved", async () => {
  const { project, at, read, save, run } = setup();
  await loadCanvas(project);
  save("studio.json.saving.tmp", "");
  const made = await run("write_page", { page: "new.html", html: NEW });
  expect(made.text).toContain(
    "Created new.html, served at /new. It could not be put on the canvas: studio.json is being saved by someone else at this moment, so it was left as it is. Do not write the page again: open_page shows it.",
  );
  expect(made.text).not.toMatch(/nothing was changed|Try again/);
  expect(made.version).toBe(textHash(NEW));
  expect(read("src/pages/new.html")).toBe(NEW);

  const before = pagesIn(project);
  const copied = await run("duplicate_page", { page: "index.html" });
  expect(copied.text).toContain(
    "Copied index.html to drafts/index-2.html, served at /drafts/index-2. It could not be put on the canvas: studio.json",
  );
  expect(copied.text).not.toMatch(/nothing was changed|Try again/);
  expect(pagesIn(project)).toHaveLength(before.length + 1);

  // What it was told to do works once the other is done.
  rmSync(at("studio.json.saving.tmp"));
  await run("open_page", { page: "new.html" });
  expect((await loadCanvas(project)).map((frame) => frame.page)).toContain(
    "new.html",
  );
});

test("Insert, New page says that the page was made when the canvas is being saved", async () => {
  const { project, at, save } = setup();
  await loadCanvas(project);
  save("studio.json.saving.tmp", "");
  // As the studio's own route does it (POST /api/new-page).
  const { page, layout } = await createPage(project, "Hours");
  await expect(placeBeside(project, page, layout)).rejects.toThrow(
    "hours.html was made, but it could not be put on the canvas. studio.json is being saved by someone else at this moment, so it was left as it is. Do not make the page again: open it from the list of pages.",
  );
  expect(existsSync(at("src/pages/hours.html"))).toBe(true);
});

test.each([
  ["an agent", true],
  ["a person", false],
])(
  "promoting a draft for %s says the page was replaced when the draft is being saved, and again finishes it",
  async (_who, agent) => {
    const { project, at, read, save } = setup();
    const file = "src/pages/drafts/index-1.html";
    const draft = read(file);
    save(`${file}.saving.tmp`, "");
    const promote = async () =>
      promoteDraft(
        project,
        "drafts/index-1.html",
        await listPages(project),
        undefined,
        agent,
      );
    await expect(promote()).rejects.toThrow(
      "index.html now has what drafts/index-1.html had, but index-1.html is being saved by someone else at this moment, so it was left as it is. Try again.",
    );
    expect(read("src/pages/index.html")).toBe(draft);
    expect(read(file)).toBe(draft);
    rmSync(at(`${file}.saving.tmp`));
    await promote();
    expect(read("src/pages/index.html")).toBe(draft);
    expect(existsSync(at(file))).toBe(false);
  },
);

const TAGGED = PAGE.replace(
  "</main>",
  '  <book-card data-bascik-prop-title="A" />\n</main>',
);
const TWO: [string, string, string, string][] = [
  // The change, the element it is made to, the file it writes first, and its name.
  ["extract", "2:3", "src/components/shop-title/shop-title.html", "shop-title"],
  ["new-variant", "4:3", CARD_FILE, "quiet"],
];

test.each(TWO)(
  "%s leaves nothing behind when the page is being saved, so the same again works",
  async (op, place, file, name) => {
    const { project, at, read, save, tidy } = setup();
    const page = "src/pages/index.html";
    save(page, TAGGED);
    const held = existsSync(at(file)) ? read(file) : null;
    const change = () =>
      changeElement(project, `${page}:${place}`, textHash(TAGGED), {
        op,
        name,
      } as Parameters<typeof changeElement>[3]);
    save(`${page}.saving.tmp`, "");
    await expect(change()).rejects.toThrow(`index.html ${CLAIMED}`);
    expect(read(page)).toBe(TAGGED);
    expect(existsSync(at(file)) ? read(file) : null).toBe(held);
    rmSync(at(`${page}.saving.tmp`));
    await change();
    expect(read(file)).not.toBe(held);
    expect(read(page)).not.toBe(TAGGED);
    tidy(page);
  },
);

test.each(TWO)(
  "%s that cannot take its first file back says what is still there",
  async (op, place, file, name) => {
    const { project, at, read, save } = setup();
    const page = "src/pages/index.html";
    save(page, TAGGED);
    // A save hook that formats the component, so it is not what was written.
    setSaveHook(({ after }) => {
      if (after !== null) writeFileSync(at(file), `${after}\n`);
    }, project.root);
    save(`${page}.saving.tmp`, "");
    const failed = changeElement(
      project,
      `${page}:${place}`,
      textHash(TAGGED),
      { op, name } as Parameters<typeof changeElement>[3],
    );
    await expect(failed).rejects.toThrow(
      /^index\.html is being saved by someone else at this moment, so it was left as it is\. The (component <shop-title>|variant "quiet" of <book-card>) was made before that and is still there/,
    );
    expect(read(file)).toContain(op === "extract" ? "<h1" : '"quiet"');
    expect(read(page)).toBe(TAGGED);
  },
);

test("a change made is not answered as refused when a save hook writes the file again", async () => {
  const { project, at, read, run } = setup();
  const page = "src/pages/index.html";
  setSaveHook(({ file, after }) => {
    if (file === page) writeFileSync(at(page), `${after}\n`);
  }, project.root);
  const place = `${page}:3:3`;
  const { version } = await describeElement(project, place);
  await saveSelection(project, { frame: "f1", at: place, version });
  const done = await run("change_element", {
    at: place,
    version,
    op: "duplicate",
  });
  expect(done.text).toContain("Put a copy after it.");
  expect(read(page).split("<p>Words</p>")).toHaveLength(3);
  expect(await loadSelection(project)).toEqual({ frame: "f1", at: null });
});

test("a page and its frame made while the canvas's pages are listed keep their frame", async () => {
  const { project, read, save } = setup();
  await loadCanvas(project);
  const canvas = JSON.parse(read("studio.json"));
  const [first] = canvas.frames;
  canvas.frames.push({ ...first, id: "f2", page: "hours.html", x: 1360 });
  other.atListed = () => {
    save("src/pages/hours.html", NEW);
    save("studio.json", JSON.stringify(canvas));
  };
  await placeFrame(project, "f1", { x: 50 });
  expect(await loadCanvas(project)).toMatchObject([
    { id: "f1", page: "index.html", x: 50 },
    { id: "f2", page: "hours.html", x: 1360 },
  ]);
});
