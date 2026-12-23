import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type axe from "axe-core";

// Run with page.evaluate: the site's Content Security Policy refuses an added <script> tag.
const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);

// The newsletter pages against the real newsletter service running on this machine (playwright.config.ts starts
// it): workerd, a local database, and a made-up Gmail that keeps every email so the test can follow its links.
const api = process.env.NEWSLETTER_E2E_URL as string;
const gmail = process.env.NEWSLETTER_E2E_GMAIL_URL as string;
const ADMIN = { authorization: "Bearer local-admin-token" };

interface Mail {
  to: string;
  subject: string;
  text: string;
}

/**
 * The newest email the made-up Gmail accepted for an address. A confirmation arrives with the page's answer; an
 * issue goes out on the local service's next delivery run, which it starts every five seconds.
 */
async function mailFor(page: Page, to: string, subject: RegExp): Promise<Mail> {
  let found: Mail | undefined;
  await expect
    .poll(
      async () => {
        const all = (await (
          await page.request.get(`${gmail}/messages`)
        ).json()) as Mail[];
        found = all.findLast(
          (mail) => mail.to === to && subject.test(mail.subject),
        );
        return Boolean(found);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  return found as Mail;
}

const subscribers = async (page: Page) =>
  (
    (await (
      await page.request.get(`${api}/admin/subscribers`, { headers: ADMIN })
    ).json()) as {
      subscribers: { email: string; status: string }[];
    }
  ).subscribers;

const linkIn = (mail: Mail, pageName: string) =>
  new RegExp(`https?://\\S+/newsletter/${pageName}#\\S+`).exec(
    mail.text,
  )?.[0] as string;

// A different address per run and per browser project, so reruns against a kept server do not collide.
const address = (name: string) => `${name}-${Date.now()}@example.com`;

const TURNSTILE = "https://challenges.cloudflare.com";

/**
 * A made-up Turnstile in place of Cloudflare's script, so the browser never reaches challenges.cloudflare.com.
 * It records what the form asks of it in window.fakeTurnstile and answers with the token Cloudflare's test keys
 * produce, which the local service's made-up siteverify accepts (newsletter/scripts/fake-gmail.ts). Modes:
 * - "pass": issues a token at once.
 * - "interactive": first asks the person to interact, the way Turnstile shows its widget, and draws a box the
 *   size of the real one in the form; window.fakeTurnstile.solve() then issues the token.
 * - "error": reports an error through error-callback and issues nothing.
 * - "never": never answers.
 */
const fakeTurnstile = (
  mode: "pass" | "interactive" | "error" | "never" = "pass",
) => `
window.fakeTurnstile = { renders: 0, resets: 0, issued: 0, options: null };
window.turnstile = {
  render(container, options) {
    const fake = window.fakeTurnstile;
    fake.renders++;
    fake.options = Object.fromEntries(
      Object.entries(options).filter(([, value]) => typeof value !== "function"),
    );
    fake.issue = () =>
      setTimeout(() => {
        fake.issued++;
        options.callback("XXXX.DUMMY.TOKEN.XXXX");
      }, 100);
    fake.solve = () => {
      options["after-interactive-callback"]();
      fake.issue();
    };
    if (${JSON.stringify(mode)} === "error") {
      setTimeout(() => options["error-callback"](), 100);
      return "widget-1";
    }
    if (${JSON.stringify(mode)} === "never") return "widget-1";
    if (${JSON.stringify(mode)} === "interactive") {
      options["before-interactive-callback"]();
      const box = document.createElement("div");
      box.dataset.testid = "fake-turnstile-widget";
      box.style.cssText = options.size === "compact"
        ? "width:150px;height:140px;border:1px solid #797979;background:#fafafa"
        : "width:100%;min-width:300px;height:65px;border:1px solid #797979;background:#fafafa";
      container.append(box);
      return "widget-1";
    }
    fake.issue();
    return "widget-1";
  },
  reset() {
    window.fakeTurnstile.resets++;
    window.fakeTurnstile.issue();
  },
  remove() {},
  getResponse() {
    return undefined;
  },
};
`;

/** Every request the page makes to Cloudflare's challenge host. */
function turnstileRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin === TURNSTILE) seen.push(request.url());
  });
  return seen;
}

const fake = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { fakeTurnstile: Record<string, unknown> })
        .fakeTurnstile,
  );

test.beforeEach(async ({ page }) => {
  await page.route(`${TURNSTILE}/**`, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: fakeTurnstile(),
    }),
  );
});

test.describe("Newsletter", () => {
  test("sign up, confirm from the email, get an issue, unsubscribe from its link", async ({
    page,
  }) => {
    const email = address("ada");
    await page.goto("/newsletter");
    const form = page.getByTestId("newsletter-signup");
    await expect(form).toBeVisible();
    await page.getByTestId("newsletter-signup-email").fill(email);
    await page.getByTestId("newsletter-signup-submit").click();
    await expect(page.getByTestId("newsletter-signup-status")).toHaveText(
      /Check your inbox/,
    );
    await expect(page.getByTestId("newsletter-signup-email")).toHaveValue("");
    expect(await subscribers(page)).toContainEqual(
      expect.objectContaining({ email, status: "pending" }),
    );

    // Opening the link changes nothing until the button is pressed.
    const confirmation = await mailFor(page, email, /Confirm/);
    await page.goto(linkIn(confirmation, "confirm"));
    const button = page.getByTestId("newsletter-action-button");
    await expect(button).toHaveText("Confirm sign-up");
    expect(await subscribers(page)).toContainEqual(
      expect.objectContaining({ email, status: "pending" }),
    );
    await button.click();
    await expect(page.getByTestId("newsletter-action-status")).toHaveText(
      /You are on the list/,
    );
    await expect(button).toBeHidden();
    expect(await subscribers(page)).toContainEqual(
      expect.objectContaining({ email, status: "confirmed" }),
    );

    // An issue is written and queued the way the release script does it; the local service delivers it.
    const key = `e2e-${Date.now()}`;
    const issue = {
      subject: `Issue ${key}`,
      html: "<p>New things.</p>",
      text: "New things.",
    };
    await page.request.put(`${api}/admin/issues/${key}`, {
      headers: ADMIN,
      data: issue,
    });
    // Nothing is queued before a test of it was sent.
    const untested = await page.request.post(
      `${api}/admin/issues/${key}/send`,
      { headers: ADMIN },
    );
    expect(untested.status()).toBe(409);
    await page.request.post(`${api}/admin/issues/${key}/test`, {
      headers: ADMIN,
      data: { to: "proof@example.com" },
    });
    await page.request.post(`${api}/admin/issues/${key}/send`, {
      headers: ADMIN,
    });
    const delivered = await mailFor(page, email, new RegExp(key));

    await page.goto(linkIn(delivered, "unsubscribe"));
    await expect(button).toHaveText("Unsubscribe");
    await button.click();
    await expect(page.getByTestId("newsletter-action-status")).toHaveText(
      /You are unsubscribed/,
    );
    expect((await subscribers(page)).map((row) => row.email)).not.toContain(
      email,
    );
  });

  test("the service's refusal is shown in the form, in words", async ({
    page,
  }) => {
    await page.goto("/newsletter");
    // The browser accepts this as an email address; the service does not (no dot in the domain).
    await page.getByTestId("newsletter-signup-email").fill("ada@localhost");
    await page.getByTestId("newsletter-signup-submit").click();
    const status = page.getByTestId("newsletter-signup-status");
    await expect(status).toHaveText(/does not look like an email address/);
    await expect(status).toHaveAttribute("data-state", "error");
    await expect(page.getByTestId("newsletter-signup-email")).toBeFocused();
    await expect(page.getByTestId("newsletter-signup-submit")).toBeEnabled();
  });

  test("when the service cannot be reached the form says so and can be tried again", async ({
    page,
  }) => {
    await page.route(`${api}/**`, (route) => route.abort("connectionrefused"));
    await page.goto("/newsletter");
    await page.getByTestId("newsletter-signup-email").fill(address("down"));
    await page.getByTestId("newsletter-signup-submit").click();
    await expect(page.getByTestId("newsletter-signup-status")).toHaveText(
      /not reachable right now/,
    );
    await expect(page.getByTestId("newsletter-signup-submit")).toBeEnabled();

    await page.goto(
      "/newsletter/confirm#0123456789abcdef0123456789abcdef.token",
    );
    await page.getByTestId("newsletter-action-button").click();
    await expect(page.getByTestId("newsletter-action-status")).toHaveText(
      /not reachable right now/,
    );
    await expect(page.getByTestId("newsletter-action-button")).toBeEnabled();
  });

  test("a link that is not ours, and a page opened without a link, say what to do", async ({
    page,
  }) => {
    await page.goto("/newsletter/unsubscribe#not-a-token");
    await page.getByTestId("newsletter-action-button").click();
    await expect(page.getByTestId("newsletter-action-status")).toHaveText(
      /This link is not valid/,
    );

    // A link a mail app mangled must not leave an empty page.
    await page.goto("/newsletter/confirm#50%-off");
    await expect(page.getByTestId("newsletter-action-status")).toHaveText(
      /This link is not valid/,
    );
    await expect(page.getByTestId("newsletter-action-button")).toBeHidden();

    await page.goto("/newsletter/confirm");
    await expect(page.getByTestId("newsletter-action-status")).toHaveText(
      /works from a link in an email/,
    );
    await expect(page.getByTestId("newsletter-action-button")).toBeHidden();
  });

  test.describe("without JavaScript", () => {
    test.use({ javaScriptEnabled: false });

    // The check that the sender is a person needs JavaScript, so the service refuses the sign-up and the
    // browser lands on the problem page, which names that cause. The form says so before it is sent.
    test("the form says it needs JavaScript, posts, and lands on the problem page", async ({
      page,
    }) => {
      const email = address("nojs");
      await page.goto("/newsletter");
      // Playwright's switch stops scripts but the parser still reads <noscript> as text, as with scripts on,
      // so the note is checked in the page's markup rather than as shown text.
      expect(await page.content()).toMatch(
        /<noscript>\s*<p[^>]*>\s*Sign-up checks that you are a person, and that check needs JavaScript/,
      );
      await page.getByTestId("newsletter-signup-email").fill(email);
      await page.getByTestId("newsletter-signup-submit").click();
      await expect(page).toHaveURL(/\/newsletter\/problem$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "That did not go through",
      );
      await expect(page.getByRole("main")).toContainText(
        "that check needs JavaScript",
      );
      expect((await subscribers(page)).map((row) => row.email)).not.toContain(
        email,
      );
    });
  });

  test("opening a page with the form loads nothing from Cloudflare until the form is used", async ({
    page,
  }) => {
    const requests = turnstileRequests(page);
    for (const path of ["/", "/newsletter"]) {
      await page.goto(path, { waitUntil: "networkidle" });
      await page.mouse.wheel(0, 2000);
      await page.waitForTimeout(500);
      expect([path, requests]).toEqual([path, []]);
    }
    // Nothing is laid out for the check before it is needed.
    await expect(page.getByTestId("newsletter-signup-check")).toBeEmpty();
  });

  test("focusing the field loads the check once, rendered for the sign-up action", async ({
    page,
  }) => {
    const requests = turnstileRequests(page);
    await page.goto("/newsletter");
    const form = page.getByTestId("newsletter-signup");
    const before = await form.boundingBox();
    await page.getByTestId("newsletter-signup-email").focus();
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toBe(
      `${TURNSTILE}/turnstile/v0/api.js?render=explicit`,
    );
    await expect.poll(async () => (await fake(page)).issued).toBe(1);
    await page.getByTestId("newsletter-signup-email").fill("x@example.com");
    await page.getByTestId("newsletter-signup-submit").focus();
    await page.getByTestId("newsletter-signup-email").click();
    expect(requests).toHaveLength(1);
    expect(await fake(page)).toMatchObject({
      renders: 1,
      options: {
        sitekey: "1x00000000000000000000BB",
        action: "newsletter-signup",
        appearance: "interaction-only",
        "refresh-expired": "auto",
      },
    });
    // The unseen check moves nothing.
    expect(await form.boundingBox()).toEqual(before);
  });

  test("a sign-up sent at once waits for the check, then goes through; a second gets a fresh token", async ({
    page,
  }) => {
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.url() === `${api}/subscribe`)
        sent.push(
          new URLSearchParams(request.postData() ?? "").get(
            "cf-turnstile-response",
          ) ?? "",
        );
    });
    await page.goto("/newsletter");
    const status = page.getByTestId("newsletter-signup-status");
    await page.getByTestId("newsletter-signup-email").fill(address("first"));
    await page.getByTestId("newsletter-signup-submit").click();
    await expect(status).toHaveText(/Check your inbox/);
    expect(sent).toEqual(["XXXX.DUMMY.TOKEN.XXXX"]);
    // The token was spent, so the widget was reset for a new one.
    await expect.poll(async () => (await fake(page)).issued).toBe(2);
    expect(await fake(page)).toMatchObject({ renders: 1, resets: 1 });

    await page.getByTestId("newsletter-signup-email").fill(address("second"));
    await page.getByTestId("newsletter-signup-submit").click();
    await expect(status).toHaveText(/Check your inbox/);
    expect(sent).toHaveLength(2);
    expect(await fake(page)).toMatchObject({ resets: 2 });
  });

  test("when the check cannot load, the form says what to do and posts nothing", async ({
    page,
  }) => {
    await page.route(`${TURNSTILE}/**`, (route) =>
      route.abort("blockedbyclient"),
    );
    let posted = 0;
    page.on("request", (request) => {
      if (request.url().startsWith(api)) posted++;
    });
    await page.goto("/newsletter");
    await page.getByTestId("newsletter-signup-email").fill(address("blocked"));
    await page.getByTestId("newsletter-signup-submit").click();
    const status = page.getByTestId("newsletter-signup-status");
    await expect(status).toHaveText(
      /The check that you are a person could not load/,
    );
    await expect(status).toHaveAttribute("data-state", "error");
    await expect(page.getByTestId("newsletter-signup-submit")).toBeEnabled();
    expect(posted).toBe(0);
  });

  test("when Turnstile errors, the form says the check did not pass and posts nothing", async ({
    page,
  }) => {
    await page.route(`${TURNSTILE}/**`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: fakeTurnstile("error"),
      }),
    );
    let posted = 0;
    page.on("request", (request) => {
      if (request.url().startsWith(api)) posted++;
    });
    await page.goto("/newsletter");
    await page.getByTestId("newsletter-signup-email").fill(address("error"));
    await page.getByTestId("newsletter-signup-submit").click();
    const status = page.getByTestId("newsletter-signup-status");
    await expect(status).toHaveText(
      /The check that you are a person did not pass\. Reload the page/,
    );
    await expect(status).toHaveAttribute("data-state", "error");
    await expect(page.getByTestId("newsletter-signup-submit")).toBeEnabled();
    await expect(page.getByTestId("newsletter-signup-email")).toBeFocused();
    expect(posted).toBe(0);
  });

  test("when the check does not finish within 60 s, the form says so and posts nothing", async ({
    page,
  }) => {
    await page.clock.install();
    await page.route(`${TURNSTILE}/**`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: fakeTurnstile("never"),
      }),
    );
    let posted = 0;
    page.on("request", (request) => {
      if (request.url().startsWith(api)) posted++;
    });
    await page.goto("/newsletter");
    await page.getByTestId("newsletter-signup-email").fill(address("slow"));
    await page.getByTestId("newsletter-signup-submit").click();
    const status = page.getByTestId("newsletter-signup-status");
    await expect(status).toHaveText("Checking…");
    await page.clock.runFor(59_000);
    await expect(status).toHaveText("Checking…");
    await page.clock.runFor(2_000);
    await expect(status).toHaveText(
      /The check that you are a person did not finish/,
    );
    await expect(page.getByTestId("newsletter-signup-submit")).toBeEnabled();
    await expect(page.getByTestId("newsletter-signup-email")).toBeFocused();
    expect(posted).toBe(0);
  });

  test("a sign-up waiting on an interactive check says to complete it, then is sent", async ({
    page,
  }) => {
    await page.route(`${TURNSTILE}/**`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: fakeTurnstile("interactive"),
      }),
    );
    await page.goto("/newsletter");
    await page.getByTestId("newsletter-signup-email").fill(address("solver"));
    await expect(page.getByTestId("fake-turnstile-widget")).toBeVisible();
    await page.getByTestId("newsletter-signup-submit").click();
    const status = page.getByTestId("newsletter-signup-status");
    await expect(status).toHaveText(
      "Complete the check below to send your sign-up.",
    );
    // Solving the check sends the sign-up with its token. The service's answer is not asserted: earlier sign-ups
    // in this run can have used up this connection's sign-up limit, and the answer is covered by the tests above.
    const sent = page.waitForRequest(`${api}/subscribe`);
    await page.evaluate(() =>
      (
        window as unknown as { fakeTurnstile: { solve(): void } }
      ).fakeTurnstile.solve(),
    );
    expect(
      new URLSearchParams((await sent).postData() ?? "").get(
        "cf-turnstile-response",
      ),
    ).toBe("XXXX.DUMMY.TOKEN.XXXX");
    await expect(status).not.toHaveAttribute("data-state", "busy");
  });

  test("switching the site's theme draws the check again in the new theme", async ({
    page,
  }) => {
    await page.route(`${TURNSTILE}/**`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: fakeTurnstile("interactive"),
      }),
    );
    await page.goto("/newsletter?theme=light");
    await page.getByTestId("newsletter-signup-email").focus();
    await expect(page.getByTestId("fake-turnstile-widget")).toBeVisible();
    expect(await fake(page)).toMatchObject({
      renders: 1,
      options: { theme: "light" },
    });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });
    await expect.poll(async () => (await fake(page)).renders).toBe(2);
    expect(await fake(page)).toMatchObject({ options: { theme: "dark" } });
  });

  test("the check is drawn again at the size that fits when the form gets narrower or wider", async ({
    page,
  }) => {
    await page.route(`${TURNSTILE}/**`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: fakeTurnstile("interactive"),
      }),
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/newsletter");
    await page.getByTestId("newsletter-signup-email").focus();
    await expect(page.getByTestId("fake-turnstile-widget")).toBeVisible();
    expect(await fake(page)).toMatchObject({
      renders: 1,
      options: { size: "flexible" },
    });
    // A flexible widget needs 300px; at 360 the form is narrower, so it would run past the panel.
    await page.setViewportSize({ width: 360, height: 800 });
    await expect.poll(async () => (await fake(page)).renders).toBe(2);
    expect(await fake(page)).toMatchObject({ options: { size: "compact" } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect.poll(async () => (await fake(page)).renders).toBe(3);
    expect(await fake(page)).toMatchObject({ options: { size: "flexible" } });
  });

  test("when Turnstile asks the person to interact, its widget shows in the form, in light and dark", async ({
    page,
  }) => {
    await page.route(`${TURNSTILE}/**`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: fakeTurnstile("interactive"),
      }),
    );
    const problems: string[] = [];
    for (const theme of ["light", "dark"] as const)
      for (const width of [360, 768, 1440, 3840]) {
        await page.emulateMedia({ colorScheme: theme });
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/newsletter?theme=${theme}`);
        await page.getByTestId("newsletter-signup-email").focus();
        const widget = page.getByTestId("fake-turnstile-widget");
        await expect(widget).toBeVisible();
        const options = (await fake(page)).options as Record<string, string>;
        if (options.theme !== theme)
          problems.push(`${theme} ${width}: widget theme ${options.theme}`);
        const box = (id: string) =>
          page.getByTestId(id).boundingBox() as Promise<{
            x: number;
            y: number;
            width: number;
            height: number;
          }>;
        const form = await box("newsletter-signup");
        const field = await box("newsletter-signup-email");
        const shown = await box("fake-turnstile-widget");
        if (shown.y < field.y + field.height)
          problems.push(`${theme} ${width}: the widget is not under the field`);
        if (
          shown.x < form.x ||
          shown.x + shown.width > form.x + form.width ||
          shown.y + shown.height > form.y + form.height
        )
          problems.push(`${theme} ${width}: the widget runs out of the form`);
        if (
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          )
        )
          problems.push(`${theme} ${width}: the page scrolls sideways`);
        if (process.env.NEWSLETTER_SCREENSHOTS)
          await page.getByTestId("newsletter-signup").screenshot({
            path: `${process.env.NEWSLETTER_SCREENSHOTS}/turnstile-${theme}-${width}.png`,
          });
      }
    expect(problems).toEqual([]);
  });

  test("the pages reached from a form or an email stay out of search and the sitemap", async ({
    page,
  }) => {
    for (const path of ["check-inbox", "problem", "confirm", "unsubscribe"]) {
      await page.goto(`/newsletter/${path}`);
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
        "content",
        "noindex",
      );
    }
    const sitemap = await (await page.request.get("/sitemap.xml")).text();
    expect(sitemap).toContain("https://bascik.dev/newsletter</loc>");
    expect(sitemap).not.toMatch(
      /newsletter\/(check-inbox|problem|confirm|unsubscribe)/,
    );
  });

  // The form is used on phones and in split-screen windows: at every breakpoint, one pixel either side of each,
  // and widths between, the field and its button share a row and a center line, nothing runs off the page, and
  // contrast meets WCAG AA, in light and dark.
  test("the form holds its layout and contrast at every width, light and dark, on both pages that place it", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const problems: string[] = [];
    // Each page is loaded once per theme and resized in place: a load per width would trip the test
    // server's rate limit when the whole suite runs.
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      for (const path of ["/newsletter", "/"]) {
        await page.setViewportSize({ width: 360, height: 900 });
        await page.goto(path);
        for (const width of [
          360, 375, 639, 640, 641, 767, 768, 769, 900, 959, 960, 961, 1023,
          1024, 1025, 1280, 1440, 1920, 2560, 3840, 5120,
        ]) {
          await page.setViewportSize({ width, height: 900 });
          const found = await page.evaluate(() => {
            const issues: string[] = [];
            const root = document.documentElement;
            if (root.scrollWidth > root.clientWidth)
              issues.push("the page scrolls sideways");
            const box = (id: string) =>
              (
                document.querySelector(`[data-testid="${id}"]`) as HTMLElement
              ).getBoundingClientRect();
            const field = box("newsletter-signup-email");
            const button = box("newsletter-signup-submit");
            const form = box("newsletter-signup");
            const middle = (rect: DOMRect) => rect.top + rect.height / 2;
            if (Math.abs(middle(field) - middle(button)) > 0.5)
              issues.push("field and button are not on one center line");
            if (button.left < field.right)
              issues.push("the button is not beside the field");
            if (Math.abs(field.height - button.height) > 0.5)
              issues.push("field and button differ in height");
            if (field.height < 44 || button.height < 44)
              issues.push("a target is under 44px");
            if (field.width < 150) issues.push("the field is under 150px wide");
            if (button.right > form.right || form.right > root.clientWidth)
              issues.push("the form runs past its edge");
            // On the home page the words sit beside the form, or above it once they no longer fit.
            const band = document.querySelector(
              '[data-testid="home-newsletter"]',
            );
            // The page that places the form sets its spacing (the component sets none of its own).
            if (
              location.pathname === "/newsletter" &&
              getComputedStyle(
                document.querySelector('[data-testid="newsletter-signup"]')!,
              ).marginTop !== "28px"
            )
              issues.push("the form lost the page's spacing above it");
            if (location.pathname === "/" && !band)
              issues.push("the home page has no newsletter section");
            const words = band?.querySelector("h2")?.parentElement;
            if (words) {
              const text = words.getBoundingClientRect();
              if (text.right > form.left && text.bottom > form.top)
                issues.push("the words overlap the form");
            }
            return issues;
          });
          await page.evaluate(axeSource);
          const violations = await page.evaluate(async () => {
            const { violations } = await (
              window as unknown as { axe: typeof axe }
            ).axe.run(
              document.querySelector('[data-testid="home-newsletter"]') ??
                '[data-testid="newsletter-signup"]',
              {
                runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"],
              },
            );
            return violations.map((violation) => `axe ${violation.id}`);
          });
          for (const issue of [...found, ...violations])
            problems.push(`${theme} ${width} ${path}: ${issue}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
