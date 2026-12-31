import { PassThrough } from "node:stream";
import { expect, test } from "vitest";
import { answer, invalidToolInput, serveMcp } from "./mcp.ts";
import { readPage } from "./project.ts";
import { textHash } from "./source.ts";
import { testProject } from "./test-project.ts";
import { STUDIO_INSTRUCTIONS, studioTools, type Tool } from "./tools.ts";

/** Send the lines, end the input, and return what the server wrote. */
async function talk(lines: (object | string)[], files = {}) {
  const project = testProject({
    "src/pages/index.html": "<h1>Home</h1>",
    ...files,
  });
  const input = new PassThrough();
  const output = new PassThrough();
  const written: string[] = [];
  output.on("data", (chunk: Buffer) => written.push(chunk.toString()));
  const done = serveMcp(
    studioTools(project),
    {
      name: "bascik-studio",
      version: "0.0.0",
      instructions: STUDIO_INSTRUCTIONS,
    },
    input,
    output,
  );
  for (const line of lines) {
    input.write(
      (typeof line === "string" ? line : JSON.stringify(line)) + "\n",
    );
  }
  input.end();
  await done;
  const replies = written
    .join("")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return { project, replies };
}

const call = (id: number, name: string, args: object) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

test("a client connects, lists the tools and writes a page", async () => {
  const { project, replies } = await talk([
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    call(3, "write_page", { page: "books.html", html: "<h1>Books</h1>" }),
    { jsonrpc: "2.0", id: 4, method: "ping" },
  ]);
  // The notification has no reply.
  expect(replies.map((reply) => reply.id)).toEqual([1, 2, 3, 4]);
  expect(replies[0].result).toMatchObject({
    protocolVersion: "2025-03-26",
    capabilities: { tools: {} },
    serverInfo: { name: "bascik-studio" },
  });
  const names = replies[1].result.tools.map(
    (tool: { name: string }) => tool.name,
  );
  expect(names).toContain("list_frames");
  expect(replies[1].result.tools[0].inputSchema.type).toBe("object");
  expect(replies[2].result).toEqual({
    content: [
      {
        type: "text",
        text: expect.stringMatching(
          /^Created books\.html, served at \/books, in frame f\d+\./,
        ),
      },
      { type: "text", text: `version: ${textHash("<h1>Books</h1>")}` },
    ],
    isError: false,
  });
  expect(await readPage(project, "books.html")).toBe("<h1>Books</h1>");
});

test("a version the server does not speak gets its newest", async () => {
  const { replies } = await talk([
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    },
  ]);
  expect(replies[0].result.protocolVersion).toBe("2025-06-18");
});

test("what goes wrong is answered, and the server goes on", async () => {
  const { replies } = await talk([
    "this is not json",
    { jsonrpc: "2.0", id: 1, method: "resources/list" },
    call(2, "no_such_tool", {}),
    call(3, "read_page", { page: 7 }),
    call(4, "read_page", {}),
    call(5, "read_page", { page: "../secret.html" }),
    call(6, "read_page", { page: "index.html" }),
  ]);
  expect(replies[0].error.code).toBe(-32700);
  expect(replies[1].error.code).toBe(-32601);
  for (const reply of replies.slice(2, 6)) {
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).not.toBe("");
  }
  expect(replies[5].result.content[0].text).toMatch(/not a page name/);
  expect(replies[6].result).toEqual({
    // The page's text by itself, then the version that write_page takes.
    content: [
      { type: "text", text: "<h1>Home</h1>" },
      { type: "text", text: `version: ${textHash("<h1>Home</h1>")}` },
    ],
    isError: false,
  });
});

test("a tool's input is checked against its schema before it runs", () => {
  const schema = {
    type: "object" as const,
    properties: {
      page: { type: "string" as const },
      width: { type: "integer" as const },
    },
    required: ["page"],
  };
  expect(invalidToolInput(schema, { page: "a.html", width: 375 })).toBeNull();
  expect(invalidToolInput(schema, [])).toBe("input must be an object");
  expect(invalidToolInput(schema, null)).toBe("input must be an object");
  expect(invalidToolInput(schema, {})).toBe('missing "page"');
  expect(invalidToolInput(schema, { page: "a", x: 1 })).toBe(
    'unknown property "x"',
  );
  expect(invalidToolInput(schema, { page: 1 })).toBe('"page" must be a string');
  expect(invalidToolInput(schema, { page: "a", width: 1.5 })).toBe(
    '"width" must be a integer',
  );
});

test("initialize carries the studio's working rules for every connected agent", async () => {
  const { replies } = await talk([
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" },
    },
  ]);
  const { instructions, serverInfo } = replies[0].result;
  expect(instructions).toBe(STUDIO_INSTRUCTIONS);
  // Not part of who the server is.
  expect(serverInfo).toEqual({ name: "bascik-studio", version: "0.0.0" });
  // Short enough to be read: 250 words at most (tools.ts).
  expect(instructions.split(/\s+/).length).toBeLessThanOrEqual(250);
  for (const rule of [
    "list_components",
    "list_tokens",
    "style attribute",
    "360px",
    "it must hold from 360 up to very wide screens: cap content, keep backgrounds full width",
    "review_page",
    "fix every finding at its source",
    "fix the component (every page using it improves) and say which pages change",
    "Never hide a finding with a one-page variant",
    "Only for a finding outside the project (shared with other sites): say what is wrong and ask first",
    "For a look of the whole site, first set_tokens",
    "one item's own color too",
    "var(--name)",
    "screenshots",
    "design guidance or design skills",
    "header, footer and head components",
  ]) {
    expect(instructions).toContain(rule);
  }
  // No command to install another repository's skills reaches an agent.
  expect(instructions).not.toContain("skills add");
});

test("a server without instructions sends none", async () => {
  const reply = (await answer(
    [],
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { name: "x", version: "1" },
  )) as { result: Record<string, unknown> };
  expect(reply.result).not.toHaveProperty("instructions");
});

test("a tool that answers with images gets text and image content", async () => {
  const tool: Tool = {
    name: "shot",
    description: "A screenshot.",
    inputSchema: { type: "object", properties: {} },
    run: () => ({
      text: "{}",
      images: [{ data: "iVBORw0KGgo=", mimeType: "image/png" }],
    }),
  };
  const reply = (await answer(
    [tool],
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "shot", arguments: {} },
    },
    { name: "x", version: "1" },
  )) as { result: unknown };
  expect(reply.result).toEqual({
    content: [
      { type: "text", text: "{}" },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ],
    isError: false,
  });
});

test("review_page is offered, and a review without the canvas running says to start it", async () => {
  const { replies } = await talk([
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    call(2, "review_page", { page: "index.html" }),
  ]);
  expect(
    replies[0].result.tools.map((tool: { name: string }) => tool.name),
  ).toContain("review_page");
  expect(replies[1].result).toEqual({
    content: [
      {
        type: "text",
        text: "The studio's canvas is not running for this project. Start it with bascik-studio, then try again.",
      },
    ],
    isError: true,
  });
});
