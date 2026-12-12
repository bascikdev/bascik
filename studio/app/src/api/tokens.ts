// GET /api/tokens: the site's design tokens, for the inspector's style
// fields, with the kinds of token each property is offered first.
// POST { name, value, was } sets one token from the inspector's color
// picker, through set_tokens' own path; `was` is the value that was drawn.
import { setToken } from "../../../src/set-tokens.ts";
import { FITS, readTokens } from "../../../src/tokens.ts";
import { answer } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const GET = async (): Promise<Response> => {
  try {
    return Response.json(
      { ...(await readTokens(project)), fits: FITS },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
};

export const POST = (request: Request): Promise<Response> =>
  answer(request, async (body) => {
    for (const key of ["name", "value", "was"]) {
      if (typeof body[key] !== "string") {
        throw new Error(`Give "${key}" as text.`);
      }
    }
    const done = await setToken(
      project,
      body.name as string,
      body.value as string,
      body.was as string,
    );
    return { file: done.file, changes: done.changes, pages: done.pages };
  });
