// The docs and the skill say how a test run avoids sending real messages (BASCIK_CHECKS): the configs they show must
// set it. That the starter site's contact route reads it is tested in contact-form.test.ts.
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

describe("documented test configs", () => {
  it.each([
    "docs/content/testing/unit-testing.md",
    "skills/bascik-testing/SKILL.md",
  ])("%s sets BASCIK_CHECKS for Vitest", async (path) => {
    expect(await read(path)).toMatch(
      /test: \{[^}]*\benv: \{ BASCIK_CHECKS: "1" \}/,
    );
  });

  it("the end-to-end page sets it for the server and never reuses a running one", async () => {
    const page = await read("docs/content/testing/e2e-testing.md");
    expect(page).toMatch(
      /env: \{ BASCIK_SITE_URL: siteUrl, BASCIK_CHECKS: "1" \}/,
    );
    expect(page).toContain("reuseExistingServer: false,");
  });
});
