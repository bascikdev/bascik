import { expect, test } from "vitest";
import { writes } from "./keys.ts";

const press = (key: string, on: "text" | "button" = "text", ctrlKey = false) =>
  writes({
    key,
    ctrlKey,
    metaKey: false,
    target: { closest: () => (on === "button" ? {} : null) },
  } as unknown as KeyboardEvent);

test("letters, spaces and the keys that select in a text are for writing", () => {
  for (const key of ["a", "?", "é", " ", "Home", "End"])
    expect(press(key), key).toBe(true);
  expect(press("a", "text", true)).toBe(true);
});

test("a command, an arrow and what works a button are not", () => {
  for (const key of ["ArrowDown", "Escape", "Enter", "Delete", "Backspace"])
    expect(press(key), key).toBe(false);
  expect(press("z", "text", true)).toBe(false);
  for (const key of [" ", "Home", "End"])
    expect(press(key, "button"), key).toBe(false);
  // A letter on a button is a word typed in the wrong place.
  expect(press("a", "button")).toBe(true);
});
