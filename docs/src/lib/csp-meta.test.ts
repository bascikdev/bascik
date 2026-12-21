import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  collectPageScripts,
  injectCspMeta,
  pagePolicy,
  TURNSTILE_ORIGIN,
} from "./csp-meta.ts";

const hashOf = (body: string) =>
  `'sha256-${createHash("sha256").update(body).digest("base64")}'`;

describe("csp-meta", () => {
  it("hashes each distinct inline script once and ignores data blocks", () => {
    const html = [
      "<script>a()</script>",
      "<script>a()</script>",
      '<script type="module">b()</script>',
      '<script type="application/ld+json">{"x":1}</script>',
      '<script type="text/bascik-server">secret()</script>',
    ].join("");
    const { hashes, origins } = collectPageScripts(html);
    expect(hashes).toEqual([hashOf("a()"), hashOf("b()")].sort());
    expect(origins).toEqual([]);
  });

  it("hashes inline speculation rules, which browsers check against script-src", () => {
    const rules =
      '{"prerender":[{"source":"document","eagerness":"moderate"}]}';
    const { hashes } = collectPageScripts(
      `<script type="speculationrules">${rules}</script><script type=SpeculationRules>${rules}</script>`,
    );
    expect(hashes).toEqual([hashOf(rules)]);
  });

  it("does not hash external scripts and records only third-party origins", () => {
    const { hashes, origins } = collectPageScripts(
      '<script type="module" src="/assets/vendor/x.js"></script><script src="https://unpkg.com/alpinejs" defer></script>',
    );
    expect(hashes).toEqual([]);
    expect(origins).toEqual(["https://unpkg.com"]);
  });

  it("keeps > inside a quoted attribute from ending the open tag", () => {
    const { hashes } = collectPageScripts(
      '<script data-x="a>b">run()</script>',
    );
    expect(hashes).toEqual([hashOf("run()")]);
  });

  it("never allows unsafe-inline, data:, or a broad source", () => {
    const policy = pagePolicy(
      collectPageScripts("<script>a()</script><script>b()</script>"),
    );
    expect(policy).toMatch(/^script-src 'self' 'sha256-/);
    expect(policy).not.toMatch(/unsafe-inline|data:|https?:(?!\/\/)|\*/);
    expect(policy).not.toContain("'unsafe-eval'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'self'");
  });

  it("allows the Cloudflare-injected beacon without enabling eval", () => {
    const result = injectCspMeta(
      '<head><meta charset="UTF-8" /></head><body><script>run()</script></body>',
    );
    expect(result).toContain(
      `content="script-src 'self' ${hashOf("run()")} https://static.cloudflareinsights.com; object-src 'none'; base-uri 'self'"`,
    );
    expect(result).not.toMatch(/unsafe-inline|unsafe-eval/);
  });

  it("adds unsafe-eval only for pages that load third-party scripts", () => {
    const policy = pagePolicy(
      collectPageScripts(
        '<script src="https://unpkg.com/petite-vue" defer init></script>',
      ),
    );
    expect(policy).toContain(
      "script-src 'self' https://unpkg.com https://static.cloudflareinsights.com 'unsafe-eval'",
    );
  });

  it("allows Turnstile, without unsafe-eval, only on a page with the sign-up form", () => {
    const form =
      '<head><meta charset="UTF-8" /></head><body><form class="panel" method="post" data-turnstile-sitekey="1x00000000000000000000BB" data-testid="newsletter-signup"></form><script>run()</script></body>';
    const policy = /content="([^"]*)"/.exec(injectCspMeta(form))![1];
    expect(policy).toContain(
      `script-src 'self' ${hashOf("run()")} https://static.cloudflareinsights.com ${TURNSTILE_ORIGIN};`,
    );
    expect(policy).not.toContain("'unsafe-eval'");

    // A page that only mentions the attribute, as a code sample does, gets nothing.
    for (const html of [
      "<pre><code>&lt;form data-turnstile-sitekey=&quot;x&quot;&gt;</code></pre>",
      "<p>data-turnstile-sitekey= is set by the form.</p>",
      '<script src="/x.js"></script>',
    ])
      expect(pagePolicy(collectPageScripts(html))).not.toContain(
        TURNSTILE_ORIGIN,
      );
  });

  it("places the policy right after <meta charset> so the charset stays early", () => {
    const html =
      '<!DOCTYPE html><html><head><meta charset="UTF-8" /><title>t</title><script>a()</script></head></html>';
    const result = injectCspMeta(html);
    expect(result).toContain(
      '<meta charset="UTF-8" /><meta http-equiv="Content-Security-Policy" content="script-src',
    );
    expect(result.indexOf("Content-Security-Policy")).toBeLessThan(
      result.indexOf("<script>"),
    );
  });

  it("still adds a policy to a page whose text shows a policy meta tag", () => {
    // The CSP how-to shows `<meta http-equiv="Content-Security-Policy" ...>` in a code block. Only a real tag
    // in <head> means the page already has a policy.
    const html =
      '<head><meta charset="UTF-8" /></head><body><pre><code>&lt;meta http-equiv="Content-Security-Policy" content="x" /&gt;</code></pre><script>run()</script></body>';
    const result = injectCspMeta(html);
    expect(result).toContain(
      `<meta charset="UTF-8" /><meta http-equiv="Content-Security-Policy" content="script-src 'self' ${hashOf("run()")}`,
    );
    expect(injectCspMeta(result)).toBe(result);
  });

  it("falls back to <head>, skips pages without one, and is idempotent", () => {
    expect(
      injectCspMeta("<html><head><title>t</title></head></html>"),
    ).toContain("<head><meta http-equiv=");
    expect(injectCspMeta("<p>fragment</p>")).toBe("<p>fragment</p>");
    const once = injectCspMeta('<head><meta charset="UTF-8" /></head>');
    expect(injectCspMeta(once)).toBe(once);
  });
});
