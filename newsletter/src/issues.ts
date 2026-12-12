/**
 * Issues: an email written once and delivered to every confirmed subscriber.
 *
 * Rules, each with its reason:
 * - An issue is queued only after a test of exactly that content was sent to someone, so what goes to the list
 *   is what was read in an inbox. Saving different content clears the test.
 * - An issue is a draft until it is queued. Queuing copies the confirmed list as it is at that moment; someone
 *   who confirms later gets the next issue, not this one.
 * - A subscriber never gets an issue twice. A delivery is claimed (queued -> sending) in the database before
 *   Gmail is called, and a send whose outcome is never learned is marked `unknown` and left alone: a missed
 *   email is better than a repeated one.
 * - At most ISSUE_DAILY_LIMIT issue emails go out per rolling 24 hours and BATCH per run (one run a minute),
 *   so the Gmail account's limits are never reached. What is left waits in the queue and goes out when the
 *   budget allows, without anyone starting it again.
 * - When Gmail sends nothing for a reason that is not this message (a limit, a fault, refused credentials),
 *   the delivery goes back in the queue and the run ends. It stays queued for as long as that lasts: a
 *   problem with the account must never use up the list. Gmail refusing one message marks that delivery
 *   failed and the rest go on.
 * - A queued issue can be stopped: cancelling marks what is still queued as failed ("cancelled").
 */
import { DAY, type Env, limit, log, now } from "./env.ts";
import { type IssueContent, issueMail } from "./emails.ts";
import { sendMail } from "./gmail.ts";
import { normalizeEmail, sentSince } from "./subscribers.ts";

export const BATCH = 20;
/** A claimed delivery with no result after this long had its run cut off mid-send. */
const STUCK_SECONDS = 600;

export interface Result {
  status: number;
  body: Record<string, unknown>;
}

const KEY = /^[a-z0-9][a-z0-9.-]{0,63}$/;
export const validKey = (key: string): boolean => KEY.test(key);

interface IssueRow extends IssueContent {
  key: string;
  status: "draft" | "sending" | "sent";
  tested_at: number | null;
}

const findIssue = (env: Env, key: string) =>
  env.DB.prepare(
    "SELECT key, subject, html, text, status, tested_at FROM issues WHERE key = ?",
  )
    .bind(key)
    .first<IssueRow>();

export async function saveIssue(
  env: Env,
  key: string,
  input: unknown,
): Promise<Result> {
  const { subject, html, text } = (input ?? {}) as Record<string, unknown>;
  if (
    typeof subject !== "string" ||
    typeof html !== "string" ||
    typeof text !== "string" ||
    !subject.trim() ||
    !html.trim() ||
    !text.trim() ||
    subject.length > 200 ||
    html.length > 200_000 ||
    text.length > 100_000
  )
    return {
      status: 400,
      body: {
        error: "subject, html and text are required, within size limits",
      },
    };
  // Only a draft can be replaced: what was queued is what subscribers get.
  await env.DB.prepare(
    `INSERT INTO issues (key, subject, html, text, status, created_at) VALUES (?, ?, ?, ?, 'draft', ?)
     ON CONFLICT (key) DO UPDATE SET subject = excluded.subject, html = excluded.html, text = excluded.text,
       tested_at = CASE WHEN issues.subject = excluded.subject AND issues.html = excluded.html
         AND issues.text = excluded.text THEN issues.tested_at ELSE NULL END
     WHERE issues.status = 'draft'`,
  )
    .bind(key, subject.trim(), html, text, now())
    .run();
  const saved = await findIssue(env, key);
  if (saved?.status !== "draft")
    return {
      status: 409,
      body: { error: `issue ${key} was already queued and cannot change` },
    };
  return issueStatus(env, key);
}

export async function issueStatus(env: Env, key: string): Promise<Result> {
  const issue = await findIssue(env, key);
  if (!issue) return { status: 404, body: { error: `no issue ${key}` } };
  const { results } = await env.DB.prepare(
    "SELECT status, COUNT(*) AS n FROM deliveries WHERE issue_key = ? GROUP BY status",
  )
    .bind(key)
    .all<{ status: string; n: number }>();
  const deliveries = { queued: 0, sending: 0, sent: 0, failed: 0, unknown: 0 };
  for (const row of results)
    deliveries[row.status as keyof typeof deliveries] = row.n;
  return {
    status: 200,
    body: {
      key,
      subject: issue.subject,
      status: issue.status,
      tested: issue.tested_at !== null,
      deliveries,
    },
  };
}

/** Sends the issue to one address that is not a subscriber, to look at it in a real inbox first. */
export async function testIssue(
  env: Env,
  key: string,
  input: unknown,
): Promise<Result> {
  const to = normalizeEmail((input as Record<string, unknown> | null)?.to);
  if (!to)
    return { status: 400, body: { error: "to must be an email address" } };
  const issue = await findIssue(env, key);
  if (!issue) return { status: 404, body: { error: `no issue ${key}` } };
  const time = now();
  if (
    (await sentSince(env, "issue", time - DAY)) >=
    limit(env, "ISSUE_DAILY_LIMIT")
  )
    return {
      status: 429,
      body: { error: "the daily issue budget is used up" },
    };
  const result = await sendMail(env, await issueMail(env, issue, null, to));
  if (result.outcome === "sent" || result.outcome === "unknown")
    await env.DB.prepare("INSERT INTO sends (at, kind) VALUES (?, 'issue')")
      .bind(time)
      .run();
  if (result.outcome === "sent") {
    await env.DB.prepare(
      "UPDATE issues SET tested_at = ? WHERE key = ? AND subject = ? AND html = ? AND text = ?",
    )
      .bind(time, key, issue.subject, issue.html, issue.text)
      .run();
    return { status: 200, body: { sent: true } };
  }
  return {
    status: 502,
    body: {
      sent: false,
      error:
        result.outcome === "unknown"
          ? "Gmail did not answer; the test may or may not have been sent"
          : `Gmail refused the test (${result.status})`,
    },
  };
}

export async function queueIssue(env: Env, key: string): Promise<Result> {
  const issue = await findIssue(env, key);
  if (!issue) return { status: 404, body: { error: `no issue ${key}` } };
  if (issue.status === "draft") {
    if (issue.tested_at === null)
      return {
        status: 409,
        body: {
          error: `issue ${key} has not been tested: send a test of it first`,
        },
      };
    const time = now();
    // One transaction: the list is copied and the issue leaves draft together, or neither happens. Asking
    // twice copies nothing the second time.
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO deliveries (issue_key, subscriber_id, status, updated_at)
         SELECT ?, id, 'queued', ? FROM subscribers WHERE status = 'confirmed'`,
      ).bind(key, time),
      env.DB.prepare(
        "UPDATE issues SET status = 'sending', queued_at = ? WHERE key = ? AND status = 'draft' AND tested_at IS NOT NULL",
      ).bind(time, key),
    ]);
    log("issue.queued");
  }
  return issueStatus(env, key);
}

/** Stops an issue: what is still queued will not be sent. What already went out stays as it is. */
export async function cancelIssue(env: Env, key: string): Promise<Result> {
  const stopped = await env.DB.prepare(
    "UPDATE deliveries SET status = 'failed', error = 'cancelled', updated_at = ? WHERE issue_key = ? AND status = 'queued'",
  )
    .bind(now(), key)
    .run();
  log("issue.cancelled", { rows: stopped.meta.changes });
  return issueStatus(env, key);
}

/** One run of the queue. Called every minute by the cron trigger. */
export async function deliverBatch(env: Env): Promise<{ sent: number }> {
  const time = now();
  const stuck = await env.DB.prepare(
    "UPDATE deliveries SET status = 'unknown', updated_at = ? WHERE status = 'sending' AND updated_at < ?",
  )
    .bind(time, time - STUCK_SECONDS)
    .run();
  if (stuck.meta.changes > 0)
    log("issue.unknown", { rows: stuck.meta.changes });

  const budget =
    limit(env, "ISSUE_DAILY_LIMIT") -
    (await sentSince(env, "issue", time - DAY));
  let sent = 0;
  if (budget > 0) {
    const { results } = await env.DB.prepare(
      `SELECT d.issue_key, d.subscriber_id, s.email
       FROM deliveries d
       JOIN subscribers s ON s.id = d.subscriber_id AND s.status = 'confirmed'
       JOIN issues i ON i.key = d.issue_key
       WHERE d.status = 'queued'
       ORDER BY i.queued_at, d.subscriber_id
       LIMIT ?`,
    )
      .bind(Math.min(BATCH, budget))
      .all<{ issue_key: string; subscriber_id: string; email: string }>();
    // A batch is nearly always one issue, so its text is read once, not once per row.
    const issues = new Map<string, IssueRow | null>();

    for (const row of results) {
      if (!issues.has(row.issue_key))
        issues.set(row.issue_key, await findIssue(env, row.issue_key));
      const issue = issues.get(row.issue_key);
      if (!issue) continue;
      // Written before the claim: if anything here fails, nothing has been claimed.
      const mail = await issueMail(env, issue, row.subscriber_id, row.email);
      const where = "WHERE issue_key = ? AND subscriber_id = ?";
      // The claim. Two runs that overlap cannot both get the row, and a row deleted by an unsubscribe a
      // moment ago is not sent to.
      const claim = await env.DB.prepare(
        `UPDATE deliveries SET status = 'sending', attempts = attempts + 1, updated_at = ? ${where} AND status = 'queued'`,
      )
        .bind(now(), row.issue_key, row.subscriber_id)
        .run();
      if (claim.meta.changes !== 1) continue;

      const result = await sendMail(env, mail);
      if (result.outcome === "unknown") {
        // Left as `sending`; a later run marks it `unknown`. It is counted against the budget as if sent.
        await env.DB.prepare("INSERT INTO sends (at, kind) VALUES (?, 'issue')")
          .bind(now())
          .run();
        log("issue.no-answer");
        break;
      }
      if (result.outcome === "blocked") {
        // Nothing was sent and the next message would meet the same answer: back in the queue, run over.
        await env.DB.prepare(
          `UPDATE deliveries SET status = 'queued', error = ?, updated_at = ? ${where}`,
        )
          .bind(
            `gmail ${result.status}`,
            now(),
            row.issue_key,
            row.subscriber_id,
          )
          .run();
        log("issue.blocked", { status: result.status });
        break;
      }
      if (result.outcome === "refused") {
        await env.DB.prepare(
          `UPDATE deliveries SET status = 'failed', error = ?, updated_at = ? ${where}`,
        )
          .bind(
            `gmail ${result.status}`,
            now(),
            row.issue_key,
            row.subscriber_id,
          )
          .run();
        log("issue.failed", { status: result.status });
        continue;
      }
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE deliveries SET status = 'sent', error = NULL, updated_at = ? ${where}`,
        ).bind(now(), row.issue_key, row.subscriber_id),
        env.DB.prepare("INSERT INTO sends (at, kind) VALUES (?, 'issue')").bind(
          now(),
        ),
      ]);
      sent++;
    }
  }

  // An issue with nothing left to send or to learn about is finished. "sent" here means the run is over; the
  // delivery counts say how it went.
  const finished = await env.DB.prepare(
    `UPDATE issues SET status = 'sent', finished_at = ?
     WHERE status = 'sending'
       AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.issue_key = issues.key AND d.status IN ('queued', 'sending'))`,
  )
    .bind(now())
    .run();
  if (sent > 0 || finished.meta.changes > 0)
    log("issue.run", { sent, finished: finished.meta.changes });
  return { sent };
}
