import { expect, it } from "vitest";
import { markElementOrigins } from "./element-origin.ts";
import {
  expectLinearTime,
  LINEAR_TIME_TIMEOUT_MS,
} from "./linear-time.test-helper.ts";

it(
  "marks script output of many elements in linear time",
  () => {
    const output = (elements: number) => "<li>x</li><br>".repeat(elements);
    expect(
      markElementOrigins(output(2), "build a.html:1", "all").split(
        "data-bascik-origin",
      ).length,
    ).toBe(5);
    expectLinearTime(output, 20_000, (html) =>
      markElementOrigins(html, "build a.html:1", "all"),
    );
  },
  LINEAR_TIME_TIMEOUT_MS,
);

it(
  "marks slot content holding marked and unmarked elements in linear time",
  () => {
    const content = (elements: number) =>
      '<p data-bascik-origin="component a.html:1">x</p><em data-bascik-origin="slot outer">y</em><b>z</b>'.repeat(
        elements,
      );
    expectLinearTime(content, 10_000, (html) =>
      markElementOrigins(html, "slot inner", "unmarked-or-slot"),
    );
  },
  LINEAR_TIME_TIMEOUT_MS,
);
