// GET /api/blocks: the navigator's Blocks (Components) tab: every
// component, its file, and the pages that use it, directly or through
// other components (src/review/scope.ts, pagesUsing), sorted by page order,
// each with its plain name as the Pages tab names it.
import { pageTitle } from "../../../src/navigator.ts";
import { sortPages } from "../../../src/page-order.ts";
import { listComponents, listSitePages } from "../../../src/project.ts";
import { articleTemplate } from "../../../src/routes.ts";
import { pagesUsing } from "../../../src/review/scope.ts";
import { project } from "../lib/studio.ts";

export const GET = async (): Promise<Response> => {
  try {
    const using = await pagesUsing(project);
    const articles = articleTemplate(project, await listSitePages(project));
    const blocks = (await listComponents(project)).map((component) => ({
      ...component,
      shared: component.path.startsWith("../"),
      pages: sortPages([...(using.get(component.name) ?? [])]).map((page) => ({
        page,
        name: pageTitle(page, articles),
      })),
    }));
    return Response.json(blocks, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
};
