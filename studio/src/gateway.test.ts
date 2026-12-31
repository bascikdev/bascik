import { expect, test } from "vitest";
import { checkAuthResult, runAuth } from "./gateway.ts";

const request = new Request("https://studio.example.com/api/canvas");
const REFUSED = /so the request was refused/;

test("a hook that lets a request in may name the user", async () => {
  expect(await runAuth(() => ({ ok: true }), request)).toEqual({ ok: true });
  expect(
    await runAuth(async () => ({ ok: true, user: "ada" }), request),
  ).toEqual({ ok: true, user: "ada" });
});

test("a hook that says no answers with its own status and message", async () => {
  expect(
    await runAuth(
      () => ({ ok: false, status: 401, message: "Sign in first." }),
      request,
    ),
  ).toEqual({ ok: false, status: 401, message: "Sign in first." });
});

test.each([
  [
    "throws",
    () => {
      throw new Error("boom");
    },
  ],
  ["rejects", () => Promise.reject(new Error("db down"))],
  ["answers nothing", () => undefined],
  ["answers true", () => true],
  ["answers ok: 'yes'", () => ({ ok: "yes" })],
  ["names a user that is not text", () => ({ ok: true, user: 7 })],
  [
    "says no with a status under 400",
    () => ({ ok: false, status: 302, message: "x" }),
  ],
  ["says no without a message", () => ({ ok: false, status: 401 })],
])("a hook that %s refuses with 500: it never falls open", async (_, hook) => {
  const result = await runAuth(hook, request);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.status).toBe(500);
    expect(result.message).toMatch(REFUSED);
  }
});

test("a hook that does not answer in time refuses with 500", async () => {
  const result = await runAuth(() => new Promise(() => undefined), request, 20);
  expect(result).toEqual({
    ok: false,
    status: 500,
    message:
      "The auth hook failed (it did not answer within 20 ms), so the request was refused.",
  });
});

test("the hook's answer is checked by shape alone", () => {
  expect(checkAuthResult({ ok: true, user: "x", extra: 1 })).toEqual({
    ok: true,
    user: "x",
  });
  expect(checkAuthResult(null).ok).toBe(false);
});
