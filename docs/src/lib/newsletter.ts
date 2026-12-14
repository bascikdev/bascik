/**
 * newsletter.ts: where the newsletter pages send their forms.
 *
 * The sign-up form and the confirm and unsubscribe pages are static pages of this site. They post to the
 * newsletter service, a separate Worker (the repo's newsletter/ folder). This module holds its address and
 * prints the component tag each page places, so the address is written once.
 */
import { html, type SafeHtml } from "@bascik/bascik/html";

/**
 * The service's origin, or "" while it is not live. Empty keeps the form off the site: /newsletter then says
 * sign-up is not open yet, and no page posts anywhere. Set it to "https://newsletter.bascik.dev" once that
 * host answers (newsletter/README.md, "First-time setup").
 */
export const NEWSLETTER_API_URL = "";

/**
 * The origin to post to. NEWSLETTER_API_URL in the environment wins, so the end-to-end run and a local
 * `yarn docs:dev` can point at the service on this machine. Anything that is not an http(s) origin is an
 * error, never a form that posts to the wrong place.
 */
export function newsletterApi(
  env: Record<string, string | undefined> = process.env,
): string {
  const value = (env.NEWSLETTER_API_URL ?? NEWSLETTER_API_URL).trim();
  if (value === "") return "";
  const url = URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(
      `NEWSLETTER_API_URL must be an origin such as https://newsletter.bascik.dev (received ${JSON.stringify(value)}).`,
    );
  return url.origin;
}

/** The sign-up form, or the note shown while sign-up is not open. */
export function signupMarkup(api = newsletterApi()): SafeHtml {
  if (api === "")
    return html`<p data-testid="newsletter-closed">
      Email sign-up is not open yet; this page describes how it will work. Until
      it opens, new versions are announced on the
      <a href="/releases">Releases</a> page and on
      <a href="https://github.com/bascikdev/bascik/releases">GitHub</a>.
    </p>`;
  return html`<newsletter-signup data-bascik-prop-action="${api}/subscribe" />`;
}

const ACTIONS = {
  confirm: {
    lead: "Press the button to start getting Bascik release emails at your address.",
    label: "Confirm sign-up",
  },
  unsubscribe: {
    lead: "Press the button to stop Bascik emails. Your address is deleted from the list, and you can sign up again at any time.",
    label: "Unsubscribe",
  },
} as const;

/** The button a link in an email leads to. `kind` is also the service path the button posts to. */
export function actionMarkup(
  kind: keyof typeof ACTIONS,
  api = newsletterApi(),
): SafeHtml {
  if (api === "")
    return html`<p data-testid="newsletter-closed">
      The newsletter is not open yet, so there is nothing to ${kind} here.
    </p>`;
  const { lead, label } = ACTIONS[kind];
  return html`<newsletter-action
    data-bascik-prop-endpoint="${api}/${kind}"
    data-bascik-prop-lead="${lead}"
    data-bascik-prop-label="${label}"
  />`;
}
