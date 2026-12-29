import { resolve } from "node:path";
import type { BascikResponse } from "./server.ts";
import {
  nativeClock,
  type FrameworkClock,
  type IntervalHandle,
} from "./clock.ts";
import { eventEmitter } from "./events.ts";
import type { ErrorEventCode } from "./event-stream.ts";

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000;
export const DEFAULT_MAX_SSE_CONNECTIONS = 200;

export interface SseBuildError {
  message: string;
  /** What failed, as the `error` event names it (event-stream.ts). */
  code?: ErrorEventCode;
  file?: string;
  line?: number;
  column?: number;
}

export interface SseClient {
  id: number;
  res: BascikResponse;
  openPagePath?: string | null;
  /** Whether the tab shows the errors of this page, named by its source file. */
  showsErrorsOf: (sourcePath: string) => boolean;
  /** The source files (resolved paths) whose errors were sent to the tab since it loaded. */
  shownErrorsOf: Set<string>;
  /**
   * The tab's page was stored while the tab shows an error of its file. The
   * tab reloads when that build ends: see `broadcastError` for one that fails.
   */
  hasNewerPage: boolean;
  isDraining: boolean;
  lastActive: number;
  /** Bound to keep `isDraining` in sync with a single drain subscription. */
  drainListener: () => void;
}

export interface SseManagerOptions {
  heartbeatIntervalMs?: number;
  maxConnections?: number;
  clock?: FrameworkClock;
}

/**
 * When the dev server last took in a changed static asset (a stylesheet,
 * script or image under the pages folder), on this process's monotonic clock,
 * or null when none has changed since it started.
 *
 * Rule: a page reloads when it connects after a static asset change that
 * landed after the page began to load. The `reload` sent at the change only
 * reaches pages connected at that moment; a page whose stylesheet request was
 * answered before the copy landed, but whose connection opened after that
 * reload went out, heard nothing and kept the old CSS. So every connection is
 * told how long ago the last change landed (`assets <ms>`), and a page that
 * has been loading for longer than that reloads.
 *
 * Recorded when `asset-changed` is emitted, which is after the new bytes are
 * in the output folder: recording late only makes a page that loaded just
 * after the copy reload once more, never leaves a stale page.
 */
let lastStaticAssetChangeAt: number | null = null;

/** Opaque to the browser. Equal means no asset changed since the HTML response. */
export const staticAssetVersion = (): string | null =>
  lastStaticAssetChangeAt === null ? null : String(lastStaticAssetChangeAt);

export const recordStaticAssetChange = (now = performance.now()): void => {
  lastStaticAssetChangeAt = now;
};

/** Whole milliseconds since the last static asset change, rounded down, or null. */
export const staticAssetChangeAgeMs = (
  now = performance.now(),
): number | null =>
  lastStaticAssetChangeAt === null
    ? null
    : Math.max(0, Math.floor(now - lastStaticAssetChangeAt));

/** For tests: forget the last static asset change. */
export const resetStaticAssetChangeForTesting = (): void => {
  lastStaticAssetChangeAt = null;
};

export class SseManager {
  private heartbeatIntervalMs: number;
  private maxConnections: number;
  private clients = new Map<number, SseClient>();
  private nextClientId = 1;
  private heartbeatTimer: IntervalHandle | null = null;
  private generation = 0;
  private clock: FrameworkClock;
  private destroyed = false;
  /**
   * This manager's own id, sent with every connected message. A page that
   * reconnects to the same manager, with its page's version unchanged, has
   * missed nothing and does not reload; a new id means the server started
   * again, so the page reloads.
   */
  public readonly boot = crypto.randomUUID().replaceAll("-", "");
  private buildErrorListener: (
    errPayload: SseBuildError,
    pages?: string[],
  ) => void;

  constructor(options: SseManagerOptions = {}) {
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.maxConnections = options.maxConnections ?? DEFAULT_MAX_SSE_CONNECTIONS;
    this.clock = options.clock ?? nativeClock;
    // One owner for error publication. The server no longer registers a
    // broadcast handler per connection; the manager subscribes once and routes
    // a build-error to the clients it concerns.
    this.buildErrorListener = (errPayload, pages) => {
      this.broadcastError(errPayload, pages);
    };
    eventEmitter.on("build-error", this.buildErrorListener);
    this.startHeartbeat();
  }

  public getNextGeneration(): number {
    return ++this.generation;
  }

  public get currentGeneration(): number {
    return this.generation;
  }

  /**
   * `version` is the stored version of the client's page, sent with the
   * connected message so a page that loaded before its rebuild reloads.
   * `showsErrorsOf` limits page errors to the client's own page.
   */
  public addClient(
    res: BascikResponse,
    openPagePath?: string | null,
    version?: string | null,
    showsErrorsOf: SseClient["showsErrorsOf"] = () => true,
    loadedAssets?: string | null,
  ): SseClient | null {
    if (this.destroyed) {
      return null;
    }
    if (this.isAtCapacity) {
      // The server checks `isAtCapacity` before committing its 200, so this
      // branch is the backstop for a caller that did not. A response whose
      // headers are already sent cannot become a 503; end it so the client
      // sees the stream close (EventSource retries) instead of an open 200
      // stream that never carries an event.
      try {
        if (!res.headersSent) {
          res.respond(503, { "content-type": "text/plain; charset=utf-8" });
          res.end("Too Many SSE Connections");
        } else {
          res.end();
        }
      } catch {}
      return null;
    }

    // Each connection owns exactly one drain subscription. It is removed by
    // `removeClient`, so a stalled writable can never accumulate listeners
    // across a burst of backpressured writes. Stream close is handled by the
    // server handler, which calls `removeClient` to keep open-page tracking
    // and the client map balanced.
    const client: SseClient = {
      id: this.nextClientId++,
      res,
      openPagePath: openPagePath ?? null,
      showsErrorsOf,
      shownErrorsOf: new Set(),
      hasNewerPage: false,
      isDraining: false,
      lastActive: this.clock.now(),
      drainListener: () => {},
    };
    const drainListener = () => {
      client.isDraining = false;
    };
    client.drainListener = drainListener;
    try {
      res.on("drain", drainListener);
    } catch {}
    this.clients.set(client.id, client);

    // Send initial connected payload
    this.send(
      client,
      `data: connected${version ? ` ${version}` : ""} boot=${this.boot}\n\n`,
    );
    // Then how long ago the static assets last changed, so a page that began
    // loading before that change reloads (see recordStaticAssetChange).
    const assetAge = staticAssetChangeAgeMs();
    if (assetAge !== null && loadedAssets !== staticAssetVersion())
      this.send(client, `data: assets ${assetAge}\n\n`);

    return client;
  }

  public removeClient(id: number): void {
    const client = this.clients.get(id);
    if (client) {
      this.clients.delete(id);
      // Return the single drain subscription. Without this a burst of false
      // writes (or many open/reconnect cycles) would leak listeners.
      try {
        client.res.off("drain", client.drainListener);
      } catch {}
    }
  }

  public send(client: SseClient, data: string): boolean {
    if (this.destroyed || client.res.destroyed) {
      this.removeClient(client.id);
      return false;
    }
    // Stop adding frames to a stalled writable until it actually drains. The
    // single drainListener clears the flag, after which the next write resumes.
    if (client.isDraining) {
      return false;
    }
    try {
      const ok = client.res.write(data);
      // Node writables return `false` only when the internal buffer exceeds
      // highWaterMark; `undefined` (test doubles) means success.
      if (ok === false) {
        // Backpressure: keep isDraining true until the single drain listener
        // fires. Do not refresh lastActive, so the heartbeat reap threshold
        // stays meaningful.
        client.isDraining = true;
      } else {
        // Only a successful write proves the client is actually receiving
        // data. A failed write (backpressure) must not refresh activity, or
        // the periodic heartbeat tick would perpetually reset the stall
        // clock and the drain-reap threshold below could never trip.
        client.lastActive = this.clock.now();
      }
      return ok;
    } catch {
      this.removeClient(client.id);
      try {
        client.res.close();
      } catch {}
      return false;
    }
  }

  public broadcastReload(
    relativePagePath?: string,
    matchHttpPath?: (openPage: string, targetPage: string) => boolean,
  ): void {
    if (this.destroyed) return;
    const gen = this.getNextGeneration();
    for (const client of this.clients.values()) {
      if (client.res.destroyed) {
        this.removeClient(client.id);
        continue;
      }
      if (relativePagePath && client.openPagePath && matchHttpPath) {
        if (!matchHttpPath(client.openPagePath, relativePagePath)) {
          continue;
        }
      }
      this.send(client, `data: reload ${gen}\n\n`);
    }
  }

  public sendReload(client: SseClient): void {
    client.shownErrorsOf.clear();
    client.hasNewerPage = false;
    this.send(client, `data: reload ${this.getNextGeneration()}\n\n`);
  }

  /** `pages` are the source files of the pages it is about, if any. */
  public sendError(
    client: SseClient,
    error: SseBuildError,
    pages: string[] = [],
  ): void {
    for (const page of pages) client.shownErrorsOf.add(resolve(page));
    this.send(client, `event: build-error\ndata: ${JSON.stringify(error)}\n\n`);
  }

  /**
   * Sends an error to the tabs that show one of `pages`, the source files of
   * the pages it stopped: those tabs reload when the page is mended, which
   * takes the overlay away. An error that is not about pages (an exec
   * script) goes to every tab.
   *
   * A tab whose own page was stored by the build that failed reloads instead,
   * and is told the error, which still stands, when it connects again.
   */
  public broadcastError(error: SseBuildError, pages?: string[]): void {
    if (this.destroyed) return;
    for (const client of this.clients.values()) {
      const shown = pages?.filter(client.showsErrorsOf);
      if (shown?.length === 0) continue;
      if (shown && client.hasNewerPage) this.sendReload(client);
      else this.sendError(client, error, shown);
    }
  }

  public heartbeat(): void {
    if (this.destroyed) return;
    const comment = ": ping\n\n";
    for (const client of this.clients.values()) {
      if (client.res.destroyed) {
        this.removeClient(client.id);
        continue;
      }
      // If client is still stalled in drain for multiple heartbeats, close it
      if (
        client.isDraining &&
        this.clock.now() - client.lastActive > this.heartbeatIntervalMs * 2
      ) {
        try {
          client.res.close();
        } catch {}
        this.removeClient(client.id);
        continue;
      }
      this.send(client, comment);
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer || this.destroyed) return;
    this.heartbeatTimer = this.clock.setInterval(() => {
      this.heartbeat();
    }, this.heartbeatIntervalMs);
    (this.heartbeatTimer as unknown as NodeJS.Timeout).unref?.();
  }

  public get activeClientCount(): number {
    return this.clients.size;
  }

  /** True when a new connection would be refused (`maxConnections` reached). */
  public get isAtCapacity(): boolean {
    return this.clients.size >= this.maxConnections;
  }

  public destroy(): void {
    if (this.heartbeatTimer) {
      this.clock.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    eventEmitter.removeListener("build-error", this.buildErrorListener);
    if (this.destroyed) return;
    for (const client of this.clients.values()) {
      try {
        client.res.off("drain", client.drainListener);
      } catch {}
      // Use res.close() unconditionally on shutdown destroy so that the
      // underlying transport (HTTP/1.1 keep-alive socket or HTTP/2 stream)
      // is immediately terminated rather than lingering until idle timeout.
      try {
        client.res.close();
      } catch {}
    }
    this.clients.clear();
    this.destroyed = true;
  }
}
