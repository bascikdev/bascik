# Bascik Newsletter

People sign up on [bascik.dev/newsletter](https://bascik.dev/newsletter) to get an email when a Bascik version ships. This folder is the service behind that page: it keeps the list and sends the emails through the project's Gmail account.

- **The pages** (the form, "check your inbox", confirm, unsubscribe) are pages of the docs site: `docs/src/pages/newsletter*`, with the components `newsletter-signup` and `newsletter-action`.
- **The service** is one Cloudflare Worker at `newsletter.bascik.dev` with a D1 database. It has no pages of its own.
- **Sending** goes through the Gmail API as the account that owns `no-reply@bascik.dev`.

## Status

**Not live.** The code is complete and tested on this machine against a made-up Gmail (below). It has never sent through the real Gmail API and has never been deployed. Steps 1 to 5 of the one-time setup at the end of this page were done on 19 December 2026 (the Google OAuth client, the sending token, the D1 database, and the `newsletter-production` environment with all seven secrets). Steps 6 to 8 wait for the newsletter code to reach `main`, the only branch the environment deploys from.

Until then the docs site keeps the form off: `NEWSLETTER_API_URL` in `docs/src/lib/newsletter.ts` is empty, so `/newsletter` says sign-up is not open yet and no page posts anywhere.

## What a Person Sees

| They do                                   | What happens                                                                                                                                                                                                                |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enter an address and press Sign up        | A pending row is saved and one confirmation email is sent. The form says to check the inbox.                                                                                                                                |
| Press the button in that email            | The confirm page opens with one button. Pressing it puts them on the list.                                                                                                                                                  |
| Never confirm                             | The address is deleted seven days after its last confirmation email and gets no further email.                                                                                                                              |
| Press Unsubscribe in any issue            | The unsubscribe page opens with one button. Pressing it deletes their address and every sending record of them. Their mail app's own Unsubscribe button does the same without opening a page.                               |
| Sign up when something is wrong           | The form says what, in words: the address is not one, too many tries, sign-ups are paused for today, the email could not be sent, or the service is not reachable.                                                          |
| Use the form with JavaScript switched off | The form posts normally and lands on `/newsletter/check-inbox`, or on `/newsletter/problem`, which lists the possible causes without saying which one it was. The confirm and unsubscribe pages need JavaScript and say so. |

## Rules

Each behavior has a rule and a reason. The tests named in "Tests" hold them, except where "Known limits" says otherwise.

**The list**

- **Double opt-in.** Only an address whose owner pressed Confirm is written to. Reason: nobody can subscribe someone else.
- **A link in an email never changes anything by being opened.** It opens a page with a button, and the button posts. Reason: mail scanners open links.
- **A link's token sits after the `#`, and the page takes it out of the address bar.** Reason: browsers never send that part to a server. The one exception is the address in the `List-Unsubscribe` header, which mail apps post to directly and which must carry its token in the query; Cloudflare's per-request log is switched off (`wrangler.jsonc`) so that address is not recorded.
- **The sign-up answer's words are the same whether or not the address is on the list**, and "paused for today" is answered before the address is looked at. Reason: the form must not list who subscribed.
- **Unsubscribing deletes the row and every delivery record of that person.** Reason: the list holds only people who want the emails.
- **Stored per person:** the address, when they signed up, when the last confirmation email went out, when they confirmed, and one row per issue saying whether it was sent. No name, no IP address, no opens or clicks. Logs carry fixed codes and counts, never an address.

**Abuse**

- **Five sign-up requests a minute per visitor**: per IPv4 address, or per IPv6 /64 (one home or server holds a whole /64).
- **One confirmation email per address per ten minutes, and 300 a day in total.** Both are claimed in the database before the email is sent and given back if it was not, so requests at the same moment cannot each send one. Past 300, the form says sign-ups are paused for today. Reason: the form must not be a way to flood an inbox or use up the Gmail account's allowance.
- **A hidden field people never see.** A program that fills it gets the normal answer and nothing happens.

**Sending an issue**

- **Nothing goes to the list until someone runs `send`**, and the service refuses to queue an issue until a test of exactly that content was sent. A release does not send by itself, and what goes out is what was read in the test.
- **A queued issue can be stopped** with `cancel`: what is still queued is marked failed ("cancelled") and not sent.
- **Queuing copies the confirmed list as it is then.** Someone who confirms later gets the next issue.
- **A subscriber never gets an issue twice.** Each delivery is claimed in the database before Gmail is called. If Gmail never answers, the delivery is marked `unknown` and left alone. Reason: a missed email is better than a repeated one.
- **At most 20 emails a minute and 1,200 a day.** The rest wait in the queue and go out as the allowance frees up, without anyone starting it again.
- **When Gmail sends nothing for a reason that is not the message** (a limit, a fault, refused credentials), the delivery goes back in the queue and the run ends. It waits for as long as that lasts. Reason: a problem with the account must never use up the list.
- **Gmail refusing one message** (400 or 413) marks that delivery `failed` and the rest go on.
- **`sent` means Gmail accepted the message**, not that it arrived. An issue's status `sent` means its run is over; the counts say how it went.
- **Every issue has an unsubscribe link, the `List-Unsubscribe` headers, no images (an image in the Markdown becomes its alt text) and no tracking.**

**Known limits**

- **No bounce handling.** The sending token cannot read mail and replies go to a no-reply address, so an address that stops working stays on the list until its owner unsubscribes. Look at the sending account's inbox for bounce notices after an issue.
- **The sending account's Sent folder keeps a copy of every email**, with the recipient's address. Unsubscribing does not remove those. A retention rule on that mailbox is the owner's to set.
- **The form can be made to send unwanted confirmation emails**, up to 300 a day, by someone using many addresses and many connections, and that also pauses sign-up for the day. The limits above bound it; a challenge such as Turnstile would stop it and is not built.
- **Who is subscribed can still leak two ways:** while Gmail is failing, a new address is told the email could not be sent and a subscribed one is not; and an answer for a new address takes longer because an email is sent. No test covers either.
- **The daily counts can run over by the requests in flight** at the moment the limit is reached (at most one batch of 20 for issues). The 500-a-day margin under Gmail's limit covers it.

## Gmail's Limits

| Limit                                    | Value                    | What the service does                                                    |
| ---------------------------------------- | ------------------------ | ------------------------------------------------------------------------ |
| Emails per day, Google Workspace account | 2,000 (500 during trial) | Sends at most 1,200 issue emails and 300 confirmations per rolling day   |
| Gmail API rate per user                  | 60 sends a minute        | Sends at most 20 a minute                                                |
| Recipients outside the domain per day    | 3,000                    | Covered by the 1,200 + 300 above                                         |
| Bulk sender rules (5,000 or more a day)  | Not reached              | One-click unsubscribe is in place anyway; SPF, DKIM and DMARC are set-up |

Limits read from Google's pages on 12 December 2026: [Workspace sending limits](https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace), [Gmail API quota](https://developers.google.com/workspace/gmail/api/reference/quota), [sender guidelines](https://support.google.com/a/answer/81126). Google says limits "can change without notice"; the two daily numbers are `ISSUE_DAILY_LIMIT` and `CONFIRM_DAILY_LIMIT` in `wrangler.jsonc`, and a unit test keeps their sum at or under 2,000.

During a Workspace trial the account sends 500 a day: set the two limits to a sum under 500 until the trial ends. A list of 1,200 gets an issue in about an hour. A list of 5,000 takes five days at these settings; before the list is that size, move sending to a bulk mail service. Only `src/gmail.ts` knows about Gmail.

## Design

Three questions were answered before anything was added.

1. **Does each part solve a problem that exists without an earlier choice of ours?** The list needs a store, the confirmation email needs a sender that answers a form within seconds, and an issue to more people than Gmail takes in one minute needs a queue. Nothing else was added: no accounts, no admin screen, no second region, no copy of the data.
2. **What is the plainest managed piece for each?** A Worker for the API, D1 for the list and the queue (three small tables), a cron trigger once a minute to work the queue, and Cloudflare's rate limiter. The queue is a table and not Cloudflare Queues because the daily budget has to be read before every batch, and a table shows exactly who got what.
3. **The trade-off in numbers.** Sign-up works only when Cloudflare Workers, D1 and Gmail all do, so it is up less often than any one of them. This service's own availability has not been measured, because it has never run in production, and no figure is claimed for it. When one of the three is down the form says "try again"; none of our own code adds a way to be down. Reading the docs site is unaffected, because nothing of this service sits in front of it.

**A Worker on its own host**, not a route on `bascik.dev`. Reason: a route would run in front of the docs for its paths, and the docs Worker is assets-only on purpose. With a separate host, this service being down cannot take a docs page with it.

**No preview deploys.** `workers_dev` and `preview_urls` are off and the workflow deploys only from `main`. Reason: a preview of this Worker would be a second live service holding the real list and able to send through the real Gmail account. A branch is tested by the local run instead, and the docs preview of a branch shows the pages.

**A plain Worker, not a Bascik app.** The service renders no HTML. Every screen a person sees is a Bascik page of the docs site.

**Gmail through its HTTPS API with an OAuth refresh token** limited to `gmail.send`. Reason: Workers cannot hold an SMTP session to Gmail simply, and this token can send mail but cannot read any.

### Failure rules

| What fails                                                  | What the person sees                                                                | What happens next                                                                                                                                                      |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The service cannot be reached                               | "Sign-up is not reachable right now."                                               | They try again later. If the request did reach the service and only the answer was lost, the confirmation email may still arrive.                                      |
| D1 is down                                                  | "The newsletter is not available right now."                                        | Same. The every-minute job logs `scheduled.failed` and runs again the next minute.                                                                                     |
| Gmail refuses or does not answer a sign-up                  | "The confirmation email could not be sent just now."                                | The cool-down is given back, so they can retry at once.                                                                                                                |
| Gmail's limit is hit, or Gmail has a fault, during an issue | Nothing                                                                             | The delivery stays queued; the run ends; the next minute tries again, for as long as it lasts. Logged as `issue.blocked`.                                              |
| Google rejects the refresh token                            | "The confirmation email could not be sent just now."                                | Queued issues wait, none is marked failed. `GET /admin/health` answers 503 until the token is renewed (new `GMAIL_REFRESH_TOKEN` secret, run the Newsletter workflow). |
| A deploy fails before its last step                         | Nothing                                                                             | The previous version keeps serving. Migrations only add, so old code runs on new tables.                                                                               |
| The deploy's health check fails                             | "The confirmation email could not be sent just now." if the Gmail secrets are wrong | The new version is live and the job is red. Fix the secret and run the workflow again, or roll back.                                                                   |
| An issue is going out and should not be                     | Nothing                                                                             | `cancel` stops what is still queued.                                                                                                                                   |

Timeouts: 10 seconds for each call to Google, 20 seconds in the browser. Rollback: `wrangler rollback` from the Cloudflare dashboard or the CLI; every migration works with the version before it.

### Watching it

Workers Logs are on (`observability` in `wrangler.jsonc`). Each event is one JSON line with a fixed `code` and numbers only: `signup.confirmation-sent`, `signup.confirmed`, `signup.unsubscribed`, `signup.rate-limited`, `signup.paused`, `signup.mail-failed`, `signup.honeypot`, `issue.queued`, `issue.run`, `issue.blocked`, `issue.failed`, `issue.cancelled`, `issue.no-answer`, `issue.unknown`, `purge.pending`, `request.failed`, `scheduled.failed`.

- **Is it working?** `GET /admin/health` proves the database and the Gmail credentials without sending anything. It asks Google afresh each time.
- **How far is an issue?** `yarn newsletter:issue status --release 1.2.0` shows queued, sent, failed and unknown. A count that stays queued means Gmail is sending nothing: look for `issue.blocked` in the logs.
- **Not built:** an alert that reaches someone when `signup.mail-failed`, `issue.blocked` or `scheduled.failed` repeats. Today that is a saved query in Workers Logs that someone has to look at.

## Who Is Interested

```sh
NEWSLETTER_ADMIN_TOKEN=... yarn newsletter:issue subscribers
```

prints every address with its sign-up date and whether it is confirmed, then the two totals.

## Sending a Release Email

From GitHub: **Actions → Newsletter Send → Run workflow**, with the version. Run it with mode `test` first: the test goes to the address in the `NEWSLETTER_TEST_TO` secret. Read the email, then run it again with mode `send`. The service refuses `send` when no test of that content was sent. Mode `cancel` stops an issue that is going out; `status` shows how far it is.

From a terminal, the same three steps:

```sh
yarn newsletter:issue preview --release 1.2.0
```

```sh
NEWSLETTER_ADMIN_TOKEN=... yarn newsletter:issue test --release 1.2.0 --to you@example.com
```

```sh
NEWSLETTER_ADMIN_TOKEN=... yarn newsletter:issue send --release 1.2.0
```

The email is that version's section of `CHANGELOG.md`. For anything else, write a Markdown file whose first line is `# The subject` and use `--file notes.md --key some-name` with `preview` and `test`, then `--key some-name` with `send`. Sending the same key twice changes nothing. To stop one:

```sh
NEWSLETTER_ADMIN_TOKEN=... yarn newsletter:issue cancel --release 1.2.0
```

## Running It Here

```sh
yarn newsletter:dev
```

starts the built Worker in workerd on `http://127.0.0.1:8791` with a local database and a made-up Gmail on port 8792 that keeps every email at `/messages`. Nothing leaves the machine. Point the docs at it:

```sh
NEWSLETTER_API_URL=http://127.0.0.1:8791 yarn docs:dev
```

## Tests

| Command                       | What it covers                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `yarn newsletter:unit`        | Address checking, signed links, the email format (any text, long lines, header injection), both emails, composing an issue from the changelog, and the deployed limits.                                                        |
| `yarn newsletter:integration` | The built Worker in workerd with a real local D1 and rate limiter, over HTTP: every path in "What a Person Sees", every rule above, and Gmail made to refuse, rate-limit, hang, and reject the credentials; the database down. |
| `yarn docs:e2e`               | `docs/e2e/newsletter.spec.ts`: a browser signs up, confirms from the email, gets an issue and unsubscribes, against the same local service; the error messages; the form without JavaScript.                                   |

## First-Time Setup

Only the owner can do these: they need the Google Workspace and Cloudflare accounts.

1. **Pick the sending account.** `no-reply@bascik.dev` must be a Gmail mailbox, or a "Send mail as" alias of one (Gmail settings → Accounts). If the From address is neither, Gmail may replace it with the account's own address; the test send in step 7 shows what arrives.
2. **Create the Google OAuth client.** In Google Cloud Console: a project, enable the Gmail API, an OAuth consent screen of user type **Internal**, and an OAuth client of type **Desktop app**. Keep its client ID and secret.
3. **Authorize sending.** Run the command below signed in as the sending account. It asks only for "Send email on your behalf" and writes the refresh token to `newsletter/.output/gmail-refresh-token`.

   ```sh
   GMAIL_CLIENT_ID=... GMAIL_CLIENT_SECRET=... yarn newsletter:gmail-auth
   ```

4. **Create the database** and put the id it prints into `database_id` in `newsletter/wrangler.jsonc`:

   ```sh
   yarn workspace bascik-newsletter exec wrangler d1 create bascik-newsletter
   ```

5. **Create the GitHub environment `newsletter-production`**, limited to `main`, with yourself as a required reviewer (so no run sends or deploys without an approval), and these secrets:

   | Secret                            | Value                                                                                                         |
   | --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
   | `NEWSLETTER_CLOUDFLARE_API_TOKEN` | A Cloudflare token with Workers Scripts edit, D1 edit, and Workers Routes edit on the `bascik.dev` zone       |
   | `GMAIL_CLIENT_ID`                 | From step 2                                                                                                   |
   | `GMAIL_CLIENT_SECRET`             | From step 2                                                                                                   |
   | `GMAIL_REFRESH_TOKEN`             | The file from step 3 (`gh secret set GMAIL_REFRESH_TOKEN --env newsletter-production < file`), then delete it |
   | `NEWSLETTER_TOKEN_SECRET`         | 32 or more random characters (`openssl rand -hex 32`). Changing it later breaks every link already sent.      |
   | `NEWSLETTER_TEST_TO`              | The address test emails go to. A secret so it is masked in the public run log.                                |
   | `NEWSLETTER_ADMIN_TOKEN`          | 32 or more random characters                                                                                  |

6. **Turn on deploys:** set the repository variable `NEWSLETTER_DEPLOY` to `true`, then run the Newsletter workflow on `main`. It migrates the database, deploys, and fails unless the live service confirms its database and Gmail credentials work.
7. **Send yourself a test** (Newsletter Send, mode `test`) and check the From line and that it did not land in spam. `bascik.dev` already has SPF, DKIM and DMARC for Google mail if Gmail is its mail host; confirm in Google Admin → Apps → Gmail → Authenticate email.
8. **Open sign-up:** in one pull request, set `NEWSLETTER_API_URL` in `docs/src/lib/newsletter.ts` to `"https://newsletter.bascik.dev"`, take "Sign-up is not open yet; once it is," out of the Newsletter section of `docs/content/privacy.md`, and add a line to `docs/content/releases.md` pointing to `/newsletter`. When it merges, the form appears on `/newsletter`.

One setting to decide before step 8: `POSTAL_ADDRESS` in `wrangler.jsonc`. When set, it appears under every issue; some countries' laws require a postal address in bulk email.
