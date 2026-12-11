/**
 * An MCP server over standard input and output: one JSON-RPC message per
 * line, as the protocol's stdio transport sends them. It offers tools and
 * nothing else, so it answers `initialize`, `ping`, `tools/list` and
 * `tools/call`.
 */
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { Tool, ToolInputSchema } from "./tools.ts";

/** The protocol versions this server speaks, newest first. */
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type Id = string | number;
interface RpcMessage {
  jsonrpc?: string;
  id?: Id | null;
  method?: string;
  params?: Record<string, unknown>;
}

const fail = (id: Id | null, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

/**
 * Check a tool input an agent wrote against the tool's schema. Returns what
 * is wrong, or null. Agent output is untrusted: a tool never runs on input
 * that fails this.
 */
export function invalidToolInput(
  schema: ToolInputSchema,
  input: unknown,
): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return "input must be an object";
  }
  const values = input as Record<string, unknown>;
  for (const name of schema.required ?? []) {
    if (values[name] === undefined) return `missing "${name}"`;
  }
  for (const [name, value] of Object.entries(values)) {
    const property = schema.properties[name];
    if (!property) return `unknown property "${name}"`;
    const ok =
      property.type === "integer"
        ? Number.isInteger(value)
        : typeof value === property.type;
    if (!ok) return `"${name}" must be a ${property.type}`;
  }
  return null;
}

async function callTool(
  tools: readonly Tool[],
  params: Record<string, unknown> = {},
): Promise<{ content: { type: "text"; text: string }[]; isError: boolean }> {
  const text = (value: string, isError = false) => ({
    content: [{ type: "text" as const, text: value }],
    isError,
  });
  const tool = tools.find((candidate) => candidate.name === params.name);
  if (!tool) return text(`There is no tool ${String(params.name)}.`, true);
  const input = params.arguments ?? {};
  const wrong = invalidToolInput(tool.inputSchema, input);
  if (wrong) return text(wrong, true);
  try {
    return text(await tool.run(input as Record<string, unknown>));
  } catch (error) {
    // The agent reads why, and can try something else.
    return text(error instanceof Error ? error.message : String(error), true);
  }
}

/** Answer one message. A notification has no answer. */
export async function answer(
  tools: readonly Tool[],
  message: RpcMessage,
  server: { name: string; version: string },
): Promise<object | null> {
  if (message.id === undefined || message.id === null) return null;
  const result = (value: object) => ({
    jsonrpc: "2.0",
    id: message.id,
    result: value,
  });
  switch (message.method) {
    case "initialize": {
      const asked = message.params?.protocolVersion;
      return result({
        protocolVersion: VERSIONS.includes(asked as string)
          ? asked
          : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: server,
      });
    }
    case "ping":
      return result({});
    case "tools/list":
      return result({
        tools: tools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      });
    case "tools/call":
      return result(await callTool(tools, message.params));
    default:
      return fail(message.id, -32601, `Unknown method ${message.method}.`);
  }
}

/** Serve until `input` ends. Messages are answered in the order they came. */
export async function serveMcp(
  tools: readonly Tool[],
  server: { name: string; version: string },
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): Promise<void> {
  for await (const line of createInterface({ input })) {
    if (line.trim() === "") continue;
    let message: RpcMessage;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(JSON.stringify(fail(null, -32700, "Not JSON.")) + "\n");
      continue;
    }
    const reply = await answer(tools, message, server);
    if (reply) output.write(JSON.stringify(reply) + "\n");
  }
}
