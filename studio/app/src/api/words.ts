// GET /api/words?file=<path as a mark names it>&file=…: which elements of
// the files a page is drawn from have words that can be typed over, by mark,
// with each file's version (src/words.ts states the rules). A change of them
// is POST /api/element with the op "words".
import { wordsOf } from "../../../src/element.ts";
import { project } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const files = new URL(request.url).searchParams.getAll("file");
  if (files.length === 0) {
    return Response.json({ error: "Name at least one file." }, { status: 400 });
  }
  return Response.json(
    { files: await wordsOf(project, files) },
    { headers: { "cache-control": "no-store" } },
  );
};
