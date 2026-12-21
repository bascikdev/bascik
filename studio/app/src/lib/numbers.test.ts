import { expect, test } from "vitest";
import { isOneSide, nudge, shorthandOf, sidesOf } from "./numbers.ts";

const up = (value: string, caret = value.length, size?: "big" | "fine") =>
  nudge(value, caret, 1, size)?.value ?? null;
const down = (value: string, caret = value.length) =>
  nudge(value, caret, -1)?.value ?? null;

test("the step fits the unit", () => {
  expect(up("16px")).toBe("17px");
  expect(down("16px")).toBe("15px");
  expect(up("50%")).toBe("51%");
  expect(up("400")).toBe("401");
  expect(up("1.5rem")).toBe("1.6rem");
  expect(up("2em")).toBe("2.1em");
  expect(up("1.5")).toBe("1.6");
  expect(down("0.1")).toBe("0");
  expect(up("16px", 4, "big")).toBe("26px");
  expect(up("16px", 4, "fine")).toBe("16.1px");
  expect(up("1.5rem", 6, "big")).toBe("2.5rem");
  expect(up("1.5rem", 6, "fine")).toBe("1.51rem");
});

test("no float dust, and below zero is a value", () => {
  expect(up("0.1rem")).toBe("0.2rem");
  expect(up("0.7")).toBe("0.8");
  expect(down("0px")).toBe("-1px");
  expect(up("-1px")).toBe("0px");
  expect(up("-0.1rem")).toBe("0rem");
  expect(up(".5")).toBe("0.6");
});

test("the number the caret is on is the one stepped, and it is selected", () => {
  expect(nudge("8px 16px", 2, 1)).toEqual({
    value: "9px 16px",
    start: 0,
    end: 3,
  });
  expect(nudge("8px 16px", 5, 1)).toEqual({
    value: "8px 17px",
    start: 4,
    end: 8,
  });
  // Touching it at either end counts; between two numbers, on neither.
  expect(up("8px 16px", 0)).toBe("9px 16px");
  expect(up("8px 16px", 3)).toBe("9px 16px");
  expect(up("8px  16px", 4)).toBeNull();
  expect(up("calc(100% - 8px)", 9)).toBe("calc(101% - 8px)");
  expect(up("1px solid #1f4a00", 2)).toBe("2px solid #1f4a00");
  expect(up("0 1px 2px rgb(0 0 0 / 0.2)", 25)).toBe(
    "0 1px 2px rgb(0 0 0 / 0.3)",
  );
});

test("digits that are not numbers are left alone", () => {
  expect(up("var(--space-3)")).toBeNull();
  expect(up("var(--space-3)", 13)).toBeNull();
  expect(up("#1f4a00")).toBeNull();
  expect(up("#123456", 3)).toBeNull();
  expect(up("auto")).toBeNull();
  expect(up("")).toBeNull();
  expect(up("h2")).toBeNull();
  expect(up("Inter2, sans-serif", 6)).toBeNull();
  // Anywhere inside var(), the fallback too: a token is picked, not stepped.
  expect(up("var(--gap, 8px)", 14)).toBeNull();
});

test("signs, joined numbers and numbers too large to write are left alone", () => {
  expect(up("+0px", 2)).toBeNull();
  expect(down("+5px")).toBeNull();
  expect(up("1-2", 1)).toBeNull();
  expect(up("99999999999999999999999px")).toBeNull();
  expect(up("999999999999999px")).toBeNull();
  expect(up("99999999999999px")).toBe("100000000000000px");
  expect(up("1e3")).toBeNull();
  expect(up("10PX")).toBe("11PX");
  expect(up("var(--a) 8px")).toBe("var(--a) 9px");
  expect(up("calc(var(--a) + 8px)", 19)).toBe("calc(var(--a) + 9px)");
});

test("a value marked !important has no sides, and one side is one part", () => {
  expect(sidesOf("8px !important")).toBeNull();
  expect(sidesOf("8px 4px!important")).toBeNull();
  expect(isOneSide("8px")).toBe(true);
  expect(isOneSide("")).toBe(true);
  expect(isOneSide(" var(--space-3) ")).toBe(true);
  expect(isOneSide("calc(1rem + 2px)")).toBe(true);
  expect(isOneSide("1px 2px")).toBe(false);
  expect(isOneSide("8px !important")).toBe(false);
  expect(isOneSide("8px;")).toBe(false);
  expect(isOneSide("1px/2px")).toBe(false);
});

test("a spacing value is read as its four sides", () => {
  expect(sidesOf("8px")).toEqual(["8px", "8px", "8px", "8px"]);
  expect(sidesOf("8px 16px")).toEqual(["8px", "16px", "8px", "16px"]);
  expect(sidesOf("1px 2px 3px")).toEqual(["1px", "2px", "3px", "2px"]);
  expect(sidesOf(" 1px  2px 3px 4px ")).toEqual(["1px", "2px", "3px", "4px"]);
  expect(sidesOf("var(--space-3) calc(1rem + 2px)")).toEqual([
    "var(--space-3)",
    "calc(1rem + 2px)",
    "var(--space-3)",
    "calc(1rem + 2px)",
  ]);
  expect(sidesOf("")).toBeNull();
  expect(sidesOf("1px 2px 3px 4px 5px")).toBeNull();
  expect(sidesOf("1px / 2px")).toBeNull();
});

test("four sides are written as the shortest value that sets them", () => {
  expect(shorthandOf(["8px", "8px", "8px", "8px"])).toBe("8px");
  expect(shorthandOf(["8px", "16px", "8px", "16px"])).toBe("8px 16px");
  expect(shorthandOf(["1px", "2px", "3px", "2px"])).toBe("1px 2px 3px");
  expect(shorthandOf(["1px", "2px", "3px", "4px"])).toBe("1px 2px 3px 4px");
  expect(shorthandOf(["8px", "8px", "8px", "4px"])).toBe("8px 8px 8px 4px");
  // An emptied side is 0, and reading it back gives the same sides.
  expect(shorthandOf(["8px", "", " ", "8px"])).toBe("8px 0 0 8px");
  for (const value of ["8px", "1px 2px", "1px 2px 3px", "1px 2px 3px 4px"]) {
    expect(shorthandOf(sidesOf(value)!)).toBe(value);
  }
});
