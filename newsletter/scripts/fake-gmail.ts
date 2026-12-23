/**
 * A made-up Google for local runs and tests: the OAuth token endpoint and Gmail's messages.send. It keeps every
 * message it accepts so a test can read the email a person would get, and can be told to fail the way Google
 * does. It also stands in for Cloudflare Turnstile's siteverify, so a local sign-up never leaves the machine.
 *
 *   GET  /messages          the accepted messages, decoded: { to, subject, text, html, images, headers }
 *   POST /mode  {send, token, verify}   how the next requests are answered (see Mode)
 *   POST /reset             forget messages, back to normal
 *   POST /turnstile/v0/siteverify   accepts TURNSTILE_TEST_TOKEN with LOCAL_TURNSTILE_SECRET, nothing else
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Mode {
  /** "ok", an HTTP status to answer with, or "hang" to never answer (the Worker's timeout decides). */
  send: "ok" | "hang" | number;
  token: "ok" | number;
  /**
   * siteverify: "ok", an HTTP status, "hang", or a passed check made on another host ("other-host") or for
   * another action ("other-action").
   */
  verify: "ok" | "hang" | "other-host" | "other-action" | number;
}

/**
 * The token Cloudflare's test site keys produce (https://developers.cloudflare.com/turnstile/troubleshooting/testing/),
 * so the docs with the real widget and the site key 1x00000000000000000000BB, and the browser tests with their
 * made-up widget, both pass here.
 */
export const TURNSTILE_TEST_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
export const LOCAL_TURNSTILE_SECRET = "local-turnstile-secret";

export interface CapturedMail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** The pictures sent inside the email, by Content-ID, in base64. */
  images: Record<string, string>;
  headers: Record<string, string>;
}

const decode = (value: string) => Buffer.from(value, "base64").toString("utf8");

/** The parts of a multipart body, those of a nested multipart included, each as its headers and its body. */
function readParts(contentType: string, body: string): [string, string][] {
  const boundary = /boundary="([^"]+)"/.exec(contentType)?.[1];
  if (!boundary) throw new Error(`no boundary in "${contentType}"`);
  // What precedes the first boundary and what follows the closing one is not a part.
  return body
    .split(`--${boundary}`)
    .slice(1, -1)
    .flatMap((part): [string, string][] => {
      const end = part.indexOf("\r\n\r\n");
      const head = part.slice(0, end).trim();
      const content = part.slice(end + 4);
      return head.startsWith("Content-Type: multipart/")
        ? readParts(head, content)
        : [[head, content.replace(/\s+/g, "")]];
    });
}

/** Reads the message the Worker built: headers, then the base64 parts. */
export function parseRaw(raw: string): CapturedMail {
  const message = Buffer.from(raw, "base64url").toString("utf8");
  const [head, ...rest] = message.split("\r\n\r\n");
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  const parts = readParts(headers["content-type"] ?? "", rest.join("\r\n\r\n"));
  const bodyOf = (type: string) =>
    decode(
      parts.find(([head]) => head.startsWith(`Content-Type: ${type}`))?.[1] ??
        "",
    );
  const images: Record<string, string> = {};
  for (const [head, content] of parts) {
    const id = /^Content-ID: <(.+)>$/m.exec(head)?.[1];
    if (id) images[id] = content;
  }
  const subject = headers.subject.replace(
    /=\?UTF-8\?B\?([^?]+)\?=\s*/g,
    (_, word) => decode(word),
  );
  return {
    to: headers.to,
    subject,
    text: bodyOf("text/plain"),
    html: bodyOf("text/html"),
    images,
    headers,
  };
}

export interface FakeGmail {
  origin: string;
  messages: CapturedMail[];
  mode: Mode;
  tokenRequests: number;
  /** How many times siteverify was asked. */
  verifyRequests: number;
  reset(): void;
  close(): Promise<void>;
}

/** `siteOrigin` is the site the made-up widget runs on: siteverify reports its host, as Cloudflare does. */
export async function startFakeGmail(
  port = 0,
  siteOrigin = "http://localhost:8080",
): Promise<FakeGmail> {
  const state = {
    messages: [] as CapturedMail[],
    mode: { send: "ok", token: "ok", verify: "ok" } as Mode,
    tokenRequests: 0,
    verifyRequests: 0,
  };
  const hanging = new Set<import("node:http").ServerResponse>();
  const server: Server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const path = request.url ?? "";
    if (path === "/token") {
      state.tokenRequests++;
      if (state.mode.token !== "ok")
        return reply(state.mode.token, { error: "invalid_grant" });
      const form = new URLSearchParams(body);
      if (
        form.get("grant_type") !== "refresh_token" ||
        !form.get("refresh_token")
      )
        return reply(400, { error: "invalid_request" });
      return reply(200, {
        access_token: "fake-access-token",
        expires_in: 3600,
        token_type: "Bearer",
      });
    }
    if (path === "/gmail/v1/users/me/messages/send") {
      if (request.headers.authorization !== "Bearer fake-access-token")
        return reply(401, { error: { code: 401 } });
      if (state.mode.send === "hang") return void hanging.add(response);
      if (state.mode.send !== "ok")
        return reply(state.mode.send, { error: { code: state.mode.send } });
      state.messages.push(parseRaw(JSON.parse(body).raw));
      return reply(200, { id: `fake-${state.messages.length}` });
    }
    if (path === "/turnstile/v0/siteverify") {
      state.verifyRequests++;
      const verify = state.mode.verify;
      if (verify === "hang") return void hanging.add(response);
      if (typeof verify === "number") return reply(verify, {});
      const form = new URLSearchParams(body);
      if (form.get("secret") !== LOCAL_TURNSTILE_SECRET)
        return reply(200, {
          success: false,
          "error-codes": ["invalid-input-secret"],
        });
      if (form.get("response") !== TURNSTILE_TEST_TOKEN)
        return reply(200, {
          success: false,
          "error-codes": ["invalid-input-response"],
        });
      return reply(200, {
        success: true,
        challenge_ts: new Date().toISOString(),
        hostname:
          verify === "other-host"
            ? "elsewhere.example"
            : new URL(siteOrigin).hostname,
        action: verify === "other-action" ? "other" : "newsletter-signup",
        "error-codes": [],
      });
    }
    if (path === "/messages") return reply(200, state.messages);
    if (path === "/mode") {
      Object.assign(state.mode, JSON.parse(body));
      return reply(200, state.mode);
    }
    if (path === "/reset") {
      fake.reset();
      return reply(200, {});
    }
    reply(404, {});
  });
  await new Promise<void>((resolve) =>
    server.listen(port, "127.0.0.1", resolve),
  );
  const fake: FakeGmail = {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    get messages() {
      return state.messages;
    },
    get mode() {
      return state.mode;
    },
    get tokenRequests() {
      return state.tokenRequests;
    },
    get verifyRequests() {
      return state.verifyRequests;
    },
    reset() {
      state.messages.length = 0;
      state.tokenRequests = 0;
      state.verifyRequests = 0;
      state.mode.send = "ok";
      state.mode.token = "ok";
      state.mode.verify = "ok";
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const response of hanging) response.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return fake;
}
