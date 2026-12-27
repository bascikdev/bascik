#!/usr/bin/env node
/**
 * bascik-studio [folder]       open the canvas for the project in `folder`
 * bascik-studio mcp [folder]   serve the canvas tools to an agent over MCP
 *
 * The canvas runs two dev servers on 127.0.0.1, at ports only this process
 * uses: the project's own, whose pages the frames show, and the studio's.
 * The addresses people and agents use are this process's (gateway.ts),
 * which checks each request and passes it on. Both dev servers stop when
 * this command stops, and when either stops the other is stopped too.
 */
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gatewayToken, startGateway, type AuthHook } from "./gateway.ts";
import {
  fromEnvironment,
  readHosting,
  type Hosting,
  type HostingInput,
} from "./hosting.ts";
import { serveMcp } from "./mcp.ts";
import { MCP_PATH } from "./mcp-http.ts";
import { loadHookFunction, loadSaveHook, setSaveHook } from "./saves.ts";
import {
  configFile,
  configuredComponentRoots,
  IN_FRAME,
  openProject,
  serverFile,
  type Project,
} from "./project.ts";
import { bascikBin } from "./routes.ts";
import { STUDIO_INSTRUCTIONS, studioTools } from "./tools.ts";
import { readTheme, type Theme } from "./theme.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_DIR = join(HERE, "..", "app");
const PACKAGE = JSON.parse(
  readFileSync(join(HERE, "..", "package.json"), "utf8"),
) as { version: string };

const USAGE = `Usage:
  bascik-studio [folder] [--port 4800] [--project-port 4801] [hosting options]
  bascik-studio mcp [folder] [--save-hook <module>]

folder is a Bascik project (it has src/pages). Default: the current folder.

Hosting options (each also an environment variable; see the README,
"Host it yourself"):
  --host <name>          interface to listen on (BASCIK_STUDIO_HOST; localhost)
  --public-url <url>     the studio's address in browsers (BASCIK_STUDIO_PUBLIC_URL)
  --frame-origin <url>   frames' origin, {n} for the frame number (BASCIK_STUDIO_FRAME_ORIGIN)
  --trust-proxy          read X-Forwarded-Host (BASCIK_STUDIO_TRUST_PROXY=1)
  --allow-origin <url>   another origin whose pages may change things, repeatable
                         (BASCIK_STUDIO_ALLOW_ORIGINS, comma-separated)
  --auth <module>        a function that lets each request in or not (BASCIK_STUDIO_AUTH)
  --save-hook <module>   a function called after every write (BASCIK_STUDIO_SAVE_HOOK)
  --mcp-http             serve MCP over HTTP at /mcp (BASCIK_STUDIO_MCP_HTTP=1)
  --theme <folder>       the studio's own look: theme.json, theme.css, logo.svg
                         (BASCIK_STUDIO_THEME; see the README, "Themes")`;

function portNumber(value: string, flag: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${flag} expects a port between 1 and 65535.`);
  }
  return port;
}

/** An argument as a POSIX shell reads it: quoted when it has to be. */
const shellWord = (arg: string): string =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;

/**
 * A free port on 127.0.0.1 for a dev server behind the gateway, from the
 * operating system. Another program could take it in the moment before the
 * dev server does; the dev server would then move to another port and the
 * gateway answer 502 with its message, never a page of another program's
 * (it asks only 127.0.0.1 at this port, where that program would be).
 */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/**
 * The project's real sources, with positions and the in-frame scripts in
 * dev output only. The project's own config file is not touched.
 */
function studioConfig(project: Project, studioUrl: string): string {
  const own = configFile(project.root);
  const file = join(project.root, ".bascik", "studio", "config.mjs");
  rmSync(join(project.root, ".bascik", "studio", "src"), {
    recursive: true,
    force: true,
  });
  rmSync(join(project.root, ".bascik", "studio.config.mjs"), { force: true });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    [
      "// Written by bascik-studio each time it starts. Do not edit.",
      own
        ? `import * as original from ${JSON.stringify(pathToFileURL(own).href)};`
        : "const original = {};",
      "const config = original.default ?? {};",
      "const devConfig = original.dev ?? {};",
      // The gateway passes frames on as requests for 127.0.0.1 (gateway.ts).
      // A project that lists its allowed hosts gets "local" added in dev, so
      // that name is accepted; unset, the dev server's default accepts it.
      "const hosts = devConfig.http?.allowedHosts ?? config.http?.allowedHosts;",
      "const http = Array.isArray(hosts) ? { http: { ...config.http, ...devConfig.http, allowedHosts: [...hosts, 'local'] } } : {};",
      "const studio = {",
      "  ...http,",
      // The frames ask for each page by its route alone (/about), so a site
      // published under a path (base: "/shop") is shown here at "/".
      '  base: "/",',
      "  sourcePositions: true,",
      // Each page says which version of its files it was drawn from
      // (in-frame.js, versionOf).
      "  sourceHashes: true,",
      `  devScripts: [...(devConfig.devScripts ?? config.devScripts ?? []), ${IN_FRAME.map((name) => JSON.stringify(`${studioUrl}${name}`)).join(", ")}],`,
      "  security: {",
      "    ...config.security,",
      "    ...devConfig.security,",
      '    headers: { ...config.security?.headers, ...devConfig.security?.headers, "x-frame-options": false },',
      "  },",
      "};",
      "export default { ...config, ...studio };",
      "export const dev = { ...devConfig, ...studio };",
      "",
    ].join("\n"),
  );
  return file;
}

async function runCanvas(
  project: Project,
  hosting: Hosting,
  theme: Theme | null,
): Promise<number> {
  const auth = hosting.auth
    ? await loadHookFunction<AuthHook>(hosting.auth, "--auth")
    : null;
  if (hosting.saveHook) {
    setSaveHook(await loadSaveHook(hosting.saveHook), project.root);
  }
  const studioPort = await freePort();
  const projectPort = await freePort();
  const token = gatewayToken();
  const mcpCommand = [
    process.execPath,
    join(HERE, "cli.ts"),
    "mcp",
    project.root,
  ]
    .map(shellWord)
    .join(" ");
  const gateway = await startGateway({
    hosting,
    studioPort,
    projectPort,
    token,
    auth,
    mcp: hosting.mcpHttp
      ? {
          tools: studioTools(project),
          server: {
            name: "bascik-studio",
            version: PACKAGE.version,
            instructions: STUDIO_INSTRUCTIONS,
          },
        }
      : null,
  });
  const bin = bascikBin();
  const start = (cwd: string, args: string[], env: NodeJS.ProcessEnv) =>
    spawn(process.execPath, [bin, "--no-pin", ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
  const internalProject = `http://127.0.0.1:${projectPort}`;
  const children: ChildProcess[] = [
    start(
      project.root,
      [
        "--port",
        String(projectPort),
        "--host",
        "127.0.0.1",
        "--config",
        studioConfig(project, hosting.publicUrl),
      ],
      {},
    ),
    start(
      APP_DIR,
      ["--port", String(studioPort), "--host", "127.0.0.1", "--quiet"],
      {
        STUDIO_PROJECT: project.root,
        // The project's component roots, read from its config here once, so
        // the studio edits in the same folders the project's dev server reads.
        STUDIO_COMPONENT_ROOTS: JSON.stringify(project.componentRoots),
        STUDIO_PROJECT_URL: internalProject,
        STUDIO_FRAME_ORIGIN: hosting.frameOrigin,
        STUDIO_GATEWAY_TOKEN: token,
        STUDIO_SAVE_HOOK: hosting.saveHook ?? "",
        STUDIO_THEME: theme?.folder ?? "",
        // What an agent runs to reach this project over MCP, for the canvas's
        // "Connect your agent" help: this Node and this command, so it works
        // whether or not bascik-studio is on the agent's PATH.
        STUDIO_MCP_COMMAND: mcpCommand,
        STUDIO_MCP_URL: hosting.mcpHttp
          ? `${hosting.publicUrl}${MCP_PATH}`
          : "",
      },
    ),
  ];
  // For an agent in another process (the MCP server) to ask the project's
  // dev server for a built page.
  writeFileSync(
    serverFile(project),
    JSON.stringify({ projectUrl: internalProject }),
  );
  console.log(`\nBascik Studio: ${hosting.publicUrl}\n`);
  return new Promise((resolve) => {
    let code: number | null = null;
    let open = children.length;
    const stopAll = (exitCode: number) => {
      code ??= exitCode;
      gateway.close();
      for (const child of children) child.kill("SIGTERM");
    };
    for (const child of children) {
      // Either server ending ends the studio: half of it is no use.
      child.once("exit", (exit) => {
        stopAll(exit ?? 1);
        if (--open === 0) resolve(code ?? 1);
      });
    }
    process.once("SIGINT", () => stopAll(0));
    process.once("SIGTERM", () => stopAll(0));
  });
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      port: { type: "string", default: "4800" },
      "project-port": { type: "string", default: "4801" },
      host: { type: "string" },
      "public-url": { type: "string" },
      "frame-origin": { type: "string" },
      "trust-proxy": { type: "boolean" },
      "allow-origin": { type: "string", multiple: true },
      auth: { type: "string" },
      "save-hook": { type: "string" },
      "mcp-http": { type: "boolean" },
      theme: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const mcp = positionals[0] === "mcp";
  const rest = mcp ? positionals.slice(1) : positionals;
  if (rest.length > 1) throw new Error(USAGE);
  const folder = rest[0] ?? process.cwd();
  const project = openProject(folder, await configuredComponentRoots(folder));
  const env = fromEnvironment(process.env);
  const saveHook = values["save-hook"] ?? env.saveHook;
  if (mcp) {
    if (saveHook) setSaveHook(await loadSaveHook(saveHook), project.root);
    await serveMcp(studioTools(project), {
      name: "bascik-studio",
      version: PACKAGE.version,
      instructions: STUDIO_INSTRUCTIONS,
    });
    return 0;
  }
  const input: HostingInput = {
    ...env,
    port: portNumber(values.port, "--port"),
    projectPort: portNumber(values["project-port"], "--project-port"),
    saveHook,
  };
  for (const [key, flag] of [
    ["host", "host"],
    ["publicUrl", "public-url"],
    ["frameOrigin", "frame-origin"],
    ["auth", "auth"],
  ] as const) {
    if (values[flag] !== undefined) input[key] = values[flag];
  }
  if (values["trust-proxy"]) input.trustProxy = true;
  if (values["mcp-http"]) input.mcpHttp = true;
  if (values["allow-origin"]) input.allowOrigin = values["allow-origin"];
  if (input.port === input.projectPort) {
    throw new Error("--port and --project-port must be two ports.");
  }
  // A theme that breaks a rule stops the studio here, with the reason.
  const themeFolder = values.theme ?? process.env.BASCIK_STUDIO_THEME;
  const theme = themeFolder ? readTheme(resolve(themeFolder)) : null;
  return runCanvas(project, readHosting(input, process.cwd()), theme);
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: Error) => {
    console.error(error.message);
    process.exit(1);
  },
);
