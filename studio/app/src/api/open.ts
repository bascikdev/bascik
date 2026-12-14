// POST /api/open { page, route? }: open a page on the canvas, as the
// navigator and View > All pages do: its frame, or a new one
// (src/canvas.ts, openPage; open_page does the same for an agent).
// POST with { closeOthers: id } instead keeps only what that frame shows
// (View > Close other pages).
import { closeOtherPages, openPage } from "../../../src/canvas.ts";
import { answer } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const POST = (request: Request): Promise<Response> =>
  answer(request, async (body) => {
    if (typeof body.closeOthers === "string") {
      return { closed: await closeOtherPages(project, body.closeOthers) };
    }
    return openPage(
      project,
      String(body.page ?? ""),
      typeof body.route === "string" ? body.route : undefined,
    );
  });
