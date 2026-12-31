/**
 * The studio's front door. Two listeners, on the addresses people and
 * agents use:
 *
 * - the studio's port (`--port`, 4800): the canvas and its API, passed to
 *   the studio's own dev server, and, with `--mcp-http`, MCP at `/mcp`;
 * - the frames' port (`--project-port`, 4801): the project's pages, passed
 *   to the project's own dev server.
 *
 * Both dev servers listen on 127.0.0.1 at ports of their own that only this
 * process uses. For every request, in this order:
 *
 * 1. The address it was sent to must be one this listener answers
 *    (hosting.ts, `addressed`): the public URL or a frame origin, or this
 *    computer's own names on this port. Anything else is 403: a site that
 *    pointed its name at this computer (DNS rebinding) is not the studio.
 * 2. The auth hook, when there is one (`--auth`), is asked (`runAuth`).
 *    It answering no, failing, or answering nonsense is a refusal: it
 *    never falls open.
 * 3. On the studio's port, a change must pass the write guard
 *    (hosting.ts, `decideWrite`).
 * 4. The request is passed on. The studio's dev server is told it came
 *    through here (a token made at start, which its API checks) and who the
 *    auth hook said the user is. Headers of those names that came from
 *    outside are dropped first. Bascik's dev server refuses a change whose
 *    Origin is not a local name, so an Origin already judged here (any, on
 *    the studio's port; the frame's own, on the frames' port) is passed on
 *    as the dev server's own address. Another Origin on the frames' port is
 *    passed on as it came, for the project's dev server to judge.
 */
import { randomBytes } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { addressed, decideWrite, type Hosting } from "./hosting.ts";
import type { ServerInfo } from "./mcp.ts";
import { answerMcpHttp, MAX_MCP_BODY, MCP_PATH } from "./mcp-http.ts";
import type { Tool } from "./tools.ts";

/** The headers the gateway sets for the studio's dev server, and no one else. */
export const GATEWAY_HEADER = "x-bascik-studio-gateway";
export const USER_HEADER = "x-bascik-studio-user";

/** A secret per start, so the studio's API knows a request came through here. */
export const gatewayToken = (): string => randomBytes(24).toString("hex");

export type AuthHook = (request: Request) => unknown;
export type AuthResult =
  { ok: true; user?: string } | { ok: false; status: number; message: string };

/** How long a request waits for the auth hook before it is refused. */
export const AUTH_HOOK_MS = 5_000;

/** The auth hook's answer, checked. Anything else refuses (500). */
export function checkAuthResult(value: unknown): AuthResult {
  const result = value as Record<string, unknown> | null;
  if (typeof result === "object" && result !== null) {
    if (
      result.ok === true &&
      (result.user === undefined || typeof result.user === "string")
    ) {
      return result.user === undefined
        ? { ok: true }
        : { ok: true, user: result.user };
    }
    if (
      result.ok === false &&
      Number.isInteger(result.status) &&
      (result.status as number) >= 400 &&
      (result.status as number) <= 599 &&
      typeof result.message === "string"
    ) {
      return {
        ok: false,
        status: result.status as number,
        message: result.message,
      };
    }
  }
  return {
    ok: false,
    status: 500,
    message:
      "The auth hook answered something other than { ok: true, user? } or { ok: false, status, message } (status 400 to 599), so the request was refused.",
  };
}

/**
 * Ask the auth hook about a request. A hook that throws, rejects or takes
 * longer than AUTH_HOOK_MS refuses the request with 500 and says why.
 */
export async function runAuth(
  hook: AuthHook,
  request: Request,
  timeoutMs = AUTH_HOOK_MS,
): Promise<AuthResult> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([
      Promise.resolve().then(() => hook(request)),
      new Promise((_, failed) => {
        timer = setTimeout(
          () => failed(new Error(`it did not answer within ${timeoutMs} ms`)),
          timeoutMs,
        );
      }),
    ]);
    return checkAuthResult(value);
  } catch (error) {
    return {
      ok: false,
      status: 500,
      message: `The auth hook failed (${error instanceof Error ? error.message : String(error)}), so the request was refused.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Headers that belong to one connection, never passed on. */
const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The request's headers as passed on: no hop-by-hop, none of ours, no forwarding. */
function passedOn(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (
      HOP.has(name) ||
      name.startsWith("x-bascik-studio-") ||
      name.startsWith("x-forwarded-") ||
      name === "forwarded"
    ) {
      continue;
    }
    out[name] = value;
  }
  return out;
}

const toHeaders = (headers: IncomingHttpHeaders): Headers => {
  const out = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    for (const each of Array.isArray(value) ? value : [value]) {
      out.append(name, each);
    }
  }
  return out;
};

/** A refusal: JSON under /api and /mcp (what their clients read), text elsewhere. */
function refuse(
  request: IncomingMessage,
  response: ServerResponse,
  status: number,
  message: string,
): void {
  const path = (request.url ?? "/").split("?")[0];
  const asJson = path.startsWith("/api/") || path === MCP_PATH;
  response.writeHead(status, {
    "content-type": asJson ? "application/json" : "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(asJson ? JSON.stringify({ error: message }) : message + "\n");
}

/** Pass a request to a dev server on 127.0.0.1 and its answer back, streamed. */
function forward(
  request: IncomingMessage,
  response: ServerResponse,
  port: number,
  extra: Record<string, string>,
): void {
  const upstream = httpRequest(
    {
      host: "127.0.0.1",
      port,
      method: request.method,
      path: request.url,
      headers: {
        ...passedOn(request.headers),
        host: `127.0.0.1:${port}`,
        ...extra,
      },
    },
    (answer) => {
      const headers: IncomingHttpHeaders = {};
      for (const [name, value] of Object.entries(answer.headers)) {
        if (!HOP.has(name)) headers[name] = value;
      }
      response.writeHead(answer.statusCode ?? 502, headers);
      // A live-reload stream is passed on as it comes.
      response.flushHeaders();
      answer.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (response.headersSent) response.destroy();
    else
      refuse(
        request,
        response,
        502,
        "The studio's own server is not answering. It may still be starting; try again in a moment.",
      );
  });
  // The person closed the page: stop the stream behind it too.
  response.on("close", () => upstream.destroy());
  request.pipe(upstream);
}

/** Read a request's body, at most `max` bytes; null when it is larger. */
async function readBody(
  request: IncomingMessage,
  max: number,
): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > max) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface GatewayOptions {
  hosting: Hosting;
  /** The ports of the studio's and the project's dev servers on 127.0.0.1. */
  studioPort: number;
  projectPort: number;
  token: string;
  auth: AuthHook | null;
  mcp: { tools: readonly Tool[]; server: ServerInfo } | null;
}

/** Answer one request on one listener. */
async function handle(
  listener: "studio" | "frames",
  options: GatewayOptions,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const { hosting } = options;
  const headers = toHeaders(request.headers);
  const origin = addressed(hosting, listener, headers);
  if (origin === null) {
    refuse(
      request,
      response,
      403,
      listener === "studio"
        ? `This studio answers at ${hosting.publicUrl} (and this computer's own names on port ${hosting.port}), not at the address this request was sent to. Set --public-url to the address people use.`
        : `This address is not one of the studio's frame origins (${hosting.frameOrigin}). Set --frame-origin to the address frames are reached at.`,
    );
    return;
  }
  let user: string | undefined;
  if (options.auth) {
    const result = await runAuth(
      options.auth,
      new Request(new URL(request.url ?? "/", origin), {
        method: request.method,
        headers,
      }),
    );
    if (!result.ok) {
      refuse(request, response, result.status, result.message);
      return;
    }
    user = result.user;
  }
  const sentFrom = headers.get("origin");
  if (listener === "frames") {
    forward(
      request,
      response,
      options.projectPort,
      sentFrom === origin
        ? { origin: `http://127.0.0.1:${options.projectPort}` }
        : {},
    );
    return;
  }
  const decision = decideWrite(hosting, {
    method: request.method ?? "GET",
    origin: sentFrom,
    secFetchSite: headers.get("sec-fetch-site"),
    addressedTo: origin,
    authenticated: options.auth !== null,
  });
  if (!decision.ok) {
    refuse(request, response, decision.status, decision.message);
    return;
  }
  const path = (request.url ?? "/").split("?")[0];
  if (options.mcp && path === MCP_PATH) {
    const body = await readBody(request, MAX_MCP_BODY);
    if (body === null) {
      refuse(
        request,
        response,
        413,
        `A message is at most ${MAX_MCP_BODY} bytes.`,
      );
      return;
    }
    const answer = await answerMcpHttp(
      { method: request.method ?? "GET", headers, body },
      options.mcp.tools,
      options.mcp.server,
      user,
    );
    response.writeHead(answer.status, answer.headers);
    response.end(answer.body);
    return;
  }
  forward(request, response, options.studioPort, {
    ...(sentFrom !== null
      ? { origin: `http://127.0.0.1:${options.studioPort}` }
      : {}),
    [GATEWAY_HEADER]: options.token,
    ...(user !== undefined ? { [USER_HEADER]: encodeURIComponent(user) } : {}),
  });
}

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

/**
 * Listen on a port: on both loopback addresses for `localhost` (as Bascik's
 * dev server does), on the one given otherwise. A computer without IPv6
 * still listens on 127.0.0.1.
 */
async function listen(
  handler: Handler,
  host: string,
  port: number,
): Promise<Server[]> {
  const addresses = host === "localhost" ? ["127.0.0.1", "::1"] : [host];
  const servers: Server[] = [];
  for (const [index, address] of addresses.entries()) {
    const server = createServer(handler);
    try {
      await new Promise<void>((done, failed) => {
        server.once("error", failed);
        server.listen(port, address, () => done());
      });
      servers.push(server);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (index > 0 && code !== "EADDRINUSE") continue;
      for (const each of servers) each.close();
      throw new Error(
        code === "EADDRINUSE"
          ? `Port ${port} is in use. Stop what is using it, or pass --port and --project-port.`
          : `The studio could not listen on ${address}:${port} (${(error as Error).message}).`,
      );
    }
  }
  return servers;
}

/** Start both listeners. `close` stops them. */
export async function startGateway(
  options: GatewayOptions,
): Promise<{ close: () => void }> {
  const answer =
    (listener: "studio" | "frames"): Handler =>
    (request, response) => {
      handle(listener, options, request, response).catch((error: Error) => {
        if (response.headersSent) response.destroy();
        else
          refuse(request, response, 500, `The studio failed: ${error.message}`);
      });
    };
  const servers = await listen(
    answer("studio"),
    options.hosting.host,
    options.hosting.port,
  );
  try {
    servers.push(
      ...(await listen(
        answer("frames"),
        options.hosting.host,
        options.hosting.projectPort,
      )),
    );
  } catch (error) {
    for (const server of servers) server.close();
    throw error;
  }
  return {
    close: () => {
      for (const server of servers) {
        server.close();
        server.closeAllConnections();
      }
    },
  };
}
