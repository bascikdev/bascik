import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { parseRaw } from "../scripts/fake-gmail.ts";
import {
  changelogSection,
  fileIssue,
  releaseIssue,
} from "../scripts/compose.ts";
import type { Env } from "../src/env.ts";
import { confirmationMail, escapeHtml, issueMail } from "../src/emails.ts";
import { LOGO } from "../src/logo.ts";
import {
  buildMessage,
  encodeHeaderText,
  LOGO_ID,
  rawMessage,
} from "../src/mime.ts";
import { normalizeEmail } from "../src/subscribers.ts";
import { readToken, sameText, signToken } from "../src/tokens.ts";

const env = {
  SITE_ORIGIN: "https://site.test",
  API_ORIGIN: "https://api.test",
  MAIL_FROM: "no-reply@example.com",
  TOKEN_SECRET: "unit-test-secret",
} as Env;
const id = "0123456789abcdef0123456789abcdef";

test("addresses are trimmed and lowercased; anything that could break a mail header is refused", () => {
  expect(normalizeEmail("  First.Reader+news@Example.CO.uk ")).toBe(
    "first.reader+news@example.co.uk",
  );
  expect(normalizeEmail("o'brien@example.com")).toBe("o'brien@example.com");
  for (const bad of [
    null,
    5,
    "",
    "a@b",
    "a b@example.com",
    "a@example.com\nBcc: x@example.com",
    '"a"@example.com',
    "a@exa_mple.com",
    "a..b@example.com",
    `a@${"d".repeat(250)}.com`,
  ])
    expect([bad, normalizeEmail(bad)]).toEqual([bad, null]);
});

test("a token names its subscriber only for its own purpose and secret", async () => {
  const token = await signToken("secret", "confirm", id);
  expect(token).toMatch(/^[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/);
  expect(await readToken("secret", "confirm", token)).toBe(id);
  expect(await readToken("secret", "unsubscribe", token)).toBeNull();
  expect(await readToken("other", "confirm", token)).toBeNull();
  expect(
    await readToken(
      "secret",
      "confirm",
      token.replace(/.$/, (last) => (last === "A" ? "B" : "A")),
    ),
  ).toBeNull();
  expect(await readToken("secret", "confirm", `${id}.`)).toBeNull();
  expect(sameText("abc", "abc")).toBe(true);
  expect(sameText("abc", "abd")).toBe(false);
  expect(sameText("abc", "abcd")).toBe(false);
});

test("a message survives the trip: any text, long lines, and no header injection", () => {
  const mail = {
    from: "Bascik <no-reply@example.com>",
    to: "ada@example.com",
    subject:
      "Ünïcode — “quotes” $& $1 and a subject long enough to need several encoded words in the header",
    text: `Line one\n${"long ".repeat(400)}\n$& $1 \`code\` 日本語`,
    html: `<p>${"wide ".repeat(400)}</p><p>日本語 &amp; $&</p>`,
    headers: { "X-Test": "one\r\nBcc: victim@example.com" },
  };
  const message = buildMessage(mail);
  for (const line of message.split("\r\n"))
    expect(line.length).toBeLessThanOrEqual(78);
  expect(message).not.toMatch(/^Bcc:/m);
  const parsed = parseRaw(rawMessage(mail));
  expect(parsed).toMatchObject({
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
  });
  expect(parsed.headers["x-test"]).toBe("one Bcc: victim@example.com");
  expect(encodeHeaderText("Plain subject")).toBe("Plain subject");
  expect(encodeHeaderText("Two\r\nlines")).toBe("Two lines");
});

test("the confirmation email links to the site's confirm page in both parts", async () => {
  const mail = await confirmationMail(env, id, "ada@example.com");
  const token = await signToken(env.TOKEN_SECRET, "confirm", id);
  expect(mail.text).toContain(`https://site.test/newsletter/confirm#${token}`);
  expect(mail.html).toContain(
    `href="https://site.test/newsletter/confirm#${token}"`,
  );
  expect(mail.headers).toBeUndefined();
  expect(mail.html).not.toContain("<script");
});

test("both emails show the logo from inside the message, and load nothing from a server", async () => {
  const issue = { subject: "News", html: "<p>Body</p>", text: "Body" };
  for (const mail of [
    await confirmationMail(env, id, "ada@example.com"),
    await issueMail(env, issue, id, "ada@example.com"),
    await issueMail(env, issue, null, "ada@example.com"),
  ]) {
    const { html, images } = parseRaw(rawMessage(mail));
    expect(html.match(/<img\b[^>]*>/g)).toEqual([
      expect.stringContaining(`src="cid:${LOGO_ID}" alt="Bascik"`),
    ]);
    expect(html).not.toMatch(/\bsrc="(?!cid:)|url\(|<link/);
    expect(images).toEqual({ [LOGO_ID]: LOGO.png });
  }
  const png = Buffer.from(LOGO.png, "base64");
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  // Width and height, at three pixels per CSS pixel.
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
    LOGO.width * 3,
    LOGO.height * 3,
  ]);
});

test("the emails' logo is drawn from the site's current one", async () => {
  const svg = await readFile(
    new URL("../../docs/src/pages/assets/bascik-logo.svg", import.meta.url),
  );
  expect(
    createHash("sha256").update(svg).digest("hex"),
    "the logo changed: run yarn newsletter:logo",
  ).toBe(LOGO.source);
});

test("an issue carries the subscriber's unsubscribe link and the one-click headers, and no postal address", async () => {
  const issue = { subject: "News", html: "<p>Body</p>", text: "Body" };
  const token = await signToken(env.TOKEN_SECRET, "unsubscribe", id);
  const mail = await issueMail(env, issue, id, "ada@example.com");
  expect(mail.headers).toEqual({
    "List-Unsubscribe": `<https://api.test/unsubscribe?token=${token}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
  expect(mail.text).toContain(
    `Unsubscribe: https://site.test/newsletter/unsubscribe#${token}`,
  );
  // The footer ends at the unsubscribe link: issues carry no postal address (the owner's rule).
  expect(mail.text.trimEnd().endsWith(token)).toBe(true);
  expect(mail.html).toMatch(/>Unsubscribe<\/a>\s*</);
  const trial = await issueMail(env, issue, null, "me@example.com");
  expect(trial.subject).toBe("[Test] News");
  expect(trial.headers).toBeUndefined();
  expect(escapeHtml(`<a href="x">&'</a>`)).toBe(
    "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;",
  );
});

test("a release issue is that version's section of the changelog", async () => {
  const changelog = `# Changelog\n\n## [2.0.0] - 2027-01-01\n\n### Added\n\n- A thing. See [Slots](/slots).\n\n## [1.9.0] - 2026-12-01\n\n### Fixed\n\n- Older.\n\n[2.0.0]: https://example.com/compare\n`;
  expect(changelogSection(changelog, "1.9.0")).toBe("### Fixed\n\n- Older.");
  expect(changelogSection(changelog, "3.0.0")).toBeNull();
  const issue = releaseIssue(changelog, "2.0.0");
  expect(issue).toMatchObject({
    key: "release-2.0.0",
    subject: "Bascik 2.0.0 is out",
  });
  expect(issue.html).toContain('href="https://bascik.dev/slots"');
  expect(issue.html).not.toContain("Older");
  expect(issue.text).toContain("- A thing.");
  expect(() => releaseIssue(changelog, "3.0.0")).toThrow("no section");
  expect(() => releaseIssue(changelog, "latest")).toThrow("not a version");
  // The real changelog's newest release composes.
  const real = await readFile(
    new URL("../../CHANGELOG.md", import.meta.url),
    "utf8",
  );
  const newest = /^## \[(\d+\.\d+\.\d+)\]/m.exec(real)![1];
  expect(releaseIssue(real, newest).html.length).toBeGreaterThan(200);
});

test("a Markdown file's first line is the subject", () => {
  expect(fileIssue("# Hello there\n\nBody *text*.", "hello")).toMatchObject({
    key: "hello",
    subject: "Hello there",
  });
  expect(() => fileIssue("No heading", "x")).toThrow("first line");
});

test("the deployed settings stay inside Gmail's daily limit and never touch the docs host", async () => {
  const text = await readFile(
    new URL("../wrangler.jsonc", import.meta.url),
    "utf8",
  );
  const config = JSON.parse(
    text.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"),
  );
  expect(
    Number(config.vars.ISSUE_DAILY_LIMIT) +
      Number(config.vars.CONFIRM_DAILY_LIMIT),
  ).toBeLessThanOrEqual(2000);
  expect(config.routes).toEqual([
    { pattern: "newsletter.bascik.dev", custom_domain: true },
  ]);
  expect(config.triggers.crons).toEqual(["* * * * *"]);
  // Cloudflare's per-request log would record the token in a one-click unsubscribe address.
  expect(config.observability.logs.invocation_logs).toBe(false);
  // No preview addresses: a preview would be a second live service with the real list and the real Gmail.
  expect([config.workers_dev, config.preview_urls]).toEqual([false, false]);
  expect(config.vars.GMAIL_API_ORIGIN).toBeUndefined();
  expect(config.vars.GOOGLE_TOKEN_URL).toBeUndefined();
  expect(config.vars.TURNSTILE_VERIFY_URL).toBeUndefined();
});

test("the sign-up limit counts an IPv6 home range as one visitor", async () => {
  const { visitorKey } = await import("../src/index.ts");
  expect(visitorKey(null)).toBe("local");
  expect(visitorKey("203.0.113.9")).toBe("203.0.113.9");
  expect(visitorKey("2001:db8:7:7::1")).toBe("2001:db8:7:7");
  expect(visitorKey("2001:DB8:7:7:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:7:7");
  expect(visitorKey("2001:db8::1")).toBe("2001:db8:0:0");
  expect(visitorKey("::1")).toBe("0:0:0:0");
});

test("an image in an issue's Markdown becomes its alt text", async () => {
  const { fileIssue } = await import("../scripts/compose.ts");
  const issue = fileIssue(
    '# Notes\n\n![A chart](/assets/chart.png)\n\n<img src="https://example.com/pixel.gif">\n\n[Docs](/docs)',
    "notes",
  );
  expect(issue.html).not.toMatch(/<img/i);
  expect(issue.html).toContain("A chart");
  expect(issue.html).toContain('href="https://bascik.dev/docs"');
});

test("short code in an issue stays on one line; long code may wrap", () => {
  const long = "add-example.mjs starter-site/src/pages/css/styles.css";
  const { html } = fileIssue(`# Notes\n\n\`--events\` and \`${long}\``, "n");
  expect(html).toMatch(/<code style="[^"]*white-space:nowrap;">--events</);
  expect(html).toContain(`font-size:0.9em;">${long}<`);
});
