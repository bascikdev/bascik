/**
 * @module raw-text
 * The text of a `<style>` or `<script>` element Bascik writes.
 *
 * HTML reads both as raw text: nothing is decoded, and the first `</style`
 * or `</script` ends the element, inside a string, a comment or a `url()`
 * too. A script that holds `<!--` and then `<script` has the opposite
 * problem: its own end tag no longer ends it.
 *
 * One rule covers both languages: write the `s` of the tag name as an
 * escape. CSS and JavaScript both read an escaped letter as the letter in a
 * string, a name, an unquoted `url()` (CSS), a template and a regular
 * expression (JavaScript), and in a comment it does not matter. So nothing
 * here needs to know where in the code the text stands. `<\/style` would
 * not do: outside a string or a `url()`, `\/` is part of a name.
 *
 * The exception is JavaScript that reads its own source: `String.raw`,
 * another tag function's `raw`, a regular expression's `source`, and a
 * function's `toString()` show the escape.
 */
import { findScriptEnd } from "./html-scanner.ts";

/** `</style` as the browser reads it, or at the end, where text may follow. */
const STYLE_END = /<\/(s)(?=tyle(?:[\t\n\f\r />]|$))/gi;

/** The same for a script: `</script` at the end of a comment can meet its `</script>` with nothing between. */
const SCRIPT_END = /<\/script(?:[\t\n\f\r />]|$)/i;
const SCRIPT_TAG = /<(\/?)(s)(?=cript(?:[\t\n\f\r />]|$))/gi;

/** `css` as the text of a `<style>`: the same styles, with no `</style` in it. */
export const styleText = (css: string): string =>
  css.replace(STYLE_END, (_match, s: string) =>
    s === "s" ? "</\\73" : "</\\53",
  );

/** `js` as the text of a `<script>`: the same code, ending at its own end tag. */
export const scriptText = (js: string): string => {
  const endsAtItsOwnTag =
    !SCRIPT_END.test(js) &&
    findScriptEnd(`${js}\n</script>`, 0) === js.length + 1;
  if (endsAtItsOwnTag) return js;
  return js.replace(
    SCRIPT_TAG,
    (_match, slash: string, s: string) =>
      `<${slash}${s === "s" ? "\\u0073" : "\\u0053"}`,
  );
};
