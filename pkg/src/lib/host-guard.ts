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
 * `"*"` (the whole value, or an entry of the list) switches both checks off.
 *
 * Unset, `bascik --server` checks nothing: a production server often listens
 * on 127.0.0.1 behind a proxy that passes the public name as `Host`. The dev
 * server checks its default instead (`devDefaultHosts`): local names, the
 * machine's own name, the name it is bound to, and any IP address. An IP
 * address cannot be rebound, so a phone on the LAN still reaches the dev
 * server by its address, while a domain name nobody configured is refused.
 */
import { isIP } from "node:net";
import { hostname as osHostname } from "node:os";
import type { BascikRequest } from "./server.ts";
import { getRightmostHeaderValue, isValidAuthority } from "./api-runtime.ts";

/**
 * The value of `http.allowedHosts`. `"local"` and `"*"` are also accepted as
 * entries of the list.
 */
export type AllowedHosts = "local" | "*" | readonly string[];

/**
 * The dev server's default when `http.allowedHosts` is unset: these names
 * (`"local"` among them), plus any IP address. Not a config value.
 */
export interface DevDefaultHosts {
  readonly devDefault: readonly string[];
}

/** What a request is checked against: a config value or the dev default. */
export type HostAllowList = AllowedHosts | DevDefaultHosts;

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

const isDevDefault = (allowed: HostAllowList): allowed is DevDefaultHosts =>
  typeof allowed === "object" && "devDefault" in allowed;

/** Whether `http.allowedHosts` is `"*"` or a list with a `"*"` entry. */
export const allowsAnyHost = (allowed: HostAllowList): boolean =>
  allowed === "*" || (Array.isArray(allowed) && allowed.includes("*"));

/** Whether a hostname is in `http.allowedHosts` (or the dev default). */
export const isAllowedHostname = (
  hostname: string,
  allowed: HostAllowList,
): boolean => {
  if (isDevDefault(allowed))
    return (
      isIP(hostname) !== 0 || isAllowedHostname(hostname, allowed.devDefault)
    );
  const entries: readonly string[] =
    typeof allowed === "string" ? [allowed] : allowed;
  return entries.some((raw) => {
    if (raw === "*") return true;
    if (raw === "local") return isLocalHostname(hostname);
    const entry = normalizeEntry(raw);
    if (entry.startsWith("*.")) return hostname.endsWith(entry.slice(1));
    return hostname === entry;
  });
};

let machineNames: string[] | undefined;

/**
 * The machine's own name and its mDNS name (`<name>.local`), lowercased.
 * Another device on the LAN may open the dev server by either. A web page
 * cannot get a browser to address it by the victim's own machine name the
 * way it can with a domain the attacker registered.
 */
const ownMachineNames = (): string[] => {
  if (machineNames) return machineNames;
  let name = "";
  try {
    name = normalizeEntry(osHostname());
  } catch {}
  machineNames =
    name && isValidAuthority(name) && isIP(name) === 0
      ? [...new Set([name, name.endsWith(".local") ? name : `${name}.local`])]
      : [];
  return machineNames;
};

/**
 * The dev server's default: `"local"`, the machine's own name and
 * `<name>.local`, the `http.hostname` it is bound to when that is a name
 * (not an address such as `0.0.0.0`), and (in `isAllowedHostname`) any IP
 * address, which DNS rebinding cannot use.
 */
export const devDefaultHosts = (
  bindHostname: string | undefined,
): DevDefaultHosts => {
  const bind = bindHostname ? normalizeEntry(bindHostname) : "";
  return {
    devDefault: [
      "local",
      ...ownMachineNames(),
      ...(bind &&
      isIP(bind) === 0 &&
      !isLocalHostname(bind) &&
      isValidAuthority(bind)
        ? [bind]
        : []),
    ],
  };
};

/**
 * What a request is checked against. An `http.allowedHosts` value always
 * wins. Unset, `bascik --server` checks nothing (undefined) and the dev
 * server checks `devDefaultHosts`.
 */
export const effectiveAllowedHosts = (
  configured: AllowedHosts | undefined,
  isProdServer: boolean,
  bindHostname: string | undefined,
): HostAllowList | undefined => {
  if (configured !== undefined) return configured;
  if (isProdServer) return undefined;
  return devDefaultHosts(bindHostname);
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

/** A refusal and the hostname it refused, for the dev server's warning. */
export interface HostGuardRefusalDetail {
  reason: HostGuardRefusal;
  /**
   * The refused hostname (the `Host`, or the `Origin`'s host), lowercased
   * and validated as an authority. Absent when the header was missing or
   * not a valid authority, so it is safe to print.
   */
  hostname?: string;
}

/**
 * Checks a request against `http.allowedHosts` (or the dev default), naming
 * the refused hostname. Returns undefined to let the request through.
 */
export const checkAllowedHostDetail = (
  req: BascikRequest,
  allowed: HostAllowList | undefined,
  trustProxy = false,
): HostGuardRefusalDetail | undefined => {
  if (allowed === undefined || allowsAnyHost(allowed)) return undefined;
  const devDefault = isDevDefault(allowed);
  const authority = addressedAuthority(req, trustProxy);
  // A browser always sends Host, so a request without one cannot come from
  // a rebinding page: the dev default lets it through (an HTTP/1.0 tool).
  if (devDefault && authority === undefined) return undefined;
  const hostname = authority ? hostnameOfAuthority(authority) : undefined;
  if (!hostname) return { reason: "host" };
  if (!isAllowedHostname(hostname, allowed))
    return { reason: "host", hostname };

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
      // The dev default allows any IP address as Host, but a page served
      // from another IP address is another site: there, an Origin that is
      // an IP address passes only when it is the addressed host itself.
      const originAllowed =
        originHost !== undefined &&
        (devDefault && isIP(originHost) !== 0
          ? originHost === hostname
          : isAllowedHostname(originHost, allowed));
      if (!originAllowed) return { reason: "origin", hostname: originHost };
    }
  }
  return undefined;
};

/**
 * Checks a request against `http.allowedHosts`. Returns the reason to refuse
 * it, or undefined to let it through. A request with no usable `Host` is
 * refused once the option is set; an unsafe-method request with an `Origin`
 * header must come from an allowed host too (`Origin: null` never does). A
 * request without `Origin` (curl, a server, a same-origin GET) is judged by
 * its `Host` alone. `"*"` lets every request through.
 */
export const checkAllowedHost = (
  req: BascikRequest,
  allowed: HostAllowList | undefined,
  trustProxy = false,
): HostGuardRefusal | undefined =>
  checkAllowedHostDetail(req, allowed, trustProxy)?.reason;

/** The plain-text 403 body. It never echoes the refused value. */
export const hostGuardMessage = (reason: HostGuardRefusal): string =>
  reason === "host"
    ? "Forbidden: this host is not in http.allowedHosts"
    : "Forbidden: this request's Origin is not in http.allowedHosts";

/** At most this many refused hosts are named in the dev server's terminal. */
export const MAX_REFUSED_HOST_WARNINGS = 20;

/**
 * The dev server's terminal warning for a refused host: once per hostname
 * and reason, and at most `MAX_REFUSED_HOST_WARNINGS` hostnames, so a flood
 * of made-up names cannot fill the log. It names only the validated
 * hostname, never the path, query string or other headers.
 */
export const createRefusedHostWarner = (
  warn: (message: string) => void,
): ((detail: HostGuardRefusalDetail, configured: boolean) => void) => {
  const warned = new Set<string>();
  let capped = false;
  return (detail, configured) => {
    const key = `${detail.reason} ${detail.hostname ?? ""}`;
    if (warned.has(key) || capped) return;
    if (warned.size >= MAX_REFUSED_HOST_WARNINGS) {
      capped = true;
      warn(
        `refused requests for more hosts; they are not named here. See http.allowedHosts at https://bascik.dev/configuration#http`,
      );
      return;
    }
    warned.add(key);
    const name = detail.hostname;
    const what =
      detail.reason === "host"
        ? name
          ? `a request for host "${name}"`
          : "a request without a valid Host header"
        : name
          ? `a POST, PUT, PATCH or DELETE from a page on "${name}"`
          : "a POST, PUT, PATCH or DELETE with an unusable Origin";
    const quoted = name ? `, "${name}"` : "";
    const fix = configured
      ? `add${quoted ? ` "${name}"` : " it"} to http.allowedHosts in the config, or set allowedHosts: "*" to allow any host`
      : `set http: { allowedHosts: ["local"${quoted}] } in the config, or allowedHosts: "*" to allow any host`;
    warn(
      `refused ${what} (403). ${configured ? "It is not in http.allowedHosts" : "The dev server answers only local names and IP addresses by default"}. To allow it, ${fix}.`,
    );
  };
};
