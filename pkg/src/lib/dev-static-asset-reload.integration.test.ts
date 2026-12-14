/**
 * A page that loads while the dev server takes in a changed static stylesheet
 * must end up with the new CSS: either it is served the new bytes, or it
 * reloads afterwards.
 *
 * The race: the watcher copies `src/pages/css/styles.css` to the output
 * folder and then sends `reload` to every connected tab. A page whose
 * stylesheet request was answered before the copy landed, but whose
 * live-reload connection opened after the reload went out, heard nothing and
 * kept the old CSS until the next change. A tool that rewrites a stylesheet
 * on every keystroke, while pages reload, hits this window often.
 *
 * Real `bascik` dev server child process, real chokidar, real Chromium.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "@playwright/test";

const PKG_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../index.ts",
);

// Its own port range: no other test uses 24400-24439.
const PORT = 24400 + (process.pid % 40);
const BASE = `http://localhost:${PORT}`;

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Stylesheet reload</title>
    <link rel="stylesheet" href="/css/styles.css" />
  </head>
  <body>
    <h1 data-testid="title">Stylesheet reload</h1>
  </body>
</html>
`;

/** One distinct color per edit, so a page can say which edit it shows. */
const colorFor = (n: number): string =>
  `rgb(${n % 256}, ${Math.floor(n / 256)}, 7)`;
const stylesheetFor = (n: number): string => `h1 { color: ${colorFor(n)}; }\n`;

let root: string;
let stylesheetPath: string;
let child: ChildProcess | undefined;
let browser: Browser | undefined;
let output = "";

const waitForOutput = (pattern: RegExp, timeoutMs = 30_000): Promise<void> =>
  new Promise((resolvePromise, rejectPromise) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (pattern.test(output)) {
        clearInterval(timer);
        resolvePromise();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        rejectPromise(new Error(`${pattern} not seen. Output:\n${output}`));
      }
    }, 20);
  });

/**
 * An SSE subscriber with no page of its own: it hears every reload. Resolves
 * `nextReload()` with the next reload after the call.
 */
const subscribe = async (): Promise<{
  nextReload: () => Promise<void>;
  close: () => void;
}> => {
  const abort = new AbortController();
  const response = await fetch(`${BASE}/bascik-live-reload`, {
    signal: abort.signal,
  });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let waiters: Array<() => void> = [];
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        if (/^data: reload/m.test(decoder.decode(value, { stream: true }))) {
          const ready = waiters;
          waiters = [];
          for (const wake of ready) wake();
        }
      }
    } catch {
      // Aborted at close.
    }
  })();
  return {
    nextReload: () =>
      new Promise<void>((resolvePromise) => waiters.push(resolvePromise)),
    close: () => abort.abort(),
  };
};

const titleColor = (page: Page): Promise<string> =>
  // A string, because this package is type-checked without the DOM library.
  page
    .evaluate<string>(
      `getComputedStyle(document.querySelector('[data-testid="title"]')).color`,
    )
    .catch(() => "");

/** The color the page settles on, given up to `timeoutMs` to reach `want`. */
const settledColor = async (
  page: Page,
  want: string,
  timeoutMs: number,
): Promise<string> => {
  const deadline = Date.now() + timeoutMs;
  let seen = await titleColor(page);
  while (seen !== want && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
    seen = await titleColor(page);
  }
  return seen;
};

let edit = 1;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bascik-static-css-reload-"));
  stylesheetPath = join(root, "src/pages/css/styles.css");
  await mkdir(dirname(stylesheetPath), { recursive: true });
  await writeFile(join(root, "bascik.config.ts"), "export default {};\n");
  await writeFile(join(root, "src/pages/index.html"), PAGE);
  await writeFile(stylesheetPath, stylesheetFor(edit));
  child = spawn(process.execPath, [PKG_ENTRY], {
    cwd: root,
    env: {
      ...process.env,
      BASCIK_SERVER_PORT: String(PORT),
      BASCIK_BUILD: "0",
      BASCIK_SERVER: "0",
      VITEST: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (d: Buffer) => (output += d.toString()));
  child.stderr?.on("data", (d: Buffer) => (output += d.toString()));
  await waitForOutput(/Server running at/);
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  if (child && child.exitCode === null) {
    const exited = new Promise<void>((r) => child!.once("exit", () => r()));
    child.kill("SIGTERM");
    const killTimer = setTimeout(() => child?.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(killTimer);
  }
  await rm(root, { recursive: true, force: true });
}, 30_000);

describe("dev server: a page loading while a static stylesheet changes", () => {
  it("a page whose live-reload connection opens after the stylesheet's reload went out reloads into the new CSS", async () => {
    const page = await browser!.newPage();
    try {
      let release!: () => void;
      const released = new Promise<void>((r) => (release = r));
      let held = false;
      await page.route("**/bascik-live-reload*", async (route) => {
        if (!held) {
          held = true;
          await released;
        }
        await route.continue();
      });
      await page.goto(`${BASE}/`);
      expect(await titleColor(page)).toBe(colorFor(edit));

      const subscriber = await subscribe();
      try {
        const reloaded = subscriber.nextReload();
        edit++;
        await writeFile(stylesheetPath, stylesheetFor(edit));
        // The copy has landed and its reload has gone out, before the page
        // has a connection to hear it.
        await reloaded;
      } finally {
        subscriber.close();
      }
      expect(await titleColor(page)).toBe(colorFor(edit - 1));
      release();
      expect(await settledColor(page, colorFor(edit), 5000)).toBe(
        colorFor(edit),
      );
    } finally {
      await page.close();
    }
  }, 30_000);

  it("a page opened after the stylesheet change loads once and does not reload again", async () => {
    const subscriber = await subscribe();
    try {
      const reloaded = subscriber.nextReload();
      edit++;
      await writeFile(stylesheetPath, stylesheetFor(edit));
      await reloaded;
    } finally {
      subscriber.close();
    }
    const page = await browser!.newPage();
    try {
      let loads = 0;
      page.on("load", () => loads++);
      await page.goto(`${BASE}/`);
      // Long enough for the connection, its messages and any reload.
      await page.waitForTimeout(1500);
      expect(await titleColor(page)).toBe(colorFor(edit));
      expect(loads).toBe(1);
    } finally {
      await page.close();
    }
  }, 30_000);

  it("pages opened at offsets across the copy-and-reload window all end with the new CSS", async () => {
    // The watcher reports a change once the file has been stable 100 ms
    // (polled every 20 ms), then copies it and sends the reload: sweep page
    // loads from the write to well past that window. Each page opens its
    // live-reload connection 150 ms after its stylesheet, as a page with more
    // to load (or a frame among several) does.
    const offsetsMs = Array.from({ length: 40 }, (_, i) => i * 8);
    const connectDelayMs = 150;
    const stale: string[] = [];
    for (const offset of offsetsMs) {
      // A fresh page each time, as a frame that loads during the edit.
      const page = await browser!.newPage();
      await page.route("**/bascik-live-reload*", async (route) => {
        await new Promise((r) => setTimeout(r, connectDelayMs));
        await route.continue().catch(() => {});
      });
      const subscriber = await subscribe();
      try {
        const reloaded = subscriber.nextReload();
        edit++;
        const want = colorFor(edit);
        await writeFile(stylesheetPath, stylesheetFor(edit));
        await new Promise((r) => setTimeout(r, offset));
        // The live reload may replace this navigation while it loads; the
        // page is judged by where it settles, not by this navigation.
        await page.goto(`${BASE}/`).catch((error: Error) => {
          if (!/interrupted by another navigation/.test(error.message))
            throw error;
        });
        await reloaded;
        const seen = await settledColor(page, want, 2000);
        if (seen !== want)
          stale.push(`offset ${offset} ms: ${seen}, want ${want}`);
      } finally {
        subscriber.close();
        await page.close();
      }
    }
    console.log(
      `[static-css-reload] stale after settling: ${stale.length} of ${offsetsMs.length}`,
    );
    expect(stale).toEqual([]);
  }, 180_000);
});
