// /api/posts: the articles panel. GET lists the articles in content/posts
// (with where an article is shown, for its preview); GET ?slug= reads one
// with its version. POST { slug, post, version } saves one only over that
// version; POST { title } starts a new draft. DELETE { slug, version }
// deletes one, only at that version. src/posts.ts states the rules.
import {
  articleRoute,
  deletePost,
  listPosts,
  newPost,
  readPost,
  savePost,
  type Post,
} from "../../../src/posts.ts";
import { PREVIEW_FRAME } from "../../../src/canvas.ts";
import { answer, userOf } from "../lib/guard.ts";
import { frameOrigin, project } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const slug = new URL(request.url).searchParams.get("slug");
  const headers = { "cache-control": "no-store" };
  try {
    if (slug === null) {
      return Response.json(await listPosts(project), { headers });
    }
    const route = await articleRoute(project, slug);
    return Response.json(
      {
        ...(await readPost(project, slug)),
        preview:
          route === null
            ? null
            : new URL(route, frameOrigin.replace("{n}", String(PREVIEW_FRAME)))
                .href,
      },
      { headers },
    );
  } catch (error) {
    // A missing article is not found; one that cannot be read is a bad one.
    const message = (error as Error).message;
    const missing = message.startsWith("There is no article");
    return Response.json(
      { error: message },
      { status: missing ? 404 : 400, headers },
    );
  }
};

export const POST = (request: Request): Promise<Response> =>
  answer(request, (body) => {
    if (typeof body.title === "string" && body.slug === undefined) {
      // Dated by the person's own calendar day (their browser sends it),
      // else the server's day in UTC.
      const today =
        typeof body.today === "string" && /^\d{4}-\d\d-\d\d$/.test(body.today)
          ? body.today
          : new Date().toISOString().slice(0, 10);
      return newPost(project, body.title, today);
    }
    if (typeof body.post !== "object" || body.post === null) {
      throw new Error("post must be an article's fields.");
    }
    return savePost(
      project,
      String(body.slug ?? ""),
      body.post as Post,
      String(body.version ?? ""),
      userOf(request) ?? "",
    );
  });

export const DELETE = (request: Request): Promise<Response> =>
  answer(request, (body) =>
    deletePost(
      project,
      String(body.slug ?? ""),
      String(body.version ?? ""),
      userOf(request) ?? "",
    ),
  );
