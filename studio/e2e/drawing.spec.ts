import { expect, test, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { readDrawing, writeDrawing } from "../src/drawing.ts";
import { cleanWith } from "../src/media-convert.ts";
import {
  COSTLY,
  HOSTILE,
  madeUp,
  numbers,
  ordinary,
  OUTSIDE,
  PACKED,
  packedAway,
  REPEATING,
} from "../src/test-drawings.ts";

// drawing.ts against a real browser. Every drawing is opened as a page of
// its own, where an SVG may do the most, by a server that hears every other
// address asked for: a program in a drawing asks for one too. DRAWINGS
// changes how many are made up, SEED which ones.

const COUNT = Number(process.env.DRAWINGS ?? 12000);
const SEED = Number(process.env.SEED ?? 1);
/** Three times the slowest on a busy Mac, in milliseconds. What is refused
    took longer, or never ended. */
const SOON = 30_000;

let server: Server;
let port = 0;
let shown = "";
const heard: string[] = [];

test.beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url?.startsWith("/drawing/")) {
      response.setHeader("Content-Type", "image/svg+xml");
      response.end(shown);
      return;
    }
    heard.push(request.url ?? "");
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, done));
  port = (server.address() as AddressInfo).port;
});
test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
});

let opened = 0;
/** What a drawing asks for when it is opened and everything in it pressed. */
async function asksFor(page: Page, text: string): Promise<string[]> {
  shown = text;
  heard.length = 0;
  const asked: string[] = [];
  const own = `http://127.0.0.1:${port}/drawing/${++opened}`;
  // The browser's own word too: an address may lead to no server at all. The
  // drawing itself is not elsewhere: `background:url(#a)` asks for it again.
  const listen = (request: { url(): string }) => {
    if (request.url() !== own && !request.url().startsWith("data:")) {
      asked.push(request.url());
    }
  };
  page.on("request", listen);
  await page.goto(own);
  await page
    .evaluate(async () => {
      for (const each of document.querySelectorAll("*")) {
        each.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }
      await new Promise((done) => setTimeout(done, 10));
    })
    .catch(() => undefined); // A link led away: it was heard.
  page.off("request", listen);
  return [...asked, ...heard];
}

const here = (text: string) => text.replaceAll(OUTSIDE, `localhost:${port}`);

test("the listener hears hostile drawings as they came", async ({
  context,
}) => {
  test.setTimeout(120_000);
  let loud = 0;
  for (const [text] of HOSTILE) {
    // A page of its own: one that was led away may still be on its way.
    const page = await context.newPage();
    if ((await asksFor(page, here(text))).length > 0) loud++;
    await page.close();
  }
  console.log(`${loud} of ${HOSTILE.length} hostile drawings asked`);
  expect(loud).toBeGreaterThan(60);
});

test("no drawing we wrote runs or asks for anything", async ({ page }) => {
  test.setTimeout(60_000 + COUNT * 40);
  const pick = numbers(SEED);
  const taken = new Set<string>();
  const texts = [
    ...HOSTILE.map(([text]) => text),
    ...packedAway(PACKED),
    ...Array.from({ length: COUNT }, () => madeUp(pick)),
  ];
  for (const text of texts) {
    const drawing = await writeDrawing(
      Buffer.from(here(text)),
      (bytes) => bytes,
    );
    if ("refused" in drawing) continue;
    // What we wrote is what we would write: nothing in it is left to judge.
    const again = readDrawing(Buffer.from(drawing.svg));
    expect(again, text).not.toHaveProperty("refused");
    taken.add(drawing.svg);
  }
  console.log(`${taken.size} taken of ${texts.length} made up`);
  expect(taken.size).toBeGreaterThan(COUNT / 20);
  for (const text of taken) {
    expect(await asksFor(page, text), text).toEqual([]);
    // It opens as a drawing, not as the browser's own page about a mistake.
    expect(await page.locator("parsererror").count(), text).toBe(0);
  }
});

test("the largest drawing we take is drawn soon on a wide page", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  // As large as on a page: 1,280 pixels wide, two pixels to one. The time of
  // a blur or a pattern grows with the pixels, so a small one says nothing.
  const context = await browser.newContext({
    viewport: { width: 1_280, height: 800 },
    deviceScaleFactor: 2,
  });
  const taken = (text: string): string | null => {
    const drawing = readDrawing(Buffer.from(text));
    // A picture is told apart by its number, and is not drawn here.
    return "refused" in drawing ? null : drawing.svg.replace(/\0\d+\0/g, "");
  };
  /** With as many of its parts as are still taken, to one in twenty. */
  const most = (many: number, make: (n: number) => string): string => {
    let [few, tooMany] = [0, many];
    while (tooMany - few > Math.max(1, few / 20)) {
      const next = Math.floor((few + tooMany) / 2);
      if (taken(make(next)) === null) tooMany = next;
      else few = next;
    }
    return taken(make(few))!;
  };
  const drawings = [
    ...COSTLY.map(([name, many, make]) => [name, most(many, make)] as const),
    ...REPEATING.map(([name, text]) => [name, taken(text)!] as const),
  ];
  const slow: string[] = [];
  for (const [name, text] of drawings) {
    shown = text;
    const page = await context.newPage();
    await page.setContent(
      '<body style="margin:0;height:9000px"><img style="width:100%"></body>',
    );
    const started = performance.now();
    await page.evaluate(async (address) => {
      const image = document.querySelector("img")!;
      image.src = address;
      await new Promise((done, failed) => {
        image.onload = done;
        image.onerror = failed;
      });
    }, `http://127.0.0.1:${port}/drawing/${++opened}`);
    await page.screenshot({ timeout: 60_000 }).catch(() => undefined);
    const drawn = performance.now() - started;
    // And the page can still be moved.
    await page.mouse.wheel(0, 100);
    await page
      .waitForFunction(() => scrollY > 0, null, { timeout: 60_000 })
      .catch(() => undefined);
    const moved = performance.now() - started - drawn;
    console.log(
      `${name}: drawn in ${Math.round(drawn)} ms, moved after ${Math.round(moved)} ms`,
    );
    if (drawn + moved > SOON) slow.push(name);
    await page.close();
  }
  await context.close();
  expect(slow).toEqual([]);
});

test("an ordinary drawing looks the same before and after", async ({
  page,
}) => {
  const photo = sharp({
    create: { width: 90, height: 60, channels: 3, background: "#8a4" },
  }).composite([
    {
      input: {
        create: { width: 40, height: 30, channels: 3, background: "#24c" },
      },
      top: 8,
      left: 30,
    },
  ]);
  const [png, jpeg] = await Promise.all([
    photo.clone().png().toBuffer(),
    photo
      .clone()
      .withExif({
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "10/1 20/1 30/1" },
      })
      .jpeg({ quality: 95 })
      .toBuffer(),
  ]);
  await page.setViewportSize({ width: 400, height: 300 });
  const pixels = async (text: string): Promise<Buffer> => {
    expect(await asksFor(page, text)).toEqual([]);
    return sharp(await page.screenshot())
      .raw()
      .toBuffer();
  };
  const clean = cleanWith(sharp);
  for (const { name, text, refused } of ordinary(
    png.toString("base64"),
    jpeg.toString("base64"),
  )) {
    if (refused) continue; // drawing.test.ts says which, and why.
    const drawing = await writeDrawing(Buffer.from(text), clean);
    if ("refused" in drawing) throw new Error(`${name}: ${drawing.refused}`);
    const [before, after] = [await pixels(text), await pixels(drawing.svg)];
    expect(new Set(before).size, `${name}: something is drawn`).toBeGreaterThan(
      2,
    );
    let most = 0;
    for (const [i, value] of before.entries()) {
      most = Math.max(most, Math.abs(value - after[i]!));
    }
    console.log(`${name}: at most ${most} of 255 apart`);
    // Only a JPG is not the same after it is saved again, at its hard edges.
    expect(most, name).toBeLessThanOrEqual(
      text.includes("image/jpeg") ? 16 : 0,
    );
  }
});
