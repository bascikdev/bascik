import { expect, test } from "vitest";
import { answer, fromAnotherPage } from "./guard.ts";

const post = (headers: Record<string, string>, body = "{}") =>
  new Request("http://localhost:4800/api/frame", {
    method: "POST",
    headers,
    body,
  });

test.each([
  [{ "sec-fetch-site": "same-origin" }, true],
  [{ "sec-fetch-site": "same-site" }, false],
  [{ "sec-fetch-site": "cross-site" }, false],
  [{ "sec-fetch-site": "none" }, false],
  // Sec-Fetch-Site wins over Origin when both are sent.
  [{ "sec-fetch-site": "cross-site", origin: "http://localhost:4800" }, false],
  [{ origin: "http://localhost:4800" }, true],
  [{ origin: "http://localhost:4801" }, false],
  [{ origin: "https://example.com" }, false],
  [{ origin: "null" }, false],
  // Not a browser: a command-line client.
  [{}, true],
])("a request with %j is allowed: %s", (headers, allowed) => {
  const refused = fromAnotherPage(post(headers as Record<string, string>));
  expect(refused === null).toBe(allowed);
  if (refused) expect(refused.status).toBe(403);
});

test("a request addressed to another name for this computer is refused", () => {
  // A site that points its own name at 127.0.0.1 is "same-origin" to itself.
  const rebound = new Request("http://evil.example:4800/api/frame", {
    method: "POST",
    headers: { "sec-fetch-site": "same-origin" },
    body: "{}",
  });
  expect(fromAnotherPage(rebound)?.status).toBe(403);
  for (const host of ["127.0.0.1", "[::1]"]) {
    const local = new Request(`http://${host}:4800/api/frame`, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
      body: "{}",
    });
    expect(fromAnotherPage(local)).toBeNull();
  }
});

test("a change answers with its result, or with why it failed", async () => {
  const ok = await answer(post({}, '{"id":"f1"}'), async (body) => ({
    got: body.id,
  }));
  expect(await ok.json()).toEqual({ got: "f1" });
  const failed = await answer(post({}), async () => {
    throw new Error("There is no frame f9.");
  });
  expect(failed.status).toBe(400);
  expect(await failed.json()).toEqual({ error: "There is no frame f9." });
  for (const body of ["not json", "[1]", "null"]) {
    const bad = await answer(post({}, body), async () => ({}));
    expect(bad.status).toBe(400);
  }
});

test("a refused request never runs the change", async () => {
  let ran = false;
  const refused = await answer(
    post({ "sec-fetch-site": "cross-site" }),
    async () => {
      ran = true;
    },
  );
  expect(refused.status).toBe(403);
  expect(ran).toBe(false);
});
