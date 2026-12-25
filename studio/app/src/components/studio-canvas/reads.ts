/**
 * How the canvas reads /api/canvas again and again. The rules:
 * - One read at a time. A refresh asked for while a read is out waits for
 *   it and then reads once more (a change made meanwhile is seen); any
 *   number of such asks share that one follow-up read.
 * - The next timed refresh comes REFRESH_MS after the previous timed one
 *   answered or failed, never on a fixed beat. When it comes while another
 *   read is out (the first one, or one a change asked for), it waits for
 *   that read and follows it. Either way a slow server is never sent a
 *   second read before it answered the first.
 * - Each read has READ_LIMIT_MS to answer, then it is cut off (aborted)
 *   and counts as failed. Why 10 s: measured 14 Dec 2026 with curl on the
 *   e2e fixture, the read answered in 2 ms on a laptop (median of 10); in
 *   the studio's container at a quarter of a CPU (`docker run --cpus
 *   0.25`) in 8.5 ms idle (median of 20, slowest 70 ms), 10.7 ms while
 *   both pages were rebuilt every 2 s (median of 30, slowest 17 ms), and
 *   657 ms the first time. 10 s is 15 times that slowest answer, and still
 *   short enough that the canvas says "not answering" about when a person
 *   would start to wonder.
 * - A failed read never stops the refreshes: the next one comes on time.
 */
export const REFRESH_MS = 1500;
export const READ_LIMIT_MS = 10_000;

/**
 * Wraps `task` so at most one run is out at once. A call while it runs
 * gets one follow-up run, shared by every call made before it starts.
 */
export function oneAtATime(task: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  const run = (): Promise<void> => {
    running = task()
      .catch(() => {})
      .finally(() => {
        running = null;
      });
    return running;
  };
  return () => {
    if (queued) return queued;
    if (!running) return run();
    queued = running.then(() => {
      queued = null;
      return run();
    });
    return queued;
  };
}

/**
 * Runs `task` every `every` ms, counted from when the previous run
 * settled; skipped (and tried again `every` ms later) while `wanted()` is
 * false, such as while the tab is hidden. A run that fails does not stop
 * the next.
 */
export function repeatAfterEach(
  task: () => Promise<void>,
  every: number,
  wanted: () => boolean,
): void {
  const next = (): void => {
    setTimeout(async () => {
      if (wanted()) await task().catch(() => {});
      next();
    }, every);
  };
  next();
}

/** A read's answer: its status and its whole body. */
export interface Answer {
  ok: boolean;
  status: number;
  body: string;
}

/**
 * fetch(url) and its whole body, cut off after `limit` ms (the body too,
 * so a server that stalls mid-answer is cut off as well): the answer, or
 * a rejection with an AbortError when it took longer.
 */
export async function readWithin(
  url: string,
  limit: number,
  fetcher: typeof fetch = fetch,
): Promise<Answer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limit);
  try {
    const response = await fetcher(url, { signal: controller.signal });
    const body = await response.text();
    return { ok: response.ok, status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}
