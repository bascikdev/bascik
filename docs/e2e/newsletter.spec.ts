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

    test("the form posts and lands on a page of the site", async ({ page }) => {
      const email = address("nojs");
      await page.goto("/newsletter");
      await page.getByTestId("newsletter-signup-email").fill(email);
      await page.getByTestId("newsletter-signup-submit").click();
      await expect(page).toHaveURL(/\/newsletter\/check-inbox$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Check your inbox",
      );
      await mailFor(page, email, /Confirm/);

      await page.goto("/newsletter");
      await page.getByTestId("newsletter-signup-email").fill("ada@localhost");
      await page.getByTestId("newsletter-signup-submit").click();
      await expect(page).toHaveURL(/\/newsletter\/problem$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "That did not go through",
      );
    });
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
  test("the form holds its layout and contrast at every width, light and dark", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const problems: string[] = [];
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      for (const width of [
        360, 375, 639, 640, 641, 767, 768, 769, 900, 1023, 1024, 1025, 1280,
        1440,
      ]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/newsletter");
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
          return issues;
        });
        await page.evaluate(axeSource);
        const violations = await page.evaluate(async () => {
          const { violations } = await (
            window as unknown as { axe: typeof axe }
          ).axe.run('[data-testid="newsletter-signup"]', {
            runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"],
          });
          return violations.map((violation) => `axe ${violation.id}`);
        });
        for (const issue of [...found, ...violations])
          problems.push(`${theme} ${width}: ${issue}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
