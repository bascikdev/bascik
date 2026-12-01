import { beforeEach, describe, expect, it, vi } from "vitest";

// The runner spawns the publication suite; these tests must never run it.
const { spawnSync } = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock("node:child_process", () => ({ spawnSync }));

import {
  judge,
  main,
  MUTATIONS,
  type Mutation,
} from "./processing-publication.mutations.test-helper.ts";

describe("the publication mutation runner", () => {
  beforeEach(() => {
    spawnSync.mockReset();
    spawnSync.mockImplementation(() => {
      throw new Error("the runner spawned the suite");
    });
  });

  it("rejects an unknown mutation id before it runs anything", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(main([MUTATIONS[0].id, "direct-chek"])).toBe(1);
      expect(spawnSync).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('no mutation "direct-chek"'),
      );
    } finally {
      error.mockRestore();
    }
  });

  it("does not accept a weak guard that also breaks a rule no finding explains", () => {
    const weak = MUTATIONS.find(
      (mutation) => mutation.kind === "weak guard",
    ) as Mutation;
    const unexplained = { scenario: "someScenario", rule: "SomeRule" };
    expect(judge(weak, weak.caughtBy)).toEqual([]);
    expect(judge(weak, [...weak.caughtBy, unexplained])).toEqual([
      "breaks rules no finding explains: SomeRule unexplained in someScenario",
    ]);
  });
});
