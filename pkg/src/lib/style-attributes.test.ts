import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  holdBoundReferences,
  releaseBoundReferences,
  scopeCustomPropertiesInStyleValue,
  scopeCustomPropertiesInTag,
} from "./style-attributes.ts";

const scoped = { paint: "S-paint", "paint-2": "S-paint-2" };
const inTag = (tag: string) => scopeCustomPropertiesInTag(tag, scoped);

describe("scopeCustomPropertiesInTag", () => {
  it.each([
    ["rect", "fill"],
    ["circle", "stroke"],
    ["stop", "stop-color"],
    ["feFlood", "flood-color"],
    ["feDiffuseLighting", "lighting-color"],
    ["feDropShadow", "flood-opacity"],
    ["g", "color"],
    ["svg", "width"],
    ["circle", "r"],
    ["linearGradient", "gradientTransform"],
    ["text", "font-size"],
    ["a", "fill"],
  ])("renames a reference in <%s %s>", (element, attribute) => {
    expect(inTag(`<${element} ${attribute}="var(--paint)">`)).toBe(
      `<${element} ${attribute}="var(--S-paint)">`,
    );
  });

  it("reads every spelling of a tag HTML allows", () => {
    expect(inTag("<path fill=var(--paint) />")).toBe(
      "<path fill=var(--S-paint) />",
    );
    expect(inTag("<path\n  fill='var( --paint )'\n/>")).toBe(
      "<path\n  fill='var( --S-paint )'\n/>",
    );
    expect(inTag('<PATH FILL = "VAR(--paint)">')).toBe(
      '<PATH FILL = "VAR(--S-paint)">',
    );
    expect(
      inTag(
        '<path d="M0 0" fill="var(--paint, red)" stroke="var(--none, var(--paint-2))">',
      ),
    ).toBe(
      '<path d="M0 0" fill="var(--S-paint, red)" stroke="var(--none, var(--S-paint-2))">',
    );
  });

  it.each([
    '<rect title="var(--paint)" aria-label="var(--paint)" data-fill="var(--paint)">',
    `<rect data-note='fill="var(--paint)"'>`,
    '<p fill="var(--paint)">',
    '<font color="var(--paint)">',
    '<img width="var(--paint)">',
    '<set attributeName="fill" to="var(--paint)">',
    '<my-icon fill="var(--paint)" style="--paint: red">',
    '<rect fill="--paint">',
    '<rect fill="var(--paint-3)">',
    '<rect fill="var(--Paint)">',
    '<rect fill="url(#--paint)" stroke="url(var(--paint))">',
    "<rect fill>",
    // A string in the value is text, in either kind of quote.
    `<p style='content: "var(--paint)"'>`,
    `<p style="content: 'var(--paint)'">`,
    // A value a script's code picks.
    `<rect fill="\${on ? 'var(--paint)' : 'red'}">`,
    '<rect fill="${on ? "var(--paint)" : "red"}">',
  ])("leaves %s as written", (tag) => {
    expect(inTag(tag)).toBe(tag);
  });

  it("renames declarations and references in style on any element", () => {
    expect(inTag('<p style="--paint: red; color: var(--paint)">')).toBe(
      '<p style="--S-paint: red; color: var(--S-paint)">',
    );
  });

  it("changes only the names, for any mix of attributes", () => {
    const name = fc.constantFrom("paint", "paint-2", "other", "constructor");
    const value = fc.oneof(
      name.map((n) => `var(--${n})`),
      name.map((n) => `var(--${n}, $1 $& red)`),
      name.map((n) => `url(#${n})`),
      fc.constantFrom("none", "", "a > b", "$$"),
    );
    // Whether the attribute's value is read as CSS on a <rect>.
    const attribute = fc.record({
      name: fc.constantFrom("fill", "stop-color", "style", "title", "data-x"),
      value,
      quote: fc.constantFrom('"', "'"),
    });
    fc.assert(
      fc.property(
        fc.array(attribute, { maxLength: 6 }),
        fc.constantFrom("rect", "p", "my-rect"),
        (attributes, element) => {
          const write = (rename: boolean) =>
            `<${element}${attributes
              .map((a) => {
                const css =
                  a.name === "style"
                    ? element !== "my-rect"
                    : element === "rect" &&
                      (a.name === "fill" || a.name === "stop-color");
                const text =
                  rename && css
                    ? a.value.replace(
                        /--(paint-2|paint)\b(?!-)/,
                        (_, n) => `--S-${n}`,
                      )
                    : a.value;
                return ` ${a.name}=${a.quote}${text}${a.quote}`;
              })
              .join("")}>`;
          const once = inTag(write(false));
          expect(once).toBe(write(true));
          // Script output can be scoped in the source and again when printed.
          expect(inTag(once)).toBe(once);
        },
      ),
    );
  });
});

describe("scopeCustomPropertiesInStyleValue", () => {
  it("keeps strings, urls, escapes and longer names as written", () => {
    const value = String.raw`content: 'var(--paint)'; --paint-3: 1; --é--paint: 2; \--paint: 3; background: url( var(--paint) )`;
    expect(scopeCustomPropertiesInStyleValue(value, scoped)).toBe(value);
  });

  it("reads an escaped quote as a character, not as the start of a string", () => {
    expect(
      scopeCustomPropertiesInStyleValue(
        String.raw`--mark: \"; color: var(--paint); content: "a"`,
        scoped,
      ),
    ).toBe(String.raw`--mark: \"; color: var(--S-paint); content: "a"`);
  });
});

describe("holdBoundReferences", () => {
  it("hides a bound reference from scoping and gives it back as written", () => {
    const held = holdBoundReferences("fill", "var( --paint, var(--x))");
    expect(inTag(`<rect fill="${held}">`)).toBe(`<rect fill="${held}">`);
    expect(releaseBoundReferences(held)).toBe("var( --paint, var(--x))");
  });

  it("holds a reference in upper case too, which browsers read the same", () => {
    const held = holdBoundReferences("fill", "VAR(--paint)");
    expect(inTag(`<rect fill="${held}">`)).toBe(`<rect fill="${held}">`);
    expect(releaseBoundReferences(held)).toBe("VAR(--paint)");
  });

  it("does nothing to any other attribute", () => {
    expect(holdBoundReferences("title", "var(--paint)")).toBe("var(--paint)");
    expect(holdBoundReferences("style", "--paint: 1")).toBe("--paint: 1");
  });
});
