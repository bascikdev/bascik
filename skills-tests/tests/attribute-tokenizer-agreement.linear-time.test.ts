/**
 * Growth checks for the bascik skill's markup.mjs on hostile input: tags
 * that never close. The fixed-input tests stay in
 * attribute-tokenizer-agreement.test.ts. These measure CPU time with pkg's
 * linear-time.test-helper.ts, so they run in the `linear-time` Vitest project
 * (`yarn skills:linear-time`), never under coverage, where a wall-clock
 * ratio read 3.79 against a bound of 2.5 (R3-19).
 */
import { describe, it } from "vitest";
import { parseMarkup } from "../../skills/bascik/scripts/lib/markup.mjs";
import {
  LINEAR_TIME_TIMEOUT_MS,
  expectLinearTime,
} from "../../pkg/src/lib/linear-time.test-helper.ts";

/** Requires parseMarkup to take linear time in the copies of `fragment` after `prefix`. */
const expectLinearRepeats = (
  fragment: string,
  count: number,
  prefix = "",
): void =>
  expectLinearTime(
    (copies) => prefix + fragment.repeat(copies),
    count,
    parseMarkup,
  );

describe("markup.mjs reads a tag that never closes in linear time (R3-17)", () => {
  it(
    "unquoted values full of = and quotes",
    () => {
      expectLinearRepeats(` a=b"c='d=e`, 20_000, "<p");
    },
    LINEAR_TIME_TIMEOUT_MS,
  );

  it(
    "quoted, unquoted and bare attributes",
    () => {
      expectLinearRepeats(` a="x" b=y c`, 20_000, "<p");
    },
    LINEAR_TIME_TIMEOUT_MS,
  );
});

/**
 * R3-18: many tags that never close. Each `<` used to start a scan to the
 * end of the input (the attribute text read through `<`, and a raw-text or
 * comment body looked for its end from every opening), so the work grew
 * with the square of the input: the markup.mjs before R3-18 read 12.3 to
 * 16.4 on these shapes, the current one 3.6 to 4.7.
 */
describe("markup.mjs reads many unclosed tags in linear time (R3-18)", () => {
  it.each([
    ["an element name", "<x "],
    ["unquoted values", "<x a=b "],
    ["values with no whitespace", "<xa="],
    ["quoted values that never close", '<x a="'],
    ["a script open tag", "<script "],
    ["script elements with no end tag", "<script>"],
    ["comments with no end", "<!--"],
  ])(
    "%s",
    (_name, fragment) => {
      expectLinearRepeats(fragment, 8_000);
    },
    LINEAR_TIME_TIMEOUT_MS,
  );
});
