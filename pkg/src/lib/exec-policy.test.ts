import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { config, emitted, exit } = vi.hoisted(() => ({
  config: {
    isBuild: false,
    pipeline: {} as { onExecError?: "error" | "warn" },
  },
  emitted: [] as [string, unknown][],
  exit: { inProgress: false },
}));

vi.mock("./config.ts", () => ({ BascikConfig: config }));
vi.mock("./exit-stoppers.ts", () => ({
  isExitInProgress: () => exit.inProgress,
}));
vi.mock("./events.ts", () => ({
  eventEmitter: {
    emit: (name: string, payload: unknown) => emitted.push([name, payload]),
  },
  runShutdownHandlers: vi.fn(),
}));

import {
  _resetEventStreamForTesting,
  eventBacklog,
  startEventBacklog,
} from "./event-stream.ts";
import {
  getExecErrorAction,
  reportToleratedExecFailure,
  stopAfterExecFailure,
  toleratingExecFailure,
} from "./exec-policy.ts";

beforeEach(() => {
  config.isBuild = false;
  config.pipeline = {};
  emitted.length = 0;
  exit.inProgress = false;
});
afterEach(() => vi.restoreAllMocks());

describe("getExecErrorAction", () => {
  it("defaults to warn in dev and error in a build", () => {
    expect(getExecErrorAction()).toBe("warn");
    config.isBuild = true;
    expect(getExecErrorAction()).toBe("error");
  });

  it("lets the configured value win in either mode", () => {
    config.pipeline = { onExecError: "error" };
    expect(getExecErrorAction()).toBe("error");
    config.isBuild = true;
    config.pipeline = { onExecError: "warn" };
    expect(getExecErrorAction()).toBe("warn");
  });
});

describe("toleratingExecFailure", () => {
  // A signal stopped the script: carrying on would start the next phase's
  // scripts after the stop, and the process would end without them.
  it("rethrows under the warn action while the process is exiting, without a report", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    exit.inProgress = true;
    for (const isBuild of [false, true]) {
      config.isBuild = isBuild;
      config.pipeline = { onExecError: "warn" };
      await expect(
        toleratingExecFailure(async () => {
          throw new Error("exited with code null");
        }),
      ).rejects.toThrow("exited with code null");
    }
    expect(error).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
  });

  it("resolves true when the work succeeds", async () => {
    await expect(toleratingExecFailure(async () => undefined)).resolves.toBe(
      true,
    );
  });

  it("rethrows under the error action", async () => {
    config.pipeline = { onExecError: "error" };
    await expect(
      toleratingExecFailure(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(emitted).toEqual([]);
  });

  it("reports a build-error and resolves false under the warn action in dev", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      toleratingExecFailure(async () => {
        throw new Error("boom");
      }),
    ).resolves.toBe(false);
    expect(errors).toHaveBeenCalledOnce();
    expect(emitted).toEqual([
      ["build-error", { code: "exec", message: "exec failed: boom" }],
    ]);
  });

  it("logs but does not publish a build-error under the warn action in a build", async () => {
    config.isBuild = true;
    config.pipeline = { onExecError: "warn" };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      toleratingExecFailure(async () => {
        throw new Error("boom");
      }),
    ).resolves.toBe(false);
    expect(errors).toHaveBeenCalledOnce();
    expect(emitted).toEqual([]);
  });

  it("records the failure a build tolerates as an exec error event", async () => {
    config.isBuild = true;
    config.pipeline = { onExecError: "warn" };
    vi.spyOn(console, "error").mockImplementation(() => {});
    startEventBacklog({
      kind: "hello",
      version: 1,
      bascik: "0.0.0",
      mode: "build",
    });
    try {
      await toleratingExecFailure(async () => {
        throw new Error("boom");
      });
      expect(eventBacklog()).toEqual([
        expect.objectContaining({
          kind: "error",
          code: "exec",
          message: "boom",
        }),
      ]);
    } finally {
      _resetEventStreamForTesting();
    }
  });
});

describe("reportToleratedExecFailure", () => {
  it("names the option so the author knows how to change the behavior", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    reportToleratedExecFailure(new Error("x"));
    expect(String(errors.mock.calls[0][0])).toContain("pipeline.onExecError");
  });
});

describe("stopAfterExecFailure", () => {
  it("runs shutdown handlers and then exits 1, once, however many failures arrive", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const order: string[] = [];
    const exit = vi.fn(() => {
      order.push("exit");
    });
    const shutdown = vi.fn(async () => {
      order.push("shutdown");
    });
    stopAfterExecFailure(new Error("one"), {
      exit,
      runShutdownHandlers: shutdown,
    });
    stopAfterExecFailure(new Error("two"), {
      exit,
      runShutdownHandlers: shutdown,
    });
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(order).toEqual(["shutdown", "exit"]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });
  it("prints an exec error's own [bascik] prefix once, not twice", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.fn();
    stopAfterExecFailure(
      new Error('[bascik] exec "scripts/x.ts" exited with code 1'),
      { exit, runShutdownHandlers: async () => undefined },
    );
    await vi.waitFor(() => expect(exit).toHaveBeenCalled());
    expect(String(errors.mock.calls[0][0])).toBe(
      `[bascik] exec "scripts/x.ts" exited with code 1\n  Stopping because pipeline.onExecError is 'error'.`,
    );
  });
});

describe("reportToleratedExecFailure prefix", () => {
  it("prints an exec error's own [bascik] prefix once, in the log and the overlay", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    reportToleratedExecFailure(
      new Error('[bascik] exec "scripts/x.ts" exited with code 1'),
    );
    expect(String(errors.mock.calls[0][0])).toMatch(
      /^\[bascik\] exec "scripts\/x\.ts" exited with code 1\n/,
    );
    expect(emitted).toEqual([
      [
        "build-error",
        {
          code: "exec",
          message: 'exec failed: exec "scripts/x.ts" exited with code 1',
        },
      ],
    ]);
  });
});
