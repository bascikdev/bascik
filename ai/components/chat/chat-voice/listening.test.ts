import { describe, expect, it } from "vitest";
import { MAX_FAILURES, afterListening, type Stopped } from "./listening.ts";

const quiet: Stopped = {
  sent: false,
  talk: true,
  calling: false,
  playing: false,
  failures: 0,
};

describe("afterListening", () => {
  it("listens again at once after a silence", () => {
    expect(afterListening(quiet)).toEqual({
      next: "again",
      delayMs: 0,
      failures: 0,
    });
    expect(afterListening({ ...quiet, error: "no-speech" })).toEqual({
      next: "again",
      delayMs: 0,
      failures: 0,
    });
  });

  it("waits when what was heard was sent, a reply is playing, a call is on, or Dictate is off", () => {
    for (const change of [
      { sent: true },
      { playing: true },
      { calling: true },
      { talk: false },
      { error: "aborted" },
    ]) {
      expect(afterListening({ ...quiet, ...change })).toEqual({ next: "wait" });
    }
  });

  it("turns Dictate off when the microphone cannot be used", () => {
    expect(afterListening({ ...quiet, error: "not-allowed" })).toEqual({
      next: "off",
      why: "Dictation needs the microphone.",
    });
  });

  it("backs off after a failure, and stops after too many in a row", () => {
    const first = afterListening({ ...quiet, error: "network" });
    expect(first).toEqual({ next: "again", delayMs: 500, failures: 1 });
    expect(
      afterListening({
        ...quiet,
        error: "network",
        failures: MAX_FAILURES - 1,
      }),
    ).toMatchObject({ next: "off" });
    // A silence after failures starts the count again.
    expect(afterListening({ ...quiet, failures: 3 })).toMatchObject({
      failures: 0,
    });
  });
});
