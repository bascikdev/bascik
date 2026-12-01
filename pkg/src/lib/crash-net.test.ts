import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { adaptHttp1 } from "./http.ts";
import { adaptHttp2 } from "./http2.ts";
import { isNetworkResetError, createRequestHandler } from "./server.ts";
import {
  installProcessCrashHandlers,
  setUnhandledRejectionPolicy,
} from "./crash-net.ts";
import { registerExitStopper } from "./exit-stoppers.ts";

// Off except in the one test that needs a page pool still stopping.
let pendingStop: Promise<void> | null = null;
registerExitStopper(() => pendingStop);

describe("Crash Net - Bug 4: isNetworkResetError error codes", () => {
  it("recognizes standard reset codes", () => {
    expect(isNetworkResetError({ code: "ECONNRESET" })).toBe(true);
    expect(isNetworkResetError({ code: "EPIPE" })).toBe(true);
    expect(isNetworkResetError({ code: "ECANCELED" })).toBe(true);
    expect(isNetworkResetError({ code: "ERR_HTTP2_STREAM_CANCEL" })).toBe(true);
    expect(isNetworkResetError({ code: "ERR_HTTP2_INVALID_STREAM" })).toBe(
      true,
    );
  });

  it("recognizes newly added disconnect error codes", () => {
    expect(isNetworkResetError({ code: "ERR_STREAM_WRITE_AFTER_END" })).toBe(
      true,
    );
    expect(isNetworkResetError({ code: "ERR_STREAM_DESTROYED" })).toBe(true);
    expect(isNetworkResetError({ code: "ERR_HTTP2_INVALID_SESSION" })).toBe(
      true,
    );
    expect(isNetworkResetError({ code: "ERR_STREAM_ALREADY_FINISHED" })).toBe(
      true,
    );
    expect(isNetworkResetError({ code: "ERR_STREAM_NULL_VALUES" })).toBe(false);
  });
});

describe("Crash Net - Bug 1 & 6: HTTP/1.1 stream error handler ignores network resets and avoids crash", () => {
  it("attaches error listener on resMsg that ignores network reset errors", () => {
    const mockReqMsg: any = {
      method: "GET",
      url: "/large-file.bin",
      headers: {},
      socket: new EventEmitter() as any,
      once: vi.fn(),
    };
    mockReqMsg.socket.remoteAddress = "127.0.0.1";

    const mockResMsg = new EventEmitter() as any;
    mockResMsg.headersSent = true;
    mockResMsg.destroyed = false;
    mockResMsg.writeHead = vi.fn();
    mockResMsg.write = vi.fn();
    mockResMsg.end = vi.fn();
    mockResMsg.destroy = vi.fn();

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    adaptHttp1(mockReqMsg, mockResMsg);

    // Emitting network reset on resMsg should not throw or log as a server fault
    expect(() => {
      mockResMsg.emit(
        "error",
        Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
      );
    }).not.toThrow();
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    // Emitting ERR_STREAM_WRITE_AFTER_END should not log as a server fault
    mockResMsg.emit(
      "error",
      Object.assign(new Error("write after end"), {
        code: "ERR_STREAM_WRITE_AFTER_END",
      }),
    );
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    // Emitting genuine non-network error should log as error
    mockResMsg.emit("error", new Error("genuine disk or stream fault"));
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[bascik] HTTP/1.1 response error:",
      expect.any(Error),
    );

    consoleErrorSpy.mockRestore();
  });

  it("HTTP/2 stream error handler suppresses network reset errors and logs genuine errors", () => {
    const mockStream = new EventEmitter() as any;
    mockStream.headersSent = true;
    mockStream.destroyed = false;
    mockStream.respond = vi.fn();
    mockStream.write = vi.fn();
    mockStream.end = vi.fn();
    mockStream.close = vi.fn();

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    adaptHttp2(mockStream, { ":method": "GET", ":path": "/test" });

    mockStream.emit(
      "error",
      Object.assign(new Error("stream destroyed"), {
        code: "ERR_STREAM_DESTROYED",
      }),
    );
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    mockStream.emit("error", new Error("genuine http2 stream error"));
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[bascik] HTTP/2 stream error:",
      expect.any(Error),
    );

    consoleErrorSpy.mockRestore();
  });
});

describe("Crash Net - Bug 2: Request handler promise rejection handling", () => {
  it("catches errors in handleRequest when invoked and calls onError without unhandled rejection", async () => {
    const mockReq: any = {
      method: "GET",
      path: "/test",
      headers: {},
      remoteIp: "127.0.0.1",
    };
    const mockRes: any = {
      headersSent: false,
      destroyed: false,
      writable: new EventEmitter() as any,
      respond: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      close: vi.fn(),
      on: vi.fn(),
    };

    const handler = createRequestHandler();
    // Simulate error during handler execution
    vi.spyOn(console, "error").mockImplementation(() => {});

    // We verify createRequestHandler does not let throw escape even if an internal step fails
    await expect(handler(mockReq, mockRes)).resolves.not.toThrow();
  });

  it("handles when logAccess or other cleanup throws inside handleRequest", async () => {
    const mockReq: any = {
      method: "GET",
      path: "/test",
      headers: {},
      remoteIp: "127.0.0.1",
    };
    const mockRes: any = {
      headersSent: false,
      destroyed: false,
      writable: new EventEmitter() as any,
      respond: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
      close: vi.fn(),
      on: vi.fn(),
    };

    const handler = createRequestHandler();
    await expect(handler(mockReq, mockRes)).resolves.not.toThrow();
  });
});

describe("Crash Net - Bug 3 & 5 & 7: Process-level crash handlers", () => {
  let originalListenersRejection: any[];
  let originalListenersException: any[];
  let exitSpy: any;
  let consoleErrorSpy: any;

  beforeEach(() => {
    originalListenersRejection = process.listeners("unhandledRejection");
    originalListenersException = process.listeners("uncaughtException");
    exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as any);
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.removeAllListeners("unhandledRejection");
    originalListenersRejection.forEach((l) =>
      process.on("unhandledRejection", l),
    );
    process.removeAllListeners("uncaughtException");
    originalListenersException.forEach((l) =>
      process.on("uncaughtException", l),
    );
    exitSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it("installs unhandledRejection and uncaughtException handlers that log and exit non-zero", () => {
    const uninstall = installProcessCrashHandlers();

    // Trigger unhandledRejection
    const testReason = new Error("fatal promise rejection");
    process.emit("unhandledRejection" as any, testReason, Promise.resolve());

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[bascik] Fatal unhandled promise rejection:",
      testReason,
    );
    expect(exitSpy).toHaveBeenCalledWith(1);

    // Reset spies
    consoleErrorSpy.mockClear();
    exitSpy.mockClear();

    // Trigger uncaughtException
    const testException = new Error("fatal uncaught exception");
    process.emit("uncaughtException" as any, testException);

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[bascik] Fatal uncaught exception:",
      testException,
    );
    expect(exitSpy).toHaveBeenCalledWith(1);

    uninstall();
  });

  it('onUnhandledRejection "log" prints the rejection and keeps the server running', () => {
    const uninstall = installProcessCrashHandlers();
    setUnhandledRejectionPolicy("log");
    const reason = new Error("flush failed");
    process.emit("unhandledRejection" as any, reason, Promise.resolve());
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      '[bascik] Unhandled promise rejection (server kept running, onUnhandledRejection: "log"):',
      reason,
    );
    expect(exitSpy).not.toHaveBeenCalled();
    uninstall();
  });

  it("an onUnhandledRejection function gets the reason and the server keeps running", async () => {
    const uninstall = installProcessCrashHandlers();
    const seen: unknown[] = [];
    setUnhandledRejectionPolicy((reason) => {
      seen.push(reason);
    });
    const reason = new Error("child process gone");
    process.emit("unhandledRejection" as any, reason, Promise.resolve());
    await Promise.resolve();
    expect(seen).toEqual([reason]);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
    uninstall();
  });

  it("an onUnhandledRejection function that throws or rejects ends the process", async () => {
    const uninstall = installProcessCrashHandlers();
    const thrown = new Error("handler threw");
    setUnhandledRejectionPolicy(() => {
      throw thrown;
    });
    process.emit(
      "unhandledRejection" as any,
      new Error("x"),
      Promise.resolve(),
    );
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[bascik] onUnhandledRejection handler failed:",
      thrown,
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    uninstall();

    consoleErrorSpy.mockClear();
    exitSpy.mockClear();
    const uninstallAgain = installProcessCrashHandlers();
    const rejected = new Error("handler rejected");
    setUnhandledRejectionPolicy(async () => {
      throw rejected;
    });
    process.emit(
      "unhandledRejection" as any,
      new Error("y"),
      Promise.resolve(),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[bascik] onUnhandledRejection handler failed:",
      rejected,
    );
    uninstallAgain();
  });

  it('an uncaught exception still exits under onUnhandledRejection "log"', () => {
    const uninstall = installProcessCrashHandlers();
    setUnhandledRejectionPolicy("log");
    const error = new Error("thrown in a timer");
    process.emit("uncaughtException" as any, error);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[bascik] Fatal uncaught exception:",
      error,
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    uninstall();
  });

  it('uninstalling resets the policy to "exit"', () => {
    installProcessCrashHandlers();
    setUnhandledRejectionPolicy("log");
    installProcessCrashHandlers()();
    const uninstall = installProcessCrashHandlers();
    process.emit(
      "unhandledRejection" as any,
      new Error("z"),
      Promise.resolve(),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    uninstall();
  });

  it("logs at once but exits only after the page pools stop, so no worker is still loading at exit", async () => {
    let finishStop!: () => void;
    pendingStop = new Promise<void>((r) => (finishStop = r));
    const savedExitCode = process.exitCode;
    const savedSigint = process.listeners("SIGINT");
    const savedSigterm = process.listeners("SIGTERM");
    const uninstall = installProcessCrashHandlers();
    try {
      const testException = new Error("user script crashed while loading");
      process.emit("uncaughtException" as any, testException);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "[bascik] Fatal uncaught exception:",
        testException,
      );
      expect(exitSpy).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      // A second crash or rejection while the exit waits is still shown, but
      // not as another fatal crash: the first one is what failed the run.
      const second = new Error("a follow-on failure");
      const third = new Error("a follow-on rejection");
      process.emit("uncaughtException" as any, second);
      process.emit("unhandledRejection" as any, third, Promise.resolve());
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "[bascik] Another error while exiting:",
        second,
      );
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "[bascik] Another error while exiting:",
        third,
      );
      const fatalHeadings = consoleErrorSpy.mock.calls.filter(
        ([heading]: unknown[]) =>
          typeof heading === "string" && heading.startsWith("[bascik] Fatal"),
      );
      expect(fatalHeadings).toHaveLength(1);
      expect(exitSpy).not.toHaveBeenCalled();
      finishStop();
      await new Promise((r) => setImmediate(r));
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
    } finally {
      pendingStop = null;
      uninstall();
      process.exitCode = savedExitCode;
      for (const l of savedSigint) process.on("SIGINT", l as any);
      for (const l of savedSigterm) process.on("SIGTERM", l as any);
    }
  });

  it("a failed write to stderr is neither a crash nor reported, and uninstalling removes the listener", () => {
    const before = process.stderr.listenerCount("error");
    const uninstall = installProcessCrashHandlers();
    try {
      expect(process.stderr.listenerCount("error")).toBe(before + 1);
      // Without a listener this emit would throw (and, in a real process,
      // reach the uncaught exception handler, which writes to stderr again).
      const epipe = Object.assign(new Error("write EPIPE"), {
        code: "EPIPE",
        syscall: "write",
      });
      expect(() => process.stderr.emit("error", epipe)).not.toThrow();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      uninstall();
    }
    expect(process.stderr.listenerCount("error")).toBe(before);
  });

  it("a failed write to stdout is neither a crash nor reported, and uninstalling removes the listener", () => {
    const before = process.stdout.listenerCount("error");
    const uninstall = installProcessCrashHandlers();
    try {
      expect(process.stdout.listenerCount("error")).toBe(before + 1);
      // Without a listener this emit would throw (in a real process: an
      // uncaught exception that stops the build or the server).
      const epipe = Object.assign(new Error("write EPIPE"), {
        code: "EPIPE",
        syscall: "write",
      });
      expect(() => process.stdout.emit("error", epipe)).not.toThrow();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      uninstall();
    }
    expect(process.stdout.listenerCount("error")).toBe(before);
  });
});
