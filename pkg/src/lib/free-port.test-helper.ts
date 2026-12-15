/**
 * Starting a Bascik server on a port a test picked, without trusting the pick.
 *
 * `freePort` asks the system for a port nothing holds and releases it, so
 * another program (a parallel test file, a dev server on the same machine) can
 * take it before the server under test binds it. A request to that port then
 * reaches the other program. The server cannot bind port 0, so the rule is:
 *
 * 1. Request nothing until the server prints `Server running at <url>` for
 *    the port it was asked to use. The line is printed only after the bind
 *    succeeded, so from then on the port is the server's own.
 * 2. If the server printed another port, or exited because the port was in
 *    use, the pick was lost: stop it and pick a new port. This happens at most
 *    `START_ATTEMPTS` times; the next failure is thrown with the server's output.
 * 3. Any other exit, or no ready line within `READY_TIMEOUT_MS`, is a real
 *    failure and is thrown at once.
 */
import { createServer, type AddressInfo } from "node:net";

export const START_ATTEMPTS = 5;
export const READY_TIMEOUT_MS = 60_000;

const READY_LINE = /Server running at\s+http:\/\/[^\s/:]+:(\d+)/;
const PORT_IN_USE = /EADDRINUSE|address already in use/i;

/** The port the pick lost to another program. */
export class PortTaken extends Error {}

/** A port nothing holds right now. */
export const freePort = async (): Promise<number> => {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, done));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((done) => probe.close(() => done()));
  return port;
};

/** What the server's output says about `port`: ours, lost, failed, or not yet known. */
export const portState = (
  output: string,
  port: number,
  exited: boolean,
): "ours" | "taken" | "failed" | "waiting" => {
  const printed = READY_LINE.exec(output)?.[1];
  if (printed !== undefined) return Number(printed) === port ? "ours" : "taken";
  if (!exited) return "waiting";
  return PORT_IN_USE.test(output) ? "taken" : "failed";
};

/**
 * Resolves once the server owns `port`. Throws PortTaken when the pick was
 * lost, and a plain Error for any other failure.
 */
export const waitForOwnPort = async (
  port: number,
  server: { output: () => string; exited: () => boolean },
): Promise<void> => {
  for (const deadline = Date.now() + READY_TIMEOUT_MS; ;) {
    const state = portState(server.output(), port, server.exited());
    if (state === "ours") return;
    if (state === "taken")
      throw new PortTaken(`port ${port} was taken:\n${server.output()}`);
    if (state === "failed")
      throw new Error(`server exited before it was ready:\n${server.output()}`);
    if (Date.now() > deadline)
      throw new Error(`server was not ready:\n${server.output()}`);
    await new Promise((done) => setTimeout(done, 50));
  }
};

/**
 * Runs `attempt` with a free port, and again with a new one each time it
 * throws PortTaken, up to START_ATTEMPTS times. `attempt` stops its own server
 * before it throws.
 */
export const onFreePort = async <T>(
  attempt: (port: number) => Promise<T>,
): Promise<T> => {
  for (let tries = 1; ; tries++) {
    try {
      return await attempt(await freePort());
    } catch (error) {
      if (!(error instanceof PortTaken) || tries >= START_ATTEMPTS) throw error;
    }
  }
};
