/**
 * Which frames of a `studio.json` written before version 3 the studio placed
 * itself. Such a file does not say who placed a frame, so this works it
 * out from where the frame is (canvas.ts states the rule it serves, R2a).
 *
 * The rule: a frame counts as placed by the studio only when it sits
 * exactly where the studio's old layout put it AND its size is one the
 * studio gives (desktop, tablet or phone). Anything else, the person (or
 * an agent's move_frame) moved or resized, and it stays where it is. When
 * in doubt a frame is the person's: a frame kept that the studio placed
 * costs a frame on the canvas; a frame the person placed, lost, costs
 * their layout.
 *
 * The old layout, frozen here so a later change to canvas.ts never changes
 * what an old file is judged against: from b31cc3e9 (Studio's first
 * commit) to bb44cab0^, `reconcile` gave each page without a frame one at
 * `placeNew(kept, DEFAULT_SIZE)` and `addFrame` gave a new frame
 * `placeNew(frames, size)`, both appended to the end of the list. So frame
 * i was placed at `placeNew(frames 0..i-1)`. `placeNew`, GAP and ROW_WIDTH
 * below are that code as it was (`git log -L '/^function placeNew/,/^}/:studio/src/canvas.ts'`
 * lists only b31cc3e9):
 *
 *     const GAP = 80;
 *     const ROW_WIDTH = 3 * 1280 + 2 * GAP;
 *     function placeNew(frames, size) {
 *       if (frames.length === 0) return { x: 0, y: 0, ...size };
 *       const y = Math.max(...frames.map((f) => f.y));
 *       const beside = frames.filter(
 *         (f) => f.y < y + size.height && f.y + f.height > y,
 *       );
 *       const right = Math.max(...beside.map((f) => f.x + f.width));
 *       if (right + GAP + size.width <= ROW_WIDTH) {
 *         return { x: right + GAP, y, ...size };
 *       }
 *       const bottom = Math.max(...frames.map((f) => f.y + f.height));
 *       return { x: 0, y: bottom + 2 * GAP, ...size };
 *     }
 *
 * A frame counts as the studio's when it is of a size the studio gives
 * and any one of these holds:
 *
 * 1. It sits where the old layout would have put it after the frames
 *    before it, at the places the old layout gave them (not where they are
 *    now): a person moving or resizing frame 2 does not make frame 3,
 *    placed before that, look moved.
 * 2. It sits where the old layout would have put it after the frames
 *    before it, where they are now: a frame the old studio added after a
 *    person moved one.
 * 3. It is desktop sized and sits on the old desktop grid (x 0, 1360 or
 *    2720; y a whole number of 960 rows): the old studio laid every page
 *    there, and a page deleted since leaves a gap that 1 and 2 cannot
 *    explain. A drag lands on one of those exact points only by chance.
 *
 * A tablet or phone frame counts only when its page has a frame before it
 * in the file: the old View added those beside a page's first frame, so
 * a page's only frame at 375 x 812 was resized there by the person.
 */

interface Placed {
  x: number;
  y: number;
  width: number;
  height: number;
}

const OLD_GAP = 80;
const OLD_ROW_WIDTH = 3 * 1280 + 2 * OLD_GAP;

/** The old placeNew, unchanged. O(frames). */
function oldPlaceNew(
  frames: Placed[],
  size: { width: number; height: number },
): { x: number; y: number } {
  if (frames.length === 0) return { x: 0, y: 0 };
  const y = Math.max(...frames.map((f) => f.y));
  const beside = frames.filter(
    (f) => f.y < y + size.height && f.y + f.height > y,
  );
  const right = Math.max(...beside.map((f) => f.x + f.width));
  if (right + OLD_GAP + size.width <= OLD_ROW_WIDTH) {
    return { x: right + OLD_GAP, y };
  }
  const bottom = Math.max(...frames.map((f) => f.y + f.height));
  return { x: 0, y: bottom + 2 * OLD_GAP };
}

/** The sizes the studio gives a frame itself: desktop (DEFAULT_SIZE), and
    the tablet and phone of View (app/.../studio-canvas/sizes.ts). */
const STUDIO_SIZES: readonly (readonly [number, number])[] = [
  [1280, 800],
  [768, 1024],
  [375, 812],
];

/**
 * For each frame, in the file's order: true when the studio placed it and
 * nobody moved or resized it since (the rules above). O(frames squared):
 * oldPlaceNew looks at every frame before; a canvas holds at most
 * MAX_FRAMES (100).
 */
export function placedByOldLayout(
  frames: readonly (Placed & { page: string })[],
): boolean[] {
  const expected: Placed[] = [];
  const seen = new Set<string>();
  return frames.map((frame, i) => {
    const desktop = frame.width === 1280 && frame.height === 800;
    const sized =
      desktop ||
      (seen.has(frame.page) &&
        STUDIO_SIZES.some(
          ([width, height]) => frame.width === width && frame.height === height,
        ));
    seen.add(frame.page);
    // A frame of a size the studio never gives was resized after it was
    // placed, most likely after the frames behind it were placed too (the
    // old studio framed every page at once): those were placed against
    // the desktop size it had then.
    const size = sized ? frame : { width: 1280, height: 800 };
    const at = oldPlaceNew(expected, size);
    expected.push({ ...at, width: size.width, height: size.height });
    const now = oldPlaceNew(frames.slice(0, i), size);
    const on = (place: { x: number; y: number }) =>
      frame.x === place.x && frame.y === place.y;
    const onGrid =
      desktop &&
      [0, 1360, 2720].includes(frame.x) &&
      frame.y >= 0 &&
      frame.y % 960 === 0;
    return sized && (on(at) || on(now) || onGrid);
  });
}
