// A build script that reads the clock runs again in every build, so no skill may tell a reader to
// exclude one from the cache, except where Bascik cannot see the read: inside a package.
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const skills = fileURLToPath(new URL("../../skills/", import.meta.url));

it("no skill says to exclude a script that reads the clock, unless a package reads it", () => {
  const rules = globSync("**/*.md", { cwd: skills }).flatMap((file) =>
    readFileSync(skills + file, "utf8")
      .split("\n")
      .filter((line) => /clock|New Year/.test(line) && /cache/.test(line))
      .map((line) => `${file}: ${line}`),
  );
  expect(rules.length).toBeGreaterThan(1);
  expect(rules.filter((rule) => !/\bpackage\b/.test(rule))).toEqual([]);
});
