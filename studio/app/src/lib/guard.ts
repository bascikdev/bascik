/**
 * The studio writes files, so a request that changes something must come
 * from the studio's own page. Another site open in the same browser, and
 * another server on this computer, are both refused: `Sec-Fetch-Site` has to
 * say `same-origin`, or, from a browser that does not send it, `Origin` has
 * to name this address. A request with neither is not a browser's.
 */
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function fromAnotherPage(request: Request): Response | null {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  // The studio is opened at this computer's own name. A request addressed
  // to any other name is a site that pointed its name at this computer, for
  // which the browser's "same-origin" would mean that site.
  const allowed =
    LOCAL.has(url.hostname) &&
    (site !== null
      ? site.trim().toLowerCase() === "same-origin"
      : origin === null || origin === url.origin);
  return allowed
    ? null
    : Response.json(
        { error: "This request did not come from the studio." },
        { status: 403 },
      );
}

/** Run a change and answer with what it returns, or with why it failed. */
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
  try {
    return Response.json((await change(body as Record<string, unknown>)) ?? {});
  } catch (error) {
    // Every refusal below this (a bad name, a missing frame, a size out of
    // range) is an Error whose message says what to change.
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
}
