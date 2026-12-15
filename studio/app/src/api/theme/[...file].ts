// /api/theme/<path>: the studio's own look (src/theme.ts states the rules).
// theme.json is the brand the interface draws (name, label, logo), with or
// without a theme; theme.css is empty with none, so the page's link to it
// always loads; icon.svg is always a square icon (src/theme.ts states which),
// so the page's icon link never fails; every other path is a file of the
// theme's folder.
import { brandOf, STUDIO_ICON, themeFile } from "../../../../src/theme.ts";
import { theme } from "../../lib/studio.ts";

const NOT_FOUND = () =>
  new Response("Not found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

export const GET = (
  _request: Request,
  context: { params: Record<string, string | string[]> },
): Response => {
  const path = (context.params.file as string[]).join("/");
  if (path === "theme.json") {
    return Response.json(brandOf(theme), {
      headers: { "cache-control": "no-store" },
    });
  }
  if (path === "icon.svg" && !(theme && themeFile(theme, "icon.svg"))) {
    return new Response(null, {
      status: 302,
      headers: {
        location: theme?.hasLogo ? "/api/theme/logo.svg" : STUDIO_ICON,
        "cache-control": "no-cache",
      },
    });
  }
  if (theme === null) {
    return path === "theme.css"
      ? new Response("", {
          headers: { "content-type": "text/css; charset=utf-8" },
        })
      : NOT_FOUND();
  }
  const file = themeFile(theme, path);
  if (!file) return NOT_FOUND();
  return new Response(new Uint8Array(file.bytes), {
    headers: { "content-type": file.type, "cache-control": "no-cache" },
  });
};
