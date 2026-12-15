// GET /api/canvas: the frames, the origin their pages are served from
// (`{n}` for the frame's number), the most frames the canvas holds, and the
// last change an agent made (which pages), for the canvas to show, the
// last frame an agent asked to show (open_page), the site's stamp (for
// thumbnails and the navigator to read again), a template's frame's
// name (its page's heading), and what
// Edit can undo and redo (src/undo.ts).
import { frameRoute, loadCanvas, MAX_FRAMES } from "../../../src/canvas.ts";
import { lastChange, lastOpen } from "../../../src/changes.ts";
import { lastBuild, routeNames } from "../../../src/routes.ts";
import { siteStamp } from "../../../src/thumbs.ts";
import { history } from "../../../src/undo.ts";
import { frameOrigin, project } from "../lib/studio.ts";

export const GET = async (): Promise<Response> => {
  try {
    const frames = (await loadCanvas(project)).map((frame) => ({
      ...frame,
      route: frameRoute(frame),
    }));
    // A template's page is named by its heading, as the navigator names it.
    const names = await routeNames(
      project,
      frames.flatMap((frame) =>
        frame.page.includes("[") && !frame.route.includes("[")
          ? [frame.route]
          : [],
      ),
    );
    return Response.json(
      {
        frameOrigin,
        maxFrames: MAX_FRAMES,
        frames: frames.map((frame) => ({
          ...frame,
          name: frame.route ? names.get(frame.route) : undefined,
        })),
        changed: await lastChange(project),
        opened: await lastOpen(project),
        stamp: await siteStamp(project),
        // The build the navigator lists pages from: it reads again when
        // this changes (the dev server writes its pages one by one).
        built: await (async () => {
          const build = await lastBuild(project);
          return build
            ? `${build.folder}|${build.at}|${build.urls.length}`
            : "";
        })(),
        history: history.state(),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
};
