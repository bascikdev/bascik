// GET /api/files: every file the code editor reaches, from the project's
// folder (src/project.ts, listProjectFiles; list_files { all: true }).
import { listProjectFiles } from "../../../src/project.ts";
import { project } from "../lib/studio.ts";

export const GET = async (): Promise<Response> =>
  Response.json(await listProjectFiles(project), {
    headers: { "cache-control": "no-store" },
  });
