/**
 * Asks Cloudflare Turnstile whether a sign-up came from a person: the form gets a token from the Turnstile
 * widget, and this module redeems it once with siteverify
 * (https://developers.cloudflare.com/turnstile/get-started/server-side-validation/).
 *
 * Every outcome is one of three, and subscribe() has a rule for each:
 * - "passed": siteverify said success, for a widget on the site's own host, for the sign-up action.
 * - "failed": the token is missing, too long, refused, spent, or was made on another host or for another
 *   action. The person reloads the page and gets a new one.
 * - "unavailable": no usable answer (timeout, dropped connection, a fault at Cloudflare), or our secret is
 *   missing or refused. That is not the person's doing, so they are told to try again later.
 *
 * `reason` is a fixed word for the log. Nothing from the request (the token, the IP address) is ever logged.
 */
import type { Env } from "./env.ts";

/** The action the form's widget is rendered with (docs newsletter-signup.ts). */
export const SIGNUP_ACTION = "newsletter-signup";

/** Cloudflare's own limit on a token's length. A longer value is not a token. */
const MAX_TOKEN_LENGTH = 2048;

/** As for the calls to Google (gmail.ts). */
const TIMEOUT_MS = 10_000;

export type CheckResult =
  | { outcome: "passed" }
  | { outcome: "failed"; reason: string }
  | { outcome: "unavailable"; reason: string };

interface Siteverify {
  success?: boolean;
  hostname?: string;
  action?: string;
  "error-codes"?: string[];
}

/** POSTs to siteverify. Returns null when no usable answer came back. */
async function siteverify(
  env: Env,
  fields: Record<string, string>,
): Promise<Siteverify | null> {
  try {
    const response = await fetch(
      env.TURNSTILE_VERIFY_URL ||
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: new URLSearchParams(fields),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!response.ok) return null;
    return (await response.json()) as Siteverify;
  } catch {
    return null;
  }
}

/** Codes that mean our secret is wrong, not the person's token. */
const SECRET_ERRORS = ["missing-input-secret", "invalid-input-secret"];

export async function checkPerson(
  env: Env,
  token: unknown,
  ip: string | null,
): Promise<CheckResult> {
  // Fail closed: without the secret no token can be checked, so nobody passes.
  if (!env.TURNSTILE_SECRET)
    return { outcome: "unavailable", reason: "no-secret" };
  if (
    typeof token !== "string" ||
    token === "" ||
    token.length > MAX_TOKEN_LENGTH
  )
    return { outcome: "failed", reason: "missing" };
  const answer = await siteverify(env, {
    secret: env.TURNSTILE_SECRET,
    response: token,
    ...(ip ? { remoteip: ip } : {}),
  });
  if (!answer) return { outcome: "unavailable", reason: "no-answer" };
  const codes = answer["error-codes"] ?? [];
  if (codes.some((code) => SECRET_ERRORS.includes(code)))
    return { outcome: "unavailable", reason: "secret-refused" };
  if (codes.includes("internal-error"))
    return { outcome: "unavailable", reason: "internal-error" };
  if (answer.success !== true) return { outcome: "failed", reason: "refused" };
  // A token made by our widget on another site, or for another form, is not a sign-up from this one.
  if (answer.hostname !== new URL(env.SITE_ORIGIN).hostname)
    return { outcome: "failed", reason: "hostname" };
  if (answer.action !== SIGNUP_ACTION)
    return { outcome: "failed", reason: "action" };
  return { outcome: "passed" };
}

/**
 * For /admin/health: true when Cloudflare accepts our secret. It redeems a made-up token, which siteverify
 * refuses as a bad response when the secret is right and as a bad secret when it is not; nothing is spent.
 * False too when siteverify gives no usable answer, since every sign-up would be refused then as well.
 */
export async function secretWorks(env: Env): Promise<boolean> {
  if (!env.TURNSTILE_SECRET) return false;
  const answer = await siteverify(env, {
    secret: env.TURNSTILE_SECRET,
    response: "health-check",
  });
  if (!answer) return false;
  const codes = answer["error-codes"] ?? [];
  return ![...SECRET_ERRORS, "internal-error"].some((code) =>
    codes.includes(code),
  );
}
