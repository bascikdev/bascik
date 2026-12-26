import { it } from "vitest";
import {
  expectLinearTime,
  LINEAR_TIME_TIMEOUT_MS,
} from "./linear-time.test-helper.ts";
import { scopeCustomPropertiesInTag } from "./style-attributes.ts";

// Script output is scoped at request time, so a value can be a visitor's.
it(
  "scopeCustomPropertiesInTag runs in linear time on hostile values",
  () => {
    for (const part of [
      "var(--a",
      "url(",
      "url(  ",
      "--a",
      "--a ",
      "- -",
      "\\'",
      "var(  ",
    ]) {
      expectLinearTime(
        (n: number) => `<rect fill="--${part.repeat(n)}">`,
        20_000,
        (tag) => scopeCustomPropertiesInTag(tag, { a: "S-a" }),
        { label: part },
      );
    }
  },
  LINEAR_TIME_TIMEOUT_MS,
);
