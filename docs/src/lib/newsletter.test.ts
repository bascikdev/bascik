import { describe, expect, it } from "vitest";
import {
  actionMarkup,
  NEWSLETTER_API_URL,
  newsletterApi,
  signupMarkup,
  TURNSTILE_SITE_KEY,
  turnstileSiteKey,
} from "./newsletter.ts";

const TEST_KEY = "1x00000000000000000000BB";

describe("newsletterApi", () => {
  it("uses the checked-in address unless the environment names one", () => {
    expect(newsletterApi({})).toBe(NEWSLETTER_API_URL);
    expect(
      newsletterApi({ NEWSLETTER_API_URL: "http://127.0.0.1:8791/" }),
    ).toBe("http://127.0.0.1:8791");
    expect(newsletterApi({ NEWSLETTER_API_URL: "  " })).toBe("");
  });

  it("refuses anything that is not a plain http(s) origin", () => {
    for (const value of [
      "newsletter.bascik.dev",
      "ftp://newsletter.bascik.dev",
      "javascript:alert(1)",
      "https://newsletter.bascik.dev/subscribe",
      "https://newsletter.bascik.dev/?x=1",
    ])
      expect(() => newsletterApi({ NEWSLETTER_API_URL: value })).toThrow(
        "NEWSLETTER_API_URL must be an origin",
      );
  });

  it("is either off or the production host in the committed source", () => {
    expect(["", "https://newsletter.bascik.dev"]).toContain(NEWSLETTER_API_URL);
  });
});

describe("turnstileSiteKey", () => {
  it("uses the checked-in key unless the environment names one", () => {
    expect(turnstileSiteKey({})).toBe(TURNSTILE_SITE_KEY);
    expect(
      turnstileSiteKey({ NEWSLETTER_TURNSTILE_SITE_KEY: ` ${TEST_KEY} ` }),
    ).toBe(TEST_KEY);
    expect(
      turnstileSiteKey({
        NEWSLETTER_TURNSTILE_SITE_KEY: "0x4AAAAAAABkMYinukE8nzYS",
      }),
    ).toBe("0x4AAAAAAABkMYinukE8nzYS");
  });

  it("refuses anything that is not shaped like a site key", () => {
    for (const value of [
      "sitekey",
      "1x000",
      '1x00000000000000000000BB" onload="x',
      "<script>",
    ])
      expect(() =>
        turnstileSiteKey({ NEWSLETTER_TURNSTILE_SITE_KEY: value }),
      ).toThrow("must be a Turnstile site key");
  });
});

describe("the tags the pages place", () => {
  it("prints no form and posts nowhere while sign-up is off", () => {
    for (const markup of [
      signupMarkup(""),
      actionMarkup("confirm", ""),
      actionMarkup("unsubscribe", ""),
    ]) {
      expect(String(markup)).toContain('data-testid="newsletter-closed"');
      expect(String(markup)).not.toMatch(/<newsletter-|<form|action=/);
    }
  });

  it("points each component at its own service path", () => {
    const api = "https://newsletter.example";
    const signup = String(signupMarkup(api, TEST_KEY));
    expect(signup).toContain(
      'data-bascik-prop-action="https://newsletter.example/subscribe"',
    );
    expect(signup).toContain(`data-bascik-prop-sitekey="${TEST_KEY}"`);
    expect(String(actionMarkup("confirm", api))).toContain(
      'data-bascik-prop-endpoint="https://newsletter.example/confirm"',
    );
    const unsubscribe = String(actionMarkup("unsubscribe", api));
    expect(unsubscribe).toContain(
      'data-bascik-prop-endpoint="https://newsletter.example/unsubscribe"',
    );
    expect(unsubscribe).toContain('data-bascik-prop-label="Unsubscribe"');
  });

  it("puts the placing page's class on the form, and none when the page gives none", () => {
    const api = "https://newsletter.example";
    expect(String(signupMarkup(api, TEST_KEY, "home-signup"))).toContain(
      'class="home-signup"',
    );
    expect(String(signupMarkup(api, TEST_KEY))).not.toContain("class=");
  });

  it("refuses a placement that is not a plain class name", () => {
    for (const placement of ["", "Home", "a b", 'x" onclick="y', "-x"])
      expect(() =>
        signupMarkup("https://newsletter.example", TEST_KEY, placement),
      ).toThrow("must be a plain class name");
  });
});

describe("the form's Turnstile site key", () => {
  it("fails the build when the service is set but the site key is not, since that form could never pass", () => {
    expect(() => signupMarkup("https://newsletter.example", "")).toThrow(
      "needs a Turnstile site key",
    );
  });

  it("is needed only once the form is shown", () => {
    expect(String(signupMarkup("", ""))).toContain("newsletter-closed");
  });
});
