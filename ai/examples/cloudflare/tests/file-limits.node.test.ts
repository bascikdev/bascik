/**
 * The page tells the browser the same attachment limits the server holds,
 * so a file one accepts the other does not refuse.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FILE_LIMITS } from "../src/lib/file-limits.ts";

const page = readFileSync(
  join(import.meta.dirname, "..", "src", "pages", "index.html"),
  "utf8",
);

/** The props on the page's chat-attach tag, by name. */
function attachProps(): Record<string, string> {
  const tag = page.match(/<chat-attach\b[^>]*>/)?.[0];
  if (!tag) throw new Error("The page has no chat-attach.");
  return Object.fromEntries(
    [...tag.matchAll(/data-bascik-prop-([a-z-]+)\s*=\s*"([^"]*)"/g)].map(
      (match) => [match[1]!, match[2]!],
    ),
  );
}

describe("attachment limits", () => {
  it("are the same on the page's chat-attach and in FILE_LIMITS", () => {
    const props = attachProps();
    expect(Number(props["max-bytes"])).toBe(FILE_LIMITS.maxFileBytes);
    expect(Number(props["max-files"])).toBe(FILE_LIMITS.maxFiles);
    expect(Number(props["max-total"])).toBe(FILE_LIMITS.maxTotalBytes);
    expect(props.types?.split(",")).toEqual([...FILE_LIMITS.types]);
  });
});
