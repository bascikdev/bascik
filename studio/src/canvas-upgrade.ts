/**
 * Whether a `studio.json` written before version 3 is still exactly as the
 * studio's old layout left it (canvas.ts states the rule it serves, R2a).
 * Such a file does not say who placed a frame, so this asks one question
 * of the whole file: does EVERY frame sit where the old layout put it, at
 * a size the studio gives? Only then is the canvas the studio's to lay out
 * again. One frame off, and the file is left exactly as it is: when in
 * doubt, the layout is the person's.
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
 * The sizes the studio gives: desktop 1280 x 800 (DEFAULT_SIZE) for any
 * frame; tablet 768 x 1024 and phone 375 x 812 (View's sizes,
 * app/.../studio-canvas/sizes.ts) only for a page that has a frame before
 * it in the file, as the old View added them beside a page's first frame.
 * A page's only frame at 375 x 812 was resized there by the person.
 */

interface Placed {
  page: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const OLD_GAP = 80;
const OLD_ROW_WIDTH = 3 * 1280 + 2 * OLD_GAP;

/** The old placeNew, unchanged. O(frames). */
function oldPlaceNew(
  frames: readonly Placed[],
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

const is = (frame: Placed, width: number, height: number): boolean =>
  frame.width === width && frame.height === height;

/**
 * True when every frame, in the file's order, sits exactly where the old
 * layout put it after the frames before it, at a size the studio gives.
 * O(frames squared): oldPlaceNew looks at every frame before; a canvas
 * holds at most MAX_FRAMES (100).
 */
export function laidOutByOldStudio(frames: readonly Placed[]): boolean {
  const seen = new Set<string>();
  return frames.every((frame, i) => {
    const sized =
      is(frame, 1280, 800) ||
      (seen.has(frame.page) && (is(frame, 768, 1024) || is(frame, 375, 812)));
    seen.add(frame.page);
    const at = oldPlaceNew(frames.slice(0, i), frame);
    return sized && frame.x === at.x && frame.y === at.y;
  });
}
