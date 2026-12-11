/**
 * The project this studio is open on. `bascik-studio` starts the studio's
 * server with the project's folder, its component roots as its config names
 * them (a JSON list of absolute folders), and the address of the project's
 * own dev server, whose pages the frames show.
 */
import { openProject } from "../../../src/project.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. Start the studio with the bascik-studio command.`,
    );
  }
  return value;
}

function roots(): string[] {
  let value: unknown;
  try {
    value = JSON.parse(required("STUDIO_COMPONENT_ROOTS"));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (
    !Array.isArray(value) ||
    !value.every((each) => typeof each === "string")
  ) {
    throw new Error(
      "STUDIO_COMPONENT_ROOTS is not a list of folders. Start the studio with the bascik-studio command.",
    );
  }
  return value;
}

export const project = openProject(required("STUDIO_PROJECT"), roots());
export const projectUrl = required("STUDIO_PROJECT_URL");
export const mcpCommand = required("STUDIO_MCP_COMMAND");
