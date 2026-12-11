// GET /api/agent: how an agent reaches this project, for the canvas's
// "Connect your agent" help: the command that serves it over MCP on
// standard input and output, and the MCP over HTTP address when the studio
// serves one (--mcp-http), else null.
import { mcpCommand, mcpUrl } from "../lib/studio.ts";

export const GET = (): Response =>
  Response.json(
    { mcp: mcpCommand, mcpUrl: mcpUrl || null },
    { headers: { "cache-control": "no-store" } },
  );
