/**
 * What a visitor sees after sending a template's contact form with JavaScript
 * off, in a real build served by `bascik --server`: a note that the form needs
 * JavaScript, nothing they typed in the address, and no word that it was sent.
 */
import { chromium, type Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withServedSite } from "../../e2e/served-site.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

describe("a contact form sent with JavaScript off", () => {
  it.each([
    ["default", "/contact", "contact-form"],
    ["corporate", "/contact", "contact-form"],
    ["portfolio", "/contact", "contact-form"],
    ["landing", "/", "waitlist-signup"],
  ])(
    "%s: keeps the visitor's words out of the address and does not say they were sent",
    async (template, path, form) => {
      await withServedSite(template, async (origin) => {
        const page = await browser.newPage({ javaScriptEnabled: false });
        try {
          await page.goto(origin + path);
          // getByText skips <noscript>, so the note is found by its element.
          const note = page.locator("form noscript p");
          expect(await note.isVisible()).toBe(true);
          expect(await note.innerText()).toBe(
            "This form needs JavaScript to send.",
          );
          await page.getByTestId(`${form}-name`).fill("Jane");
          await page.getByTestId(`${form}-email`).fill("jane@example.com");
          if (form === "contact-form")
            await page
              .getByTestId(`${form}-message`)
              .fill("Is Persuasion back in stock soon?");
          if (template === "corporate")
            await page.getByTestId(`${form}-topic`).selectOption("other");
          const [response] = await Promise.all([
            page.waitForResponse(
              (answer) => answer.request().method() === "POST",
            ),
            page.getByTestId(`${form}-submit`).click(),
          ]);
          // Nothing on this site takes the form, and the server says so.
          expect(response.status()).toBe(405);
          await page.waitForLoadState();
          expect(page.url()).toBe(origin + path);
          expect(await page.locator("body").innerText()).not.toMatch(
            /thank|sent/i,
          );
        } finally {
          await page.close();
        }
      });
    },
    90_000,
  );
});
