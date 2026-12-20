import { expect, test } from "vitest";
import { styleName } from "./names.ts";
import { KIND_NAME, kindOf, OFFERED, offersFor } from "./kinds.ts";

test("a tag is the kind its table names, and anything else is a box", () => {
  expect(kindOf("h1")).toBe("text");
  expect(kindOf("A")).toBe("link");
  expect(kindOf("img")).toBe("picture");
  expect(kindOf("input")).toBe("field");
  expect(kindOf("section")).toBe("box");
  expect(kindOf("book-card")).toBe("box");
});

test("a kind's own settings come first, and nothing offered is lost", () => {
  const heading = offersFor("h2", []);
  expect(heading.kind).toBe("text");
  expect(heading.first.slice(0, 3)).toEqual([
    "color",
    "font-size",
    "font-weight",
  ]);
  for (const tag of ["h1", "a", "button", "img", "input", "ul", "hr", "div"]) {
    const { first, more } = offersFor(tag, []);
    // Every offered setting is in exactly one of the two lists.
    expect([...first, ...more].sort()).toEqual([...OFFERED].sort());
    expect(new Set([...first, ...more]).size).toBe(OFFERED.length);
  }
});

test("a setting the rule already sets is not offered again", () => {
  const { first, more } = offersFor("img", ["width", "opacity", "color"]);
  expect(first).not.toContain("width");
  expect(first).not.toContain("opacity");
  expect(more).not.toContain("color");
  expect(first[0]).toBe("height");
});

test("every offered setting and every kind has a plain name", () => {
  for (const name of OFFERED) expect(styleName(name)).not.toBe(name);
  for (const name of Object.values(KIND_NAME)) {
    expect(name.plain).toMatch(/^For /);
  }
});
