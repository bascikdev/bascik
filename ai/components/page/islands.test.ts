import { describe, expect, it } from "vitest";
import { runsScript } from "./islands.ts";

describe("runsScript", () => {
  it("reads a javascript: URL as the browser's URL parser does", () => {
    for (const url of [
      "javascript:alert(1)",
      "  JavaScript:alert(1)",
      "java\tscript:alert(1)",
      "java\nscr\ript:alert(1)",
      "\u0001javascript:alert(1)",
      "\u0000\u001f javascript:alert(1)",
    ]) {
      expect(runsScript(url), JSON.stringify(url)).toBe(true);
    }
  });

  it("leaves every other URL", () => {
    for (const url of [
      "/books/dune",
      "https://example.com/javascript:",
      "?q=javascript:",
      "javascripts/app.js",
      "",
    ]) {
      expect(runsScript(url), JSON.stringify(url)).toBe(false);
    }
  });
});
