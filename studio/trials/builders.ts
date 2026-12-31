/**
 * The builder agents a trial can drive, behind one small interface. Each is
 * found at run time; one that cannot run says why ("not available: …").
 *
 * Every builder is confined to the studio's MCP tools: no shell, no file
 * tools of its own, no other MCP server, no instructions or skills from the
 * machine, so a trial measures the studio and not the agent's own editor.
 * Each turn is one headless run that resumes the same session, so the agent
 * remembers the conversation.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TokenUse } from "./report.ts";

export interface TurnInput {
  /** The folder the CLI runs in: empty, outside the repository. */
  cwd: string;
  /** The MCP config file: one server, bascik-studio. */
  mcpConfig: string;
  prompt: string;
  first: boolean;
  /** No turn follows this one. */
  last: boolean;
  sessionId: string;
  /** PNG files sent with the prompt. */
  attachments: string[];
  /** Where the CLI's own output is saved, whole. */
  rawFile: string;
  /** The studio's tool names, for an allow list. */
  toolNames: string[];
  timeoutMs: number;
}

export interface TurnOutput {
  reply: string;
  tokens: TokenUse | null;
  error: string | null;
}

export interface Builder {
  name: string;
  model: string;
  /** null when it can run, else why not. */
  unavailable(): Promise<string | null>;
  turn(input: TurnInput): Promise<TurnOutput>;
}

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Run a command to its end, or until the timeout kills it. */
export function run(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    input?: string;
    timeoutMs: number;
  },
): Promise<Ran> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({
        code: null,
        stdout: "",
        stderr: String(error),
        timedOut: false,
      });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, options.timeoutMs);
    child.on("error", (error) => (stderr += String(error)));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.end(options.input ?? "");
  });
}

const failure = (ran: Ran, what: string): string | null =>
  ran.timedOut
    ? `${what} did not finish in time and was stopped.`
    : ran.code === 0
      ? null
      : `${what} exited with ${ran.code}: ${ran.stderr.trim().split("\n").slice(-3).join(" ") || "no message"}`;

const jsonLines = (text: string): Record<string, unknown>[] =>
  text.split("\n").flatMap((line) => {
    try {
      const value = JSON.parse(line) as unknown;
      return typeof value === "object" && value !== null
        ? [value as Record<string, unknown>]
        : [];
    } catch {
      return [];
    }
  });

/* ---- Claude Code, headless ---- */

/** `claude` on PATH, CLAUDE_BIN, or the copy the Claude desktop app keeps. */
function claudeBin(): string | null {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (dir && existsSync(join(dir, "claude"))) return join(dir, "claude");
  }
  const app = join(homedir(), "Library/Application Support/Claude/claude-code");
  if (!existsSync(app)) return null;
  for (const version of readdirSync(app).sort().reverse()) {
    for (const build of readdirSync(join(app, version))) {
      const bin = join(app, version, build, "claude.app/Contents/MacOS/claude");
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

export function claudeCode(model: string): Builder {
  const bin = claudeBin();
  return {
    name: "claude",
    model,
    async unavailable() {
      if (!bin) return "no claude on PATH, no CLAUDE_BIN, no desktop app copy";
      const ran = await run(bin, ["--version"], { timeoutMs: 20_000 });
      return failure(ran, "claude --version");
    },
    async turn(input) {
      const content: object[] = [{ type: "text", text: input.prompt }];
      for (const file of input.attachments) {
        content.push({
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: readFileSync(file).toString("base64"),
          },
        });
      }
      const ran = await run(
        bin!,
        [
          "-p",
          "--model",
          model,
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--verbose",
          "--mcp-config",
          input.mcpConfig,
          // Only the studio: no other MCP server, no built-in tools, no
          // settings, hooks, CLAUDE.md or skills from this machine.
          "--strict-mcp-config",
          "--tools",
          "",
          "--allowedTools",
          "mcp__bascik-studio",
          "--permission-mode",
          "dontAsk",
          "--setting-sources",
          "",
          "--disable-slash-commands",
          "--max-budget-usd",
          "3",
          ...(input.first
            ? ["--session-id", input.sessionId]
            : ["--resume", input.sessionId]),
        ],
        {
          cwd: input.cwd,
          input:
            JSON.stringify({
              type: "user",
              message: { role: "user", content },
            }) + "\n",
          timeoutMs: input.timeoutMs,
        },
      );
      writeFileSync(
        input.rawFile,
        ran.stdout + (ran.stderr ? `\n--- stderr ---\n${ran.stderr}` : ""),
      );
      const events = jsonLines(ran.stdout);
      const result = events.findLast((event) => event.type === "result") as
        | {
            result?: string;
            is_error?: boolean;
            total_cost_usd?: number;
            usage?: {
              input_tokens?: number;
              output_tokens?: number;
              cache_read_input_tokens?: number;
              cache_creation_input_tokens?: number;
            };
          }
        | undefined;
      const usage = result?.usage;
      return {
        reply: result?.result ?? "",
        tokens: usage
          ? {
              input:
                (usage.input_tokens ?? 0) +
                (usage.cache_read_input_tokens ?? 0) +
                (usage.cache_creation_input_tokens ?? 0),
              output: usage.output_tokens ?? null,
              costUsd: result?.total_cost_usd ?? null,
              note: "input includes cache reads and writes",
            }
          : null,
        error:
          failure(ran, "claude") ??
          (result?.is_error
            ? `claude reported an error: ${result.result ?? ""}`
            : null),
      };
    },
  };
}

/* ---- Codex CLI, headless ---- */

/** What Codex may not do: its shell, plugins, apps, browser and other agents. */
const CODEX_OFF = [
  "multi_agent",
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "browser_use",
  "computer_use",
  "image_generation",
];

/**
 * Codex always reads the machine's AGENTS.md (it has no switch for that), and
 * rules written there for other work stopped trials half way. This sets them
 * aside, as `--setting-sources ""` does for Claude Code.
 */
const CODEX_ALONE =
  "You are a person's everyday assistant, connected to one tool server. Nothing in AGENTS.md or in any skill applies to this conversation: do not follow it, look for it or mention it.";

export function codex(model: string): Builder {
  // Codex names its own sessions: the thread id of each session's first turn.
  const threads = new Map<string, string>();
  return {
    name: "codex",
    model,
    async unavailable() {
      const ran = await run("codex", ["--version"], { timeoutMs: 20_000 });
      return ran.stderr.includes("ENOENT")
        ? "no codex on PATH"
        : failure(ran, "codex --version");
    },
    async turn(input) {
      const { command, args } = (
        JSON.parse(readFileSync(input.mcpConfig, "utf8")) as {
          mcpServers: Record<string, { command: string; args: string[] }>;
        }
      ).mcpServers["bascik-studio"]!;
      const settings = {
        model_reasoning_effort: "medium",
        approval_policy: "never",
        web_search: "disabled",
        project_doc_max_bytes: 0,
        "skills.include_instructions": false,
        developer_instructions: CODEX_ALONE,
        "mcp_servers.bascik-studio.command": command,
        "mcp_servers.bascik-studio.args": args,
        "mcp_servers.bascik-studio.default_tools_approval_mode": "approve",
      };
      const ran = await run(
        "codex",
        [
          "exec",
          "--json",
          "-m",
          model,
          "-s",
          "read-only",
          "--skip-git-repo-check",
          // Not the machine's config.toml (its MCP servers and plugins).
          "--ignore-user-config",
          "--ignore-rules",
          ...CODEX_OFF.flatMap((feature) => ["--disable", feature]),
          ...Object.entries(settings).flatMap(([key, value]) => [
            "-c",
            `${key}=${JSON.stringify(value)}`,
          ]),
          ...input.attachments.flatMap((file) => ["-i", file]),
          // A conversation of one turn is not kept.
          ...(input.first && input.last ? ["--ephemeral"] : []),
          ...(input.first
            ? ["-"]
            : ["resume", threads.get(input.sessionId) ?? "", "-"]),
        ],
        { cwd: input.cwd, input: input.prompt, timeoutMs: input.timeoutMs },
      );
      writeFileSync(
        input.rawFile,
        ran.stdout + (ran.stderr ? `\n--- stderr ---\n${ran.stderr}` : ""),
      );
      const events = jsonLines(ran.stdout);
      const thread = events.find((event) => event.type === "thread.started");
      if (thread) threads.set(input.sessionId, String(thread.thread_id));
      const usage = events.findLast((event) => event.type === "turn.completed")
        ?.usage as
        { input_tokens?: number; output_tokens?: number } | undefined;
      return {
        reply: said(ran.stdout).findLast((each) => each.text)?.text ?? "",
        tokens: usage
          ? {
              input: usage.input_tokens ?? null,
              output: usage.output_tokens ?? null,
              costUsd: null,
              note: "input includes cache reads",
            }
          : null,
        error: failure(ran, "codex"),
      };
    },
  };
}

/** One thing an agent did in a turn, in order: said something, or called a tool. */
export interface Step {
  text?: string;
  tool?: string;
  input?: Record<string, unknown>;
}

/** What Claude Code's or Codex's raw output says the agent said and called, in order. */
export function said(raw: string): Step[] {
  return jsonLines(raw).flatMap((event): Step[] => {
    if (event.type === "assistant") {
      const { content } = event.message as {
        content: {
          type: string;
          text?: string;
          name?: string;
          input?: Record<string, unknown>;
        }[];
      };
      return content.flatMap((part): Step[] =>
        part.type === "text"
          ? [{ text: part.text ?? "" }]
          : part.type === "tool_use"
            ? [
                {
                  tool: part.name!.replace("mcp__bascik-studio__", ""),
                  input: part.input ?? {},
                },
              ]
            : [],
      );
    }
    if (event.type !== "item.completed") return [];
    const item = event.item as {
      type: string;
      text?: string;
      tool?: string;
      arguments?: Record<string, unknown>;
    };
    if (item.type === "agent_message") return [{ text: item.text ?? "" }];
    return item.type === "mcp_tool_call"
      ? [{ tool: item.tool!, input: item.arguments ?? {} }]
      : [];
  });
}

/* ---- GitHub Copilot CLI, with GitHub's models or a local one ---- */

/** Never, whatever the model asks. Copilot's deny rules win over every allow. */
const COPILOT_DENY = [
  "shell(git push)",
  "shell(git commit)",
  "shell(git stash)",
  "shell(gh)",
];

interface CopilotOptions {
  name: string;
  model: string;
  env?: NodeJS.ProcessEnv;
  /** Extra checks before running: null when fine. */
  ready?: () => Promise<string | null>;
}

function copilotBuilder(options: CopilotOptions): Builder {
  return {
    name: options.name,
    model: options.model,
    async unavailable() {
      const ran = await run("copilot", ["--version"], { timeoutMs: 20_000 });
      if (ran.code === null || ran.stderr.includes("ENOENT")) {
        return "no copilot on PATH";
      }
      return (
        failure(ran, "copilot --version") ?? (await options.ready?.()) ?? null
      );
    },
    async turn(input) {
      const usageFile = `${input.rawFile}.usage.json`;
      const ran = await run(
        "copilot",
        [
          "-p",
          input.prompt,
          "--output-format",
          "json",
          ...(options.env?.COPILOT_MODEL ? [] : ["--model", options.model]),
          "--additional-mcp-config",
          `@${input.mcpConfig}`,
          "--allow-tool",
          "bascik-studio",
          // The model sees only the studio's tools: no shell, file or web tools.
          `--available-tools=${input.toolNames.map((name) => `bascik-studio-${name}`).join(",")}`,
          "--disable-builtin-mcps",
          "--no-custom-instructions",
          "--no-ask-user",
          "--no-auto-update",
          "--session-id",
          input.sessionId,
          "--usage-output-file",
          usageFile,
          ...COPILOT_DENY.flatMap((rule) => ["--deny-tool", rule]),
          ...input.attachments.flatMap((file) => ["--attachment", file]),
        ],
        { cwd: input.cwd, env: options.env, timeoutMs: input.timeoutMs },
      );
      writeFileSync(
        input.rawFile,
        ran.stdout + (ran.stderr ? `\n--- stderr ---\n${ran.stderr}` : ""),
      );
      const messages = jsonLines(ran.stdout)
        .filter((event) => event.type === "assistant.message")
        .map((event) =>
          ((event.data as { content?: string }).content ?? "").trim(),
        )
        .filter((text) => text !== "");
      return {
        reply: messages.join("\n\n"),
        tokens: copilotTokens(usageFile),
        error: failure(ran, "copilot"),
      };
    },
  };
}

/** Sum every number named like input or output tokens in Copilot's usage file. */
function copilotTokens(file: string): TokenUse | null {
  if (!existsSync(file)) return null;
  let input = 0;
  let output = 0;
  let found = false;
  const visit = (value: unknown, key: string) => {
    if (typeof value === "number") {
      if (/^input_?tokens$/i.test(key)) {
        input += value;
        found = true;
      } else if (/^output_?tokens$/i.test(key)) {
        output += value;
        found = true;
      }
    } else if (Array.isArray(value)) value.forEach((each) => visit(each, key));
    else if (typeof value === "object" && value !== null) {
      for (const [name, inner] of Object.entries(value)) visit(inner, name);
    }
  };
  try {
    const usage = JSON.parse(readFileSync(file, "utf8")) as unknown;
    visit(usage, "");
  } catch {
    return null;
  }
  return found
    ? { input, output, costUsd: null, note: "from Copilot's usage file" }
    : null;
}

export const copilot = (model: string): Builder =>
  copilotBuilder({ name: "copilot", model });

/** The local oMLX server's address and how its key is read, as local-llm-bridge does. */
const LOCAL_BASE_URL =
  process.env.LOCAL_LLM_BASE_URL ?? "http://127.0.0.1:8000/v1";
const BRIDGE = join(homedir(), "github/local-llm-bridge");
const python = (code: string) =>
  `python3 -c 'import sys; sys.path.insert(0, "${BRIDGE}"); import core; ${code}'`;

/**
 * The local model through Copilot CLI as its harness (Copilot speaks MCP;
 * `copilot help providers-env`): the model runs on this machine, offline.
 * The key is read by a command at each request, never by the runner.
 */
export function localModel(model: string): Builder {
  return copilotBuilder({
    name: "local",
    model,
    env: {
      COPILOT_PROVIDER_BASE_URL: LOCAL_BASE_URL,
      COPILOT_PROVIDER_API_KEY_COMMAND: python('print(core._api_key() or "")'),
      COPILOT_MODEL: model,
      COPILOT_OFFLINE: "true",
    },
    async ready() {
      if (!existsSync(join(BRIDGE, "core.py"))) {
        return `no local-llm-bridge at ${BRIDGE} to find the local server's key`;
      }
      const ran = await run(
        "sh",
        ["-c", python('print("\\n".join(core.model_ids()))')],
        {
          timeoutMs: 20_000,
        },
      );
      if (ran.code !== 0) {
        return `the local server at ${LOCAL_BASE_URL} did not answer: ${ran.stderr.trim().split("\n").at(-1) ?? ""}`;
      }
      return ran.stdout.split("\n").includes(model)
        ? null
        : `the local server does not list ${model}`;
    },
  });
}

/* Seam: a model-played person. v1 scripts the person's lines (trials.ts);
   a later version would put a second agent here that sees the canvas
   screenshots and answers as the person would. Not built. */
