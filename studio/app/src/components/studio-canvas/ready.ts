/**
 * When a frame whose page has not said it is ready is loaded again. The
 * rule: after 2 seconds, then 4, then 8, RELOAD_TRIES times in all (about
 * half a minute); then never again, and the canvas says which page did not
 * load. A dev server that is still building answers its own placeholder,
 * which reloads itself; a page that never runs the studio's script (one
 * that removed it, or failed before it) would otherwise flash forever.
 */
export const RELOAD_TRIES = 5;

/** The wait before try `tries` (from 0), or null when there is none left. */
export const reloadDelay = (tries: number): number | null =>
  tries >= RELOAD_TRIES ? null : Math.min(2000 * 2 ** tries, 8000);

export const notReadyNote = (pages: string): string =>
  `${pages} did not finish loading. Check that the project's dev server is running, then reload the studio.`;
