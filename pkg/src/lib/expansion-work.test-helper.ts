/**
 * The work component expansion does, counted in characters. Test-only.
 *
 * A pass over the whole page once per usage, up to the instance limit, is
 * linear in the page once the limit is reached, so no growth in time shows
 * it, and its time against reference work timed beside it moved 2 to 4 times
 * from run to run on a shared CI runner. The characters read and copied are
 * the same on every machine, so a limit on them can sit close to what the
 * code does and never fails by chance.
 */
import { __componentScanStatsForTests as stats } from "./component-scan-stats.ts";

/**
 * What `run` returned, and how many characters the expansion loop read (to
 * mask the page, find usages and pair their closes) and copied (one page per
 * splice) while it ran. Only what has a counter in component-scan-stats.ts is
 * seen: a pass over the whole text without one can be repeated for every
 * usage and pass every check, so each such pass has a counter, except
 *
 * - the look for a source-file marker as `expandComponents` starts, and the
 *   caller's `finalize` and the join as `expandUsages` ends: outside both
 *   loops, once per text;
 * - `sourceFileAt`, which reads up to a usage to word a warning: once per
 *   usage that has something not warned about before on the page;
 * - the copies of the mask and its source at a splice, made beside the
 *   page's own, which is counted.
 *
 * Reads of one usage's own text (its props and slots) are not counted: the
 * close search that found the usage has counted that text once.
 */
export const expansionWork = async <T>(
  run: () => T,
): Promise<{ result: Awaited<T>; read: number; copied: number }> => {
  stats.reset();
  const result = await run();
  return {
    result,
    read:
      stats.prefixBytesExamined +
      stats.attributeValueBytesScanned +
      stats.maskBytesScanned +
      stats.closeSearchBytesScanned +
      stats.closeFactBytesScanned +
      stats.textPassBytesScanned,
    copied: stats.spliceBytesCopied,
  };
};

/**
 * The most characters read or copied for each one of a page whose usages
 * expand in linear time. The hostile shapes here read 6 to 34; one whole pass
 * over the page per usage (a re-mask, a splice, a walk to its end) reads 500
 * or more with 999 usages, and 100 or more with the 200 of the smallest page.
 */
export const LINEAR_WORK_PER_CHARACTER = 40;

/**
 * A timeout for a test that counts work on a page of megabytes: it renders
 * once, but in more than Vitest's default 5 s on a busy runner with coverage.
 */
export const EXPANSION_WORK_TIMEOUT_MS = 60_000;
