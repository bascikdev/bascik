import { afterEach, expect, test, vi } from "vitest";
import { SAVED, sendChange } from "./saved.ts";

afterEach(() => vi.unstubAllGlobals());

test("a saved change is said with when it was asked for, and a refused one is not", async () => {
  const studio = new EventTarget();
  const heard: number[] = [];
  studio.addEventListener(SAVED, (event) =>
    heard.push((event as CustomEvent<number>).detail),
  );
  let answer = () => {};
  const waiting = new Promise<void>((done) => (answer = done));
  const fetched = vi.fn(async (_url: string, { method }: RequestInit) => {
    await waiting;
    return new Response(null, { status: method === "POST" ? 200 : 409 });
  });
  vi.stubGlobal("document", studio);
  vi.stubGlobal("fetch", fetched);
  const saved = sendChange("/api/posts", { method: "POST" });
  const refused = sendChange("/api/posts", { method: "DELETE" });
  const asked = performance.now();
  answer();
  expect((await saved).ok).toBe(true);
  expect((await refused).status).toBe(409);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toBeLessThanOrEqual(asked);
});
