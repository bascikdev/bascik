/**
 * Trimming without a regular expression. `/\/+$/` and `/[\s.]+$/` rescan the
 * run they are in from every start position, so a long run of slashes or
 * spaces not at the end takes quadratic time. These walk back from the end
 * once.
 */

/** `text` without the characters at its end for which `drop` is true. */
export function trimEndWhile(
  text: string,
  drop: (character: string) => boolean,
): string {
  let end = text.length;
  while (end > 0 && drop(text[end - 1]!)) end--;
  return text.slice(0, end);
}

/** A base URL without its trailing slashes: `https://a.test//` → `https://a.test`. */
export const withoutTrailingSlashes = (url: string): string =>
  trimEndWhile(url, (character) => character === "/");
