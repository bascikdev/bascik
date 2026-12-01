/**
 * @module source-file-markers
 *
 * The comments component expansion wraps around each page and component
 * instance, `<!--bascik-source-file:…-->` and `<!--bascik-source-file-end:…-->`,
 * so a diagnostic can name the file a usage was written in. Expansion strips
 * them before it returns, so they never reach output.
 *
 * Each marker carries a nonce that is random per process (per Worker isolate
 * at request time) and never written anywhere. Build script output is HTML
 * Bascik did not write: a marker-shaped comment printed in it is text, and
 * the strip must never remove it. Removing one would close the text around it
 * up, so `<scr<!--bascik-source-file:x-->ipt data-bascik-build>` would become
 * a build script. Only markers with this process's nonce are read or
 * stripped.
 *
 * This module must stay portable (component-expansion-core.ts imports it):
 * no `node:*` imports, no `process`, no `Buffer`. The nonce is drawn on first
 * use, never at import: a Worker may not generate random values in its global
 * scope.
 */

let nonce: string | undefined;

/** This process's marker nonce: 24 lowercase hex characters, drawn on first use. */
export const sourceFileMarkerNonce = (): string => {
  if (nonce === undefined) {
    const bytes = new Uint8Array(12);
    globalThis.crypto.getRandomValues(bytes);
    nonce = Array.from(bytes, (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  }
  return nonce;
};

/** What every start marker begins with. */
export const sourceFileStartPrefix = (): string =>
  `<!--bascik-source-file:${sourceFileMarkerNonce()}:`;

/** What every end marker begins with. */
export const sourceFileEndPrefix = (): string =>
  `<!--bascik-source-file-end:${sourceFileMarkerNonce()}:`;

/** The marker that opens `filePath`'s text. */
export const sourceFileStart = (filePath: string): string =>
  `${sourceFileStartPrefix()}${filePath}-->`;

/** The marker that closes `filePath`'s text. */
export const sourceFileEnd = (filePath: string): string =>
  `${sourceFileEndPrefix()}${filePath}-->`;

let markerRe: RegExp | undefined;

/**
 * A start (group 1: the file) or end (group 2) marker with this process's
 * nonce. Global: use it with `matchAll`.
 */
const sourceFileMarkerRe = (): RegExp =>
  (markerRe ??= new RegExp(
    `<!--bascik-source-file:${sourceFileMarkerNonce()}:(.*?)-->|<!--bascik-source-file-end:${sourceFileMarkerNonce()}:(.*?)-->`,
    "g",
  ));

/**
 * The file of the innermost source-file marker open at `index` in `html`, or
 * `fallback` when none is: the page or the component template the text at
 * `index` was written in. An end marker closes the latest open marker of its
 * file, or the latest one when none matches.
 */
export const sourceFileOpenAt = (
  html: string,
  index: number,
  fallback: string,
): string => {
  const stack: string[] = [];
  for (const match of html.slice(0, index).matchAll(sourceFileMarkerRe())) {
    if (match[1] !== undefined) stack.push(match[1]);
    else {
      const at = stack.lastIndexOf(match[2]);
      if (at !== -1) stack.splice(at, 1);
      else stack.pop();
    }
  }
  return stack[stack.length - 1] || fallback;
};
