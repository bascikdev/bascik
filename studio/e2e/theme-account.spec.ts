import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PORT } from "../playwright.config.ts";

// A host's account menu and its AI assistant section (src/theme.ts,
// `account` and `assistant`), with a made-up host: its status address is on
// another origin, as a host's app is, and answers with credentials for the
// studio's origin only. The header has one person icon (no Simple/Advanced
// pills, no text Account or Sign out in the bar), a status link with the
// same state as the panel, and on a phone everything behind the menu
// button (UI rules 1, 2 and 2a).

const HERE = import.meta.dirname;
const STUDIO_PORT = PORT + 30;
const FRAMES_PORT = PORT + 31;
const HOST_PORT = PORT + 32;
const STUDIO = `http://localhost:${STUDIO_PORT}`;
const HOST = `http://localhost:${HOST_PORT}`;
const EXAMPLES = [
  "Add a section under the heading with three reasons to read on",
  "Make the buttons rounder everywhere",
  "Check every page at phone width and fix what's wrong",
  "Write a short About page from these notes: …",
];

let base = "";
let studio: ChildProcess | undefined;
let host: Server | undefined;
/** What the made-up host's status address answers next. */
let answer: { status: number; body: unknown } = {
  status: 200,
  body: { connected: [] },
};
/** The cookies the status address was last asked with. */
let cookies = "";

test.beforeAll(async () => {
  test.setTimeout(60_000);
  base = mkdtempSync(join(tmpdir(), "bascik-studio-account-"));
  for (const folder of ["fixture", "shared-components"]) {
    cpSync(join(HERE, folder), join(base, folder), { recursive: true });
  }
  const theme = join(base, "theme");
  mkdirSync(theme);
  writeFileSync(
    join(theme, "theme.json"),
    JSON.stringify({
      name: "Acme Sites",
      label: "Acme Sites",
      home: "https://acme.example.test/",
      mode: "simple",
      action: { label: "Publish", href: `${HOST}/publish` },
      account: {
        label: "Your account",
        links: [{ label: "Account", href: `${HOST}/account` }],
        last: { label: "Sign out", href: `${HOST}/signout` },
      },
      assistant: {
        title: "Your AI assistant",
        status: `${HOST}/connect/status`,
        connect: `${HOST}/connect`,
        examples: EXAMPLES,
      },
    }),
  );
  writeFileSync(join(theme, "theme.css"), "");
  host = createServer((request, response) => {
    cookies = request.headers.cookie ?? "";
    response.writeHead(answer.status, {
      "content-type": "application/json",
      "access-control-allow-origin": STUDIO,
      "access-control-allow-credentials": "true",
      vary: "Origin",
    });
    response.end(JSON.stringify(answer.body));
  });
  await new Promise<void>((done) => host!.listen(HOST_PORT, done));
  studio = spawn(
    process.execPath,
    [
      join(HERE, "..", "src", "cli.ts"),
      join(base, "fixture"),
      "--port",
      String(STUDIO_PORT),
      "--project-port",
      String(FRAMES_PORT),
      "--theme",
      theme,
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  await expect
    .poll(
      async () =>
        (await fetch(`${STUDIO}/api/canvas`).catch(() => null))?.status ?? 0,
      { timeout: 45_000 },
    )
    .toBe(200);
});

test.afterAll(async () => {
  if (studio && studio.exitCode === null) {
    const exited = new Promise((done) => studio!.once("exit", done));
    studio.kill("SIGTERM");
    await exited;
  }
  await new Promise((done) => (host ? host.close(done) : done(null)));
  host?.closeAllConnections();
  if (base) rmSync(base, { recursive: true, force: true });
});

test("a theme without an icon or a logo: the page's icon is the studio's own", async () => {
  const response = await fetch(`${STUDIO}/api/theme/icon.svg`, {
    redirect: "manual",
  });
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/icon.svg");
});

async function open(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page
    .context()
    .addCookies([{ name: "session", value: "made-up", url: HOST }]);
  await page.goto(`${STUDIO}/`);
  await expect(page.getByTestId("studio-frame").first()).toBeVisible();
}

/** The vertical middle of each element, rounded, to check one center line. */
const middles = (page: Page, ids: string[]) =>
  page.evaluate(
    (ids) =>
      ids.map((id) => {
        const box = document
          .querySelector(`[data-testid="${id}"]`)!
          .getBoundingClientRect();
        return Math.round(box.top + box.height / 2);
      }),
    ids,
  );

test("connected: the bar has the status and one person icon; its menu holds the account, the words switch and sign out", async ({
  page,
}) => {
  answer = {
    status: 200,
    body: { connected: [{ name: "Claude", since: "2026-12-13T10:00:00Z" }] },
  };
  await open(page, 1440);
  // No Simple/Advanced in the bar or in View (it is the account menu's),
  // and no text account links in the bar.
  await page.getByTestId("studio-menu-view").click();
  await expect(page.getByTestId("studio-menu-view-list")).toBeVisible();
  await expect(page.getByTestId("studio-menu-item-advanced-mode")).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("studio-header-links")).not.toContainText(
    /Account|Sign out/,
  );
  const chip = page.getByTestId("studio-header-assistant");
  await expect(chip).toHaveText("AI connected");
  await expect(chip).toHaveAccessibleName("AI connected: Claude. Manage");
  await expect(chip).toHaveAttribute("href", `${HOST}/connect`);
  expect(cookies).toContain("session=made-up");
  const person = page.getByTestId("studio-header-account-button");
  await expect(person).toHaveAccessibleName("Your account");
  await expect(person).toHaveText("");
  const box = (await person.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  // The host's action: a button with its words, on the same center line.
  const action = page.getByTestId("studio-header-action");
  await expect(action).toHaveText("Publish");
  await expect(action).toHaveAttribute("href", `${HOST}/publish`);
  const [brand, publish, status, icon] = await middles(page, [
    "studio-brand",
    "studio-header-action",
    "studio-header-assistant",
    "studio-header-account-button",
  ]);
  expect(Math.abs(brand - publish)).toBeLessThanOrEqual(1);
  expect(Math.abs(brand - status)).toBeLessThanOrEqual(1);
  expect(Math.abs(brand - icon)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("studio-header-menu-button")).toBeHidden();

  // The panel says the same.
  expect(
    (await page.getByTestId("studio-connect-summary").innerText()).trim(),
  ).toBe("Your AI assistant");
  await expect(page.getByTestId("studio-connect-connected")).toContainText(
    "Connected: Claude",
  );
  await expect(page.getByTestId("studio-connect-manage")).toHaveAttribute(
    "href",
    `${HOST}/connect`,
  );
  await expect(page.getByTestId("studio-connect-link")).toBeHidden();
  await expect(page.getByTestId("studio-connect-local")).toBeHidden();
  await expect(page.getByTestId("studio-connect")).not.toContainText(
    /claude mcp add|skills add|\/mcp/,
  );
  const examples = page
    .getByTestId("studio-connect-examples")
    .locator("li")
    .locator("p");
  await expect(examples).toHaveText(EXAMPLES);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const copy = page.getByTestId("studio-connect-copy-example-1");
  await expect(copy).toHaveAccessibleName(`Copy: ${EXAMPLES[1]}`);
  await copy.click();
  await expect(copy).toHaveText(/Copied|Selected/);
  if ((await copy.textContent())?.trim() === "Copied") {
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      EXAMPLES[1],
    );
  }

  // The account menu.
  await person.click();
  await expect(person).toHaveAttribute("aria-expanded", "true");
  const menu = page.getByTestId("studio-header-account-menu");
  await expect(menu).toBeVisible();
  await expect(page.getByTestId("studio-header-menu-assistant")).toBeHidden();
  await expect(page.getByTestId("studio-header-menu-action")).toBeHidden();
  const account = page.getByTestId("studio-header-account-link-0");
  await expect(account).toHaveText("Account");
  await expect(account).toBeFocused();
  await expect(account).toHaveAttribute("href", `${HOST}/account`);
  const words = page.getByTestId("studio-header-menu-mode");
  await expect(words).toHaveAttribute("role", "switch");
  await expect(words).toHaveAttribute("aria-checked", "false");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "simple");
  await words.click();
  await expect(words).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "advanced");
  await words.click();
  await expect(page.locator("html")).toHaveAttribute("data-mode", "simple");
  const last = page.getByTestId("studio-header-account-last");
  await expect(last).toHaveText("Sign out");
  await expect(last).toHaveAttribute("href", `${HOST}/signout`);
  const inside = await menu.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth;
  });
  expect(inside).toBe(true);
  await page.keyboard.press("Escape");
  await expect(person).toHaveAttribute("aria-expanded", "false");
  await expect(person).toBeFocused();
});

test("none connected: the bar and the panel both offer to connect", async ({
  page,
}) => {
  answer = { status: 200, body: { connected: [] } };
  await open(page, 1440);
  const chip = page.getByTestId("studio-header-assistant");
  await expect(chip).toHaveText("Connect AI");
  await expect(chip).toHaveAccessibleName(
    "Connect AI: connect your AI assistant",
  );
  await expect(chip).toHaveAttribute("href", `${HOST}/connect`);
  await expect(page.getByTestId("studio-connect-none")).toBeVisible();
  const link = page.getByTestId("studio-connect-link");
  await expect(link).toHaveText("Connect your AI assistant");
  await expect(link).toHaveAttribute("href", `${HOST}/connect`);
  // The one primary action while nothing is selected.
  await expect(link).toHaveClass(/primary/);
  await expect(page.getByTestId("studio-connect-connected")).toBeHidden();
});

test("the host down: the studio says it could not check, never that nothing is connected", async ({
  page,
}) => {
  answer = {
    status: 503,
    body: { error: "Build service is down. Try again in a few minutes." },
  };
  await open(page, 1440);
  await expect(page.getByTestId("studio-header-assistant")).toHaveText(
    "AI assistant",
  );
  await expect(page.getByTestId("studio-connect-unknown")).toBeVisible();
  await expect(page.getByTestId("studio-connect-none")).toBeHidden();
  await expect(page.getByTestId("studio-connect-link")).toHaveText(
    "Check your AI assistant",
  );
});

test("on a phone the bar is the brand and the menu button; the menu holds the status, the account, the words switch and sign out", async ({
  page,
}) => {
  answer = {
    status: 200,
    body: { connected: [{ name: "Claude", since: "2026-12-13T10:00:00Z" }] },
  };
  for (const width of [360, 375, 639]) {
    await open(page, width);
    const button = page.getByTestId("studio-header-menu-button");
    await expect(button, `${width}`).toBeVisible();
    await expect(page.getByTestId("studio-header-assistant")).toBeHidden();
    await expect(page.getByTestId("studio-header-action")).toBeHidden();
    await expect(page.getByTestId("studio-header-account-button")).toBeHidden();
    await expect(page.getByTestId("studio-menubar")).toBeHidden();
    const [brand, menu] = await middles(page, [
      "studio-brand",
      "studio-header-menu-button",
    ]);
    expect(Math.abs(brand - menu)).toBeLessThanOrEqual(1);
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    const status = page.getByTestId("studio-header-menu-assistant");
    await expect(status).toBeVisible();
    await expect(status).toHaveText("AI connected");
    const publish = page.getByTestId("studio-header-menu-action");
    await expect(publish).toHaveText("Publish");
    await expect(publish).toHaveAttribute("href", `${HOST}/publish`);
    await expect(publish).toBeFocused();
    await expect(
      page.getByTestId("studio-header-account-link-0"),
    ).toBeVisible();
    await expect(page.getByTestId("studio-header-menu-mode")).toBeVisible();
    await expect(page.getByTestId("studio-header-account-last")).toBeVisible();
    const inside = await page
      .getByTestId("studio-header-account-menu")
      .evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth;
      });
    expect(inside).toBe(true);
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
  }
  // With room for the menus, the status and the icon, they are back (the
  // bar is measured: with the four menus that is from about 740 wide).
  await open(page, 1024);
  await expect(page.getByTestId("studio-header-account-button")).toBeVisible();
  await expect(page.getByTestId("studio-header-menu-button")).toBeHidden();
});

/** Every 40px from 360 to 1920, then the very wide screens (UI rule 3a). */
const SWEEP = [
  ...Array.from({ length: (1920 - 360) / 40 + 1 }, (_, i) => 360 + i * 40),
  639,
  641,
  2560,
  3840,
  5120,
  7680,
];

/** What breaks the bar's rules at this width: a second row, a page that scrolls sideways, something past the bar. */
const barProblems = (page: Page) =>
  page.evaluate(() => {
    const problems: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) {
      problems.push("the page scrolls sideways");
    }
    const bar = document
      .querySelector('[data-testid="studio-header"]')!
      .getBoundingClientRect();
    const shown = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="studio-header"] :is(a, button)',
      ),
    ].filter(
      (each) =>
        each.getClientRects().length > 0 &&
        !each.closest(":popover-open") &&
        !each.closest("[popover]:not(:popover-open)"),
    );
    const middle = bar.top + bar.height / 2;
    for (const each of shown) {
      const box = each.getBoundingClientRect();
      const name = each.dataset.testid ?? each.tagName;
      if (Math.abs(box.top + box.height / 2 - middle) > 1) {
        problems.push(`${name} is off the bar's center line`);
      }
      if (box.left < 0 || box.right > innerWidth) {
        problems.push(`${name} is past the window`);
      }
    }
    return problems;
  });

test("the bar is one row on one center line at every width, from 360 to 7680", async ({
  page,
}) => {
  test.setTimeout(120_000);
  answer = {
    status: 200,
    body: { connected: [{ name: "Claude", since: "2026-12-13T10:00:00Z" }] },
  };
  await open(page, 1440);
  for (const width of SWEEP) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(() => barProblems(page), { message: `${width}px wide` })
      .toEqual([]);
    // Under 640 always collapsed; from 1024 always room; between, as
    // measured (one row either way, checked above).
    if (width < 640 || width >= 1024) {
      await expect(
        page.getByTestId("studio-header-menu-button"),
        `${width}px wide: the menu button only under 640, never from 1024`,
      ).toBeVisible({ visible: width < 640 });
    }
  }
});

/** WCAG contrast of each element's text on the background drawn under it. */
const contrasts = (page: Page, ids: string[]) =>
  page.evaluate((ids) => {
    const rgb = (value: string): number[] =>
      (value.match(/[\d.]+/g) ?? []).map(Number);
    const luminance = ([r, g, b]: number[]): number => {
      const [lr, lg, lb] = [r, g, b].map((channel) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };
    const background = (element: Element): number[] => {
      for (let at: Element | null = element; at; at = at.parentElement) {
        const color = rgb(getComputedStyle(at).backgroundColor);
        if (color.length === 3 || (color.length === 4 && color[3] === 1)) {
          return color.slice(0, 3);
        }
      }
      return [255, 255, 255];
    };
    return ids.map((id) => {
      const element = document.querySelector(`[data-testid="${id}"]`)!;
      const parts = [
        element,
        ...element.querySelectorAll("span, p, a, strong"),
      ].filter(
        (each) =>
          each.getClientRects().length > 0 &&
          [...each.childNodes].some(
            (node) => node.nodeType === 3 && node.textContent!.trim(),
          ),
      );
      const ratios = parts.map((part) => {
        const [high, low] = [
          luminance(rgb(getComputedStyle(part).color)),
          luminance(background(part)),
        ].sort((a, b) => b - a);
        return (high + 0.05) / (low + 0.05);
      });
      return { id, least: Math.min(...ratios) };
    });
  }, ids);

for (const scheme of ["light", "dark"] as const) {
  test(`${scheme}: the status, the account menu and the panel's section are AA`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    answer = {
      status: 200,
      body: { connected: [{ name: "Claude", since: "2026-12-13T10:00:00Z" }] },
    };
    await open(page, 1440);
    await expect(page.getByTestId("studio-header-assistant")).toHaveText(
      "AI connected",
    );
    await page.getByTestId("studio-header-account-button").click();
    const found = await contrasts(page, [
      "studio-header-action",
      "studio-header-assistant",
      "studio-header-account-link-0",
      "studio-header-menu-mode",
      "studio-header-account-last",
      "studio-connect-connected",
      "studio-connect-example-0",
    ]);
    // And the phone's menu, with the status as its first row.
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 375, height: 800 });
    await page.getByTestId("studio-header-menu-button").click();
    await expect(
      page.getByTestId("studio-header-menu-assistant"),
    ).toBeVisible();
    found.push(
      ...(await contrasts(page, [
        "studio-header-menu-action",
        "studio-header-menu-assistant",
        "studio-header-account-link-0",
        "studio-header-menu-mode",
        "studio-header-account-last",
      ])),
    );
    for (const { id, least } of found) {
      expect(Number.isFinite(least), `${id} has text measured`).toBe(true);
      expect(least, `${id} in ${scheme}`).toBeGreaterThanOrEqual(4.5);
    }
  });
}
