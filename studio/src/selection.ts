/**
 * What the person has selected on the canvas, kept in a file so an agent in
 * another process (the MCP server) can read it: "make this one bigger" has
 * something to point at.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describeElement, type ElementDetails } from "./element.ts";
import { temporaryName, type Project } from "./project.ts";

export interface Selection {
  /** The frame the selection is in. */
  frame: string;
  /** The selected element's mark, or null when the frame itself is selected. */
  at: string | null;
  version?: string;
}

const selectionFile = (project: Project): string =>
  join(project.root, ".bascik", "studio", "selection.json");

export async function saveSelection(
  project: Project,
  selection: Selection | null,
  person?: string,
): Promise<void> {
  if (selection?.at) {
    if (typeof selection.version !== "string") {
      throw new Error("Select the element again before saving its selection.");
    }
    // Where it is now, when the person's own change moved it (element.ts).
    const { at, version } = await describeElement(
      project,
      selection.at,
      selection.version,
      person,
    );
    selection = { frame: selection.frame, at, version };
  }
  const file = selectionFile(project);
  await mkdir(dirname(file), { recursive: true });
  const temporary = temporaryName(file);
  await writeFile(temporary, JSON.stringify(selection));
  await rename(temporary, file);
}

export async function loadSelection(
  project: Project,
): Promise<Selection | null> {
  const file = selectionFile(project);
  if (!existsSync(file)) return null;
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as Selection | null;
    return value !== null &&
      typeof value.frame === "string" &&
      (value.at === null || typeof value.at === "string")
      ? value
      : null;
  } catch {
    // A selection is a convenience: one that cannot be read is no selection.
    return null;
  }
}

/** The selection as an agent reads it. */
export async function describeSelection(
  project: Project,
): Promise<
  | { selected: "nothing" }
  | { selected: "frame"; frame: string }
  | { selected: "element"; frame: string; element: Omit<ElementDetails, "at"> }
  | { selected: "changed"; frame: string; note: string }
> {
  const selection = await loadSelection(project);
  if (selection === null) return { selected: "nothing" };
  if (selection.at === null)
    return { selected: "frame", frame: selection.frame };
  try {
    const { at: _, ...element } = await describeElement(
      project,
      selection.at,
      selection.version ?? "",
    );
    return { selected: "element", frame: selection.frame, element };
  } catch (error) {
    return {
      selected: "changed",
      frame: selection.frame,
      note: (error as Error).message,
    };
  }
}
