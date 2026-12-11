// GET /api/agent: the command that serves this project to an agent over
// MCP, for the canvas's "Connect your agent" help.
import { mcpCommand } from "../lib/studio.ts";

export const GET = (): Response =>
  Response.json(
    { mcp: mcpCommand },
    { headers: { "cache-control": "no-store" } },
  );
