/**
 * Putting a caller's changes to a conversation over what other writes stored
 * since the caller loaded it, for `chat.save`: added messages are kept from
 * both sides, and a write that changed the same messages is refused.
 */
import type { ChatMessage } from "../model.ts";
import type { Conversation } from "../store.ts";

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
/** Whether `list` begins with every item of `head`, unchanged. */
const startsWith = (list: unknown[], head: unknown[]): boolean =>
  list.length >= head.length && head.every((item, i) => same(item, list[i]));

/**
 * `latest` (what other writes stored since `base`) with the changes in `ours`
 * (`base` as it was loaded, then changed by a caller) applied over it, as a
 * new conversation: `ours` is left as it is, so a save that fails can be
 * tried again. Messages one side added after `base` follow the other side's;
 * a field the caller changed replaces the stored one. When both sides
 * changed or removed messages that `base` had, even different ones, they
 * cannot be put together, and this throws.
 */
export function applyChanges(
  ours: Conversation,
  base: Conversation,
  latest: Conversation,
): Conversation {
  let messages = ours.messages;
  if (same(ours.messages, base.messages)) messages = latest.messages;
  else if (!same(latest.messages, base.messages)) {
    if (startsWith(ours.messages, base.messages)) {
      messages = [
        ...latest.messages,
        ...ours.messages.slice(base.messages.length),
      ];
    } else if (startsWith(latest.messages, base.messages)) {
      messages = [
        ...ours.messages,
        ...latest.messages.slice(base.messages.length),
      ];
    } else {
      throw new Error(
        `Conversation ${ours.id} was changed by another write since it was loaded, in the same messages: load it again, or use chat.change.`,
      );
    }
  }
  const merged = JSON.parse(JSON.stringify(ours)) as Conversation;
  const fields = merged as unknown as Record<string, unknown>;
  const was = base as unknown as Record<string, unknown>;
  const now = latest as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (key === "id" || key === "messages" || key === "updatedAt") continue;
    if (!same(fields[key], was[key])) continue;
    if (key in now) fields[key] = now[key];
    else delete fields[key];
  }
  merged.messages = JSON.parse(JSON.stringify(messages)) as ChatMessage[];
  return merged;
}

/**
 * How many of the oldest messages of `before` are no longer at the front of
 * `now`, counting only the first `upTo` of `before`. A save past the cap
 * drops whole messages from the front, and other writes add theirs at the
 * end, so a position counted in `before` is this many lower in `now`.
 * Messages carry no id, so they are matched by content. The count is the
 * smallest under which all that is left of `before` lines up exactly with
 * the front of `now`: a message added at the end breaks every smaller count,
 * even when the conversation repeats itself. When no count lines up exactly,
 * because a write changed an earlier message, it is the one under which most
 * of it still lines up, the smallest on a tie. When nothing lines up at all,
 * every one of them is gone, and the count is `upTo`.
 */
export function droppedSince(
  before: readonly ChatMessage[],
  now: readonly ChatMessage[],
  upTo: number,
): number {
  const was = before.slice(0, upTo).map((message) => JSON.stringify(message));
  const is = now.slice(0, upTo).map((message) => JSON.stringify(message));
  for (let dropped = 0; dropped < upTo; dropped += 1) {
    const left = upTo - dropped;
    if (left > is.length) continue;
    let exact = true;
    for (let i = 0; i < left && exact; i += 1) {
      exact = was[dropped + i] === is[i];
    }
    if (exact) return dropped;
  }
  let best = upTo;
  let most = 0;
  for (let dropped = 0; dropped < upTo; dropped += 1) {
    const overlap = Math.min(upTo - dropped, is.length);
    // Not even a perfect line-up here could beat the best one.
    if (overlap <= most) break;
    let matched = 0;
    for (let i = 0; i < overlap; i += 1) {
      if (was[dropped + i] === is[i]) matched += 1;
    }
    if (matched > most) {
      best = dropped;
      most = matched;
      if (matched === overlap) break;
    }
  }
  return best;
}
