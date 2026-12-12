import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GATEWAY_HEADER, USER_HEADER } from "../../../src/gateway.ts";
import { setSaveHook, type SaveEvent } from "../../../src/saves.ts";
import { answer, fromAnotherPage } from "./guard.ts";

const TOKEN = "a".repeat(48);

const post = (headers: Record<string, string>, body = "{}") =>
  new Request("http://127.0.0.1:50123/api/frame", {
    method: "POST",
    headers,
    body,
  });
const through = (extra: Record<string, string> = {}, body = "{}") =>
  post({ [GATEWAY_HEADER]: TOKEN, ...extra }, body);

beforeEach(() => {
  process.env.STUDIO_GATEWAY_TOKEN = TOKEN;
});
afterEach(() => {
  delete process.env.STUDIO_GATEWAY_TOKEN;
  setSaveHook(null, "/");
});

test("only a request that came through the gateway, with its token, may change things", () => {
  expect(fromAnotherPage(through())).toBeNull();
  for (const headers of [
    {} as Record<string, string>,
    { [GATEWAY_HEADER]: "" },
    { [GATEWAY_HEADER]: "b".repeat(48) },
    { [GATEWAY_HEADER]: TOKEN.slice(1) },
    // The old local rule no longer opens this port: the gateway decides.
    { "sec-fetch-site": "same-origin" },
    { origin: "http://localhost:4800" },
  ]) {
    expect(fromAnotherPage(post(headers))?.status).toBe(403);
  }
});

test("with no token set (not started by bascik-studio) every change is refused", () => {
  delete process.env.STUDIO_GATEWAY_TOKEN;
  expect(fromAnotherPage(post({ [GATEWAY_HEADER]: "" }))?.status).toBe(403);
});

test("a change answers with its result, or with why it failed", async () => {
  const ok = await answer(through({}, '{"id":"f1"}'), async (body) => ({
    got: body.id,
  }));
  expect(await ok.json()).toEqual({ got: "f1" });
  const failed = await answer(through(), async () => {
    throw new Error("There is no frame f9.");
  });
  expect(failed.status).toBe(400);
  expect(await failed.json()).toEqual({ error: "There is no frame f9." });
  for (const body of ["not json", "[1]", "null"]) {
    const bad = await answer(through({}, body), async () => ({}));
    expect(bad.status).toBe(400);
  }
});

test("a refused request never runs the change", async () => {
  let ran = false;
  const refused = await answer(post({}), async () => {
    ran = true;
  });
  expect(refused.status).toBe(403);
  expect(ran).toBe(false);
});

test("a change made through the API tells the save hook its route and user, and a failing hook is a warning", async () => {
  const root = mkdtempSync(join(tmpdir(), "studio-guard-"));
  try {
    const { writePage, openProject } = await import("../../../src/project.ts");
    mkdirSync(join(root, "src", "pages"), { recursive: true });
    const project = openProject(root, [join(root, "src", "components")]);
    const events: SaveEvent[] = [];
    setSaveHook((event) => {
      events.push(event);
      throw new Error("disk full");
    }, project.root);
    const response = await answer(
      through({ [USER_HEADER]: encodeURIComponent("ada@example.com") }),
      async () => {
        await writePage(project, "a.html", "<p>A</p>");
        return { done: true };
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      done: boolean;
      warnings: string[];
    };
    expect(body.done).toBe(true);
    expect(body.warnings).toEqual([
      "The save hook failed for src/pages/a.html (disk full). The file was written; the hook's own record of it may be missing.",
    ]);
    expect(events).toEqual([
      {
        file: "src/pages/a.html",
        before: null,
        after: "<p>A</p>",
        tool: "POST /api/frame",
        user: "ada@example.com",
      },
    ]);
    expect(readFileSync(join(root, "src/pages/a.html"), "utf8")).toBe(
      "<p>A</p>",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
