/**
 * One-time: lets the newsletter send as a Gmail account, and saves the refresh token that proves it.
 *
 *   GMAIL_CLIENT_ID=... GMAIL_CLIENT_SECRET=... yarn newsletter:gmail-auth
 *
 * It prints a Google link. Open it signed in as the account that owns the From address (or has it as a
 * "Send mail as" alias) and allow "Send email on your behalf". Google sends the browser back to this script on
 * 127.0.0.1, and the token is written to newsletter/.output/gmail-refresh-token (never printed, never
 * committed). README.md, "First-time setup", says where it goes next.
 *
 * The only permission asked for is gmail.send: the token cannot read mail.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const clientId = process.env.GMAIL_CLIENT_ID;
const clientSecret = process.env.GMAIL_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error(
    "Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET (the OAuth client of type Desktop app).",
  );
  process.exit(1);
}

const state = randomBytes(16).toString("hex");
const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const say = (status: number, text: string) => {
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
    response.end(text);
  };
  if (url.pathname !== "/") return say(404, "Not found");
  if (url.searchParams.get("state") !== state)
    return say(400, "This is not the sign-in this script started.");
  const code = url.searchParams.get("code");
  if (!code) {
    say(
      400,
      `Google did not grant access: ${url.searchParams.get("error") ?? "no code"}`,
    );
    return finish(1, "Google did not grant access.");
  }
  let status = 0;
  let body: { refresh_token?: string; error?: string } = {};
  try {
    const token = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirect,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    status = token.status;
    body = (await token.json()) as typeof body;
  } catch (error) {
    body = { error: error instanceof Error ? error.message : "no answer" };
  }
  if (status !== 200 || !body.refresh_token) {
    say(502, "Google did not return a refresh token. See the terminal.");
    return finish(
      1,
      `Google answered ${status}: ${body.error ?? "no refresh token"}`,
    );
  }
  const directory = fileURLToPath(new URL("../.output/", import.meta.url));
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}gmail-refresh-token`, body.refresh_token, {
    mode: 0o600,
  });
  // The mode above applies only to a new file; this also covers one left from an earlier run.
  await chmod(`${directory}gmail-refresh-token`, 0o600);
  say(200, "Done. You can close this tab and go back to the terminal.");
  finish(
    0,
    "Saved newsletter/.output/gmail-refresh-token. Store it as the GMAIL_REFRESH_TOKEN secret, then delete the file.",
  );
});

function finish(code: number, message: string): void {
  console.log(message);
  server.close();
  process.exitCode = code;
}

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const link = new URL("https://accounts.google.com/o/oauth2/v2/auth");
link.search = new URLSearchParams({
  client_id: clientId,
  redirect_uri: redirect,
  response_type: "code",
  scope: "https://www.googleapis.com/auth/gmail.send",
  access_type: "offline",
  prompt: "consent",
  state,
}).toString();
console.log(
  `Open this link, signed in as the sending account:\n\n${link}\n\nWaiting for Google to send the browser back...`,
);
