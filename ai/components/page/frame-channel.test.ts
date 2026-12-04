import { describe, expect, it } from "vitest";
import { acceptFrameMessage, exactOrigin } from "./frame-channel.ts";

const frame = { name: "the frame's window" };
const expected = { origin: "https://maps.example", source: frame };

describe("exactOrigin", () => {
  it("takes an origin as a message event gives it", () => {
    expect(exactOrigin("https://maps.example")).toBe("https://maps.example");
    expect(exactOrigin("http://127.0.0.1:8130")).toBe("http://127.0.0.1:8130");
    expect(exactOrigin("https://maps.example/")).toBe("https://maps.example");
  });
  it("refuses a wildcard, an opaque origin, and what is not an origin", () => {
    for (const value of [
      "*",
      "null",
      "maps.example",
      "https://maps.example/path",
      "https://maps.example?x",
      "data:text/html,x",
      "",
    ]) {
      expect(() => exactOrigin(value), value).toThrow();
    }
  });
});

describe("acceptFrameMessage", () => {
  const ok = {
    data: { type: "ready", title: "Atlas" },
    origin: expected.origin,
    source: frame,
  };

  it("takes an accepted envelope from the expected window and origin, as a copy", () => {
    const message = acceptFrameMessage(ok, expected, ["ready"]);
    expect(message).toEqual({ type: "ready", title: "Atlas" });
    expect(message).not.toBe(ok.data);
  });

  it("refuses a message from another window", () => {
    expect(
      acceptFrameMessage({ ...ok, source: {} }, expected, ["ready"]),
    ).toBeNull();
    expect(
      acceptFrameMessage(
        { ...ok, source: null },
        { ...expected, source: null },
        ["ready"],
      ),
    ).toBeNull();
  });

  it("refuses a message from another origin, however close", () => {
    for (const origin of [
      "https://maps.example:443x",
      "http://maps.example",
      "https://maps.example.evil",
      "null",
    ]) {
      expect(
        acceptFrameMessage({ ...ok, origin }, expected, ["ready"]),
        origin,
      ).toBeNull();
    }
  });

  it("refuses what is not an accepted envelope", () => {
    for (const data of [
      "ready",
      null,
      ["ready"],
      { type: "control" },
      { type: 1 },
      {},
      { type: "ready", big: "x".repeat(70_000) },
      new Date(),
      Object.assign(Object.create({ inherited: true }), { type: "ready" }),
    ]) {
      expect(
        acceptFrameMessage({ ...ok, data }, expected, ["ready"]),
      ).toBeNull();
    }
    const cyclic: Record<string, unknown> = { type: "ready" };
    cyclic.self = cyclic;
    expect(
      acceptFrameMessage({ ...ok, data: cyclic }, expected, ["ready"]),
    ).toBeNull();
  });
});
