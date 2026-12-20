/**
 * The production deploy, run by .github/workflows/newsletter.yml and nowhere else: check the settings, apply
 * database migrations, deploy the Worker with its secrets, then ask the live service whether its database, its
 * Gmail credentials and its Turnstile secret work. A failure before the deploy leaves the previous version
 * serving. A failed check after it fails the job with the new version live: sign-ups answer "try again" and
 * queued issues wait (they are never marked failed for this) until the secret is fixed and the workflow run
 * again, or the version is rolled back with `wrangler rollback`.
 *
 * Migrations run before the new code. Each one must therefore work with the code already deployed (add a
 * table or a column, never rename or drop one in use), so there is no moment when either version is broken.
 */
import { execFileSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";

const SECRETS = [
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "TOKEN_SECRET",
  "ADMIN_TOKEN",
  "TURNSTILE_SECRET",
] as const;

const missing = [...SECRETS, "CLOUDFLARE_API_TOKEN"].filter(
  (name) => !process.env[name],
);
if (missing.length > 0)
  throw new Error(
    `Missing in the newsletter-production environment: ${missing.join(", ")}`,
  );
for (const name of ["TOKEN_SECRET", "ADMIN_TOKEN"] as const)
  if ((process.env[name] as string).length < 32)
    throw new Error(`${name} must be at least 32 characters`);

const config = JSON.parse(
  (await readFile("wrangler.jsonc", "utf8"))
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,(\s*[}\]])/g, "$1"),
);
if (/^0+(-0+)*$/.test(config.d1_databases[0].database_id))
  throw new Error(
    "wrangler.jsonc still has the placeholder database_id (README.md, First-time setup)",
  );

const wrangler = (...args: string[]) =>
  execFileSync("yarn", ["exec", "wrangler", ...args], { stdio: "inherit" });

wrangler("d1", "migrations", "apply", "DB", "--remote");
const file = ".output-secrets.json";
try {
  await writeFile(
    file,
    JSON.stringify(
      Object.fromEntries(SECRETS.map((name) => [name, process.env[name]])),
    ),
    { mode: 0o600 },
  );
  wrangler("deploy", "--secrets-file", file);
} finally {
  await rm(file, { force: true });
}

// The health check also asks Turnstile whether TURNSTILE_SECRET is accepted, so a wrong secret fails the job.
// The new version takes a moment to reach every location, and a new custom domain a minute or two to answer.
const health = `${config.vars.API_ORIGIN}/admin/health`;
let status = 0;
for (let attempt = 0; attempt < 40 && status !== 200; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 3000));
  status = await fetch(health, {
    headers: { authorization: `Bearer ${process.env.ADMIN_TOKEN}` },
    signal: AbortSignal.timeout(20_000),
  }).then(
    (response) => response.status,
    () => 0,
  );
}
if (status !== 200)
  throw new Error(
    `${health} answered ${status}: the database, the Gmail credentials or the Turnstile secret do not work, or siteverify could not be reached. The new version is live: sign-ups show "try again" and queued issues wait until this is fixed (README.md, "Failure rules").`,
  );
console.log(
  "Deployed. The database, the Gmail credentials and the Turnstile secret work.",
);
