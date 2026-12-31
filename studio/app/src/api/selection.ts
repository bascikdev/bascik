// POST /api/selection: remember what is selected, for an agent to read.
import { saveSelection } from "../../../src/selection.ts";
import { answer, userOf } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const POST = (request: Request): Promise<Response> =>
  answer(request, (body) =>
    saveSelection(
      project,
      typeof body.frame === "string"
        ? {
            frame: body.frame,
            at: typeof body.at === "string" ? body.at : null,
            version:
              typeof body.version === "string" ? body.version : undefined,
          }
        : null,
      userOf(request) ?? "",
    ),
  );
