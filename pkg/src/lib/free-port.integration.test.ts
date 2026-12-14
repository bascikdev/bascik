import { afterEach, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PortTaken,
  freePort,
  waitForOwnPort,
} from "./free-port.test-helper.ts";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);

let root = "";
let child: ChildProcess | undefined;
let other: Server | undefined;

afterEach(async () => {
  child?.kill("SIGTERM");
  child = undefined;
  await new Promise((done) => (other ? other.close(done) : done(undefined)));
  other = undefined;
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

it("a real dev server tells the test its port was taken between the pick and the bind", async () => {
  root = await mkdtemp(join(tmpdir(), "bascik-free-port-"));
  await mkdir(join(root, "src/pages"), { recursive: true });
  await writeFile(
    join(root, "src/pages/index.html"),
    '<!doctype html><html lang="en"><head><title>Books</title></head><body><h1>Books</h1></body></html>',
  );
  const port = await freePort();
  // Another program, like a second dev server, binds the picked port first.
  other = createServer((_request, response) =>
    response.end("<title>Other server</title><h1>Other</h1>"),
  );
  await new Promise<void>((done) => other!.listen(port, "localhost", done));
  let output = "";
  child = spawn(process.execPath, [PKG_ENTRY], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      BASCIK_SERVER_PORT: String(port),
      BASCIK_ENABLE_TLS: "false",
      BASCIK_PIN_SERVER_URL: "0",
      NO_COLOR: "1",
      VITEST: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (data: Buffer) => (output += data.toString()));
  child.stderr?.on("data", (data: Buffer) => (output += data.toString()));
  await expect(
    waitForOwnPort(port, {
      output: () => output,
      exited: () => child?.exitCode !== null,
    }),
  ).rejects.toBeInstanceOf(PortTaken);
}, 90_000);
