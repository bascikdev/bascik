# Contact Form

A contact form that keeps what visitors send and says "sent" only after the message is kept. When it is not kept, the visitor reads why and still has every word they typed, with and without JavaScript.

[Source on GitHub](https://github.com/bascikdev/bascik/tree/main/examples/components/contact-form)

## Usage

<!-- demo:usage -->

```html
<contact-form />
```

<!-- example:demo -->

This docs site is static, so it has no `/api/contact` route: sending here says the form is not ready to take messages.

## Copy It

A form is no use without the route it posts to, so copy these three files together:

| File                                            | What it does                                       |
| ----------------------------------------------- | -------------------------------------------------- |
| `src/components/contact-form/contact-form.html` | The form                                           |
| `src/api/contact.ts`                            | The route: checks a post and answers the visitor   |
| `src/lib/messages.ts`                           | The store: keeps messages, and prints them for you |

```sh
node .agents/skills/bascik/scripts/add-example.mjs contact-form starter-site/src/api/contact.ts
```

Name the route, `starter-site/src/api/contact.ts`, as well as the form. A project keeps the skills it was made with, and those from Bascik 1.3 or earlier copy the form alone when you name only `contact-form`. They also leave the route's `../lib/` import as it is: correct it by hand if your config moves `directory.api` or `scripts.importRoot`.

If you copied the earlier form, which kept no message, add `--force` to replace it and its route.

The default, corporate, and portfolio templates of `npm create bascik` already have a component of this name, which sends nothing, so the script stops and writes nothing. Delete `src/components/contact-form/` first, then run it. In the corporate and portfolio templates, also remove the contact form test in `e2e/app.spec.ts`: it checks the old form's own error messages.

The button, borders, and corners use the color tokens of the starter site or of those templates. A site with other token names needs them in the form's `<style>`.

## Where Messages Are Kept

`src/lib/messages.ts` tries two places, in this order:

1. **A store the host gives the site**: an object named `MESSAGES` in its environment bindings, whose `add(fields, { replyTo })` resolves once the message is kept. When it reached a limit, it answers or rejects with `{ limit }`: `"too-long"`, `"too-many-today"`, or `"no-room"`. It can be handed the same message twice, so it should keep a repeat once.
2. **On your own server** (`bascik --server`): the SQLite file `.messages/messages.db` in the project folder, through Node.js's own `node:sqlite`. It is not served and stays out of git.

With neither, no message is kept and every visitor is told theirs was not sent. That is the case on Netlify, and on Cloudflare until you bind a `MESSAGES` store.

> **Keep the folder on a lasting disk.** A container, and many app platforms, replace the server's disk at each restart or deploy. Messages in `.messages/` are then gone, although their visitors read "sent". Put the project folder, or a volume mounted at `.messages/`, on a disk that stays, and back it up.

## Read the Messages

On your own server, run this in the project folder:

```sh
node src/lib/messages.ts
```

It prints every message, oldest first. No page of the site shows them.

## How It Works

- `name` ships as written, so the route receives the keys `name`, `email`, and `message`. See [Component Best Practices](/component-best-practices#naming-form-fields-for-submission). A field you add is kept too, with no change to the route.
- The browser's own validation blocks an empty or malformed submit, with and without JavaScript. `:user-invalid` styles a field only after the visitor has interacted with it.
- The script sends the form with `fetch`, URL-encoded as a browser sends it, and writes the outcome to a `role="status"` element. It says "sent" only for the route's own `201` answer.
- Without JavaScript, a kept message ends in a `303` redirect to a page that says so, which a reload does not send again. Any other outcome is a page with the reason and the visitor's words in a form, ready to send again.
- The same words sent twice on one day are kept once.
- A message has at most 20 fields and 20,000 bytes, and the SQLite file takes 200 messages a day.
- A hidden `website` field catches programs that fill in every field. They are answered as if it worked, and nothing is kept.
- A post from a page on another website is refused.
- Nothing a visitor typed is written to a log.

## The API Route

<!-- example:file starter-site/src/api/contact.ts -->

## The Store

<!-- example:file starter-site/src/lib/messages.ts -->

## Behind a Proxy

Over plain `http`, the route compares the `Origin` the browser sends with the `Host` the server receives. nginx's `proxy_pass` replaces `Host` unless told otherwise, and then every post is refused as coming from another website. Pass it on:

```nginx
proxy_set_header Host $http_host;
```

Over `https`, current browsers say themselves where a post comes from, but older ones need this too.

## Adapt It

- **A form service instead.** On a static host, set the form's `action` to the address your form service gives you, and delete `src/api/contact.ts` and `src/lib/messages.ts`. The browser then posts straight to the service, which shows its own answer. When that address is on your own site, as with Netlify Forms, delete the form's `<script>` as well: it takes only this route's answer for "sent".
- **An email to you.** In `POST`, call your provider's HTTP API after `keepMessage()` has answered `"kept"`, with the API key from `process.env`, never in browser code. Catch its errors, since the message is already kept, and skip the call when `process.env.BASCIK_CHECKS === "1"`, so a test run [does not send](/testing/e2e-testing#keep-tests-from-sending-real-messages). In such a run the store keeps nothing either.
- **Another field.** Add it to the form with a `name`. To make the route insist on it, add it to the check for `name`, `email`, and `message` in `POST`. The form takes text only: a file field needs a route that reads `multipart/form-data`.
