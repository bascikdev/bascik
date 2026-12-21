/**
 * The list: sign up, confirm, unsubscribe. Each function returns a Reply; index.ts turns it into a response.
 *
 * Rules, each with its reason:
 * - A sign-up must carry a Turnstile token that Cloudflare confirms was made by a person on our site's sign-up
 *   form, checked before the address is read or any email is sent, so a program cannot use the form to send
 *   confirmation emails. Only the hidden field and the per-visitor limit come first: a bot that filled the
 *   hidden field costs no call to Cloudflare, and the limit bounds how many calls one visitor can cause.
 * - Double opt-in. An address is only written to after its owner pressed Confirm in an email sent to it, so
 *   nobody can subscribe someone else.
 * - The sign-up answer's words never say whether an address is already on the list, so the form does not
 *   list who subscribed. Two limits, stated in README.md: while Gmail is failing a new address is told so and
 *   a subscribed one is not, and the time an answer takes is not evened out.
 * - One confirmation email per address per ten minutes and CONFIRM_DAILY_LIMIT per day in total, so the form
 *   cannot be used to flood one inbox or to spend the Gmail account's daily allowance. Both are claimed in the
 *   database before the email is sent and given back when it was not, so requests at the same moment cannot
 *   each send one.
 * - Unsubscribing deletes the row and every delivery record of that person. A pending row is deleted seven
 *   days after its last confirmation email.
 */
import { DAY, type Env, limit, log, now } from "./env.ts";
import { confirmationMail } from "./emails.ts";
import { sendMail } from "./gmail.ts";
import { readToken } from "./tokens.ts";
import { checkPerson } from "./turnstile.ts";

export interface Reply {
  status: number;
  code: string;
  message: string;
}

const CONFIRM_COOLDOWN = 600;
export const PENDING_DAYS = 7;

export const REPLIES = {
  checkInbox: {
    status: 200,
    code: "check-inbox",
    message:
      "Check your inbox. If that address is not on the list yet, a confirmation email is on its way.",
  },
  invalidEmail: {
    status: 400,
    code: "invalid-email",
    message:
      "That does not look like an email address. Check it and try again.",
  },
  rateLimited: {
    status: 429,
    code: "rate-limited",
    message:
      "Too many tries from this connection. Wait a minute, then try again.",
  },
  checkFailed: {
    status: 403,
    code: "check-failed",
    message:
      "The check that you are a person did not pass. Reload the page and try again.",
  },
  checkUnavailable: {
    status: 503,
    code: "check-unavailable",
    message:
      "The check that you are a person could not be run just now. Please try again in a few minutes.",
  },
  paused: {
    status: 503,
    code: "paused",
    message: "Sign-ups are paused for today. Please try again tomorrow.",
  },
  mailFailed: {
    status: 503,
    code: "mail-failed",
    message:
      "The confirmation email could not be sent just now. Please try again in a few minutes.",
  },
  confirmed: {
    status: 200,
    code: "confirmed",
    message:
      "You are on the list. The next Bascik release will arrive in your inbox.",
  },
  badLink: {
    status: 400,
    code: "bad-link",
    message:
      "This link is not valid. Use the button in the most recent email from us.",
  },
  expired: {
    status: 410,
    code: "expired",
    message: "This link has expired. Sign up again to get a new one.",
  },
  unsubscribed: {
    status: 200,
    code: "unsubscribed",
    message:
      "You are unsubscribed, and your address has been deleted from the list.",
  },
} as const satisfies Record<string, Reply>;

/** The address trimmed and lowercased, or null when it is not one we will write to. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254) return null;
  // One @, no spaces, quotes or header characters, a dotted domain. Strict on purpose: the address goes into
  // a mail header, and an address this rejects can still subscribe from another one.
  const match =
    /^([a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64})@([a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+)$/.exec(
      email,
    );
  if (
    !match ||
    match[1].startsWith(".") ||
    match[1].endsWith(".") ||
    match[1].includes("..")
  )
    return null;
  return email;
}

const randomId = (): string =>
  [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

export async function sentSince(
  env: Env,
  kind: "confirm" | "issue",
  since: number,
): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM sends WHERE kind = ? AND at > ?",
  )
    .bind(kind, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function subscribe(
  env: Env,
  fields: { email: unknown; trap: unknown; check: unknown },
  visitor: { key: string; ip: string | null },
): Promise<Reply> {
  // The form's hidden field is left empty by people and filled by form-filling bots. A bot gets the same
  // answer as a person and nothing happens.
  if (typeof fields.trap === "string" && fields.trap !== "") {
    log("signup.honeypot");
    return REPLIES.checkInbox;
  }
  if (!(await env.SIGNUP_RATE.limit({ key: visitor.key })).success) {
    log("signup.rate-limited");
    return REPLIES.rateLimited;
  }
  // Turnstile, before the address is read. A token that did not pass is the person's to retry with a new
  // page; a check that could not run is ours, and they try again later. Either way nothing is written or sent.
  const check = await checkPerson(env, fields.check, visitor.ip);
  if (check.outcome === "failed") {
    log("signup.turnstile-failed", { reason: check.reason });
    return REPLIES.checkFailed;
  }
  if (check.outcome === "unavailable") {
    log("signup.turnstile-unavailable", { reason: check.reason });
    return REPLIES.checkUnavailable;
  }
  const email = normalizeEmail(fields.email);
  if (!email) return REPLIES.invalidEmail;

  const time = now();
  // Asked first, for every address alike, so "paused" says nothing about who is on the list.
  if (
    (await sentSince(env, "confirm", time - DAY)) >=
    limit(env, "CONFIRM_DAILY_LIMIT")
  ) {
    log("signup.paused");
    return REPLIES.paused;
  }

  // The row is written before the email goes out, so the link in the email always finds it.
  await env.DB.prepare(
    "INSERT INTO subscribers (id, email, status, created_at) VALUES (?, ?, 'pending', ?) ON CONFLICT (email) DO NOTHING",
  )
    .bind(randomId(), email, time)
    .run();
  const row = await env.DB.prepare(
    "SELECT id, created_at, confirm_sent_at FROM subscribers WHERE email = ?",
  )
    .bind(email)
    .first<{
      id: string;
      created_at: number;
      confirm_sent_at: number | null;
    }>();
  if (!row) throw new Error("subscriber row missing after insert");

  // The claim: one statement decides whether this request may send. A confirmed address, one written to in
  // the last ten minutes, or one a request at the same moment just claimed gets the usual answer and no
  // email. Claiming also restarts the seven days a pending address is kept, so the new link lasts.
  const claim = await env.DB.prepare(
    `UPDATE subscribers SET confirm_sent_at = ?, created_at = ?
     WHERE id = ? AND status = 'pending' AND (confirm_sent_at IS NULL OR confirm_sent_at <= ?)`,
  )
    .bind(time, time, row.id, time - CONFIRM_COOLDOWN)
    .run();
  if (claim.meta.changes !== 1) return REPLIES.checkInbox;
  const counted = await env.DB.prepare(
    "INSERT INTO sends (at, kind) VALUES (?, 'confirm')",
  )
    .bind(time)
    .run();

  const result = await sendMail(
    env,
    await confirmationMail(env, row.id, email),
  );
  if (result.outcome === "sent") {
    log("signup.confirmation-sent");
    return REPLIES.checkInbox;
  }
  // Not sent, or not known to be. The person is told to try again, so the cool-down is given back; the daily
  // count is given back only when Gmail said it sent nothing.
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE subscribers SET confirm_sent_at = ?, created_at = ? WHERE id = ? AND status = 'pending'",
    ).bind(row.confirm_sent_at, row.created_at, row.id),
    ...(result.outcome === "unknown"
      ? []
      : [
          env.DB.prepare("DELETE FROM sends WHERE rowid = ?").bind(
            counted.meta.last_row_id,
          ),
        ]),
  ]);
  log("signup.mail-failed", {
    outcome: result.outcome,
    status: result.outcome === "unknown" ? 0 : result.status,
  });
  return REPLIES.mailFailed;
}

export async function confirm(env: Env, token: unknown): Promise<Reply> {
  const id =
    typeof token === "string"
      ? await readToken(env.TOKEN_SECRET, "confirm", token)
      : null;
  if (!id) return REPLIES.badLink;
  // Confirming twice is the same as confirming once.
  await env.DB.prepare(
    "UPDATE subscribers SET status = 'confirmed', confirmed_at = ? WHERE id = ? AND status = 'pending'",
  )
    .bind(now(), id)
    .run();
  const row = await env.DB.prepare(
    "SELECT status FROM subscribers WHERE id = ?",
  )
    .bind(id)
    .first<{ status: string }>();
  if (!row) return REPLIES.expired;
  log("signup.confirmed");
  return REPLIES.confirmed;
}

export async function unsubscribe(env: Env, token: unknown): Promise<Reply> {
  const id =
    typeof token === "string"
      ? await readToken(env.TOKEN_SECRET, "unsubscribe", token)
      : null;
  if (!id) return REPLIES.badLink;
  // Already gone is the same as gone. Every delivery record of this person goes with the row, so nothing
  // about them is kept and no issue waits on a delivery that can no longer be made.
  const [, removed] = await env.DB.batch([
    env.DB.prepare("DELETE FROM deliveries WHERE subscriber_id = ?").bind(id),
    env.DB.prepare("DELETE FROM subscribers WHERE id = ?").bind(id),
  ]);
  if (removed.meta.changes > 0) log("signup.unsubscribed");
  return REPLIES.unsubscribed;
}

/** Deletes sign-ups not confirmed within seven days of their last confirmation email, and send records older than two days. */
export async function purge(env: Env): Promise<void> {
  const time = now();
  const [pending] = await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM subscribers WHERE status = 'pending' AND created_at < ?",
    ).bind(time - PENDING_DAYS * DAY),
    env.DB.prepare("DELETE FROM sends WHERE at < ?").bind(time - 2 * DAY),
  ]);
  if (pending.meta.changes > 0)
    log("purge.pending", { rows: pending.meta.changes });
}

export async function listSubscribers(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT email, status, created_at, confirmed_at FROM subscribers ORDER BY created_at",
  ).all<{
    email: string;
    status: string;
    created_at: number;
    confirmed_at: number | null;
  }>();
  return {
    confirmed: results.filter((row) => row.status === "confirmed").length,
    pending: results.filter((row) => row.status === "pending").length,
    subscribers: results,
  };
}
