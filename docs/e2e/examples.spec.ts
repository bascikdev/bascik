// Browser tests for the repo-root examples:
//  - the docs site's example component pages, and add-example.mjs downloading /assets/examples.json from them
//  - a temporary copy of the starter site served with bascik --server (starter-site.ts), with the test page
//    e2e/fixtures/example-components.html added: two instances of every example component, tested pair by pair,
//    then the starter site's own behavior
import { test, expect, type Locator, type Page } from "@playwright/test";
import type axe from "axe-core";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { examplesDir, skillsDir } from "../scripts/example-fixtures.ts";
import { serveStarterSite, type StarterSite } from "./starter-site.ts";

const tabs = (scope: Locator) => scope.getByRole("tab");
const axeScript = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

/** Run axe on the page as it is now and return each violation as "rule: targets". */
async function axeViolations(
  page: Page,
  disabledRules: string[] = [],
): Promise<string[]> {
  await page.addScriptTag({ path: axeScript });
  return page.evaluate(async (disabled) => {
    const { axe: runner } = window as unknown as { axe: typeof axe };
    const result = await runner.run(document, {
      resultTypes: ["violations"],
      rules: Object.fromEntries(disabled.map((id) => [id, { enabled: false }])),
    });
    return result.violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`,
    );
  }, disabledRules);
}

test.describe("example component pages", () => {
  test("each component page shows a live preview and the exact component file", async ({
    page,
  }) => {
    await page.goto("/example-components/copy-button");
    const preview = page.getByTestId("demo-pane-preview");
    await expect(
      preview.getByRole("button", { name: "Copy ISBN" }),
    ).toBeVisible();
    await page.getByTestId("demo-tab-code").click();
    const source = readFileSync(
      join(examplesDir, "components/copy-button/copy-button.html"),
      "utf8",
    );
    await expect(page.getByTestId("demo-pane-code")).toContainText(
      source.split("\n")[1],
    );
    await expect(page.getByTestId("demo-tab-output")).toBeHidden();
  });

  test("theme toggle changes only its preview and uses separate storage", async ({
    page,
  }) => {
    await page.goto("/example-components/theme-toggle");
    const preview = page
      .locator("[data-demo-theme]")
      .filter({ has: page.getByTestId("theme-toggle") });
    const toggle = preview.getByTestId("theme-toggle");
    const documentTheme = await page.locator("html").getAttribute("data-theme");
    const savedTheme = await page.evaluate(() => localStorage.getItem("theme"));

    await expect(preview).toHaveAttribute("data-demo-theme", "dark");
    // The button names the action, so its name follows the preview's theme.
    await expect(toggle).toHaveAccessibleName("Switch to light theme");
    await toggle.click();

    await expect(preview).toHaveAttribute("data-demo-theme", "light");
    await expect(toggle).toHaveAccessibleName("Switch to dark theme");
    expect(await page.locator("html").getAttribute("data-theme")).toBe(
      documentTheme,
    );
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe(
      savedTheme,
    );
    expect(await page.evaluate(() => localStorage.getItem("theme-demo"))).toBe(
      "light",
    );

    await page.reload();
    await expect(
      page
        .locator("[data-demo-theme]")
        .filter({ has: page.getByTestId("theme-toggle") }),
    ).toHaveAttribute("data-demo-theme", "light");
  });

  test("add-example.mjs downloads the published examples from the docs site", async ({
    baseURL,
  }) => {
    const project = mkdtempSync(join(tmpdir(), "bascik-add-example-"));
    try {
      writeFileSync(
        join(project, "package.json"),
        JSON.stringify({ type: "module" }),
      );
      const run = (args: string[]) =>
        spawnSync(
          process.execPath,
          [join(skillsDir, "bascik/scripts/add-example.mjs"), ...args],
          {
            cwd: project,
            encoding: "utf8",
            env: { ...process.env, BASCIK_DOCS_URL: baseURL! },
            timeout: 30_000,
          },
        );
      const listed = run(["--list"]);
      expect(listed.status, listed.stderr).toBe(0);
      expect(listed.stdout).toContain(
        `${baseURL}/example-components/tab-group`,
      );
      expect(listed.stdout).toContain(
        "https://github.com/bascikdev/bascik/tree/main/examples/starter-site",
      );
      const copied = run(["tab-group"]);
      expect(copied.status, copied.stderr).toBe(0);
      expect(
        readFileSync(
          join(project, "src/components/tab-group/tab-group.html"),
          "utf8",
        ),
      ).toBe(
        readFileSync(
          join(examplesDir, "components/tab-group/tab-group.html"),
          "utf8",
        ),
      );
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

test.describe("built examples", () => {
  test.describe.configure({ mode: "serial" });

  let site: StarterSite;
  let origin: string;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    site = await serveStarterSite();
    origin = site.origin;
  });

  test.afterAll(async () => {
    await site?.stop();
  });

  test.describe("two of every component on one page", () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto(`${origin}/example-components`);
    });

    test("every instance carries its component's test ids, which a production build never hashes", async ({
      page,
    }) => {
      const pairs: Array<[wrapper: string, root: string, parts: string[]]> = [
        ["tabs", "tab-group", ["tab-group-tablist"]],
        [
          "dialog",
          "modal-dialog",
          ["modal-dialog-dialog", "modal-dialog-close"],
        ],
        ["menu", "popover-menu", ["popover-menu-panel"]],
        ["copy", "copy-button", ["copy-button-trigger", "copy-button-status"]],
        [
          "filter",
          "filter-list",
          ["filter-list-search", "filter-list-query", "filter-list-items"],
        ],
        [
          "form",
          "contact-form",
          [
            "contact-form-name",
            "contact-form-email",
            "contact-form-message",
            "contact-form-submit",
            "contact-form-status",
          ],
        ],
        ["select", "select-field", ["select-field-select"]],
        ["theme", "theme-toggle", []],
      ];
      for (const [wrapper, root, parts] of pairs)
        for (const instance of ["a", "b"]) {
          const scope = page.getByTestId(`${wrapper}-${instance}`);
          await expect(
            scope.getByTestId(root),
            `${root} in ${wrapper}-${instance}`,
          ).toHaveCount(1);
          for (const part of parts)
            await expect(
              scope.getByTestId(part),
              `${part} in ${wrapper}-${instance}`,
            ).toHaveCount(1);
        }
      // The tab buttons are created by the script, one per section.
      await expect(
        page.getByTestId("tabs-a").getByTestId("tab-group-tab"),
      ).toHaveCount(3);
      await expect(
        page.getByTestId("tabs-b").getByTestId("tab-group-tab"),
      ).toHaveCount(2);
      // The page's own header and footer plus the second pair inside <main>.
      for (const id of [
        "site-header",
        "site-header-skip-link",
        "site-header-nav",
        "site-header-brand",
        "site-header-menu-button",
        "site-footer",
        "site-footer-nav",
      ])
        await expect(page.getByTestId(id), id).toHaveCount(2);
      await expect(
        page.getByTestId("header-b").getByTestId("site-header"),
      ).toHaveCount(1);
      await expect(
        page.getByTestId("footer-b").getByTestId("site-footer"),
      ).toHaveCount(1);
      await expect(page.getByTestId("site-header").first()).toHaveJSProperty(
        "tagName",
        "HEADER",
      );
    });

    test("without JavaScript, the controls a script drives stay hidden and the content shows", async ({
      browser,
    }) => {
      const context = await browser.newContext({ javaScriptEnabled: false });
      try {
        const page = await context.newPage();
        await page.goto(`${origin}/example-components`);
        for (const id of [
          "filter-list-search",
          "tab-group-tablist",
          "theme-toggle",
          "site-header-menu-button",
        ]) {
          const controls = page.getByTestId(id);
          await expect(controls, id).toHaveCount(2);
          for (const control of await controls.all())
            await expect(control, id).toBeHidden();
        }
        await expect(
          page.getByTestId("filter-a").getByRole("listitem"),
        ).toHaveText(["Dune", "Frankenstein", "Emma"]);
        await expect(
          page.getByTestId("tabs-a").getByText("A Emma"),
        ).toBeVisible();
        await expect(
          page.getByTestId("tabs-a").getByText("A Beloved"),
        ).toBeVisible();
      } finally {
        await context.close();
      }
    });

    test("a button or list that is on never has the gray fill of one that is off", async ({
      page,
    }) => {
      const gray = await page.evaluate(() => {
        const surface = document.createElement("div");
        surface.style.background = "var(--color-surface)";
        document.body.append(surface);
        const fill = getComputedStyle(surface).backgroundColor;
        // A selected tab shares its panel's fill.
        return [
          ...document.querySelectorAll<HTMLElement>(
            ":is(button, select):enabled:not([role=tab])",
          ),
        ]
          .filter(
            (control) => getComputedStyle(control).backgroundColor === fill,
          )
          .map((control) => control.dataset.testid ?? control.textContent);
      });
      expect(gray).toEqual([]);
    });

    test("has no axe violations, closed and with each widget in use", async ({
      page,
    }) => {
      // This test page puts two site headers on one page, so two navigation landmarks share the name "Site" by
      // design; a real page has one header. Every other rule runs.
      const pageOfPairs = ["landmark-unique"];
      expect(await axeViolations(page, pageOfPairs)).toEqual([]);

      await page
        .getByTestId("dialog-a")
        .getByRole("button", { name: "Open A" })
        .click();
      await expect(
        page.getByRole("dialog", { name: "Dialog A" }),
      ).toBeVisible();
      expect(await axeViolations(page, pageOfPairs)).toEqual([]);
      await page.keyboard.press("Escape");

      await page
        .getByTestId("menu-a")
        .getByRole("button", { name: "Menu A" })
        .click();
      await expect(page.getByRole("link", { name: "About A" })).toBeVisible();
      expect(await axeViolations(page, pageOfPairs)).toEqual([]);
      await page.keyboard.press("Escape");

      await page.getByTestId("filter-a").getByLabel("Filter A").fill("an");
      await tabs(page.getByTestId("tabs-a")).nth(1).click();
      await page
        .getByTestId("theme-a")
        .getByRole("button", { name: "Switch to dark theme" })
        .click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      expect(await axeViolations(page, pageOfPairs)).toEqual([]);
    });

    test("tab groups switch independently and follow the arrow-key pattern", async ({
      page,
    }) => {
      const a = page.getByTestId("tabs-a");
      const b = page.getByTestId("tabs-b");
      await expect(tabs(a)).toHaveText(["Dune", "Emma", "Beloved"]);
      await expect(tabs(b)).toHaveText(["Persuasion", "Middlemarch"]);
      await expect(a.getByRole("tablist")).toHaveAccessibleName("Plans A");

      await tabs(a).nth(1).click();
      await expect(tabs(a).nth(1)).toHaveAttribute("aria-selected", "true");
      await expect(a.getByText("A Emma")).toBeVisible();
      await expect(a.getByText("A Dune")).toBeHidden();
      await expect(b.getByText("B Persuasion")).toBeVisible();

      await page.keyboard.press("ArrowRight");
      await expect(tabs(a).nth(2)).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(tabs(a).nth(0)).toBeFocused();
      await page.keyboard.press("End");
      await expect(tabs(a).nth(2)).toHaveAttribute("aria-selected", "true");
      await expect(a.getByRole("tabpanel")).toHaveAccessibleName("Beloved");

      const ids = await page
        .getByRole("tab")
        .evaluateAll((elements) => elements.map((element) => element.id));
      expect(new Set(ids).size).toBe(ids.length);
    });

    test("modal dialogs open from their own trigger, close with Escape, and return focus", async ({
      page,
    }) => {
      const trigger = page
        .getByTestId("dialog-b")
        .getByRole("button", { name: "Open B" });
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: "Dialog B" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("Body B")).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Dialog A" })).toBeHidden();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
    });

    test("popover menus open only their own panel", async ({ page }) => {
      await page
        .getByTestId("menu-a")
        .getByRole("button", { name: "Menu A" })
        .click();
      await expect(page.getByRole("link", { name: "About A" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Blog B" })).toBeHidden();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("link", { name: "About A" })).toBeHidden();
    });

    test("copy buttons copy their own text and announce the result", async ({
      page,
      context,
      browserName,
    }) => {
      test.skip(
        browserName !== "chromium",
        "clipboard permissions are Chromium-only in Playwright",
      );
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin,
      });
      await page
        .getByTestId("copy-b")
        .getByRole("button", { name: "Copy B" })
        .click();
      await expect(page.getByTestId("copy-b").getByRole("status")).toHaveText(
        "Copied",
      );
      await expect(page.getByTestId("copy-a").getByRole("status")).toHaveText(
        "",
      );
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        "beta text",
      );
    });

    test("filter lists filter only their own items", async ({ page }) => {
      const a = page.getByTestId("filter-a");
      const b = page.getByTestId("filter-b");
      await a.getByLabel("Filter A").fill("an");
      await expect(
        a.getByRole("listitem").filter({ visible: true }),
      ).toHaveText(["Frankenstein"]);
      await expect(a.getByText("1 of 3 shown")).toBeVisible();
      await expect(
        b.getByRole("listitem").filter({ visible: true }),
      ).toHaveText(["Persuasion", "Middlemarch"]);
    });

    // Everything else about the form is in contact-form.spec.ts.
    test("contact forms validate and send on their own, with field names as written", async ({
      page,
    }) => {
      const form = page.getByTestId("form-b");
      await form.getByRole("button", { name: "Send" }).click();
      await expect(form.getByLabel("Name")).toBeFocused();

      await form.getByLabel("Name").fill("Mara Quill");
      await form.getByLabel("Email").fill("mara@example.com");
      await form.getByLabel("Message").fill("Is Persuasion in stock?");
      const [request] = await Promise.all([
        page.waitForRequest(
          (r) => r.url().endsWith("/api/contact") && r.method() === "POST",
        ),
        form.getByRole("button", { name: "Send" }).click(),
      ]);
      expect(
        Object.fromEntries(new URLSearchParams(request.postData()!)),
      ).toEqual({
        name: "Mara Quill",
        email: "mara@example.com",
        message: "Is Persuasion in stock?",
        website: "",
      });
      expect((await request.response())?.status()).toBe(201);
      await expect(form.getByRole("status")).toHaveText(
        "Thanks. Your message was sent.",
      );
      await expect(page.getByTestId("form-a").getByRole("status")).toHaveText(
        "",
      );
    });

    test("site headers and footers take their own props and slot, and share the build-time links", async ({
      page,
    }) => {
      const b = page.getByTestId("header-b");
      await expect(
        b.getByRole("link", { name: "Second Site" }),
      ).toHaveAttribute("href", "/");
      await expect(b.getByText("Header B slot")).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Example Site" }),
      ).toHaveCount(1);
      for (const nav of await page
        .getByRole("navigation", { name: "Site" })
        .all()) {
        await expect(nav.getByRole("link")).toHaveText([
          "Home",
          "About",
          "Blog",
          "Contact",
        ]);
        // This test page is not in links.ts, so no link is current.
        await expect(nav.locator("[aria-current]")).toHaveCount(0);
      }

      const year = String(new Date().getFullYear());
      await expect(
        page.getByTestId("footer-b").getByText(`${year} Second Holder`),
      ).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "Footer" }),
      ).toHaveCount(2);
      await expect(
        page
          .getByRole("navigation", { name: "Footer" })
          .first()
          .getByRole("link"),
      ).toHaveText(["About", "Blog", "Feed", "Contact"]);
    });

    test("theme toggles switch the page theme and stay in sync with each other", async ({
      page,
    }) => {
      const a = page.getByTestId("theme-a").getByTestId("theme-toggle");
      const b = page.getByTestId("theme-b").getByTestId("theme-toggle");
      // Each button names the theme it switches to, and shows only its icon outside a wide container.
      await expect(a).toHaveAccessibleName("Switch to dark theme");
      await expect(a.getByText("Dark")).toBeHidden();
      await a.click();
      await expect(a).toHaveAccessibleName("Switch to light theme");
      await expect(b).toHaveAccessibleName("Switch to light theme");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      const box = await a.boundingBox();
      expect(box?.width).toBe(44);
      expect(box?.height).toBe(44);
    });
  });

  test.describe("starter site", () => {
    test("every starter page has no axe violations, in light and dark themes", async ({
      page,
    }) => {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        for (const path of [
          "/",
          "/about",
          "/contact",
          "/blog/",
          "/blog/hello-world/",
          "/blog/tags/",
          "/blog/tags/guides/",
          "/no-such-page",
        ]) {
          await page.goto(`${origin}${path}`);
          expect(await axeViolations(page), `${path} (${colorScheme})`).toEqual(
            [],
          );
        }
      }
    });

    test("the theme choice survives a reload with no flash", async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto(`${origin}/`);
      const toggle = page.getByTestId("theme-toggle");
      await expect(toggle).toHaveAccessibleName("Switch to dark theme");
      await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await page.reload();
      // theme-init runs in <head>, so the attribute is set before the toggle's script runs at the end of the body.
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await expect(page.getByTestId("theme-toggle")).toHaveAccessibleName(
        "Switch to light theme",
      );
      expect(
        await page.evaluate(
          () => getComputedStyle(document.body).backgroundColor,
        ),
      ).toBe("rgb(18, 19, 22)");
    });

    test("navigation marks the current page, the skip link reaches main, and unknown URLs get the 404 page", async ({
      page,
    }) => {
      await page.goto(`${origin}/about`);
      const nav = page.getByRole("navigation", { name: "Site" });
      await expect(nav.getByRole("link", { name: "About" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(nav.locator("[aria-current]")).toHaveCount(1);
      await page.goto(`${origin}/blog/hello-world/`);
      await expect(nav.getByRole("link", { name: "Blog" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      await page.goto(`${origin}/about`);
      await page.keyboard.press("Tab");
      const skip = page.getByRole("link", { name: "Skip to content" });
      await expect(skip).toBeFocused();
      await skip.press("Enter");
      await expect(page).toHaveURL(/#main$/);

      const response = await page.goto(`${origin}/no-such-page`);
      expect(response?.status()).toBe(404);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Page not found",
      );
    });
  });
});
