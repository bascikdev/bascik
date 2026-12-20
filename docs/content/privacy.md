# Privacy

bascik.dev sets no cookies, shows no ads, and runs no trackers. This page lists the little it does collect and why. It covers bascik.dev and its preview URLs only.

## Analytics

bascik.dev uses [Cloudflare's server-side traffic analytics](https://developers.cloudflare.com/analytics/account-and-zone-analytics/zone-analytics/) to understand site usage. These figures come from requests handled by Cloudflare, not an analytics script running in your browser. We do not install the Cloudflare Web Analytics beacon or collect browser performance measurements through it.

We use aggregate traffic figures and visitor estimates to understand how much the docs are used. Requests can include assets and automated traffic, so they are not an exact count of human page views. Cloudflare processes request data, including your IP address, to produce its analytics; see [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).

## Hosting

The site is served by Cloudflare. Like any web host, Cloudflare handles the details of each request (such as your IP address and browser) to deliver the page and protect the site from abuse.

## Newsletter

The [newsletter](/newsletter) is the one place this site asks for anything. Sign-up is not open yet; once it is, it stores only what it needs to send you the emails you asked for:

- **Your email address**, when you signed up, when the confirmation email was sent, and when you confirmed. For each newsletter email, whether it was sent to you. No name, and no record of which emails you open or which links you press.
- **Where it is kept:** in a Cloudflare D1 database that only the newsletter service reads. The address is not shared, sold, or used for anything but the newsletter.
- **How emails are sent:** through Google Workspace (Gmail), so Google processes your address and the email's content to deliver it; see [Google's privacy policy](https://policies.google.com/privacy). Like any mailbox, the sending account keeps a copy of each email it sent, with your address on it, in its Sent folder.
- **How long:** until you unsubscribe. The unsubscribe link in every email deletes your address and its sending records from the database at once. An address that is never confirmed is deleted seven days after its last confirmation email. Copies in the sending account's Sent folder are not removed by unsubscribing.

To check that a sign-up comes from a person and not a program, the sign-up form uses [Cloudflare Turnstile](https://www.cloudflare.com/application-services/products/turnstile/). It is loaded only when you click or tab into the form, so reading this site never loads it. Turnstile reads signals from your browser, such as your IP address and browser details, to tell people from programs; see Cloudflare's [Turnstile privacy addendum](https://www.cloudflare.com/turnstile-privacy-policy/). The newsletter service does not store what it learns from Turnstile.

To stop a flood of sign-ups, the service counts requests per IP address for one minute. That count is held by Cloudflare and is not stored with your address. The service keeps no log of requests.

## What Your Browser Keeps

When you switch between the light and dark theme, the site remembers your choice in your browser's `sessionStorage`, under the key `theme`. It stays on your device, is never sent anywhere, and is cleared when you close the tab.

## Other Sites

Links to GitHub, the merch store at shop.bascik.dev, and other sites lead to services with their own privacy policies.

## Questions

Open an issue on [GitHub](https://github.com/bascikdev/bascik/issues) for any question about this page.

Last updated December 12, 2026.
