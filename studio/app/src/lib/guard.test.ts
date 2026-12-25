import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GATEWAY_HEADER, USER_HEADER } from "../../../src/gateway.ts";
import { promoteDraft } from "../../../src/compare.ts";
import { openProject } from "../../../src/project.ts";
import {
  saved,
  setSaveHook,
  withSaves,
  type SaveEvent,
} from "../../../src/saves.ts";
import { overwritePage } from "../../../src/test-project.ts";
import { history } from "../../../src/undo.ts";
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
        await overwritePage(project, "a.html", "<p>A</p>");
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

/* ---- Undo while changes are in progress (src/undo.ts states the rules) ---- */

/** A project whose save hook takes until its file's entry in `slow` ends. */
function slowProject(timeoutMs?: number) {
  const root = mkdtempSync(join(tmpdir(), "studio-guard-undo-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "src", "pages"), { recursive: true });
  const project = openProject(root);
  history.done = [];
  history.undone = [];
  const slow = new Map<string, Promise<unknown>>();
  /** Told of each text once it is on the disk, as the hook is. */
  const heard: (string | null)[] = [];
  setSaveHook(
    async ({ after }) => {
      heard.push(after);
      await slow.get(after ?? "");
    },
    project.root,
    timeoutMs,
  );
  const request = (path: string) =>
    new Request(`http://127.0.0.1:50123${path}`, {
      method: "POST",
      headers: { [GATEWAY_HEADER]: TOKEN },
      body: "{}",
    });
  return {
    slow,
    heard,
    /** One person's change, as the studio's API makes it. */
    save: (text: string, page = "a.html", then = (): void => undefined) =>
      answer(request("/api/page"), () =>
        overwritePage(project, page, text).then(then),
      ),
    /** Any other change, as the studio's API makes it. */
    change: (path: string, run: () => Promise<unknown>) =>
      answer(request(path), run),
    project,
    /** As POST /api/undo does it. */
    undo: async () =>
      (
        await withSaves("undo", undefined, () =>
          history.undo(project.root, saved),
        )
      ).value,
    read: (page = "a.html") => {
      const file = join(project.pagesDir, page);
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    },
    onDisk: (text: string) =>
      vi.waitFor(() => expect(heard).toContain(text), { interval: 1 }),
  };
}

/** A promise and what ends it. */
function gate() {
  let open = (): void => undefined;
  const closed = new Promise<void>((resolve) => (open = resolve));
  return { closed, open };
}
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 30));

test("Undo pressed while a change's save hook runs takes back that change, not the one before", async () => {
  const studio = slowProject();
  const hook = gate();
  studio.slow.set("B", hook.closed);
  await studio.save("A");
  const saving = studio.save("B");
  await studio.onDisk("B");
  const undone = studio.undo();
  await aMoment();
  hook.open();
  await saving;
  await undone;
  expect(studio.read()).toBe("A");
  expect(history.done).toHaveLength(1);
  // And B can be made again.
  expect(history.undone[0]!.files[0]!.after).toBe("B");
});

test("several changes at once are taken back in the order they wrote, not the order they finished", async () => {
  const studio = slowProject();
  const hook = gate();
  studio.slow.set("B", hook.closed);
  await studio.save("A");
  const saving = studio.save("B");
  await studio.onDisk("B");
  await studio.save("C");
  hook.open();
  await saving;
  await studio.undo();
  expect(studio.read()).toBe("B");
  await studio.undo();
  expect(studio.read()).toBe("A");
});

test("typing in a draft while it replaces its page loses no step", async () => {
  const studio = slowProject();
  const { project, read } = studio;
  await studio.save("PAGE", "about.html");
  await studio.save("DRAFT", "drafts/about.html");
  const hook = gate();
  studio.heard.length = 0;
  studio.slow.set("DRAFT", hook.closed);
  const using = studio.change("/api/compare", () =>
    promoteDraft(project, "drafts/about.html", [], "about.html"),
  );
  await studio.onDisk("DRAFT");
  await studio.save("DRAFT typed", "drafts/about.html");
  hook.open();
  expect((await using).status).toBe(200);
  expect(read("drafts/about.html")).toBeNull();

  const seen: (string | null)[][] = [];
  while (history.state().undo !== null) {
    await studio.undo();
    seen.push([read("about.html"), read("drafts/about.html")]);
  }
  expect(seen).toEqual([
    ["PAGE", "DRAFT typed"],
    ["PAGE", "DRAFT"],
    ["PAGE", null],
    [null, null],
  ]);
});

test("a change begun after Undo was pressed, between two writes of the one meant, loses no step", async () => {
  const studio = slowProject();
  const { project } = studio;
  await studio.save("A");
  const [b, c] = [gate(), gate()];
  studio.slow.set("B", b.closed);
  studio.slow.set("C", c.closed);
  const twice = studio.change("/api/page", async () => {
    await overwritePage(project, "a.html", "B");
    await overwritePage(project, "a.html", "B again");
  });
  await studio.onDisk("B");
  const refused = expect(studio.undo()).rejects.toThrow(
    "Nothing was undone: A has been changed since",
  );
  const later = studio.save("C");
  await studio.onDisk("C");
  b.open();
  await twice;
  await refused;
  expect(studio.read()).toBe("B again");
  c.open();
  await later;
  // Each wrote over the other, so they are one step.
  await studio.undo();
  expect(studio.read()).toBe("A");
  expect(history.done).toHaveLength(1);
});

test("a change begun after Undo was pressed is neither waited for nor taken back", async () => {
  const studio = slowProject();
  const [b, c] = [gate(), gate()];
  studio.slow.set("B", b.closed);
  studio.slow.set("C", c.closed);
  await studio.save("A");
  const saving = studio.save("B");
  await studio.onDisk("B");
  const undone = studio.undo();
  const later = studio.save("C", "c.html");
  await studio.onDisk("C");
  b.open();
  await saving;
  await undone;
  expect(studio.read()).toBe("A");
  expect(studio.read("c.html")).toBe("C");
  c.open();
  await later;
  await studio.undo();
  expect(studio.read("c.html")).toBeNull();
  expect(studio.read()).toBe("A");
});

test("a later change to the same file is never undone in place of the one meant, and neither step is lost", async () => {
  const studio = slowProject();
  const [b, c] = [gate(), gate()];
  studio.slow.set("B", b.closed);
  studio.slow.set("C", c.closed);
  await studio.save("A");
  const saving = studio.save("B");
  await studio.onDisk("B");
  const refused = expect(studio.undo()).rejects.toThrow(
    "Nothing was undone: A has been changed since (by a newer change",
  );
  const later = studio.save("C");
  await studio.onDisk("C");
  b.open();
  await saving;
  await refused;
  expect(studio.read()).toBe("C");
  c.open();
  await later;
  await studio.undo();
  expect(studio.read()).toBe("B");
  await studio.undo();
  expect(studio.read()).toBe("A");
});

test("a change that fails part way is waited for, and what it wrote is taken back", async () => {
  const studio = slowProject();
  const hook = gate();
  studio.slow.set("B", hook.closed);
  await studio.save("A");
  const failing = studio.save("B", "a.html", () => {
    throw new Error("The second file could not be written.");
  });
  await studio.onDisk("B");
  const undone = studio.undo();
  await aMoment();
  hook.open();
  expect((await failing).status).toBe(400);
  await undone;
  expect(studio.read()).toBe("A");
});

test("what Edit offers is the change in progress, once it has written", async () => {
  const studio = slowProject();
  const hook = gate();
  studio.slow.set("B", hook.closed);
  await studio.save("A");
  await studio.undo();
  expect(history.state()).toEqual({ undo: null, redo: "change" });
  const saving = studio.save("B");
  await studio.onDisk("B");
  expect(history.state()).toEqual({ undo: "change", redo: null });
  hook.open();
  await saving;
});

test("a save hook that never ends, or that itself asks for an undo, holds Undo only for its time", async () => {
  const studio = slowProject(20);
  await studio.save("A");
  studio.slow.set("B", new Promise(() => undefined));
  const never = studio.save("B");
  await studio.onDisk("B");
  await studio.undo();
  await never;
  expect(studio.read()).toBe("A");

  // From a change's hook, then (the undo writes A again) from an undo's.
  const asked: Promise<string>[] = [];
  const ask = {
    then: (resolve: (value: unknown) => void) => {
      const undone = studio.undo();
      asked.push(undone);
      undone.then(resolve, resolve);
    },
  } as unknown as Promise<unknown>;
  studio.slow.set("C", ask);
  await studio.save("C");
  await asked[0];
  expect(studio.read()).toBe("A");
  studio.slow.set("A", ask);
  await studio.save("D");
  await studio.undo();
  await asked[1];
  expect(studio.read()).toBeNull();
});

test("Undo does not wait for a build", async () => {
  const studio = slowProject();
  await studio.save("A");
  const [begun, site] = [gate(), gate()];
  const building = studio.change("/api/build", () => {
    begun.open();
    return site.closed;
  });
  await begun.closed;
  await studio.undo();
  expect(studio.read()).toBeNull();
  site.open();
  await building;
});
