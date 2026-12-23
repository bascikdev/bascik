// The built Worker running in workerd with a real local D1 database and rate limiter, sending to the made-up
// Gmail. Every test drives it over HTTP, as the site's pages, a mail app, and the admin script do.
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { LOCAL, type LocalService, startLocal } from "../scripts/local.ts";
import { TURNSTILE_TEST_TOKEN } from "../scripts/fake-gmail.ts";

let service: LocalService;
let database: D1Database;
let visitor = 0;

beforeAll(async () => {
  service = await startLocal({ siteOrigin: "https://site.test" });
  database = (await service.runtime.getD1Database(
    "DB",
  )) as unknown as D1Database;
});
afterAll(async () => {
  await service.close();
});
beforeEach(async () => {
  service.gmail.reset();
  await database.batch(
    ["deliveries", "issues", "sends", "subscribers"].map((table) =>
      database.prepare(`DELETE FROM ${table}`),
    ),
  );
});

/**
 * A form post from a page's script. Each call is a different visitor unless one is named. A sign-up carries the
 * token the made-up Turnstile accepts unless the fields name another.
 */
function post(
  path: string,
  fields: Record<string, string>,
  options: { ip?: string; page?: boolean } = {},
) {
  if (path === "/subscribe")
    fields = { "cf-turnstile-response": TURNSTILE_TEST_TOKEN, ...fields };
  return service.runtime.dispatchFetch(`${service.origin}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "cf-connecting-ip": options.ip ?? `198.51.100.${++visitor % 250}`,
      ...(options.page ? {} : { accept: "application/json" }),
    },
    body: new URLSearchParams(fields).toString(),
  });
}

function admin(
  method: string,
  path: string,
  body?: unknown,
  token = LOCAL.adminToken,
) {
  return service.runtime.dispatchFetch(`${service.origin}/admin${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const linkToken = (text: string, page: string) =>
  new RegExp(`https://site\\.test/newsletter/${page}#(\\S+)`).exec(text)?.[1] ??
  "";

async function subscribeAndConfirm(email: string) {
  await post("/subscribe", { email });
  const mail = service.gmail.messages.findLast(
    (message) => message.to === email,
  );
  const response = await post("/confirm", {
    token: linkToken(mail?.text ?? "", "confirm"),
  });
  expect(response.status).toBe(200);
}

const subscribers = async () =>
  (await (await admin("GET", "/subscribers")).json()) as {
    confirmed: number;
    pending: number;
    subscribers: { email: string; status: string }[];
  };

/** Stores the issue and sends the test that makes it sendable, leaving no trace of the test in the counts. */
async function draft(key: string) {
  await admin("PUT", `/issues/${key}`, issue);
  const tested = await admin("POST", `/issues/${key}/test`, {
    to: "proof@example.com",
  });
  expect(tested.status).toBe(200);
  service.gmail.messages.pop();
  await database.prepare("DELETE FROM sends WHERE kind = 'issue'").run();
}

const issue = {
  subject: "Bascik 9.9.9 is out",
  html: "<p>New things.</p>",
  text: "New things.",
};

test("sign up, confirm from the email, then unsubscribe from an issue's link", async () => {
  const signup = await post("/subscribe", { email: "  Ada@Example.com " });
  expect(signup.status).toBe(200);
  expect(await signup.json()).toMatchObject({ ok: true, code: "check-inbox" });
  expect(signup.headers.get("access-control-allow-origin")).toBe("*");

  expect(service.gmail.messages).toHaveLength(1);
  const mail = service.gmail.messages[0];
  expect(mail.to).toBe("ada@example.com");
  expect(mail.headers.from).toBe("Bascik <no-reply@example.com>");
  expect(mail.subject).toBe("Confirm your Bascik newsletter sign-up");
  expect(mail.html).toContain("Confirm sign-up");
  expect(await subscribers()).toMatchObject({ confirmed: 0, pending: 1 });

  const token = linkToken(mail.text, "confirm");
  expect(mail.html).toContain(`https://site.test/newsletter/confirm#${token}`);
  const confirmed = await post("/confirm", { token });
  expect(await confirmed.json()).toMatchObject({ ok: true, code: "confirmed" });
  // Pressing the button twice is fine.
  expect((await post("/confirm", { token })).status).toBe(200);
  expect(await subscribers()).toMatchObject({
    confirmed: 1,
    pending: 0,
    subscribers: [{ email: "ada@example.com", status: "confirmed" }],
  });

  // The confirm link cannot unsubscribe.
  expect((await post("/unsubscribe", { token })).status).toBe(400);

  await draft("release-9.9.9");
  await admin("POST", "/issues/release-9.9.9/send");
  await service.tick();
  const sent = service.gmail.messages[1];
  expect(sent.subject).toBe(issue.subject);
  const unsubscribeToken = linkToken(sent.text, "unsubscribe");
  const gone = await post("/unsubscribe", { token: unsubscribeToken });
  expect(await gone.json()).toMatchObject({ ok: true, code: "unsubscribed" });
  expect((await post("/unsubscribe", { token: unsubscribeToken })).status).toBe(
    200,
  );
  expect(await subscribers()).toMatchObject({
    confirmed: 0,
    pending: 0,
    subscribers: [],
  });
  // Its row is deleted, so the old confirm link is dead too.
  expect((await post("/confirm", { token })).status).toBe(410);
});

test("a mail app's one-click unsubscribe works from the List-Unsubscribe header alone", async () => {
  await subscribeAndConfirm("grace@example.com");
  await draft("news-1");
  await admin("POST", "/issues/news-1/send");
  await service.tick();
  const headers = service.gmail.messages.at(-1)!.headers;
  expect(headers["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click");
  const url = /^<(http:\/\/newsletter\.test\/unsubscribe\?token=[^>]+)>$/.exec(
    headers["list-unsubscribe"],
  )![1];
  const response = await service.runtime.dispatchFetch(
    url.replace("http://newsletter.test", service.origin),
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    },
  );
  expect(response.status).toBe(200);
  expect((await subscribers()).subscribers).toEqual([]);
});

test("a form posted without JavaScript is sent to a page of the site", async () => {
  const ok = await post(
    "/subscribe",
    { email: "lin@example.com" },
    { page: true },
  );
  expect(ok.status).toBe(303);
  expect(ok.headers.get("location")).toBe(
    "https://site.test/newsletter/check-inbox",
  );
  const bad = await post(
    "/subscribe",
    { email: "not an address" },
    { page: true },
  );
  expect(bad.headers.get("location")).toBe(
    "https://site.test/newsletter/problem",
  );
});

test("addresses that are not addresses, and header injection, are refused and nothing is sent", async () => {
  for (const email of [
    "",
    "plain",
    "a@b",
    "two@@example.com",
    "space in@example.com",
    "a@example.com\r\nBcc: victim@example.com",
    "a@example.com, b@example.com",
    "<a@example.com>",
    `${"x".repeat(65)}@example.com`,
    ".dot@example.com",
  ]) {
    const response = await post("/subscribe", { email });
    expect([email, response.status]).toEqual([email, 400]);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "invalid-email",
    });
  }
  expect(service.gmail.messages).toEqual([]);
  expect((await subscribers()).subscribers).toEqual([]);
});

test("the answer never reveals whether an address is subscribed, and repeats send nothing", async () => {
  await subscribeAndConfirm("known@example.com");
  const before = service.gmail.messages.length;
  const again = await post("/subscribe", { email: "known@example.com" });
  const fresh = await post("/subscribe", { email: "fresh@example.com" });
  expect(await again.json()).toEqual(await fresh.json());
  // One email for the fresh address, none for the subscribed one.
  expect(service.gmail.messages.length).toBe(before + 1);
  // A second request for a pending address inside ten minutes sends nothing more.
  await post("/subscribe", { email: "fresh@example.com" });
  expect(service.gmail.messages.length).toBe(before + 1);
  // After the cool-down it sends again, with a link to the same row.
  await database
    .prepare("UPDATE subscribers SET confirm_sent_at = confirm_sent_at - 601")
    .run();
  await post("/subscribe", { email: "fresh@example.com" });
  expect(service.gmail.messages.length).toBe(before + 2);
  expect((await subscribers()).pending).toBe(1);
});

test("a filled hidden field gets the normal answer and nothing happens", async () => {
  const response = await post("/subscribe", {
    email: "bot@example.com",
    contact_note: "https://spam.example",
  });
  expect(await response.json()).toMatchObject({
    ok: true,
    code: "check-inbox",
  });
  expect(service.gmail.messages).toEqual([]);
  expect((await subscribers()).subscribers).toEqual([]);
  // A bot that filled the field costs no call to Turnstile.
  expect(service.gmail.verifyRequests).toBe(0);
});

test("the sixth sign-up request in a minute from one visitor is refused", async () => {
  const statuses: number[] = [];
  for (let index = 0; index < 7; index++)
    statuses.push(
      (
        await post(
          "/subscribe",
          { email: `r${index}@example.com` },
          { ip: "203.0.113.9" },
        )
      ).status,
    );
  expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
  expect(statuses.slice(5)).toEqual([429, 429]);
  expect(service.gmail.messages).toHaveLength(5);
  // Refused before Turnstile is asked, so one visitor cannot make many calls to it.
  expect(service.gmail.verifyRequests).toBe(5);
});

test("sign-ups pause when the day's confirmation budget is spent, and resume as it frees up", async () => {
  const time = Math.floor(Date.now() / 1000);
  await database.batch(
    Array.from({ length: 300 }, () =>
      database
        .prepare("INSERT INTO sends (at, kind) VALUES (?, 'confirm')")
        .bind(time - 100),
    ),
  );
  const paused = await post("/subscribe", { email: "late@example.com" });
  expect(paused.status).toBe(503);
  expect(await paused.json()).toMatchObject({ code: "paused" });
  expect((await subscribers()).subscribers).toEqual([]);
  await database.prepare("UPDATE sends SET at = at - 86400").run();
  expect((await post("/subscribe", { email: "late@example.com" })).status).toBe(
    200,
  );
});

test("when Gmail refuses or does not answer, the person is told to try again and can", async () => {
  for (const send of [500, 429, 403, "hang"] as const) {
    service.gmail.reset();
    await database.prepare("DELETE FROM subscribers").run();
    service.gmail.mode.send = send;
    const failed = await post("/subscribe", { email: "retry@example.com" });
    expect([send, failed.status]).toEqual([send, 503]);
    expect(await failed.json()).toMatchObject({
      ok: false,
      code: "mail-failed",
    });
    service.gmail.mode.send = "ok";
    // No cool-down was started, so trying again at once works.
    expect(
      (await post("/subscribe", { email: "retry@example.com" })).status,
    ).toBe(200);
    expect(service.gmail.messages).toHaveLength(1);
  }
}, 60_000);

test("when Google refuses the credentials, sign-up fails plainly and health says so", async () => {
  service.gmail.mode.token = 400;
  // A new refresh token value makes the Worker ask Google again instead of reusing its access token.
  const broken = await startLocal({
    vars: {
      GMAIL_REFRESH_TOKEN: "revoked",
      GOOGLE_TOKEN_URL: `${service.gmail.origin}/token`,
      GMAIL_API_ORIGIN: service.gmail.origin,
    },
  });
  try {
    const response = await broken.runtime.dispatchFetch(
      `${broken.origin}/subscribe`,
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          email: "ada@example.com",
          "cf-turnstile-response": TURNSTILE_TEST_TOKEN,
        }).toString(),
      },
    );
    expect(response.status).toBe(503);
    const health = await broken.runtime.dispatchFetch(
      `${broken.origin}/admin/health`,
      {
        headers: { authorization: `Bearer ${LOCAL.adminToken}` },
      },
    );
    expect(health.status).toBe(503);
  } finally {
    await broken.close();
  }
  expect(service.gmail.messages).toEqual([]);
  // Health asks Google afresh every time, so a remembered access token cannot hide refused credentials.
  expect((await admin("GET", "/health")).status).toBe(503);
  service.gmail.mode.token = "ok";
  expect((await admin("GET", "/health")).status).toBe(200);
});

test("a sign-up nobody confirms is deleted after seven days", async () => {
  await post("/subscribe", { email: "old@example.com" });
  await post("/subscribe", { email: "new@example.com" });
  await subscribeAndConfirm("kept@example.com");
  await database
    .prepare(
      "UPDATE subscribers SET created_at = created_at - 7 * 86400 - 1 WHERE email != 'new@example.com'",
    )
    .run();
  await service.tick();
  expect(
    (await subscribers()).subscribers.map((row) => row.email).sort(),
  ).toEqual(["kept@example.com", "new@example.com"]);
});

test("bad links: malformed, forged, and wrong methods", async () => {
  expect((await post("/confirm", { token: "" })).status).toBe(400);
  expect(
    (await post("/confirm", { token: `${"0".repeat(32)}.${"A".repeat(43)}` }))
      .status,
  ).toBe(400);
  expect((await post("/unsubscribe", { token: "x.y" })).status).toBe(400);
  const get = await service.runtime.dispatchFetch(`${service.origin}/confirm`);
  expect(get.status).toBe(405);
  expect(
    (await service.runtime.dispatchFetch(`${service.origin}/`)).status,
  ).toBe(200);
  expect(
    (await service.runtime.dispatchFetch(`${service.origin}/nope`)).status,
  ).toBe(404);
  const big = await post("/subscribe", {
    email: `${"a".repeat(5000)}@example.com`,
  });
  expect(big.status).toBe(413);
});

test("admin routes need the token", async () => {
  expect((await admin("GET", "/subscribers", undefined, "wrong")).status).toBe(
    401,
  );
  expect((await admin("GET", "/subscribers", undefined, "")).status).toBe(401);
  expect((await admin("PUT", "/issues/x", issue, "wrong")).status).toBe(401);
  expect(
    (await service.runtime.dispatchFetch(`${service.origin}/admin/subscribers`))
      .status,
  ).toBe(401);
});

test("an issue goes to every confirmed subscriber once, in batches, and then is finished", async () => {
  const time = Math.floor(Date.now() / 1000);
  await database.batch(
    Array.from({ length: 45 }, (_, index) =>
      database
        .prepare(
          "INSERT INTO subscribers (id, email, status, created_at, confirmed_at) VALUES (?, ?, 'confirmed', ?, ?)",
        )
        .bind(
          index.toString(16).padStart(32, "0"),
          `reader${index}@example.com`,
          time,
          time,
        ),
    ),
  );
  await post("/subscribe", { email: "pending@example.com" });
  service.gmail.reset();

  expect((await admin("GET", "/issues/release-1.0.0")).status).toBe(404);
  const saved = await admin("PUT", "/issues/release-1.0.0", {
    ...issue,
    subject:
      "Ünïcode — “quoted” subject that is long enough to need more than one encoded word",
  });
  expect(await saved.json()).toMatchObject({
    status: "draft",
    deliveries: { queued: 0 },
  });
  // A draft can be replaced.
  await admin("PUT", "/issues/release-1.0.0", issue);
  // Nothing goes to the list before a test of it was sent.
  const untested = await admin("POST", "/issues/release-1.0.0/send");
  expect(untested.status).toBe(409);
  expect(
    await (await admin("GET", "/issues/release-1.0.0")).json(),
  ).toMatchObject({
    status: "draft",
    tested: false,
    deliveries: { queued: 0 },
  });

  const test = await admin("POST", "/issues/release-1.0.0/test", {
    to: "me@example.com",
  });
  expect(await test.json()).toEqual({ sent: true });
  expect(service.gmail.messages[0]).toMatchObject({
    to: "me@example.com",
    subject: `[Test] ${issue.subject}`,
  });
  expect(service.gmail.messages[0].headers["list-unsubscribe"]).toBeUndefined();
  service.gmail.reset();
  // Changing the content after the test means it has to be tested again; saving the same content does not.
  await admin("PUT", "/issues/release-1.0.0", { ...issue, text: "Other." });
  expect((await admin("POST", "/issues/release-1.0.0/send")).status).toBe(409);
  await admin("PUT", "/issues/release-1.0.0", issue);
  expect((await admin("POST", "/issues/release-1.0.0/send")).status).toBe(409);
  // A test Gmail refuses does not count.
  service.gmail.mode.send = 429;
  await admin("POST", "/issues/release-1.0.0/test", { to: "me@example.com" });
  expect((await admin("POST", "/issues/release-1.0.0/send")).status).toBe(409);
  service.gmail.reset();
  await admin("POST", "/issues/release-1.0.0/test", { to: "me@example.com" });
  await admin("PUT", "/issues/release-1.0.0", issue);
  service.gmail.reset();
  await database.prepare("DELETE FROM sends").run();

  const queued = await admin("POST", "/issues/release-1.0.0/send");
  expect(await queued.json()).toMatchObject({
    status: "sending",
    deliveries: { queued: 45 },
  });
  // Queued issues cannot change, and queuing again adds nothing.
  expect((await admin("PUT", "/issues/release-1.0.0", issue)).status).toBe(409);
  await subscribeAndConfirm("afterwards@example.com");
  service.gmail.reset();
  expect(
    await (await admin("POST", "/issues/release-1.0.0/send")).json(),
  ).toMatchObject({ deliveries: { queued: 45 } });

  await service.tick();
  expect(service.gmail.messages).toHaveLength(20);
  await service.tick();
  await service.tick();
  await service.tick();
  expect(service.gmail.messages).toHaveLength(45);
  expect(
    new Set(service.gmail.messages.map((message) => message.to)).size,
  ).toBe(45);
  expect(service.gmail.messages.map((message) => message.to)).not.toContain(
    "pending@example.com",
  );
  expect(service.gmail.messages.map((message) => message.to)).not.toContain(
    "afterwards@example.com",
  );
  expect(
    await (await admin("GET", "/issues/release-1.0.0")).json(),
  ).toMatchObject({
    status: "sent",
    deliveries: { queued: 0, sending: 0, sent: 45, failed: 0, unknown: 0 },
  });
  // One access token served every send.
  expect(service.gmail.tokenRequests).toBeLessThanOrEqual(1);
});

async function seedConfirmed(count: number) {
  const time = Math.floor(Date.now() / 1000);
  await database.batch(
    Array.from({ length: count }, (_, index) =>
      database
        .prepare(
          "INSERT INTO subscribers (id, email, status, created_at, confirmed_at) VALUES (?, ?, 'confirmed', ?, ?)",
        )
        .bind(
          index.toString(16).padStart(32, "0"),
          `reader${index}@example.com`,
          time,
          time,
        ),
    ),
  );
}
const status = async (key: string) =>
  (await (await admin("GET", `/issues/${key}`)).json()) as {
    status: string;
    deliveries: Record<string, number>;
  };

test("a limit, a fault or refused credentials at Gmail keeps the whole queue, however long it lasts", async () => {
  await seedConfirmed(3);
  await draft("n");
  await admin("POST", "/issues/n/send");
  for (const send of [429, 403, 500, 401] as const) {
    service.gmail.mode.send = send;
    // 401 makes the Worker ask Google for a new access token, which Google then refuses.
    if (send === 401) service.gmail.mode.token = 400;
    for (let run = 0; run < 7; run++) await service.tick();
    expect([send, await status("n")]).toMatchObject([
      send,
      { status: "sending", deliveries: { queued: 3, failed: 0, unknown: 0 } },
    ]);
  }
  expect(service.gmail.messages).toEqual([]);
  service.gmail.mode.send = "ok";
  service.gmail.mode.token = "ok";
  await service.tick();
  expect(await status("n")).toMatchObject({
    status: "sent",
    deliveries: { sent: 3, failed: 0, queued: 0 },
  });
  expect(
    new Set(service.gmail.messages.map((message) => message.to)).size,
  ).toBe(3);
});

test("a queued issue can be stopped: what is left is not sent", async () => {
  await seedConfirmed(25);
  await draft("n");
  await admin("POST", "/issues/n/send");
  await service.tick();
  expect(service.gmail.messages).toHaveLength(20);
  const cancelled = await admin("POST", "/issues/n/cancel");
  expect(await cancelled.json()).toMatchObject({
    deliveries: { sent: 20, failed: 5, queued: 0 },
  });
  await service.tick();
  expect(service.gmail.messages).toHaveLength(20);
  expect(await status("n")).toMatchObject({ status: "sent" });
  // Queuing it again does not bring the cancelled ones back.
  await admin("POST", "/issues/n/send");
  await service.tick();
  expect(service.gmail.messages).toHaveLength(20);
});

test("sign-ups for one address at the same moment send one email", async () => {
  const answers = await Promise.all(
    Array.from({ length: 8 }, () =>
      post("/subscribe", { email: "same@example.com" }),
    ),
  );
  expect(answers.map((answer) => answer.status)).toEqual(Array(8).fill(200));
  expect(service.gmail.messages).toHaveLength(1);
  const { n } = (await database
    .prepare("SELECT COUNT(*) AS n FROM sends WHERE kind = 'confirm'")
    .first<{ n: number }>()) as { n: number };
  expect(n).toBe(1);
});

test("a paused day answers a subscribed address and a new one alike", async () => {
  await subscribeAndConfirm("known@example.com");
  const time = Math.floor(Date.now() / 1000);
  await database.batch(
    Array.from({ length: 300 }, () =>
      database
        .prepare("INSERT INTO sends (at, kind) VALUES (?, 'confirm')")
        .bind(time - 100),
    ),
  );
  const known = await post("/subscribe", { email: "known@example.com" });
  const fresh = await post("/subscribe", { email: "fresh@example.com" });
  expect([known.status, fresh.status]).toEqual([503, 503]);
  expect(await known.json()).toEqual(await fresh.json());
});

test("a failed confirmation email gives back the day's count", async () => {
  service.gmail.mode.send = 429;
  await post("/subscribe", { email: "count@example.com" });
  const { n } = (await database
    .prepare("SELECT COUNT(*) AS n FROM sends")
    .first<{ n: number }>()) as { n: number };
  expect(n).toBe(0);
});

test("signing up again restarts the seven days, so the new link works", async () => {
  await post("/subscribe", { email: "slow@example.com" });
  // Six days and 23 hours later, past the ten-minute cool-down.
  await database
    .prepare(
      "UPDATE subscribers SET created_at = created_at - 601200, confirm_sent_at = confirm_sent_at - 601200",
    )
    .run();
  await post("/subscribe", { email: "slow@example.com" });
  expect(service.gmail.messages).toHaveLength(2);
  // Two hours on, the first sign-up is more than seven days old; the purge runs every minute.
  await database
    .prepare(
      "UPDATE subscribers SET created_at = created_at - 7200, confirm_sent_at = confirm_sent_at - 7200",
    )
    .run();
  await service.tick();
  const confirmed = await post("/confirm", {
    token: linkToken(service.gmail.messages[1].text, "confirm"),
  });
  expect(confirmed.status).toBe(200);
});

test("unsubscribing removes every record of the person, mid-issue too", async () => {
  await seedConfirmed(2);
  await draft("a");
  await admin("POST", "/issues/a/send");
  await service.tick();
  await draft("b");
  await admin("POST", "/issues/b/send");
  // The second issue is being sent to this person when they unsubscribe from the first one's link.
  await database
    .prepare(
      "UPDATE deliveries SET status = 'sending' WHERE issue_key = 'b' AND subscriber_id = ?",
    )
    .bind("0".repeat(32))
    .run();
  const mail = service.gmail.messages.find(
    (message) => message.to === "reader0@example.com",
  );
  expect(
    (
      await post("/unsubscribe", {
        token: linkToken(mail?.text ?? "", "unsubscribe"),
      })
    ).status,
  ).toBe(200);
  const { n } = (await database
    .prepare("SELECT COUNT(*) AS n FROM deliveries WHERE subscriber_id = ?")
    .bind("0".repeat(32))
    .first<{ n: number }>()) as { n: number };
  expect(n).toBe(0);
  await service.tick();
  // Nothing is left waiting on the person who left, so the issue finishes.
  expect(await status("b")).toMatchObject({
    status: "sent",
    deliveries: { sent: 1, queued: 0, sending: 0 },
  });
});

test("a mail app that opens the unsubscribe address gets the page with the button, and nothing changes", async () => {
  await seedConfirmed(1);
  await draft("n");
  await admin("POST", "/issues/n/send");
  await service.tick();
  const oneClick = /<(http[^>]+)>/.exec(
    service.gmail.messages[0].headers["list-unsubscribe"] ?? "",
  )?.[1] as string;
  const token = new URL(oneClick).searchParams.get("token") as string;
  const response = await service.runtime.dispatchFetch(
    `${service.origin}/unsubscribe?token=${token}`,
    { redirect: "manual" },
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(
    `https://site.test/newsletter/unsubscribe#${token}`,
  );
  expect((await subscribers()).confirmed).toBe(1);
});

test("addresses in one IPv6 home range share the sign-up limit", async () => {
  const statuses: number[] = [];
  for (let index = 0; index < 6; index++)
    statuses.push(
      (
        await post(
          "/subscribe",
          { email: `v6-${index}@example.com` },
          { ip: `2001:db8:7:7::${index + 1}` },
        )
      ).status,
    );
  expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
});

test("a message Gmail refuses outright fails alone and the rest go out", async () => {
  await seedConfirmed(3);
  await draft("n");
  await admin("POST", "/issues/n/send");
  service.gmail.mode.send = 400;
  await service.tick();
  expect(await status("n")).toMatchObject({
    status: "sent",
    deliveries: { failed: 3, queued: 0 },
  });
  expect(service.gmail.messages).toEqual([]);
});

test("a send with no answer is never repeated", async () => {
  await seedConfirmed(2);
  await draft("n");
  await admin("POST", "/issues/n/send");
  service.gmail.mode.send = "hang";
  await service.tick();
  expect(await status("n")).toMatchObject({
    status: "sending",
    deliveries: { sending: 1, queued: 1 },
  });
  service.gmail.mode.send = "ok";
  await service.tick();
  expect(await status("n")).toMatchObject({
    status: "sending",
    deliveries: { sending: 1, sent: 1 },
  });
  // Ten minutes on, the unanswered one is recorded as unknown and the issue closes. It was not sent again.
  await database
    .prepare(
      "UPDATE deliveries SET updated_at = updated_at - 601 WHERE status = 'sending'",
    )
    .run();
  await service.tick();
  expect(await status("n")).toMatchObject({
    status: "sent",
    deliveries: { unknown: 1, sent: 1, sending: 0 },
  });
  expect(service.gmail.messages).toHaveLength(1);
}, 60_000);

test("issue emails stop at the daily budget and continue when it frees up", async () => {
  await seedConfirmed(5);
  await draft("n");
  const time = Math.floor(Date.now() / 1000);
  for (let chunk = 0; chunk < 12; chunk++)
    await database.batch(
      Array.from({ length: chunk === 11 ? 97 : 100 }, () =>
        database
          .prepare("INSERT INTO sends (at, kind) VALUES (?, 'issue')")
          .bind(time - 100),
      ),
    );
  await admin("POST", "/issues/n/send");
  await service.tick();
  await service.tick();
  // 1,197 of 1,200 were used: three go out, two wait.
  expect(await status("n")).toMatchObject({
    status: "sending",
    deliveries: { sent: 3, queued: 2 },
  });
  expect(
    (await admin("POST", "/issues/n/test", { to: "me@example.com" })).status,
  ).toBe(429);
  await database
    .prepare("UPDATE sends SET at = at - 86400 WHERE at < ?")
    .bind(time - 50)
    .run();
  await service.tick();
  expect(await status("n")).toMatchObject({
    status: "sent",
    deliveries: { sent: 5, queued: 0 },
  });
}, 60_000);

test("someone who unsubscribes while an issue is queued does not get it", async () => {
  await seedConfirmed(2);
  await subscribeAndConfirm("leaving@example.com");
  await draft("first");
  await admin("POST", "/issues/first/send");
  await service.tick();
  const mine = service.gmail.messages.findLast(
    (message) => message.to === "leaving@example.com",
  )!;
  await draft("second");
  await admin("POST", "/issues/second/send");
  expect(
    (await post("/unsubscribe", { token: linkToken(mine.text, "unsubscribe") }))
      .status,
  ).toBe(200);
  service.gmail.reset();
  await service.tick();
  expect(service.gmail.messages.map((message) => message.to).sort()).toEqual([
    "reader0@example.com",
    "reader1@example.com",
  ]);
  expect(await status("second")).toMatchObject({
    status: "sent",
    deliveries: { sent: 2 },
  });
  // Their record of the first issue went with them.
  expect(await status("first")).toMatchObject({ deliveries: { sent: 2 } });
}, 60_000);

test("issue input is checked", async () => {
  expect((await admin("PUT", "/issues/Bad_Key", issue)).status).toBe(404);
  expect((await admin("PUT", "/issues/ok", { subject: "x" })).status).toBe(400);
  expect(
    (await admin("PUT", "/issues/ok", { ...issue, subject: "s".repeat(201) }))
      .status,
  ).toBe(400);
  expect((await admin("POST", "/issues/missing/send")).status).toBe(404);
  expect(
    (await admin("POST", "/issues/missing/test", { to: "a@example.com" }))
      .status,
  ).toBe(404);
  await admin("PUT", "/issues/ok", issue);
  expect((await admin("POST", "/issues/ok/test", { to: "nope" })).status).toBe(
    400,
  );
  expect((await admin("DELETE", "/issues/ok")).status).toBe(405);
});

test("when the database is down the person is told plainly", async () => {
  await database
    .prepare("ALTER TABLE subscribers RENAME TO subscribers_away")
    .run();
  try {
    const response = await post("/subscribe", { email: "ada@example.com" });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "unavailable",
    });
    const page = await post(
      "/subscribe",
      { email: "ada@example.com" },
      { page: true },
    );
    expect(page.headers.get("location")).toBe(
      "https://site.test/newsletter/problem",
    );
    // The every-minute job survives it.
    await service.tick();
  } finally {
    await database
      .prepare("ALTER TABLE subscribers_away RENAME TO subscribers")
      .run();
  }
  expect((await post("/subscribe", { email: "ada@example.com" })).status).toBe(
    200,
  );
});

test("a sign-up without a token that passes the person check is refused, and nothing is read or sent", async () => {
  const cases: [Record<string, string>, string][] = [
    [{ "cf-turnstile-response": "" }, "missing"],
    [{ "cf-turnstile-response": "forged-token" }, "refused"],
    [{ "cf-turnstile-response": "x".repeat(2049) }, "too long"],
  ];
  for (const [fields, name] of cases) {
    const response = await post("/subscribe", {
      email: "ada@example.com",
      ...fields,
    });
    expect([name, response.status]).toEqual([name, 403]);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "check-failed",
      message:
        "The check that you are a person did not pass. Reload the page and try again.",
    });
  }
  // A passed check made on another site, or for another form, is not a sign-up from this one.
  for (const verify of ["other-host", "other-action"] as const) {
    service.gmail.mode.verify = verify;
    const response = await post("/subscribe", { email: "ada@example.com" });
    expect([verify, response.status]).toEqual([verify, 403]);
  }
  // Checked before the address: a bad address with a bad token is told about the token.
  service.gmail.mode.verify = "ok";
  const both = await post("/subscribe", {
    email: "not an address",
    "cf-turnstile-response": "forged-token",
  });
  expect(await both.json()).toMatchObject({ code: "check-failed" });
  expect(service.gmail.messages).toEqual([]);
  expect((await subscribers()).subscribers).toEqual([]);
  // Without JavaScript the form has no token, and the browser lands on the problem page.
  const page = await post(
    "/subscribe",
    { email: "ada@example.com", "cf-turnstile-response": "" },
    { page: true },
  );
  expect(page.headers.get("location")).toBe(
    "https://site.test/newsletter/problem",
  );
});

test("when Turnstile cannot be reached or faults, the person is told to try again later, and can", async () => {
  for (const verify of [500, "hang"] as const) {
    service.gmail.reset();
    service.gmail.mode.verify = verify;
    const failed = await post("/subscribe", { email: "later@example.com" });
    expect([verify, failed.status]).toEqual([verify, 503]);
    expect(await failed.json()).toMatchObject({
      ok: false,
      code: "check-unavailable",
    });
    expect(service.gmail.messages).toEqual([]);
    // Every sign-up is refused while siteverify is down, so health is not ready either.
    const health = await admin("GET", "/health");
    expect([verify, health.status]).toEqual([verify, 503]);
    expect(await health.json()).toEqual({
      error: "turnstile secret missing or refused, or siteverify unreachable",
    });
  }
  service.gmail.mode.verify = "ok";
  expect((await admin("GET", "/health")).status).toBe(200);
  expect(
    (await post("/subscribe", { email: "later@example.com" })).status,
  ).toBe(200);
}, 60_000);

test("a missing or refused Turnstile secret refuses every sign-up, and health says so", async () => {
  for (const secret of ["", "wrong-secret"]) {
    const broken = await startLocal({ vars: { TURNSTILE_SECRET: secret } });
    try {
      const response = await broken.runtime.dispatchFetch(
        `${broken.origin}/subscribe`,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            email: "ada@example.com",
            "cf-turnstile-response": TURNSTILE_TEST_TOKEN,
          }).toString(),
        },
      );
      expect([secret, response.status]).toEqual([secret, 503]);
      expect(await response.json()).toMatchObject({
        code: "check-unavailable",
      });
      expect(broken.gmail.messages).toEqual([]);
      const health = await broken.runtime.dispatchFetch(
        `${broken.origin}/admin/health`,
        { headers: { authorization: `Bearer ${LOCAL.adminToken}` } },
      );
      expect([secret, health.status]).toEqual([secret, 503]);
    } finally {
      await broken.close();
    }
  }
  expect((await admin("GET", "/health")).status).toBe(200);
});
