/**
 * The project this studio is open on. `bascik-studio` starts the studio's
 * server with the project's folder, its component roots as its config names
 * them (a JSON list of absolute folders), the address of the project's own
 * dev server (on 127.0.0.1, for the review), the frame origin pattern the
 * canvas loads frames from, and the save hook's module, if any.
 */
import { openProject } from "../../../src/project.ts";
import { loadSaveHook, setSaveHook } from "../../../src/saves.ts";
import { readTheme, type Theme } from "../../../src/theme.ts";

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
export const frameOrigin = required("STUDIO_FRAME_ORIGIN");
export const mcpCommand = required("STUDIO_MCP_COMMAND");
/** The MCP over HTTP address, when `--mcp-http` is on; else empty. */
export const mcpUrl = process.env.STUDIO_MCP_URL ?? "";

if (process.env.STUDIO_SAVE_HOOK) {
  setSaveHook(await loadSaveHook(process.env.STUDIO_SAVE_HOOK), project.root);
}

/** The studio's own look (`--theme`), or null for Bascik Studio's. */
export const theme: Theme | null = process.env.STUDIO_THEME
  ? readTheme(process.env.STUDIO_THEME)
  : null;
