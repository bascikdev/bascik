import { expect, test } from "vitest";
import { namesOf, stateOf } from "./assistant.ts";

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
