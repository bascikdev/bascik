// GET /api/canvas: the frames, where the project's pages are served, and
// the last change an agent made (which pages), for the canvas to show.
import { loadCanvas } from "../../../src/canvas.ts";
import { lastChange } from "../../../src/changes.ts";
import { routeOf } from "../../../src/project.ts";
import { project, projectUrl } from "../lib/studio.ts";

export const GET = async (): Promise<Response> => {
  try {
    const frames = await loadCanvas(project);
    return Response.json(
      {
        projectUrl,
        frames: frames.map((frame) => ({
          ...frame,
          route: routeOf(frame.page),
        })),
        changed: await lastChange(project),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
};
