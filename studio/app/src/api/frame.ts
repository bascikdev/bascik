// /api/frame: POST moves or resizes a frame, PUT adds one for a page, and
// DELETE takes one off the canvas.
import { addFrame, placeFrame, removeFrame } from "../../../src/canvas.ts";
import { answer } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

const integers = (body: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(
    keys
      .filter((key) => body[key] !== undefined)
      .map((key) => [key, body[key]]),
  ) as Record<string, number>;

export const POST = (request: Request): Promise<Response> =>
  answer(request, (body) =>
    placeFrame(
      project,
      String(body.id),
      integers(body, ["x", "y", "width", "height"]),
    ),
  );

export const PUT = (request: Request): Promise<Response> =>
  answer(request, (body) =>
    addFrame(
      project,
      String(body.page),
      integers(body, ["width", "height"]),
      typeof body.route === "string" ? body.route : undefined,
    ),
  );

export const DELETE = (request: Request): Promise<Response> =>
  answer(request, (body) => removeFrame(project, String(body.id)));
