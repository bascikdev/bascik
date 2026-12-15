// GET /api/canvas: the frames, the origin their pages are served from
// (`{n}` for the frame's number), the most frames the canvas holds, and the
// last change an agent made (which pages), for the canvas to show, and what
// Edit can undo and redo (src/undo.ts).
import { loadCanvas, MAX_FRAMES } from "../../../src/canvas.ts";
import { lastChange } from "../../../src/changes.ts";
import { routeOf } from "../../../src/project.ts";
import { history } from "../../../src/undo.ts";
import { frameOrigin, project } from "../lib/studio.ts";

export const GET = async (): Promise<Response> => {
  try {
    const frames = await loadCanvas(project);
    return Response.json(
      {
        frameOrigin,
        maxFrames: MAX_FRAMES,
        frames: frames.map((frame) => ({
          ...frame,
          route: routeOf(frame.page),
        })),
        changed: await lastChange(project),
        history: history.state(),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
};
