/**
 * The person's side of a trial: the studio window as they would have it
 * open beside their agent (one tab 1440 wide, one 720 wide, kept open for
 * the whole trial, so the view stays where they left it), clicks they make
 * in it, and the browser measurements a trial needs (reference screenshots,
 * a page's outline, a pixel comparison). Uses the studio's own Chromium
 * (`src/review/browser.ts`).
 */
import { readFileSync } from "node:fs";
import type { Browser, Page } from "playwright-core";
import { launchChromium } from "../src/review/browser.ts";
import { linesOf } from "../src/review/rules.ts";

export interface Watcher {
  browser: Browser;
  tabs: { width: number; page: Page }[];
}

export const WINDOW_WIDTHS = [1440, 720] as const;
const WINDOW_HEIGHT = 900;
/** The canvas reads the project every 1.5 s, and a new frame loads after that. */
const SETTLE_MS = 3500;

export async function openWatcher(studioUrl: string): Promise<Watcher> {
  const browser = await launchChromium();
  const tabs = [];
  for (const width of WINDOW_WIDTHS) {
    const page = await browser.newPage({
      viewport: { width, height: WINDOW_HEIGHT },
      deviceScaleFactor: 1,
      colorScheme: "light",
    });
    await page.goto(studioUrl, { waitUntil: "load" });
    await page.getByTestId("studio-frame").first().waitFor({ timeout: 30_000 });
    tabs.push({ width, page });
  }
  return { browser, tabs };
}

/** What one studio window showed after a turn. */
export interface WindowState {
  width: number;
  frames: number;
  /**
   * Frames whose page drew nothing: no document, or a body with no element
   * in it (the blank frame of NEXT.md finding 1).
   */
  blank: number;
  /**
   * Whether at least half of one of the focus page's frames is inside the
   * canvas (in a narrow window the canvas fits one frame of the page, not
   * every one); null when it has no frame.
   */
  focusInView: boolean | null;
}

/** Count a window's frames and blank frames, and whether the focus page is in view. */
async function windowState(
  page: Page,
  width: number,
  focus: string,
): Promise<WindowState> {
  const frames = page.getByTestId("studio-frame");
  const count = await frames.count();
  let blank = 0;
  for (let i = 0; i < count; i++) {
    const child = await frames.nth(i).locator("iframe").contentFrame();
    const drawn = await child
      .locator("body > *")
      .count()
      .catch(() => 0);
    if (drawn === 0) blank++;
  }
  const canvas = await page.getByTestId("studio-canvas").boundingBox();
  const focused = frames.filter({
    has: page.getByTestId("studio-frame-title").filter({ hasText: focus }),
  });
  let focusInView: boolean | null = null;
  for (let i = 0; i < (await focused.count()) && canvas; i++) {
    const box = await focused.nth(i).locator("iframe").boundingBox();
    if (!box) continue;
    const across =
      Math.min(box.x + box.width, canvas.x + canvas.width) -
      Math.max(box.x, canvas.x);
    const down =
      Math.min(box.y + box.height, canvas.y + canvas.height) -
      Math.max(box.y, canvas.y);
    const inView =
      Math.max(0, across) * Math.max(0, down) >= 0.5 * box.width * box.height;
    focusInView = (focusInView ?? false) || inView;
  }
  return { width, frames: count, blank, focusInView };
}

/**
 * Screenshot each studio window, after the canvas has caught up, and say
 * what each showed. Returns the files written and the windows' states.
 */
export async function shootWindows(
  watcher: Watcher,
  file: (width: number) => string,
  focus: string,
): Promise<{ files: string[]; windows: WindowState[] }> {
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const files: string[] = [];
  const windows: WindowState[] = [];
  for (const { width, page } of watcher.tabs) {
    await page.screenshot({ path: file(width) });
    files.push(file(width));
    windows.push(await windowState(page, width, focus));
  }
  return { files, windows };
}

/**
 * Click an element in a page's frame, as the person would with Select on,
 * in the wide window. Throws with what was not found.
 */
export async function selectInFrame(
  watcher: Watcher,
  target: { page: string; testId: string; nth: number },
): Promise<void> {
  const page = watcher.tabs[0]!.page;
  const frame = page.getByTestId("studio-frame").filter({
    has: page
      .getByTestId("studio-frame-title")
      .filter({ hasText: target.page }),
  });
  const element = frame
    .frameLocator("iframe")
    .getByTestId(target.testId)
    .nth(target.nth);
  await element.waitFor({ timeout: 30_000 });
  await element.click();
  // The selection is saved for the agent by the canvas's POST.
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

/** Screenshot a URL at a width, the whole page (cut at 4000px), in its own tab. */
export async function capturePage(
  browser: Browser,
  url: string,
  width: number,
  path: string,
): Promise<void> {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  try {
    await page.goto(url, { waitUntil: "load" });
    const height = await page.evaluate(
      () => document.documentElement.scrollHeight,
    );
    await page.screenshot({
      path,
      fullPage: true,
      ...(height > 4000 ? { clip: { x: 0, y: 0, width, height: 4000 } } : {}),
    });
  } finally {
    await page.close();
  }
}

/**
 * A page's outline: its landmarks, headings and controls in document order,
 * each as `tag: text` (text cut to 40 characters). Elements inside the
 * site's header and footer count once, as the landmark.
 */
export async function outline(
  browser: Browser,
  url: string,
): Promise<string[]> {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  try {
    await page.goto(url, { waitUntil: "load" });
    return await page.evaluate(() => {
      const items: string[] = [];
      const wanted =
        "header, nav, main, footer, section, article, h1, h2, h3, a, button, img, form, input";
      for (const element of document.body.querySelectorAll(wanted)) {
        const tag = element.tagName.toLowerCase();
        if (
          tag !== "header" &&
          tag !== "footer" &&
          element.closest("header, footer")
        ) {
          continue;
        }
        const text =
          tag === "img"
            ? ((element as HTMLImageElement).alt ?? "")
            : [
                  "header",
                  "footer",
                  "main",
                  "section",
                  "article",
                  "nav",
                  "form",
                ].includes(tag)
              ? ""
              : (element.textContent ?? "")
                  .replace(/\s+/g, " ")
                  .trim()
                  .slice(0, 40);
        items.push(text ? `${tag}: ${text}` : tag);
      }
      return items;
    });
  } finally {
    await page.close();
  }
}

/**
 * The share of pixels that differ between two PNGs, compared on a canvas the
 * size of the larger one (white where one image does not reach). A pixel
 * differs when its red, green and blue differ by more than 48 in sum.
 */
export async function diffRatio(
  browser: Browser,
  first: string,
  second: string,
): Promise<number> {
  const page = await browser.newPage();
  try {
    const urls = [first, second].map(
      (file) =>
        `data:image/png;base64,${readFileSync(file).toString("base64")}`,
    );
    return await page.evaluate(async ([a, b]) => {
      const load = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error("an image did not load"));
          image.src = src;
        });
      const [one, two] = await Promise.all([load(a!), load(b!)]);
      const width = Math.max(one.width, two.width);
      const height = Math.max(one.height, two.height);
      const pixels = (image: HTMLImageElement) => {
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#fff";
        context.fillRect(0, 0, width, height);
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, width, height).data;
      };
      const p = pixels(one);
      const q = pixels(two);
      let differ = 0;
      for (let index = 0; index < p.length; index += 4) {
        const sum =
          Math.abs(p[index]! - q[index]!) +
          Math.abs(p[index + 1]! - q[index + 1]!) +
          Math.abs(p[index + 2]! - q[index + 2]!);
        if (sum > 48) differ++;
      }
      return differ / (width * height);
    }, urls);
  } finally {
    await page.close();
  }
}

/** What a page's header does on a phone, and the pictures a designer looks at. */
export interface Eye {
  /** At 390: whether the header's shown controls sit on one line; null with no header. */
  phoneHeaderOneRow: boolean | null;
  /** Its controls per line, top to bottom ("5 + 1"); null with no header. */
  phoneHeaderLines: string | null;
  /** The header's height at 390, in CSS px; null with no header. */
  phoneHeaderHeight: number | null;
  /** Files written, from `name`: the first screen at 390 and 1440, the header at 1440. */
  firstScreenPhone: string;
  firstScreenDesktop: string;
  headerDesktop: string | null;
}

/**
 * Load a page at 390 and 1440 (light): measure its header at 390 (the first
 * `header`, else the first `nav`: its links, buttons and summary elements
 * that are shown, not positioned away like a skip link, grouped into lines
 * as the review's nav-no-collapse rule does), and screenshot the first
 * screen at both widths and the header at 1440, for palette coherence,
 * which no rule checks. `file(label)` names each picture.
 */
export async function designerEye(
  browser: Browser,
  url: string,
  file: (label: string) => string,
): Promise<Eye> {
  const page = await browser.newPage({
    viewport: { width: 390, height: 812 },
    deviceScaleFactor: 1,
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  try {
    await page.goto(url, { waitUntil: "load" });
    const header = await page.evaluate(() => {
      const element =
        document.querySelector("header") ?? document.querySelector("nav");
      if (!element) return null;
      const shown = (control: Element) => {
        const r = control.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        if (!control.checkVisibility({ visibilityProperty: true }))
          return false;
        const position = getComputedStyle(control).position;
        const away =
          (position === "absolute" || position === "fixed") &&
          (r.bottom + scrollY <= 0 || r.right <= 0 || r.left >= innerWidth);
        return !away;
      };
      const rects = [...element.querySelectorAll("a[href], button, summary")]
        .filter(shown)
        .map((control) => {
          const r = control.getBoundingClientRect();
          return { x: r.x, y: r.y + scrollY, width: r.width, height: r.height };
        });
      return { rects, height: element.getBoundingClientRect().height };
    });
    await page.screenshot({ path: file("first-screen-390") });
    let lines: number[] | null = null;
    if (header) lines = linesOf(header.rects);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: file("first-screen-1440") });
    const desktopHeader = page.locator("header, nav").first();
    const headerDesktop =
      (await desktopHeader.count()) > 0 ? file("header-1440") : null;
    if (headerDesktop) await desktopHeader.screenshot({ path: headerDesktop });
    return {
      phoneHeaderOneRow: lines ? lines.length <= 1 : null,
      phoneHeaderLines: lines ? lines.join(" + ") : null,
      phoneHeaderHeight: header ? Math.round(header.height) : null,
      firstScreenPhone: file("first-screen-390"),
      firstScreenDesktop: file("first-screen-1440"),
      headerDesktop,
    };
  } finally {
    await page.close();
  }
}
