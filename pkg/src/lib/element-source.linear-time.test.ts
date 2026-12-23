import { expect, it } from "vitest";
import { stampElementSources, usageSource } from "./element-source.ts";
import {
  expectLinearTime,
  LINEAR_TIME_TIMEOUT_MS,
} from "./linear-time.test-helper.ts";

it(
  "stamps a file of many elements on many lines in linear time",
  () => {
    const page = (elements: number) => "<p>x</p>\n<br />".repeat(elements);
    expect(
      stampElementSources(page(2), page(2), "a.html").split("data-bascik-at")
        .length,
    ).toBe(5);
    expectLinearTime(page, 20_000, (html) =>
      stampElementSources(html, html, "a.html"),
    );
  },
  LINEAR_TIME_TIMEOUT_MS,
);

it(
  "reads a usage's position without reading its contents",
  () => {
    const usage = (children: number) =>
      `<book-card data-bascik-at="a.html:1:1">${"<p>x</p>".repeat(children)}</book-card>`;
    expect(usageSource(usage(2))).toBe("a.html:1:1");
    expectLinearTime(usage, 20_000, (content) => usageSource(content));
  },
  LINEAR_TIME_TIMEOUT_MS,
);
