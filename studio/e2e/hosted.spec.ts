import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existingCanvas, PORT } from "../playwright.config.ts";

// The studio hosted the way a developer would: behind a reverse proxy at
// public names (studio.example.test, f<N>.frames.example.test, all mapped to
// this computer for the browser), with the documented bearer-token auth
// hook (hosting/auth-token.ts), the save-log hook (hosting/save-log.ts) and
// MCP over HTTP. Its own copy of the fixture, on its own ports.

const HERE = import.meta.dirname;
const STUDIO_PORT = PORT + 10;
const FRAMES_PORT = PORT + 11;
const PROXY_PORT = PORT + 12;
const STUDIO = `http://studio.example.test:${PROXY_PORT}`;
const FRAMES = `http://f{n}.frames.example.test:${PROXY_PORT}`;
const TOKEN = "e2e-token-made-up-for-this-test";

let base = "";
let project = "";
let log = "";
let studio: ChildProcess | undefined;
let proxy: Server | undefined;

test.use({
  launchOptions: {
    args: ["--host-resolver-rules=MAP *.example.test 127.0.0.1"],
    ...(process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : {}),
  },
});

/**
 * The reverse proxy: every name to this proxy's port, passed on by name to
 * the studio's port or the frames' port, with X-Forwarded-Host and its own
 * Host (as nginx does with `proxy_set_header X-Forwarded-Host $host`).
 */
function startProxy(): Promise<Server> {
  const server = createServer((request, response) => {
    const host = request.headers.host ?? "";
    const port = host.startsWith("studio.") ? STUDIO_PORT : FRAMES_PORT;
    const upstream = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: request.method,
        path: request.url,
        headers: {
          ...request.headers,
          host: `127.0.0.1:${port}`,
          "x-forwarded-host": host,
          "x-forwarded-proto": "http",
        },
      },
      (answer: IncomingMessage) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        response.flushHeaders();
        answer.pipe(response);
      },
    );
    upstream.on("error", () => response.destroy());
    response.on("close", () => upstream.destroy());
    request.pipe(upstream);
  });
  return new Promise((done) =>
    server.listen(PROXY_PORT, "127.0.0.1", () => done(server)),
  );
}

/** One HTTP request to the proxy, for a name, as an agent's client sends it. */
function send(
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  return new Promise((done, failed) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port: PROXY_PORT,
        method: options.method ?? "GET",
        path,
        headers: {
          host: `studio.example.test:${PROXY_PORT}`,
          ...options.headers,
        },
      },
      (response) => {
        let body = "";
        response.on("data", (chunk: Buffer) => (body += chunk.toString()));
        response.on("end", () =>
          done({
            status: response.statusCode ?? 0,
            headers: response.headers as Record<string, string>,
            body,
          }),
        );
      },
    );
    request.on("error", failed);
    request.end(options.body);
  });
}

let ids = 0;
/** An MCP message over HTTP, with the token unless `token` is null. */
const mcp = (method: string, params: object, token: string | null = TOKEN) =>
  send("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++ids, method, params }),
  });

test.beforeAll(async () => {
  test.setTimeout(60_000);
  base = mkdtempSync(join(tmpdir(), "bascik-studio-hosted-"));
  for (const folder of ["fixture", "shared-components"]) {
    cpSync(join(HERE, folder), join(base, folder), { recursive: true });
  }
  project = join(base, "fixture");
  existingCanvas(project);
  log = join(base, "saves.jsonl");
  // The host's own look (--theme): a made-up brand, where its logo leads,
  // and its links in the header.
  const theme = join(base, "theme");
  mkdirSync(theme);
  writeFileSync(
    join(theme, "theme.json"),
    JSON.stringify({
      name: "Acme Sites",
      label: "Acme Sites",
      home: "https://acme.example.test/",
      links: [
        { label: "Account", href: "/account" },
        { label: "Sign out", href: "/signout" },
      ],
    }),
  );
  writeFileSync(
    join(theme, "theme.css"),
    ":root { --accent: light-dark(#7a1f5c, #e07ab8); }",
  );
  writeFileSync(
    join(theme, "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#7a1f5c"/></svg>',
  );
  proxy = await startProxy();
  studio = spawn(
    process.execPath,
    [
      join(HERE, "..", "src", "cli.ts"),
      project,
      "--port",
      String(STUDIO_PORT),
      "--project-port",
      String(FRAMES_PORT),
      "--public-url",
      STUDIO,
      "--frame-origin",
      FRAMES,
      "--trust-proxy",
      "--auth",
      join(HERE, "..", "hosting", "auth-token.ts"),
      "--save-hook",
      join(HERE, "..", "hosting", "save-log.ts"),
      "--mcp-http",
      "--theme",
      join(base, "theme"),
    ],
    {
      env: { ...process.env, STUDIO_TOKEN: TOKEN, STUDIO_SAVE_LOG: log },
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  await expect
    .poll(
      async () =>
        (
          await send("/api/canvas", {
            headers: { authorization: `Bearer ${TOKEN}` },
          }).catch(() => ({ status: 0 }))
        ).status,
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
  await new Promise((done) => (proxy ? proxy.close(done) : done(null)));
  proxy?.closeAllConnections();
  if (base) rmSync(base, { recursive: true, force: true });
});

const signIn = async (page: Page) => {
  await page.context().addCookies([
    {
      name: "studio_token",
      value: TOKEN,
      domain: ".example.test",
      path: "/",
    },
  ]);
};

test("through a reverse proxy at a public name: the canvas works, frames are isolated on their own origins, and live reload works", async ({
  page,
}) => {
  // Without the cookie, the auth hook says no, to the page and its frames.
  const refused = await page.goto(`${STUDIO}/`);
  expect(refused?.status()).toBe(401);
  expect(await refused?.text()).toContain(
    "Send Authorization: Bearer <token>, or the studio_token cookie.",
  );

  await signIn(page);
  await page.goto(`${STUDIO}/`);
  const frames = page.getByTestId("studio-frame");
  await expect(frames).toHaveCount(2);
  const about = frames.filter({ hasText: "about.html" });
  const heading = about
    .frameLocator("iframe")
    .getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("About");
  const src = await about.locator("iframe").getAttribute("src");
  expect(new URL(src!).hostname).toMatch(/^f\d+\.frames\.example\.test$/);

  // The help gives the MCP over HTTP address, at the public name.
  await expect(page.getByTestId("studio-connect-claude")).toHaveText(
    `claude mcp add --transport http bascik-studio ${STUDIO}/mcp`,
  );

  // The in-frame script reaches the studio across origins: a click selects.
  await heading.click();
  await expect(page.getByTestId("studio-inspector-heading")).toHaveText("<h1>");

  // Isolation: a frame's page cannot use the studio's write API.
  const child = page
    .frames()
    .find((each) => each.url().includes(".frames.example.test"));
  expect(child, "a frame on its own origin").toBeTruthy();
  const status = await child!.evaluate(async (url) => {
    try {
      const response = await fetch(`${url}/api/frame`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ page: "index.html" }),
      });
      return response.status;
    } catch {
      return "blocked";
    }
  }, STUDIO);
  expect(status === 403 || status === "blocked").toBe(true);
  const canvas = await send("/api/canvas", {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  expect(JSON.parse(canvas.body).frames).toHaveLength(2);
  expect(JSON.parse(canvas.body).frameOrigin).toBe(FRAMES);

  // Live reload: a save on disk reaches the frame through both proxies.
  const file = join(project, "src", "pages", "about.html");
  const before = readFileSync(file, "utf8");
  try {
    writeFileSync(file, before.replace("<h1>About</h1>", "<h1>About us</h1>"));
    await expect(heading).toHaveText("About us", { timeout: 15_000 });
  } finally {
    writeFileSync(file, before);
  }
  await expect(heading).toHaveText("About", { timeout: 15_000 });
});

test("the host's theme: its brand and its links in the header, which fold into a menu on a phone", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`${STUDIO}/`);
  await expect(page).toHaveTitle("Acme Sites");
  const brand = page.getByTestId("studio-brand");
  await expect(brand).toHaveAttribute("href", "https://acme.example.test/");
  await expect(brand).toHaveAccessibleName("Acme Sites, home");
  await expect(page.getByTestId("studio-brand-logo")).toHaveAttribute(
    "src",
    "/api/theme/logo.svg",
  );
  await expect(page.getByTestId("studio-brand-label")).toHaveText("Acme Sites");
  // The theme's stylesheet comes after the studio's: its accent wins.
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--accent")
        .trim(),
    ),
  ).toContain("#7a1f5c");
  const links = page.getByTestId("studio-header-links").getByRole("link");
  await expect(links).toHaveText(["Account", "Sign out"]);
  await expect(links.nth(1)).toHaveAttribute("href", "/signout");
  const menu = page.getByTestId("studio-header-menu-button");
  await expect(menu).toBeHidden();

  // A phone: a menu button, on the same row, and the menus and the links
  // in its sheet.
  await page.setViewportSize({ width: 300, height: 700 });
  await expect(menu).toBeVisible();
  const row = async () =>
    page.evaluate(() =>
      [
        '[data-testid="studio-brand"]',
        '[data-testid="studio-header-menu-button"]',
      ].map((selector) => {
        const box = document.querySelector(selector)!.getBoundingClientRect();
        return Math.round(box.top + box.height / 2);
      }),
    );
  const [brandMiddle, menuMiddle] = await row();
  expect(Math.abs(brandMiddle! - menuMiddle!)).toBeLessThanOrEqual(1);
  await expect(links.first()).toBeHidden();
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  // The sheet: the menus first (focus on the first, Edit), then the links.
  await expect(page.getByTestId("studio-menu-sheet-edit-name")).toBeFocused();
  const rows = page.getByTestId("studio-header-menu-links").getByRole("link");
  await expect(rows).toHaveText(["Account", "Sign out"]);
  await expect(rows.nth(1)).toHaveAttribute("href", "/signout");
  const inside = await page
    .getByTestId("studio-header-account-menu")
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth;
    });
  expect(inside).toBe(true);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();
});

test("MCP over HTTP with the bearer-token hook: refused without it, the tools and review_page's images with it", async () => {
  test.setTimeout(120_000);
  const without = await mcp(
    "initialize",
    { protocolVersion: "2025-06-18" },
    null,
  );
  expect(without.status).toBe(401);
  expect(JSON.parse(without.body).error).toBe(
    "Send Authorization: Bearer <token>, or the studio_token cookie.",
  );
  const wrong = await mcp("tools/list", {}, "not-the-token");
  expect(wrong.status).toBe(401);

  const init = await mcp("initialize", { protocolVersion: "2025-06-18" });
  expect(init.status).toBe(200);
  const result = JSON.parse(init.body).result;
  expect(result.serverInfo.name).toBe("bascik-studio");
  expect(result.instructions).toContain("review_page");
  const list = JSON.parse((await mcp("tools/list", {})).body).result.tools;
  expect(list.length).toBeGreaterThanOrEqual(24);

  const review = await mcp("tools/call", {
    name: "review_page",
    arguments: { page: "index.html", images: "small" },
  });
  expect(review.status).toBe(200);
  const content = JSON.parse(review.body).result.content as {
    type: string;
    mimeType?: string;
  }[];
  expect(JSON.parse(review.body).result.isError).toBe(false);
  expect(content[0].type).toBe("text");
  expect(
    content.filter((each) => each.type === "image").length,
  ).toBeGreaterThan(0);
  expect(content.find((each) => each.type === "image")?.mimeType).toBe(
    "image/jpeg",
  );
});

test("the save hook is called once per write, with before, after, the tool and the user", async ({
  page,
}) => {
  if (existsSync(log)) rmSync(log);
  const file = join(project, "src", "pages", "about.html");
  const before = readFileSync(file, "utf8");
  const after = before.replace("<h1>About</h1>", "<h1>About the shop</h1>");
  const edit = await mcp("tools/call", {
    name: "edit_page",
    arguments: {
      page: "about.html",
      find: "<h1>About</h1>",
      replace: "<h1>About the shop</h1>",
    },
  });
  try {
    expect(JSON.parse(edit.body).result.isError).toBe(false);
    expect(JSON.parse(edit.body).result.content[0].text).not.toContain(
      "Warning",
    );
    const lines = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      file: "src/pages/about.html",
      before,
      after,
      tool: "edit_page",
      user: "token",
    });

    // A change from the canvas, through the studio's API: one call, its
    // route as the tool.
    await signIn(page);
    await page.goto(`${STUDIO}/`);
    await expect(page.getByTestId("studio-frame")).toHaveCount(2);
    const moved = await page.evaluate(async () => {
      const canvas = await (await fetch("/api/canvas")).json();
      const frame = canvas.frames[0];
      const response = await fetch("/api/frame", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: frame.id, x: frame.x + 10 }),
      });
      return response.status;
    });
    expect(moved).toBe(200);
    const all = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({
      file: "studio.json",
      tool: "POST /api/frame",
      user: "token",
    });
    expect(JSON.parse(all[1].after).frames).toHaveLength(2);
  } finally {
    writeFileSync(file, before);
  }
});
