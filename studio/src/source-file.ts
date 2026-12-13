/**
 * The source editor's files (the side panel's "View source"): a file named
 * as an element's mark names it, from the project's folder
 * (`src/pages/index.html`, `../components/site-header/site-header.html`),
 * read with its version and saved only over that version. The reach is
 * `readSourceFile`'s: text files under `src` and in the component folders.
 */
import { textHash } from "./source.ts";
import {
  readSourceFile,
  writeSourceFileIfUnchanged,
  type Project,
} from "./project.ts";

/** A mark's file as the source-file functions take it: from `src`, or `../` as is. */
export const fromMark = (file: string): string =>
  file.startsWith("src/") ? file.slice("src/".length) : file;

export async function openSource(
  project: Project,
  file: string,
): Promise<{ file: string; text: string; version: string }> {
  const text = await readSourceFile(project, fromMark(file));
  return { file, text, version: textHash(text) };
}

/** Save the editor's text over the version it opened; refused when the file changed since. */
export async function saveSource(
  project: Project,
  file: string,
  text: string,
  version: string,
): Promise<{ file: string; version: string }> {
  const before = await readSourceFile(project, fromMark(file));
  if (textHash(before) !== version) {
    throw new Error(
      `${file} changed since you opened it. Copy your changes, close it and open it again.`,
    );
  }
  await writeSourceFileIfUnchanged(project, fromMark(file), before, text);
  return { file, version: textHash(text) };
}
