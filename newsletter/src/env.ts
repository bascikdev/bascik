import type { D1Database, RateLimit } from "@cloudflare/workers-types";

export interface Env {
  DB: D1Database;
  /** Per-visitor limit on sign-up requests (wrangler.jsonc, `ratelimits`). */
  SIGNUP_RATE: RateLimit;
  /** The site the sign-up form and the confirm and unsubscribe pages live on, such as https://bascik.dev. */
  SITE_ORIGIN: string;
  /** This Worker's own public origin, used in the one-click unsubscribe header. */
  API_ORIGIN: string;
  /** The From address. The Gmail account must own it or have it as a "Send mail as" alias. */
  MAIL_FROM: string;
  /** Postal address line for the footer of every issue. Empty leaves the line out. */
  POSTAL_ADDRESS?: string;
  /** Emails per rolling 24 hours: confirmations, and issues. Their sum stays under Gmail's daily limit. */
  CONFIRM_DAILY_LIMIT: string;
  ISSUE_DAILY_LIMIT: string;
  GMAIL_CLIENT_ID: string;
  GMAIL_CLIENT_SECRET: string;
  GMAIL_REFRESH_TOKEN: string;
  /** Signs the confirm and unsubscribe links. */
  TOKEN_SECRET: string;
  /** Bearer token for /admin. */
  ADMIN_TOKEN: string;
  /** The Turnstile widget's secret key, for siteverify (src/turnstile.ts). Missing: every sign-up is refused. */
  TURNSTILE_SECRET?: string;
  /** Local runs only: where the made-up Gmail and Turnstile listen. Production leaves all three unset. */
  GMAIL_API_ORIGIN?: string;
  GOOGLE_TOKEN_URL?: string;
  TURNSTILE_VERIFY_URL?: string;
}

export const now = (): number => Math.floor(Date.now() / 1000);

export const DAY = 86_400;

/** A whole number setting, or an error naming it: a missing or malformed limit never silently becomes zero. */
export function limit(
  env: Env,
  name: "CONFIRM_DAILY_LIMIT" | "ISSUE_DAILY_LIMIT",
): number {
  const value = Number(env[name]);
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(`${name} must be a whole number`);
  return value;
}

/**
 * One log line per event: a fixed code and numbers, never an address or a token, so logs hold nothing about
 * who subscribed.
 */
export function log(
  code: string,
  fields: Record<string, number | string> = {},
): void {
  console.log(JSON.stringify({ code, ...fields }));
}
