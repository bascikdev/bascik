import { afterEach, expect, test, vi } from "vitest";
import { failedAfterLeaving, LEFT_UNSAVED } from "./leaving.ts";

afterEach(() => vi.unstubAllGlobals());

test.each([
  [
    "This article changed since you opened it. Copy your changes, close it and open it again.",
    "You left “Ink” while it was being saved, and that failed. This article changed since you opened it. Open it again to see what it has.",
  ],
  [
    "The studio's server did not answer, so the article may not be saved.",
    "You left “Ink” while it was being saved. The studio's server did not answer, so the article may not be saved. Open it again to see what it has.",
  ],
])("what is left is said to have failed only when it did", (problem, said) => {
  const page = new EventTarget();
  vi.stubGlobal("document", page);
  const heard: string[] = [];
  page.addEventListener(LEFT_UNSAVED, (event) =>
    heard.push((event as CustomEvent<string>).detail),
  );
  failedAfterLeaving("Ink", problem);
  expect(heard).toEqual([said]);
});
