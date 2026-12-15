// GET /api/thumb?route=/about: a page's thumbnail for View > All pages, a
// JPEG taken from the project's dev server (src/thumbs.ts states the
// rules). Kept by the browser while the site is unchanged: the stamp is in
// the address the grid asks for (`&v=`), so a change asks again.
import { thumbnail } from "../../../src/thumbs.ts";
import { project, projectUrl } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const route = new URL(request.url).searchParams.get("route") ?? "";
  try {
    const bytes = await thumbnail(project, projectUrl, route);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "private, max-age=3600",
      },
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 404 });
  }
};
