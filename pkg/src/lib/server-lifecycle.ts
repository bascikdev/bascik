import {
  nativeClock,
  type FrameworkClock,
  type TimeoutHandle,
} from "./clock.ts";
import { runShutdownHandlers } from "./events.ts";
import { endProcess } from "./exit-stoppers.ts";
import {
  DEFAULT_HTTP_TIMEOUTS,
  defaultHeadersTimeout,
} from "./config-validation.ts";
import type { HttpTimeoutsOptions } from "./types.ts";

export type ServerHealthState = "booting" | "ready" | "draining";

let serverHealthState: ServerHealthState = "ready";

export const DEFAULT_DRAIN_TIMEOUT_MS = 5000;
export const MAX_PORT_INCREMENTS = 20;

/** Node's default `connectionsCheckingInterval`. */
const NODE_CONNECTIONS_CHECKING_INTERVAL_MS = 30_000;
const MIN_CONNECTIONS_CHECKING_INTERVAL_MS = 50;

/**
 * `http.timeouts` as the options of Node's HTTP/1.1 server (`http.Server`,
 * and the HTTP/1.1 fallback of the TLS server). Request and headers bound
 * receiving the request only; once it is in, the response may take as long
 * as it needs (streams, SSE). keepAlive is how long an idle socket waits for
 * its next request. Config validation keeps headers <= request, as Node
 * requires.
 */
export const nodeServerTimeouts = (
  timeouts: HttpTimeoutsOptions | undefined,
) => {
  const requestTimeout = timeouts?.request ?? DEFAULT_HTTP_TIMEOUTS.request;
  const headersTimeout =
    timeouts?.headers ?? defaultHeadersTimeout(requestTimeout);
  return {
    requestTimeout,
    headersTimeout,
    keepAliveTimeout: timeouts?.keepAlive ?? DEFAULT_HTTP_TIMEOUTS.keepAlive,
    // Node checks the request and headers deadlines on this interval, 30 s
    // by default, so a 10 s headers timeout could fire 30 s late. Checking
    // at half the shorter timeout keeps the cut-off within 1.5x of it.
    connectionsCheckingInterval: Math.min(
      NODE_CONNECTIONS_CHECKING_INTERVAL_MS,
      Math.max(
        MIN_CONNECTIONS_CHECKING_INTERVAL_MS,
        Math.floor(Math.min(requestTimeout, headersTimeout) / 2),
      ),
    ),
  };
};

export interface GracefulShutdownOptions {
  server: {
    close: (cb?: (err?: Error) => void) => void;
    closeIdleConnections?: () => void;
    closeAllConnections?: () => void;
  };
  drainTimeout?: number;
  onShutdown?: () => void | Promise<void>;
  /** Runs once the server has closed (every request finished), inside the
   * drain deadline: `hooks.shutdown` from the config. A failure exits 1. */
  afterServerClose?: () => void | Promise<void>;
  onForceClose?: () => void;
  /** `signal`: the one that started the shutdown, so the page worker pools
   * are not waited for (`runShutdownHandlers`). */
  runShutdownHandlers?: (options: { signal?: NodeJS.Signals }) => Promise<void>;
  /** Ends the process; by default `endProcess`, which ends by `signal`
   * instead of `process.exit` while a page worker is still loading. */
  exit?: (code: number, signal?: NodeJS.Signals) => void;
  clock?: FrameworkClock;
}

export const createGracefulShutdownHandler = (
  options: GracefulShutdownOptions,
): ((signal: string) => void) => {
  let shuttingDown = false;
  let exitSettled = false;
  let forceExitTimer: TimeoutHandle | null = null;
  const clock = options.clock ?? nativeClock;
  const drainTimeout = options.drainTimeout ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const exitFn =
    options.exit ??
    ((code: number, signal?: NodeJS.Signals) => endProcess(code, signal));
  const shutdownHandlersRunner =
    options.runShutdownHandlers ?? runShutdownHandlers;

  let shutdownSignal: NodeJS.Signals | undefined;

  const performExit = (code: number) => {
    if (exitSettled) return;
    exitSettled = true;
    if (forceExitTimer !== null) {
      clock.clearTimeout(forceExitTimer);
      forceExitTimer = null;
    }
    exitFn(code, shutdownSignal);
  };

  return (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    shutdownSignal = signal as NodeJS.Signals;
    setServerHealthState("draining");
    console.log(`\nReceived ${signal}, shutting down gracefully…`);

    // 1. Arm deadline timer first before any asynchronous or synchronous settlement
    forceExitTimer = clock.setTimeout(() => {
      console.error("Graceful shutdown timeout: forcing exit");
      try {
        if (typeof options.server.closeAllConnections === "function") {
          options.server.closeAllConnections();
        }
      } catch {}
      try {
        if (typeof options.onForceClose === "function") {
          options.onForceClose();
        }
      } catch {}
      performExit(1);
    }, drainTimeout);

    if (typeof (forceExitTimer as any)?.unref === "function") {
      (forceExitTimer as any).unref();
    }

    // 2. Stop accepting new connections and close idle keepalive connections
    if (typeof options.server.closeIdleConnections === "function") {
      try {
        options.server.closeIdleConnections();
      } catch {}
    }

    // 3. Graceful protocol notification (e.g. HTTP/2 session.close() / GOAWAY)
    if (options.onShutdown) {
      try {
        options.onShutdown();
      } catch (err) {
        console.error("[bascik] Error in onShutdown handler:", err);
      }
    }

    // 4. Combined barrier: await BOTH server.close() and shutdownHandlersRunner()
    let serverClosed = false;
    let serverCloseError: Error | null = null;
    let handlersFinished = false;
    let handlersError: unknown = null;

    const checkCompletion = () => {
      if (serverClosed && handlersFinished) {
        const hasError = !!serverCloseError || !!handlersError;
        performExit(hasError ? 1 : 0);
      }
    };

    // The app's own shutdown runs after the last request has finished, so a
    // flush sees every write; the deadline above still bounds it.
    const runAfterServerClose = async (): Promise<void> => {
      try {
        await options.afterServerClose?.();
      } catch (err) {
        serverCloseError = err as Error;
        console.error("[bascik] Error in hooks.shutdown:", err);
      }
    };

    try {
      options.server.close((err) => {
        if (err) {
          serverCloseError = err;
          console.error("Error closing server:", err);
        }
        const closed = () => {
          serverClosed = true;
          checkCompletion();
        };
        if (options.afterServerClose) void runAfterServerClose().then(closed);
        else closed();
      });
    } catch (err) {
      serverClosed = true;
      serverCloseError = err as Error;
      checkCompletion();
    }

    let handlersPromise: Promise<void>;
    try {
      handlersPromise = Promise.resolve(
        shutdownHandlersRunner({ signal: shutdownSignal }),
      );
    } catch (err) {
      handlersPromise = Promise.reject(err);
    }

    handlersPromise
      .then(() => {
        handlersFinished = true;
        checkCompletion();
      })
      .catch((err) => {
        handlersFinished = true;
        handlersError = err;
        console.error("[bascik] Error running shutdown handlers:", err);
        checkCompletion();
      });
  };
};

export const setServerHealthState = (state: ServerHealthState): void => {
  serverHealthState = state;
};

export const getServerHealthState = (): ServerHealthState => {
  return serverHealthState;
};

export const isHealthEndpoint = (pathname: string): boolean => {
  return (
    pathname === "/_health" ||
    pathname === "/_health/ready" ||
    pathname === "/_health/live"
  );
};

export const handleHealthCheck = (
  pathname: string = "/_health",
): {
  status: number;
  headers: Record<string, string>;
  body: string;
} => {
  const isLiveCheck = pathname === "/_health/live";
  // For liveness, as long as process is up, return 200
  if (isLiveCheck) {
    return {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store, no-cache, must-revalidate",
      },
      body: JSON.stringify({ status: "alive" }),
    };
  }

  // Readiness / general health check: returns 200 only when ready
  const isReady = serverHealthState === "ready";
  const status = isReady ? 200 : 503;
  return {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, no-cache, must-revalidate",
    },
    body: JSON.stringify({
      status: isReady ? "ok" : serverHealthState,
      ready: isReady,
    }),
  };
};
