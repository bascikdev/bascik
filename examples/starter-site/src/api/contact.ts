// src/api/contact.ts: takes the contact form. Runs under `bascik --server` or a serverless target, never on a static host.
// "Sent" is said only after src/lib/messages.ts has kept the message.
import { html } from "@bascik/bascik/html";
import { keepMessage, type Outcome } from "../lib/messages.ts";

/** The hidden field in contact-form.html. A person never meets it, so only a program fills it in. */
const TRAP = "website";
/** Reading many names takes far longer than their size says, and nobody's form has this many. */
const MOST_NAMES_READ = 100;
const SENT = "Thanks. Your message was sent.";

type Refusal =
  Exclude<Outcome, "kept"> | "incomplete" | "bad-email" | "other-site";
const REFUSALS: Record<Refusal, [status: number, text: string]> = {
  incomplete: [
    422,
    "Your message was not sent. Please fill in your name, email and message, then send it again.",
  ],
  "bad-email": [
    422,
    "Your message was not sent. Please write your email like name@example.com, then send it again.",
  ],
  "too-long": [
    413,
    "Your message was not sent. It is too long. Please shorten it, then send it again.",
  ],
  "too-many-today": [
    429,
    "Your message was not sent. We cannot take more messages today. Please send it tomorrow, or reach us another way.",
  ],
  "no-room": [
    503,
    "Your message was not sent. We have no room for more messages. Please reach us another way.",
  ],
  "no-store": [
    503,
    "Your message was not sent. This form is not ready to take messages yet. Please reach us another way.",
  ],
  failed: [
    503,
    "Your message was not sent. Something went wrong on our side. Please send it again in a few minutes.",
  ],
  unknown: [
    503,
    "We could not tell whether your message was sent. Please send it again in a few minutes.",
  ],
  "other-site": [
    403,
    "Your message was not sent. It came from a page on another website. Please use the form on this website.",
  ],
};

interface Context {
  platform?: { name: string; env?: Record<string, unknown> };
}

export const POST = async (
  request: Request,
  { platform }: Context = {},
): Promise<Response> => {
  const body = await request.text();
  if (body.split("&", MOST_NAMES_READ + 1).length > MOST_NAMES_READ)
    return refuse(request, "too-long", {});
  const form = new URLSearchParams(body);
  const trapped = form.get(TRAP);
  form.delete(TRAP);

  const fields: Record<string, string> = Object.fromEntries(
    [...new Set(form.keys())].map((name) => [
      name,
      // Browsers send line breaks as \r\n in a plain form post and count them as one character.
      form.getAll(name).join(", ").replaceAll("\r\n", "\n").trim(),
    ]),
  );
  if (isFromOtherSite(request)) return refuse(request, "other-site", fields);
  // Junk: answered as if it worked, never kept.
  if (trapped) return thank(request);
  if (!fields.name || !fields.email || !fields.message)
    return refuse(request, "incomplete", fields);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email))
    return refuse(request, "bad-email", fields);
  const outcome = await keepMessage(fields, fields.email, platform);
  return outcome === "kept" ? thank(request) : refuse(request, outcome, fields);
};

/** Where a form post without JavaScript lands once its message is kept. Reloading it sends nothing. */
export const GET = (request: Request): Response =>
  new URL(request.url).searchParams.has("sent")
    ? page(200, html`<p>${SENT}</p>`)
    : page(404, html`<p>No message was sent from this page.</p>`);

/** The browser says which site a post comes from: Sec-Fetch-Site, or Origin over plain http and in old browsers. */
function isFromOtherSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  const origin = request.headers.get("origin");
  // Hosts only: behind a proxy that ends https, the page is https and this request is http. The proxy must pass on
  // the Host the visitor used (nginx: proxy_set_header Host $http_host), or every post over plain http is refused.
  return (
    origin !== null &&
    origin.replace(/^https?:\/\//, "") !== new URL(request.url).host
  );
}

/** The form's script asks for JSON. A browser that sends the form itself asks for a page. */
const wantsJson = (request: Request): boolean =>
  (request.headers.get("accept") ?? "").includes("application/json");

const thank = (request: Request): Response =>
  wantsJson(request)
    ? Response.json({ message: SENT }, { status: 201 })
    : // A fixed, relative address: nothing in the request can send the visitor to another site.
      new Response(null, { status: 303, headers: { location: "?sent" } });

/** Say why the message was not sent. Without JavaScript the page also holds every word, ready to send again. */
function refuse(
  request: Request,
  refusal: Refusal,
  fields: Record<string, string>,
): Response {
  const [status, message] = REFUSALS[refusal];
  if (wantsJson(request)) return Response.json({ message }, { status });
  const inputs = Object.entries(fields).map(([name, value]) =>
    name === "message" || value.includes("\n")
      ? html`<label
          >${name}<textarea name="${name}" rows="8" maxlength="100000">
${value}</textarea>
        </label>`
      : html`<label>${name}<input name="${name}" value="${value}" /></label>`,
  );
  return page(
    status,
    html`<p>${message}</p>
      ${
        inputs.length
          ? html`<form method="post" data-testid="contact-page-form">
              ${inputs}<button data-testid="contact-page-submit">
                Send again
              </button>
            </form>`
          : ""
      }`,
  );
}

/** A small page of its own, for visitors without JavaScript. "../" is the site's home page. */
function page(status: number, body: unknown): Response {
  const markup = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width" />
        <meta name="robots" content="noindex" />
        <title>Your message</title>
        <style>
          :root {
            color-scheme: light dark;
            --accent: light-dark(#2457d6, #8ab0ff);
            background: Canvas;
            color: CanvasText;
            font:
              1.125rem/1.5 system-ui,
              sans-serif;
          }
          body {
            max-width: 34rem;
            margin: 0 auto;
            padding: 2rem 1rem;
          }
          form,
          label {
            display: grid;
            gap: 0.25rem;
          }
          form {
            gap: 1rem;
            margin-block: 1.5rem;
          }
          label {
            text-transform: capitalize;
          }
          input,
          textarea,
          button {
            padding: 0.625rem 0.75rem;
            border: 1px solid GrayText;
            border-radius: 0.5rem;
            font: inherit;
          }
          button {
            justify-self: start;
            border-color: transparent;
            background: var(--accent);
            color: light-dark(#ffffff, #0b1530);
            cursor: pointer;
          }
          a {
            color: var(--accent);
          }
        </style>
      </head>
      <body>
        <main data-testid="contact-page">
          <h1>Your message</h1>
          ${body}
          <p>
            <a href="../" data-testid="contact-page-back"
              >Back to the website</a
            >
          </p>
        </main>
      </body>
    </html>`;
  return new Response(String(markup), {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
