import { describe, expect, it } from "vitest";
import { findModuleSpecifiers } from "./module-specifiers.js";

describe("a slash that never closes as a regex", () => {
  const rest = 'import { authors } from "./authors.ts";\nconst half = 1 / 2;';

  it.each([
    ["a line break", "const x = {} + /a\n"],
    ["a class left open", "const x = {} + /[/\r\n"],
    ["an escape at the end of the line", "const x = {} + /a\\\n"],
  ])("ends at its line: %s", (_, line) => {
    expect(findModuleSpecifiers(line + rest).map(({ value }) => value)).toEqual(
      ["./authors.ts"],
    );
  });
});
