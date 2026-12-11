/**
 * MCP over HTTP (`bascik-studio --mcp-http`): the same tools and
 * instructions as the stdio server (mcp.ts, `answer`), at `/mcp` on the
 * studio's own address, by the Streamable HTTP transport of the MCP
 * specification 2025-06-18 (also answering clients of 2025-03-26).
 *
 * What it does:
 * - POST one JSON-RPC message. A request is answered with its response as
 *   `application/json`; a client that accepts only `text/event-stream` gets
 *   the response as one SSE `message` event, and the stream ends. A
 *   notification or a response from the client is answered 202 with no body.
 * - An `MCP-Protocol-Version` header must name a version this server
 *   speaks (400 otherwise); a request without one is taken as 2025-03-26,
 *   as the specification says.
 *
 * What it does not (each answered with a stated message):
 * - Sessions: no `Mcp-Session-Id` is issued. Every tool reads the project
 *   from disk, so nothing is kept between requests to be lost.
 * - GET (a stream the server writes to by itself) and DELETE (ending a
 *   session): 405. The studio sends no requests or notifications of its own.
 * - Resumability (`Last-Event-ID`): nothing to resume, since every response
 *   is whole.
 * - Batches (a JSON array): 400; 2025-06-18 removed them.
 */
import {
  answer,
  fail,
  VERSIONS,
  type RpcMessage,
  type ServerInfo,
} from "./mcp.ts";
import type { Tool } from "./tools.ts";

/** The path MCP is served at on the studio's address. */
export const MCP_PATH = "/mcp";
/** The largest request body read: a tool's input is a page or a component. */
export const MAX_MCP_BODY = 4 * 1024 * 1024;

export interface HttpAnswer {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const json = (status: number, value: object): HttpAnswer => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(value),
});

/** An error said as JSON-RPC, so an MCP client shows the message. */
const rpcError = (status: number, code: number, message: string) =>
  json(status, fail(null, code, message));

/**
 * Answer one HTTP request to `/mcp`. The caller has already checked who
 * may call (gateway.ts: the address, the origin rule and the auth hook) and
 * read the body, at most MAX_MCP_BODY bytes.
 */
export async function answerMcpHttp(
  request: { method: string; headers: Headers; body: string },
  tools: readonly Tool[],
  server: ServerInfo,
  user?: string,
): Promise<HttpAnswer> {
  if (request.method !== "POST") {
    return {
      ...rpcError(
        405,
        -32000,
        `${request.method} is not served at ${MCP_PATH}: this server keeps no session and sends nothing by itself. POST one JSON-RPC message.`,
      ),
      headers: { "content-type": "application/json", allow: "POST" },
    };
  }
  const version = request.headers.get("mcp-protocol-version");
  if (version !== null && !VERSIONS.includes(version)) {
    return rpcError(
      400,
      -32000,
      `MCP-Protocol-Version ${version} is not spoken here. This server speaks ${VERSIONS.join(", ")}.`,
    );
  }
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json\b/i.test(type)) {
    return rpcError(415, -32000, "Send the message as application/json.");
  }
  let message: unknown;
  try {
    message = JSON.parse(request.body);
  } catch {
    return rpcError(400, -32700, "Not JSON.");
  }
  if (Array.isArray(message)) {
    return rpcError(
      400,
      -32600,
      "Batches are not supported (MCP 2025-06-18 removed them). Send one message per request.",
    );
  }
  if (typeof message !== "object" || message === null) {
    return rpcError(400, -32600, "A message is a JSON object.");
  }
  const reply = await answer(tools, message as RpcMessage, server, user);
  if (reply === null) return { status: 202, headers: {}, body: "" };
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  const takesJson =
    accept === "" ||
    accept.includes("application/json") ||
    accept.includes("*/*");
  if (takesJson) return json(200, reply);
  if (accept.includes("text/event-stream")) {
    return {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
      },
      body: `event: message\ndata: ${JSON.stringify(reply)}\n\n`,
    };
  }
  return rpcError(406, -32000, "Accept application/json or text/event-stream.");
}
