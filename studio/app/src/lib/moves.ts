/**
 * What the move controls say, from how the element sits among its
 * siblings (in-frame.js `placeOf`). The rule: down a column they read
 * "Move up" and "Move down"; across a row "Move left" and "Move right",
 * mirrored for right-to-left text, so each says where the element goes on
 * screen. `by` is the step in the source: -1 before the sibling before it,
 * 1 after the one after it. With no place (drawn more than once, or not
 * yet read) they read "Move up" and "Move down" and are not offered.
 */
export interface Place {
  axis: "row" | "row-rtl" | "column";
  first: boolean;
  last: boolean;
}

export interface Move {
  by: -1 | 1;
  label: string;
  /** The arrow's direction, for its icon. */
  arrow: "up" | "down" | "left" | "right";
  /** Why it cannot be used now, or "" when it can. */
  blocked: string;
}

export function movesFor(place: Place | null | undefined): [Move, Move] {
  const [back, ahead]: ["up" | "left" | "right", "down" | "right" | "left"] =
    place?.axis === "row"
      ? ["left", "right"]
      : place?.axis === "row-rtl"
        ? ["right", "left"]
        : ["up", "down"];
  const name = (arrow: string) => `Move ${arrow}`;
  const none =
    "It is drawn more than once on this page, so it has no one place.";
  return [
    {
      by: -1,
      label: name(back),
      arrow: back,
      blocked: !place ? none : place.first ? "It is already the first." : "",
    },
    {
      by: 1,
      label: name(ahead),
      arrow: ahead,
      blocked: !place ? none : place.last ? "It is already the last." : "",
    },
  ];
}

/** An element's file and line from its mark (`src/pages/a.html:12:5`). */
export function markFile(at: string): { file: string; line: number } {
  const match = /^(.*):(\d+):\d+$/.exec(at);
  return match
    ? { file: match[1]!, line: Number(match[2]) }
    : { file: at, line: 1 };
}

/** An arrow icon's path, in a 16 × 16 box. */
export const ARROW: Record<Move["arrow"], string> = {
  up: "M8 13V3M3.5 7.5 8 3l4.5 4.5",
  down: "M8 3v10M3.5 8.5 8 13l4.5-4.5",
  left: "M13 8H3M7.5 3.5 3 8l4.5 4.5",
  right: "M3 8h10M8.5 3.5 13 8l-4.5 4.5",
};
