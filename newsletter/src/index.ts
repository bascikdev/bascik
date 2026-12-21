/**
 * The Bascik newsletter service: a small API beside the docs site. The sign-up form and the confirm and
 * unsubscribe pages are pages of bascik.dev; this Worker stores the list in D1 and sends through Gmail.
 * README.md has the whole design and the runbook.
 */
import { type Env, log } from "./env.ts";
import { accessToken } from "./gmail.ts";
import {
  cancelIssue,
  deliverBatch,
  issueStatus,
  queueIssue,
  type Result,
  saveIssue,
  testIssue,
  validKey,
} from "./issues.ts";
import {
  confirm,
  listSubscribers,
  purge,
  type Reply,
  subscribe,
  unsubscribe,
} from "./subscribers.ts";
import { sameText } from "./tokens.ts";
import { secretWorks } from "./turnstile.ts";

/**
 * Sign-up bodies are an address and a Turnstile token (at most 2,048 characters), link bodies a token: anything
 * bigger is not ours. Issues are capped by saveIssue.
 */
const PUBLIC_BODY_LIMIT = 4096;
const ADMIN_BODY_LIMIT = 400_000;

const UNAVAILABLE: Reply = {
  status: 503,
  code: "unavailable",
  message: "The newsletter is not available right now. Please try again later.",
};

// Any site may call the public endpoints from a page: they take no cookies and answer the same to everyone,
// and previews of the docs live on other origins.
const json = (status: number, body: unknown): Response =>
  Response.json(body, {
    status,
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    },
  });

/** The body as text, or null once it passes the limit; reading stops there. */
async function readBody(
  request: Request,
  limit: number,
): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) return null;
  if (!request.body) return "";
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    bytes += chunk.byteLength;
    if (bytes > limit) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * What the sign-up limit counts per: the visitor's address, or for IPv6 its first four groups, because one
 * home or one server is handed that whole range.
 */
export function visitorKey(ip: string | null): string {
  if (!ip) return "local";
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const groups = head.split(":").filter(Boolean);
  const missing = 8 - groups.length - tail.split(":").filter(Boolean).length;
  return [...groups, ...Array(Math.max(missing, 0)).fill("0")]
    .slice(0, 4)
    .join(":");
}

async function publicRoute(
  request: Request,
  env: Env,
  path: string,
): Promise<Response> {
  const url = new URL(request.url);
  const body = await readBody(request, PUBLIC_BODY_LIMIT);
  if (body === null)
    return json(413, {
      ok: false,
      code: "too-large",
      message: "Request too large.",
    });
  // Forms and the pages' scripts both post form fields. A mail app's one-click unsubscribe posts
  // "List-Unsubscribe=One-Click" and carries the token in the URL.
  const fields = new URLSearchParams(body);
  const field = (name: string) =>
    fields.get(name) ?? url.searchParams.get(name) ?? "";

  let reply: Reply;
  if (path === "/subscribe")
    reply = await subscribe(
      env,
      {
        email: field("email"),
        trap: field("contact_note"),
        // The name Turnstile itself gives the field in a form; the form's script sends it under that name.
        check: field("cf-turnstile-response"),
      },
      {
        key: visitorKey(request.headers.get("cf-connecting-ip")),
        ip: request.headers.get("cf-connecting-ip"),
      },
    );
  else if (path === "/confirm") reply = await confirm(env, field("token"));
  else reply = await unsubscribe(env, field("token"));

  // A form posted without JavaScript gets a page of the site, not JSON.
  const wantsPage =
    path === "/subscribe" &&
    !request.headers.get("accept")?.includes("application/json");
  if (wantsPage)
    return Response.redirect(
      `${env.SITE_ORIGIN}/newsletter/${reply.status === 200 ? "check-inbox" : "problem"}`,
      303,
    );
  return json(reply.status, {
    ok: reply.status === 200,
    code: reply.code,
    message: reply.message,
  });
}

async function adminRoute(
  request: Request,
  env: Env,
  path: string,
): Promise<Response> {
  const sent = request.headers.get("authorization") ?? "";
  if (!env.ADMIN_TOKEN || !sameText(sent, `Bearer ${env.ADMIN_TOKEN}`))
    return json(401, { error: "unauthorized" });
  const done = (result: Result) => json(result.status, result.body);
  const { method } = request;

  if (path === "/admin/health" && method === "GET") {
    // Proves the three things this service depends on, without sending anything.
    // Asks Google afresh, so a token this instance still remembers cannot hide refused credentials.
    await env.DB.prepare("SELECT 1").first();
    await accessToken(env, true);
    // A missing or refused Turnstile secret refuses every sign-up, so the deploy's check must catch it. An
    // unreachable siteverify also refuses every sign-up, so it is not ready either; the answer names both causes.
    if (!(await secretWorks(env))) {
      log("health.turnstile-not-ready");
      return json(503, {
        error: "turnstile secret missing or refused, or siteverify unreachable",
      });
    }
    return json(200, { ok: true });
  }
  if (path === "/admin/subscribers" && method === "GET")
    return json(200, await listSubscribers(env));

  const match = /^\/admin\/issues\/([^/]+)(\/test|\/send|\/cancel)?$/.exec(
    path,
  );
  if (!match || !validKey(match[1])) return json(404, { error: "not found" });
  const [, key, action] = match;
  if (!action && method === "GET") return done(await issueStatus(env, key));
  if (action === "/send" && method === "POST")
    return done(await queueIssue(env, key));
  if (action === "/cancel" && method === "POST")
    return done(await cancelIssue(env, key));
  if (
    (!action && method === "PUT") ||
    (action === "/test" && method === "POST")
  ) {
    const body = await readBody(request, ADMIN_BODY_LIMIT);
    let input: unknown;
    try {
      input = JSON.parse(body ?? "");
    } catch {
      return json(400, { error: "the body must be JSON, under 400 KB" });
    }
    return done(
      action
        ? await testIssue(env, key, input)
        : await saveIssue(env, key, input),
    );
  }
  return json(405, { error: "method not allowed" });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    const isPublic = ["/subscribe", "/confirm", "/unsubscribe"].includes(path);
    try {
      if (isPublic && request.method === "POST")
        return await publicRoute(request, env, path);
      // A mail app that opens the unsubscribe address instead of posting to it gets the page with the button.
      // Nothing changes on a GET.
      const token = new URL(request.url).searchParams.get("token");
      if (path === "/unsubscribe" && request.method === "GET" && token)
        return Response.redirect(
          `${env.SITE_ORIGIN}/newsletter/unsubscribe#${encodeURIComponent(token)}`,
          303,
        );
      if (isPublic)
        return json(405, { ok: false, code: "method", message: "Use POST." });
      if (path.startsWith("/admin/"))
        return await adminRoute(request, env, path);
      // Says the host answers; it reads nothing and proves nothing else (GET /admin/health does that).
      if (path === "/") return json(200, { service: "bascik-newsletter" });
      return json(404, { error: "not found" });
    } catch (error) {
      // The database or a setting is down. The person is told plainly; the cause goes to the log by name only.
      log("request.failed", {
        path,
        error: error instanceof Error ? error.name : "unknown",
      });
      if (
        path === "/subscribe" &&
        !request.headers.get("accept")?.includes("application/json")
      )
        return Response.redirect(`${env.SITE_ORIGIN}/newsletter/problem`, 303);
      return json(
        503,
        isPublic
          ? { ok: false, code: UNAVAILABLE.code, message: UNAVAILABLE.message }
          : { error: "unavailable" },
      );
    }
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    // Each step stands alone: a failed purge must not hold back deliveries, and the next run retries both.
    for (const [name, step] of [
      ["purge", purge],
      ["deliver", deliverBatch],
    ] as const) {
      try {
        await step(env);
      } catch (error) {
        log("scheduled.failed", {
          step: name,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    }
  },
};
