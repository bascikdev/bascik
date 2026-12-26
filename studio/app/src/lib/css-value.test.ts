import { expect, test } from "vitest";
import { tidyValue } from "./css-value.ts";

// As typed, and as Prettier writes it.
test.each([
  ["var(--panel,#FFF)", "var(--panel, #fff)"],
  ["var( --Panel , RGBA(0,0,0,.50) )", "var(--Panel, RGBA(0, 0, 0, 0.5))"],
  ["calc(1PX + var(--a,.5REM)*2)", "calc(1px + var(--a, 0.5rem) * 2)"],
  ["calc((1px + 2px)/3)", "calc((1px + 2px) / 3)"],
  ["-.50em  1E3px", "-0.5em 1e3px"],
  ["'Fraktul Sans',var(--f,Arial)", '"Fraktul Sans", var(--f, Arial)'],
  [
    "linear-gradient(to right,var(--a,#ABCDEF) 0%,#FFF 100%)",
    "linear-gradient(\n      to right,\n      var(--a, #abcdef) 0%,\n      #fff 100%\n    )",
  ],
])("%s is one value however it is formatted", (typed, formatted) => {
  expect(tidyValue(typed)).toBe(tidyValue(formatted));
});

test.each([
  ["var(--Panel)", "var(--panel)"],
  ["var(--space-1)", "var(--space-10)"],
  ["url(A.png)", "url(a.png)"],
  ['"A, b"', '"A,b"'],
  ["var(--a) 1px", "var(--a) 10px"],
  ["1px 2px", "12px"],
  ["#abc", "#abd"],
])("%s and %s are two values", (one, other) => {
  expect(tidyValue(one)).not.toBe(tidyValue(other));
});
