/**
 * The pages the review is tested on, added to the project copy only while a
 * spec needs them, so the other specs see the fixture's two pages: a page
 * broken on purpose (a row of buttons that wraps under 400px, a 500px box,
 * low-contrast text, an image with no alt), a clean one, one with no cap
 * on its content, which is broken on a very wide screen only, one whose
 * skip link cannot be read, and one whose drawer opens on focus and stays open.
 */
import { cpSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const FIXTURE = join(import.meta.dirname, "review-fixture");
const FILES = [
  "src/pages/review-broken.html",
  "src/pages/review-clean.html",
  "src/pages/review-wide.html",
  "src/pages/review-skip.html",
  "src/pages/review-skip-gradient.html",
  "src/pages/review-skip-fades.html",
  "src/pages/review-drawer.html",
  "src/components/review-actions/review-actions.html",
];

export function addReviewPages(project: string): void {
  for (const file of FILES) cpSync(join(FIXTURE, file), join(project, file));
}

export function removeReviewPages(project: string): void {
  for (const file of FILES) rmSync(join(project, file), { force: true });
  rmSync(join(project, "src/components/review-actions"), {
    recursive: true,
    force: true,
  });
  rmSync(join(project, ".bascik/studio/review"), {
    recursive: true,
    force: true,
  });
}

/** The 1-based line of the fixture file that holds `text`. */
export function lineOf(file: string, text: string): number {
  const lines = readFileSync(join(FIXTURE, file), "utf8").split("\n");
  const index = lines.findIndex((line) => line.includes(text));
  if (index === -1) throw new Error(`${file} has no "${text}".`);
  return index + 1;
}
