import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:net";
import {
  PortTaken,
  START_ATTEMPTS,
  onFreePort,
  portState,
  waitForOwnPort,
} from "./free-port.test-helper.ts";

const holders: Server[] = [];
afterEach(async () => {
  await Promise.all(
    holders.splice(0).map((s) => new Promise((r) => s.close(r))),
  );
});

const occupy = async (port: number): Promise<void> => {
  const server = createServer();
  holders.push(server);
  await new Promise<void>((done) => server.listen(port, done));
};

describe("portState", () => {
  it("is ours only when the printed port is the asked one", () => {
    const line = "Server running at http://localhost:4000\n";
    expect(portState(line, 4000, false)).toBe("ours");
    expect(portState(line, 4001, false)).toBe("taken");
    expect(portState("", 4000, false)).toBe("waiting");
  });
  it("tells a bind failure from any other exit", () => {
    expect(portState("Error: listen EADDRINUSE :::4000", 4000, true)).toBe(
      "taken",
    );
    expect(portState("TypeError: boom", 4000, true)).toBe("failed");
  });
});

describe("onFreePort", () => {
  it("picks a new port when another program takes the pick before the bind", async () => {
    // The race: the pick is released, then another program binds it before
    // the server under test does. The server prints a different port.
    const seen: number[] = [];
    const port = await onFreePort(async (picked) => {
      seen.push(picked);
      if (seen.length === 1) await occupy(picked);
      const output = `Server running at http://localhost:${seen.length === 1 ? picked + 1 : picked}\n`;
      await waitForOwnPort(picked, {
        output: () => output,
        exited: () => false,
      });
      return picked;
    });
    expect(seen).toHaveLength(2);
    expect(port).toBe(seen[1]);
    expect(port).not.toBe(seen[0]);
  });

  it(`gives up after ${START_ATTEMPTS} lost picks`, async () => {
    let calls = 0;
    await expect(
      onFreePort(async () => {
        calls++;
        throw new PortTaken("taken");
      }),
    ).rejects.toBeInstanceOf(PortTaken);
    expect(calls).toBe(START_ATTEMPTS);
  });

  it("does not retry a real failure", async () => {
    let calls = 0;
    await expect(
      onFreePort(async () => {
        calls++;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(calls).toBe(1);
  });
});
