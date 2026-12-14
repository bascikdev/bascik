import { afterEach, expect, test, vi } from "vitest";
import {
  namesOf,
  onAssistant,
  stateOf,
  watchAssistant,
  type AssistantState,
} from "./assistant.ts";

test("a list with names is connected, each name once, trimmed", () => {
  expect(
    stateOf(200, {
      connected: [
        { name: "Claude", since: "2026-12-13T10:00:00Z" },
        { name: " Copilot ", since: "2026-12-13T11:00:00Z" },
        { name: "Claude", since: "2026-12-14T09:00:00Z" },
      ],
    }),
  ).toEqual({ kind: "connected", names: ["Claude", "Copilot"] });
});

test("an empty list is none", () => {
  expect(stateOf(200, { connected: [] })).toEqual({ kind: "none" });
});

test.each([
  [401, { error: "Sign in first." }],
  [503, { error: "Down." }],
  [500, null],
  [200, null],
  [200, { connected: "Claude" }],
  [200, { connected: [{ since: "x" }] }],
  [200, { connected: [{ name: "  " }] }],
  [200, { connected: [null] }],
])("%i with %j is unknown, never none", (status, body) => {
  expect(stateOf(status, body)).toEqual({ kind: "unknown" });
});

test("names read as a sentence", () => {
  expect(namesOf([])).toBe("");
  expect(namesOf(["Claude"])).toBe("Claude");
  expect(namesOf(["Claude", "Copilot"])).toBe("Claude and Copilot");
  expect(namesOf(["Claude", "Copilot", "Gemini"])).toBe(
    "Claude, Copilot and Gemini",
  );
});

/* ---- watchAssistant and onAssistant, on a stand-in document ---- */

/** A document with what the module uses: events, the root's dataset, visibility. */
function standIn() {
  const page = new EventTarget() as EventTarget & {
    documentElement: { dataset: Record<string, string> };
    visibilityState: string;
  };
  page.documentElement = { dataset: {} };
  page.visibilityState = "visible";
  vi.stubGlobal("document", page);
  return page;
}

/** A fetch whose answers the test releases one by one, honoring the abort signal. */
function heldFetch() {
  const pending: ((body: unknown) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(init.signal!.reason),
        );
        pending.push((body) => resolve(Response.json(body)));
      }),
  );
  return pending;
}

const settle = () => new Promise((done) => setTimeout(done, 0));

afterEach(() => vi.unstubAllGlobals());

test("before the first answer no state is drawn; the answer is drawn and kept for a late listener", async () => {
  standIn();
  const pending = heldFetch();
  const seen: AssistantState[] = [];
  onAssistant((state) => seen.push(state));
  watchAssistant("https://host.example/status");
  await settle();
  expect(seen).toEqual([]);
  pending[0]({ connected: [{ name: "Claude", since: "x" }] });
  await settle();
  expect(seen).toEqual([{ kind: "connected", names: ["Claude"] }]);
  const late: AssistantState[] = [];
  onAssistant((state) => late.push(state));
  expect(late).toEqual([{ kind: "connected", names: ["Claude"] }]);
});

test("no answer within the timeout is unknown", async () => {
  standIn();
  heldFetch();
  const seen: AssistantState[] = [];
  onAssistant((state) => seen.push(state));
  watchAssistant("https://host.example/status", 20);
  await new Promise((done) => setTimeout(done, 80));
  expect(seen).toEqual([{ kind: "unknown" }]);
});

test("coming back into view reads again, and an older answer arriving last is dropped", async () => {
  const page = standIn();
  const pending = heldFetch();
  const seen: AssistantState[] = [];
  onAssistant((state) => seen.push(state));
  watchAssistant("https://host.example/status");
  page.dispatchEvent(new Event("visibilitychange"));
  expect(pending).toHaveLength(2);
  // The newer read answers first: nothing connected now.
  pending[1]({ connected: [] });
  await settle();
  // The older read's answer arrives after it, and is not drawn.
  pending[0]({ connected: [{ name: "Claude", since: "x" }] });
  await settle();
  expect(seen).toEqual([{ kind: "none" }]);
  expect(JSON.parse(page.documentElement.dataset.assistant)).toEqual({
    kind: "none",
  });
});
