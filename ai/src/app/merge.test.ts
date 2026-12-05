import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../model.ts";
import type { Conversation } from "../store.ts";
import { applyChanges, droppedSince } from "./merge.ts";

const conversation = (
  messages: ChatMessage[],
  extra: Record<string, unknown> = {},
): Conversation =>
  ({
    id: "c1",
    title: "Books",
    updatedAt: 1,
    messages,
    ...extra,
  }) as Conversation;

const said = (content: string): ChatMessage => ({ role: "user", content });

describe("applyChanges", () => {
  it("takes the stored messages when the caller changed none", () => {
    const base = conversation([said("Recommend a novel")]);
    const ours = conversation([said("Recommend a novel")]);
    const latest = conversation([
      said("Recommend a novel"),
      { role: "assistant", content: "Try Dune by Frank Herbert." },
    ]);
    expect(applyChanges(ours, base, latest).messages).toEqual(latest.messages);
  });

  it("puts the caller's added messages after the ones stored since", () => {
    const base = conversation([said("Recommend a novel")]);
    const ours = conversation([said("Recommend a novel"), said("Ours")]);
    const latest = conversation([said("Recommend a novel"), said("Stored")]);
    expect(applyChanges(ours, base, latest).messages).toEqual([
      said("Recommend a novel"),
      said("Stored"),
      said("Ours"),
    ]);
  });

  it("refuses when both sides changed the same messages", () => {
    const base = conversation([said("Recommend a novel")]);
    const ours = conversation([said("Recommend a poem")]);
    const latest = conversation([said("Recommend a play")]);
    expect(() => applyChanges(ours, base, latest)).toThrow(
      /changed by another write/,
    );
  });

  it("keeps a field the caller changed and takes the rest from the store", () => {
    const base = conversation([]);
    const ours = conversation([], { title: "Dune" });
    const latest = conversation([], { title: "Stored title", pinned: true });
    const merged = applyChanges(ours, base, latest) as Conversation & {
      pinned?: boolean;
    };
    expect(merged.title).toBe("Dune");
    expect(merged.pinned).toBe(true);
  });

  it("drops a field the store removed and the caller left alone", () => {
    const base = conversation([], { pinned: true });
    const ours = conversation([], { pinned: true });
    const latest = conversation([]);
    expect("pinned" in applyChanges(ours, base, latest)).toBe(false);
  });

  it("leaves the caller's conversation as it was, so a failed save can retry", () => {
    const base = conversation([said("Recommend a novel")]);
    const ours = conversation([said("Recommend a novel"), said("Ours")]);
    const latest = conversation([said("Recommend a novel"), said("Stored")]);
    const before = JSON.stringify(ours);
    const merged = applyChanges(ours, base, latest);
    expect(JSON.stringify(ours)).toBe(before);
    expect(merged).not.toBe(ours);
    expect(merged.messages).not.toBe(latest.messages);
  });
});

describe("droppedSince", () => {
  const before = ["a", "b", "c", "d"].map(said);

  it("is 0 when only messages were added at the end", () => {
    expect(droppedSince(before, [...before, said("e")], 4)).toBe(0);
  });

  it("counts the oldest messages a trim dropped", () => {
    expect(droppedSince(before, [...before.slice(2), said("e")], 4)).toBe(2);
  });

  it("does not take repeated messages for a trim", () => {
    const twice = ["hi", "x", "hi", "x"].map(said);
    expect(droppedSince(twice, [...twice, said("e")], 4)).toBe(0);
    expect(droppedSince(twice, [...twice.slice(1), said("e")], 4)).toBe(1);
  });

  it("finds the trim when the conversation repeats itself", () => {
    const pair = [
      said("hi"),
      { role: "assistant", content: "hello" } as ChatMessage,
    ];
    const before = [...pair, ...pair, said("hi")];
    // Two trimmed and one added: a partial match at 0 must not win.
    expect(droppedSince(before, [...before.slice(2), said("NEW")], 5)).toBe(2);
    expect(droppedSince(before, [...before, said("NEW")], 5)).toBe(0);
  });

  it("is not moved by a write that changed an earlier message", () => {
    const changed = [said("a"), said("B"), said("c"), said("d"), said("e")];
    expect(droppedSince(before, changed, 4)).toBe(0);
  });

  it("is every one of them when none is left", () => {
    expect(droppedSince(before, [said("e")], 4)).toBe(4);
    expect(droppedSince(before, [], 4)).toBe(4);
  });

  it("counts only the first upTo messages", () => {
    // The fourth, a reply being carried on, may have been changed meanwhile.
    const now = [said("b"), said("c"), said("D"), said("e")];
    expect(droppedSince(before, now, 3)).toBe(1);
  });
});
