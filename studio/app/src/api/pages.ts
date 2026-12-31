// GET /api/pages?folder=&offset=&limit=: the navigator's Pages tab, the
// site's pages and dynamic route templates as a tree by URL, Home first
// (src/navigator.ts states the rules; list_pages answers the same).
import { pageTree } from "../../../src/navigator.ts";
import { project } from "../lib/studio.ts";

const integer = (value: string | null): number | undefined =>
  value === null || value === "" ? undefined : Number(value);

export const GET = async (request: Request): Promise<Response> => {
  const query = new URL(request.url).searchParams;
  try {
    return Response.json(
      await pageTree(project, {
        folder: query.get("folder") ?? undefined,
        offset: integer(query.get("offset")),
        limit: integer(query.get("limit")),
        find: query.get("find") ?? undefined,
      }),
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
};
