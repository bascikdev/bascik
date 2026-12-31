import { expect, test } from "vitest";
import {
  lightDark,
  pickedValue,
  pickerFor,
  plainColor,
  takesColor,
  withSide,
} from "./color.ts";

test("hex colors are read in every length, and alpha under full is said", () => {
  expect(plainColor("#2A6000")).toEqual({ hex: "#2a6000" });
  expect(plainColor(" #fa0 ")).toEqual({ hex: "#ffaa00" });
  expect(plainColor("#fa0f")).toEqual({ hex: "#ffaa00" });
  expect(plainColor("#2a6000ff")).toEqual({ hex: "#2a6000" });
  expect(plainColor("#2a600080")).toEqual({
    why: "it has transparency, which the picker would drop",
  });
  expect(plainColor("#fa08").why).toMatch(/transparency/);
  expect(plainColor("#12345").why).toBe(
    "it is not a color the picker can hold",
  );
});

test("rgb() is read with commas or spaces, numbers or percentages", () => {
  expect(plainColor("rgb(42, 96, 0)")).toEqual({ hex: "#2a6000" });
  expect(plainColor("rgb(42 96 0)")).toEqual({ hex: "#2a6000" });
  expect(plainColor("RGB(100% 0% 50%)")).toEqual({ hex: "#ff0080" });
  expect(plainColor("rgb(300, -5, 12.6)")).toEqual({ hex: "#ff000d" });
  expect(plainColor("rgba(42, 96, 0, 1)")).toEqual({ hex: "#2a6000" });
  expect(plainColor("rgb(42 96 0 / 100%)")).toEqual({ hex: "#2a6000" });
});

test("alpha under 1 gets no swatch, never a color with the alpha dropped", () => {
  for (const value of [
    "rgba(0, 0, 0, 0.5)",
    "rgb(0 0 0 / 50%)",
    "hsl(120 100% 25% / 0.9)",
    "transparent",
  ]) {
    expect(plainColor(value), value).toEqual({
      why: "it has transparency, which the picker would drop",
    });
  }
});

test("hsl() is converted as CSS does", () => {
  expect(plainColor("hsl(120, 100%, 25%)")).toEqual({ hex: "#008000" });
  expect(plainColor("hsl(0 100% 50%)")).toEqual({ hex: "#ff0000" });
  expect(plainColor("hsl(210deg 50% 40%)")).toEqual({ hex: "#336699" });
  expect(plainColor("hsla(-120, 100%, 50%, 1)")).toEqual({ hex: "#0000ff" });
});

test("named colors are read", () => {
  expect(plainColor("rebeccapurple")).toEqual({ hex: "#663399" });
  expect(plainColor("White")).toEqual({ hex: "#ffffff" });
  expect(plainColor("darkgrey")).toEqual({ hex: "#a9a9a9" });
});

test("what is not one plain color says why", () => {
  expect(plainColor("linear-gradient(#fff, #000)").why).toBe(
    "it is a gradient, not one color",
  );
  expect(plainColor("color-mix(in srgb, red, blue)").why).toMatch(/color-mix/);
  expect(plainColor("var(--color-accent)").why).toBe(
    "it refers to another value with var()",
  );
  expect(plainColor("rgb(var(--r) 0 0)").why).toBe(
    "the picker cannot read rgb(var(--r) 0 0)",
  );
  expect(plainColor("rgb(from red r g b)").why).toMatch(/cannot read/);
  expect(plainColor("oklch(60% 0.2 140)").why).toBe(
    "it is written as oklch(), which the picker's hex colors cannot hold exactly",
  );
  expect(plainColor("currentcolor").why).toMatch(/not a color/);
  expect(plainColor("1rem").why).toMatch(/not a color/);
  expect(plainColor("").why).toMatch(/not a color/);
});

test("light-dark() splits at its one top-level comma", () => {
  expect(lightDark("light-dark(#2457d6, #8ab0ff)")).toEqual([
    "#2457d6",
    "#8ab0ff",
  ]);
  expect(
    lightDark(" LIGHT-DARK( rgb(0, 0, 0) ,rgba(255, 255, 255, 0.5) ) "),
  ).toEqual(["rgb(0, 0, 0)", "rgba(255, 255, 255, 0.5)"]);
  expect(lightDark("#fff")).toBeNull();
  expect(lightDark("light-dark(#fff)")).toBeNull();
  expect(lightDark("light-dark(#fff, #000, #111)")).toBeNull();
  expect(
    lightDark("light-dark(#fff, #000), light-dark(#111, #222)"),
  ).toBeNull();
  expect(lightDark("light-dark(, #000)")).toBeNull();
});

test("a pick replaces one side of light-dark() and keeps the other as written", () => {
  const value = "light-dark(#2457d6, color-mix(in srgb, white 80%, blue))";
  expect(withSide(value, "light", "#b5541c")).toBe(
    "light-dark(#b5541c, color-mix(in srgb, white 80%, blue))",
  );
  expect(withSide("light-dark(#2457d6, #8ab0ff)", "dark", "#f0a070")).toBe(
    "light-dark(#2457d6, #f0a070)",
  );
  expect(() => withSide("#fff", "dark", "#000")).toThrow(
    "#fff is not light-dark(light, dark).",
  );
});

test("properties that take one color", () => {
  for (const property of [
    "color",
    "background-color",
    "border-color",
    "outline-color",
    "fill",
    "stroke",
    "border-top-color",
    "text-decoration-color",
  ]) {
    expect(takesColor(property), property).toBe(true);
  }
  for (const property of ["background", "border", "padding", "font-size"]) {
    expect(takesColor(property), property).toBe(false);
  }
});

const TOKENS = [
  { name: "--color-accent", value: "#2a6000", kind: "color" },
  { name: "--color-ink", value: "light-dark(#1a1a1a, #f0f0f0)", kind: "color" },
  {
    name: "--color-soft",
    value: "light-dark(#eeeeee, color-mix(in srgb, white 10%, black))",
    kind: "color",
  },
  { name: "--color-glass", value: "rgba(255, 255, 255, 0.6)", kind: "color" },
  { name: "--color-link", value: "var(--color-accent)", kind: "color" },
  { name: "--space-3", value: "1rem", kind: "length" },
];

test("a row with one plain color has one swatch that writes the color", () => {
  const picker = pickerFor("color", "#6b6862", TOKENS)!;
  expect(picker).toEqual({
    token: null,
    value: "#6b6862",
    swatches: [{ side: null, hex: "#6b6862", why: "" }],
  });
  expect(pickedValue(picker, picker.swatches[0]!, "#ff0000")).toBe("#ff0000");
});

test("any property whose value is a color is a color row; others are not", () => {
  expect(pickerFor("background", "white", TOKENS)?.swatches).toEqual([
    { side: null, hex: "#ffffff", why: "" },
  ]);
  expect(pickerFor("background", "var(--color-accent)", TOKENS)?.token).toBe(
    TOKENS[0],
  );
  expect(pickerFor("background", "linear-gradient(#fff, #000)", TOKENS)).toBe(
    null,
  );
  expect(pickerFor("padding", "1rem", TOKENS)).toBeNull();
  expect(pickerFor("padding", "var(--space-3)", TOKENS)).toBeNull();
  expect(pickerFor("padding", "", TOKENS)).toBeNull();
});

test("a color property with a value no picker can hold has no swatch, and says why", () => {
  expect(
    pickerFor("background-color", "color-mix(in srgb, red, blue)", []),
  ).toEqual({
    token: null,
    value: "color-mix(in srgb, red, blue)",
    swatches: [
      {
        side: null,
        hex: null,
        why: "color-mix() is worked out by the browser, not one color",
      },
    ],
  });
  expect(pickerFor("color", "var(--color-glass)", TOKENS)?.swatches[0]).toEqual(
    {
      side: null,
      hex: null,
      why: "it has transparency, which the picker would drop",
    },
  );
  // A var() chain: the token's own value is another var().
  expect(
    pickerFor("color", "var(--color-link)", TOKENS)?.swatches[0]?.why,
  ).toBe("it refers to another value with var()");
  expect(pickerFor("color", "var(--unknown)", TOKENS)?.swatches[0]?.why).toBe(
    "--unknown is not one of the site's tokens",
  );
  expect(
    pickerFor("color", "var(--color-accent, red)", TOKENS)?.token,
  ).toBeNull();
});

test("a row just added on a color property is pickable and shows no color", () => {
  expect(pickerFor("color", "", TOKENS)).toEqual({
    token: null,
    value: "",
    swatches: [{ side: null, hex: null, why: "" }],
  });
  expect(pickerFor("background", "", TOKENS)?.swatches).toEqual([
    { side: null, hex: null, why: "" },
  ]);
});

test("a value that names a token edits the token: its color, and each side of its light-dark()", () => {
  const accent = pickerFor("color", " var(--color-accent) ", TOKENS)!;
  expect(accent.token).toBe(TOKENS[0]);
  expect(accent.swatches).toEqual([{ side: null, hex: "#2a6000", why: "" }]);
  expect(pickedValue(accent, accent.swatches[0]!, "#112233")).toBe("#112233");

  const ink = pickerFor("color", "var(--color-ink)", TOKENS)!;
  expect(ink.token).toBe(TOKENS[1]);
  expect(ink.swatches).toEqual([
    { side: "light", hex: "#1a1a1a", why: "" },
    { side: "dark", hex: "#f0f0f0", why: "" },
  ]);
  expect(pickedValue(ink, ink.swatches[0]!, "#000080")).toBe(
    "light-dark(#000080, #f0f0f0)",
  );
  expect(pickedValue(ink, ink.swatches[1]!, "#ffffee")).toBe(
    "light-dark(#1a1a1a, #ffffee)",
  );

  // One side a picker can hold, the other not: a swatch for the first only.
  const soft = pickerFor("color", "var(--color-soft)", TOKENS)!;
  expect(soft.swatches.map((each) => each.hex)).toEqual(["#eeeeee", null]);
  expect(soft.swatches[1]!.why).toMatch(/color-mix/);
  expect(pickedValue(soft, soft.swatches[0]!, "#dddddd")).toBe(
    "light-dark(#dddddd, color-mix(in srgb, white 10%, black))",
  );
});

test("a rule's own light-dark() value has a swatch for each side", () => {
  const picker = pickerFor("color", "light-dark(black, white)", [])!;
  expect(picker.token).toBeNull();
  expect(picker.swatches.map((each) => [each.side, each.hex])).toEqual([
    ["light", "#000000"],
    ["dark", "#ffffff"],
  ]);
  expect(pickedValue(picker, picker.swatches[1]!, "#eeeeee")).toBe(
    "light-dark(black, #eeeeee)",
  );
});
