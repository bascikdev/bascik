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

/**
 * What a change's answer ends with when no canvas runs for the project, as
 * in unit tests (after-change.ts): `pages` as the answer lists them.
 */
export const notChecked = (pages: string): string =>
  `\n\nNot checked: the studio's canvas is not running, so no page was looked at. Start it with bascik-studio. Run review_page on ${pages} before saying it is done.`;
