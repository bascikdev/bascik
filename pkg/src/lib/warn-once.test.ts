import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetWarnOnceForTests,
  installWarnOnceRelay,
  warnOnce,
  type OnceWarning,
} from "./warn-once.ts";

describe("warnOnce", () => {
  const warn = vi.spyOn(console, "warn");
  beforeEach(() => {
    __resetWarnOnceForTests();
    warn.mockImplementation(() => {});
  });
  afterEach(() => __resetWarnOnceForTests());

  it("prints the first message for a key, and none after it", () => {
    warnOnce("a", "first");
    warnOnce("a", "second");
    warnOnce("b", "other");
    expect(warn.mock.calls).toEqual([["first"], ["other"]]);
  });

  it("hands the warning over instead of printing it when a relay is installed", () => {
    const sent: OnceWarning[] = [];
    installWarnOnceRelay((warning) => sent.push(warning));
    warnOnce("a", "first");
    warnOnce("a", "second");
    expect(sent).toEqual([{ key: "a", message: "first" }]);
    expect(warn).not.toHaveBeenCalled();
  });
});
