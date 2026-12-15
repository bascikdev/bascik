import { expect, test } from "vitest";
import { answerMcpHttp } from "./mcp-http.ts";
import { testProject } from "./test-project.ts";
import { STUDIO_INSTRUCTIONS, studioTools, type Tool } from "./tools.ts";

const SERVER = {
  name: "bascik-studio",
  version: "0.0.0",
  instructions: STUDIO_INSTRUCTIONS,
};

const post = (
  body: unknown,
  headers: Record<string, string> = {},
  method = "POST",
) => ({
  method,
  headers: new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...headers,
  }),
  body: typeof body === "string" ? body : JSON.stringify(body),
});

const tools = () =>
  studioTools(testProject({ "src/pages/index.html": "<h1>Home</h1>" }));

test("initialize, the tool list and a tool call answer as over stdio, with the same instructions", async () => {
  const list = tools();
  const init = await answerMcpHttp(
    post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" },
    }),
    list,
    SERVER,
  );
  expect(init.status).toBe(200);
  expect(init.headers["content-type"]).toBe("application/json");
  const result = JSON.parse(init.body).result;
  expect(result.protocolVersion).toBe("2025-06-18");
  expect(result.instructions).toBe(STUDIO_INSTRUCTIONS);
  const listed = await answerMcpHttp(
    post(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        "mcp-protocol-version": "2025-06-18",
      },
    ),
    list,
    SERVER,
  );
  expect(JSON.parse(listed.body).result.tools).toHaveLength(list.length);
  expect(list.length).toBeGreaterThanOrEqual(24);
  const read = await answerMcpHttp(
    post({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "read_page", arguments: { page: "index.html" } },
    }),
    list,
    SERVER,
  );
  expect(JSON.parse(read.body).result.content[0].text).toContain(
    "<h1>Home</h1>",
  );
});

test("a notification is answered 202 with no body", async () => {
  const answer = await answerMcpHttp(
    post({ jsonrpc: "2.0", method: "notifications/initialized" }),
    tools(),
    SERVER,
  );
  expect(answer).toEqual({ status: 202, headers: {}, body: "" });
});

test("a client that accepts only an event stream gets one message event", async () => {
  const answer = await answerMcpHttp(
    post(
      { jsonrpc: "2.0", id: 7, method: "ping" },
      { accept: "text/event-stream" },
    ),
    tools(),
    SERVER,
  );
  expect(answer.status).toBe(200);
  expect(answer.headers["content-type"]).toBe("text/event-stream");
  expect(answer.body).toBe(
    `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 7, result: {} })}\n\n`,
  );
});

test("a tool answering with images gets them over HTTP too", async () => {
  const shot: Tool = {
    name: "shot",
    description: "A screenshot.",
    inputSchema: { type: "object", properties: {} },
    run: () => ({
      text: "{}",
      images: [{ data: "iVBORw0KGgo=", mimeType: "image/png" }],
    }),
  };
  const answer = await answerMcpHttp(
    post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "shot", arguments: {} },
    }),
    [shot],
    SERVER,
  );
  expect(JSON.parse(answer.body).result.content[1]).toEqual({
    type: "image",
    data: "iVBORw0KGgo=",
    mimeType: "image/png",
  });
});

test.each([
  ["GET", post("", {}, "GET"), 405, /POST one JSON-RPC message/],
  ["DELETE", post("", {}, "DELETE"), 405, /keeps no session/],
  [
    "an unknown protocol version",
    post(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      {
        "mcp-protocol-version": "1999-01-01",
      },
    ),
    400,
    /1999-01-01 is not spoken here/,
  ],
  [
    "another content type",
    post("x", { "content-type": "text/plain" }),
    415,
    /application\/json/,
  ],
  ["not JSON", post("{"), 400, /Not JSON/],
  [
    "a batch",
    post([{ jsonrpc: "2.0", id: 1, method: "ping" }]),
    400,
    /Batches are not supported/,
  ],
  ["not an object", post("3"), 400, /a JSON object/],
  [
    "an Accept with neither type",
    post({ jsonrpc: "2.0", id: 1, method: "ping" }, { accept: "text/html" }),
    406,
    /Accept application\/json or text\/event-stream/,
  ],
] as const)(
  "%s is refused with a stated message",
  async (_, request, status, message) => {
    const answer = await answerMcpHttp(request, tools(), SERVER);
    expect(answer.status).toBe(status);
    expect(JSON.parse(answer.body).error.message).toMatch(message);
  },
);
