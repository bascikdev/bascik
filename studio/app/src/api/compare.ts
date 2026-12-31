// /api/compare: GET ?page=drafts/about-1.html says what a draft changes
// against the page it was copied from (src/compare.ts), or that it is not a
// draft of one (`page: null`); POST { draft } makes the draft the real page.
import { comparePage, originalOf, promoteDraft } from "../../../src/compare.ts";
import { listPages } from "../../../src/project.ts";
import { answer, fromAnotherPage } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const refused = fromAnotherPage(request);
  if (refused) return refused;
  const draft = new URL(request.url).searchParams.get("page") ?? "";
  const headers = { "cache-control": "no-store" };
  try {
    const pages = await listPages(project);
    if (!pages.includes(draft)) {
      return Response.json(
        { error: "There is no such page." },
        { status: 404, headers },
      );
    }
    if ((await originalOf(project, draft, pages)) === null) {
      return Response.json({ draft, page: null }, { headers });
    }
    return Response.json(await comparePage(project, draft, pages), { headers });
  } catch (error) {
    return Response.json(
      { error: (error as Error).message },
      { status: 400, headers },
    );
  }
};

export const POST = (request: Request): Promise<Response> =>
  answer(request, async (body) => {
    if (typeof body.draft !== "string") throw new Error("draft must be text.");
    return {
      page: await promoteDraft(project, body.draft, await listPages(project)),
    };
  });
