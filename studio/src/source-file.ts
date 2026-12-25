/**
 * The source editor's files (the side panel's code editor): any file the
 * project-wide reach admits (project.ts, `projectFile`), named from the
 * project's folder as marks name files (`src/pages/index.html`,
 * `bascik.config.ts`, `../components/site-header/site-header.html`), read
 * with its version and saved only over that version.
 */
import { textHash } from "./source.ts";
import {
  readProjectFile,
  writeProjectFileIfUnchanged,
  type Project,
} from "./project.ts";

/** A mark's file as `src`-relative functions take it: from `src`, or `../` as is. */
export const fromMark = (file: string): string =>
  file.startsWith("src/") ? file.slice("src/".length) : file;

export async function openSource(
  project: Project,
  file: string,
): Promise<{ file: string; text: string; version: string }> {
  const text = await readProjectFile(project, file);
  return { file, text, version: textHash(text) };
}

/** Save the editor's text over the version it opened; refused when the file changed since. */
export async function saveSource(
  project: Project,
  file: string,
  text: string,
  version: string,
): Promise<{ file: string; version: string }> {
  const before = await readProjectFile(project, file);
  if (textHash(before) !== version) {
    throw new Error(
      `${file} changed since you opened it. Copy your changes, close it and open it again.`,
    );
  }
  await writeProjectFileIfUnchanged(project, file, before, text);
  return { file, version: textHash(text) };
}
