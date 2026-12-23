import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";

const { mockConfig } = vi.hoisted(() => ({
  mockConfig: {
    directory: { pages: "src/pages" },
    isBuild: true,
    pages: { excludeFromBuild: ["drafts/**"] } as
      { excludeFromBuild: string[] } | undefined,
  },
}));
vi.mock("./config.ts", () => ({ BascikConfig: mockConfig }));

import {
  entryNamesPath,
  isOutputLeftOutOfBuild,
  isSourceLeftOutOfBuild,
} from "./build-exclusions.ts";

describe("entryNamesPath", () => {
  it.each([
    // A folder, in each spelling, and everything in it.
    ["drafts/**", "drafts/new-books.html", true],
    ["drafts/**", "drafts/2026/new-books.html", true],
    ["drafts/**", "drafts/cover.webp", true],
    ["drafts/**", "drafts/.old/new-books.html", true],
    ["drafts/**/", "drafts/new-books.html", true],
    ["drafts/**/", "drafts/2026/new-books.html", true],
    ["drafts/", "drafts/new-books.html", true],
    ["drafts", "drafts/new-books.html", true],
    ["drafts/**", "drafts.html", false],
    ["drafts/**", "drafts-archive/new-books.html", false],
    ["drafts/**", "blog/drafts/new-books.html", false],
    ["**/drafts/**", "blog/drafts/new-books.html", true],
    ["**/drafts/**", "drafts/new-books.html", true],
    ["**/drafts", "drafts/new-books.html", false],
    ["blog/*/**", "blog/index.html", false],
    ["blog/*/**", "blog/hello/index.html", true],
    // A file.
    ["about.html", "about.html", true],
    ["about.html", "authors/about.html", false],
    ["about", "about.html", false],
    // Other globs.
    ["*.draft.html", "home.draft.html", true],
    ["**/*.draft.html", "blog/home.draft.html", true],
    ["blog/*", "blog/index.html", true],
    ["blog/*", "blog/hello/index.html", false],
    // Brackets name a route parameter, never a set of characters.
    ["blog/[slug].html", "blog/[slug].html", true],
    ["blog/[slug].html", "blog/s.html", false],
    ["blog/[slug]/**", "blog/[slug]/index.html", true],
    ["*/[...path].html", "docs/[...path].html", true],
  ])("%s, %s: %s", (entry, path, expected) => {
    expect(entryNamesPath(entry, path)).toBe(expected);
  });
});

describe("files left out of a build", () => {
  beforeEach(() => {
    mockConfig.isBuild = true;
    mockConfig.pages = { excludeFromBuild: ["drafts/**"] };
  });

  it.each([
    "src/pages/drafts/new-books.html",
    "./src/pages/drafts/new-books.html",
    resolve("src/pages/drafts/new-books.html"),
  ])("knows a source file as %s", (path) => {
    expect(isSourceLeftOutOfBuild(path)).toBe(true);
  });

  it.each([
    "/drafts/**",
    "./drafts/**",
    "src/pages/drafts/**",
    "./src/pages/drafts/**",
    resolve("src/pages/drafts/**"),
    "drafts\\**",
  ])("accepts the folder written as %s", (entry) => {
    mockConfig.pages = { excludeFromBuild: [entry] };
    expect(isSourceLeftOutOfBuild("src/pages/drafts/new-books.html")).toBe(
      true,
    );
    expect(isSourceLeftOutOfBuild("src/pages/index.html")).toBe(false);
  });

  it("knows a generated page by its output path", () => {
    mockConfig.pages = { excludeFromBuild: ["blog/hello.html"] };
    expect(isOutputLeftOutOfBuild("pages/blog/hello.html")).toBe(true);
    expect(isOutputLeftOutOfBuild("pages/blog/other.html")).toBe(false);
  });

  it("leaves nothing out when the option is unset, or outside a build", () => {
    mockConfig.pages = undefined;
    expect(isSourceLeftOutOfBuild("src/pages/drafts/a.html")).toBe(false);
    mockConfig.pages = { excludeFromBuild: ["drafts/**"] };
    mockConfig.isBuild = false;
    expect(isSourceLeftOutOfBuild("src/pages/drafts/a.html")).toBe(false);
    expect(isOutputLeftOutOfBuild("pages/drafts/a.html")).toBe(false);
  });
});
