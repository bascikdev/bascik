// /api/page: GET ?page=about.html reads a page's source, POST replaces it,
// and PUT copies it to a new draft page.
import { placeBeside } from "../../../src/canvas.ts";
import { noteDraft } from "../../../src/compare.ts";
import { copyPage, readPage, writePage } from "../../../src/project.ts";
import { answer } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const page = new URL(request.url).searchParams.get("page") ?? "";
  try {
    return Response.json(
      { page, html: await readPage(project, page) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 404 });
  }
};

export const POST = (request: Request): Promise<Response> =>
  answer(request, async (body) => {
    if (typeof body.html !== "string") throw new Error("html must be text.");
    await writePage(project, String(body.page), body.html);
  });

/** Copy a page to a draft, with its frame beside the original's. */
async function copy(page: string): Promise<string> {
  const draft = await copyPage(project, page);
  await noteDraft(project, draft, page);
  await placeBeside(project, draft, page);
  return draft;
}

export const PUT = (request: Request): Promise<Response> =>
  answer(request, async (body) => ({
    page: await copy(String(body.page)),
  }));
