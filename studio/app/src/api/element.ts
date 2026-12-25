// /api/element: GET ?at=<mark> describes an element for the inspector, and
// POST changes it in its source file. Both follow the element through the
// person's own changes since its page was drawn (src/own-changes.ts).
import {
  changeElement,
  describeElement,
  readChange,
} from "../../../src/element.ts";
import { answer, userOf } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const at = new URL(request.url).searchParams.get("at") ?? "";
  const version = new URL(request.url).searchParams.get("version") ?? undefined;
  try {
    return Response.json(
      await describeElement(project, at, version, userOf(request) ?? ""),
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 409 });
  }
};

export const POST = (request: Request): Promise<Response> =>
  answer(request, (body) =>
    changeElement(
      project,
      String(body.at),
      String(body.version ?? ""),
      readChange(body),
      userOf(request) ?? "",
    ),
  );
