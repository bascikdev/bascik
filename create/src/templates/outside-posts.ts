/**
 * @module templates/outside-posts
 *
 * What keeps a generated browser test from sending a form for real once the
 * site's owner connects it. A route in `src/api/` reads `BASCIK_CHECKS` and
 * skips the send itself. A form service on another host cannot, so the spec
 * answers those requests in the browser.
 */

/** Goes in an `e2e/app.spec.ts` whose tests submit a form, after its imports. */
export const ANSWER_OUTSIDE_POSTS = `// These tests submit forms. A POST to another host, such as a form service, is
// answered here and never leaves the browser: it would send for real on every run.
test.beforeEach(async ({ context, baseURL }) => {
  await context.route(
    (url) => url.origin !== new URL(baseURL!).origin,
    (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ json: { ok: true }, headers: { 'access-control-allow-origin': '*' } })
        : route.fallback(),
  );
});
`;
