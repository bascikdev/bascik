import { expect, test, type Page } from "@playwright/test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PARITY } from "../src/parity.ts";
import { choose, openPages } from "./menu.ts";

// A page with one of each kind of element that has settings (a link, an
// image, a form field), so the inspector's Settings group is on screen.
const SETTINGS = join(
  process.env.STUDIO_E2E_PROJECT!,
  "src",
  "pages",
  "parity-settings.html",
);
const SETTINGS_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Order a book</title>
  </head>
  <body>
    <main>
      <h1>Order a book</h1>
      <p><a href="/about">About the shop</a></p>
      <img src="/cover.svg" alt="The cover of Practical Type Systems" width="120" height="160" />
      <form action="/api/order" method="post">
        <label for="title">Title</label>
        <input id="title" name="title" placeholder="Practical Type Systems" required />
        <button type="submit">Order</button>
      </form>
    </main>
  </body>
</html>
`;
test.beforeAll(() => writeFileSync(SETTINGS, SETTINGS_HTML));
test.afterAll(() => rmSync(SETTINGS, { force: true }));

// Every control on screen is in src/parity.ts: it names the MCP tool that
// does the same, or says why an agent needs none. This walks the studio
// through each state its panels have, in both vocabularies, and fails on a
// control that is in none of the table's entries (an entry covers what is
// inside it when it is a container). A new control without an entry fails
// here, so the person's own AI can never fall behind the person.

const CONTROLS =
  'button, a[href], select, input, textarea, summary, [role^="menuitem"]';

/** The visible controls on the studio's page (not inside a frame's page)
    with no entry, each by its own test id or its text. */
const unlisted = (page: Page) =>
  page.evaluate(
    ({ selector, keys, containers }) => {
      const out: string[] = [];
      for (const control of document.querySelectorAll<HTMLElement>(selector)) {
        if (!control.checkVisibility()) continue;
        let listed = false;
        for (
          let at: HTMLElement | null = control;
          at && !listed;
          at = at.parentElement
        ) {
          const id = at.dataset.testid;
          if (!id) continue;
          listed =
            (at === control && keys.includes(id)) || containers.includes(id);
        }
        if (!listed)
          out.push(
            control.dataset.testid ??
              `${control.tagName.toLowerCase()} "${control.textContent?.trim()}"`,
          );
      }
      return [...new Set(out)];
    },
    {
      selector: CONTROLS,
      keys: Object.keys(PARITY),
      containers: Object.entries(PARITY)
        .filter(([, entry]) => entry.container)
        .map(([id]) => id),
    },
  );

const index = (page: Page) =>
  page
    .getByTestId("studio-frame")
    .filter({ has: page.locator('iframe[title="index.html"]') })
    .frameLocator("iframe");

for (const mode of ["advanced", "simple"] as const) {
  test(`every control on screen has an MCP tool or a reason (${mode} words)`, async ({
    page,
  }) => {
    await page.addInitScript(
      (chosen) => localStorage.setItem("bascik-studio-mode", chosen),
      mode,
    );
    await openPages(page, "parity-settings.html");
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-mode", mode);
    await expect(index(page).getByRole("heading", { level: 1 })).toBeVisible();
    const seen: Record<string, string[]> = {};
    const check = async (state: string) => {
      const missing = await unlisted(page);
      if (missing.length) seen[state] = missing;
    };

    await check("nothing selected");
    await page
      .getByTestId("studio-frame")
      .first()
      .getByTestId("studio-frame-title")
      .click();
    await check("a frame selected");
    for (const menu of ["edit", "view", "insert", "site"]) {
      await page.getByTestId(`studio-menu-${menu}`).click();
      await expect(page.getByTestId(`studio-menu-${menu}-list`)).toBeVisible();
      await check(`the ${menu} menu`);
      await page.keyboard.press("Escape");
    }

    // A draft compared with its page: the list of changes and Use this
    // version. The page is put back as it was afterwards.
    const write = (name: string, html: string) =>
      page.evaluate(
        async ([to, text]) => {
          await fetch("/api/page", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ page: to, html: text }),
          });
        },
        [name, html] as const,
      );
    const about: string = await page.evaluate(
      async () =>
        (await (await fetch("/api/page?page=about.html")).json()).html,
    );
    await page
      .getByTestId("studio-frame")
      .filter({ has: page.locator('iframe[title="about.html"]') })
      .getByTestId("studio-frame-title")
      .click();
    await choose(page, "site", "copy-page");
    const draft = page
      .getByTestId("studio-frame")
      .filter({ has: page.locator('iframe[title="drafts/about-1.html"]') });
    await expect(draft).toHaveCount(1);
    await write(
      "drafts/about-1.html",
      about.replace("<h1>About</h1>", "<h1>About the shop</h1>"),
    );
    await draft.getByTestId("studio-frame-title").click();
    await choose(page, "site", "compare-page");
    await expect(page.getByTestId("studio-compare-use")).toBeVisible();
    await check("a draft compared with its page");
    await page.getByTestId("studio-compare-use").click();
    await expect(draft).toHaveCount(0);
    await write("about.html", about);

    await index(page).getByRole("heading", { level: 1 }).click();
    await expect(page.getByTestId("studio-inspector-heading")).toBeVisible();
    await check("plain text selected");
    // Each kind of element with settings of its own.
    const settings = page
      .getByTestId("studio-frame")
      .filter({
        has: page.locator('iframe[title="parity-settings.html"]'),
      })
      .frameLocator("iframe");
    for (const [what, tag, setting] of [
      ["a link", "a", "href"],
      ["an image", "img", "alt"],
      ["a form field", "input", "name"],
      ["a button", "button", "type"],
      ["a form", "form", "method"],
    ] as const) {
      await expect(async () => {
        await settings.locator(tag).first().click();
        await expect(
          page.getByTestId(`studio-inspector-setting-${setting}`),
        ).toBeVisible({ timeout: 2000 });
      }).toPass({ timeout: 15_000 });
      await check(`${what} selected`);
    }

    await index(page).getByTestId("book-card").first().click();
    await check("a component's tag selected");
    for (const menu of ["edit", "insert"]) {
      await page.getByTestId(`studio-menu-${menu}`).click();
      await check(`the ${menu} menu, a component's tag selected`);
      await page.keyboard.press("Escape");
    }
    await index(page)
      .getByTestId("book-card")
      .first()
      .click({ button: "right" });
    await expect(page.getByTestId("studio-context-menu")).toBeVisible();
    await check("the right-click menu");
    await page.keyboard.press("Escape");

    if (mode === "advanced") {
      await index(page).getByRole("heading", { level: 1 }).click();
      await page.getByTestId("studio-inspector-view-source").click();
      await expect(page.getByTestId("studio-source-text")).toBeVisible();
      await check("the source editor");
      await page.getByTestId("studio-source-close").click();
    }

    // The articles: the list, then one article.
    await choose(page, "site", "articles");
    await expect(page.getByTestId("studio-articles")).toBeVisible();
    await check("the articles list");
    await page.getByTestId("studio-articles-item-staff-reading-list").click();
    await expect(page.getByTestId("studio-articles-title")).toBeVisible();
    await check("an article open");
    await page.getByTestId("studio-articles-back").click();
    await page.getByTestId("studio-articles-close").click();

    // The content: the collections, one's entries, then one entry.
    await choose(page, "site", "content");
    await expect(page.getByTestId("studio-content")).toBeVisible();
    await check("the collections");
    await page.getByTestId("studio-content-collection-authors").click();
    await expect(page.getByTestId("studio-content-list")).toBeVisible();
    await check("a collection's entries");
    await page.getByTestId("studio-content-item-mara-ellison").click();
    await expect(page.getByTestId("studio-content-field-name")).toBeVisible();
    await check("an entry open");
    await page.getByTestId("studio-content-back").click();
    await page.getByTestId("studio-content-up").click();
    await page.getByTestId("studio-content-close").click();

    // A phone: the menus fold into the menu button's sheet, each a
    // section.
    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByTestId("studio-header-menu-button").click();
    for (const menu of ["edit", "view", "insert", "site"]) {
      await page
        .getByTestId(`studio-menu-sheet-${menu}`)
        .locator("summary")
        .click();
    }
    await check("the header's menu on a phone");

    expect(seen).toEqual({});
  });
}
