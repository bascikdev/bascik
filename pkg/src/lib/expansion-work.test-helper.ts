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
 * splice) while it ran. It counts the passes that have a counter in
 * component-scan-stats.ts; a new pass over the page needs one there.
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
      stats.closeFactBytesScanned,
    copied: stats.spliceBytesCopied,
  };
};

/**
 * The most characters read or copied for each one of a page whose usages
 * expand in linear time. The hostile shapes here read 4 to 22; one whole pass
 * over the page per usage (a re-mask, a splice, a walk to its end), with 999
 * usages, reads 500 or more.
 */
export const LINEAR_WORK_PER_CHARACTER = 30;

/**
 * A timeout for a test that counts work on a page of megabytes: it renders
 * once, but in more than Vitest's default 5 s on a busy runner with coverage.
 */
export const EXPANSION_WORK_TIMEOUT_MS = 60_000;
