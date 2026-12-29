import { stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import {
  nativeClock,
  type FrameworkClock,
  type TimeoutHandle,
} from "./clock.ts";

import {
  UNLINK_HOLD_MS,
  EMPTY_MS,
  MOVING_MS,
  QUIET_MS,
  SMALL_BATCH,
  MAX_QUIET_MS,
  MAX_GATHER_MS,
} from "./edit-timing.ts";

type Snapshot = Pick<Stats, "mtimeMs" | "size"> &
  Partial<Pick<Stats, "ctimeMs" | "ino">>;

/** One guard per observer. A later event, including deletion, owns the path. */
export function createWriteGuard(
  clock = nativeClock,
  inspect: (path: string) => Promise<Snapshot> = stat,
) {
  type Check = { since: number; wake?: () => void };
  const checking = new Map<string, Check>();
  // A truncate and its write can produce a second notification 50 ms
  // later with the same final stats. Never infer this from size alone,
  // or on a filesystem with coarse change times. Forget on unlink.
  const recent = new Map<string, { at: number; stamp: string }>();
  function replay(path: string, file: Snapshot) {
    const last = recent.get(path);
    if (!file.ino || !file.ctimeMs || Number.isInteger(file.ctimeMs)) {
      recent.delete(path);
      return false;
    }
    const at = clock.now();
    const stamp = [file.ino, file.ctimeMs, file.mtimeMs, file.size].join("/");
    if (last?.stamp === stamp && at - last.at < MOVING_MS) return true;
    recent.set(path, { at, stamp });
    return false;
  }
  function cancel(path: string) {
    checking.get(path)?.wake?.();
    checking.delete(path);
  }
  return {
    cancel(path: string) {
      recent.delete(path);
      cancel(path);
    },
    close() {
      recent.clear();
      for (const path of checking.keys()) cancel(path);
    },
    async write(
      path: string,
      stats: Pick<Stats, "mtimeMs" | "size"> | undefined,
      ready: (since: number) => unknown,
    ) {
      const since = checking.get(path)?.since ?? clock.now();
      cancel(path);
      if (!stats) return ready(since);
      const entry: Check = { since };
      checking.set(path, entry);
      let previous = stats;
      while (checking.get(path) === entry) {
        const current = await inspect(path).catch(() => undefined);
        if (checking.get(path) !== entry) return;
        const age = clock.now() - since;
        // Leave read errors to the build after giving a rename one chance.
        let wait = 0;
        if (!current) wait = UNLINK_HOLD_MS - age;
        else if (!current.size) wait = EMPTY_MS - age;
        else if (
          current.size !== previous.size ||
          current.mtimeMs !== previous.mtimeMs
        )
          wait = MOVING_MS;
        if (wait <= 0 || age >= EMPTY_MS) {
          checking.delete(path);
          if (current && replay(path, current)) return;
          return ready(since);
        }
        if (current) previous = current;
        await new Promise<void>((done) => {
          const timer = clock.setTimeout(done, Math.min(wait, EMPTY_MS - age));
          entry.wake = () => {
            clock.clearTimeout(timer);
            done();
          };
        });
      }
    },
  };
}

/** A single leading build and at most one pending batch. No idle timer.
 * A microtask folds synchronous notifications for the same save together.
 */
export function createEditQueue<T>(
  build: (batch: Map<string, T>, waitMs: number) => Promise<void>,
  clock: FrameworkClock = nativeClock,
) {
  let pending = new Map<string, T>();
  // A watch callback finishes with the batch it joined, including its
  // publications. All events in that batch share one promise.
  let completion = Promise.withResolvers<void>();
  let running: Promise<void> | undefined;
  let timer: TimeoutHandle | undefined;
  let closed = false;

  let last = -Infinity;
  let lastPath: string | undefined;
  let first = 0;
  let since = 0;
  let quiet = 0;
  const schedule = () => {
    if (closed || running || !pending.size) return;
    const delay = Math.min(last + quiet, first + MAX_GATHER_MS) - clock.now();
    if (delay > 0) {
      timer = clock.setTimeout(() => {
        timer = undefined;
        schedule();
      }, delay);
      return;
    }
    running = Promise.resolve()
      .then(async () => {
        if (closed || !pending.size) return;
        const batch = pending;
        pending = new Map();
        const done = completion;
        completion = Promise.withResolvers<void>();
        try {
          await build(batch, Math.max(0, clock.now() - since));
        } finally {
          done.resolve();
        }
      })
      .finally(() => {
        running = undefined;
        schedule();
      });
  };
  return {
    enqueue(path: string, value: T, observed = clock.now(), gather = false) {
      if (closed) return;
      const now = clock.now();
      if (!pending.size) {
        first = now;
        since = observed;
        quiet = gather || now - last < MOVING_MS ? QUIET_MS : 0;
      } else {
        since = Math.min(since, observed);
        // A different neighbor ends the longer same-path wait below.
        quiet =
          pending.size < SMALL_BATCH
            ? QUIET_MS
            : Math.min(MAX_QUIET_MS, quiet * 2);
      }
      // Chokidar can deliver one file every 50 ms during autosave.
      // Wait through the next replay, still within the batch deadline.
      if (path === lastPath && now - last < MOVING_MS) quiet = MOVING_MS;
      lastPath = path;
      last = now;
      pending.set(path, value);
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
      schedule();
      return completion.promise;
    },
    cancel(path: string) {
      if (pending.delete(path) && !pending.size) {
        completion.resolve();
        completion = Promise.withResolvers<void>();
      }
    },
    hasPending: () => pending.size > 0,
    async idle() {
      await running;
    },
    close() {
      closed = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      pending.clear();
      completion.resolve();
    },
  };
}
