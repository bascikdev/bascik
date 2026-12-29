import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { listenError } from "./listen-errors.ts";
import { epochNow, liveReloadVersionOf, stampServedAt } from "./live-reload.ts";
import type { StoredPage } from "./stored-page.ts";
import {
  EVENT_STREAM_PATH,
  attachEventStreamClient,
  closeEventStreamClients,
  eventStreamAtCapacity,
} from "./event-stream.ts";
import { pipeline } from "node:stream/promises";
import http2 from "node:http2";
import { basename, extname, resolve, sep } from "node:path";
import { folderPrefix, isSameOrInside } from "./path-containment.ts";
import { isNoSuchFileError } from "./fs-errors.ts";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  createServer as createNetServer,
  Server as NodeNetServer,
} from "node:net";
import type { Server as NetServer } from "node:net";
import type { BascikConfigOptions } from "./types.ts";
import { mem } from "./mem.ts";
import { BascikConfig, shouldLog } from "./config.ts";
import { formatServerOrigin, parsePort } from "./server-address.ts";
import {
  eventEmitter,
  registerShutdownHandler,
  runShutdownHandlers,
} from "./events.ts";
import { handOverSignals, STOP_SIGNALS } from "./exit-stoppers.ts";
import { getHttpPath } from "./paths.ts";
import { cspHeadersForPage } from "./csp-header-node.ts";
import { MIME_MAP } from "./mime.ts";
import {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  executeServerScriptPlan,
  streamServerScripts,
} from "./server-scripts.ts";
import { createResponseSink } from "./response-sink.ts";
import { getBootPageHtml } from "./boot-page.ts";
import { getBootFailure } from "./boot-failure.ts";
import { devRouteGraphResponse, ROUTE_GRAPH_PATH } from "./route-graph-dev.ts";
import {
  contentRange,
  ifRangeAllows,
  parseByteRange,
  unsatisfiedContentRange,
  type ByteRange,
} from "./byte-range.ts";
import { formatDuration } from "./format.ts";
import {
  colorStatus,
  stderr as colorErr,
  stdout as colorOut,
} from "./colors.ts";
import { stripBasePath, withBasePath } from "./base-path.ts";
import { ServerScriptError } from "./build-error.ts";
import {
  getEncodedEtag,
  resolveCacheControl,
  negotiateCompression,
  matchesIfNoneMatch,
  getStaticDelivery,
  clearCompressedRepresentationCache,
  isCompressibleMime,
  COMPRESSION_MIN_BYTES,
  type StreamedStaticDelivery,
} from "./caching.ts";

import {
  RateLimiter,
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  DEFAULT_RATE_LIMIT_MAX,
} from "./rate-limit.ts";
import {
  setServerHealthState,
  getServerHealthState,
  isHealthEndpoint,
  handleHealthCheck,
  DEFAULT_DRAIN_TIMEOUT_MS,
  MAX_PORT_INCREMENTS,
  createGracefulShutdownHandler,
} from "./server-lifecycle.ts";
import { SseManager, staticAssetVersion } from "./sse.ts";
import { apiRouteRegistry } from "./server-api.ts";
import {
  checkAllowedHostDetail,
  createRefusedHostWarner,
  effectiveAllowedHosts,
  hostGuardMessage,
} from "./host-guard.ts";
import { setUnhandledRejectionPolicy } from "./crash-policy.ts";
import { isApiPathname } from "./api-routes.ts";
import {
  InvalidApiPathError,
  isPrivatePathname,
  routeCouldServe,
} from "./route-matching.ts";
import {
  resolveResponseSecurity,
  type ResponseSecurity,
} from "./web-response.ts";
import {
  createWebRequest,
  getRightmostHeaderValue,
  requestOrigin,
} from "./api-runtime.ts";
import { NODE_PLATFORM } from "./request-execution.ts";

export {
  setServerHealthState,
  getServerHealthState,
  isHealthEndpoint,
  handleHealthCheck,
};

/** The event stream's clients are closed at shutdown; registered with the first one. */
let eventStreamShutdownRegistered = false;

// ─── SSE live-reload manager ──────────────────────────────────────────────────
// Constructed lazily so its heartbeat timer is never created as an import-time
// side effect; the timer only starts once the dev server actually handles its
// first live-reload connection.
let activeSseManager: SseManager | null = null;

export const getSseManager = (): SseManager => {
  if (!activeSseManager) {
    activeSseManager = new SseManager();
    registerShutdownHandler(() => {
      resetSseManager();
    });
  }
  return activeSseManager;
};

/** For testing or reconfiguration: reset the active SSE manager. */
export const resetSseManager = (): void => {
  if (activeSseManager) {
    activeSseManager.destroy();
    activeSseManager = null;
  }
};

import { makeEtag } from "./names.ts";

// ─── Security headers sent on every response ──────────────────────────────────
// `security.headers` / `security.hsts` / `security.privateDynamicPages`,
// resolved by the portable builder every host shares (web-response.ts).
// Re-resolved only when the config object changes, so a request pays one
// identity check.
let resolvedSecurity: {
  source: BascikConfigOptions["security"] | undefined;
  value: ResponseSecurity;
} | null = null;

export const getResponseSecurity = (): ResponseSecurity => {
  const source = BascikConfig.security;
  if (resolvedSecurity === null || resolvedSecurity.source !== source)
    resolvedSecurity = { source, value: resolveResponseSecurity(source) };
  return resolvedSecurity.value;
};

export const getSecurityHeaders = (
  req?: BascikRequest,
): Record<string, string> => {
  const security = getResponseSecurity();
  const isHttps =
    req && req.headers
      ? req.headers[":scheme"] === "https" ||
        (BascikConfig.http.trustProxy === true &&
          getRightmostHeaderValue(
            req.headers["x-forwarded-proto"],
          )?.toLowerCase() === "https")
      : false;
  if (
    security.hsts !== null &&
    (isHttps || (BascikConfig.isProdServer && BascikConfig.http.tls.enabled))
  ) {
    return {
      ...security.headers,
      "strict-transport-security": security.hsts,
    };
  }
  return { ...security.headers };
};

// Weak stat-based ETag for static files: no extra file read needed
/**
 * Cache-Control for a static page with no policy of its own: the browser may
 * keep it but must check with the server before each use, so a deploy shows
 * at once and an unchanged page costs a 304.
 */
const PAGE_CACHE_CONTROL = "public, max-age=0, must-revalidate";

export const makeStatEtag = (mtimeMs: number, size: number): string =>
  `W/"${mtimeMs.toString(36)}-${size.toString(36)}"`;

// ─── Per-IP rate limiting ─────────────────────────────────────────────────────
export const RATE_WINDOW_MS = DEFAULT_RATE_LIMIT_WINDOW_MS;
export const RATE_MAX_REQUESTS = DEFAULT_RATE_LIMIT_MAX;

let activeRateLimiter: RateLimiter | null = null;

export const getActiveRateLimiter = (): RateLimiter => {
  if (!activeRateLimiter) {
    const rateLimitConfig = BascikConfig.http.rateLimit;
    const windowMs =
      typeof rateLimitConfig === "object" && rateLimitConfig?.window
        ? rateLimitConfig.window
        : DEFAULT_RATE_LIMIT_WINDOW_MS;
    const max =
      typeof rateLimitConfig === "object" && rateLimitConfig?.max
        ? rateLimitConfig.max
        : DEFAULT_RATE_LIMIT_MAX;
    const maxTrackedIps =
      typeof rateLimitConfig === "object"
        ? rateLimitConfig?.maxTrackedIps
        : undefined;
    activeRateLimiter = new RateLimiter({
      windowMs,
      max,
      maxTrackedIps,
      warn: (message) => {
        if (shouldLog(BascikConfig.logging.level ?? "info", "warn"))
          console.warn(message);
      },
    });
    activeRateLimiter.startSweep();
    registerShutdownHandler(() => {
      resetActiveRateLimiter();
      clearCompressedRepresentationCache();
    });
  }
  return activeRateLimiter;
};

/** For testing or reconfiguration: reset active rate limiter */
export const resetActiveRateLimiter = (): void => {
  if (activeRateLimiter) {
    activeRateLimiter.destroy();
    activeRateLimiter = null;
  }
  clearCompressedRepresentationCache();
};

export const isRateLimited = (ip: string): boolean => {
  return getActiveRateLimiter().isRateLimited(ip);
};

export interface BascikRequest {
  method: string;
  path?: string;
  headers: Record<string, string | string[] | undefined>;
  remoteIp: string;
  rawStream?: any;
}

export interface BascikResponse {
  headersSent: boolean;
  destroyed: boolean;
  writable: NodeJS.WritableStream;
  respond(status: number, headers: Record<string, string | number>): void;
  write(chunk: string | Buffer): boolean;
  end(chunk?: string | Buffer): void;
  close(code?: number): void;
  on(event: "close" | "drain" | "finish", cb: () => void): void;
  off(event: "close" | "drain" | "finish", cb: () => void): void;
  /**
   * The request body was rejected before it was read to the end (over
   * `http.maxBodySize`). Called once, when the body is rejected: usually
   * before `respond`, but after it when a response streams the request body
   * back and the limit trips mid-stream. The transport keeps reading
   * and discarding the unread body, within its caps, so the client finishes
   * its upload and reads the response instead of hitting EPIPE/ECONNRESET;
   * then HTTP/1.x closes the connection and HTTP/2 ends only this stream.
   * Optional so test doubles and non-socket transports need not implement it.
   */
  lingerClose?(): void;
}

export const isNetworkResetError = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException)?.code;
  return (
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    code === "ECANCELED" ||
    code === "ERR_HTTP2_STREAM_CANCEL" ||
    code === "ERR_HTTP2_INVALID_STREAM" ||
    code === "ERR_HTTP2_INVALID_SESSION" ||
    code === "ERR_STREAM_WRITE_AFTER_END" ||
    code === "ERR_STREAM_DESTROYED" ||
    code === "ERR_STREAM_ALREADY_FINISHED"
  );
};

const DEFAULT_500_BODY = Buffer.from(
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>500 Internal Server Error</title></head><body><h1>Internal Server Error</h1></body></html>',
  "utf8",
);

export const onError = (
  error: unknown,
  res: BascikResponse,
  req?: BascikRequest,
  priorStatus?: number,
  /** When the request arrived (`epochNow`), so a dev 500 page can say so. */
  servedAt?: number,
): number | void => {
  // Client disconnected mid-request: not a server bug, nothing to respond to.
  if (isNetworkResetError(error)) return STATUS_CLIENT_CLOSED;
  const secHeaders = getSecurityHeaders(req);

  if (error instanceof ServerScriptError) console.error(error.message);
  else console.error("Request/Stream error:", error);

  try {
    if (!res.headersSent) {
      if (isNoSuchFileError(error)) {
        res.respond(404, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Not Found");
        return 404;
      } else {
        // Try serving custom 500 page from memory store
        let custom500Page: any = undefined;
        try {
          custom500Page = mem.getPageExact("/500");
        } catch {
          // Guard against recursion if lookup throws
        }

        let bodyBuf: Buffer = custom500Page?.content ?? DEFAULT_500_BODY;
        if (servedAt !== undefined && !BascikConfig.isProdServer)
          bodyBuf = stampServedAt(bodyBuf, servedAt);
        res.respond(500, {
          "content-type": "text/html; charset=utf-8",
          "content-length": bodyBuf.byteLength,
          "cache-control": "private, no-store",
          ...secHeaders,
        });
        res.end(bodyBuf);
        return 500;
      }
    }
  } catch (respondErr) {
    console.error("Error responding to stream/request:", respondErr);
    try {
      if (!res.headersSent) {
        res.respond(500, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "private, no-store",
          ...secHeaders,
        });
      }
      res.end(DEFAULT_500_BODY);
      return 500;
    } catch (endErr) {
      console.error("Error ending stream/request:", endErr);
      return 500;
    }
  }

  if (res.headersSent) {
    if (isPeerAbort(error)) return STATUS_CLIENT_CLOSED;
    return priorStatus ?? 500;
  }
  return 500;
};

/**
 * The peer went away while a committed body was in flight: not a server
 * fault. Decided from the error code only, never from `res.destroyed`, because
 * `pipeline` destroys the transport on a read failure too and that must still
 * surface as an error.
 */
const isPeerAbort = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException)?.code;
  return (
    isNetworkResetError(err) ||
    code === "ERR_STREAM_PREMATURE_CLOSE" ||
    code === "ERR_STREAM_UNABLE_TO_PIPE"
  );
};

interface StreamedAssetContext {
  req: BascikRequest;
  res: BascikResponse;
  isHead: boolean;
  mimeType: string;
  cacheControlVal: string;
  secHeaders: Record<string, string>;
  /** The request's `Range` header on a GET, or undefined (finding 34). */
  rangeHeader: string | undefined;
}

/**
 * The byte range to answer for a static file, `"unsatisfiable"` for a 416,
 * or undefined for the whole file: a single `bytes=` range on a GET whose
 * `If-Range`, if any, names this exact version (audit 159 finding 34).
 */
const selectByteRange = (
  req: BascikRequest,
  rangeHeader: string | undefined,
  size: number,
  etag: string,
): ByteRange | "unsatisfiable" | undefined => {
  if (!rangeHeader) return undefined;
  const ifRange = req.headers["if-range"];
  if (!ifRangeAllows(typeof ifRange === "string" ? ifRange : undefined, etag))
    return undefined;
  return parseByteRange(rangeHeader, size);
};

/**
 * Access-log status for a response whose peer went away (before or after
 * headers). Nginx's convention; it never reaches the wire.
 */
const STATUS_CLIENT_CLOSED = 499;

/**
 * Deliver a large static asset from one opened file handle (prompt 140).
 *
 * Contract:
 * - Headers carry the weak validator and `content-length` from the handle's
 *   own `fstat`, so validator and framing describe the streamed inode.
 * - `HEAD` and a matching weak `If-None-Match` are answered before any read
 *   stream exists; the handle is closed immediately.
 * - The body is `fd.createReadStream({ start: 0, end: size - 1 })` piped
 *   through `pipeline`, so socket backpressure governs reads, memory stays at
 *   the stream high-water mark, and the read is clamped to the advertised
 *   `content-length`. A file that grows under the open handle therefore never
 *   pushes bytes past the framing (which would poison an HTTP/1.1 keep-alive
 *   connection). A file that shrinks yields fewer bytes than advertised: that
 *   is detected by comparing `bytesRead` with `size` and treated as a
 *   server-side truncation.
 * - A read error before headers is a 500. A read error or truncation after
 *   headers destroys the transport (mirrors prompt 110: a committed response
 *   is never silently completed as a short body). On HTTP/2 the stream is
 *   closed with `NGHTTP2_INTERNAL_ERROR` so the peer sees a server fault,
 *   not a cancel.
 * - The handle closes on every path: success, error, and client abort. The
 *   read stream is created with `autoClose: false` so the delivery owns the
 *   single close, and `pipeline` destroys the read side on either end failing.
 * - Every failure is logged at most once, here, and never rethrown: the
 *   returned status is the single record for the access log (499 when the
 *   peer went away, 500 for a server-side fault after headers).
 *
 * Returns the status for access logging.
 */
const serveStreamedAsset = async (
  delivery: StreamedStaticDelivery,
  ctx: StreamedAssetContext,
): Promise<number> => {
  const {
    req,
    res,
    isHead,
    mimeType,
    cacheControlVal,
    secHeaders,
    rangeHeader,
  } = ctx;
  const httpCache = BascikConfig.http.httpCache !== false;
  try {
    if (res.destroyed) {
      return STATUS_CLIENT_CLOSED;
    }

    if (
      httpCache &&
      matchesIfNoneMatch(req.headers["if-none-match"], delivery.etag)
    ) {
      res.respond(304, {
        etag: delivery.etag,
        "cache-control": cacheControlVal,
        vary: "Accept-Encoding",
        ...secHeaders,
      });
      res.end();
      return 304;
    }

    const headers: Record<string, string | number> = {
      "content-type": mimeType,
      "cache-control": cacheControlVal,
      vary: "Accept-Encoding",
      "content-length": delivery.size,
      "accept-ranges": "bytes",
      ...secHeaders,
    };
    if (httpCache) {
      headers["etag"] = delivery.etag;
    }

    if (isHead) {
      res.respond(200, headers);
      res.end();
      return 200;
    }

    const range = selectByteRange(
      req,
      rangeHeader,
      delivery.size,
      delivery.etag,
    );
    if (range === "unsatisfiable") {
      res.respond(416, {
        "content-range": unsatisfiedContentRange(delivery.size),
        ...secHeaders,
      });
      res.end();
      return 416;
    }
    const status = range ? 206 : 200;
    const start = range?.start ?? 0;
    const end = range?.end ?? delivery.size - 1;
    const length = end - start + 1;
    if (range) {
      headers["content-range"] = contentRange(range, delivery.size);
      headers["content-length"] = length;
    }

    // Own the read stream before committing headers so an open failure can
    // still become a clean 500 rather than a truncated 200. The read range is
    // clamped to the advertised length: EOF is not the framing, `size` is.
    const fileStream = delivery.fd.createReadStream({
      start,
      end,
      autoClose: false,
    });
    res.respond(status, headers);
    if (res.destroyed) {
      // The peer vanished as headers committed; nothing to write to.
      fileStream.destroy();
      return STATUS_CLIENT_CLOSED;
    }
    try {
      await pipeline(fileStream, res.writable);
    } catch (err) {
      // Headers are committed. A peer abort (reset, or the transport closing
      // under the pipeline) is not a server fault. Anything else must not
      // leave a short body that looks complete: destroy the transport so the
      // client sees a broken response, never a truncated 200.
      if (isPeerAbort(err)) return STATUS_CLIENT_CLOSED;
      console.error("[bascik] streamed asset read failed after headers:", err);
      res.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
      return 500;
    }
    if (fileStream.bytesRead !== length) {
      // The file shrank under the open handle: the read range ended early and
      // `pipeline` finished the transport with fewer bytes than advertised.
      // Destroy it so the client sees a broken response rather than a short
      // body it might treat as complete.
      console.error(
        `[bascik] streamed asset truncated after headers: ${req.path} advertised ${length} bytes, read ${fileStream.bytesRead}`,
      );
      res.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
      return 500;
    }
    return status;
  } catch (err) {
    if (!res.headersSent && !res.destroyed) {
      res.respond(500, {
        "content-type": "text/plain; charset=utf-8",
        ...secHeaders,
      });
      res.end("Internal Server Error");
      return 500;
    }
    if (isPeerAbort(err)) return STATUS_CLIENT_CLOSED;
    // Headers are committed (or the peer is gone) and this is not a peer
    // abort: log once here and make sure the transport is torn down.
    console.error("[bascik] streamed asset failed after headers:", err);
    if (!res.destroyed) res.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
    return 500;
  } finally {
    await delivery.close();
  }
};

/**
 * The request path as the access log prints it: the query string is replaced
 * by `?…`, so a token passed as `?token=` (an EventSource cannot set headers)
 * never reaches the terminal or a log file. The marker still shows that the
 * request had a query.
 */
export const accessLogPath = (path: string | undefined): string => {
  if (path === undefined) return "undefined";
  const queryAt = path.search(/[?#]/);
  if (queryAt === -1) return path;
  return path[queryAt] === "?"
    ? `${path.slice(0, queryAt)}?…`
    : path.slice(0, queryAt);
};

// The dev server names each refused host once per process in the terminal
// (capped), with the config that allows it. The 403 body never does. Made on
// first use: host-guard.ts and this module import each other indirectly.
let refusedHostWarner: ReturnType<typeof createRefusedHostWarner> | undefined;
const warnRefusedHost: ReturnType<typeof createRefusedHostWarner> = (
  ...args
) => {
  refusedHostWarner ??= createRefusedHostWarner((message) =>
    console.warn(`${colorErr.tag("warn", "[bascik] warning:")} ${message}`),
  );
  refusedHostWarner(...args);
};

/** The page path a request path asks for: `/about.html` is `/about`, `/index` is `/`. */
const toPagePath = (pathname: string): string => {
  const clean = pathname.replace(/\.html$/i, "");
  return clean === "/index" ? "/" : clean.replace(/\/index$/, "/");
};

/**
 * The stored page a request path names, without the 404 fallback. The literal
 * path comes first, then its page path, then the path without `.html`, then
 * that with its trailing slash toggled, so `/blog` and `/blog/` both find
 * `pages/blog/index.html`.
 */
const findPage = (pathname: string): StoredPage | undefined => {
  const clean = pathname.replace(/\.html$/i, "");
  return (
    mem.getPageExact(pathname) ??
    mem.getPageExact(toPagePath(pathname)) ??
    mem.getPageExact(clean) ??
    mem.getPageExact(clean.endsWith("/") ? clean.slice(0, -1) : `${clean}/`)
  );
};

export const createRequestHandler = () => {
  const distDir = resolve(BascikConfig.directory.out);
  const distDirPrefix = folderPrefix(distDir);

  return async (req: BascikRequest, res: BascikResponse) => {
    const start = performance.now();
    const servedAt = epochNow();
    let responseStatus = 0;
    const secHeaders = getSecurityHeaders(req);

    const logAccess = () => {
      if (responseStatus === 0) return;
      const logging = BascikConfig.logging;
      if (logging.requests === false) return;
      if (!shouldLog(logging.level ?? "info", "info")) return;
      const elapsed = performance.now() - start;
      const method = req.method;
      // Skip noisy SSE keep-alive pings and health checks
      const cleanPath = req.path?.split(/[?#]/)[0];
      if (cleanPath === withBasePath("/bascik-live-reload", BascikConfig.base))
        return;
      if (cleanPath === withBasePath(EVENT_STREAM_PATH, BascikConfig.base))
        return;
      if (isHealthEndpoint(cleanPath ?? "")) return;
      console.log(
        `${colorOut.bold(String(method))} ${accessLogPath(req.path)} ${colorStatus(responseStatus)} ${colorOut.dim(formatDuration(elapsed))}`,
      );
    };

    try {
      if (!req.path) {
        responseStatus = 400;
        res.respond(400, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        return res.end("Bad Request");
      }

      // Parse the request pathname once so routing decisions are never
      // confused by query strings or fragments (e.g. /style.css?v=1 or /about#section).
      const rawPathname = req.path.split(/[?#]/)[0];
      let pathname = rawPathname;
      try {
        pathname = decodeURIComponent(rawPathname);
      } catch {
        responseStatus = 400;
        res.respond(400, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Bad Request");
        return;
      }

      // Gap 1: Null byte and control characters check
      if (pathname.includes("\0") || /[\r\n\t]/.test(pathname)) {
        responseStatus = 400;
        res.respond(400, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Bad Request");
        return;
      }

      // ── Health endpoint check (/_health, /_health/ready, /_health/live) ─
      // Un-rate-limited, un-cached, and checked before other routing
      if (isHealthEndpoint(pathname)) {
        const isHead = req.method === "HEAD";
        if (req.method !== "GET" && !isHead) {
          responseStatus = 405;
          if (
            res.writable &&
            typeof (res.writable as any).resume === "function"
          ) {
            try {
              (res.writable as any).resume();
            } catch {}
          }
          res.respond(405, {
            allow: "GET, HEAD",
            "content-type": "text/plain; charset=utf-8",
            ...secHeaders,
          });
          res.end("Method Not Allowed");
          return;
        }
        const health = handleHealthCheck(pathname);
        responseStatus = health.status;
        res.respond(health.status, {
          ...health.headers,
          ...secHeaders,
        });
        return res.end(isHead ? undefined : health.body);
      }

      // ── Rate limiting ────────────────────────────────────────────────────
      if (
        BascikConfig.isProdServer &&
        BascikConfig.http.rateLimit !== false &&
        isRateLimited(req.remoteIp)
      ) {
        responseStatus = 429;
        res.respond(429, {
          // The configured window, in whole seconds (delay-seconds, RFC 9110
          // 10.2.3): by then every request counted against the client has
          // left the sliding window.
          "retry-after": String(
            Math.ceil(getActiveRateLimiter().windowMs / 1000),
          ),
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Too Many Requests");
        return;
      }

      // ── Path traversal guard for all requests ────────────────────────────
      if (
        pathname.includes("/../") ||
        pathname.startsWith("../") ||
        pathname.endsWith("/..") ||
        pathname === ".."
      ) {
        responseStatus = 400;
        res.respond(400, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Bad Request");
        return;
      }

      // ── http.allowedHosts (DNS rebinding and cross-site writes) ─────────
      // After the health check, so probes that address the server by IP
      // keep working; before everything else, pages and API routes alike.
      // Unset, the dev server checks its default (local names and IP
      // addresses) and `bascik --server` checks nothing.
      const configuredHosts = BascikConfig.http.allowedHosts;
      const hostRefusalDetail = checkAllowedHostDetail(
        req,
        effectiveAllowedHosts(
          configuredHosts,
          BascikConfig.isProdServer,
          BascikConfig.http.hostname,
        ),
        BascikConfig.http.trustProxy === true,
      );
      if (hostRefusalDetail) {
        const hostRefusal = hostRefusalDetail.reason;
        if (!BascikConfig.isProdServer)
          warnRefusedHost(hostRefusalDetail, configuredHosts !== undefined);
        responseStatus = 403;
        if (
          res.writable &&
          typeof (res.writable as any).resume === "function"
        ) {
          try {
            (res.writable as any).resume();
          } catch {}
        }
        res.respond(403, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end(hostGuardMessage(hostRefusal));
        return;
      }

      // Dot segments are private (dist/.bascik/, .env, .git). The one public
      // exception is a leading RFC 8615 /.well-known/ below the site root.
      if (
        isPrivatePathname(
          pathname,
          BascikConfig.base,
          BascikConfig.security?.hideDotfiles !== false,
        )
      ) {
        responseStatus = 404;
        res.respond(404, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Not Found");
        return;
      }

      const baseRelativePathname = stripBasePath(pathname, BascikConfig.base);
      if (baseRelativePathname === null) {
        responseStatus = 404;
        res.respond(404, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Not Found");
        return;
      }

      // ── API route matching and dispatch ──────────────────────────────────
      // Runs before the GET/HEAD method guard so POST, PUT, DELETE, etc. work.
      let apiMatch: ReturnType<typeof apiRouteRegistry.match>;
      try {
        apiMatch = apiRouteRegistry.match(pathname, rawPathname);
      } catch (err) {
        if (!(err instanceof InvalidApiPathError)) throw err;
        responseStatus = 400;
        res.respond(400, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Bad Request");
        return;
      }
      if (apiMatch) {
        responseStatus = await apiRouteRegistry.dispatch(
          req,
          res,
          apiMatch,
          secHeaders,
        );
        return;
      }

      // An unknown path under /api is a missing API route, not a page that
      // only allows GET: answer 404 for every method, as GET already gets.
      // Projects without API routes keep the page behavior (405 + Allow).
      if (
        req.method !== "GET" &&
        req.method !== "HEAD" &&
        apiRouteRegistry.hasRoutes() &&
        isApiPathname(baseRelativePathname)
      ) {
        responseStatus = 404;
        if (
          res.writable &&
          typeof (res.writable as any).resume === "function"
        ) {
          try {
            (res.writable as any).resume();
          } catch {}
        }
        res.respond(404, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Not Found");
        return;
      }

      pathname = baseRelativePathname;

      // ── Method guard: GET and HEAD only ──────────────────────────────────
      const isHead = req.method === "HEAD";
      if (req.method !== "GET" && !isHead) {
        responseStatus = 405;
        if (
          res.writable &&
          typeof (res.writable as any).resume === "function"
        ) {
          try {
            (res.writable as any).resume();
          } catch {}
        }
        res.respond(405, {
          allow: "GET, HEAD",
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        res.end("Method Not Allowed");
        return;
      }

      // ── Route graph (dev only) ───────────────────────────────────────────
      // Before the static asset lookup, which would answer a `.json` path.
      // After the host guard, like every other dev response.
      if (pathname === ROUTE_GRAPH_PATH) {
        const graph = BascikConfig.isProdServer
          ? {
              status: 404,
              headers: { "content-type": "text/plain; charset=utf-8" },
              body: "Not Found",
            }
          : await devRouteGraphResponse();
        responseStatus = graph.status;
        res.respond(graph.status, { ...graph.headers, ...secHeaders });
        return res.end(isHead ? undefined : graph.body);
      }

      // ── Static asset (has extension, not .html) ──────────────────────────
      // `extname` ignores a trailing slash, but `/style.css/` names a
      // directory, not the file: it falls through to the page lookup, which
      // answers 404 like a static host unless a dotted directory page exists.
      // A dotfile (`/.nojekyll`) has no extension to Node's extname; with
      // security.hideDotfiles off it is a static file too, typed by its name.
      const dotfileName =
        BascikConfig.security?.hideDotfiles === false &&
        !pathname.endsWith("/") &&
        !extname(pathname)
          ? basename(pathname)
          : "";
      const ext = (
        extname(pathname) || (dotfileName.startsWith(".") ? dotfileName : "")
      ).toLowerCase();
      // A page name can hold a dot too (`release-1.0.html`, a `[version]`
      // route of `v2.0`, the folder `v1.2/`): when no file has the path and a
      // page does, the request leaves this block for the page lookup.
      // During the dev server's first compile the page may not be in memory
      // yet, so a dotted path with no file and no known file type goes to the
      // page lookup too, which serves the boot page (a missing `.png` stays a
      // 404). The boot page reloads into a 404 if no page lands there.
      const mayBeBootingPage =
        !BascikConfig.isProdServer &&
        (mem.isBooting || Boolean(getBootFailure())) &&
        !MIME_MAP.has(ext);
      staticAsset: if (
        ext &&
        !ext.match(/^\.htm.*$/) &&
        !pathname.endsWith("/")
      ) {
        // Path traversal guard: resolved path must stay inside dist/
        const safePath = pathname.replace(/^\/+/, ""); // strip leading slashes
        const fullPath = resolve(distDir, safePath);
        // isSameOrInside decides; the startsWith on the resolved path repeats
        // the same answer (path-containment.test.ts pins the agreement) in
        // the shape CodeQL's js/path-injection query models as a barrier for
        // the stat and reads below.
        if (
          !isSameOrInside(fullPath, distDir) ||
          fullPath === distDir ||
          !fullPath.startsWith(distDirPrefix)
        ) {
          responseStatus = 400;
          res.respond(400, {
            "content-type": "text/plain; charset=utf-8",
            ...secHeaders,
          });
          res.end("Bad Request");
          return;
        }
        // dist/.bascik holds server script source and adapter output, and
        // with security.hideDotfiles on every dot segment is private. The
        // request-path check above already refuses both; this applies the
        // same rule to the file actually opened, whatever spelling reached it
        // (on Windows `resolve` also splits on `\`).
        if (
          isPrivatePathname(
            "/" + fullPath.slice(distDirPrefix.length).split(sep).join("/"),
            "/",
            BascikConfig.security?.hideDotfiles !== false,
          )
        ) {
          responseStatus = 404;
          res.respond(404, {
            "content-type": "text/plain; charset=utf-8",
            ...secHeaders,
          });
          res.end("Not Found");
          return;
        }

        let fileStat: Awaited<ReturnType<typeof stat>>;
        try {
          fileStat = await stat(fullPath);
        } catch (err) {
          if (
            isNoSuchFileError(err) &&
            (mayBeBootingPage || mem.getPageExact(pathname))
          )
            break staticAsset;
          responseStatus = isNoSuchFileError(err) ? 404 : 500;
          res.respond(responseStatus, {
            "content-type": "text/plain; charset=utf-8",
            ...secHeaders,
          });
          res.end(
            responseStatus === 404 ? "Not Found" : "Internal Server Error",
          );
          return;
        }
        // `/v1.2` is the folder of the page `v1.2/index.html`, not a file.
        if (fileStat.isDirectory?.() && mem.getPageExact(pathname))
          break staticAsset;

        const mimeType =
          MIME_MAP.get(ext.toLowerCase()) ?? "application/octet-stream";
        const cacheControlVal =
          BascikConfig.http.httpCache !== false
            ? resolveCacheControl(
                ext.toLowerCase(),
                BascikConfig.http.cacheControl,
              )
            : "no-store";

        // Negotiate the representation before validators, headers, or body so
        // every field describes the one selected representation (prompt 95).
        const enableCompression =
          BascikConfig.http.compression !== false &&
          isCompressibleMime(mimeType, ext.toLowerCase()) &&
          fileStat.size >= COMPRESSION_MIN_BYTES;
        // A Range names bytes of the file itself, so a ranged GET gets the
        // identity representation (finding 34).
        const rangeValue = req.method === "GET" ? req.headers["range"] : "";
        const rangeHeader =
          typeof rangeValue === "string" && rangeValue ? rangeValue : undefined;
        const negotiatedEncoding =
          enableCompression && !rangeHeader
            ? negotiateCompression(req.headers["accept-encoding"])
            : "identity";

        // Acquire the selected delivery as one owner (prompt 140). At or under
        // MAX_BUFFERED_ASSET_BYTES this is the prompt 107 immutable
        // representation (`fileStat` is only a cache-invalidation hint; `etag`,
        // `size`, and `buffer` all derive from the same bytes delivered). Above
        // it the file is opened once and streamed with a weak validator taken
        // from that handle's own stat.
        const delivery = await getStaticDelivery(
          fullPath,
          negotiatedEncoding,
          fileStat,
        );

        if (!delivery) {
          if (res.destroyed) return;
          responseStatus = 404;
          res.respond(404, {
            "content-type": "text/plain; charset=utf-8",
            ...secHeaders,
          });
          res.end("Not Found");
          return;
        }

        if (delivery.kind === "streamed") {
          responseStatus = await serveStreamedAsset(delivery, {
            req,
            res,
            isHead,
            mimeType,
            cacheControlVal,
            secHeaders,
            rangeHeader,
          });
          return;
        }

        const representation = delivery.representation;
        const rawEtag = representation.rawEtag;
        const effectiveEtag = representation.etag;

        // Conditional GET (304)
        if (
          BascikConfig.http.httpCache !== false &&
          matchesIfNoneMatch(
            req.headers["if-none-match"],
            effectiveEtag,
            rawEtag,
          )
        ) {
          responseStatus = 304;
          const headers304: Record<string, string | number> = {
            etag: effectiveEtag,
            "cache-control": cacheControlVal,
            vary: "Accept-Encoding",
            ...secHeaders,
          };
          res.respond(304, headers304);
          res.end();
          return;
        }

        const staticHeaders: Record<string, string | number> = {
          "content-type": mimeType,
          "cache-control": cacheControlVal,
          vary: "Accept-Encoding",
          "content-length": representation.size,
          "accept-ranges": "bytes",
          ...secHeaders,
        };

        if (BascikConfig.http.httpCache !== false) {
          staticHeaders["etag"] = effectiveEtag;
        }

        const range =
          representation.encoding === "identity" && !isHead
            ? selectByteRange(
                req,
                rangeHeader,
                representation.size,
                effectiveEtag,
              )
            : undefined;

        if (
          representation.encoding !== "identity" &&
          effectiveEtag !== rawEtag
        ) {
          staticHeaders["content-encoding"] = representation.encoding;
        }

        // The client may have disconnected while the representation was
        // acquired; never commit headers or a body to a destroyed stream.
        if (res.destroyed) {
          return;
        }

        if (range === "unsatisfiable") {
          responseStatus = 416;
          res.respond(416, {
            "content-range": unsatisfiedContentRange(representation.size),
            ...secHeaders,
          });
          return res.end();
        }
        if (range) {
          responseStatus = 206;
          staticHeaders["content-range"] = contentRange(
            range,
            representation.size,
          );
          staticHeaders["content-length"] = range.end - range.start + 1;
          res.respond(206, staticHeaders);
          return res.end(
            representation.buffer.subarray(range.start, range.end + 1),
          );
        }

        responseStatus = 200;
        res.respond(200, staticHeaders);
        return res.end(isHead ? undefined : representation.buffer);
      }

      // ── Event stream SSE (event-stream.ts) ───────────────────────────────
      // Dev only, behind the host guard like every route. A `hello`, the
      // backlog (after a `Last-Event-ID`, only what is newer), then each new event. A client that disconnects or falls more
      // than EVENT_CLIENT_BUFFER_LIMIT_BYTES behind is dropped without error.
      if (pathname === EVENT_STREAM_PATH) {
        if (BascikConfig.isProdServer) {
          responseStatus = 404;
          res.respond(404, {
            "content-type": "text/plain; charset=utf-8",
            ...secHeaders,
          });
          return res.end("Not Found");
        }
        const eventStreamHeaders = {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          ...secHeaders,
        };
        if (req.method === "HEAD") {
          responseStatus = 200;
          res.respond(200, eventStreamHeaders);
          return res.end();
        }
        // Refused before the 200 is committed, as for live reload.
        if (eventStreamAtCapacity()) {
          responseStatus = 503;
          res.respond(503, {
            "content-type": "text/plain; charset=utf-8",
            ...secHeaders,
          });
          return res.end("Too Many Event Stream Connections");
        }
        if (!eventStreamShutdownRegistered) {
          eventStreamShutdownRegistered = true;
          registerShutdownHandler(closeEventStreamClients);
        }
        responseStatus = 200;
        res.respond(200, eventStreamHeaders);
        const lastEventId = req.headers["last-event-id"];
        attachEventStreamClient(
          res,
          typeof lastEventId === "string" ? lastEventId : undefined,
        );
        return;
      }

      // ── Live-reload SSE ──────────────────────────────────────────────────
      if (pathname === "/bascik-live-reload") {
        // Disable in production serve mode.
        if (BascikConfig.isProdServer) {
          responseStatus = 404;
          res.respond(404, {
            "content-type": "text/plain; charset=utf-8",
            ...secHeaders,
          });
          return res.end("Not Found");
        }

        const isHead = req.method === "HEAD";
        if (isHead) {
          responseStatus = 200;
          res.respond(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            ...secHeaders,
          });
          return res.end();
        }

        const reloadParams = new URL(req.path, "http://localhost").searchParams;
        const isBootReloadConnection = reloadParams.get("boot") === "1";

        // Refuse over the connection cap before committing the 200: once the
        // event-stream headers are sent the response can no longer become a
        // 503, and an accepted-but-unregistered stream would hang open with
        // no events and no heartbeat.
        const sseManager = getSseManager();
        if (sseManager.isAtCapacity) {
          responseStatus = 503;
          res.respond(503, {
            "content-type": "text/plain; charset=utf-8",
            ...secHeaders,
          });
          res.end("Too Many SSE Connections");
          return;
        }

        responseStatus = 200;
        res.respond(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          ...secHeaders,
        });

        // The page the tab holds, as the page itself says (live-reload.ts),
        // and the address it is shown at. They name different pages on a
        // custom 404 or 500 page; a boot page has only the address. Both come
        // from the network: they are only ever keys to look up a stored page.
        const shownPath = reloadParams.get("page") || null;
        let address: string | null = null;
        try {
          address =
            stripBasePath(
              decodeURIComponent(reloadParams.get("at") ?? ""),
              BascikConfig.base,
            ) || null;
        } catch {
          // Not a valid path: the same as no address.
        }
        const addressPath = address && toPagePath(address);

        const shownPage = shownPath ? mem.getPageExact(shownPath) : undefined;
        // The page the server answers the address with. A 500 page at an
        // address with no page stands in for the 404 page, which failed.
        const findAddressPage = (): StoredPage | undefined =>
          (address ? findPage(address) : undefined) ??
          (shownPath === "/500" ? mem.getPageExact("/404") : undefined);
        const addressPage = findAddressPage();

        const openPaths = new Set(
          [shownPath, addressPath].filter((path) => path !== null),
        );
        // An address with no page has a page file that could make it: one
        // whose first build failed, or a template.
        const couldBeAtAddress = (sourcePath: string): boolean =>
          addressPath !== null &&
          !findAddressPage() &&
          routeCouldServe(getHttpPath(sourcePath), addressPath);
        // A tab shows the errors of its own page, and no others: another
        // page's error would cover a page that works. An error page shows
        // those of the page it stands in for, and a tab that names no page
        // shows every error.
        const showsErrorsOf = (sourcePath: string): boolean =>
          openPaths.size === 0 ||
          [
            shownPath ? mem.getPageExact(shownPath) : undefined,
            findAddressPage(),
          ].some(
            (page) =>
              page && resolve(page.absolutePagePath) === resolve(sourcePath),
          ) ||
          couldBeAtAddress(sourcePath);

        const client = sseManager.addClient(
          res,
          shownPath ?? addressPath,
          shownPage ? liveReloadVersionOf(shownPage.content.toString()) : null,
          showsErrorsOf,
          reloadParams.get("assets"),
        );
        if (!client) {
          // The manager was destroyed (shutdown) or filled between the check
          // above and here; it has ended the committed stream. Nothing was
          // tracked yet, so there is nothing to balance.
          return;
        }
        // Tracked only once the client is registered, so every trackOpenPage
        // is paired with the untrackOpenPage in the close handler below.
        for (const path of openPaths) mem.trackOpenPage(path);

        // An error page that connects after the page it stands in for was
        // mended missed that reload, and its own version did not change. Tell
        // it how long ago that page was stored, as for a static asset
        // (sse.ts): it reloads when it began loading before that. A 500 page
        // also says when its request arrived (NaN when not said): a page
        // stored before that is the very one that failed, so nothing is sent.
        const tabServedAt = parseFloat(reloadParams.get("served") ?? "");
        if (
          shownPage &&
          addressPage &&
          addressPage !== shownPage &&
          !(addressPage.storedAt <= tabServedAt)
        ) {
          const age = Math.floor(epochNow() - addressPage.storedAt);
          sseManager.send(client, `data: assets ${age}\n\n`);
        }

        // An error page reloads for both: itself, and the page it stands in
        // for. A tab that names no page reloads for every page.
        const isOpenPage = (relativePagePath: string): boolean => {
          const rebuilt = getHttpPath(relativePagePath);
          const standsInFor = findAddressPage();
          return (
            openPaths.size === 0 ||
            rebuilt === shownPath ||
            (standsInFor !== undefined &&
              rebuilt === getHttpPath(standsInFor.relativePagePath))
          );
        };

        const sendReload = () => sseManager.sendReload(client);

        // A stored page reloads its tab. While the tab shows an error of the
        // page's file, the end of the file's build does: a good one through
        // `fileBuiltHandler` below, a failed one in `broadcastError`.
        const showStoredPage = (
          relativePagePath: string,
          reload: () => void,
        ): void => {
          if (!isOpenPage(relativePagePath)) return;
          const file = mem.getPageExact(
            getHttpPath(relativePagePath),
          )?.absolutePagePath;
          if (file && client.shownErrorsOf.has(resolve(file)))
            client.hasNewerPage = true;
          else reload();
        };

        const eventHandler = ({
          relativePagePath,
        }: {
          relativePagePath: string;
        }) => {
          if (!res.destroyed) showStoredPage(relativePagePath, sendReload);
        };

        // An error stands until a build of its file has ended well, all of
        // its pages stored; every tab that shows it then reloads once. It ends
        // with a deleted file too, once the other pages are built again: a tab
        // that reloaded before that would reload again for its new 404 page.
        const fileBuiltHandler = () => {
          if (
            [...client.shownErrorsOf].some(
              (file) => !mem.hasBuildError(file) && existsSync(file),
            )
          )
            sendReload();
        };
        const fileRemovedHandler = (pagePath: string) => {
          if (
            client.shownErrorsOf.has(resolve(pagePath)) &&
            !mem.hasBuildError(pagePath)
          )
            sendReload();
        };

        const assetChangedHandler = () => {
          if (!res.destroyed) sendReload();
        };

        // A boot page reloads once, into the real page. The first signal wins
        // and retires every other reload listener on this connection, so a
        // boot connection that is still open is not told to reload again at
        // boot-done or when the buffered `transpiled` events flush. The real
        // page's own connection is a separate, non-boot client (see
        // `pageInMemory` below for how its boot-end reload is kept to one).
        const sendBootReload = () => {
          if (res.destroyed) return;
          eventEmitter.removeListener("transpiled", eventHandler);
          eventEmitter.removeListener("asset-changed", assetChangedHandler);
          eventEmitter.removeListener("boot-done", bootDoneHandler);
          eventEmitter.removeListener("page-stored", pageStoredHandler);
          sendReload();
        };

        // Reload boot pages when the initial scan finishes. This also covers a
        // boot page whose path never compiles (it reloads into the 404 page)
        // and a boot connection without an address, which cannot be matched.
        const bootDoneHandler = () => sendBootReload();

        // During boot the `transpiled` event is buffered until the post phase
        // has run (transpile.ts), so a boot page listening for it would spin
        // long after its page was servable. `page-stored` is never buffered:
        // it fires the moment the page lands in memory, which is exactly when
        // a request for it stops getting the boot page.
        const pageStoredHandler = ({
          relativePagePath,
        }: {
          relativePagePath: string;
        }) => {
          showStoredPage(relativePagePath, sendBootReload);
        };

        // A page already in memory during boot is served for real, and the
        // boot publication scope flushes its buffered `transpiled` event once
        // the post phase has run, so its tab reloads at boot end to pick up
        // post outputs. `boot-done` fires milliseconds later and would reload
        // that tab a second time, so it is only wired for the boot page itself
        // and for a connection whose page is not in memory, such as one
        // without a name. Outside boot `boot-done` never fires, so the
        // check is harmless there.
        const pageInMemory = (shownPage ?? addressPage) !== undefined;

        eventEmitter.on("transpiled", eventHandler);
        eventEmitter.on("file-built", fileBuiltHandler);
        eventEmitter.on("file-removed", fileRemovedHandler);
        eventEmitter.on("asset-changed", assetChangedHandler);
        if (isBootReloadConnection || !pageInMemory)
          eventEmitter.on("boot-done", bootDoneHandler);
        if (isBootReloadConnection && addressPath)
          eventEmitter.on("page-stored", pageStoredHandler);

        res.on("close", () => {
          for (const path of openPaths) mem.untrackOpenPage(path);
          // The SseManager owns exactly one drain/close/broadcast subscription
          // per client and one global build-error subscription, so on close it
          // both removes this client's listeners and keeps open-page tracking
          // balanced. Only the reload listeners are per-connection here.
          sseManager.removeClient(client.id);
          eventEmitter.removeListener("transpiled", eventHandler);
          eventEmitter.removeListener("file-built", fileBuiltHandler);
          eventEmitter.removeListener("file-removed", fileRemovedHandler);
          eventEmitter.removeListener("asset-changed", assetChangedHandler);
          eventEmitter.removeListener("boot-done", bootDoneHandler);
          eventEmitter.removeListener("page-stored", pageStoredHandler);
        });

        // A tab that opens a page while its last build stands failed was not
        // there when the error went out, and shows the content from before,
        // or, when the page has never built, the page that says so.
        const standingErrors = mem
          .buildErrors()
          .filter(([sourcePath]) => showsErrorsOf(sourcePath));
        if (isBootReloadConnection && standingErrors.length === 0) {
          // Boot already finished, or this page landed in memory between the
          // boot page being served and its SSE connection arriving: nothing
          // further will announce it, so reload now.
          // A component failed to load at boot (boot-failure.ts): no page will
          // land until it is fixed, so show the error in the overlay instead
          // of reloading into a 404. The next stored page reloads this tab.
          const bootFailure = getBootFailure();
          if (bootFailure && !pageInMemory)
            sseManager.sendError(client, bootFailure);
          else if (!mem.isBooting || pageInMemory) sendBootReload();
        } else {
          for (const [sourcePath, buildError] of standingErrors)
            sseManager.sendError(client, buildError, [sourcePath]);
        }
        return;
      }

      // ── In-memory page lookup ────────────────────────────────────────────
      const exactPage = findPage(pathname);

      if (
        !exactPage &&
        !mayBeBootingPage &&
        pathname.split(".").length > 1 &&
        !/\.html?$/i.test(pathname)
      ) {
        responseStatus = 404;
        res.respond(404, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        return res.end("Not Found");
      }

      const sendBootPage = (failed: boolean) => {
        res.respond(responseStatus, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          ...secHeaders,
        });
        const bootPage = getBootPageHtml(
          withBasePath("/bascik-live-reload?boot=1", BascikConfig.base),
          failed,
        );
        return res.end(isHead ? undefined : bootPage);
      };

      // During the initial transpile in dev mode, serve a boot page instead of 404 for any page
      // that has not yet finished transpiling into memory.
      if (
        !exactPage &&
        (mem.isBooting || getBootFailure()) &&
        !BascikConfig.isProdServer
      ) {
        responseStatus = 200;
        return sendBootPage(false);
      }

      const page = exactPage ?? mem.getPage(pathname);

      // A page that has never built, on a site with no 404 page to show its
      // error on: the boot page shows it, and reloads when it is mended.
      if (
        !page &&
        mem
          .buildErrors()
          .some(([sourcePath]) =>
            routeCouldServe(getHttpPath(sourcePath), toPagePath(pathname)),
          )
      ) {
        responseStatus = 500;
        return sendBootPage(true);
      }

      if (!page) {
        responseStatus = 404;
        res.respond(404, {
          "content-type": "text/plain; charset=utf-8",
          ...secHeaders,
        });
        return res.end("Not Found");
      }

      // A page is the 404 page only when its resolved HTTP path is exactly
      // /404 (`pages/blog/404.html`, a page about 404s, must not match).
      const is404Page = getHttpPath(page.relativePagePath) === "/404";

      responseStatus = is404Page ? 404 : 200;

      const pageCsp = cspHeadersForPage(page);
      const responseHeaders: Record<string, string | number> = {
        "content-type": "text/html; charset=utf-8",
        vary: "Accept-Encoding",
        ...secHeaders,
        ...pageCsp,
      };

      // The age frame alone includes network and rounding error. A document
      // already served with the new assets need not reload a second time.
      if (!BascikConfig.isProdServer) {
        const assets = staticAssetVersion();
        if (assets !== null)
          responseHeaders["server-timing"] = `bascik-assets;desc="${assets}"`;
      }

      if (BascikConfig.http.httpCache === false) {
        responseHeaders["cache-control"] =
          "no-store, no-cache, must-revalidate, proxy-revalidate";
        responseHeaders["pragma"] = "no-cache";
        responseHeaders["expires"] = "0";
      }

      // ── Pages with server scripts: generated fresh each request ──────────
      // Server-script output is personalized per-request; always prevent caching.
      if (page.serverScriptPlan) {
        // A planner error recorded at store time (conflicting directives,
        // unresolvable sidecar id) is this page's 500; headers are not sent yet.
        if ("error" in page.serverScriptPlan) throw page.serverScriptPlan.error;
        const plan = page.serverScriptPlan;
        // A script that reads a body over the limit leaves the rest unread;
        // the transport drains it so the client is not cut off mid-upload.
        const request = createWebRequest(
          req,
          requestOrigin(req),
          undefined,
          () => res.lingerClose?.(),
        );
        const context = { remoteIp: req.remoteIp, platform: NODE_PLATFORM };
        const timeout =
          BascikConfig.scripts.timeout ?? DEFAULT_SCRIPT_TIMEOUT_MS;
        // security.privateDynamicPages off: the author's host or CDN decides.
        if (getResponseSecurity().privateDynamicPages)
          responseHeaders["cache-control"] = "private, no-store";
        // The plan was built at store time (prompt 67): no regex scan and no
        // page.content.toString() on the request path.

        if (plan.firstStreamIndex === -1 || isHead) {
          // No `stream` scripts (or HEAD): today's buffered path, byte for byte.
          // HEAD keeps this path so it can report content-length with no body,
          // matching the static-file HEAD branch.
          // A client that goes away before the page is ready aborts the
          // scripts' `signal`, as on a streamed page, and gets no response.
          const abort = new AbortController();
          const onClose = (): void => {
            if (!abort.signal.aborted)
              abort.abort(new Error("client disconnected"));
          };
          res.on("close", onClose);
          let htmlBuf: Buffer;
          try {
            htmlBuf = await executeServerScriptPlan(
              plan,
              request,
              context,
              timeout,
              page.absolutePagePath,
              page.componentManifest,
              abort.signal,
            );
          } finally {
            res.off("close", onClose);
          }
          if (abort.signal.aborted || res.destroyed) return;
          responseHeaders["content-length"] = htmlBuf.byteLength;
          res.respond(responseStatus, responseHeaders);
          return res.end(isHead ? undefined : htmlBuf);
        }

        // Early flush (prompt 65): phase one resolves every `server` job (a
        // throw here is still a 500), then headers commit with no
        // content-length, then static bytes and `stream` outputs flow in
        // document order. No etag, no content-encoding: the body is not a
        // known whole.
        // The sink honors backpressure (awaits `drain` after a false write)
        // and aborts every unfinished job when the client disconnects.
        const abort = new AbortController();
        const sink = createResponseSink(res, abort);
        try {
          const streamer = streamServerScripts(
            plan,
            request,
            context,
            timeout,
            page.absolutePagePath,
            sink,
            abort.signal,
            page.componentManifest,
          );
          await streamer.ready;
          res.respond(responseStatus, responseHeaders);
          streamer.commit();
          try {
            await streamer.done;
          } catch (streamErr) {
            // Script failures are absorbed inside phase two; only transport
            // errors reach here. Headers are sent, so never respond again.
            if (!isNetworkResetError(streamErr)) {
              console.error(
                "[bascik] streamed response failed after commit:",
                streamErr,
              );
            }
            abort.abort();
          }
        } finally {
          sink.dispose();
        }
        if (!res.destroyed) res.end();
        return;
      }

      // ── ETag + conditional GET (skip for no-store pages) ─────────────────
      // Pick the best encoding the client accepts that is already computed:
      // br first, then gzip for legacy clients (or while brotli is still
      // compressing in the background), else identity.
      const availablePageEncodings: Array<"br" | "gzip"> = [];
      if (page.compressedContent) availablePageEncodings.push("br");
      if (page.gzipContent) availablePageEncodings.push("gzip");

      const pageEncoding =
        BascikConfig.http.compression !== false
          ? negotiateCompression(
              req.headers["accept-encoding"],
              availablePageEncodings,
            )
          : "identity";

      const rawEtag = page.etag ?? makeEtag(page.content);
      const effectivePageEtag =
        pageEncoding === "identity"
          ? rawEtag
          : getEncodedEtag(rawEtag, pageEncoding);

      // The 200 and the 304 name the same policy: a validator alone left the
      // first response to the browser's heuristic freshness.
      responseHeaders["cache-control"] ??= PAGE_CACHE_CONTROL;

      if (
        BascikConfig.http.httpCache !== false &&
        matchesIfNoneMatch(
          req.headers["if-none-match"],
          effectivePageEtag,
          rawEtag,
        )
      ) {
        responseStatus = 304;
        res.respond(304, {
          etag: effectivePageEtag,
          "cache-control": responseHeaders["cache-control"],
          vary: "Accept-Encoding",
          ...secHeaders,
          ...pageCsp,
        });
        return res.end();
      }

      if (BascikConfig.http.httpCache !== false) {
        responseHeaders["etag"] = effectivePageEtag;
      }

      // ── Brotli, gzip fallback, or uncompressed ─────────────────────────────────────
      if (pageEncoding === "br" && page.compressedContent) {
        responseHeaders["content-encoding"] = "br";
        responseHeaders["content-length"] = page.compressedContent.byteLength;
        res.respond(responseStatus, responseHeaders);
        return res.end(isHead ? undefined : page.compressedContent);
      }
      if (pageEncoding === "gzip" && page.gzipContent) {
        responseHeaders["content-encoding"] = "gzip";
        responseHeaders["content-length"] = page.gzipContent.byteLength;
        res.respond(responseStatus, responseHeaders);
        return res.end(isHead ? undefined : page.gzipContent);
      }

      responseHeaders["content-length"] = page.content.byteLength;
      res.respond(responseStatus, responseHeaders);
      return res.end(isHead ? undefined : page.content);
    } catch (error) {
      const errStatus = onError(error, res, req, responseStatus, servedAt);
      if (typeof errStatus === "number") {
        responseStatus = errStatus;
      }
    } finally {
      logAccess();
    }
  };
};

/**
 * The loopback address `localhost` does not bind on its own. Node's
 * `listen(port, "localhost")` takes the first address the resolver returns
 * (`::1` on macOS with Node 24), so `http://127.0.0.1:<port>` was refused and
 * a program already there went unnoticed (audit 159 findings 46, 86, 143).
 */
const otherLoopbackFor = async (
  hostname: string,
): Promise<string | undefined> => {
  if (hostname !== "localhost") return undefined;
  try {
    const { family } = await dnsLookup("localhost");
    return family === 6 ? "127.0.0.1" : "::1";
  } catch {
    return undefined;
  }
};

/**
 * Listens on `host:port` and hands each connection to `server`, so one
 * server answers on both loopbacks: the HTTP/1.1, HTTPS and HTTP/2 servers
 * all take a socket through their "connection" event. Resolves with the
 * listener, `"in-use"` when another program holds the address, or
 * `undefined` when the host has no such address family.
 */
const listenCompanion = (
  server: NetServer,
  port: number,
  host: string,
): Promise<NetServer | "in-use" | undefined> =>
  new Promise((resolve) => {
    const companion = createNetServer((socket) =>
      server.emit("connection", socket),
    );
    companion.once("error", (err: NodeJS.ErrnoException) =>
      resolve(err.code === "EADDRINUSE" ? "in-use" : undefined),
    );
    companion.listen(port, host, () => {
      companion.removeAllListeners("error");
      companion.on("error", (error) => console.error(error));
      resolve(companion);
    });
  });

export const startServerInstance = async (
  server: NetServer,
  protocol: "http" | "https",
  onShutdown?: () => void,
  onForceClose?: () => void,
): Promise<string> => {
  const hostname = BascikConfig.http.hostname ?? "localhost";
  const defaultPort = protocol === "https" ? 8443 : 8080;
  // Strict like --port: a malformed value is ignored (config.ts warns about
  // BASCIK_SERVER_PORT and PORT), never partly parsed, so `8080abc` is not
  // port 8080.
  const envPortStr = process.env.BASCIK_SERVER_PORT || process.env.PORT;
  const envPort = parsePort(envPortStr);
  const rawStartPort =
    envPort && !isNaN(envPort)
      ? envPort
      : (BascikConfig.http.port ?? defaultPort);
  const startPort =
    !isNaN(rawStartPort) && rawStartPort > 0 ? rawStartPort : defaultPort;
  let origin = "";
  // Only a real server can take a handed-over socket.
  const otherLoopback =
    server instanceof NodeNetServer
      ? await otherLoopbackFor(hostname)
      : undefined;
  let companion: NetServer | undefined;

  // Find the first available port, incrementing if the preferred one is in
  // use on either loopback.
  await new Promise<void>((resolve, reject) => {
    let attempts = 0;
    const portInUse = (p: number) => {
      if (BascikConfig.isProdServer) {
        reject(
          new Error(
            `Port ${p} is already in use. Under --server, specify a free port with --port or http.port.`,
          ),
        );
        return;
      }
      attempts++;
      console.warn(`Port ${p} is in use, trying ${p + 1}…`);
      tryPort(p + 1);
    };
    const tryPort = async (p: number) => {
      if (p > 65535 || attempts >= MAX_PORT_INCREMENTS) {
        reject(
          new RangeError(
            `No available ports found between ${startPort} and ${Math.min(65535, startPort + MAX_PORT_INCREMENTS)}.`,
          ),
        );
        return;
      }
      // The other loopback first, so a conflict there never needs the
      // server itself closed and listened again.
      const bound = otherLoopback
        ? await listenCompanion(server, p, otherLoopback)
        : undefined;
      if (bound === "in-use") return portInUse(p);
      const errorHandler = (err: NodeJS.ErrnoException) => {
        server.removeListener("error", errorHandler);
        const release = bound
          ? new Promise<void>((r) => bound.close(() => r()))
          : Promise.resolve();
        void release.then(() => {
          if (err.code === "EADDRINUSE") portInUse(p);
          else reject(listenError(err, p, hostname));
        });
      };
      server.once("error", errorHandler);
      server.listen(p, hostname, () => {
        server.removeListener("error", errorHandler);
        companion = bound;
        origin = formatServerOrigin(protocol, hostname, p);
        setServerHealthState("ready");
        resolve();
      });
    };
    void tryPort(startPort);
  });

  if (companion) {
    // close() stops both listeners and calls back once the connections of
    // both have ended, so a graceful drain covers the IPv4 clients too.
    const listener = companion;
    const closeServer = server.close.bind(server);
    server.close = ((callback?: (err?: Error) => void) => {
      const companionClosed = new Promise<void>((r) =>
        listener.close(() => r()),
      );
      closeServer((err?: Error) => {
        void companionClosed.then(() => callback?.(err));
      });
      return server;
    }) as NetServer["close"];
  }

  // General runtime error handler
  server.on("error", (error) => console.error(error));

  // ── Graceful shutdown on SIGTERM / SIGINT / SIGHUP / SIGQUIT / SIGUSR2 ──
  const drainTimeout =
    BascikConfig.http.timeouts?.drain ?? DEFAULT_DRAIN_TIMEOUT_MS;

  const appShutdown = BascikConfig.hooks?.shutdown;
  const gracefulShutdown = createGracefulShutdownHandler({
    server,
    drainTimeout,
    onShutdown,
    afterServerClose: appShutdown ? () => appShutdown() : undefined,
    onForceClose,
    runShutdownHandlers,
  });

  process.setMaxListeners(process.getMaxListeners() + STOP_SIGNALS.length);
  // Each handler runs once, so a repeat of the same signal takes the
  // default action and ends the process at once. In dev the first signal
  // also removes the other handlers: any further Ctrl-C or SIGTERM ends the
  // process at once while the shutdown waits (for connections to drain, or
  // for page workers to finish loading). The production server keeps the
  // other handlers (a no-op once shutting down), so a process manager's
  // SIGTERM after a Ctrl-C cannot cut the connection drain short.
  // A supervisor or IDE that stops the server with SIGHUP, a Ctrl+\ (SIGQUIT)
  // or nodemon's restart (SIGUSR2) signals only this process; by default it
  // would die without running the exit stoppers and orphan pipeline.exec
  // children (audit 159 finding 142). Each is treated as SIGTERM.
  const shutdownHandlers = new Map(
    STOP_SIGNALS.map((signal) => [
      signal,
      () => {
        if (!BascikConfig.isProdServer) releaseShutdownSignals();
        void gracefulShutdown(signal);
      },
    ]),
  );
  const releaseShutdownSignals = () => {
    for (const [signal, handler] of shutdownHandlers)
      process.removeListener(signal, handler);
  };
  // The CLI's own listeners covered the time before this server existed.
  handOverSignals();
  for (const [signal, handler] of shutdownHandlers)
    process.once(signal, handler);

  server.once("close", () => {
    releaseShutdownSignals();
    process.setMaxListeners(
      Math.max(0, process.getMaxListeners() - STOP_SIGNALS.length),
    );
  });

  return origin;
};

export const startServer = async (): Promise<string> => {
  // A running server may keep serving after an unhandled rejection; a build
  // never reaches here, so it keeps the default and exits (crash-net.ts).
  setUnhandledRejectionPolicy(BascikConfig.onUnhandledRejection);
  // The app's own start-up (`hooks.start`) runs before the port is bound, so
  // the first request finds its state ready. A failure stops the start.
  await BascikConfig.hooks?.start?.({
    mode: BascikConfig.isProdServer ? "server" : "dev",
  });
  await apiRouteRegistry.init();
  const enableTls = !!BascikConfig.http.tls?.enabled;
  if (enableTls) {
    const { startHttp2Server } = await import("./http2.ts");
    return startHttp2Server();
  }
  const { startHttpServer } = await import("./http.ts");
  return startHttpServer();
};
