import { type Env, digest, now } from "./platform.ts";
import { ProviderError } from "./providers.ts";

/**
 * How often the scheduled sweep re-checks a settled order (submitted or
 * shipped, with no refund in progress) against Stripe and Printful. Webhooks
 * report changes as they happen; this daily check only catches one that never
 * arrived.
 */
export const safetyNetSeconds = 86400;

/** Every refund-check alert reason starts with this, so a later successful
 * Printful sync leaves it in place and a later successful refund check can
 * clear it. */
export const refundCheckPrefix = "Refund check: ";

/** Every alert reason for a shipped order's daily Printful check starts with
 * this, so the next successful check can resolve it. */
export const shippedCheckPrefix = "Shipped order check: ";

/** How many checks in a row may fail for a transient reason before the
 * operator is alerted. */
export const transientAttemptsBeforeAlert = 8;

/** Whether trying again later can fix this error: a timeout, a dropped
 * connection, a provider 5xx or 429, or a database hiccup. Anything else
 * (mismatched records, other provider 4xx responses, unreadable data) will
 * fail the same way next time. */
export function transientError(error: unknown) {
  if (error instanceof ProviderError)
    return error.status >= 500 || error.status === 429;
  if (!(error instanceof Error)) return false;
  return (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    // fetch rejects with a TypeError when the connection fails.
    error instanceof TypeError ||
    /\bD1_|SQLITE_BUSY|network/i.test(error.message)
  );
}

/** A transient error's short name and message, for logs and alert reasons. */
export function errorReason(error: unknown) {
  if (!(error instanceof Error)) return "Unknown failure";
  return error.message ? `${error.name}: ${error.message}` : error.name;
}

/**
 * Queues an operator alert email for an order. Each distinct problem (its
 * `key`, the reason itself by default) gets its own notification row, so one
 * already-sent alert never hides a new problem, while the same unresolved
 * problem found again on a later check is not emailed twice. A resolved
 * alert whose problem comes back is emailed again. The email shows `reason`.
 */
export async function alertStatements(
  env: Env,
  orderId: string,
  reason: string,
  key = reason,
) {
  const id = `${orderId}:alert:${(await digest(key)).slice(0, 16)}`;
  return [
    env.DB.prepare(
      "INSERT OR IGNORE INTO notifications(id,order_id,kind,detail,created_at) VALUES (?,?,'alert',?,?)",
    ).bind(id, orderId, reason, now()),
    env.DB.prepare(
      "UPDATE notifications SET status='pending',attempts=0,retry_at=0,lease_until=0 WHERE id=? AND status='resolved'",
    ).bind(id),
  ];
}

/** Marks an order's alerts whose reason starts with `prefix` as resolved,
 * and with `legacy`, also its alerts from before reasons were stored. */
export function resolveAlerts(
  env: Env,
  orderId: string,
  prefix: string,
  legacy = false,
) {
  return env.DB.prepare(
    "UPDATE notifications SET status='resolved',lease_until=0 WHERE order_id=? AND kind='alert' AND (substr(detail,1,length(?))=? OR (? AND detail IS NULL))",
  ).bind(orderId, prefix, prefix, Number(legacy));
}
