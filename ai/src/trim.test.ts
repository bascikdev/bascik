import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { trimEndWhile, withoutTrailingSlashes } from "./trim.ts";

describe("withoutTrailingSlashes", () => {
  it.each([
    ["https://a.test", "https://a.test"],
    ["https://a.test/", "https://a.test"],
    ["https://a.test/v1///", "https://a.test/v1"],
    ["///", ""],
    ["", ""],
  ])("reads %s as %s", (url, expected) => {
    expect(withoutTrailingSlashes(url)).toBe(expected);
  });

  it("is the regular expression it replaces, for any text", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a/:.\s]*$/), (url) => {
        expect(withoutTrailingSlashes(url)).toBe(url.replace(/\/+$/, ""));
      }),
    );
  });

  it("reads a long run of slashes that is not at the end in one pass", () => {
    const url = `${"/".repeat(200_000)}x`;
    expect(withoutTrailingSlashes(url)).toBe(url);
  });
});

describe("trimEndWhile", () => {
  it("drops only from the end", () => {
    expect(trimEndWhile("..a..", (c) => c === ".")).toBe("..a");
  });
});
