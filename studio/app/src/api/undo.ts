// POST /api/undo: Edit, Undo and Redo. The body is `{ "action": "undo" }`
// or `{ "action": "redo" }`; the answer is what was taken back or made
// again (`label`) and what Edit offers next (`history`). src/undo.ts
// states the rules, among them that a file changed since is never
// overwritten.
import { saved, withSaves } from "../../../src/saves.ts";
import { history } from "../../../src/undo.ts";
import { fromAnotherPage, userOf } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const POST = async (request: Request): Promise<Response> => {
  const refused = fromAnotherPage(request);
  if (refused) return refused;
  let action: unknown;
  try {
    action = ((await request.json()) as { action?: unknown }).action;
  } catch {
    return Response.json({ error: "The body is not JSON." }, { status: 400 });
  }
  if (action !== "undo" && action !== "redo") {
    return Response.json(
      { error: 'action must be "undo" or "redo".' },
      { status: 400 },
    );
  }
  try {
    // Through the save hook, as every other write of the studio's.
    const { value: label, warnings } = await withSaves(
      `POST /api/undo (${action})`,
      userOf(request),
      () =>
        action === "undo"
          ? history.undo(project.root, saved)
          : history.redo(project.root, saved),
    );
    return Response.json({
      label,
      history: history.state(),
      ...(warnings.length ? { warnings } : {}),
    });
  } catch (error) {
    return Response.json(
      { error: (error as Error).message, history: history.state() },
      { status: 409 },
    );
  }
};
