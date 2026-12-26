/**
 * A warning printed once per run, whichever thread finds it.
 *
 * Each page worker has its own copy of every module, so a `Set` in the module
 * that warns would repeat the warning once per worker. A worker hands the
 * warning to the main thread instead ({@link installWarnOnceRelay},
 * {@link WARN_ONCE_RELAY_KEY}), which prints the first one for each key.
 */

export interface OnceWarning {
  key: string;
  message: string;
}

/** The property of a worker message that carries a {@link OnceWarning}. */
export const WARN_ONCE_RELAY_KEY = "bascik:warn-once";

const warned = new Set<string>();
let relay: ((warning: OnceWarning) => void) | null = null;

/** Print `message` unless a warning with the same `key` was printed before. */
export const warnOnce = (key: string, message: string): void => {
  if (warned.has(key)) return;
  warned.add(key);
  if (relay) relay({ key, message });
  else console.warn(message);
};

/** In a page worker: send warnings to the main thread instead of printing them here. */
export const installWarnOnceRelay = (
  send: (warning: OnceWarning) => void,
): void => {
  relay = send;
};

/** Test-only: forget every printed warning and the relay. */
export const __resetWarnOnceForTests = (): void => {
  warned.clear();
  relay = null;
};
