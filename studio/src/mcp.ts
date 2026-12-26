/**
 * An MCP server over standard input and output: one JSON-RPC message per
 * line, as the protocol's stdio transport sends them. It offers tools and
 * nothing else, so it answers `initialize` (with the server's
 * `instructions`, when it has them), `ping`, `tools/list` and `tools/call`.
 * A tool answers with text, or with text, a file's version (a text of its
 * own) and images (MCP image content).
 * The same `answer` serves MCP over HTTP (mcp-http.ts).
 */
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { withSaves } from "./saves.ts";
import type { Tool, ToolInputSchema } from "./tools.ts";

/** Who the server is, and what it tells every client that connects. */
export interface ServerInfo {
  name: string;
  version: string;
  instructions?: string;
}

type Content =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/** The protocol versions this server speaks, newest first. */
export const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type Id = string | number;
export interface RpcMessage {
  jsonrpc?: string;
  id?: Id | null;
  method?: string;
  params?: Record<string, unknown>;
}

export const fail = (id: Id | null, code: number, message: string) => ({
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
    if (
      property.type === "string" &&
      property.enum &&
      !property.enum.includes(value as string)
    ) {
      return `"${name}" must be one of ${property.enum.map((each) => JSON.stringify(each)).join(", ")}`;
    }
  }
  return null;
}

/**
 * Run a tool. A save hook's failure (saves.ts) is added to the answer as a
 * warning: the file was written, and the agent should know its backup or
 * history may be missing.
 */
async function callTool(
  tools: readonly Tool[],
  params: Record<string, unknown> = {},
  user?: string,
): Promise<{ content: Content[]; isError: boolean }> {
  const text = (value: string, isError = false) => ({
    content: [{ type: "text" as const, text: value }] as Content[],
    isError,
  });
  const tool = tools.find((candidate) => candidate.name === params.name);
  if (!tool) return text(`There is no tool ${String(params.name)}.`, true);
  const input = params.arguments ?? {};
  const wrong = invalidToolInput(tool.inputSchema, input);
  if (wrong) return text(wrong, true);
  try {
    const { value: answer, warnings } = await withSaves(
      tool.name,
      user,
      async () => tool.run(input as Record<string, unknown>),
      // Its writes are kept while it runs, so the change it tells the
      // canvas can say where on the page it worked (changes.ts).
      () => undefined,
    );
    const said = warnings.map((warning) => `\n\nWarning: ${warning}`).join("");
    if (typeof answer === "string") return text(answer + said);
    return {
      content: [
        { type: "text", text: answer.text + said },
        ...(answer.version === undefined
          ? []
          : [{ type: "text" as const, text: `version: ${answer.version}` }]),
        ...answer.images.map((image) => ({
          type: "image" as const,
          data: image.data,
          mimeType: image.mimeType,
        })),
      ],
      isError: false,
    };
  } catch (error) {
    // The agent reads why, and can try something else.
    return text(error instanceof Error ? error.message : String(error), true);
  }
}

/** Answer one message. A notification has no answer. */
export async function answer(
  tools: readonly Tool[],
  message: RpcMessage,
  server: ServerInfo,
  user?: string,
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
        serverInfo: { name: server.name, version: server.version },
        ...(server.instructions ? { instructions: server.instructions } : {}),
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
      return result(await callTool(tools, message.params, user));
    default:
      return fail(message.id, -32601, `Unknown method ${message.method}.`);
  }
}

/**
 * Write one line and wait until it is handed to the operating system. A
 * reply with screenshots is larger than a pipe's buffer, and the CLI exits
 * when the input ends: without the wait, the end of the reply would be lost.
 */
const writeLine = (output: Writable, value: object): Promise<void> =>
  new Promise((done, failed) =>
    output.write(JSON.stringify(value) + "\n", (error) =>
      error ? failed(error) : done(),
    ),
  );

/** Serve until `input` ends. Messages are answered in the order they came. */
export async function serveMcp(
  tools: readonly Tool[],
  server: ServerInfo,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): Promise<void> {
  for await (const line of createInterface({ input })) {
    if (line.trim() === "") continue;
    let message: RpcMessage;
    try {
      message = JSON.parse(line);
    } catch {
      await writeLine(output, fail(null, -32700, "Not JSON."));
      continue;
    }
    const reply = await answer(tools, message, server);
    if (reply) await writeLine(output, reply);
  }
}
