/**
 * Which style rows get a color picker, and what each swatch shows and
 * writes. The picker is the browser's own `<input type="color">`, which
 * holds an opaque sRGB color as `#rrggbb` and nothing else. So the rules:
 *
 * - A swatch is offered only for a color the input can hold exactly: a hex
 *   color, `rgb()`, `hsl()` or a named color, with no transparency. Anything
 *   else (a gradient, `color-mix()`, `oklch()`, a `var()`, alpha under 1)
 *   gets no swatch and a reason: a swatch never shows a color the value is
 *   not, and a pick never drops alpha without a word.
 * - `light-dark(a, b)` is two colors: one swatch for each side, and a pick
 *   writes that side and keeps the other as it is written.
 * - A value that is exactly `var(--name)` for a site token edits the token
 *   (tokens first: the color is the token's, so that is what changes).
 */

/** The CSS named colors, as `name:rrggbb`. */
const NAMED = new Map(
  (
    "aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 black:000000 " +
    "blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 " +
    "chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b " +
    "darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9 darkkhaki:bdb76b " +
    "darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 darksalmon:e9967a " +
    "darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 " +
    "darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff " +
    "firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff " +
    "gold:ffd700 goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080 honeydew:f0fff0 " +
    "hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5 " +
    "lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff " +
    "lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 " +
    "lightsalmon:ffa07a lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 " +
    "lightsteelblue:b0c4de lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff " +
    "maroon:800000 mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db " +
    "mediumseagreen:3cb371 mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc " +
    "mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 " +
    "navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 " +
    "orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093 " +
    "papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 purple:800080 " +
    "rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 " +
    "sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb " +
    "slateblue:6a5acd slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 " +
    "tan:d2b48c teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 " +
    "white:ffffff whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32"
  )
    .split(" ")
    .map((each) => each.split(":") as [string, string]),
);

/** A color the picker can hold, or why this value gets no swatch. */
export type Plain = { hex: string; why?: undefined } | { why: string };

const ALPHA = "it has transparency, which the picker would drop";
const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)`;
const hex2 = (channel: number): string =>
  Math.min(255, Math.max(0, Math.round(channel)))
    .toString(16)
    .padStart(2, "0");

/** `a, b, c[, alpha]` or `a b c[ / alpha]`: the parts, or null. */
function channels(inside: string): string[] | null {
  const parts = inside.includes(",")
    ? inside.split(",").map((each) => each.trim())
    : inside
        .trim()
        .split(/\s*\/\s*|\s+/)
        .filter(Boolean);
  return parts.length === 3 || parts.length === 4 ? parts : null;
}

/** An alpha of 1 (`1`, `1.0`, `100%`) is no transparency. */
const opaque = (alpha: string | undefined): boolean =>
  alpha === undefined ||
  (new RegExp(`^${NUMBER}%?$`).test(alpha) &&
    parseFloat(alpha) >= (alpha.endsWith("%") ? 100 : 1));

/**
 * The `#rrggbb` of a value the picker can hold exactly, or why not.
 * Read: `#rgb`, `#rrggbb`, `#rgba` and `#rrggbbaa` (alpha full), `rgb()` and
 * `rgba()` (numbers or percentages), `hsl()` and `hsla()`, and named colors.
 */
export function plainColor(value: string): Plain {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(text)?.[1];
  if (hex !== undefined && [3, 4, 6, 8].includes(hex.length)) {
    const long = hex.length < 6 ? [...hex].map((c) => c + c).join("") : hex;
    return long.length === 8 && long.slice(6) !== "ff"
      ? { why: ALPHA }
      : { hex: `#${long.slice(0, 6)}` };
  }
  if (NAMED.has(text)) return { hex: `#${NAMED.get(text)}` };
  if (text === "transparent") return { why: ALPHA };
  const call = /^(rgba?|hsla?)\((.*)\)$/.exec(text);
  if (call) {
    const parts = channels(call[2]!);
    const [a, b, c, alpha] = parts ?? [];
    const number = new RegExp(`^${NUMBER}$`);
    const percent = new RegExp(`^${NUMBER}%$`);
    if (call[1]!.startsWith("rgb")) {
      const all = [a, b, c] as string[];
      // All numbers (0 to 255) or all percentages, as CSS reads them.
      const scale = all.every((each) => number.test(each))
        ? 255
        : all.every((each) => percent.test(each))
          ? 100
          : null;
      if (parts && scale !== null) {
        return opaque(alpha)
          ? {
              hex: `#${all.map((e) => hex2((parseFloat(e) * 255) / scale)).join("")}`,
            }
          : { why: ALPHA };
      }
    } else if (
      parts &&
      new RegExp(`^${NUMBER}(deg)?$`).test(a!) &&
      percent.test(b!) &&
      percent.test(c!)
    ) {
      if (!opaque(alpha)) return { why: ALPHA };
      const hue = ((parseFloat(a!) % 360) + 360) % 360;
      const saturation = Math.min(100, Math.max(0, parseFloat(b!))) / 100;
      const lightness = Math.min(100, Math.max(0, parseFloat(c!))) / 100;
      // CSS Color 4, hsl to rgb.
      const channel = (n: number) => {
        const k = (n + hue / 30) % 12;
        const amount = saturation * Math.min(lightness, 1 - lightness);
        return (
          255 * (lightness - amount * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
        );
      };
      return { hex: `#${[0, 8, 4].map((n) => hex2(channel(n))).join("")}` };
    }
    return { why: `the picker cannot read ${value.trim()}` };
  }
  if (/gradient\(/.test(text))
    return { why: "it is a gradient, not one color" };
  if (text.startsWith("color-mix(")) {
    return { why: "color-mix() is worked out by the browser, not one color" };
  }
  if (text.includes("var(")) {
    return { why: "it refers to another value with var()" };
  }
  const space = /^(oklch|oklab|lch|lab|hwb|color)\(/.exec(text)?.[1];
  if (space) {
    return {
      why: `it is written as ${space}(), which the picker's hex colors cannot hold exactly`,
    };
  }
  return { why: "it is not a color the picker can hold" };
}

/** The two sides of `light-dark(light, dark)`, as written, or null. */
export function lightDark(value: string): [string, string] | null {
  const inside = /^light-dark\(([\s\S]*)\)$/i.exec(value.trim())?.[1];
  if (inside === undefined) return null;
  let depth = 0;
  let comma = -1;
  // O(length): the one comma outside every bracket splits the sides.
  for (let index = 0; index < inside.length; index++) {
    const char = inside[index];
    if (char === "(") depth++;
    else if (char === ")" && --depth < 0) return null;
    else if (char === "," && depth === 0) {
      if (comma !== -1) return null;
      comma = index;
    }
  }
  if (comma === -1 || depth !== 0) return null;
  const sides = [inside.slice(0, comma).trim(), inside.slice(comma + 1).trim()];
  return sides[0] !== "" && sides[1] !== "" ? [sides[0]!, sides[1]!] : null;
}

/** `light-dark()` with one side replaced and the other kept as written. */
export function withSide(
  value: string,
  side: "light" | "dark",
  color: string,
): string {
  const sides = lightDark(value);
  if (!sides) throw new Error(`${value} is not light-dark(light, dark).`);
  return `light-dark(${side === "light" ? color : sides[0]}, ${side === "dark" ? color : sides[1]})`;
}

/** The token a value names, when it is exactly `var(--name)`. */
export const tokenOf = (value: string): string | null =>
  /^var\((--[\w-]+)\)$/.exec(value.trim())?.[1] ?? null;

/** Properties whose value is one color. */
export const takesColor = (property: string): boolean =>
  ["color", "fill", "stroke"].includes(property) || property.endsWith("-color");

/** One swatch of a row: the whole value, or one side of `light-dark()`. */
export interface Swatch {
  side: "light" | "dark" | null;
  /** What it shows; null when there is no color to show. */
  hex: string | null;
  /** Why there is no picker for it; "" when there is one. */
  why: string;
}

/** What a style row's picker edits. */
export interface Picker<T> {
  /** The site token the row's value names: picks edit it, not the rule. */
  token: T | null;
  /** The value the swatches are read from: the token's, or the row's. */
  value: string;
  swatches: Swatch[];
}

/**
 * The picker for a style row, or null for a row that is not a color: a
 * property that takes a color, or any property whose value is a plain
 * color, a `light-dark()` of colors, or a color token. An empty value on a
 * color property or on `background` (a row just added) is pickable and
 * shows no color.
 */
export function pickerFor<
  T extends { name: string; value: string; kind: string },
>(property: string, value: string, tokens: readonly T[]): Picker<T> | null {
  const named = tokenOf(value);
  const token = tokens.find((each) => each.name === named) ?? null;
  const isColor = takesColor(property);
  if (named && !token) {
    return isColor
      ? {
          token,
          value,
          swatches: [
            {
              side: null,
              hex: null,
              why: `${named} is not one of the site's tokens`,
            },
          ],
        }
      : null;
  }
  if (token && token.kind !== "color" && !isColor) return null;
  const source = token ? token.value : value.trim();
  if (source === "") {
    // `background` is offered by "Add a style" and takes a color alone.
    return isColor || property === "background"
      ? { token, value: source, swatches: [{ side: null, hex: null, why: "" }] }
      : null;
  }
  const sides = lightDark(source);
  const swatches = (sides ?? [source]).map((each, index): Swatch => {
    const plain = plainColor(each);
    return {
      side: sides ? (index === 0 ? "light" : "dark") : null,
      hex: plain.why === undefined ? plain.hex : null,
      why: plain.why ?? "",
    };
  });
  // Another property (background, border) with a value that is no color:
  // not a color row.
  return isColor || token || swatches.some((each) => each.why === "")
    ? { token, value: source, swatches }
    : null;
}

/** The value a pick writes: the color, or `light-dark()` with its side. */
export const pickedValue = (
  picker: { value: string },
  swatch: Swatch,
  hex: string,
): string =>
  swatch.side === null ? hex : withSide(picker.value, swatch.side, hex);
