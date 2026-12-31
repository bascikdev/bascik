/** Strings, and an address written without quotes: kept as they are. */
const KEPT = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\burl\([^"')]*\))/i;

/**
 * A CSS value written one way, however it was typed or a formatter wrote it:
 * the spaces CSS ignores, the zeros of a number, the case of a hex color and
 * of a unit, and which quotes. Two values that read the same after it mean the
 * same. The browser does as much for a value it can parse, but keeps one with
 * a `var()` in it as it was typed. O(length).
 */
export const tidyValue = (value: string): string =>
  value
    .split(KEPT)
    .map((piece, index) =>
      index % 2 === 1
        ? piece.replace(/^'([^"]*)'$/, '"$1"')
        : piece
            .replace(/#[0-9a-f]{3,8}\b/gi, (hex) => hex.toLowerCase())
            .replace(
              /(?<![\w.#]|[\w-]-)(\d*\.?\d+(?:e[+-]?\d+)?)([a-z]*)/gi,
              (_, number: string, unit: string) =>
                `${Number(number)}${unit.toLowerCase()}`,
            )
            .replace(/\s+/g, " ")
            .replace(/ ?([,*/]) ?/g, "$1")
            .replace(/\( /g, "(")
            .replace(/ \)/g, ")"),
    )
    .join("")
    .trim();
