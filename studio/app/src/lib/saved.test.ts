import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  inLine,
  inTurn,
  isLast,
  SAVED,
  sendChange,
  takePlace,
} from "./saved.ts";

const studio = new EventTarget();
/** When each saved change that was heard of was asked for. */
let heard: number[] = [];
studio.addEventListener(SAVED, (event) =>
  heard.push((event as CustomEvent<number>).detail),
);
beforeEach(() => {
  heard = [];
  vi.stubGlobal("document", studio);
});
afterEach(() => vi.unstubAllGlobals());

/** A promise, and what fulfils it. */
function held(): { until: Promise<void>; go: () => void } {
  let go = (): void => undefined;
  const until = new Promise<void>((done) => (go = done));
  return { until, go: () => go() };
}

test("a saved change is said with when it was asked for, also when it waited, and a refused one is not", async () => {
  const first = held();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, { method }: RequestInit) => {
      await first.until;
      return new Response(null, { status: method === "POST" ? 200 : 409 });
    }),
  );
  const refused = sendChange("/api/posts", { method: "DELETE" });
  const saved = sendChange("/api/posts", { method: "POST" });
  const asked = performance.now();
  await new Promise((done) => setTimeout(done, 5));
  first.go();
  expect((await saved).ok).toBe(true);
  expect((await refused).status).toBe(409);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toBeLessThanOrEqual(asked);
});

test("what is asked for is done in that order, each when the one before it is done and has been heard of", async () => {
  const did: string[] = [];
  const first = held();
  const all = [
    inTurn(async () => {
      did.push("one begins");
      await first.until;
      did.push("one ends");
    }).then(() => did.push("one is heard of")),
    inTurn(async () => did.push("two")),
    inTurn(async () => did.push("three")),
  ];
  await new Promise((done) => setTimeout(done));
  expect(did).toEqual(["one begins"]);
  expect(inLine()).toBe(3);
  first.go();
  await Promise.all(all);
  expect(did).toEqual([
    "one begins",
    "one ends",
    "one is heard of",
    "two",
    "three",
  ]);
  expect(inLine()).toBe(0);
});

test("one that fails, and a place left unused, stop nothing after them", async () => {
  const unused = takePlace();
  const failed = expect(
    inTurn(() => Promise.reject(new Error("No answer."))),
  ).rejects.toThrow("No answer.");
  const place = takePlace();
  const made = inTurn(async () => "made", place);
  expect(isLast(unused)).toBe(false);
  expect(isLast(place)).toBe(true);
  unused.leave();
  await failed;
  expect(await made).toBe("made");
});

test("a request that is never answered is given up on, and the next is sent", async () => {
  const tooLong = AbortSignal.abort(new Error("Too long."));
  vi.stubGlobal("AbortSignal", {
    timeout: () => tooLong,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, { signal }: RequestInit) =>
      url === "/api/tokens"
        ? new Promise((_, failed) => signal!.aborted && failed(signal!.reason))
        : Promise.resolve(new Response(null, { status: 200 })),
    ),
  );
  const stuck = expect(sendChange("/api/tokens", {})).rejects.toThrow("long");
  const next = sendChange("/api/posts", {});
  await stuck;
  expect((await next).ok).toBe(true);
});
