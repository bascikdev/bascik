#!/usr/bin/env node
/**
 * node trials/logged-mcp.ts <project> <log.jsonl> [--no-instructions]
 *
 * The studio's MCP server, exactly as `bascik-studio mcp <project>` serves
 * it (the same tools, the same instructions), with one addition for trials:
 * every tool call is appended to `log.jsonl` as one line (time, tool, input
 * cut to 2000 characters, whether it failed and the error's message, how
 * long it took, how long the answer was). The builder agent talks to this
 * process; the runner reads the log after each turn. With --no-instructions
 * it sends none, as for a client that does not pass them to its model.
 */
import { appendFileSync } from "node:fs";
import { serveMcp } from "../src/mcp.ts";
import { configuredComponentRoots, openProject } from "../src/project.ts";
import { STUDIO_INSTRUCTIONS, studioTools, type Tool } from "../src/tools.ts";

/** One line of the log. */
export interface CallRecord {
  at: string;
  tool: string;
  input: string;
  ok: boolean;
  error: string | null;
  ms: number;
  answerChars: number;
  images: number;
  /** The text plus every image's base64, the reply's size as a client receives it (fix1 on). */
  replyChars?: number;
  /** For review_page: how many findings it returned, more included. */
  findings: number | null;
}

const cut = (text: string, max: number): string =>
  text.length > max
    ? `${text.slice(0, max)}… (${text.length} characters)`
    : text;

/** The number of findings in a review_page answer, or null when it is not one. */
function findingsIn(text: string): number | null {
  try {
    const review = JSON.parse(text) as {
      findings?: unknown[];
      more?: { count?: number };
    };
    return (review.findings?.length ?? 0) + (review.more?.count ?? 0);
  } catch {
    return null;
  }
}

function logged(tool: Tool, log: string): Tool {
  return {
    ...tool,
    run: async (input) => {
      const started = Date.now();
      const record = (ok: boolean, error: string | null, answer: unknown) => {
        const text =
          typeof answer === "string"
            ? answer
            : ((answer as { text?: string } | null)?.text ?? "");
        const imageList =
          typeof answer === "object" && answer !== null
            ? ((answer as { images?: { data: string }[] }).images ?? [])
            : [];
        const images = imageList.length;
        const line: CallRecord = {
          at: new Date(started).toISOString(),
          tool: tool.name,
          input: cut(JSON.stringify(input), 2000),
          ok,
          error,
          ms: Date.now() - started,
          answerChars: text.length,
          images,
          replyChars:
            text.length +
            imageList.reduce((sum, image) => sum + image.data.length, 0),
          findings: tool.name === "review_page" && ok ? findingsIn(text) : null,
        };
        appendFileSync(log, JSON.stringify(line) + "\n");
      };
      try {
        const answer = await tool.run(input);
        record(true, null, answer);
        return answer;
      } catch (error) {
        record(
          false,
          error instanceof Error ? error.message : String(error),
          null,
        );
        throw error;
      }
    },
  };
}

const [folder, log, bare] = process.argv.slice(2);
if (!folder || !log) {
  console.error(
    "Usage: node trials/logged-mcp.ts <project> <log.jsonl> [--no-instructions]",
  );
  process.exit(1);
}
const project = openProject(folder, await configuredComponentRoots(folder));
await serveMcp(
  studioTools(project).map((tool) => logged(tool, log)),
  {
    name: "bascik-studio",
    version: "trial",
    ...(bare === "--no-instructions"
      ? {}
      : { instructions: STUDIO_INSTRUCTIONS }),
  },
);
process.exit(0);
