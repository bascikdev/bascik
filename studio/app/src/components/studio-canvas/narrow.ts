/**
 * The rules that give the canvas the room in a narrow window, the studio's
 * main use (a window beside the person's agent). Pure, so they are tested
 * without a browser (narrow.test.ts); studio-canvas.ts applies them.
 */

/**
 * Under this window width the window is "narrow". Measured: the inspector
 * is 352px (22rem) wide, and a 1280 frame needs 672px of canvas to be seen
 * whole at the readable zoom (view.ts, MIN_READABLE, 50%), so a side panel
 * leaves a readable desktop frame only from 352 + 672 = 1024px up.
 *
 * - From 1024 up the inspector is a column beside the canvas (at most
 *   352 / 1024 = 34.4% of the window's width), open unless the person
 *   closed it, which is remembered.
 * - Under 1024 it is a sheet under the canvas, 40% of the window's height
 *   at most, so a desktop frame keeps the window's whole width (at 720 a
 *   1280 frame shows at 54% instead of 26% beside a column). It is closed
 *   while nothing is selected; selecting something opens it.
 * - "Fit" shows every frame from 1024 up, and one frame's width under it.
 */
export const NARROW_BELOW = 1024;
/** Frames narrower than this are phone frames (`+ Phone` adds 375). */
export const PHONE_BELOW = 768;
/** The home page, which is "the first frame" when it has one. */
const HOME = "index.html";

export type Layout = "side" | "sheet";

export const layoutOf = (windowWidth: number): Layout =>
  windowWidth < NARROW_BELOW ? "sheet" : "side";

/** The localStorage key for the person's choice in the side layout. */
export const PANEL_KEY = "bascik-studio-panel";

/**
 * Whether the inspector is open while nothing is selected: in the side
 * layout, as the person last left it (open until they close it); in a
 * narrow window, closed, so the canvas gets the room.
 */
export const restingOpen = (layout: Layout, stored: string | null): boolean =>
  layout === "side" && stored !== "closed";

interface FrameLike {
  id: string;
  page: string;
  width: number;
}

/**
 * The frame "fit" shows in a narrow window, and that the "+ Phone" offer is
 * about: the selected frame, else the frame an agent changed last, else the
 * home page's first frame, else the first frame. O(frames).
 */
export function focusFrame<F extends FrameLike>(
  frames: readonly F[],
  selected: string | null,
  changed: string | null,
): F | undefined {
  return (
    frames.find((frame) => frame.id === selected) ??
    frames.find((frame) => frame.id === changed) ??
    preferred(frames)
  );
}

/** Of some frames, the home page's first, else the first. */
export const preferred = <F extends FrameLike>(
  frames: readonly F[],
): F | undefined => frames.find((frame) => frame.page === HOME) ?? frames[0];

/**
 * Offer `+ Phone` for the focused frame's page when the window is narrow,
 * that page has no frame under 768 wide, and the canvas has room for
 * another frame. O(frames).
 */
export function offersPhone(
  frames: readonly FrameLike[],
  focus: FrameLike | undefined,
  layout: Layout,
  maxFrames: number,
): boolean {
  return (
    layout === "sheet" &&
    focus !== undefined &&
    frames.length < maxFrames &&
    !frames.some(
      (frame) => frame.page === focus.page && frame.width < PHONE_BELOW,
    )
  );
}
