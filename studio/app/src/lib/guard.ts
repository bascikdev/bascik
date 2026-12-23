/**
 * The studio writes files, so a request that changes something must have
 * come through the studio's own address (src/gateway.ts), which checks the
 * address it was sent to, the auth hook and the write guard (the origin
 * rule, src/hosting.ts `decideWrite`). This dev server listens on
 * 127.0.0.1 at a port only the gateway uses; the gateway adds a token made
 * when the studio started, and a request without it is refused here.
 */
import { timingSafeEqual } from "node:crypto";
import { GATEWAY_HEADER, USER_HEADER } from "../../../src/gateway.ts";
import { withSaves } from "../../../src/saves.ts";
import { history, labelFor, type FileChange } from "../../../src/undo.ts";

const same = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function fromAnotherPage(request: Request): Response | null {
  const token = process.env.STUDIO_GATEWAY_TOKEN ?? "";
  const given = request.headers.get(GATEWAY_HEADER) ?? "";
  return token !== "" && same(given, token)
    ? null
    : Response.json(
        {
          error:
            "This request did not come through the studio's own address. Use the address bascik-studio printed.",
        },
        { status: 403 },
      );
}

/** Who the auth hook said made the request, as the gateway passed it on. */
export function userOf(request: Request): string | undefined {
  const user = request.headers.get(USER_HEADER);
  if (user === null) return undefined;
  try {
    return decodeURIComponent(user);
  } catch {
    return undefined;
  }
}

/**
 * Run a change and answer with what it returns, or with why it failed. A
 * save hook's failure (src/saves.ts) is added as `warnings`: the change was
 * made. The files it wrote are one step of Edit, Undo, which waits for a
 * change still in progress (src/undo.ts).
 */
export async function answer(
  request: Request,
  change: (body: Record<string, unknown>) => Promise<unknown>,
): Promise<Response> {
  const refused = fromAnotherPage(request);
  if (refused) return refused;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "The body is not JSON." }, { status: 400 });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return Response.json(
      { error: "The body is not an object." },
      { status: 400 },
    );
  }
  const tool = `${request.method} ${new URL(request.url).pathname}`;
  const fields = body as Record<string, unknown>;
  const label = labelFor(tool, fields);
  const run = (onWritten?: (file: FileChange) => void) =>
    withSaves(tool, userOf(request), () => change(fields), onWritten);
  try {
    const { value, warnings } = await (label === null
      ? run()
      : history.change(label, run));
    const result = (value ?? {}) as object;
    return Response.json(warnings.length ? { ...result, warnings } : result);
  } catch (error) {
    // Every refusal below this (a bad name, a missing frame, a size out of
    // range) is an Error whose message says what to change.
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
}
