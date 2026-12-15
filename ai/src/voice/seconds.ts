/**
 * Checking a voice provider's time limits given in seconds, so a setting that
 * cannot be used is told to the developer when the provider is made.
 */

/**
 * `seconds`, when it is a number more than 0. With `finite`, Infinity is
 * refused too. Anything else is a mistake the developer is told of: 0 would
 * end a session, or a ticket, at once.
 */
export function positiveSeconds(
  name: string,
  seconds: number,
  { finite = false }: { finite?: boolean } = {},
): number {
  if (
    typeof seconds !== "number" ||
    Number.isNaN(seconds) ||
    seconds <= 0 ||
    (finite && !Number.isFinite(seconds))
  ) {
    throw new TypeError(
      `${name} must be a${finite ? " finite" : ""} number of seconds, more than 0.`,
    );
  }
  return seconds;
}
