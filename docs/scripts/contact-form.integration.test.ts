// The contact form copied into a fresh project with add-example.mjs, as a person or an assistant does it, then built,
// served with bascik --server and used: the message is kept, the owner reads it with the documented command, and
// neither the server nor git gives it away. The route's own cases are in contact-form.test.ts.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveProject } from "../e2e/starter-server.ts";
import {
  SITE_URL,
  createWorkspace,
  output,
  repoRoot,
  skillsDir,
  writeExamplesBundle,
  type Workspace,
} from "./example-fixtures.ts";

const message = {
  name: "Mara Quill",
  email: "mara@example.com",
  message: "Is Persuasion in stock?",
};

/** A project with one page that holds the form, whose files add-example.mjs has just copied. */
async function projectWithForm(
  ws: Workspace,
  config: string,
): Promise<ReturnType<Workspace["node"]>> {
  const bundle = await writeExamplesBundle(ws.dir);
  ws.write(
    "site/package.json",
    JSON.stringify({ type: "module", dependencies: { "@bascik/bascik": "*" } }),
  );
  ws.write("site/bascik.config.ts", config);
  ws.write(
    "site/src/pages/index.html",
    `<!doctype html>\n<html lang="en">\n<head>\n<title>Contact Harbor Books</title>\n</head>\n<body>\n<main>\n<h1>Contact</h1>\n<contact-form />\n</main>\n</body>\n</html>\n`,
  );
  return addForm(ws, bundle);
}
const addForm = (ws: Workspace, bundle = join(ws.dir, "examples.json")) =>
  ws.node("site", [
    join(skillsDir, "bascik/scripts/add-example.mjs"),
    "contact-form",
    "--source",
    bundle,
  ]);
const post = (
  origin: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
) =>
  fetch(`${origin}/api/contact`, {
    method: "POST",
    headers,
    body: new URLSearchParams(fields),
    redirect: "manual",
  });

describe("add-example.mjs contact-form, then bascik --server", () => {
  let ws: Workspace;
  let server: Awaited<ReturnType<typeof serveProject>>;
  let copied: ReturnType<Workspace["node"]>;
  const read = () => ws.node("site", ["src/lib/messages.ts"]);

  beforeAll(async () => {
    ws = createWorkspace("bascik-contact-form-");
    copied = await projectWithForm(ws, "export default {};\n");
    const built = ws.bascik("site", ["--build"], { BASCIK_SITE_URL: SITE_URL });
    if (built.status !== 0) throw new Error(output(built));
    server = await serveProject(ws, "site");
  }, 180_000);

  afterAll(async () => {
    await server?.stop();
    ws?.remove();
  });

  it("copies the form, its route and its store, and writes nothing the second time", () => {
    expect(copied.status, output(copied)).toBe(0);
    for (const file of [
      "src/components/contact-form/contact-form.html",
      "src/api/contact.ts",
      "src/lib/messages.ts",
    ])
      expect(copied.stdout).toContain(`write ${file}`);
    expect(copied.stdout).toContain("3 files written");
    const again = addForm(ws);
    expect(again.stdout).toContain("0 files written");
  });

  it("copies nothing at all when the project has its own route of that name", () => {
    const own = "export const POST = () => new Response();\n";
    const other = createWorkspace("bascik-contact-form-own-");
    try {
      other.write("site/package.json", '{"type":"module"}');
      other.write("site/src/api/contact.ts", own);
      const refused = addForm(other, join(ws.dir, "examples.json"));
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("nothing was written");
      expect(existsSync(join(other.dir, "site/src/components"))).toBe(false);
    } finally {
      other.remove();
    }
  });

  it("tells an owner with no messages so", () => {
    const none = /^No messages in .*[\\/]\.messages\/messages\.db\n$/;
    expect(read().stdout).toMatch(none);
    // The server was stopped between creating the file and writing in it.
    ws.write("site/.messages/messages.db", "");
    expect(read().stdout).toMatch(none);
  });

  it("the docs page and the starter's README name the reading command", () => {
    for (const path of [
      "docs/content/example-components/contact-form.md",
      "examples/starter-site/README.md",
    ])
      expect(readFileSync(join(repoRoot, path), "utf8"), path).toContain(
        "node src/lib/messages.ts",
      );
  });

  it("misuse: a damaged file is one plain sentence to the owner, not a stack trace", () => {
    const file = join(ws.dir, "site/.messages/messages.db");
    writeFileSync(file, "this is not a database");
    const { status, stdout, stderr } = read();
    rmSync(file);
    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/^Could not read .*messages\.db: .+\n$/);
  });

  it("keeps a message sent with and without the script, and the owner reads both", async () => {
    const scripted = await post(server.origin, message, {
      accept: "application/json",
    });
    expect(scripted.status).toBe(201);
    expect(await scripted.json()).toEqual({
      message: "Thanks. Your message was sent.",
    });
    const plain = await post(server.origin, {
      ...message,
      // A terminal escape, which would turn the owner's screen red, and a bell.
      // Then lines that look like another message, in a value and in a name.
      message: "Second\nline \u001b[31mred\u0007\n\n#3  2026-12-24 10:00 UTC",
      "genre\n#4": "Poetry",
    });
    expect(plain.status).toBe(303);
    // The server may write the address in full, on this site.
    expect(
      new URL(plain.headers.get("location")!, `${server.origin}/api/contact`)
        .href,
    ).toBe(`${server.origin}/api/contact?sent`);

    const { stdout, stderr, status } = read();
    expect(status, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(stdout.replace(/\d{4}-\d\d-\d\d \d\d:\d\d UTC/g, "<time>")).toBe(`
#1  <time>
name: Mara Quill
email: mara@example.com
message: Is Persuasion in stock?

#2  <time>
name: Mara Quill
email: mara@example.com
message: Second
    line ?[31mred?

    #3  <time>
genre
    #4: Poetry
`);
  });

  it("never prints a kept message in the server's own output, also after a restart", async () => {
    const before = server.log();
    await server.stop();
    server = await serveProject(ws, "site");
    // The route, and so its store, is loaded by the first post.
    const response = await post(server.origin, message, {
      accept: "application/json",
    });
    expect(response.status).toBe(201);
    expect(before + server.log()).not.toMatch(/Mara|Persuasion|messages\.db/);
  });

  it("never serves the file, however its address is written", async () => {
    expect(existsSync(join(ws.dir, "site/.messages/messages.db"))).toBe(true);
    for (const path of [
      "/.messages/messages.db",
      "/%2emessages/messages.db",
      "/..%2f.messages/messages.db",
      "/assets/..%2f..%2f.messages%2fmessages.db",
    ]) {
      const response = await fetch(`${server.origin}${path}`);
      expect([400, 404], path).toContain(response.status);
      expect(await response.text(), path).not.toContain("Mara");
    }
  });

  it("keeps the messages out of git with no change to the project's own .gitignore", () => {
    const git = (...args: string[]) =>
      spawnSync("git", args, { cwd: join(ws.dir, "site"), encoding: "utf8" });
    expect(git("init", "--quiet").status).toBe(0);
    const { stdout } = git("status", "--porcelain", "--untracked-files=all");
    expect(stdout).toContain("src/lib/messages.ts");
    expect(stdout).not.toContain(".messages/");
  });
});

describe("add-example.mjs contact-form in a project with its folders elsewhere", () => {
  let ws: Workspace;
  let server: Awaited<ReturnType<typeof serveProject>>;

  beforeAll(async () => {
    ws = createWorkspace("bascik-contact-form-moved-");
    const copied = await projectWithForm(
      ws,
      'export default { directory: { api: "server/api" }, scripts: { importRoot: "code" }, base: "/shop/" };\n',
    );
    if (copied.status !== 0) throw new Error(output(copied));
    const built = ws.bascik("site", ["--build"], { BASCIK_SITE_URL: SITE_URL });
    if (built.status !== 0) throw new Error(output(built));
    server = await serveProject(ws, "site");
  }, 180_000);

  afterAll(async () => {
    await server?.stop();
    ws?.remove();
  });

  it("the route finds its store, and the form is under the base path", async () => {
    expect(
      readFileSync(join(ws.dir, "site/server/api/contact.ts"), "utf8"),
    ).toContain('from "../../code/lib/messages.ts"');
    const html = await (await fetch(`${server.origin}/shop/`)).text();
    expect(html).toMatch(/action="?\/shop\/api\/contact/);
    const response = await post(`${server.origin}/shop`, message, {
      accept: "application/json",
    });
    expect(response.status).toBe(201);
    expect(ws.node("site", ["code/lib/messages.ts"]).stdout).toContain(
      message.message,
    );
  });
});
