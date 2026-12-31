import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  addExample,
  defaultExamplesSource,
  listExamples,
  loadCatalog,
} from "./examples.ts";
import { serveMcp } from "./mcp.ts";
import { setSaveHook } from "./saves.ts";
import { listFiles, openProject, type Project } from "./project.ts";
import { testProject } from "./test-project.ts";
import { STUDIO_INSTRUCTIONS, studioTools } from "./tools.ts";

const REPOSITORY = join(import.meta.dirname, "..", "..");
const EXAMPLES = join(REPOSITORY, "examples");

/** A bundle as `examples.json` holds one, in a file of the test's own. */
function bundleFile(project: Project, bundle: unknown): string {
  const file = join(project.root, "..", "examples.json");
  writeFileSync(
    file,
    typeof bundle === "string" ? bundle : JSON.stringify(bundle),
  );
  return file;
}

const component = (
  name: string,
  files: Record<string, string>,
  uses: string[] = [],
) => ({
  name,
  kind: "component",
  title: name,
  description: `The ${name}. With a second sentence.`,
  docs: `/example-components/${name}`,
  files: Object.entries(files).map(([path, content]) => ({
    path,
    content,
    uses: path.endsWith(".html") ? uses : [],
  })),
});

/** A made-up catalog: a card that uses a badge and keeps its links beside it. */
const MADE_UP = {
  version: 1,
  examples: [
    component(
      "book-card",
      {
        "book-card.html":
          '<!-- @bascik\nA card for one book.\n@prop title - The book\'s title.\n-->\n<article data-testid="book-card"><h2 data-bascik-prop-title>Untitled</h2><book-badge /></article>\n',
        "links.ts": "export const links = [];\n",
      },
      ["book-badge"],
    ),
    component("book-badge", {
      "book-badge.html": '<span data-testid="book-badge">New</span>\n',
    }),
  ],
};

/** Serve `answer` for every request on 127.0.0.1; the server's address. */
async function serve(
  answer: (response: import("node:http").ServerResponse) => void,
): Promise<string> {
  const server: Server = createServer((_request, response) => answer(response));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  onTestFinished(
    () => new Promise<void>((done) => void server.close(() => done())),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const tool = (project: Project, name: string, examples?: string) =>
  studioTools(project, { examples }).find((each) => each.name === name)!;

test("list_examples lists every example component of the repository, one line each, in a reply small enough to read at once", async () => {
  const project = testProject();
  const reply = (await tool(project, "list_examples").run({})) as string;
  const listed = JSON.parse(reply) as { name: string; description: string }[];
  // The folder is the source: a component added to examples/ is listed.
  expect(listed.map((each) => each.name)).toEqual(
    readdirSync(join(EXAMPLES, "components"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(),
  );
  for (const each of listed) {
    expect(each.description).toMatch(/^[A-Z][^\n]*[.!?]$/);
    // One sentence, not the whole comment.
    expect(each.description.length).toBeLessThanOrEqual(200);
  }
  // Common MCP clients save a reply over about 20 KB to a file (tools.ts).
  expect(reply.length).toBeLessThan(8_000);
  // Sites are not listed: add_example copies components only.
  expect(listed.map((each) => each.name)).not.toContain("starter-site");
});

test("the filter keeps the examples that hold every word of it, in any case, and none is an empty list", async () => {
  const catalog = await loadCatalog(EXAMPLES);
  expect(listExamples(catalog, "FORM").map((each) => each.name)).toEqual([
    "contact-form",
  ]);
  // A word of the description past its first sentence still finds it.
  expect(
    listExamples(catalog, "dialog backdrop").map((each) => each.name),
  ).toEqual(["modal-dialog"]);
  expect(listExamples(catalog, "carousel")).toEqual([]);
  expect(listExamples(catalog, "  ")).toHaveLength(
    listExamples(catalog).length,
  );
});

test("the studio reads the repository's examples folder when it is there, and the published bundle when it is not", async () => {
  expect(defaultExamplesSource()).toBe(EXAMPLES);
  expect(defaultExamplesSource(join(EXAMPLES, "nowhere"))).toBeUndefined();
  // The published bundle is at the docs origin, which BASCIK_DOCS_URL moves.
  const asked: string[] = [];
  const origin = await serve((response) => {
    asked.push(response.req.url ?? "");
    response.end(JSON.stringify(MADE_UP));
  });
  vi.stubEnv("BASCIK_DOCS_URL", origin);
  onTestFinished(() => void vi.unstubAllEnvs());
  const catalog = await loadCatalog(undefined);
  expect(asked).toEqual(["/assets/examples.json"]);
  expect(listExamples(catalog).map((each) => each.name)).toEqual([
    "book-card",
    "book-badge",
  ]);
});

test("add_example copies the component and what it uses into the first component folder, and says how to use it", async () => {
  const project = testProject({ "src/pages/index.html": "<h1>Home</h1>" });
  const answer = (await tool(
    project,
    "add_example",
    bundleFile(project, MADE_UP),
  ).run({ name: "book-card" })) as string;
  for (const [file, content] of [
    ["src/components/book-card/book-card.html", "A card for one book."],
    ["src/components/book-card/links.ts", "export const links"],
    ["src/components/book-badge/book-badge.html", "book-badge"],
  ] as const) {
    expect(readFileSync(join(project.root, file), "utf8")).toContain(content);
  }
  expect(answer.split("\n")).toEqual([
    "Added the component <book-card> from Bascik's tested examples.",
    "Wrote: src/components/book-card/book-card.html, src/components/book-card/links.ts, src/components/book-badge/book-badge.html.",
    "Also added, because it uses them: <book-badge>.",
    'Use it in a page as <book-card data-bascik-prop-title="Untitled" /> (edit_page or write_page); what goes inside the tag fills its slot, if it has one.',
    "Its own notes:",
    "A card for one book.",
    "@prop title - The book's title.",
    "Adapt it with edit_component rather than rewriting it: tokens first (list_tokens).",
  ]);
});

test("the props an example binds to attributes are listed, and one whose default is empty is left out of the tag to copy", async () => {
  const project = testProject();
  const add = tool(project, "add_example", EXAMPLES);
  // An empty data-bascik-prop-disabled would turn the select off.
  expect(
    ((await add.run({ name: "select-field" })) as string).split("\n"),
  ).toEqual(
    expect.arrayContaining([
      'Use it in a page as <select-field data-bascik-prop-label="Choose" /> (edit_page or write_page); what goes inside the tag fills its slot, if it has one.',
      "It also takes data-bascik-prop-name, data-bascik-prop-disabled. Write one only with a value; its notes say what each is for.",
    ]),
  );
  await add.run({ name: "copy-button" });
  await add.run({ name: "tab-group" });
  const listed = JSON.parse(
    (await tool(project, "list_components").run({})) as string,
  ) as { name: string; props: Record<string, string> }[];
  const propsOf = (name: string) =>
    listed.find((each) => each.name === name)!.props;
  expect(propsOf("copy-button")).toEqual({ label: "Copy", text: "" });
  expect(propsOf("tab-group")).toEqual({ label: "" });
});

test("add_example refuses a name the project already has, the same file or not, and writes nothing", async () => {
  const own = "<article>The project's own card</article>\n";
  const project = testProject({
    // In a folder of another name: the tag is what collides.
    "src/components/cards/book-card.html": own,
  });
  const source = bundleFile(project, MADE_UP);
  const before = await listFiles(project);
  await expect(
    tool(project, "add_example", source).run({ name: "book-card" }),
  ).rejects.toThrow(
    "The project already has a component <book-card> at src/components/cards/book-card.html. Nothing was written.",
  );
  expect(await listFiles(project)).toEqual(before);
  expect(
    readFileSync(
      join(project.root, "src/components/cards/book-card.html"),
      "utf8",
    ),
  ).toBe(own);
  // A second call for one just added is the same refusal.
  await tool(project, "add_example", source).run({ name: "book-badge" });
  await expect(
    tool(project, "add_example", source).run({ name: "book-badge" }),
  ).rejects.toThrow("The project already has a component <book-badge>");
});

test("add_example keeps the project's own copy of a component the example uses, and says so", async () => {
  const own = "<b>Ours</b>\n";
  const project = testProject({
    "../shared/book-badge/book-badge.html": own,
  });
  // The project's own is in its second component folder, outside it.
  const shared = openProject(project.root, ["src/components", "../shared"]);
  const answer = (await tool(
    shared,
    "add_example",
    bundleFile(project, MADE_UP),
  ).run({ name: "book-card" })) as string;
  expect(answer).toContain(
    "Kept the project's own <book-badge>, which it uses: check that it still fits.",
  );
  expect(answer).not.toContain("Also added");
  expect(
    readFileSync(
      join(project.root, "../shared/book-badge/book-badge.html"),
      "utf8",
    ),
  ).toBe(own);
  expect(
    existsSync(join(project.root, "src/components/book-badge/book-badge.html")),
  ).toBe(false);
  expect(
    existsSync(join(project.root, "src/components/book-card/book-card.html")),
  ).toBe(true);
});

test("add_example writes nothing when one of its files is already there", async () => {
  // A file left beside no template: the last file of the example collides.
  const project = testProject({
    "src/components/book-card/links.ts": "export const links = ['/mine'];\n",
  });
  await expect(
    tool(project, "add_example", bundleFile(project, MADE_UP)).run({
      name: "book-card",
    }),
  ).rejects.toThrow(
    "src/components/book-card/links.ts is already there, and the studio does not write over it. Nothing was written.",
  );
  expect(await listFiles(project)).toEqual(["components/book-card/links.ts"]);
});

test("add_example says which examples there are when the name is not one, and never copies a site", async () => {
  const project = testProject();
  await expect(
    tool(project, "add_example").run({ name: "carousel" }),
  ).rejects.toThrow(
    /^There is no example component "carousel"\. The catalog has: contact-form, copy-button, .*theme-toggle\.$/,
  );
  await expect(
    tool(project, "add_example").run({ name: "starter-site" }),
  ).rejects.toThrow('There is no example component "starter-site".');
  expect(await listFiles(project)).toEqual([]);
});

test("a path in the examples that would leave the component's folder is refused before anything is written", async () => {
  const project = testProject();
  for (const path of ["../../pages/index.html", "/etc/hosts", "a/../../b.ts"]) {
    const bundle = {
      version: 1,
      examples: [
        component("book-card", {
          "book-card.html": "<article>Book</article>\n",
          [path]: "<h1>Taken over</h1>",
        }),
      ],
    };
    await expect(
      tool(project, "add_example", bundleFile(project, bundle)).run({
        name: "book-card",
      }),
    ).rejects.toThrow(/not a component's file the studio can write/);
    expect(await listFiles(project)).toEqual([]);
  }
});

test("a write that fails part way takes back what it wrote, so the project is as it was and a retry is not refused", async () => {
  const project = testProject();
  // The second file needs a folder where the first file is.
  const bundle = {
    version: 1,
    examples: [
      component("book-card", {
        "book-card.html": "<article>Book</article>\n",
        "links.ts": "export const links = [];\n",
        "links.ts/more.ts": "export const more = [];\n",
      }),
    ],
  };
  await expect(
    tool(project, "add_example", bundleFile(project, bundle)).run({
      name: "book-card",
    }),
  ).rejects.toThrow(
    /^The example book-card could not be written \(.*\)\. The files already written were removed: nothing was added\.$/,
  );
  expect(await listFiles(project)).toEqual([]);
  expect(existsSync(join(project.root, "src/components/book-card"))).toBe(
    false,
  );
  // The good bundle is then added, not refused as already there.
  await tool(project, "add_example", bundleFile(project, MADE_UP)).run({
    name: "book-card",
  });
  expect(await listFiles(project)).toContain(
    "components/book-card/book-card.html",
  );
});

test("add_example neither writes over nor takes back what somebody else wrote meanwhile", async () => {
  const project = testProject();
  const folder = join(project.root, "src/components/book-card");
  const links = join(folder, "links.ts");
  const card = join(folder, "book-card.html");
  onTestFinished(() => setSaveHook(null, ""));
  // Once the card is written, somebody changes it and makes the next file.
  setSaveHook(({ after }) => {
    if (after === null || existsSync(links)) return;
    writeFileSync(card, "<article>Theirs</article>\n");
    writeFileSync(links, "// theirs\n");
  }, project.root);
  const bundle = {
    version: 1,
    examples: [
      component("book-card", {
        "book-card.html": "<article>Book</article>\n",
        "links.ts": "export const links = [];\n",
      }),
    ],
  };
  await expect(
    tool(project, "add_example", bundleFile(project, bundle)).run({
      name: "book-card",
    }),
  ).rejects.toThrow(
    "The example book-card could not be written (src/components/book-card/links.ts is already there, and the studio does not write over it. Nothing was written.). These files were written and are still there, since they could not be removed or somebody changed them; see what they hold before trying again: src/components/book-card/book-card.html.",
  );
  expect(readFileSync(card, "utf8")).toBe("<article>Theirs</article>\n");
  expect(readFileSync(links, "utf8")).toBe("// theirs\n");
});

test("an example that would bring a site, or a second tag the project already has, is refused whole", async () => {
  const project = testProject({
    "src/components/book-list/book-list.html": "<ul></ul>\n",
  });
  const site = {
    name: "book-site",
    kind: "site",
    title: "Site",
    description: "A site.",
    docs: "https://example.com",
    files: [{ path: "src/pages/index.html", content: "<h1>Hi</h1>", uses: [] }],
  };
  const cases: [unknown[], RegExp][] = [
    [
      [
        component("book-card", { "book-card.html": "<b>B</b>" }, ["book-site"]),
        site,
      ],
      /^The example book-card names book-site, which is not a component, among those it uses\. Nothing was written\.$/,
    ],
    [
      [
        component("book-card", {
          "book-card.html": "<b>B</b>",
          "book-list.html": "<ol></ol>",
        }),
      ],
      /^book-card\/book-list\.html in the examples would define <book-list>, which the project already has at src\/components\/book-list\/book-list\.html\. Nothing was written\.$/,
    ],
  ];
  const before = await listFiles(project);
  for (const [examples, message] of cases) {
    await expect(
      tool(
        project,
        "add_example",
        bundleFile(project, { version: 1, examples }),
      ).run({ name: "book-card" }),
    ).rejects.toThrow(message);
    expect(await listFiles(project)).toEqual(before);
  }
});

test("when the examples cannot be reached, both tools say where they looked and that nothing was written", async () => {
  const project = testProject();
  const failing = await serve((response) => {
    response.statusCode = 503;
    response.end("Unavailable");
  });
  const cases: [string, RegExp][] = [
    [
      // Port 1: nothing listens there.
      "http://127.0.0.1:1/assets/examples.json",
      /^The examples could not be read from http:\/\/127\.0\.0\.1:1\/assets\/examples\.json: could not reach .*Nothing was written\. Try again when it can be reached; until then, build the part from the project's own components \(list_components\)\.$/,
    ],
    [
      `${failing}/assets/examples.json`,
      /^The examples could not be read from .*: .* returned HTTP 503\. Nothing was written\./,
    ],
    [
      join(project.root, "..", "missing.json"),
      /^The examples could not be read from .*missing\.json: ENOENT.*Nothing was written\./,
    ],
  ];
  for (const [source, message] of cases) {
    for (const [name, input] of [
      ["list_examples", {}],
      ["add_example", { name: "contact-form" }],
    ] as const) {
      await expect(tool(project, name, source).run(input)).rejects.toThrow(
        message,
      );
    }
  }
  expect(await listFiles(project)).toEqual([]);
});

test("examples that are not a bundle the studio reads are refused whole, with what is wrong", async () => {
  const project = testProject();
  const good = MADE_UP.examples[0]!;
  const cases: [unknown, RegExp][] = [
    // A sign-in page answering 200 where the bundle should be.
    ["<!doctype html><title>Sign in</title>", /could not be read from/],
    [{ version: 2, examples: [] }, /not a supported examples bundle/],
    [{ version: 1, examples: [null] }, /an example has no name/],
    [
      { version: 1, examples: [{ ...good, kind: "widget" }] },
      /book-card is neither a component nor a site/,
    ],
    [
      { version: 1, examples: [{ ...good, description: undefined }] },
      /book-card has no description/,
    ],
    [
      { version: 1, examples: [{ ...good, files: "book-card.html" }] },
      /book-card has no list of files/,
    ],
    [
      {
        version: 1,
        examples: [{ ...good, files: [{ path: "book-card.html" }] }],
      },
      /a file of book-card lacks its path, content or uses/,
    ],
  ];
  for (const [bundle, message] of cases) {
    const source = bundleFile(project, bundle);
    for (const [name, input] of [
      ["list_examples", {}],
      ["add_example", { name: "book-card" }],
    ] as const) {
      const failure = await Promise.resolve(
        tool(project, name, source).run(input),
      ).then(
        () => null,
        (error: Error) => error.message,
      );
      expect(failure).toMatch(message);
      expect(failure).toContain("Nothing was written.");
      expect(failure).not.toContain("..");
    }
  }
  expect(await listFiles(project)).toEqual([]);
});

test("over MCP, an agent lists the examples, adds the contact form to a page, and the project builds with it", async () => {
  const project = testProject({
    "src/pages/index.html":
      '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n    <title>Contact</title>\n  </head>\n  <body>\n    <main>\n      <h1>Contact</h1>\n    </main>\n  </body>\n</html>\n',
  });
  const input = new PassThrough();
  const output = new PassThrough();
  const written: Buffer[] = [];
  output.on("data", (chunk: Buffer) => written.push(chunk));
  const done = serveMcp(
    studioTools(project),
    {
      name: "bascik-studio",
      version: "0.0.0",
      instructions: STUDIO_INSTRUCTIONS,
    },
    input,
    output,
  );
  const call = (id: number, name: string, args: object) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    }) + "\n";
  input.write(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n",
  );
  input.write(call(2, "list_examples", { filter: "form" }));
  input.write(call(3, "add_example", { name: "contact-form" }));
  input.write(
    call(4, "edit_page", {
      page: "index.html",
      find: "</h1>",
      replace: "</h1>\n      <contact-form />",
    }),
  );
  input.write(call(5, "add_example", { name: "contact-form" }));
  input.end();
  await done;
  const replies = Buffer.concat(written)
    .toString()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line).result);
  const described = Object.fromEntries(
    (replies[0].tools as { name: string; description: string }[]).map(
      (each) => [each.name, each.description],
    ),
  );
  // Copilot CLI passes a server's instructions only when allow-listed, so
  // "look in the catalog first" is in the descriptions too.
  expect(described.list_examples).toContain(
    "Call it before you write a common part",
  );
  expect(described.add_example).toContain("do not rewrite it");
  expect(STUDIO_INSTRUCTIONS).toContain("list_examples, then add_example");
  expect(JSON.parse(replies[1].content[0].text)).toMatchObject([
    { name: "contact-form" },
  ]);
  expect(replies[2].isError).toBe(false);
  expect(replies[2].content[0].text).toContain(
    "Wrote: src/components/contact-form/contact-form.html.",
  );
  expect(replies[2].content[0].text).toContain(
    "Use it in a page as <contact-form />",
  );
  expect(replies[3].isError).toBe(false);
  // A refusal is an answer the agent reads, not a broken call.
  expect(replies[4].isError).toBe(true);
  expect(replies[4].content[0].text).toContain(
    "The project already has a component <contact-form>",
  );
  // What was copied is the tested file, byte for byte.
  expect(
    readFileSync(
      join(project.root, "src/components/contact-form/contact-form.html"),
      "utf8",
    ),
  ).toBe(
    readFileSync(
      join(EXAMPLES, "components/contact-form/contact-form.html"),
      "utf8",
    ),
  );

  // The real compiler builds the page with the form in it.
  let pkg = dirname(
    fileURLToPath(import.meta.resolve("@bascik/bascik/config")),
  );
  while (!existsSync(join(pkg, "package.json"))) pkg = dirname(pkg);
  const bascik = join(pkg, "bin", "bascik.js");
  const build = spawnSync(
    process.execPath,
    [bascik, "--build", "--site-url", "https://example.com"],
    { cwd: project.root, encoding: "utf8" },
  );
  expect(build.status, build.stdout + build.stderr).toBe(0);
  const html = readFileSync(join(project.root, "dist/index.html"), "utf8");
  expect(html).toMatch(/<form[^>]*data-testid="contact-form"/);
  for (const part of ["name", "email", "message", "submit"]) {
    expect(html).toContain(`data-testid="contact-form-${part}"`);
  }
  expect(html).not.toContain("<contact-form");
});
