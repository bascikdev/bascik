import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  readWithin,
  oneAtATime,
  READ_LIMIT_MS,
  REFRESH_MS,
  repeatAfterEach,
} from "./reads.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * A fetch that answers after `delay` ms, or fails with an AbortError when
 * its signal is aborted first. Counts the reads out at once.
 */
function slowFetch(delay: number) {
  const seen = { started: 0, inFlight: 0, most: 0, aborted: 0 };
  const fetcher = ((_url: string, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      seen.started++;
      seen.inFlight++;
      seen.most = Math.max(seen.most, seen.inFlight);
      const timer = setTimeout(() => {
        seen.inFlight--;
        resolve(new Response("{}"));
      }, delay);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        seen.inFlight--;
        seen.aborted++;
        reject(new DOMException("aborted", "AbortError"));
      });
    })) as typeof fetch;
  return { fetcher, seen };
}

test("a slow server never has more than one read out", async () => {
  // Each read takes 4 s, longer than the 1.5 s between refreshes.
  const { fetcher, seen } = slowFetch(4000);
  const refresh = oneAtATime(async () => {
    await readWithin("/api/canvas", READ_LIMIT_MS, fetcher);
  });
  void refresh();
  repeatAfterEach(refresh, REFRESH_MS, () => true);
  // Refreshes asked for by changes while a read is out share one follow-up.
  void refresh();
  void refresh();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(seen.most).toBe(1);
  // 60 s of 4 s reads with 1.5 s between them: about 11, never 40.
  expect(seen.started).toBeGreaterThanOrEqual(10);
  expect(seen.started).toBeLessThanOrEqual(12);
  expect(seen.aborted).toBe(0);
});

test("a read that takes longer than the limit is cut off", async () => {
  const { fetcher, seen } = slowFetch(READ_LIMIT_MS + 5000);
  const read = readWithin("/api/canvas", READ_LIMIT_MS, fetcher);
  const failed = expect(read).rejects.toThrow("aborted");
  await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
  expect(seen.aborted).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  expect(seen.aborted).toBe(1);
  expect(seen.inFlight).toBe(0);
});

test("a read that answers in time clears its limit", async () => {
  const { fetcher, seen } = slowFetch(100);
  const response = readWithin("/api/canvas", READ_LIMIT_MS, fetcher);
  await vi.advanceTimersByTimeAsync(100);
  expect(await response).toEqual({ ok: true, status: 200, body: "{}" });
  expect(vi.getTimerCount()).toBe(0);
  expect(seen.aborted).toBe(0);
});

test("refreshes go on after a failed or timed-out read", async () => {
  const outcomes: string[] = [];
  let calls = 0;
  const task = oneAtATime(async () => {
    calls++;
    if (calls === 1) throw new Error("server down");
    if (calls === 2) {
      // Answers long after the limit: the limit cuts it off.
      const { fetcher } = slowFetch(READ_LIMIT_MS * 10);
      try {
        await readWithin("/api/canvas", READ_LIMIT_MS, fetcher);
      } catch {
        outcomes.push("timed out");
        return;
      }
    }
    outcomes.push("read");
  });
  repeatAfterEach(task, REFRESH_MS, () => true);
  await vi.advanceTimersByTimeAsync(REFRESH_MS); // 1: fails
  expect(calls).toBe(1);
  await vi.advanceTimersByTimeAsync(REFRESH_MS); // 2: hangs
  expect(calls).toBe(2);
  await vi.advanceTimersByTimeAsync(READ_LIMIT_MS); // 2 cut off
  await vi.advanceTimersByTimeAsync(REFRESH_MS); // 3: on schedule
  expect(calls).toBe(3);
  expect(outcomes).toEqual(["timed out", "read"]);
});

test("no read while the tab is hidden, and reading resumes when shown", async () => {
  let hidden = true;
  let calls = 0;
  repeatAfterEach(
    async () => {
      calls++;
    },
    REFRESH_MS,
    () => !hidden,
  );
  await vi.advanceTimersByTimeAsync(REFRESH_MS * 5);
  expect(calls).toBe(0);
  hidden = false;
  await vi.advanceTimersByTimeAsync(REFRESH_MS);
  expect(calls).toBe(1);
});

test("a server that stalls mid-answer is cut off too", async () => {
  // Headers at once, then a body that never ends until it is aborted.
  const fetcher = ((_url: string, init?: RequestInit) =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("{"));
            init?.signal?.addEventListener("abort", () =>
              controller.error(new DOMException("aborted", "AbortError")),
            );
          },
        }),
      ),
    )) as typeof fetch;
  const read = readWithin("/api/canvas", READ_LIMIT_MS, fetcher);
  const failed = expect(read).rejects.toThrow("aborted");
  await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
  await failed;
});
