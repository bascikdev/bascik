/** A field of the studio, or of a page: what is done in it is not about the
    element that is selected. */
export const FIELD = "input, select, textarea";
/** A field with typed text, which has an undo of its own. A list, a switch and
    a color have none. */
export const TEXT_FIELD = "textarea, input:not([type=color], [type=checkbox])";

/**
 * True when a key is pressed to write: a letter, a space, or one that selects
 * in a text or moves to its ends (Ctrl/Cmd+A, Home, End), wherever it lands,
 * since a text may not have been open for typing yet. On a button, or a name
 * that opens a menu, a space presses it and Home and End walk the menu.
 * (in-frame.js has the same rule for a page.)
 */
export function writes(event: KeyboardEvent): boolean {
  const { key, ctrlKey, metaKey, target } = event;
  if (ctrlKey || metaKey) return key.toLowerCase() === "a";
  if ([" ", "Home", "End"].includes(key))
    return !(target as Element).closest("button, summary");
  return key.length === 1;
}
