// GET /api/components: the project's components, for the inspector's list.
import { listComponents } from "../../../src/project.ts";
import { project } from "../lib/studio.ts";

export const GET = async (): Promise<Response> =>
  Response.json(await listComponents(project), {
    headers: { "cache-control": "no-store" },
  });
