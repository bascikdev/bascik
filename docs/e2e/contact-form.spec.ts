// The contact form example in a real browser, on the starter site served with bascik --server: with and without
// JavaScript, by keyboard alone, at the site root and under a base path. A visitor may read "sent" only when the
// message is in the file the owner reads, and keeps every word they typed whenever it is not.
import { test, expect, type Locator, type Page } from "@playwright/test";
import type axe from "axe-core";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { serveStarterSite, type StarterServer } from "./starter-server.ts";

const axeScript = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const SENT = "Thanks. Your message was sent.";
const NOT_READY =
  "Your message was not sent. This form is not ready to take messages yet. Please reach us another way.";
const FAILED =
  "Your message was not sent. Something went wrong on our side. Please send it again in a few minutes.";
const CANNOT_TELL =
  "We could not tell whether your message was sent. Please check your connection, then send it again.";
const typed = {
  name: `Mara "Quill" <b>`,
  email: "mara@example.com",
  message: "Is Persuasion in stock?\nThe second edition & no other.",
};

const fill = async (form: Locator, words = typed) => {
  await form.getByTestId("contact-form-name").fill(words.name);
  await form.getByTestId("contact-form-email").fill(words.email);
  await form.getByTestId("contact-form-message").fill(words.message);
};
const expectWords = async (form: Locator, words = typed) => {
  await expect(form.getByTestId("contact-form-name")).toHaveValue(words.name);
  await expect(form.getByTestId("contact-form-email")).toHaveValue(words.email);
  await expect(form.getByTestId("contact-form-message")).toHaveValue(
    words.message,
  );
};
const violations = async (page: Page) => {
  await page.addScriptTag({ path: axeScript });
  return page.evaluate(async () => {
    const { axe: runner } = window as unknown as { axe: typeof axe };
    const result = await runner.run(document, { resultTypes: ["violations"] });
    return result.violations.map(
      ({ id, nodes }) => `${id}: ${nodes.map((n) => n.html).join(" | ")}`,
    );
  });
};

test("on a site with no route, such as a static host, says the form is not ready and keeps the words", async ({
  page,
}) => {
  await page.goto("/example-components/contact-form");
  const form = page.getByTestId("contact-form");
  await fill(form);
  await form.getByRole("button", { name: "Send" }).click();
  await expect(form.getByRole("status")).toHaveText(NOT_READY);
  await expectWords(form);
});

for (const base of ["", "/shop"])
  test.describe(`served at ${base || "the site root"}`, () => {
    test.describe.configure({ mode: "serial" });

    let site: StarterServer;
    let contact: string;
    const store = () => join(site.ws.dir, "starter-site/.messages");
    /** The messages the owner's command prints: one "#<number>" line each. */
    const read = () => {
      const { stdout, stderr, status } = site.ws.node("starter-site", [
        "src/lib/messages.ts",
      ]);
      expect(status, stderr).toBe(0);
      return stdout;
    };
    const count = () => read().match(/^#\d/gm)?.length ?? 0;
    const breakStore = () => {
      mkdirSync(store(), { recursive: true });
      writeFileSync(join(store(), "messages.db"), "this is not a database");
    };

    test.beforeAll(async () => {
      test.setTimeout(180_000);
      site = await serveStarterSite((ws) => {
        if (!base) return;
        const path = "starter-site/bascik.config.ts";
        const config = readFileSync(join(ws.dir, path), "utf8");
        ws.write(
          path,
          config.replace("defineConfig({", `defineConfig({ base: "${base}/",`),
        );
      });
      contact = `${site.origin}${base}/contact`;
    });
    test.beforeEach(() => rmSync(store(), { recursive: true, force: true }));
    test.afterAll(async () => {
      await site?.stop();
    });

    test.describe("with JavaScript", () => {
      test("by keyboard alone: the trap is never met, and what was typed is in the owner's file", async ({
        page,
      }) => {
        await page.goto(contact);
        const form = page.getByTestId("contact-form");
        await form.getByLabel("Name").focus();
        await page.keyboard.type("Mara Quill");
        await page.keyboard.press("Tab");
        await page.keyboard.type("mara@example.com");
        await page.keyboard.press("Tab");
        await page.keyboard.type("Is Persuasion in stock?");
        await page.keyboard.press("Tab");
        await expect(form.getByRole("button", { name: "Send" })).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(form.getByRole("status")).toHaveText(SENT);
        await expectWords(form, { name: "", email: "", message: "" });
        expect(read()).toMatch(
          /#1 .* UTC\nname: Mara Quill\nemail: mara@example\.com\nmessage: Is Persuasion in stock\?\n/,
        );

        await expect(form.getByTestId("contact-form-trap")).toBeHidden();
        // Name, email and message: what a screen reader meets.
        await expect(form.getByRole("textbox")).toHaveCount(3);
      });

      test("pressed twice while sending, it asks once and says so in an announced line", async ({
        page,
      }) => {
        await page.goto(contact);
        const form = page.getByTestId("contact-form");
        let posts = 0;
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        await page.route("**/api/contact", async (route) => {
          posts++;
          await held;
          await route.continue();
        });
        await fill(form);
        await form.getByRole("button", { name: "Send" }).dblclick();
        await expect(form.getByRole("status")).toHaveText("Sending...");
        await form.getByRole("button", { name: "Send" }).click();
        release();
        await expect(form.getByRole("status")).toHaveText(SENT);
        expect(posts).toBe(1);
        expect(count()).toBe(1);
        await page.reload();
        await expect(form.getByRole("status")).toHaveText("");
        expect(posts).toBe(1);
        expect(count()).toBe(1);
      });

      test("words typed while a message is being sent stay, and are said not to be in it", async ({
        page,
      }) => {
        await page.goto(contact);
        const form = page.getByTestId("contact-form");
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        await page.route("**/api/contact", async (route) => {
          await held;
          await route.continue();
        });
        await fill(form);
        await form.getByRole("button", { name: "Send" }).click();
        await expect(form.getByRole("status")).toHaveText("Sending...");
        const longer = { ...typed, message: `${typed.message}\nAnd Emma?` };
        await fill(form, longer);
        release();
        await expect(form.getByRole("status")).toHaveText(
          `${SENT} What you changed while it was being sent is still here and was not sent.`,
        );
        await expectWords(form, longer);
        expect(read()).not.toContain("Emma");
      });

      test("a form service on another site gets the post itself and shows its own answer", async ({
        page,
      }) => {
        await page.goto(contact);
        const form = page.getByTestId("contact-form");
        await form.evaluate((element: HTMLFormElement) => {
          element.action = "https://forms.example/harbor-books";
        });
        let posted: string | null = null;
        await page.route("https://forms.example/**", (route) => {
          posted = route.request().postData();
          return route.fulfill({ contentType: "text/html", body: "Thank you" });
        });
        await fill(form);
        await form.getByRole("button", { name: "Send" }).click();
        await expect(page.getByText("Thank you")).toBeVisible();
        const fields = new URLSearchParams(posted ?? "");
        expect(fields.get("email")).toBe(typed.email);
      });

      test("a store that fails keeps the words, and sending again works once it is repaired", async ({
        page,
      }) => {
        breakStore();
        await page.goto(contact);
        const form = page.getByTestId("contact-form");
        for (const colorScheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme });
          await fill(form);
          await form.getByRole("button", { name: "Send" }).click();
          await expect(form.getByRole("status")).toHaveText(FAILED);
          expect(await violations(page), colorScheme).toEqual([]);
        }
        await expectWords(form);
        rmSync(store(), { recursive: true });
        await form.getByRole("button", { name: "Send" }).click();
        await expect(form.getByRole("status")).toHaveText(SENT);
        expect(read()).toContain(`name: ${typed.name}\n`);
        expect(read()).toContain(
          `message: ${typed.message.replaceAll("\n", "\n    ")}\n`,
        );
      });

      test("misuse: no answer, a server's own error page, its size limit, and an answer that is not the route's", async ({
        page,
      }) => {
        await page.goto(contact);
        const form = page.getByTestId("contact-form");
        await fill(form);
        const cases: Array<
          [
            told: string,
            answer?: Parameters<import("@playwright/test").Route["fulfill"]>[0],
          ]
        > = [
          [CANNOT_TELL],
          [CANNOT_TELL, { status: 502, body: "Bad gateway" }],
          [
            CANNOT_TELL,
            { status: 201, contentType: "application/json", body: "{" },
          ],
          [
            "Your message was not sent. It is too long. Please shorten it, then send it again.",
            { status: 413, body: "Payload Too Large" },
          ],
          // A host that answers every address with the home page, or with JSON of its own.
          [NOT_READY, { status: 200, contentType: "text/html", body: "Home" }],
          [NOT_READY, { status: 201, json: { ok: true } }],
        ];
        for (const [told, answer] of cases) {
          await page.route("**/api/contact", (route) =>
            answer ? route.fulfill(answer) : route.abort(),
          );
          await form.getByRole("button", { name: "Send" }).click();
          await expect(form.getByRole("status")).toHaveText(told);
          await expectWords(form);
          await page.unroute("**/api/contact");
        }
        expect(existsSync(store())).toBe(false);
      });
    });

    test.describe("without JavaScript", () => {
      test.use({ javaScriptEnabled: false });

      test("pressed twice, reloaded, and sent again after Back, it is one message", async ({
        page,
      }) => {
        await page.goto(contact);
        const form = page.getByTestId("contact-form");
        await fill(form);
        await form.getByTestId("contact-form-message").focus();
        await page.keyboard.press("Tab");
        await expect(form.getByRole("button", { name: "Send" })).toBeFocused();
        await form.getByRole("button", { name: "Send" }).dblclick();
        await expect(page).toHaveURL(`${site.origin}${base}/api/contact?sent`);
        await expect(page.getByText(SENT)).toBeVisible();
        expect(count()).toBe(1);

        await page.reload();
        await expect(page.getByText(SENT)).toBeVisible();
        expect(count()).toBe(1);

        await page.goBack();
        await expect(page).toHaveURL(contact);
        await fill(form);
        await form.getByRole("button", { name: "Send" }).click();
        await expect(page.getByText(SENT)).toBeVisible();
        expect(count()).toBe(1);

        await page.getByRole("link", { name: "Back to the website" }).click();
        await expect(page).toHaveURL(`${site.origin}${base}/`);
      });

      test("misuse: a pasted text far too long is refused by the route with the words, never by the server without them", async ({
        page,
      }) => {
        await page.goto(contact);
        const form = page.getByTestId("contact-form");
        await fill(form);
        await form.getByTestId("contact-form-message").focus();
        // Each of these is nine bytes in a form post: 1.8 MB, over the server's own limit of 1 MB.
        await page.keyboard.insertText("語".repeat(200_000));
        await form.getByRole("button", { name: "Send" }).click();
        await expect(
          page.getByText("Your message was not sent. It is too long."),
        ).toBeVisible();
        const words = await page.getByLabel("message").inputValue();
        expect(words).toHaveLength(100_000);
        expect(words.startsWith(typed.message)).toBe(true);
        expect(existsSync(store())).toBe(false);
      });

      test("a store that fails shows a page with every word, and Send again works once it is repaired", async ({
        page,
      }) => {
        breakStore();
        await page.goto(contact);
        await fill(page.getByTestId("contact-form"));
        await page.getByRole("button", { name: "Send" }).click();
        await expect(page.getByText(FAILED)).toBeVisible();
        await expect(page.getByLabel("name")).toHaveValue(typed.name);
        await expect(page.getByLabel("email")).toHaveValue(typed.email);
        await expect(page.getByLabel("message")).toHaveValue(typed.message);
        await expect(page.getByRole("textbox")).toHaveCount(3);

        rmSync(store(), { recursive: true });
        await page.getByLabel("message").focus();
        await page.keyboard.press("Tab");
        await expect(
          page.getByRole("button", { name: "Send again" }),
        ).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page.getByText(SENT)).toBeVisible();
        expect(count()).toBe(1);
        expect(read()).toContain(
          `message: ${typed.message.replaceAll("\n", "\n    ")}\n`,
        );
      });
    });

    test("the route's own pages pass the accessibility checks in light and dark, and stay in one column at every width", async ({
      page,
    }) => {
      breakStore();
      // Built by the page itself, so the browser sends it the way a form without the script is sent.
      await page.goto(contact);
      await page.evaluate((fields) => {
        const form = document.createElement("form");
        form.method = "post";
        form.action = document.querySelector("form")!.action;
        for (const [name, value] of Object.entries(fields)) {
          const input = document.createElement("textarea");
          input.name = name;
          input.value = value;
          form.append(input);
        }
        document.body.append(form);
        form.submit();
      }, typed);
      await expect(page.getByText(FAILED)).toBeVisible();
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        expect(await violations(page), colorScheme).toEqual([]);
      }
      for (const width of [320, 360, 768, 1440, 3840]) {
        await page.setViewportSize({ width, height: 900 });
        const layout = await page.evaluate(() => ({
          overflows: document.documentElement.scrollWidth > innerWidth,
          widest: Math.max(
            ...[...document.querySelectorAll("main *")].map(
              (element) => element.getBoundingClientRect().width,
            ),
          ),
        }));
        expect(layout.overflows, `${width}`).toBe(false);
        expect(layout.widest, `${width}`).toBeLessThanOrEqual(34 * 18);
      }
    });
  });
