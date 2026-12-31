/**
 * What a person's own changes did to the places of a file's elements, so
 * what they do on a page drawn just before their own save still reaches the
 * element they see. An element is known by its line and column in the text
 * its page was drawn from; a change made on the canvas says exactly where
 * every element of that text is in the new one.
 *
 * The rules:
 * - Only the same person's changes on the canvas are followed, one after
 *   another, from the version a page was drawn from to the file's own. Any
 *   other change in between (an agent's, an editor's, another person's)
 *   breaks the line, and the element is refused. A whole file saved in the
 *   source editor says nothing of its elements: they are refused too. A file
 *   found with a text the last change neither began from nor made was changed
 *   by someone else: what was kept for it is forgotten.
 * - What a person's panel shows may be older than their own changes too (an
 *   Undo). A value a style had before them is not someone else's (`oursSince`),
 *   nor is an article, an entry or a source file whose save they took back
 *   (`onlyUndoneSince`).
 * - An element that a change took out, or that cannot be told for certain in
 *   the new text, is not followed: refused, never guessed.
 * - Kept in the studio's server, the newest MAX_CHANGES of each file; they
 *   end with it.
 */
import {
  hasPlace,
  parseSource,
  textHash,
  walk,
  type SourceElement,
} from "./source.ts";

/** A place in a file as its marks write it: `9:7`, the line and column. */
type Place = string;

interface OwnChange {
  /** The versions it began from and made. */
  from: string;
  to: string;
  /** The text it began from, which the history of undo.ts holds too. */
  before: string;
  /** Where each element of the old text is in the new one. */
  places: Map<Place, Place>;
  /** It took a change back (making it again, Redo, does not). */
  undo: boolean;
  /** True once the file was found with it. Until then it may still be being
   * written, and the file as it was before is no one else's change. */
  found: boolean;
}

const MAX_CHANGES = 100;
/** Each person's changes to each file, in order: each began from the version
 * the one before it made. */
const changes = new Map<string, OwnChange[]>();
const keyOf = (person: string, path: string): string =>
  JSON.stringify([person, path]);

/** A person's changes to a file that has a version now. */
function changesTo(person: string, path: string, now: string): OwnChange[] {
  const key = keyOf(person, path);
  const made = changes.get(key) ?? [];
  const last = made.at(-1);
  if (!last) return made;
  if (last.to === now) last.found = true;
  if (last.to === now || (last.from === now && !last.found)) return made;
  changes.delete(key);
  return [];
}

function keep(person: string, path: string, change: OwnChange): void {
  const made = changesTo(person, path, change.from);
  // The last one began here too: it was never written.
  if (made.at(-1)?.to !== change.from) made.pop();
  made.push(change);
  if (made.length > MAX_CHANGES) made.shift();
  changes.set(keyOf(person, path), made);
}

/**
 * The marked elements of a new text, in its order, given those of the old:
 * each is the old one it was, or null for one that is new.
 */
export type Arrange = (old: SourceElement[]) => (SourceElement | null)[];

/** The marked elements in the order of the text, each with its place, and the
 * build scripts, which draw something where they are. One pass: O(length). */
export function placed(
  html: string,
): { element: SourceElement; place: Place }[] {
  let line = 1;
  let lineStart = html.startsWith("\uFEFF") ? 1 : 0;
  // Looked for once a line, however many elements are on it.
  let lineEnd = html.indexOf("\n");
  return [...walk(parseSource(html))].filter(hasPlace).map((element) => {
    while (lineEnd !== -1 && lineEnd < element.start) {
      lineStart = lineEnd + 1;
      lineEnd = html.indexOf("\n", lineStart);
      line++;
    }
    return { element, place: `${line}:${element.start - lineStart + 1}` };
  });
}

/**
 * Remember a change a person is about to make to a file. Told before the
 * file is written, so it is known by the time anyone can read the new text;
 * when the write then fails, no file has the new version and it is unused.
 */
export function rememberChange(
  person: string,
  path: string,
  before: string,
  after: string,
  arrange: Arrange,
): void {
  const old = placed(before);
  const now = placed(after);
  const arranged = arrange(old.map(({ element }) => element));
  // The new text is not what the change says it is: nothing is followed.
  if (arranged.length !== now.length) return;
  const was = new Map(old.map(({ element, place }) => [element, place]));
  const places = new Map<Place, Place>();
  arranged.forEach((element, index) => {
    if (element) places.set(was.get(element)!, now[index]!.place);
  });
  keep(person, path, {
    from: textHash(before),
    to: textHash(after),
    before,
    places,
    undo: false,
    found: false,
  });
}

/** Remember that a person is about to save a whole file: that it was theirs,
 * and nothing of its elements. */
export function rememberSave(
  person: string,
  path: string,
  before: string,
  after: string,
): void {
  keep(person, path, {
    from: textHash(before),
    to: textHash(after),
    before,
    places: new Map(),
    undo: false,
    found: false,
  });
}

/** Remember that a person took a change back, or made it again: the way back
 * of one remembered. Several taken back as one are not followed. */
export function rememberUndo(
  person: string,
  path: string,
  before: string,
  after: string,
): void {
  const from = textHash(before);
  const to = textHash(after);
  const made = changes
    .get(keyOf(person, path))
    ?.findLast((each) => each.from === to && each.to === from);
  if (!made) return;
  const places = new Map([...made.places].map(([old, now]) => [now, old]));
  const undo = !made.undo;
  keep(person, path, { from, to, before, places, undo, found: true });
}

/** A person's own changes from one version of a file to the one it has now,
 * in order; null when anything else changed it in between. */
function changesSince(
  person: string,
  path: string,
  from: string,
  now: string,
): OwnChange[] | null {
  const made = changesTo(person, path, now);
  if (from === now) return [];
  const end = made.findLastIndex((each) => each.to === now) + 1;
  const start = made.findLastIndex(
    (each, index) => index < end && each.from === from,
  );
  return start === -1 ? null : made.slice(start, end);
}

/** Where the element at a place in a version of a file is in the one it has
 * now, or null. */
export function followPlace(
  person: string,
  path: string,
  place: Place,
  from: string,
  now: string,
): Place | null {
  const since = changesSince(person, path, from, now);
  if (since === null) return null;
  return since.reduce<Place | null>(
    (at, { places }) => (at === null ? null : (places.get(at) ?? null)),
    place,
  );
}

/** The text a file had in a version of it, when all that changed it since is
 * this person's own; else null. */
export const textAt = (
  person: string,
  path: string,
  version: string,
  now: string,
): string | null =>
  changesSince(person, path, version, now)?.[0]?.before ?? null;

/** Whether only this person changed a file, as it is now, since a text of it
 * that `had` is true of. O(their changes to it), each looked at once. */
export function oursSince(
  person: string,
  path: string,
  now: string,
  had: (before: string) => boolean,
): boolean {
  const made = changesTo(person, path, now);
  const end = made.findLastIndex((each) => each.to === now) + 1;
  return made.slice(0, end).some(({ before }) => had(before));
}

/** Whether all that happened to a file since a version of it is that this
 * person took their own changes back. Not that they saved it, or made a save
 * again: from another window, that is a text this one does not show. */
export const onlyUndoneSince = (
  person: string,
  path: string,
  version: string,
  now: string,
): boolean =>
  changesSince(person, path, version, now)?.every(({ undo }) => undo) ?? false;
