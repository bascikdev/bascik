/**
 * The whole service on this machine: the built Worker in workerd (Miniflare) with a local D1 database and the
 * rate limiter, sending to the made-up Gmail in fake-gmail.ts and checking sign-ups with its made-up Turnstile
 * siteverify. Nothing leaves the machine and no real
 * credentials are involved. Used by `yarn newsletter:dev`, the integration tests, and the docs end-to-end run.
 */
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import {
  type FakeGmail,
  LOCAL_TURNSTILE_SECRET,
  startFakeGmail,
} from "./fake-gmail.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Made-up values. The admin token is printed by `yarn newsletter:dev` and used by the local tests. */
export const LOCAL = {
  adminToken: "local-admin-token",
  tokenSecret: "local-token-secret-not-used-anywhere-else",
};

export interface LocalOptions {
  port?: number;
  gmailPort?: number;
  siteOrigin?: string;
  vars?: Record<string, string>;
}

export interface LocalService {
  origin: string;
  gmail: FakeGmail;
  runtime: Miniflare;
  /** Runs the every-minute job once, as the cron trigger would. */
  tick(): Promise<void>;
  close(): Promise<void>;
}

export async function startLocal(
  options: LocalOptions = {},
): Promise<LocalService> {
  const siteOrigin = options.siteOrigin ?? "http://localhost:8080";
  const gmail = await startFakeGmail(options.gmailPort, siteOrigin);
  const vars: Record<string, string> = {
    SITE_ORIGIN: siteOrigin,
    API_ORIGIN: "http://newsletter.test",
    MAIL_FROM: "no-reply@example.com",
    ISSUE_DAILY_LIMIT: "1200",
    CONFIRM_DAILY_LIMIT: "300",
    GMAIL_CLIENT_ID: "local-client",
    GMAIL_CLIENT_SECRET: "local-secret",
    GMAIL_REFRESH_TOKEN: "local-refresh-token",
    TOKEN_SECRET: LOCAL.tokenSecret,
    ADMIN_TOKEN: LOCAL.adminToken,
    GMAIL_API_ORIGIN: gmail.origin,
    GOOGLE_TOKEN_URL: `${gmail.origin}/token`,
    TURNSTILE_SECRET: LOCAL_TURNSTILE_SECRET,
    TURNSTILE_VERIFY_URL: `${gmail.origin}/turnstile/v0/siteverify`,
    ...options.vars,
  };
  const runtime = new Miniflare({
    host: "127.0.0.1",
    port: options.port ?? 0,
    enableDevRegistry: false,
    workers: [
      {
        config: {
          name: "newsletter",
          compatibilityDate: "2026-07-30",
          manifest: {
            mainModule: "worker.js",
            modulesRoot: `${root}.output`,
            modules: {
              "worker.js": {
                type: "esm",
                contents: await readFile(`${root}.output/worker.js`, "utf8"),
              },
            },
          },
          env: {
            DB: { type: "d1", id: "newsletter-local" },
            SIGNUP_RATE: {
              type: "rate-limit",
              namespace: "2001",
              simple: { limit: 5, period: 60 },
            },
            ...Object.fromEntries(
              Object.entries(vars).map(([name, value]) => [
                name,
                { type: "text" as const, value },
              ]),
            ),
          },
        },
      },
    ],
  });
  const database = await runtime.getD1Database("DB");
  for (const file of (await readdir(`${root}migrations`)).sort()) {
    const sql = (await readFile(`${root}migrations/${file}`, "utf8")).replace(
      /^\s*--.*$/gm,
      "",
    );
    await database.batch(
      sql
        .split(";")
        .map((statement) => statement.trim())
        .filter(Boolean)
        .map((statement) => database.prepare(statement)),
    );
  }
  const origin = (await runtime.ready).origin;
  return {
    origin,
    gmail,
    runtime,
    async tick() {
      const worker = await runtime.getWorker();
      await worker.scheduled({ cron: "* * * * *" });
    },
    async close() {
      await runtime.dispose();
      await gmail.close();
    },
  };
}
