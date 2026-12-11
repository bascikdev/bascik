// An auth hook for `bascik-studio --auth`: one shared token, from the
// STUDIO_TOKEN environment variable, sent as `Authorization: Bearer <token>`
// (an agent over MCP, a script) or as the cookie `studio_token` (a browser,
// which sends no Authorization header to a page or a frame).
const token = process.env.STUDIO_TOKEN;

export default function auth(request: Request) {
  if (!token)
    return { ok: false, status: 500, message: "STUDIO_TOKEN is not set." };
  const cookies = (request.headers.get("cookie") ?? "").split(/;\s*/);
  const bearer = request.headers.get("authorization") === `Bearer ${token}`;
  if (bearer || cookies.includes(`studio_token=${token}`))
    return { ok: true, user: "token" };
  return {
    ok: false,
    status: 401,
    message: "Send Authorization: Bearer <token>, or the studio_token cookie.",
  };
}
