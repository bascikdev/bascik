// GET /api/words?file=<path as a mark names it>&version=<of it>&file=…: which
// elements of the files a page is drawn from have words that can be typed
// over, by mark (src/words.ts states the rules). The versions, in the order of
// the files, are the ones the page was drawn from; without them, the files'
// own. A change of the words is POST /api/element with the op "words".
import { wordsOf } from "../../../src/element.ts";
import { userOf } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const asked = new URL(request.url).searchParams;
  const files = asked.getAll("file");
  if (files.length === 0) {
    return Response.json({ error: "Name at least one file." }, { status: 400 });
  }
  const drawn = Object.fromEntries(
    asked.getAll("version").map((version, at) => [files[at], version]),
  );
  return Response.json(
    { files: await wordsOf(project, files, drawn, userOf(request) ?? "") },
    { headers: { "cache-control": "no-store" } },
  );
};
