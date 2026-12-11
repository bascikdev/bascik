// GET /api/tokens: the site's design tokens, for the inspector's style
// fields, with the kinds of token each property is offered first.
import { FITS, readTokens } from "../../../src/tokens.ts";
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
