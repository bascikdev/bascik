/**
 * A small stateless model checker for the REAL code: it runs the code under
 * test once per schedule and enumerates every order in which its I/O can
 * complete. Test-only; never imported by production code.
 *
 * How a run works
 * ───────────────
 * - **Gates.** The test replaces every I/O boundary the code awaits (a file
 *   read, a child process, a worker message, a disk write) with a gate: a
 *   pending promise registered under a plain-words label. A pending gate is
 *   an enabled step. A gate may have several outcomes (a read that was
 *   pending while the file changed can return either content); each outcome
 *   is its own step.
 * - **Actions.** The scenario declares environment actions (you save a page,
 *   the watcher calls `pageProcessing`). Each enabled action is a step.
 * - **One step** releases one gate with one outcome, or fires one action,
 *   and then settles: it waits for one `setImmediate` turn. Node runs every
 *   queued microtask (and `process.nextTick` callback) before it reaches the
 *   check phase, so when the turn comes back every job is either blocked on
 *   a gate or done. That is how Node runs the real program too: each I/O
 *   completion is its own macrotask, and the microtasks it starts run to
 *   exhaustion, in a fixed order, before the next I/O callback. Releasing
 *   one gate per step therefore explores exactly the orders in which real
 *   I/O completions can arrive. This needs every macrotask source on the
 *   explored paths to be a gate; a stray one (a real file read, a timer)
 *   would make a replay diverge, which the explorer detects (below). Gates
 *   carry no time: an order that needs one wait to outlast another is as
 *   reachable here as any other, so a scenario can attach timing notes to
 *   its counterexamples (`notes`).
 * - **Schedules.** `explore` walks every schedule depth first. It cannot
 *   snapshot a JavaScript heap, so each branch replays its prefix from a
 *   fresh `setup`. Replays must be deterministic: at every replayed depth the
 *   explorer checks that the same steps are enabled as on the first visit,
 *   and throws "replay diverged" otherwise.
 * - **Rules** are checked after every step (`when: "every step"`) or when
 *   nothing is enabled any more (`when: "settled"`). A rule returns every
 *   violation in the current state, each with its culprits: for an
 *   every-step rule, one per offending event so far (the store that stepped
 *   back, the write that landed after the delete), and for a settled rule,
 *   one per page that ends wrong (the last store or write of what it wrongly
 *   holds). Each violation is judged on its own when it first appears, and a
 *   rule keeps being checked after it has broken, so a later violation in
 *   the same schedule is judged too. Every schedule is enumerated, so the
 *   counterexample kept for each rule is the shortest one there is.
 * - **Findings ledger.** A rule the current code breaks stays strict: the
 *   scenario lists it under a known finding, with the exact number of
 *   schedules in which that finding breaks it and the exact number of
 *   violations it explains in them. A violation counts against the listed
 *   findings only when they claim every one of its culprits as their own
 *   faulty events (`KnownFinding.faulty`), read from the history up to the
 *   moment it appeared. A schedule with any violation no finding claims is
 *   reported, so a new bug that breaks a rule through another event is
 *   reported even in a schedule a known finding already breaks; one whose
 *   events the finding's predicate also picks changes the pinned counts,
 *   which fails too (a partial fix, a new variant of the bug, or a harness
 *   change: re-read its counterexample, then update the counts). A finding
 *   whose rule stops breaking fails with "fixed? remove the knownFinding
 *   marker".
 * - **Vacuity guards.** A rule can hold only because the step that would
 *   break it never fires, so `expectExplored` also fails when a declared
 *   action or gate kind never fired, when an action or gate kind that the
 *   scenario does not declare fired, when a declared witness (a good
 *   outcome) was never reached, or when fewer schedules ran than the
 *   scenario's minimum. `replay` runs the same harness checks as `explore`.
 *
 * No state is merged: every schedule is run to the end, so nothing here
 * rests on an assumption that two different histories behave alike.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** One possible result of a gate's I/O. */
export interface GateOutcome {
  /** Plain words for the result, such as "it gets version 0". Empty when the gate has one outcome. */
  readonly label: string;
  /** Runs when the gate is released: its return value resolves the awaited promise, and a throw rejects it. */
  readonly settle: () => unknown;
}

export interface GateRequest {
  /** The kind of I/O, for the vacuity guard, such as "page read". */
  readonly kind: string;
  /** Plain words for the I/O finishing, such as "The component rebuild finishes reading the page". */
  readonly label: string;
  /**
   * The possible results, asked again every time the enabled steps are
   * listed, so a read can offer content that landed while it was pending.
   * Defaults to one outcome that resolves `undefined`.
   */
  readonly outcomes?: () => readonly GateOutcome[];
}

export interface ExplorerContext {
  /** Registers a pending gate; the promise settles when the explorer releases it. */
  gate<T = void>(request: GateRequest): Promise<T>;
  /** Runs `fn` as `actor`: gates and events created inside it (and its async continuations) are attributed to it. */
  runAs<T>(actor: string, fn: () => T): T;
  /** The actor of the code that is running now, if any. */
  actor(): string | undefined;
  /** True while `setup` runs: every gate releases at once with its first outcome. */
  readonly auto: boolean;
  /** Labels of the gates that are pending now, in registration order. */
  pendingGates(): readonly { kind: string; label: string }[];
}

export interface Action {
  /** A stable name for the vacuity guard, such as "save". */
  readonly name: string;
  /** Plain words for what happens, used as the step in a counterexample. */
  readonly label: string;
  readonly fire: () => void;
}

/** One violation of a rule in the current state. */
export interface RuleBreak {
  /** Plain words for the violation. */
  readonly detail: string;
  /**
   * The events that caused it, as scenario-defined numbers (such as indexes
   * into the world's event log). Together with `detail` they identify the
   * violation, so the same one found again at a later step is not counted
   * twice. Empty or negative when no event is to blame (content that never
   * arrived), which no known finding can explain.
   */
  readonly culprits: readonly number[];
}

export interface Rule<W> {
  readonly name: string;
  /** The rule in one plain sentence. */
  readonly sentence: string;
  readonly when: "every step" | "settled";
  /** Every violation in the current state; empty when the rule holds. */
  check(world: W): readonly RuleBreak[];
}

export interface Witness<W> {
  readonly name: string;
  readonly when: "every step" | "settled";
  reached(world: W): boolean;
}

export interface Scenario<W> {
  readonly name: string;
  /** Builds a fresh world for one schedule. Gates release at once while it runs (`ctx.auto`). */
  setup(ctx: ExplorerContext): Promise<W>;
  /** The actions enabled in the current state. */
  actions(world: W): readonly Action[];
  /** Every action name the scenario can fire; each must fire in some schedule, and no other may. */
  readonly actionNames: readonly string[];
  /** Every gate kind the scenario's code reaches; each must be released in some schedule, and no other may appear. */
  readonly gateKinds: readonly string[];
  readonly rules: readonly Rule<W>[];
  readonly witnesses: readonly Witness<W>[];
  /** The state in plain words, for counterexamples. */
  describe(world: W): readonly string[];
  /** Notes printed with a counterexample, such as the timing an order needs in a real run. */
  notes?(world: W): readonly string[];
  /** Called when nothing is enabled: why the run is stuck (a job waiting on something that is not a gate), or undefined. */
  stuck?(world: W): string | undefined;
  /** Problems in the harness itself (an unexpected I/O call), or undefined. */
  harnessError?(world: W): string | undefined;
  teardown(world: W): void | Promise<void>;
  /** The explorer fails when it runs fewer complete schedules than this. */
  readonly minSchedules: number;
}

export interface Violation {
  readonly rule: string;
  readonly sentence: string;
  readonly detail: string;
  /** The steps of the shortest schedule found that breaks the rule, in order. */
  readonly steps: readonly string[];
  /** The state right after the last step. */
  readonly state: readonly string[];
  /** The scenario's notes on that state (timing). */
  readonly notes: readonly string[];
}

/** For a known finding and one rule: in how many schedules it breaks the rule, and how many violations it explains in them. */
export type Pinned = readonly [schedules: number, violations: number];

/**
 * A bug the current code has, for the findings ledger: the rules its
 * counterexamples break, exactly how often, and the events the bug produces.
 */
export interface KnownFinding<W> {
  readonly id: string;
  /** Per rule this finding breaks: [schedules, violations], both exact. */
  readonly breaks: Readonly<Record<string, Pinned>>;
  /**
   * The events this finding's bug produced so far, read from the world when
   * a violation first appears. A violation counts against the listed
   * findings only when they claim every one of its culprits, so a new bug
   * that breaks the same rule through other events is still reported; one
   * that produces events this predicate also picks is credited to the
   * finding, and then shows only as a change in `breaks`. Whether an event
   * is faulty must depend only on the history up to that event.
   */
  readonly faulty: (world: W) => ReadonlySet<number>;
}

export interface ExploreResult {
  readonly scenario: string;
  /** Complete schedules, each run until nothing was enabled. */
  readonly schedules: number;
  /** Steps executed, replays included. */
  readonly stepsRun: number;
  readonly longestSchedule: number;
  /** The shortest counterexample per rule that no known finding explains. */
  readonly violations: ReadonlyMap<string, Violation>;
  /** How many complete schedules have a violation of each rule that no known finding explains. */
  readonly violatingSchedules: ReadonlyMap<string, number>;
  /** Per known finding id, the shortest counterexample per rule it explains. */
  readonly findingViolations: ReadonlyMap<
    string,
    ReadonlyMap<string, Violation>
  >;
  /** Per known finding id, per rule it explains: [schedules, violations]. */
  readonly findingCounts: ReadonlyMap<string, ReadonlyMap<string, Pinned>>;
  readonly actionsFired: ReadonlySet<string>;
  readonly gateKindsReleased: ReadonlySet<string>;
  readonly witnessesReached: ReadonlySet<string>;
  readonly ms: number;
}

interface PendingGate {
  readonly seq: number;
  readonly kind: string;
  readonly label: string;
  readonly outcomes: () => readonly GateOutcome[];
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
}

interface Step {
  readonly id: string;
  readonly take: () => void;
  readonly kind: "action" | "gate";
  /** The action name or gate kind. */
  readonly name: string;
}

/** Waits until every microtask the last step started has run (see the header). */
const settle = (): Promise<void> =>
  new Promise<void>((resolveTurn) => setImmediate(resolveTurn));

/** One schedule's world, gates and attribution. */
class Run<W> {
  readonly #actors = new AsyncLocalStorage<string>();
  readonly #pending: PendingGate[] = [];
  #seq = 0;
  #auto = true;
  world!: W;

  readonly ctx: ExplorerContext;

  constructor(readonly scenario: Scenario<W>) {
    const pending = this.#pending;
    const actors = this.#actors;
    // The getter below has its own `this`.
    const run = this;
    this.ctx = {
      gate<T>(request: GateRequest): Promise<T> {
        const outcomes =
          request.outcomes ??
          (() => [{ label: "", settle: () => undefined }] as const);
        if (run.#auto) {
          // Setup: release at once, still asynchronously, as I/O would.
          return Promise.resolve().then(() => {
            const [first] = outcomes();
            return first.settle() as T;
          });
        }
        return new Promise<T>((resolvePromise, rejectPromise) => {
          pending.push({
            seq: run.#seq++,
            kind: request.kind,
            label: request.label,
            outcomes,
            resolve: resolvePromise as (value: unknown) => void,
            reject: rejectPromise,
          });
        });
      },
      runAs: (actor, fn) => actors.run(actor, fn),
      actor: () => actors.getStore(),
      get auto() {
        return run.#auto;
      },
      pendingGates: () => pending.map(({ kind, label }) => ({ kind, label })),
    };
  }

  async start(): Promise<void> {
    this.world = await this.scenario.setup(this.ctx);
    await settle();
    this.#auto = false;
  }

  /** The enabled steps, gates first in registration order, then actions. */
  enabled({ actions = true }: { actions?: boolean } = {}): Step[] {
    const steps: Step[] = [];
    for (const gate of this.#pending) {
      const outcomes = gate.outcomes();
      if (outcomes.length === 0)
        throw new Error(`gate "${gate.label}" has no outcome`);
      for (const outcome of outcomes) {
        steps.push({
          id: outcome.label ? `${gate.label} (${outcome.label})` : gate.label,
          kind: "gate",
          name: gate.kind,
          take: () => {
            this.#pending.splice(this.#pending.indexOf(gate), 1);
            let value: unknown;
            try {
              value = outcome.settle();
            } catch (error) {
              gate.reject(error);
              return;
            }
            gate.resolve(value);
          },
        });
      }
    }
    for (const action of actions ? this.scenario.actions(this.world) : []) {
      steps.push({
        id: action.label,
        kind: "action",
        name: action.name,
        take: action.fire,
      });
    }
    // Two steps with the same words are told apart by their order.
    const seen = new Map<string, number>();
    return steps.map((step) => {
      const count = (seen.get(step.id) ?? 0) + 1;
      seen.set(step.id, count);
      return count === 1 ? step : { ...step, id: `${step.id} [#${count}]` };
    });
  }

  async take(step: Step): Promise<void> {
    step.take();
    await settle();
  }
}

/** Formats a violation as plain-words lines: the rule, the numbered steps, the state and the notes. */
export const formatViolation = (
  scenario: string,
  violation: Violation,
): string =>
  [
    `Scenario: ${scenario}`,
    `Rule ${violation.rule}: ${violation.sentence}`,
    `What went wrong: ${violation.detail}`,
    `Counterexample (${violation.steps.length} steps):`,
    ...violation.steps.map((step, index) => `  ${index + 1}. ${step}`),
    "State after the last step:",
    ...violation.state.map((line) => `  ${line}`),
    ...(violation.notes.length
      ? ["Timing:", ...violation.notes.map((line) => `  ${line}`)]
      : []),
  ].join("\n");

/** One violation found in a schedule, and the known findings that explain it. */
interface Offense {
  readonly rule: string;
  readonly detail: string;
  /** The 1-based step after which it first appeared. */
  readonly step: number;
  readonly explainedBy: readonly string[];
}

/**
 * Checks the rules of kind `when` and returns the violations not seen
 * before in this schedule (`seen` holds their keys), each judged against
 * the findings now.
 */
const checkRules = <W>(
  scenario: Scenario<W>,
  findings: readonly KnownFinding<W>[],
  seen: Set<string>,
  world: W,
  when: "every step" | "settled",
  step: number,
): Offense[] => {
  const added: Offense[] = [];
  const faultyOf = new Map<string, ReadonlySet<number>>();
  const faulty = (finding: KnownFinding<W>): ReadonlySet<number> => {
    let set = faultyOf.get(finding.id);
    if (!set) {
      set = finding.faulty(world);
      faultyOf.set(finding.id, set);
    }
    return set;
  };
  for (const rule of scenario.rules) {
    if (rule.when !== when) continue;
    for (const found of rule.check(world)) {
      const key = `${rule.name}\u0000${found.culprits.join(",")}\u0000${found.detail}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const claims = findings
        .filter((finding) => rule.name in finding.breaks)
        .map((finding) => ({
          id: finding.id,
          claimed: found.culprits.filter((culprit) =>
            faulty(finding).has(culprit),
          ),
        }))
        .filter(({ claimed }) => claimed.length > 0);
      const everyCulpritClaimed =
        found.culprits.length > 0 &&
        found.culprits.every((culprit) =>
          claims.some(({ claimed }) => claimed.includes(culprit)),
        );
      added.push({
        rule: rule.name,
        detail: found.detail,
        step,
        explainedBy: everyCulpritClaimed ? claims.map(({ id }) => id) : [],
      });
    }
  }
  return added;
};

const harnessFailure = <W>(
  scenario: Scenario<W>,
  world: W,
  steps: readonly string[],
  problem: string,
): Error =>
  new Error(
    [
      `harness problem in "${scenario.name}": ${problem}`,
      "Steps:",
      ...steps.map((step, index) => `  ${index + 1}. ${step}`),
      "State:",
      ...scenario.describe(world).map((line) => `  ${line}`),
    ].join("\n"),
  );

/**
 * Ends a started run: releases the gates left (first outcome) so no job
 * stays parked, then tears its world down.
 */
const finishRun = async <W>(run: Run<W>): Promise<void> => {
  for (
    let gates = run.enabled({ actions: false });
    gates.length > 0;
    gates = run.enabled({ actions: false })
  )
    await run.take(gates[0]);
  await run.scenario.teardown(run.world);
};

/**
 * Runs every schedule of `scenario` to the end. Throws on a harness problem
 * (a replay that diverged, a stuck run, an unexpected I/O call); a broken
 * rule is reported in the result, not thrown, and each violation is
 * attributed to the known findings that claim its culprits.
 */
export const explore = async <W>(
  scenario: Scenario<W>,
  {
    findings = [],
    maxSchedules = 200_000,
  }: { findings?: readonly KnownFinding<W>[]; maxSchedules?: number } = {},
): Promise<ExploreResult> => {
  const started = performance.now();
  const violations = new Map<string, Violation>();
  const violatingSchedules = new Map<string, number>();
  const findingViolations = new Map<string, Map<string, Violation>>(
    findings.map((finding) => [finding.id, new Map()]),
  );
  const findingCounts = new Map<string, Map<string, [number, number]>>(
    findings.map((finding) => [finding.id, new Map()]),
  );
  const actionsFired = new Set<string>();
  const gateKindsReleased = new Set<string>();
  const witnessesReached = new Set<string>();
  let schedules = 0;
  let stepsRun = 0;
  let longestSchedule = 0;

  // The current schedule: at each depth, the ids of the enabled steps and
  // which one this schedule takes.
  const stack: { ids: string[]; index: number }[] = [];

  const keepShortest = (
    into: Map<string, Violation>,
    offense: Offense,
    steps: readonly string[],
    world: W,
  ): void => {
    const known = into.get(offense.rule);
    if (known && known.steps.length <= steps.length) return;
    into.set(offense.rule, {
      rule: offense.rule,
      sentence:
        scenario.rules.find((candidate) => candidate.name === offense.rule)
          ?.sentence ?? "",
      detail: offense.detail,
      steps: [...steps],
      state: scenario.describe(world),
      notes: scenario.notes?.(world) ?? [],
    });
  };
  const record = (
    offenses: readonly Offense[],
    steps: readonly string[],
    world: W,
  ) => {
    for (const offense of offenses) {
      if (offense.explainedBy.length === 0)
        keepShortest(violations, offense, steps, world);
      for (const id of offense.explainedBy)
        keepShortest(findingViolations.get(id)!, offense, steps, world);
    }
  };

  const noteWitnesses = (world: W, when: "every step" | "settled"): void => {
    for (const witness of scenario.witnesses)
      if (
        witness.when === when &&
        !witnessesReached.has(witness.name) &&
        witness.reached(world)
      )
        witnessesReached.add(witness.name);
  };

  for (;;) {
    const run = new Run(scenario);
    await run.start();
    const taken: string[] = [];
    try {
      const seen = new Set<string>();
      const offenses: Offense[] = [];
      const takeStep = async (step: Step): Promise<void> => {
        await run.take(step);
        stepsRun++;
        taken.push(step.id);
        (step.kind === "action" ? actionsFired : gateKindsReleased).add(
          step.name,
        );
        const problem = scenario.harnessError?.(run.world);
        if (problem) throw harnessFailure(scenario, run.world, taken, problem);
        const added = checkRules(
          scenario,
          findings,
          seen,
          run.world,
          "every step",
          taken.length,
        );
        offenses.push(...added);
        record(added, taken, run.world);
        noteWitnesses(run.world, "every step");
      };

      // Replay the prefix, checking that it is deterministic.
      for (let depth = 0; depth < stack.length; depth++) {
        const steps = run.enabled();
        const ids = steps.map((step) => step.id);
        const node = stack[depth];
        if (ids.join("\n") !== node.ids.join("\n"))
          throw harnessFailure(
            scenario,
            run.world,
            taken,
            `replay diverged at step ${depth + 1}: expected [${node.ids.join(" | ")}], found [${ids.join(" | ")}]. Some I/O on this path is not a gate.`,
          );
        await takeStep(steps[node.index]);
      }
      // Extend with the first enabled step until nothing is enabled.
      for (let steps = run.enabled(); steps.length > 0; steps = run.enabled()) {
        stack.push({ ids: steps.map((step) => step.id), index: 0 });
        await takeStep(steps[0]);
      }

      const stuck = scenario.stuck?.(run.world);
      if (stuck) throw harnessFailure(scenario, run.world, taken, stuck);
      const settledOffenses = checkRules(
        scenario,
        findings,
        seen,
        run.world,
        "settled",
        taken.length,
      );
      offenses.push(...settledOffenses);
      record(settledOffenses, taken, run.world);

      // Count this schedule: per rule, whether any violation is unexplained,
      // and per finding, how many violations it explains.
      const unexplainedRules = new Set<string>();
      const explained = new Map<string, Map<string, number>>();
      for (const offense of offenses) {
        if (offense.explainedBy.length === 0)
          unexplainedRules.add(offense.rule);
        for (const id of offense.explainedBy) {
          const perRule = explained.get(id) ?? new Map<string, number>();
          perRule.set(offense.rule, (perRule.get(offense.rule) ?? 0) + 1);
          explained.set(id, perRule);
        }
      }
      for (const rule of unexplainedRules)
        violatingSchedules.set(rule, (violatingSchedules.get(rule) ?? 0) + 1);
      for (const [id, perRule] of explained)
        for (const [rule, count] of perRule) {
          const counts = findingCounts.get(id)!;
          const [scheduleCount, violationCount] = counts.get(rule) ?? [0, 0];
          counts.set(rule, [scheduleCount + 1, violationCount + count]);
        }
      noteWitnesses(run.world, "settled");
      if (process.env.INTERLEAVINGS_TRACE)
        console.info(
          [
            `schedule ${schedules + 1} of "${scenario.name}"${offenses.length ? ` breaks ${[...new Set(offenses.map((offense) => offense.rule))].join(", ")}` : ""}:`,
            ...taken.map((step, index) => `  ${index + 1}. ${step}`),
            ...scenario.describe(run.world).map((line) => `  = ${line}`),
          ].join("\n"),
        );
    } catch (error) {
      // A harness error or a diverged replay: end this schedule's jobs and
      // world first, so it leaves nothing in shared state (a stored page, a
      // component index entry) for the next scenario. The original error is
      // the one reported.
      await finishRun(run).catch(() => undefined);
      throw error;
    }
    await finishRun(run);

    schedules++;
    longestSchedule = Math.max(longestSchedule, taken.length);
    if (schedules > maxSchedules)
      throw new Error(
        `"${scenario.name}" has more than ${maxSchedules} schedules; lower its bounds`,
      );

    // Next schedule: the deepest node with an untaken step.
    while (
      stack.length > 0 &&
      stack.at(-1)!.index + 1 >= stack.at(-1)!.ids.length
    )
      stack.pop();
    if (stack.length === 0) break;
    stack.at(-1)!.index++;
  }

  return {
    scenario: scenario.name,
    schedules,
    stepsRun,
    longestSchedule,
    violations,
    violatingSchedules,
    findingViolations,
    findingCounts,
    actionsFired,
    gateKindsReleased,
    witnessesReached,
    ms: performance.now() - started,
  };
};

export interface ReplayResult {
  /** Every violation, in the order it appeared, with the 1-based step after which it did and the findings that explain it. */
  readonly violations: readonly {
    rule: string;
    step: number;
    detail: string;
    explainedBy: readonly string[];
  }[];
  /** True when nothing was enabled after the last step (settled rules were checked). */
  readonly settled: boolean;
  readonly state: readonly string[];
  readonly notes: readonly string[];
}

/**
 * Runs one recorded schedule (step ids exactly as a counterexample prints
 * them), so a counterexample becomes a deterministic test. Throws when a
 * step is not enabled, naming the steps that are, and on the harness
 * problems `explore` throws on (an unexpected I/O call, a stuck run).
 */
export const replay = async <W>(
  scenario: Scenario<W>,
  steps: readonly string[],
  findings: readonly KnownFinding<W>[] = [],
): Promise<ReplayResult> => {
  const run = new Run(scenario);
  await run.start();
  const seen = new Set<string>();
  const taken: string[] = [];
  const found: ReplayResult["violations"][number][] = [];
  try {
    for (const [index, id] of steps.entries()) {
      const enabled = run.enabled();
      const step = enabled.find((candidate) => candidate.id === id);
      if (!step)
        throw new Error(
          `step ${index + 1} is not enabled: "${id}"\nEnabled:\n${enabled.map((candidate) => `  ${candidate.id}`).join("\n")}`,
        );
      await run.take(step);
      taken.push(id);
      const problem = scenario.harnessError?.(run.world);
      if (problem) throw harnessFailure(scenario, run.world, taken, problem);
      found.push(
        ...checkRules(
          scenario,
          findings,
          seen,
          run.world,
          "every step",
          index + 1,
        ),
      );
    }
    const settled = run.enabled().length === 0;
    if (settled) {
      const stuck = scenario.stuck?.(run.world);
      if (stuck) throw harnessFailure(scenario, run.world, taken, stuck);
      found.push(
        ...checkRules(
          scenario,
          findings,
          seen,
          run.world,
          "settled",
          steps.length,
        ),
      );
    }
    return {
      violations: found,
      settled,
      state: scenario.describe(run.world),
      notes: scenario.notes?.(run.world) ?? [],
    };
  } finally {
    await finishRun(run);
  }
};

/**
 * Fails unless the exploration ran every declared step and no other,
 * reached every witness and ran enough schedules, and unless its broken
 * rules are exactly what the findings ledger expects: each rule a finding
 * lists is broken, through that finding's own faulty events, in exactly the
 * listed number of schedules and violations, and no schedule has a
 * violation that the listed findings do not claim. A finding whose rule no
 * longer breaks fails with "fixed? remove the knownFinding marker". The
 * counterexamples of known findings are printed, so a run shows each bug.
 */
export const expectExplored = <W>(
  scenario: Scenario<W>,
  result: ExploreResult,
  knownFindings: readonly KnownFinding<W>[] = [],
): void => {
  const problems: string[] = [];
  for (const name of scenario.actionNames)
    if (!result.actionsFired.has(name))
      problems.push(`action "${name}" never fired`);
  for (const name of result.actionsFired)
    if (!scenario.actionNames.includes(name))
      problems.push(
        `action "${name}" fired but the scenario does not declare it`,
      );
  for (const kind of scenario.gateKinds)
    if (!result.gateKindsReleased.has(kind))
      problems.push(`gate kind "${kind}" was never released`);
  for (const kind of result.gateKindsReleased)
    if (!scenario.gateKinds.includes(kind))
      problems.push(
        `gate kind "${kind}" fired but the scenario does not declare it`,
      );
  for (const witness of scenario.witnesses)
    if (!result.witnessesReached.has(witness.name))
      problems.push(`witness "${witness.name}" was never reached`);
  if (result.schedules < scenario.minSchedules)
    problems.push(
      `only ${result.schedules} schedules ran; the scenario expects at least ${scenario.minSchedules}`,
    );

  for (const violation of result.violations.values())
    problems.push(
      `unexpected violation of ${violation.rule} (${result.violatingSchedules.get(violation.rule)} schedules)\n${formatViolation(result.scenario, violation)}`,
    );
  for (const finding of knownFindings) {
    const found = result.findingViolations.get(finding.id);
    const counts = result.findingCounts.get(finding.id);
    for (const [rule, expected] of Object.entries(finding.breaks)) {
      const violation = found?.get(rule);
      if (!violation) {
        problems.push(
          `known finding ${finding.id} no longer breaks ${rule}: fixed? remove the knownFinding marker`,
        );
        continue;
      }
      const [scheduleCount, violationCount] = counts?.get(rule) ?? [0, 0];
      if (scheduleCount !== expected[0] || violationCount !== expected[1])
        problems.push(
          `known finding ${finding.id} breaks ${rule} in ${scheduleCount} schedules (${violationCount} violations), but the ledger expects [${expected[0]}, ${expected[1]}]: a partial fix, a new variant of the bug or a harness change. Re-read its counterexample, then update the counts.\n${formatViolation(result.scenario, violation)}`,
        );
      console.info(
        `Known finding ${finding.id}: ${scheduleCount} of ${result.schedules} schedules break ${rule} (${violationCount} violations).\n${formatViolation(result.scenario, violation)}\n`,
      );
    }
  }

  if (problems.length > 0)
    throw new Error(
      `${result.scenario} (${result.schedules} schedules):\n- ${problems.join("\n- ")}`,
    );
};
