/**
 * csp-meta.ts
 *
 * Builds the per-page Content-Security-Policy `<meta>` for the built docs.
 *
 * The docs inline their component scripts, and they vary per page (a page can carry dozens of distinct
 * scripts, more than 1,000 across the site). Cloudflare Pages `_headers` allows 100 rules and 2,000
 * characters per line, so a hash allowlist cannot live in a header. A `<meta http-equiv>` policy can hold
 * the page's own hashes, so each page lists exactly the inline scripts it contains. The `_headers` policy
 * (see pages-headers.ts) adds the directives only a header can carry, plus `object-src` and `base-uri`.
 * Browsers enforce every policy, so the two combine into a stricter whole.
 *
 * `script-src` never gets `'unsafe-inline'` or `data:`. Scripts the page loads from another origin (the
 * Alpine and petite-vue demos on /libraries) add that origin, and `'unsafe-eval'`, because those libraries
 * compile directive expressions with `new Function`. Cloudflare injects its analytics beacon after the
 * build, so its origin is always allowed, without granting it `'unsafe-eval'`.
 *
 * The newsletter sign-up form adds Cloudflare Turnstile's script at runtime, the first time someone uses the
 * form, so no `<script src>` names it. A page whose markup has the form's `data-turnstile-sitekey` attribute
 * allows TURNSTILE_ORIGIN, without `'unsafe-eval'`: Turnstile's CSP page asks only for its origin in script-src
 * and frame-src (https://developers.cloudflare.com/turnstile/reference/content-security-policy/), and frame-src
 * is not restricted on this site. Every other page keeps it out.
 *
 * The hash is computed from the emitted bytes, so this must run after every step that edits inline script
 * text. It runs in the `post` phase.
 */
import { createHash } from "node:crypto";

const META_MARKER = 'http-equiv="Content-Security-Policy"';

/**
 * The `type` values of a `<script>` whose body runs, or is an import map or speculation rules (browsers check
 * both against script-src). Other types are data.
 */
const EXECUTABLE_TYPES = new Set([
  "",
  "module",
  "importmap",
  "speculationrules",
  "text/javascript",
  "application/javascript",
]);

const SCRIPT_RE =
  /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script(?:[\t\n\f\r /][^>]*)?>/gi;

function attribute(attributes: string, name: string): string | null {
  const match = new RegExp(
    `(?:^|[\\s"'/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    "i",
  ).exec(attributes);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

function sha256Source(body: string): string {
  // The HTML parser normalizes newlines before a browser hashes the body.
  const normalized = body.replace(/\r\n?/g, "\n");
  return `'sha256-${createHash("sha256").update(normalized, "utf8").digest("base64")}'`;
}

export interface PageScripts {
  /** `'sha256-...'` source expressions for each distinct inline script, in sorted order. */
  hashes: string[];
  /** Origins that external `<script src>` tags load from, other than the page's own. */
  origins: string[];
  /** Whether the page has the newsletter form, which loads Turnstile at runtime. */
  turnstile?: boolean;
}

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/**
 * An element carrying the attribute, not text that mentions it: a code sample on a page is escaped (`&lt;`),
 * so it never matches.
 */
const TURNSTILE_FORM_RE = /<[a-z][^<>]*\sdata-turnstile-sitekey\s*=/i;

/** Collects the inline script hashes and third-party script origins of a built page. */
export function collectPageScripts(html: string): PageScripts {
  const hashes = new Set<string>();
  const origins = new Set<string>();
  for (const match of html.matchAll(SCRIPT_RE)) {
    const attributes = match[1] ?? "";
    const type = (attribute(attributes, "type") ?? "").trim().toLowerCase();
    const src = attribute(attributes, "src");
    if (src !== null) {
      if (/^(?:https?:)?\/\//i.test(src.trim()))
        origins.add(new URL(src.trim(), "https://example.invalid").origin);
      continue;
    }
    if (!EXECUTABLE_TYPES.has(type)) continue;
    hashes.add(sha256Source(match[2] ?? ""));
  }
  return {
    hashes: [...hashes].sort(),
    origins: [...origins].sort(),
    turnstile: TURNSTILE_FORM_RE.test(html),
  };
}

/** The policy text for a page: hashed inline scripts, same-origin files, no inline allowance. */
export function pagePolicy(scripts: PageScripts): string {
  const sources = [
    "'self'",
    ...scripts.origins,
    ...scripts.hashes,
    "https://static.cloudflareinsights.com",
  ];
  // Only for libraries that compile expressions at runtime; Turnstile is not one of them.
  if (scripts.origins.length > 0) sources.push("'unsafe-eval'");
  if (scripts.turnstile) sources.push(TURNSTILE_ORIGIN);
  // A Set keeps the first of each source, so an origin the page already loads from is listed once.
  return `script-src ${[...new Set(sources)].join(" ")}; object-src 'none'; base-uri 'self'`;
}

/**
 * Whether the page's `<head>` already has a policy `<meta>`. Only a real tag counts: a page that shows one in
 * its text (the CSP how-to does, in a code block) still needs its own policy.
 */
function hasPolicyMeta(html: string): boolean {
  const headEnd = /<\/head\s*>|<body\b/i.exec(html);
  const head = headEnd ? html.slice(0, headEnd.index) : html;
  return new RegExp(`<meta\\s[^>]*${META_MARKER}`, "i").test(head);
}

/**
 * Adds the policy `<meta>` to a built page, right after `<meta charset>` so the encoding declaration stays
 * inside the first 1,024 bytes and the policy applies to every script after it. Returns the page unchanged
 * when it already has a policy or has no `<head>`.
 */
export function injectCspMeta(html: string): string {
  if (hasPolicyMeta(html)) return html;
  const meta = `<meta ${META_MARKER} content="${pagePolicy(collectPageScripts(html))}" />`;
  const charset = /<meta\s+charset\s*=[^>]*>/i.exec(html);
  if (charset) {
    const end = charset.index + charset[0].length;
    return html.slice(0, end) + meta + html.slice(end);
  }
  const head = /<head\b[^>]*>/i.exec(html);
  if (!head) return html;
  const end = head.index + head[0].length;
  return html.slice(0, end) + meta + html.slice(end);
}
