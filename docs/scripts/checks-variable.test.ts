// The docs, the starter site and the skill say how a test run avoids sending real messages (BASCIK_CHECKS): the
// configs they show must set it, and the starter site's handler must read it.
import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

// Loaded by URL: examples/ is outside the docs' TypeScript root.
const { POST } = (await import(
  new URL("../../examples/starter-site/src/api/contact.ts", import.meta.url)
    .href
)) as { POST: (request: Request) => Promise<Response> };

const read = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("starter site contact route", () => {
  const post = () =>
    POST(
      new Request("http://localhost/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Ada",
          email: "ada@example.com",
          message: "Is the second edition in stock?",
        }),
      }),
    );

  // The example's stand-in for a real send is its console.log line.
  it.each([
    ["1", 0],
    ["", 1],
  ])(
    "misuse: with BASCIK_CHECKS=%j a valid message is answered the same and sent %i times",
    async (checks, sends) => {
      vi.stubEnv("BASCIK_CHECKS", checks);
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      expect((await post()).status).toBe(201);
      expect(log).toHaveBeenCalledTimes(sends);
    },
  );
});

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
