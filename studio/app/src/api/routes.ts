// GET /api/routes?template=&offset=: the pages a dynamic route template
// makes, from the last build, 50 at a time (src/routes.ts; list_routes).
import { listRoutes } from "../../../src/routes.ts";
import { project } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const query = new URL(request.url).searchParams;
  try {
    return Response.json(
      await listRoutes(
        project,
        query.get("template") ?? "",
        Number(query.get("offset") ?? 0),
      ),
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
};
