import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { MAX_MESSAGE } from "../../src/app/limits.ts";

const composer = readFileSync(
  new URL("./chat-composer.html", import.meta.url),
  "utf8",
);
/** The message box's tag, as written. */
const textarea = composer.match(/<textarea\b[^>]*>/)?.[0] ?? "";

describe("chat-composer", () => {
  test("the message box takes no more than the server keeps of a message", () => {
    expect(textarea).toMatch(/\bmaxlength="(\d+)"/);
    expect(Number(textarea.match(/\bmaxlength="(\d+)"/)![1])).toBe(MAX_MESSAGE);
  });

  test("the message box is the input part", () => {
    expect(textarea).toContain('data-chat-part="input"');
  });

  test("its Enter script is TypeScript, as every other part's is", () => {
    const scripts = [...composer.matchAll(/<script\b[^>]*>/gi)].map(
      ([tag]) => tag,
    );
    expect(scripts).toEqual(['<script type="text/typescript">']);
  });
});
