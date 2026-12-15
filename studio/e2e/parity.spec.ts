import { expect, test, type Page } from "@playwright/test";
import { PARITY } from "../src/parity.ts";
import { choose } from "./menu.ts";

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

    await index(page).getByRole("heading", { level: 1 }).click();
    await expect(page.getByTestId("studio-inspector-heading")).toBeVisible();
    await check("plain text selected");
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
