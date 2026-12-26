// /api/file: the side panel's source editor. GET ?file=<path as a mark
// names it> reads a file with its version; POST { file, text, version }
// saves it only over that version (src/source-file.ts states the rules).
import { openSource, saveSource } from "../../../src/source-file.ts";
import { answer, userOf } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const file = new URL(request.url).searchParams.get("file") ?? "";
  try {
    return Response.json(await openSource(project, file), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 404 });
  }
};

export const POST = (request: Request): Promise<Response> =>
  answer(request, (body) => {
    if (typeof body.text !== "string") throw new Error("text must be text.");
    return saveSource(
      project,
      String(body.file ?? ""),
      body.text,
      String(body.version ?? ""),
      userOf(request) ?? "",
    );
  });
