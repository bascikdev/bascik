/**
 * Linear-time checks for tests that guard against super-linear work on
 * hostile input. Test-only; never imported by production code.
 *
 * A fixed wall-clock bound flakes on shared CI runners under coverage (a
 * 250 ms bound saw 251, 257 and 300 ms; a 1000 ms one saw 2187 ms), and
 * locally under CPU load, on work that takes a fraction of the bound when the
 * machine is idle. Growth does not depend on the machine's speed: quadrupling
 * the input roughly quadruples linear work, while quadratic work grows about
 * 16 times and cubic work about 64. So each check times a quarter-size and a
 * full-size input, in CPU time, several times interleaved, keeps the fastest
 * of each, and requires the ratio to stay under `MAX_GROWTH`. A run too fast
 * to time on its own is repeated within each sample (`MIN_SAMPLE_MS`). A
 * generous ceiling on the full-size time still fails catastrophic
 * regressions.
 *
 * Growth does not see amplification that a cap keeps linear in the input: a
 * pass over the page repeated once per usage, up to the usage limit, takes
 * seconds and still grows with the page. Nor does it see a quadratic term
 * under a larger fixed cost. The component expansion loop has both, and is
 * checked by counting its work (expansion-work.test-helper.ts).
 */
import { appendFileSync } from "node:fs";
import { TestRunner, expect } from "vitest";

/**
 * Linear work grows about 4 times when the input quadruples, and quadratic
 * work about 16 (15.5 to 16.3 measured). Linear work can read twice 4 where
 * the CPU cache holds the quarter-size input and its output but not the
 * full-size ones, which then run slower per character: the Node 24.21 lane
 * on CI read 8.1, 8.1 and 9.2 for linear masking at 200k characters, which
 * an earlier bar of 8 failed. 12 leaves room on both sides, and still fails
 * work whose quadratic term is three quarters of the quarter-size run (13).
 */
export const MAX_GROWTH = 12;
/**
 * Each quarter-size sample repeats the run until it takes at least this long,
 * and each full-size sample repeats it a quarter as many times. Timed once, a
 * 200k-character masking check took about 1 ms at a quarter size: under the
 * noise floor, so its growth was its full-size time over 5 ms, which a
 * quadratic scan passes (16 ms at full size, a growth of 3.2). Repeating a run
 * leaves its growth as it was, and 10 ms is twice the floor, so a millisecond
 * of timer and GC jitter moves the growth by about a tenth.
 */
export const MIN_SAMPLE_MS = 10;
/**
 * The most runs per sample. A run this cheap is microseconds even at full
 * size, and the noise floor below decides its growth.
 */
export const MAX_RUNS = 2_000;
/**
 * Below this, a sample is timer and scheduling noise, not work: ratios are
 * taken against at least this many milliseconds. Only a sample of `MAX_RUNS`
 * runs of a few microseconds each can fall under it.
 */
export const NOISE_FLOOR_MS = 5;
/**
 * Catastrophic regressions fail outright: the quadratic scans these checks
 * guard against took seconds at a quarter of the sizes the tests use. It
 * bounds one full-size run.
 */
export const CEILING_MS = 2_000;
export const SAMPLES = 3;
/**
 * More pairs of samples, taken one at a time while the growth so far is in
 * the band that load reaches on linear work (`RESAMPLE_ABOVE` up to
 * `RESAMPLE_BELOW`). Every sample of a size is its work plus noise, so the
 * fastest only gets closer to the work: an extra pair can lower a growth
 * that noise raised, never one that the work has. In isolation the linear
 * checks read 5.2 at most; under a loaded machine (other test workers, busy
 * processes, a thread moved to an efficiency core) some read 6 to 7 after
 * three pairs, and about 4 after more. Quadratic work reads 16, above the
 * band, and fails without them. The band reaches past `MAX_GROWTH`, so a
 * growth that noise lifted just over it is sampled again before it fails.
 */
export const EXTRA_SAMPLES = 6;
export const RESAMPLE_ABOVE = 5;
export const RESAMPLE_BELOW = 14;
const inResampleBand = (growth: number): boolean =>
  growth > RESAMPLE_ABOVE && growth < RESAMPLE_BELOW;
/**
 * A timeout for a test that measures growth: it calibrates on the
 * quarter-size input, then runs `SAMPLES` samples at each size, which on a
 * slow shared runner under coverage takes longer than Vitest's default 5 s.
 */
export const LINEAR_TIME_TIMEOUT_MS = 60_000;

/**
 * Throws in a test of the `unit` Vitest project (vite.config.js). A check
 * takes seconds on Windows, where the unit suite runs on every pull request,
 * so measurements live in `*.linear-time.test.ts` files (the `linear-time`
 * project, run once on Linux) or in integration tests. Outside a test, or
 * without a project name, it does nothing.
 */
export const requireLinearTimeProject = (
  projectName: string | undefined,
): void => {
  if (projectName === "unit")
    throw new Error(
      "measures CPU time, which takes seconds on Windows: move this test into a *.linear-time.test.ts file (the linear-time Vitest project)",
    );
};

/**
 * Throws in a test whose timeout is under `LINEAR_TIME_TIMEOUT_MS`. Windows
 * counts CPU time in ticks of about 15.6 ms, so a sample spans eight of them
 * and a check takes seconds there, while it takes milliseconds on macOS and
 * Linux: without this, a missing timeout only showed on Windows CI, where 18
 * checks timed out at Vitest's default 5 s. Only real measurements need it,
 * so a fake clock skips the check. Outside a test (a hook) it does nothing.
 */
const requireLinearTimeTimeout = (): void => {
  const test = TestRunner.getCurrentTest();
  requireLinearTimeProject(test?.file.projectName);
  const timeout = test?.timeout;
  if (timeout !== undefined && timeout < LINEAR_TIME_TIMEOUT_MS)
    throw new Error(
      `measures CPU time, which takes seconds on Windows: give this test LINEAR_TIME_TIMEOUT_MS (it has ${timeout} ms)`,
    );
};

/** This thread's CPU time (Node 23.9 and later), else the process's. */
const threadCpuUsage: (previous?: NodeJS.CpuUsage) => NodeJS.CpuUsage =
  process.threadCpuUsage?.bind(process) ?? process.cpuUsage.bind(process);

/** `unit` repeated to at least `size` characters. */
export const repeatTo = (unit: string, size: number): string =>
  unit.repeat(Math.ceil(size / unit.length));

/**
 * The CPU time `run` takes, in milliseconds. Wall-clock time also counts the
 * time the process waits for a CPU: under load a 100 ms run is preempted
 * about as often as the machine is oversubscribed, while a 10 ms run often
 * fits in one scheduler slice, which doubled the measured growth of linear
 * scans with eight busy processes on eight cores. A synchronous run does its
 * work on this thread, so this counts this thread only: the process's CPU
 * time also counts V8's background GC and compiler threads, whose share moved
 * the growth of linear checks between 4.2 and 6.8 from run to run.
 */
export const cpuMs = (run: () => unknown): number => {
  const start = threadCpuUsage();
  run();
  const { user, system } = threadCpuUsage(start);
  return (user + system) / 1000;
};

/**
 * `cpuMs` for a run that returns a promise: the process's CPU time until it
 * settles, since an asynchronous run can do its work on other threads.
 * Vitest runs each test file in its own process.
 */
export const cpuMsAsync = async (
  run: () => Promise<unknown>,
): Promise<number> => {
  const start = process.cpuUsage();
  await run();
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
};

/**
 * Samples span at least this many steps of the clock. Windows counts CPU
 * time in scheduler ticks of about 15.6 ms: a sample one tick long reads 0
 * or a whole tick depending on where the ticks fall, and the fastest of
 * several then read 0, which made linear checks read a growth of 12 to 25.
 * A sample is accepted at half its target (see `samplesOf`), and at eight
 * ticks that left 4 to 5: Windows CI read 5 ticks against 10 and a growth of
 * exactly 8. Sixteen keeps an accepted sample at 8 ticks or more, off by an
 * eighth at most.
 */
export const TICKS_PER_SAMPLE = 16;

/**
 * The smallest step `read` moves by, in milliseconds, from a few steps of
 * spinning (at most a quarter of a second): microseconds on macOS and Linux,
 * a scheduler tick on Windows. 0 when it never moves.
 */
export const resolutionOf = (read: () => number): number => {
  const deadline = performance.now() + 250;
  let smallest = Infinity;
  let last = read();
  for (let steps = 0; steps < 5 && performance.now() < deadline;) {
    const now = read();
    if (now === last) continue;
    smallest = Math.min(smallest, now - last);
    last = now;
    steps++;
  }
  return Number.isFinite(smallest) ? smallest : 0;
};

const msOf = ({ user, system }: NodeJS.CpuUsage): number =>
  (user + system) / 1000;
let threadResolution: number | undefined;
let processResolution: number | undefined;
/** The step of the clock `cpuMs` reads. */
export const cpuMsResolution = (): number =>
  (threadResolution ??= resolutionOf(() => msOf(threadCpuUsage())));
/** The step of the clock `cpuMsAsync` reads. */
export const cpuMsAsyncResolution = (): number =>
  (processResolution ??= resolutionOf(() => msOf(process.cpuUsage())));

/** The shortest sample on a clock of this resolution. */
export const minSampleMs = (resolutionMs: number): number =>
  Math.max(MIN_SAMPLE_MS, TICKS_PER_SAMPLE * resolutionMs);
/** The noise floor on a clock of this resolution. */
const noiseFloorMs = (resolutionMs: number): number =>
  Math.max(NOISE_FLOOR_MS, resolutionMs);

export interface Growth {
  /** CPU time of one run at a quarter size, fastest sample. */
  smallMs: number;
  /** CPU time of one run at full size, fastest sample. */
  largeMs: number;
  /**
   * `largeMs` over `smallMs`, where a quarter-size sample under the noise
   * floor counts as the floor.
   */
  growth: number;
  /** Runs per quarter-size sample, so it reaches `MIN_SAMPLE_MS`. */
  runs: number;
  /**
   * Runs per full-size sample: a quarter of `runs`, so that it too takes
   * about `MIN_SAMPLE_MS` for linear work, and no less than one.
   */
  largeRuns: number;
}

/**
 * The most runs per sample for a sample target of `targetMs`: `MAX_RUNS` at
 * the usual minimum, raised in proportion on a coarse clock. A run of
 * microseconds reached `MAX_RUNS` at one or two Windows ticks (about 20 ms)
 * and read a growth of 8.27; at the raised cap the sample reaches its ticks
 * and still takes well under a second.
 */
const maxRunsFor = (targetMs: number, minimumMs: number): number =>
  Math.ceil((MAX_RUNS * targetMs) / minimumMs);

/**
 * Runs for the next calibration step, after `runs` runs took `ms`: enough for
 * `targetMs` with room for a run that gets faster once compiled, at least
 * twice as many, at most `maxRuns`. Windows counts a thread's CPU time in
 * 15.625 ms scheduler ticks, so a run shorter than a tick reads 0: that says
 * nothing about how short it is, and taken as "too fast to time" it sent
 * calibration straight to `MAX_RUNS` of a run that took milliseconds.
 * Doubling reaches one tick in a few steps.
 */
const nextRuns = (
  runs: number,
  ms: number,
  targetMs: number,
  maxRuns: number,
): number =>
  Math.min(
    maxRuns,
    Math.max(runs * 2, ms > 0 ? Math.ceil((runs * targetMs * 1.5) / ms) : 0),
  );

const LOG = process.env.BASCIK_LINEAR_TIME_LOG;
const log = (growth: Growth): Growth => {
  // Records every measurement when set, to compare margins across runs.
  if (LOG) {
    const test = expect.getState().currentTestName ?? "";
    appendFileSync(LOG, `${JSON.stringify({ test, ...growth })}\n`);
  }
  return growth;
};

/** One sample to take: `runs` runs of `subject`. */
interface Step<T> {
  subject: T;
  runs: number;
}

/**
 * The samples a measurement takes, each answered with its CPU time, then the
 * growth. Shared by the synchronous and the asynchronous drivers.
 */
function* samplesOf<T>(
  small: T,
  large: T,
  resolutionMs: number,
): Generator<Step<T>, Growth, number> {
  const targetMs = minSampleMs(resolutionMs);
  const maxRuns = maxRunsFor(targetMs, MIN_SAMPLE_MS);
  // A first run compiles the code it calls, and can take the minimum on
  // its own.
  yield { subject: small, runs: 1 };
  let runs = 1;
  let ms = yield { subject: small, runs };
  let calibrated = false;
  for (;;) {
    while (ms < targetMs && runs < maxRuns) {
      runs = nextRuns(runs, ms, targetMs, maxRuns);
      ms = yield { subject: small, runs };
    }
    const largeRuns = Math.ceil(runs / 4);
    // The last calibration step is the first quarter-size sample.
    let smallMs = ms;
    let largeMs = Infinity;
    const growth = () =>
      largeMs /
      largeRuns /
      (Math.max(smallMs, noiseFloorMs(resolutionMs)) / runs);
    for (let i = 0; i < SAMPLES + EXTRA_SAMPLES; i++) {
      // Past `SAMPLES`, only a growth in the band noise reaches goes on.
      if (i >= SAMPLES && !inResampleBand(growth())) break;
      if (i > 0) smallMs = Math.min(smallMs, yield { subject: small, runs });
      largeMs = Math.min(largeMs, yield { subject: large, runs: largeRuns });
    }
    // A calibration step slowed by a collection or a deoptimization can set
    // too few runs, leaving the fastest sample under the noise floor: once,
    // calibrate again from the fastest sample.
    if (calibrated || smallMs >= targetMs / 2)
      return {
        smallMs: smallMs / runs,
        largeMs: largeMs / largeRuns,
        growth: growth(),
        runs,
        largeRuns,
      };
    calibrated = true;
    ms = smallMs;
  }
}

/**
 * Times `run` on `input(size / 4)` and `input(size)`. After one run to warm
 * the JIT up, it runs the quarter-size input more times each step until one
 * step takes `MIN_SAMPLE_MS` (or `TICKS_PER_SAMPLE` steps of a coarser
 * clock, `resolutionMs`), which sets the runs per sample (a quarter as
 * many at full size). Then it takes `SAMPLES` interleaved samples of each
 * size, the last step counting as the first quarter-size one, and keeps the
 * fastest of each. `size` is whatever `input` scales by: characters,
 * repetitions, instances.
 */
export const measureGrowth = <T>(
  input: (size: number) => T,
  size: number,
  run: (input: T) => unknown,
  clock: (run: () => unknown) => number = cpuMs,
  resolutionMs: number = clock === cpuMs ? cpuMsResolution() : 0,
): Growth => {
  if (clock === cpuMs) requireLinearTimeTimeout();
  const steps = samplesOf(input(size / 4), input(size), resolutionMs);
  const sample = ({ subject, runs }: Step<T>): number =>
    clock(() => {
      for (let i = 0; i < runs; i++) run(subject);
    });
  let step = steps.next();
  while (!step.done) step = steps.next(sample(step.value));
  return log(step.value);
};

/** `measureGrowth` for a run that returns a promise. */
export const measureGrowthAsync = async <T>(
  input: (size: number) => T,
  size: number,
  run: (input: T) => Promise<unknown>,
  clock: (run: () => Promise<unknown>) => Promise<number> = cpuMsAsync,
  resolutionMs: number = clock === cpuMsAsync ? cpuMsAsyncResolution() : 0,
): Promise<Growth> => {
  if (clock === cpuMsAsync) requireLinearTimeTimeout();
  const steps = samplesOf(input(size / 4), input(size), resolutionMs);
  const sample = ({ subject, runs }: Step<T>): Promise<number> =>
    clock(async () => {
      for (let i = 0; i < runs; i++) await run(subject);
    });
  let step = steps.next();
  while (!step.done) step = steps.next(await sample(step.value));
  return log(step.value);
};

export interface LinearTimeOptions {
  /** Defaults to `CEILING_MS`. */
  ceilingMs?: number;
  /** Named in the failure message, for a check run over several inputs. */
  label?: string;
}

/** The failure message's account of a measurement. */
export const describeGrowth = (
  { smallMs, largeMs, runs, largeRuns }: Growth,
  label?: string,
): string =>
  `${label ? `${label}: ` : ""}${smallMs.toFixed(2)} ms at a quarter size, ${largeMs.toFixed(2)} ms at full size, ${runs}/${largeRuns} runs per sample`;

/**
 * Fails a measurement whose growth reaches `MAX_GROWTH`, or whose full-size
 * run reaches the ceiling, with a message that names the check, both times
 * and the runs per sample.
 */
export const expectGrowth = (
  growth: Growth,
  { ceilingMs = CEILING_MS, label }: LinearTimeOptions = {},
): void => {
  const what = describeGrowth(growth, label);
  expect(growth.growth, `${what} (growth)`).toBeLessThan(MAX_GROWTH);
  expect(growth.largeMs, `${what} (ceiling)`).toBeLessThan(ceilingMs);
};

/**
 * Requires `run` to take linear time in `size`: its CPU time grows less than
 * `MAX_GROWTH` times from `input(size / 4)` to `input(size)`, and one
 * full-size run stays under the ceiling.
 */
export const expectLinearTime = <T>(
  input: (size: number) => T,
  size: number,
  run: (input: T) => unknown,
  options: LinearTimeOptions = {},
): void => expectGrowth(measureGrowth(input, size, run), options);

/** `expectLinearTime` for a run that returns a promise. */
export const expectLinearTimeAsync = async <T>(
  input: (size: number) => T,
  size: number,
  run: (input: T) => Promise<unknown>,
  options: LinearTimeOptions = {},
): Promise<void> =>
  expectGrowth(await measureGrowthAsync(input, size, run), options);
