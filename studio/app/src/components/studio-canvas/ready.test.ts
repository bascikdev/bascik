import { expect, test } from "vitest";
import { notReadyNote, RELOAD_TRIES, reloadDelay } from "./ready.ts";

test("a frame that is not ready is loaded again a bounded number of times", () => {
  const delays: number[] = [];
  for (let tries = 0; reloadDelay(tries) !== null; tries++) {
    delays.push(reloadDelay(tries)!);
    expect(tries).toBeLessThan(100);
  }
  expect(delays).toEqual([2000, 4000, 8000, 8000, 8000]);
  expect(delays).toHaveLength(RELOAD_TRIES);
  expect(reloadDelay(RELOAD_TRIES)).toBeNull();
});

test("the note names the page and what to do", () => {
  expect(notReadyNote("about.html")).toMatch(
    /^about\.html did not finish loading\. /,
  );
});
