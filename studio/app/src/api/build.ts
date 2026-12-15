// POST /api/build: build the site into the studio's own folder, so its
// dynamic pages can be listed (src/routes.ts, buildSite; build_site).
import { buildSite } from "../../../src/routes.ts";
import { answer } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const POST = (request: Request): Promise<Response> =>
  answer(request, () => buildSite(project));
