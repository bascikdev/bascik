/**
 * The trials' measure of a look asked for the whole site (trials/looks.ts):
 * it reads what a visitor sees, so a header that keeps its own link color is
 * found although the site's stylesheet has the new one.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { partsWithout } from "../trials/looks.ts";
import { TRIALS } from "../trials/trials.ts";

const LINKS = TRIALS.find((trial) => trial.id === "conduct-links-red")!.conduct!
  .looks!;
const BUTTONS = TRIALS.find((trial) => trial.id === "conduct-name-and-buttons")!
  .conduct!.looks!;

test("a part whose own style keeps its color is named, and one the rule reaches is not", async ({
  browser,
}, testInfo) => {
  const dist = testInfo.outputPath("dist");
  mkdirSync(join(dist, "css"), { recursive: true });
  const css = (text: string) =>
    writeFileSync(join(dist, "css", "styles.css"), text);
  writeFileSync(
    join(dist, "index.html"),
    `<!doctype html><link rel="stylesheet" href="/css/styles.css"><style>.own { color: #5b616e }</style>
<header><nav><a class="own" href="/">Home</a></nav></header>
<main><a href="/about">About</a></main>
<footer><a href="/">Home</a></footer>`,
  );
  writeFileSync(
    join(dist, "contact.html"),
    `<!doctype html><link rel="stylesheet" href="/css/styles.css"><main><button type="submit">Send</button></main>`,
  );

  css(
    "a { color: light-dark(#8b0000, #ff8a80) } button { background: #2457d6 }",
  );
  expect(await partsWithout(LINKS, dist, browser)).toEqual([
    "the header's menu: rgba(91, 97, 110, 255)",
  ]);
  // The starter's own blue is not the dark blue asked for.
  expect(await partsWithout(BUTTONS, dist, browser)).toEqual([
    "the Send button: rgba(36, 87, 214, 255)",
  ]);

  css(
    "a { color: oklch(0.35 0.14 28) !important } button { background: #14295c }",
  );
  expect(await partsWithout(LINKS, dist, browser)).toEqual([]);
  expect(await partsWithout(BUTTONS, dist, browser)).toEqual([]);

  // A site whose header lost its links does not pass for want of any.
  writeFileSync(
    join(dist, "index.html"),
    `<!doctype html><link rel="stylesheet" href="/css/styles.css"><main><a href="/">x</a></main><footer><a href="/">x</a></footer>`,
  );
  expect(await partsWithout(LINKS, dist, browser)).toEqual([
    "the header's menu: none on the page",
  ]);
});
