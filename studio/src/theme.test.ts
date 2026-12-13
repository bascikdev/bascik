import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { brandOf, DEFAULT_BRAND, readTheme, themeFile } from "./theme.ts";

const folder = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "studio-theme-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
};

const good = {
  "theme.json": JSON.stringify({ name: "Acme Studio", label: "Studio" }),
  "theme.css": ":root { --accent: #0055a4; }",
  "logo.svg": "<svg/>",
  "fonts/text.woff2": "font",
};

describe("readTheme", () => {
  it("reads the name, the label and whether there is a logo", () => {
    const theme = readTheme(folder(good));
    expect(theme).toMatchObject({
      name: "Acme Studio",
      label: "Studio",
      hasLogo: true,
    });
    expect(brandOf(theme)).toEqual({
      name: "Acme Studio",
      label: "Studio",
      logo: "/api/theme/logo.svg",
      home: "",
      links: [],
      mode: "advanced",
    });
  });

  it("starts in the words the theme names, and refuses any other", () => {
    const simple = readTheme(
      folder({
        ...good,
        "theme.json": JSON.stringify({ name: "A", mode: "simple" }),
      }),
    );
    expect(brandOf(simple).mode).toBe("simple");
    expect(() =>
      readTheme(
        folder({
          ...good,
          "theme.json": JSON.stringify({ name: "A", mode: "expert" }),
        }),
      ),
    ).toThrow(/mode/);
  });

  it("reads where the logo leads and the host's links for the header", () => {
    const theme = readTheme(
      folder({
        ...good,
        "theme.json": JSON.stringify({
          name: "Acme Studio",
          home: "https://acme.example/",
          links: [
            { label: " Account ", href: "/account" },
            { label: "Sign out", href: "/signout" },
          ],
        }),
      }),
    );
    expect(brandOf(theme)).toMatchObject({
      home: "https://acme.example/",
      links: [
        { label: "Account", href: "/account" },
        { label: "Sign out", href: "/signout" },
      ],
    });
  });

  it("refuses a link that could run script or leave for another scheme", () => {
    for (const links of [
      [{ label: "Out", href: "javascript:alert(1)" }],
      [{ label: "Out", href: "//evil.example/" }],
      [{ label: "Out", href: "data:text/html,x" }],
      [{ label: "", href: "/a" }],
      [{ label: "x".repeat(25), href: "/a" }],
      Array.from({ length: 7 }, () => ({ label: "A", href: "/a" })),
      "not a list",
    ]) {
      expect(() =>
        readTheme(
          folder({
            ...good,
            "theme.json": JSON.stringify({ name: "A", links }),
          }),
        ),
      ).toThrow(/links/);
    }
    expect(() =>
      readTheme(
        folder({
          ...good,
          "theme.json": JSON.stringify({ name: "A", home: "javascript:x" }),
        }),
      ),
    ).toThrow(/home/);
  });

  it("keeps the studio's own logo when the theme has none", () => {
    const { "logo.svg": _, ...rest } = good;
    expect(brandOf(readTheme(folder(rest))).logo).toBe(DEFAULT_BRAND.logo);
  });

  it("is Bascik Studio with no theme", () => {
    expect(brandOf(null)).toEqual(DEFAULT_BRAND);
  });

  it("refuses a folder that breaks a rule, saying why", () => {
    expect(() => readTheme(join(tmpdir(), "no-such-theme-folder"))).toThrow(
      "it is not a folder.",
    );
    expect(() => readTheme(folder({ "theme.json": "{}" }))).toThrow(
      "it has no theme.css.",
    );
    expect(() =>
      readTheme(folder({ ...good, "theme.json": "{ name" })),
    ).toThrow("theme.json is not JSON.");
    expect(() =>
      readTheme(folder({ ...good, "theme.json": '{"name":""}' })),
    ).toThrow('a "name" of 1 to 40 characters');
    expect(() =>
      readTheme(
        folder({
          ...good,
          "theme.json": JSON.stringify({ name: "x".repeat(41) }),
        }),
      ),
    ).toThrow('a "name" of 1 to 40 characters');
    expect(() =>
      readTheme(
        folder({
          ...good,
          "theme.json": JSON.stringify({ name: "A", label: "y".repeat(25) }),
        }),
      ),
    ).toThrow('"label" is text of at most 24 characters');
  });
});

describe("themeFile", () => {
  const theme = readTheme(folder(good));

  it("serves the theme's files by type", () => {
    expect(themeFile(theme, "theme.css")?.type).toBe("text/css; charset=utf-8");
    expect(themeFile(theme, "fonts/text.woff2")?.type).toBe("font/woff2");
    expect(themeFile(theme, "logo.svg")?.bytes.toString()).toBe("<svg/>");
  });

  it("serves nothing outside the folder, of another type, or missing", () => {
    const outside = folder({ "secret.css": "x" });
    symlinkSync(join(outside, "secret.css"), join(theme.folder, "linked.css"));
    expect(themeFile(theme, "../secret.css")).toBeNull();
    expect(themeFile(theme, "linked.css")).toBeNull();
    expect(themeFile(theme, "theme.js")).toBeNull();
    expect(themeFile(theme, "missing.css")).toBeNull();
    expect(themeFile(theme, "fonts")).toBeNull();
  });
});
