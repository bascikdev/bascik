import { describe, expect, it } from "vitest";
import { positiveSeconds } from "./seconds.ts";

describe("positiveSeconds", () => {
  it("takes a number more than 0", () => {
    expect(positiveSeconds("sessionSeconds", 0.5)).toBe(0.5);
    expect(positiveSeconds("sessionSeconds", Infinity)).toBe(Infinity);
  });

  it("refuses 0, a negative, NaN and what is not a number", () => {
    for (const given of [0, -1, Number.NaN, "60"]) {
      expect(() =>
        positiveSeconds("sessionSeconds", given as unknown as number),
      ).toThrow("sessionSeconds must be a number of seconds, more than 0.");
    }
  });

  it("refuses Infinity when the limit must be finite", () => {
    expect(() =>
      positiveSeconds("startWithinSeconds", Infinity, { finite: true }),
    ).toThrow("startWithinSeconds must be a finite number of seconds");
  });
});
