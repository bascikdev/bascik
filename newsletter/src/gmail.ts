/**
 * Sends one email through the Gmail API as the account the refresh token belongs to.
 *
 * Every outcome is one of four, and callers have a rule for each:
 * - "sent": Gmail accepted the message. That is not proof it arrived; this service never learns of a bounce.
 * - "refused": Gmail answered that this one message is not acceptable (400, 413). Nothing was sent, and
 *   sending it again would get the same answer.
 * - "blocked": nothing was sent and the reason is not this message: the credentials were refused, a limit was
 *   reached, or Google had a fault. The next message would meet the same answer, so callers stop and keep
 *   their work for later.
 * - "unknown": no answer arrived (timeout, dropped connection), so the message may or may not have gone.
 */
import type { Env } from "./env.ts";
import { type Mail, rawMessage } from "./mime.ts";

export type SendResult =
  | { outcome: "sent" }
  | { outcome: "refused"; status: number }
  | { outcome: "blocked"; status: number }
  | { outcome: "unknown" };

const TIMEOUT_MS = 10_000;

let cached: { token: string; expiresAt: number; refreshToken: string } | null =
  null;

/**
 * An access token for the refresh token, reused until a minute before it expires. Throws GmailAuthError when
 * Google refuses or cannot be reached; nothing has been sent at that point.
 */
export class GmailAuthError extends Error {
  status: number;
  constructor(status: number) {
    super(`Google token request failed (${status})`);
    this.name = "GmailAuthError";
    this.status = status;
  }
}

export async function accessToken(env: Env, fresh = false): Promise<string> {
  if (
    !fresh &&
    cached &&
    cached.refreshToken === env.GMAIL_REFRESH_TOKEN &&
    cached.expiresAt > Date.now() + 60_000
  )
    return cached.token;
  let response: Response;
  try {
    response = await fetch(
      env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: env.GMAIL_REFRESH_TOKEN,
          client_id: env.GMAIL_CLIENT_ID,
          client_secret: env.GMAIL_CLIENT_SECRET,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
  } catch {
    throw new GmailAuthError(0);
  }
  if (!response.ok) throw new GmailAuthError(response.status);
  const body = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!body.access_token) throw new GmailAuthError(response.status);
  cached = {
    token: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 0) * 1000,
    refreshToken: env.GMAIL_REFRESH_TOKEN,
  };
  return cached.token;
}

export async function sendMail(env: Env, mail: Mail): Promise<SendResult> {
  let token: string;
  try {
    token = await accessToken(env);
  } catch (error) {
    if (!(error instanceof GmailAuthError)) throw error;
    // Nothing was sent, and no message can be until the credentials work or Google answers again.
    return { outcome: "blocked", status: error.status };
  }
  let response: Response;
  try {
    response = await fetch(
      `${env.GMAIL_API_ORIGIN || "https://gmail.googleapis.com"}/gmail/v1/users/me/messages/send`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ raw: rawMessage(mail) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
  } catch {
    return { outcome: "unknown" };
  }
  if (response.ok) return { outcome: "sent" };
  // 401: the access token was revoked early; the next send asks for a new one.
  if (response.status === 401) cached = null;
  // 400 and 413 are about this message. Everything else is about the account or Gmail itself: 401 and 403
  // (credentials, permission, and both the per-minute and the daily limit), 429, and 5xx faults.
  const outcome = [400, 413].includes(response.status) ? "refused" : "blocked";
  return { outcome, status: response.status };
}
