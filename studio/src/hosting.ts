/**
 * The options for running the studio somewhere other than one person's own
 * computer: on a server, behind a reverse proxy and a sign-in of the
 * developer's own. Each has a flag and an environment variable (the flag
 * wins); with none of them the studio is what it always was, on localhost.
 *
 * | Flag                   | Environment                   | Default                               |
 * | ---------------------- | ----------------------------- | ------------------------------------- |
 * | `--host <name>`        | `BASCIK_STUDIO_HOST`          | `localhost` (127.0.0.1 and ::1)       |
 * | `--public-url <url>`   | `BASCIK_STUDIO_PUBLIC_URL`    | `http://localhost:<port>`             |
 * | `--frame-origin <pat>` | `BASCIK_STUDIO_FRAME_ORIGIN`  | `http://f{n}.localhost:<project-port>`|
 * | `--trust-proxy`        | `BASCIK_STUDIO_TRUST_PROXY=1` | off                                   |
 * | `--allow-origin <o>`   | `BASCIK_STUDIO_ALLOW_ORIGINS` | none (comma-separated in the env)     |
 * | `--auth <module>`      | `BASCIK_STUDIO_AUTH`          | none: the local rule                  |
 * | `--save-hook <module>` | `BASCIK_STUDIO_SAVE_HOOK`     | none                                  |
 * | `--mcp-http`           | `BASCIK_STUDIO_MCP_HTTP=1`    | off                                   |
 *
 * And the rule that holds in every mode: a frame's page is never on the
 * studio's origin, nor on an origin allowed to write, so a page in a frame
 * cannot use the studio's API (checked here at start, and by the write
 * guard on every request, `decideWrite`).
 */
import { isAbsolute, resolve } from "node:path";

export interface Hosting {
  /** The interface the studio listens on. */
  host: string;
  /** The studio's port, and the port its frames are served on. */
  port: number;
  projectPort: number;
  /** The studio's origin as browsers reach it. */
  publicUrl: string;
  /** The frames' origin, `{n}` for the frame's number, or one origin for all. */
  frameOrigin: string;
  /** Read X-Forwarded-Host as the address a request was sent to. */
  trustProxy: boolean;
  /** Origins besides the studio's own whose pages may change things. */
  allowOrigins: string[];
  /** Absolute paths of the hook modules, or null. */
  auth: string | null;
  saveHook: string | null;
  mcpHttp: boolean;
  /**
   * Local mode: listening on this computer's loopback only, at local
   * names. Only then is a request with no Origin (a program, not a page)
   * let through without an auth hook, as it always was.
   */
  local: boolean;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
/** The names a browser on this computer reaches the studio by. */
export const isLocalName = (hostname: string): boolean =>
  LOOPBACK.has(hostname) || hostname.endsWith(".localhost");

export interface HostingInput {
  port: number;
  projectPort: number;
  host?: string;
  publicUrl?: string;
  frameOrigin?: string;
  trustProxy?: boolean;
  allowOrigin?: string[];
  auth?: string;
  saveHook?: string;
  mcpHttp?: boolean;
}

/** The values from the environment, for what no flag gave. */
export function fromEnvironment(
  env: Record<string, string | undefined>,
): Omit<HostingInput, "port" | "projectPort"> {
  const on = (value: string | undefined) =>
    value !== undefined && /^(1|true|yes)$/i.test(value.trim());
  const list = env.BASCIK_STUDIO_ALLOW_ORIGINS?.split(",")
    .map((each) => each.trim())
    .filter(Boolean);
  return {
    host: env.BASCIK_STUDIO_HOST || undefined,
    publicUrl: env.BASCIK_STUDIO_PUBLIC_URL || undefined,
    frameOrigin: env.BASCIK_STUDIO_FRAME_ORIGIN || undefined,
    trustProxy: on(env.BASCIK_STUDIO_TRUST_PROXY),
    allowOrigin: list?.length ? list : undefined,
    auth: env.BASCIK_STUDIO_AUTH || undefined,
    saveHook: env.BASCIK_STUDIO_SAVE_HOOK || undefined,
    mcpHttp: on(env.BASCIK_STUDIO_MCP_HTTP),
  };
}

/**
 * An origin as written: `http` or `https`, a host, an optional port, and
 * nothing after (a `/` alone is allowed). Returns the origin, or throws
 * saying what is wrong with it.
 */
export function parseOrigin(value: string, what: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(
      `${what} "${value}" is not a URL such as https://studio.example.com.`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${what} "${value}" must start with http:// or https://.`);
  }
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `${what} "${value}" must be an origin only (scheme, host and port), with no path, query or user.`,
    );
  }
  return url.origin;
}

/**
 * A frame origin pattern: an origin, with `{n}` at most once, in the host
 * (`https://f{n}.frames.example.com`). Returns it with the origin's own
 * spelling, `{n}` kept.
 */
export function parseFrameOrigin(value: string): string {
  const count = value.split("{n}").length - 1;
  if (count > 1) {
    throw new Error(`--frame-origin "${value}" has {n} more than once.`);
  }
  const origin = parseOrigin(value.replace("{n}", "1"), "--frame-origin");
  if (count === 1) {
    const host = new URL(origin).hostname;
    const at = value.indexOf("{n}");
    const hostStart = value.indexOf("//") + 2;
    if (at < hostStart || at > hostStart + host.length) {
      throw new Error(
        `--frame-origin "${value}": {n} must be in the host name, such as https://f{n}.frames.example.com.`,
      );
    }
    // Put {n} back where it was in the parsed (lowercased) origin.
    const before = value.slice(hostStart, at).toLowerCase();
    const scheme = origin.slice(0, origin.indexOf("//") + 2);
    const rest = origin.slice(scheme.length + before.length + 1);
    return `${scheme}${before}{n}${rest}`;
  }
  return origin;
}

/** A regular expression that matches the frame origins of a pattern. */
export function frameOriginMatcher(pattern: string): RegExp {
  const escaped = pattern
    .split("{n}")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${escaped.join("[1-9][0-9]*")}$`);
}

/** A file named by an option, from the current folder. */
const fileOption = (value: string | undefined, cwd: string): string | null =>
  value === undefined ? null : isAbsolute(value) ? value : resolve(cwd, value);

/**
 * The hosting options, checked. Every refusal says what to change. The
 * isolation rule: no frame origin may be the studio's origin or an origin
 * allowed to write.
 */
export function readHosting(input: HostingInput, cwd: string): Hosting {
  const host = input.host ?? "localhost";
  if (/[\s/]/.test(host) || host === "") {
    throw new Error(`--host "${host}" is not a host name or address.`);
  }
  const publicUrl = parseOrigin(
    input.publicUrl ?? `http://localhost:${input.port}`,
    "--public-url",
  );
  const frameOrigin = parseFrameOrigin(
    input.frameOrigin ?? `http://f{n}.localhost:${input.projectPort}`,
  );
  const allowOrigins = (input.allowOrigin ?? []).map((each) => {
    if (each === "*") {
      throw new Error(
        "--allow-origin * would let every site change the project. Name each origin.",
      );
    }
    return parseOrigin(each, "--allow-origin");
  });
  const frames = frameOriginMatcher(frameOrigin);
  for (const origin of [publicUrl, ...allowOrigins]) {
    if (frames.test(origin)) {
      throw new Error(
        `The frame origin ${frameOrigin} includes ${origin}, which may change the project. Put the frames on another host or port, so a page in a frame cannot use the studio's API.`,
      );
    }
  }
  const frameHost = new URL(frameOrigin.replace("{n}", "1")).hostname;
  return {
    host,
    port: input.port,
    projectPort: input.projectPort,
    publicUrl,
    frameOrigin,
    trustProxy: input.trustProxy ?? false,
    allowOrigins,
    auth: fileOption(input.auth, cwd),
    saveHook: fileOption(input.saveHook, cwd),
    mcpHttp: input.mcpHttp ?? false,
    local:
      LOOPBACK.has(host) &&
      isLocalName(new URL(publicUrl).hostname) &&
      isLocalName(frameHost),
  };
}

/* ---- Which address a request was sent to ---- */

/**
 * The host (name and port) a request was sent to: the Host header, or,
 * with --trust-proxy, the first X-Forwarded-Host (a proxy appends to it).
 * Lowercased; a port that is the scheme's default is dropped. Null when
 * there is none or it is not a host.
 */
export function requestHost(
  headers: Headers,
  trustProxy: boolean,
  scheme: "http:" | "https:",
): string | null {
  const forwarded = trustProxy
    ? headers.get("x-forwarded-host")?.split(",")[0]?.trim()
    : undefined;
  const raw = forwarded || headers.get("host");
  if (!raw || /[\s/@?#]/.test(raw)) return null;
  try {
    return new URL(`${scheme}//${raw}`).host;
  } catch {
    return null;
  }
}

/** The origin of `host` when it is one of the names a listener answers. */
export function addressed(
  hosting: Hosting,
  listener: "studio" | "frames",
  headers: Headers,
): string | null {
  const own =
    listener === "studio"
      ? [hosting.publicUrl]
      : [hosting.frameOrigin.replace("{n}", "1")];
  const scheme = new URL(own[0]).protocol as "http:" | "https:";
  const host = requestHost(headers, hosting.trustProxy, scheme);
  if (host === null) return null;
  const origin = `${scheme}//${host}`;
  if (listener === "studio" && origin === hosting.publicUrl) return origin;
  if (
    listener === "frames" &&
    frameOriginMatcher(hosting.frameOrigin).test(origin)
  ) {
    return origin;
  }
  // This computer's own names, on the port the listener has, always work:
  // a browser on the same computer, a health check in a container. The
  // same header is read (with --trust-proxy, the forwarded one), so a name
  // a proxy was sent to never falls back to the proxy's own Host.
  const port = listener === "studio" ? hosting.port : hosting.projectPort;
  const local = requestHost(headers, hosting.trustProxy, "http:");
  if (local === null) return null;
  const { hostname, port: given } = new URL(`http://${local}`);
  const isFrameName =
    listener === "frames" && /^f[1-9][0-9]*\.localhost$/.test(hostname);
  if (given === String(port) && (LOOPBACK.has(hostname) || isFrameName)) {
    return `http://${local}`;
  }
  return null;
}

/* ---- The write guard ---- */

export type Decision =
  { ok: true } | { ok: false; status: number; message: string };

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * May this request change the project? Reads (GET, HEAD, OPTIONS) always
 * may: a browser does not let another site read the answer. A change may
 * when:
 * - it has an Origin header naming the address it was sent to (the
 *   studio's own page), the public URL, or an --allow-origin;
 * - it has no Origin but `Sec-Fetch-Site: same-origin` (a browser that
 *   sends no Origin);
 * - it has neither (a program, not a page) and either the studio is in
 *   local mode, as it always allowed, or an auth hook let it in.
 * A frame's origin is never among the allowed (readHosting), so a frame's
 * page is always refused.
 */
export function decideWrite(
  hosting: Hosting,
  request: {
    method: string;
    origin: string | null;
    secFetchSite: string | null;
    /** The origin the request was sent to (addressed()). */
    addressedTo: string;
    authenticated: boolean;
  },
): Decision {
  if (SAFE.has(request.method)) return { ok: true };
  const refused = (message: string): Decision => ({
    ok: false,
    status: 403,
    message,
  });
  if (request.origin !== null) {
    const allowed =
      request.origin === request.addressedTo ||
      request.origin === hosting.publicUrl ||
      hosting.allowOrigins.includes(request.origin);
    return allowed
      ? { ok: true }
      : refused(
          `This request did not come from the studio: its page is at ${request.origin}. Changes come from ${hosting.publicUrl}${hosting.allowOrigins.length ? ` or ${hosting.allowOrigins.join(", ")}` : ""} (--allow-origin adds one).`,
        );
  }
  if (request.secFetchSite !== null) {
    return request.secFetchSite.trim().toLowerCase() === "same-origin"
      ? { ok: true }
      : refused("This request did not come from the studio.");
  }
  if (hosting.local || request.authenticated) return { ok: true };
  return refused(
    "This request has no Origin header, so it is from a program, not the studio's page. Outside local mode a program may change the project only through an auth hook (--auth).",
  );
}
