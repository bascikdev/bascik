import { describe, expect, it } from "vitest";
import { explore, type Scenario } from "./interleavings.test-helper.ts";

/**
 * A world that `teardown` must clear, like the shared memory store and
 * component index the publication check's worlds use, and a job that
 * parks on two gates in a row once the "start" action fires.
 */
interface World {
  readonly log: string[];
  started: boolean;
  stored: boolean;
  job?: () => Promise<void>;
  logAtTeardown?: readonly string[];
}

const jobScenario = (
  harnessError?: (world: World) => string | undefined,
): Scenario<World> & { readonly worlds: World[] } => {
  const worlds: World[] = [];
  return {
    worlds,
    name: "parked job",
    async setup(ctx) {
      const world: World = { log: [], started: false, stored: true };
      worlds.push(world);
      world.job = async () => {
        await ctx.gate({ kind: "read", label: "the job reads" });
        world.log.push("read");
        await ctx.gate({ kind: "write", label: "the job writes" });
        world.log.push("written");
      };
      return world;
    },
    actions: (world) =>
      world.started
        ? []
        : [
            {
              name: "start",
              label: "The job starts",
              fire: () => {
                world.started = true;
                void world.job!();
              },
            },
          ],
    actionNames: ["start"],
    gateKinds: ["read", "write"],
    rules: [],
    witnesses: [],
    describe: (world) => world.log,
    harnessError,
    teardown(world) {
      world.logAtTeardown = [...world.log];
      world.stored = false;
    },
    minSchedules: 1,
  };
};

describe("explore", () => {
  it("tears down the run a harness error stops, after releasing its gates", async () => {
    const scenario = jobScenario((world) =>
      world.log.includes("read") ? "an unexpected I/O call" : undefined,
    );
    await expect(explore(scenario)).rejects.toThrow("an unexpected I/O call");
    expect(scenario.worlds).toHaveLength(1);
    const [world] = scenario.worlds;
    expect(world.stored).toBe(false);
    // The job parked on the write gate ran on before the world went.
    expect(world.logAtTeardown).toEqual(["read", "written"]);
  });

  it("tears down every run of a scenario that passes", async () => {
    const scenario = jobScenario();
    const result = await explore(scenario);
    expect(result.schedules).toBe(1);
    expect(scenario.worlds.map((world) => world.stored)).toEqual([false]);
  });
});
