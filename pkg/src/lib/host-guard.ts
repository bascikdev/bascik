/**
 * @module host-guard
 *
 * `http.allowedHosts`: answer only requests addressed to a host the project
 * names, and refuse unsafe-method requests a browser sent from a page on
 * another host. A server bound to localhost is still reachable from any web
 * page through DNS rebinding (a name the attacker controls that resolves to
 * 127.0.0.1): the browser then sends the attacker's name as `Host`. Checking
 * `Host` closes that; checking `Origin` on `POST`, `PUT`, `PATCH` and
 * `DELETE` stops a page elsewhere from making a local app act for it.
 *
 * Unset, nothing is checked, as before.
 */
import type { BascikRequest } from "./server.ts";
import { getRightmostHeaderValue, isValidAuthority } from "./api-runtime.ts";

/** The value of `http.allowedHosts`. `"local"` is also accepted as one entry. */
export type AllowedHosts = "local" | readonly string[];

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** `localhost`, any `*.localhost`, `127.0.0.0/8`, and `::1`. */
export const isLocalHostname = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
  hostname === "::1";

/**
 * The hostname of an authority (`host`, `host:port`, `[v6]`, `[v6]:port`),
 * lowercased, without brackets or a trailing dot. Undefined when the value
 * is not a valid authority.
 */
export const hostnameOfAuthority = (authority: string): string | undefined => {
  const trimmed = authority.trim();
  if (!isValidAuthority(trimmed)) return undefined;
  const host = trimmed.startsWith("[")
    ? trimmed.slice(1, trimmed.indexOf("]"))
    : trimmed.replace(/:\d+$/, "");
  return host.toLowerCase().replace(/\.$/, "");
};

const normalizeEntry = (entry: string): string =>
  entry
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "");

/** Whether a hostname is in `http.allowedHosts`. */
export const isAllowedHostname = (
  hostname: string,
  allowed: AllowedHosts,
): boolean => {
  const entries = allowed === "local" ? ["local"] : allowed;
  return entries.some((raw) => {
    if (raw === "local") return isLocalHostname(hostname);
    const entry = normalizeEntry(raw);
    if (entry.startsWith("*.")) return hostname.endsWith(entry.slice(1));
    return hostname === entry;
  });
};

const headerValue = (
  value: string | string[] | undefined,
): string | undefined => (Array.isArray(value) ? value[0] : value);

/**
 * The authority the client addressed: `X-Forwarded-Host` behind a trusted
 * proxy (`http.trustProxy`), else HTTP/2 `:authority` or HTTP/1.1 `Host`,
 * the same choice `requestOrigin` makes.
 */
const addressedAuthority = (
  req: BascikRequest,
  trustProxy: boolean,
): string | undefined => {
  if (trustProxy) {
    const forwarded = getRightmostHeaderValue(req.headers["x-forwarded-host"]);
    if (forwarded) return forwarded;
  }
  return headerValue(req.headers[":authority"] ?? req.headers.host);
};

/** Why a request was refused, for the 403 body. */
export type HostGuardRefusal = "host" | "origin";

/**
 * Checks a request against `http.allowedHosts`. Returns the reason to refuse
 * it, or undefined to let it through. A request with no usable `Host` is
 * refused once the option is set; an unsafe-method request with an `Origin`
 * header must come from an allowed host too (`Origin: null` never does). A
 * request without `Origin` (curl, a server, a same-origin GET) is judged by
 * its `Host` alone.
 */
export const checkAllowedHost = (
  req: BascikRequest,
  allowed: AllowedHosts | undefined,
  trustProxy = false,
): HostGuardRefusal | undefined => {
  if (allowed === undefined) return undefined;
  const authority = addressedAuthority(req, trustProxy);
  const hostname = authority ? hostnameOfAuthority(authority) : undefined;
  if (!hostname || !isAllowedHostname(hostname, allowed)) return "host";

  if (UNSAFE_METHODS.has(req.method?.toUpperCase() ?? "")) {
    const origin = headerValue(req.headers.origin);
    if (origin !== undefined) {
      let originHost: string | undefined;
      try {
        const url = new URL(origin);
        originHost =
          url.protocol === "http:" || url.protocol === "https:"
            ? hostnameOfAuthority(url.host)
            : undefined;
      } catch {
        originHost = undefined;
      }
      if (!originHost || !isAllowedHostname(originHost, allowed))
        return "origin";
    }
  }
  return undefined;
};

/** The plain-text 403 body. It never echoes the refused value. */
export const hostGuardMessage = (reason: HostGuardRefusal): string =>
  reason === "host"
    ? "Forbidden: this host is not in http.allowedHosts"
    : "Forbidden: this request's Origin is not in http.allowedHosts";
