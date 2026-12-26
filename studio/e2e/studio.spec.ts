import { SETTLE_MS } from "../app/src/lib/asked-once.ts";
import { expect, test, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PORT, PROJECT_PORT } from "../playwright.config.ts";
import { textHash } from "../src/source.ts";
import { choose, removeFrames, zoomOf } from "./menu.ts";

const PROJECT = process.env.STUDIO_E2E_PROJECT!;

interface Frame {
  id: string;
  page: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const frames = async (page: Page): Promise<Frame[]> =>
  (await (await page.request.get("/api/canvas")).json()).frames;

const frameOf = (page: Page, name: string) =>
  page.getByTestId("studio-frame").filter({
    has: page.getByTestId("studio-frame-title").filter({ hasText: name }),
  });

/** One tool call from an agent, through the MCP server as an editor runs it. */
async function mcpCall(name: string, args: object): Promise<string> {
  const server = spawn(
    process.execPath,
    [join(import.meta.dirname, "..", "src", "cli.ts"), "mcp", PROJECT],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  let written = "";
  server.stdout.on("data", (chunk: Buffer) => (written += chunk.toString()));
  server.stdin.end(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }) + "\n",
  );
  await new Promise((resolve) => server.once("exit", resolve));
  const reply = JSON.parse(written);
  expect(reply.result.isError).toBe(false);
  return reply.result.content[0].text;
}

// A test puts back what it changed as it ends. The next one begins once the
// dev server serves both pages as their files are: a click on a page drawn
// from the older text is refused ("changed since this was drawn").
test.beforeEach(async ({ page }) => {
  for (const [route, name] of [
    ["", "index.html"],
    ["about", "about.html"],
  ])
    await expect
      .poll(async () =>
        (await fetch(`http://localhost:${PROJECT_PORT}/${route}`)).text(),
      )
      .toContain(
        textHash(readFileSync(join(PROJECT, "src", "pages", name!), "utf8")),
      );
  await page.goto("/");
  await expect(page.getByTestId("studio-frame")).not.toHaveCount(0);
});

test("with no theme the header is Bascik Studio's: its logo, leading nowhere, and no links", async ({
  page,
}) => {
  await expect(page).toHaveTitle("Bascik Studio");
  const brand = page.getByTestId("studio-brand");
  await expect(brand).not.toHaveAttribute("href");
  await expect(page.getByTestId("studio-brand-logo")).toHaveAttribute(
    "alt",
    "Bascik Studio",
  );
  await expect(page.getByTestId("studio-brand-label")).toHaveText("Studio");
  await expect(
    page.getByTestId("studio-header-links").getByRole("link"),
  ).toHaveCount(0);
  await expect(page.getByTestId("studio-header-menu-button")).toBeHidden();
});

test("Simple words replace the developer's terms, and the choice is kept", async ({
  page,
}) => {
  const html = page.locator("html");
  // The frame's own page, found by its iframe, whose title is the file.
  const frame = page
    .getByTestId("studio-frame")
    .filter({ has: page.locator('iframe[title="index.html"]') });
  const title = frame.getByTestId("studio-frame-title");
  // No theme names a mode: the open studio speaks a developer's terms.
  await expect(html).toHaveAttribute("data-mode", "advanced");
  // With no account menu, Advanced mode is an item of View, checked.
  await page.getByTestId("studio-menu-view").click();
  await expect(
    page.getByTestId("studio-menu-item-advanced-mode"),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(title).toContainText("index.html");
  await page.getByTestId("studio-menu-edit").click();
  await expect(
    page.getByTestId("studio-menu-item-click-to-edit"),
  ).toContainText("Click to select");
  await page.keyboard.press("Escape");

  await choose(page, "view", "advanced-mode");
  await expect(html).toHaveAttribute("data-mode", "simple");
  await expect(title).toContainText("Home");
  await page.getByTestId("studio-menu-edit").click();
  await expect(
    page.getByTestId("studio-menu-item-click-to-edit"),
  ).toContainText("Click to edit");
  await page.keyboard.press("Escape");
  await frame.frameLocator("iframe").getByRole("heading", { level: 1 }).click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
    "Main heading",
  );
  // A file path is a developer's: not shown in simple words.
  await expect(page.getByTestId("studio-inspector-where")).toBeHidden();
  await expect(page.getByTestId("studio-inspector-view-source")).toBeHidden();

  await page.reload();
  await expect(html).toHaveAttribute("data-mode", "simple");
  await choose(page, "view", "advanced-mode");
  await expect(title).toContainText("index.html");
});

test("every page is a frame that shows the page itself", async ({ page }) => {
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
  await expect(
    frameOf(page, "index.html").frameLocator("iframe").getByRole("heading", {
      level: 1,
    }),
  ).toHaveText("Corner Bookshop");
  await expect(
    frameOf(page, "index.html").frameLocator("iframe").getByTestId("book-card"),
  ).toHaveCount(2);
  await expect(page.getByTestId("studio-canvas-status")).toBeEmpty();
});

test("the real sources stay unmarked and dev output alone loads Studio", async ({
  page,
}) => {
  const response = await page.request.get(`http://localhost:${PROJECT_PORT}/`);
  expect(response.headers()["x-frame-options"]).toBeUndefined();
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  const frame = frameOf(page, "index.html").frameLocator("iframe");
  const scripts = frame.locator("script[data-bascik-dev-script]");
  const attributesOf = (name: string) =>
    scripts.evaluateAll(
      (all, name) => all.map((each) => each.getAttribute(name)),
      name,
    );
  await expect
    .poll(() => attributesOf("src"))
    .toEqual([
      `http://localhost:${PORT}/typing-in-frame.js`,
      `http://localhost:${PORT}/in-frame.js`,
    ]);
  expect(await attributesOf("data-page")).toEqual([null, null]);
  expect(existsSync(join(PROJECT, ".bascik/studio/src"))).toBe(false);
  expect(existsSync(join(PROJECT, ".bascik/studio.config.mjs"))).toBe(false);
  // changed.json is there once an agent has changed a page (changes.spec.ts),
  // review/ once any change was checked (after-change.ts), and drafts.json
  // once a page was copied as a draft (compare.ts: which page each draft is
  // a copy of): none is a copy of the sources.
  expect(
    readdirSync(join(PROJECT, ".bascik/studio"))
      .filter(
        (name) =>
          name !== "changed.json" &&
          name !== "review" &&
          name !== "drafts.json",
      )
      .sort(),
  ).toEqual(["config.mjs", "selection.json", "server.json"]);
  const authored = readFileSync(join(PROJECT, "src/pages/index.html"), "utf8");
  expect(authored).not.toMatch(/data-bascik-(?:at|used-at)|in-frame\.js/);
  expect(
    readFileSync(join(PROJECT, ".bascik/studio/config.mjs"), "utf8"),
  ).not.toMatch(/directory:|importRoot:/);
});

test("dragging a title moves the frame, and the place is kept", async ({
  page,
}) => {
  const before = (await frames(page)).find((f) => f.page === "about.html")!;
  const title = frameOf(page, "about.html").getByTestId("studio-frame-title");
  const box = (await title.boundingBox())!;
  const scale = await zoomOf(page);
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 70, box.y + box.height / 2 + 120, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => (await frames(page)).find((f) => f.id === before.id))
    .not.toEqual(before);
  const after = (await frames(page)).find((f) => f.id === before.id)!;
  // 60 by 120 pixels on screen is that many divided by the zoom in the world.
  expect(Math.abs(after.x - before.x - 60 / scale)).toBeLessThan(2 / scale);
  expect(Math.abs(after.y - before.y - 120 / scale)).toBeLessThan(2 / scale);
  await page.reload();
  await expect(frameOf(page, "about.html")).toHaveCSS("left", `${after.x}px`);
});

test("the arrow keys move the frame that has the keyboard", async ({
  page,
}) => {
  const before = (await frames(page)).find((f) => f.page === "index.html")!;
  await frameOf(page, "index.html").getByTestId("studio-frame-title").focus();
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(async () => (await frames(page)).find((f) => f.id === before.id)!.y)
    .toBe(before.y + 10);
});

test("Copy page as draft copies the selected page to a draft with its own frame", async ({
  page,
}) => {
  await frameOf(page, "about.html").getByTestId("studio-frame-title").click();
  await page.getByTestId("studio-menu-site").click();
  await expect(page.getByTestId("studio-menu-item-copy-page")).toHaveText(
    /Copy about\.html as a draft/,
  );
  await choose(page, "site", "copy-page");
  const draft = frameOf(page, "drafts/about-1.html");
  await expect(draft).toHaveCount(1);
  await expect(
    draft.frameLocator("iframe").getByRole("heading", { level: 1 }),
  ).toHaveText(
    await frameOf(page, "about.html")
      .first()
      .frameLocator("iframe")
      .getByRole("heading", { level: 1 })
      .innerText(),
  );
  await mcpCall("delete_page", { page: "drafts/about-1.html" });
  await expect(draft).toHaveCount(0);
});

test("a draft is compared with its page, change by change, and used: the page gets it and the draft is gone", async ({
  page,
}) => {
  const about = join(PROJECT, "src", "pages", "about.html");
  const original = readFileSync(about, "utf8");
  try {
    // A page that is not a copy has nothing to compare: off, with why.
    await frameOf(page, "about.html").getByTestId("studio-frame-title").click();
    await page.getByTestId("studio-menu-site").click();
    await expect(
      page.getByTestId("studio-menu-item-compare-page"),
    ).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");

    await choose(page, "site", "copy-page");
    const draft = frameOf(page, "drafts/about-1.html");
    await expect(draft).toHaveCount(1);
    await draft.getByTestId("studio-frame-title").click();
    await choose(page, "site", "compare-page");
    await expect(page.getByTestId("studio-compare-summary")).toHaveText(
      "drafts/about-1.html is the same as about.html. Nothing to use yet.",
    );
    await expect(page.getByTestId("studio-compare-use")).toBeHidden();

    // An agent changes the draft: the list on show is read again.
    await mcpCall("edit_page", {
      page: "drafts/about-1.html",
      find: "<h1>About</h1>",
      replace: "<h1>About the shop</h1>\n      <p>Open every day.</p>",
    });
    await expect(page.getByTestId("studio-compare-summary")).toHaveText(
      "drafts/about-1.html against about.html: 2 differences.",
    );
    const changes = page.getByTestId("studio-compare-change");
    await expect(changes).toHaveText([
      'Changed: <h1> "About the shop"text: "About" is now "About the shop"',
      'Added: <p> "Open every day."',
    ]);
    // The changed blocks are outlined in the draft's frame, and only there.
    const outlined = (name: string) =>
      frameOf(page, name)
        .first()
        .frameLocator("iframe")
        .locator('[data-bascik-studio="compared"]:visible');
    await expect(outlined("drafts/about-1.html")).toHaveCount(2);
    await expect(outlined("about.html")).toHaveCount(0);
    // A change selects its block in the draft's frame.
    await changes.nth(1).click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<p>",
    );
    await expect(page.getByTestId("studio-inspector-text")).toHaveValue(
      "Open every day.",
    );

    // Hidden, the outlines go; shown again, they are back.
    await page.getByTestId("studio-compare-hide").click();
    await expect(outlined("drafts/about-1.html")).toHaveCount(0);
    await draft.getByTestId("studio-frame-title").click();
    await choose(page, "site", "compare-page");
    await expect(outlined("drafts/about-1.html")).toHaveCount(2);

    await page.getByTestId("studio-compare-use").click();
    await expect(draft).toHaveCount(0);
    await expect(page.getByTestId("studio-compare")).toBeHidden();
    await expect
      .poll(() => readFileSync(about, "utf8"))
      .toContain("<h1>About the shop</h1>");
    expect(
      existsSync(join(PROJECT, "src", "pages", "drafts", "about-1.html")),
    ).toBe(false);
    await expect(
      frameOf(page, "about.html")
        .first()
        .frameLocator("iframe")
        .getByRole("heading", { level: 1 }),
    ).toHaveText("About the shop");
  } finally {
    await mcpCall("delete_page", { page: "drafts/about-1.html" }).catch(
      () => undefined,
    );
    writeFileSync(about, original);
  }
});

test("View as phone gives every page a phone frame and shows only those; all sizes shows every frame; a frame is resized and removed", async ({
  page,
}) => {
  // All sizes is where the studio starts: every frame shows.
  await page.getByTestId("studio-menu-view").click();
  await expect(page.getByTestId("studio-menu-item-view-all")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  try {
    await choose(page, "view", "view-phone");
    // The full title is the title's accessible name; its text drops the
    // size when the frame is drawn too narrow for it.
    const phone = page.getByTestId("studio-frame").filter({
      has: page.getByRole("button", { name: "index.html · 375 × 812" }),
    });
    await expect(phone).toHaveCount(1);
    await expect(page.getByTestId("studio-frame")).toHaveCount(4);
    await expect(
      page.getByTestId("studio-frame").filter({ visible: true }),
    ).toHaveCount(2);
    await expect(
      phone.frameLocator("iframe").getByRole("heading", { level: 1 }),
    ).toHaveText("Corner Bookshop");
    await page.getByTestId("studio-menu-view").click();
    await expect(
      page.getByTestId("studio-menu-item-view-phone"),
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("studio-menu-item-view-all")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await page.keyboard.press("Escape");
    // Kept in the browser: a reload shows the phone frames still.
    await page.reload();
    await expect(
      page.getByTestId("studio-frame").filter({ visible: true }),
    ).toHaveCount(2);
    await expect(phone).toBeVisible();

    await phone.getByTestId("studio-frame-title").click();
    const grip = (await phone.getByTestId("studio-frame-grip").boundingBox())!;
    await page.mouse.move(grip.x + 4, grip.y + 4);
    await page.mouse.down();
    await page.mouse.move(grip.x + 44, grip.y + 4, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(async () =>
        (await frames(page)).filter((f) => f.width > 375 && f.width < 480),
      )
      .toHaveLength(1);

    await choose(page, "view", "remove-frame");
    await expect(page.getByTestId("studio-frame")).toHaveCount(3);
  } finally {
    await removeFrames(
      page,
      (await frames(page)).filter((f) => f.width < 1024).map((f) => f.id),
    );
    await page.evaluate(() =>
      localStorage.setItem("bascik-studio-view-size", "all"),
    );
  }
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
});

test("a page's only frame cannot be removed, and the canvas says why", async ({
  page,
}) => {
  await frameOf(page, "about.html").getByTestId("studio-frame-title").click();
  await choose(page, "view", "remove-frame");
  await expect(page.getByTestId("studio-canvas-status")).toContainText(
    "only frame of about.html",
  );
  await expect(page.getByTestId("studio-frame")).toHaveCount(2);
});

test("View source opens the file beside the canvas; Ctrl or Cmd+S saves it, and a file changed meanwhile is not overwritten", async ({
  page,
}) => {
  const file = join(PROJECT, "src", "pages", "about.html");
  const original = readFileSync(file, "utf8");
  const heading = frameOf(page, "about.html")
    .frameLocator("iframe")
    .getByRole("heading", { level: 1 });
  try {
    await heading.click();
    await expect(page.getByTestId("studio-inspector-heading")).toHaveText(
      "<h1>",
    );
    await page.getByTestId("studio-inspector-view-source").click();
    // A side panel, not a dialog over the canvas: the canvas stays usable.
    const editor = page.getByTestId("studio-source");
    await expect(editor).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("studio-source-file")).toContainText(
      "src/pages/about.html",
    );
    const code = page.getByTestId("studio-source-text");
    await expect(code).toHaveValue(original);
    // Nothing is written until it is saved.
    await code.fill(original.replace("<h1>About</h1>", "<h1>About us</h1>"));
    await expect(page.getByTestId("studio-source-unsaved")).toBeVisible();
    expect(readFileSync(file, "utf8")).toBe(original);

    await code.press("ControlOrMeta+s");
    await expect(page.getByTestId("studio-source-note")).toHaveText(
      "Saved src/pages/about.html.",
    );
    await expect(page.getByTestId("studio-source-unsaved")).toBeHidden();
    expect(readFileSync(file, "utf8")).toContain("<h1>About us</h1>");
    await expect(heading).toHaveText("About us");

    // Someone else writes the file while it is open: a save is refused
    // and their change stays.
    const theirs = readFileSync(file, "utf8").replace(
      "<h1>About us</h1>",
      "<h1>About the shop</h1>",
    );
    writeFileSync(file, theirs);
    await code.fill(
      (await code.inputValue()).replace("About us", "About our shop"),
    );
    await page.getByTestId("studio-source-save").click();
    await expect(page.getByTestId("studio-source-note")).toContainText(
      "changed since you opened it",
    );
    expect(readFileSync(file, "utf8")).toBe(theirs);

    // Closing with unsaved changes asks once, then drops them.
    await page.getByTestId("studio-source-close").click();
    await expect(page.getByTestId("studio-source-close")).toHaveText(
      "Close without saving",
    );
    // A double click is not the answer (app/src/lib/asked-once.ts).
    await page.getByTestId("studio-source-close").click({ clickCount: 2 });
    await expect(editor).toBeVisible();
    await page.waitForTimeout(SETTLE_MS);
    await page.getByTestId("studio-source-close").click();
    await expect(editor).toBeHidden();
    expect(readFileSync(file, "utf8")).toBe(theirs);
  } finally {
    writeFileSync(file, original);
  }
});

test("Ctrl or Cmd+S pressed in a frame's page saves the open file, never the browser's page", async ({
  page,
}) => {
  const file = join(PROJECT, "src", "pages", "about.html");
  const original = readFileSync(file, "utf8");
  const about = frameOf(page, "about.html").frameLocator("iframe");
  try {
    // The test before this one put the file back: a click on the page it had
    // before is refused, and made again.
    const viewSource = page.getByTestId("studio-inspector-view-source");
    await expect(async () => {
      await about.getByRole("heading", { level: 1 }).click();
      await expect(viewSource).toBeVisible({ timeout: 2000 });
    }).toPass();
    await viewSource.click();
    const code = page.getByTestId("studio-source-text");
    await expect(code).toHaveValue(original);
    await code.fill(original.replace("<h1>About</h1>", "<h1>About us</h1>"));
    // The keyboard goes to the frame's page, as when the person clicks it.
    await about.locator("body").press("ControlOrMeta+s");
    await expect(page.getByTestId("studio-source-note")).toHaveText(
      "Saved src/pages/about.html.",
    );
    expect(readFileSync(file, "utf8")).toContain("<h1>About us</h1>");
  } finally {
    writeFileSync(file, original);
  }
});

test("a page an agent writes over MCP appears as a frame, with no reload", async ({
  page,
}) => {
  expect(
    await mcpCall("write_page", {
      page: "events.html",
      html: '<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Events</title></head><body><main><h1>Readings this month</h1><book-card data-bascik-prop-title="Shipping Small Changes" data-bascik-prop-author="Sam Rivera" /></main></body></html>',
    }),
  ).toMatch(/^Created events\.html, served at \/events, in frame f\d+\./);
  const frame = frameOf(page, "events.html");
  await expect(frame).toHaveCount(1);
  // The agent can ask for the page as built: the component is expanded,
  // and the studio's own marks are not in it.
  await expect
    .poll(async () =>
      JSON.parse(await mcpCall("render_page", { page: "events.html" })),
    )
    .toMatchObject({
      status: 200,
      html: expect.stringMatching(
        /<h1>Readings this month<\/h1>[\s\S]*data-testid="book-card"[\s\S]*Shipping Small Changes/,
      ),
    });
  expect(await mcpCall("render_page", { page: "events.html" })).not.toContain(
    "data-bascik-at",
  );
  expect(await mcpCall("render_page", { page: "events.html" })).not.toContain(
    "data-bascik-used-at",
  );
  await expect(
    frame.frameLocator("iframe").getByRole("heading", { level: 1 }),
  ).toHaveText("Readings this month");
  await expect(
    frame.frameLocator("iframe").getByTestId("book-card"),
  ).toHaveCount(1);

  await mcpCall("edit_page", {
    page: "events.html",
    find: "Readings this month",
    replace: "Readings in January",
  });
  await expect(
    frame.frameLocator("iframe").getByRole("heading", { level: 1 }),
  ).toHaveText("Readings in January");

  await mcpCall("delete_page", { page: "events.html" });
  await expect(frame).toHaveCount(0);
});

test("a change sent by another site's page is refused", async ({ page }) => {
  const before = await frames(page);
  const response = await page.request.post("/api/frame", {
    headers: { "sec-fetch-site": "cross-site", origin: "https://example.com" },
    data: { id: before[0]!.id, x: 9999 },
  });
  expect(response.status()).toBe(403);
  const written = await page.request.put("/api/page", {
    headers: { origin: `http://localhost:${PROJECT_PORT}` },
    data: { page: "index.html" },
  });
  expect(written.status()).toBe(403);
  expect(await frames(page)).toEqual(before);
});

test("the canvas says how to connect an agent, with a command that works, folded to one line once hidden", async ({
  page,
}) => {
  const help = page.getByTestId("studio-connect");
  await expect(help).toBeVisible();
  const command = await page.getByTestId("studio-connect-command").innerText();
  expect(command).toContain(" mcp ");
  expect(command).toContain(realpathSync(PROJECT));
  await expect(page.getByTestId("studio-connect-claude")).toHaveText(
    `claude mcp add bascik-studio -- ${command}`,
  );
  // The only commands are the two that connect an agent.
  await expect(page.getByTestId("studio-connect")).not.toContainText(
    "skills add",
  );
  // The command, run as an agent's client runs it, is the studio's MCP server.
  const server = spawn("sh", ["-c", command], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  let written = "";
  server.stdout.on("data", (chunk: Buffer) => (written += chunk.toString()));
  server.stdin.end(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n",
  );
  await new Promise((resolve) => server.once("exit", resolve));
  expect(
    JSON.parse(written).result.tools.map((tool: { name: string }) => tool.name),
  ).toContain("get_selection");

  // Folding it by its line, "Connect your agent", is remembered: it stays
  // folded after a reload; the line opens it again. No Hide button stands
  // alone under it.
  await expect(page.getByTestId("studio-connect-dismiss")).toHaveCount(0);
  await page.getByTestId("studio-connect-summary").click();
  await expect(page.getByTestId("studio-connect-claude")).toBeHidden();
  await expect(help).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("studio-frame")).not.toHaveCount(0);
  await expect(page.getByTestId("studio-connect-summary")).toHaveText(
    "Connect your agent",
    { useInnerText: true },
  );
  await expect(page.getByTestId("studio-connect-claude")).toBeHidden();
  await page.getByTestId("studio-connect-summary").click();
  await expect(page.getByTestId("studio-connect-claude")).toBeVisible();
});
