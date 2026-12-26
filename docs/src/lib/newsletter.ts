/**
 * newsletter.ts: where the newsletter pages send their forms.
 *
 * The sign-up form and the confirm and unsubscribe pages are static pages of this site. They post to the
 * newsletter service, a separate Worker (the repo's newsletter/ folder). This module holds its address and
 * prints the component tag each page places, so the address is written once.
 */
import { html, type SafeHtml } from "@bascik/bascik/html";

/**
 * The service's origin. "" would keep the form off the site: /newsletter would say sign-up is not open yet,
 * and no page would post anywhere (newsletter/README.md, "First-time setup").
 */
export const NEWSLETTER_API_URL = "https://newsletter.bascik.dev";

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

/**
 * The public site key of the Cloudflare Turnstile widget the sign-up form runs (Cloudflare dashboard, Turnstile,
 * the widget `bascik-newsletter` for bascik.dev; newsletter/README.md, "First-time setup"). It is
 * public: it goes into every page with the form. The secret that goes with it lives only in the service.
 */
export const TURNSTILE_SITE_KEY = "0x4AAAAAAG4XbCtyZGfzbL1o";

/**
 * The site key to render the widget with. NEWSLETTER_TURNSTILE_SITE_KEY in the environment wins, so the
 * end-to-end run and a local `yarn docs:dev` can use Cloudflare's test key (1x00000000000000000000BB). A value
 * that is not shaped like a site key is an error, never a widget that cannot load.
 */
export function turnstileSiteKey(
  env: Record<string, string | undefined> = process.env,
): string {
  const value = (
    env.NEWSLETTER_TURNSTILE_SITE_KEY ?? TURNSTILE_SITE_KEY
  ).trim();
  if (value !== "" && !/^[0-9]x[0-9A-Za-z_-]{10,100}$/.test(value))
    throw new Error(
      `NEWSLETTER_TURNSTILE_SITE_KEY must be a Turnstile site key such as 0x4AAAAAAA... (received ${JSON.stringify(value)}).`,
    );
  return value;
}

/**
 * The sign-up form, or the note shown while sign-up is not open.
 *
 * Rule: a form needs both the service address and the site key. With the address set and no key, the build
 * fails: the service refuses every sign-up without a Turnstile token, so that form could never work. The key
 * is only read once the address is set, so the closed note needs neither. `placement` is a class the calling
 * page defines; the component sets no outer margin of its own.
 */
export function signupMarkup(
  api = newsletterApi(),
  siteKey?: string,
  placement?: string,
): SafeHtml {
  if (placement !== undefined && !/^[a-z][a-z0-9-]*$/.test(placement))
    throw new Error(
      `The sign-up form's placement class must be a plain class name (received ${JSON.stringify(placement)}).`,
    );
  if (api === "")
    return html`<p data-testid="newsletter-closed">
      Email sign-up is not open yet. Until it opens, new versions are announced
      on the
      <a href="/releases">Releases</a> page and on
      <a href="https://github.com/bascikdev/bascik/releases">GitHub</a>.
    </p>`;
  const key = siteKey ?? turnstileSiteKey();
  if (key === "")
    throw new Error(
      "The newsletter form needs a Turnstile site key: set TURNSTILE_SITE_KEY in docs/src/lib/newsletter.ts (or NEWSLETTER_TURNSTILE_SITE_KEY) before NEWSLETTER_API_URL. Without one the service refuses every sign-up.",
    );
  // The page that places the form gives it a class from its own CSS for its spacing and width (the class
  // lands on the form's root; /attribute-inheritance).
  if (placement)
    return html`<newsletter-signup
      class="${placement}"
      data-bascik-prop-action="${api}/subscribe"
      data-bascik-prop-sitekey="${key}"
    />`;
  return html`<newsletter-signup
    data-bascik-prop-action="${api}/subscribe"
    data-bascik-prop-sitekey="${key}"
  />`;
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
