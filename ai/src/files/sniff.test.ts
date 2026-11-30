import { describe, expect, test } from "vitest";
import { claimsMarkup, mediaTypeOf } from "./sniff.ts";

describe("mediaTypeOf", () => {
  test("lowercases the type and drops its parameters", () => {
    expect(mediaTypeOf("Text/Markdown; charset=UTF-8")).toBe("text/markdown");
    expect(mediaTypeOf("  image/PNG ")).toBe("image/png");
    expect(mediaTypeOf("image/svg+xml;charset=utf-8")).toBe("image/svg+xml");
  });

  test("an empty claim stays empty", () => {
    expect(mediaTypeOf("")).toBe("");
    expect(mediaTypeOf(";charset=utf-8")).toBe("");
  });
});

describe("claimsMarkup", () => {
  test.each([
    ["report.html", true],
    ["report.html. . ", true],
    ["report.html\t\n", true],
    ["report.html\u200b", true],
    ["report.txt", false],
    ["report.html.txt", false],
  ])("reads the name %j as markup: %s", (name, expected) => {
    expect(claimsMarkup("text/plain", name)).toBe(expected);
  });

  test("reads a long run of spaces inside a name in one pass", () => {
    expect(claimsMarkup("text/plain", `a${"\t".repeat(200_000)}b.txt`)).toBe(
      false,
    );
  });
});
