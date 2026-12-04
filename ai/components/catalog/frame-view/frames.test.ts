import { describe, expect, it } from "vitest";
import {
  FRAME_LIMIT,
  FrameSlots,
  frameHeight,
  frameLimit,
  frameSource,
} from "./frames.ts";

describe("FrameSlots", () => {
  it("puts back the oldest frame when one more loads past the limit", () => {
    const slots = new FrameSlots<string>(2);
    expect(slots.add("a")).toEqual([]);
    expect(slots.add("b")).toEqual([]);
    expect(slots.add("c")).toEqual(["a"]);
    expect(slots.size).toBe(2);
    // Loading one again makes it the newest.
    expect(slots.add("b")).toEqual([]);
    expect(slots.add("d")).toEqual(["c"]);
    slots.remove("b");
    expect(slots.add("e")).toEqual([]);
  });

  it("keeps at least one frame live", () => {
    const slots = new FrameSlots<string>(0);
    expect(slots.add("a")).toEqual([]);
    expect(slots.add("b")).toEqual(["a"]);
  });
});

describe("frameSource", () => {
  const base = "https://chat.example/thread";
  it("allows http, https and paths on the site", () => {
    expect(frameSource("/maps/atlas/index.html", base)).toBe(
      "https://chat.example/maps/atlas/index.html",
    );
    expect(frameSource("https://maps.example/x", base)).toBe(
      "https://maps.example/x",
    );
  });
  it("refuses anything else", () => {
    for (const value of [
      undefined,
      "",
      "javascript:alert(1)",
      " JAVASCRIPT:alert(1)",
      "data:text/html,<script>1</script>",
      "blob:https://chat.example/1",
      "http://[::1",
    ]) {
      expect(frameSource(value, base)).toBeNull();
    }
  });
});

describe("frameHeight and frameLimit", () => {
  it("keeps the app's height in range", () => {
    expect(frameHeight("500")).toBe(500);
    expect(frameHeight("12")).toBe(360);
    expect(frameHeight("1e9")).toBe(360);
    expect(frameHeight(undefined)).toBe(360);
  });
  it("reads a page's limit, or the default", () => {
    expect(frameLimit("2")).toBe(2);
    expect(frameLimit("0")).toBe(FRAME_LIMIT);
    expect(frameLimit("x")).toBe(FRAME_LIMIT);
    expect(frameLimit(undefined)).toBe(FRAME_LIMIT);
  });
});
