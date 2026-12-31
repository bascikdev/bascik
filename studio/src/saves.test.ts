import { afterEach, expect, test } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answer } from "./mcp.ts";
import { readPage } from "./project.ts";
import { SAVE_HOOK_MS, setSaveHook, type SaveEvent } from "./saves.ts";
import { testProject } from "./test-project.ts";
import { studioTools } from "./tools.ts";

afterEach(() => {
  setSaveHook(null, "/");
});

const call = (id: number, name: string, args: object) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});
const SERVER = { name: "x", version: "1" };

test("the save hook hears every write once, with before and after, the tool and the user", async () => {
  const project = testProject({ "src/pages/index.html": "<h1>Home</h1>" });
  const events: SaveEvent[] = [];
  setSaveHook((event) => void events.push(event), project.root);
  const tools = studioTools(project);
  await answer(
    tools,
    call(1, "edit_page", {
      page: "index.html",
      find: "Home",
      replace: "Books",
    }),
    SERVER,
    "ada",
  );
  await answer(
    tools,
    call(2, "write_page", { page: "new.html", html: "<h1>New</h1>" }),
    SERVER,
  );
  await answer(tools, call(3, "delete_page", { page: "new.html" }), SERVER);
  // Pages, in the order written.
  expect(events.filter((event) => event.file !== "studio.json")).toEqual([
    {
      file: "src/pages/index.html",
      before: "<h1>Home</h1>",
      after: "<h1>Books</h1>",
      tool: "edit_page",
      user: "ada",
    },
    {
      file: "src/pages/new.html",
      before: null,
      after: "<h1>New</h1>",
      tool: "write_page",
    },
    {
      file: "src/pages/new.html",
      before: "<h1>New</h1>",
      after: null,
      tool: "delete_page",
    },
  ]);
  // The new page's frame: studio.json, written by the tool that added it,
  // each time with what it held before.
  const canvas = events.filter((event) => event.file === "studio.json");
  expect(canvas.length).toBeGreaterThan(0);
  // The first write is the canvas opening on Home alone (R2,
  // src/canvas.ts); every write after it holds the new page's frame.
  expect(canvas.length).toBeGreaterThan(1);
  const pagesIn = (text: string | null) =>
    (JSON.parse(text ?? "{}").frames ?? []).map(
      (frame: { page: string }) => frame.page,
    );
  expect(pagesIn(canvas[0].after)).toEqual(["index.html"]);
  for (const [i, event] of canvas.entries()) {
    if (i > 0) expect(pagesIn(event.after)).toContain("new.html");
    expect(event.before).toBe(i === 0 ? null : canvas[i - 1].after);
  }
});

test("a failing save hook never undoes the write; the tool's answer warns", async () => {
  const project = testProject({ "src/pages/index.html": "<h1>Home</h1>" });
  setSaveHook(() => Promise.reject(new Error("no space left")), project.root);
  const reply = (await answer(
    studioTools(project),
    call(1, "edit_page", {
      page: "index.html",
      find: "Home",
      replace: "Books",
    }),
    SERVER,
  )) as { result: { isError: boolean; content: { text: string }[] } };
  expect(reply.result.isError).toBe(false);
  expect(reply.result.content[0].text).toContain(
    "Warning: The save hook failed for src/pages/index.html (no space left). The file was written; the hook's own record of it may be missing.",
  );
  expect(await readPage(project, "index.html")).toBe("<h1>Books</h1>");
});

test("a failing save hook on a delete says the file was deleted, not written", async () => {
  const project = testProject({ "src/pages/old.html": "<h1>Old</h1>" });
  setSaveHook(() => Promise.reject(new Error("no space left")), project.root);
  const reply = (await answer(
    studioTools(project),
    call(1, "delete_page", { page: "old.html" }),
    SERVER,
  )) as { result: { content: { text: string }[] } };
  expect(reply.result.content[0].text).toContain(
    "failed for src/pages/old.html (no space left). The file was deleted; the hook's own record of it may be missing.",
  );
  expect(reply.result.content[0].text).not.toContain("was written");
});

test("a save hook that never finishes is warned about after its time (10 s by default), and the tool answers", async () => {
  expect(SAVE_HOOK_MS).toBe(10_000);
  const project = testProject({ "src/pages/index.html": "<h1>Home</h1>" });
  setSaveHook(() => new Promise(() => undefined), project.root, 20);
  const reply = (await answer(
    studioTools(project),
    call(1, "edit_page", {
      page: "index.html",
      find: "Home",
      replace: "Books",
    }),
    SERVER,
  )) as { result: { content: { text: string }[] } };
  expect(reply.result.content[0].text).toContain(
    "(it did not finish within 20 ms)",
  );
  expect(readFileSync(join(project.root, "src/pages/index.html"), "utf8")).toBe(
    "<h1>Books</h1>",
  );
});

test("with no save hook a write reads nothing more and calls nothing", async () => {
  const project = testProject({ "src/pages/index.html": "<h1>Home</h1>" });
  writeFileSync(join(project.root, "studio.json"), '{"frames":[]}\n');
  const reply = (await answer(
    studioTools(project),
    call(1, "edit_page", {
      page: "index.html",
      find: "Home",
      replace: "Books",
    }),
    SERVER,
  )) as { result: { content: { text: string }[] } };
  expect(reply.result.content[0].text).not.toContain("Warning");
});
