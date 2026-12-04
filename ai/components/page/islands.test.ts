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

  it("reads vbscript: and data: URLs the same way", () => {
    for (const url of [
      "vbscript:msgbox(1)",
      " VBScript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "da\tta:text/html;base64,PHNjcmlwdD4=",
      "\u0001data:image/svg+xml,<svg onload=alert(1)>",
    ]) {
      expect(runsScript(url), JSON.stringify(url)).toBe(true);
    }
  });

  it("keeps a data: image only where an image element loads it", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const svg = "data:image/svg+xml,<svg/>";
    expect(runsScript(png, "src", "img")).toBe(false);
    expect(runsScript(svg, "src", "img")).toBe(false);
    expect(runsScript(png, "poster", "video")).toBe(false);
    expect(runsScript(png, "href", "image")).toBe(true);
    expect(runsScript(png, "href", "a")).toBe(true);
    expect(runsScript(svg, "src", "iframe")).toBe(true);
    expect(runsScript(svg, "data", "object")).toBe(true);
    expect(runsScript(png)).toBe(true);
  });

  it("leaves every other URL", () => {
    for (const url of [
      "/books/dune",
      "https://example.com/javascript:",
      "?q=javascript:",
      "javascripts/app.js",
      "/data:text/html",
      "?u=vbscript:",
      "",
    ]) {
      expect(runsScript(url), JSON.stringify(url)).toBe(false);
    }
  });
});
