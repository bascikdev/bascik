/**
 * Writes and sends issues, and shows who is on the list. Talks to the service's admin API.
 *
 *   yarn newsletter:issue preview --release 1.2.0      write .output/preview.html and print the text; sends nothing
 *   yarn newsletter:issue test --release 1.2.0 --to you@example.com    one email, to you
 *   yarn newsletter:issue send --release 1.2.0         queue what was tested for every confirmed subscriber
 *   yarn newsletter:issue status --release 1.2.0       how far the delivery is
 *   yarn newsletter:issue cancel --release 1.2.0       stop it: what is still queued is not sent
 *   yarn newsletter:issue subscribers                  who is on the list
 *
 * `--file path.md` (first line `# Subject`) with `--key name` sends something that is not a release.
 * Needs NEWSLETTER_ADMIN_TOKEN, and NEWSLETTER_API_URL when not talking to https://newsletter.bascik.dev.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { fileIssue, type Issue, releaseIssue } from "./compose.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    release: { type: "string" },
    file: { type: "string" },
    key: { type: "string" },
    to: { type: "string" },
  },
});
const command = positionals[0];
const api = (
  process.env.NEWSLETTER_API_URL ?? "https://newsletter.bascik.dev"
).replace(/\/$/, "");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function compose(): Promise<Issue> {
  if (values.release)
    return releaseIssue(
      await readFile(`${root}../CHANGELOG.md`, "utf8"),
      values.release,
    );
  if (values.file) {
    const key =
      values.key ?? basename(values.file).replace(/\.md$/, "").toLowerCase();
    return fileIssue(await readFile(values.file, "utf8"), key);
  }
  fail("Say what to send: --release <version>, or --file <path.md>.");
}

/** The stored issue's name, for the commands that act on what `test` saved. */
function storedKey(): string {
  const key =
    values.key ??
    (values.release ? `release-${values.release.toLowerCase()}` : null);
  if (!key) fail("Say which issue: --release <version> or --key <name>.");
  return key;
}

async function call(
  method: string,
  path: string,
  body?: unknown,
  expected: number[] = [],
): Promise<unknown> {
  const token = process.env.NEWSLETTER_ADMIN_TOKEN;
  if (!token) fail("Set NEWSLETTER_ADMIN_TOKEN.");
  let response: Response;
  try {
    response = await fetch(`${api}/admin${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    fail(
      `Could not reach ${api}: ${error instanceof Error ? error.message : error}`,
    );
  }
  const result = await response.json().catch(() => ({}));
  if (expected.includes(response.status)) return null;
  if (!response.ok)
    fail(
      `${method} ${path} failed (${response.status}): ${JSON.stringify(result)}`,
    );
  return result;
}

if (command === "subscribers") {
  const list = (await call("GET", "/subscribers")) as {
    confirmed: number;
    pending: number;
    subscribers: { email: string; status: string; created_at: number }[];
  };
  for (const row of list.subscribers)
    console.log(
      `${new Date(row.created_at * 1000).toISOString().slice(0, 10)}  ${row.status.padEnd(9)}  ${row.email}`,
    );
  console.log(
    `${list.confirmed} confirmed, ${list.pending} waiting to confirm`,
  );
} else if (command === "preview") {
  const issue = await compose();
  await mkdir(`${root}.output`, { recursive: true });
  await writeFile(`${root}.output/preview.html`, issue.html);
  console.log(
    `Key:     ${issue.key}\nSubject: ${issue.subject}\n\n${issue.text}\n`,
  );
  console.log(
    "The HTML body is in newsletter/.output/preview.html. Nothing was sent.",
  );
} else if (command === "test") {
  if (!values.to) fail("Say where to send the test: --to you@example.com");
  const issue = await compose();
  await call("PUT", `/issues/${issue.key}`, issue);
  await call("POST", `/issues/${issue.key}/test`, { to: values.to });
  // The address is not printed here: this runs in a workflow whose log is public.
  console.log(
    `Sent a test of "${issue.subject}" to the address given. Nothing went to subscribers.`,
  );
} else if (command === "send") {
  // Queues what `test` stored, never a fresh copy of the changelog, so what goes out is what was read.
  const key = storedKey();
  const result = (await call(
    "POST",
    `/issues/${key}/send`,
    undefined,
    [404],
  )) as { status: string; deliveries: Record<string, number> } | null;
  if (!result)
    fail(
      `No issue ${key} is stored. Send yourself a test first (test --to you@example.com), read it, then send.`,
    );
  console.log(
    `Issue ${key}: ${result.deliveries.queued} queued, ${result.deliveries.sent} sent. It goes out at up to 20 a minute. Check with "status", stop with "cancel".`,
  );
} else if (command === "status") {
  console.log(
    JSON.stringify(await call("GET", `/issues/${storedKey()}`), null, 2),
  );
} else if (command === "cancel") {
  console.log(
    JSON.stringify(
      await call("POST", `/issues/${storedKey()}/cancel`),
      null,
      2,
    ),
  );
  console.log("What was still queued will not be sent.");
} else {
  fail(
    "Commands: preview, test, send, status, cancel, subscribers. See the top of scripts/issue.ts.",
  );
}
