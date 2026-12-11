#!/usr/bin/env node
/**
 * bascik-studio [folder]       open the canvas for the project in `folder`
 * bascik-studio mcp [folder]   serve the canvas tools to an agent over MCP
 *
 * The canvas runs two dev servers: the project's own, whose pages the frames
 * show, and the studio's. Both stop when this command stops, and when either
 * stops the other is stopped too.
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
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { serveMcp } from "./mcp.ts";
import {
  configFile,
  configuredComponentRoots,
  openProject,
  serverFile,
  type Project,
} from "./project.ts";
import { STUDIO_INSTRUCTIONS, studioTools } from "./tools.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_DIR = join(HERE, "..", "app");
const PACKAGE = JSON.parse(
  readFileSync(join(HERE, "..", "package.json"), "utf8"),
) as { version: string };

const USAGE = `Usage:
  bascik-studio [folder] [--port 4800] [--project-port 4801]
  bascik-studio mcp [folder]

folder is a Bascik project (it has src/pages). Default: the current folder.`;

/** The Bascik CLI this package depends on: `bin/bascik.js` in its folder. */
function bascikBin(): string {
  let dir = dirname(
    fileURLToPath(import.meta.resolve("@bascik/bascik/config")),
  );
  while (!existsSync(join(dir, "package.json"))) dir = dirname(dir);
  return join(dir, "bin", "bascik.js");
}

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

/** A dev server moves to another port when its own is taken; the frames
 * would then point at the wrong address. So a taken port stops the start. */
const portIsFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

/**
 * The project's real sources, with positions and the in-frame script in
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
      // Frames load from f<N>.localhost (one origin each, see the canvas's
      // frame-url.ts). A project that lists its allowed hosts gets "local"
      // added in dev, so those names are accepted; unset, the dev server's
      // default already accepts them.
      "const hosts = devConfig.http?.allowedHosts ?? config.http?.allowedHosts;",
      "const http = Array.isArray(hosts) ? { http: { ...config.http, ...devConfig.http, allowedHosts: [...hosts, 'local'] } } : {};",
      "const studio = {",
      "  ...http,",
      "  sourcePositions: true,",
      `  devScripts: [...(devConfig.devScripts ?? config.devScripts ?? []), ${JSON.stringify(`${studioUrl}/in-frame.js`)}],`,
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
  port: number,
  projectPort: number,
): Promise<number> {
  for (const taken of [port, projectPort]) {
    if (!(await portIsFree(taken))) {
      throw new Error(
        `Port ${taken} is in use. Stop what is using it, or pass --port and --project-port.`,
      );
    }
  }
  const bin = bascikBin();
  const start = (cwd: string, args: string[], env: NodeJS.ProcessEnv) =>
    spawn(process.execPath, [bin, "--no-pin", ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
  const children: ChildProcess[] = [
    start(
      project.root,
      [
        "--port",
        String(projectPort),
        "--config",
        studioConfig(project, `http://localhost:${port}`),
      ],
      {},
    ),
    start(APP_DIR, ["--port", String(port), "--quiet"], {
      STUDIO_PROJECT: project.root,
      // The project's component roots, read from its config here once, so
      // the studio edits in the same folders the project's dev server reads.
      STUDIO_COMPONENT_ROOTS: JSON.stringify(project.componentRoots),
      STUDIO_PROJECT_URL: `http://localhost:${projectPort}`,
      // What an agent runs to reach this project over MCP, for the canvas's
      // "Connect your agent" help: this Node and this command, so it works
      // whether or not bascik-studio is on the agent's PATH.
      STUDIO_MCP_COMMAND: [
        process.execPath,
        join(HERE, "cli.ts"),
        "mcp",
        project.root,
      ]
        .map(shellWord)
        .join(" "),
    }),
  ];
  // For an agent in another process (the MCP server) to ask the project's
  // dev server for a built page.
  writeFileSync(
    serverFile(project),
    JSON.stringify({ projectUrl: `http://localhost:${projectPort}` }),
  );
  console.log(`\nBascik Studio: http://localhost:${port}\n`);
  return new Promise((resolve) => {
    let code: number | null = null;
    let open = children.length;
    const stopAll = (exitCode: number) => {
      code ??= exitCode;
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
  if (mcp) {
    await serveMcp(studioTools(project), {
      name: "bascik-studio",
      version: PACKAGE.version,
      instructions: STUDIO_INSTRUCTIONS,
    });
    return 0;
  }
  return runCanvas(
    project,
    portNumber(values.port, "--port"),
    portNumber(values["project-port"], "--project-port"),
  );
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: Error) => {
    console.error(error.message);
    process.exit(1);
  },
);
