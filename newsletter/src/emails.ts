/**
 * The two emails this service writes: the sign-up confirmation, and the frame around an issue.
 *
 * Both are plain HTML with inline styles and a full plain-text alternative: no tracking pixels and no links
 * that count clicks. The one picture is the logo, sent inside the email (mime.ts), so opening an email asks no
 * server for anything.
 */
import type { Env } from "./env.ts";
import { LOGO } from "./logo.ts";
import { LOGO_ID, type Mail } from "./mime.ts";
import { signToken } from "./tokens.ts";

const escapes: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => escapes[character]);

const from = (env: Env): string => `Bascik <${env.MAIL_FROM}>`;

function frame(title: string, body: string, footer: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f2f3f0;color:#18191b;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;">
<div style="max-width:600px;margin:0 auto;padding:24px 16px;">
<div style="background:#18191b;border-radius:10px 10px 0 0;padding:20px 28px;"><img src="cid:${LOGO_ID}" alt="Bascik" width="${LOGO.width}" height="${LOGO.height}" style="display:block;border:0;color:#d3ff8d;font-size:22px;font-weight:700;line-height:${LOGO.height}px;"></div>
<div style="background:#ffffff;border:1px solid #dcddd9;border-top:0;border-radius:0 0 10px 10px;padding:28px;">
${body}
</div>
<div style="padding:20px 28px;color:#475569;font-size:13px;line-height:1.55;">
${footer}
</div>
</div>
</body>
</html>`;
}

const button = (href: string, label: string): string =>
  `<p style="margin:24px 0;"><a href="${escapeHtml(href)}" style="display:inline-block;background:#d3ff8d;color:#18191b;font-weight:700;text-decoration:none;padding:12px 22px;border-radius:6px;">${escapeHtml(label)}</a></p>`;

export async function confirmationMail(
  env: Env,
  id: string,
  to: string,
): Promise<Mail> {
  const link = `${env.SITE_ORIGIN}/newsletter/confirm#${await signToken(env.TOKEN_SECRET, "confirm", id)}`;
  const subject = "Confirm your Bascik newsletter sign-up";
  const text = `Someone, hopefully you, asked to get Bascik release news at this address.

Confirm your sign-up:
${link}

If that was not you, ignore this email. Without a confirmation the address is deleted after seven days and gets no further email.
`;
  const html = frame(
    subject,
    `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;">Confirm your sign-up</h1>
<p style="margin:0;">Someone, hopefully you, asked to get Bascik release news at this address.</p>
${button(link, "Confirm sign-up")}
<p style="margin:0;color:#475569;font-size:14px;">If the button does not work, open this link:<br><a href="${escapeHtml(link)}" style="color:#18191b;word-break:break-all;">${escapeHtml(link)}</a></p>`,
    `If that was not you, ignore this email. Without a confirmation the address is deleted after seven days and gets no further email.`,
  );
  return { from: from(env), to, subject, text, html };
}

export interface IssueContent {
  subject: string;
  html: string;
  text: string;
}

/**
 * An issue addressed to one subscriber, with their own unsubscribe link in the footer and in the
 * List-Unsubscribe headers mail apps use for their Unsubscribe button (RFC 8058). `id` null is a test send:
 * it has no subscriber, so the footer says its link does nothing.
 */
export async function issueMail(
  env: Env,
  issue: IssueContent,
  id: string | null,
  to: string,
): Promise<Mail> {
  if (id === null) {
    const note = "Test send. Subscribers get their own unsubscribe link here.";
    return {
      from: from(env),
      to,
      subject: `[Test] ${issue.subject}`,
      text: `${issue.text.trimEnd()}\n\n--\n${note}\n`,
      html: frame(issue.subject, issue.html, note),
    };
  }
  const token = await signToken(env.TOKEN_SECRET, "unsubscribe", id);
  const page = `${env.SITE_ORIGIN}/newsletter/unsubscribe#${token}`;
  const why = "You get this email because you signed up at bascik.dev.";
  return {
    from: from(env),
    to,
    subject: issue.subject,
    text: `${issue.text.trimEnd()}\n\n--\n${why}\nUnsubscribe: ${page}\n`,
    html: frame(
      issue.subject,
      issue.html,
      `${why} <a href="${escapeHtml(page)}" style="color:#475569;">Unsubscribe</a>`,
    ),
    headers: {
      "List-Unsubscribe": `<${env.API_ORIGIN}/unsubscribe?token=${token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}
