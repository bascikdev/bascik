// POST /api/new-page: Insert, New page. The body is `{ "title": "Opening
// hours", "from": "about.html" }`: the page's name in plain words, and the
// page the person is looking at, whose layout it takes when it has a
// <main> (else the home page's). src/new-page.ts states the rules. The new
// page gets its frame beside the layout page's.
import { placeBeside } from "../../../src/canvas.ts";
import { createPage } from "../../../src/new-page.ts";
import { answer } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const POST = (request: Request): Promise<Response> =>
  answer(request, async (body) => {
    if (typeof body.title !== "string") {
      throw new Error("Give the page a name.");
    }
    const made = await createPage(
      project,
      body.title,
      typeof body.from === "string" ? body.from : undefined,
    );
    await placeBeside(project, made.page, made.layout);
    return made;
  });
