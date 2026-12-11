/**
 * A made-up project in a temporary folder, for tests. The project is
 * `<temporary>/project`; a file named `../shared/x.html` goes beside it, for
 * a component root outside the project.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import { openProject, type Project } from "./project.ts";

export function testProject(
  files: Record<string, string> = {},
  componentRoots?: string[],
): Project {
  const base = mkdtempSync(join(tmpdir(), "bascik-studio-"));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "project");
  mkdirSync(join(root, "src", "pages"), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return openProject(root, componentRoots);
}
