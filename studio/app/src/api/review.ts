// POST /api/review { page }: review a page at every width in a headless
// Chromium (src/review/review.ts), saving its screenshots under
// .bascik/studio/review/<page>/, and answer with the findings.
import { reviewPage } from "../../../src/review/review.ts";
import { answer } from "../lib/guard.ts";
import { project, projectUrl } from "../lib/studio.ts";

export const POST = (request: Request): Promise<Response> =>
  answer(request, (body) => {
    if (typeof body.page !== "string") throw new Error("page must be text.");
    return reviewPage(project, body.page, projectUrl);
  });
