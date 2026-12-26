/**
 * The source editor's files (the side panel's code editor): any file the
 * project-wide reach admits (project.ts, `projectFile`), named from the
 * project's folder as marks name files (`src/pages/index.html`,
 * `bascik.config.ts`, `../components/site-header/site-header.html`), read
 * with its version and saved only over that version, or over it with changes
 * the person took back since (own-changes.ts, `onlyUndoneSince`).
 */
import { onlyUndoneSince, rememberSave } from "./own-changes.ts";
import { textHash } from "./source.ts";
import {
  OPEN_AGAIN,
  projectFile,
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

/**
 * Save the editor's text over the version it opened; refused when the file
 * changed since. A person who took their own changes back since (Undo), when
 * nobody else changed the file, still saves what their editor holds, which is
 * the whole file.
 */
export async function saveSource(
  project: Project,
  file: string,
  text: string,
  version: string,
  person: string,
): Promise<{ file: string; version: string }> {
  const { file: path } = projectFile(project, file);
  const before = await readProjectFile(project, file);
  const now = textHash(before);
  if (now !== version && !onlyUndoneSince(person, path, version, now)) {
    throw new Error(`${file} changed since you opened it. ${OPEN_AGAIN}`);
  }
  if (text !== before) rememberSave(person, path, before, text);
  await writeProjectFileIfUnchanged(project, file, before, text);
  return { file, version: textHash(text) };
}
