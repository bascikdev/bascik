/**
 * Pages whose file is gone without a word from the watcher.
 *
 * A new page can disappear between scans after another rebuild stored it.
 * A link can also lose its target without a watcher event.
 *
 * Rule, the same for both watchers (watch.ts and watch-source.ts): a moment
 * after a build of pages ends, of one page or of many, look for the file of
 * each page the dev server knows.
 * A page whose file is missing, and is still missing a moment later, is
 * handled as if its `unlink` had come: it is removed and the pages are built
 * again from the folder. So a page that is written again meanwhile is not
 * lost, whichever comes first.
 */

import { resolve } from "node:path";
import { stat } from "node:fs/promises";
import {
  nativeClock,
  type FrameworkClock,
  type TimeoutHandle,
} from "./clock.ts";
import { coalesceRuns } from "./coalesced-run.ts";
import { eventEmitter } from "./events.ts";
import { mem } from "./mem.ts";

/**
 * How long a look waits. By then the watcher has reported every file that was
 * there when the build ended: it notices the file within its polling interval
 * (at once, or 100 ms, unless `CHOKIDAR_INTERVAL` sets another) on a quiet
 * machine. The rest is for a busy machine. It is also longer than the
 * 100 ms for which an `unlink` is held while an editor replaces the file.
 */
export const lookDelayMs = (): number =>
  500 + (Number(process.env.CHOKIDAR_INTERVAL) || 0);

/** Files checked at once. */
const CHECKS_AT_ONCE = 16;

/** The source file of every page that is stored or whose last build failed. A route template is one file however many pages it makes. */
const knownPages = (): Set<string> =>
  new Set([
    ...mem.pages().map((page) => page.absolutePagePath),
    ...mem.pagesWhoseLastBuildFailed(),
  ]);

/**
 * The pages whose source file no longer exists. One asynchronous check for
 * each file, a few at a time, so that a site of thousands of pages does not
 * hold up a request.
 */
export const pagesWithoutFile = async (
  pages = knownPages(),
): Promise<string[]> => {
  const gone: string[] = [];
  const check = async (page: string): Promise<void> => {
    try {
      // Follows links, as the page listing does: a link to a missing file is
      // no page.
      await stat(page);
    } catch (error) {
      // Any other failure, such as a folder that cannot be read, is no proof.
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") gone.push(page);
    }
  };
  // Each lane takes the next page once its last check has ended.
  const waiting = pages.values();
  const lane = async (): Promise<void> => {
    for (const page of waiting) await check(page);
  };
  await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, lane));
  return gone;
};

/**
 * Looks for gone pages after each build of pages, and gives each one to
 * `onUnlink`, the watcher's own handler. Builds that end while a look waits or
 * runs share one more after it. Returns the function that ends it at shutdown.
 */
export const watchForGonePages = (
  onUnlink: (page: string) => void,
  onError: (error: unknown) => void,
  clock: Pick<FrameworkClock, "setTimeout" | "clearTimeout"> = nativeClock,
): (() => void) => {
  let stopped = false;
  let timer: TimeoutHandle | undefined;
  /** Never ends once the look was stopped. */
  const moment = (): Promise<void> =>
    new Promise((done) => {
      if (!stopped) timer = clock.setTimeout(done, lookDelayMs());
    });
  // A path can be deleted, rebuilt and deleted again between two looks.
  // Only pair observations if no removal handled the first absence.
  const removed = new Set<string>();
  const onRemoved = (path: string) => removed.add(resolve(path));
  const look = coalesceRuns(async () => {
    await moment();
    removed.clear();
    const missing = await pagesWithoutFile();
    if (missing.length === 0) return;
    await moment();
    // Without those whose own `unlink` came meanwhile.
    const stillKnown = knownPages().intersection(new Set(missing));
    const gone = (await pagesWithoutFile(stillKnown)).filter(
      (page) => !removed.has(resolve(page)),
    );
    if (!stopped) gone.forEach((page) => onUnlink(page));
  }, onError);
  eventEmitter.on("page-removed", onRemoved);
  eventEmitter.on("pages-built", look);
  return () => {
    stopped = true;
    if (timer) clock.clearTimeout(timer);
    eventEmitter.removeListener("page-removed", onRemoved);
    eventEmitter.removeListener("pages-built", look);
  };
};
