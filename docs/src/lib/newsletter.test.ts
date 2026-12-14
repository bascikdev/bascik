import { describe, expect, it } from "vitest";
import {
  actionMarkup,
  NEWSLETTER_API_URL,
  newsletterApi,
  signupMarkup,
} from "./newsletter.ts";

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
    expect(String(signupMarkup(api))).toBe(
      '<newsletter-signup data-bascik-prop-action="https://newsletter.example/subscribe" />',
    );
    expect(String(actionMarkup("confirm", api))).toContain(
      'data-bascik-prop-endpoint="https://newsletter.example/confirm"',
    );
    const unsubscribe = String(actionMarkup("unsubscribe", api));
    expect(unsubscribe).toContain(
      'data-bascik-prop-endpoint="https://newsletter.example/unsubscribe"',
    );
    expect(unsubscribe).toContain('data-bascik-prop-label="Unsubscribe"');
  });
});
