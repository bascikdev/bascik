/**
 * The line every change to the site stands in, and Undo and Redo with them.
 *
 * The rules:
 * - What the person asks for is done in the order it was asked for, wherever
 *   in the studio: each takes its place at once, and is sent when all before
 *   it are answered. So Undo takes back the last change asked for before it,
 *   and one asked for while it waits is made after it.
 * - Every way the studio has of writing a file of the site goes through
 *   `sendInPlace`, which needs a place in line. Moving a frame on the canvas
 *   is not a change to the site, and does not wait. Building the site changes
 *   none either, but is of the changes asked for before it (`allBefore`).
 * - What came before what is told by when it was asked for (`asked`), never
 *   by when it was answered: a change that waits was asked for before the
 *   refusal it waits for is heard of.
 * - Nothing waits for ever: a request is given up on after CHANGE_MS, and
 *   what holds a place leaves it, whatever happened.
 * - One line per window. Another window's changes meet these in the server
 *   (src/undo.ts).
 */

/** Said when a change to the site is saved, with when it was asked for. */
export const SAVED = "studio:saved";

/** How long a change may take (a save hook has 10 s a file, src/saves.ts). */
const CHANGE_MS = 60_000;

/** Said when no answer came: the file may be written or not. */
export const NO_ANSWER =
  "The studio's server did not answer, so the change may not be saved. Select the element again to see what the file has.";

export interface LinePlace {
  /** When it was taken, as `performance.now()` tells it. */
  asked: number;
  /** Its request has left: the server has it, whatever becomes of the window. */
  sent: boolean;
  /** Everything before it is answered. */
  turn: Promise<void>;
  /** Its own is answered, or not to be made: the next one's turn. */
  leave: () => void;
}

/** Each component's script has its own copy of this module, so the line is
    the window's: those in it, in order, and when all of them have left. */
declare global {
  var studioLine: { places: LinePlace[]; end: Promise<void> } | undefined;
}
const line = (globalThis.studioLine ??= { places: [], end: Promise.resolve() });

/** How many are in line, the one being answered too. */
export const inLine = (): number => line.places.length;
/** Something in line would be lost with the window. */
export const someUnsent = (): boolean => line.places.some(({ sent }) => !sent);
/** Nothing was asked for after it. */
export const isLast = (place: LinePlace): boolean =>
  line.places.at(-1) === place;

/** Take the next place in line. Whoever takes it must leave it. */
export function takePlace(): LinePlace {
  let open = (): void => undefined;
  const left = new Promise<void>((done) => (open = done));
  const place: LinePlace = {
    asked: performance.now(),
    sent: false,
    turn: line.end,
    leave: () => {
      line.places = line.places.filter((each) => each !== place);
      // The next turn is a task of its own, so whoever waited for this answer
      // has said what came of it by then (a refusal holds Undo back).
      setTimeout(open);
    },
  };
  line.end = place.turn.then(() => left);
  line.places.push(place);
  return place;
}

/** Run something in its place, and leave it. */
export async function inTurn<T>(
  run: (place: LinePlace) => Promise<T>,
  place = takePlace(),
): Promise<T> {
  await place.turn;
  try {
    return await run(place);
  } finally {
    place.leave();
  }
}

/** All that was asked for before now is answered. */
export const allBefore = (): Promise<void> => inTurn(async () => undefined);

/** `fetch`, in its place in line. Undo and Redo are sent with it. */
export function fetchInPlace(
  place: LinePlace,
  url: string,
  init: RequestInit,
): Promise<Response> {
  place.sent = true;
  return fetch(url, { ...init, signal: AbortSignal.timeout(CHANGE_MS) });
}

/** The same, for a request that saves a change to the site. */
export async function sendInPlace(
  place: LinePlace,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const response = await fetchInPlace(place, url, init);
  if (response.ok)
    document.dispatchEvent(new CustomEvent(SAVED, { detail: place.asked }));
  return response;
}

/** The same, for one that is known when it is asked for. */
export const sendChange = (url: string, init: RequestInit): Promise<Response> =>
  inTurn((place) => sendInPlace(place, url, init));
