// Numbers in a style value, changed without typing: the arrow keys step
// the number the caret is on, and a spacing value (padding, margin) is
// read as its four sides and written back in its shortest form.
//
// The rules:
// - A number is a CSS number with an optional unit that stands by itself:
//   at the start, or after a space, "(", "," or "/". The digits in a name
//   (var(--space-3)), a color (#1f4a00) or a word (h2) are not numbers,
//   nor is one written with a plus sign (+5px), joined to another by a
//   hyphen (1-2), or too large to write without an exponent.
// - The step fits the unit: 1 for px, % and whole unitless numbers; 0.1
//   for rem, em and unitless numbers written with a decimal point (1.5).
//   Shift is 10 times the step, Alt a tenth of it.
// - The result is rounded to 3 decimal places and keeps its unit. Nothing
//   is clamped: a negative margin is a value, and the browser ignores a
//   value a property does not take.
// - A spacing value is 1 to 4 parts, split at spaces outside parentheses,
//   as CSS reads them: all; top-bottom and sides; top, sides, bottom; top,
//   right, bottom, left. Anything else has no sides here, and neither has
//   a value marked !important (the mark is not a side).
// - One side is one part: a side's field holding two ("1px 2px") is not
//   written, since it would move the other sides or make five parts.

const NUMBER = /(?<![\w#.+-])-?(?:\d+\.?\d*|\.\d+)(?:[a-z%]+)?(?![\w.-])/gi;
/** Past this a number is written with an exponent, which CSS may not take. */
const LARGEST = 1e15;
const FINE_UNITS = new Set(["rem", "em", "lh", "rlh", "fr", "s"]);

const tidy = (value: number): string =>
  String(Math.round(value * 1000) / 1000).replace(/^-0$/, "0");

export interface Nudged {
  value: string;
  /** Where the number now is, to select it. */
  start: number;
  end: number;
}

/**
 * Step the number at `caret` (inside it or touching it) by one step up
 * (`by` 1) or down (-1). Null when the caret is on no number.
 */
export function nudge(
  value: string,
  caret: number,
  by: 1 | -1,
  size: "step" | "big" | "fine" = "step",
): Nudged | null {
  for (const match of value.matchAll(NUMBER)) {
    const start = match.index;
    const end = start + match[0].length;
    if (caret < start || caret > end) continue;
    // Inside var(--name-3) and the like there is no number to step.
    const before = value.slice(0, start);
    if (/var\([^)]*$/.test(before)) return null;
    const [, digits, unit = ""] = /^(-?[\d.]+)(.*)$/.exec(match[0])!;
    const fine =
      FINE_UNITS.has(unit.toLowerCase()) ||
      (unit === "" && digits!.includes("."));
    const step =
      (fine ? 0.1 : 1) * (size === "big" ? 10 : size === "fine" ? 0.1 : 1);
    const stepped = Number(digits) + by * step;
    if (!Number.isFinite(stepped) || Math.abs(stepped) >= LARGEST) return null;
    const next = tidy(stepped) + unit;
    return {
      value: before + next + value.slice(end),
      start,
      end: start + next.length,
    };
  }
  return null;
}

/** A value's parts, split at spaces outside parentheses. */
function parts(value: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let part = "";
  for (const char of value.trim()) {
    if (char === "(") depth++;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(char) && depth === 0) {
      if (part) found.push(part);
      part = "";
    } else part += char;
  }
  if (part) found.push(part);
  return found;
}

/** Top, right, bottom, left. */
export type Sides = [string, string, string, string];

/** The four sides a spacing value sets, or null when it is not 1 to 4 parts. */
export function sidesOf(value: string): Sides | null {
  const [a, b, c, d, ...more] = parts(value);
  if (a === undefined || more.length > 0) return null;
  if (value.includes("!")) return null;
  // A value with a slash or a comma is not a spacing value.
  if (/[\/,]/.test(value.replace(/\([^)]*\)/g, ""))) return null;
  if (b === undefined) return [a, a, a, a];
  if (c === undefined) return [a, b, a, b];
  if (d === undefined) return [a, b, c, b];
  return [a, b, c, d];
}

/** True when a side's field holds one part, or nothing (which is 0). */
export const isOneSide = (value: string): boolean =>
  parts(value).length <= 1 && !/[!\/,;]/.test(value.replace(/\([^)]*\)/g, ""));

/** Four sides as the shortest value that sets them. An empty side is 0. */
export function shorthandOf(sides: Sides): string {
  const [top, right, bottom, left] = sides.map(
    (side) => side.trim() || "0",
  ) as Sides;
  if (left !== right) return `${top} ${right} ${bottom} ${left}`;
  if (bottom !== top) return `${top} ${right} ${bottom}`;
  if (right !== top) return `${top} ${right}`;
  return top;
}
