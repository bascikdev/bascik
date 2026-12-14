// View as desktop, tablet or phone, or all sizes (the View menu). The
// rules:
// - A frame's size is read from its width: a phone up to 480 wide, a
//   tablet under 1024, a desktop from 1024 (names.ts `deviceName` names
//   the same widths).
// - Viewing at one size shows, for each page, its frames at that size. A
//   page with none at that size shows the frames it has, so no page ever
//   vanishes from the canvas; choosing the size from the menu first adds
//   the missing frames (`missing`), so this happens only when the canvas
//   is full or an add failed.
// - All sizes shows every frame, and choosing it adds whatever desktop,
//   tablet and phone frames the pages lack.
// - The choice is kept in the browser, per studio address.
import type { ViewSize } from "../../lib/menu.ts";

export type Size = Exclude<ViewSize, "all">;

export const SIZES: Record<Size, { width: number; height: number }> = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 768, height: 1024 },
  phone: { width: 375, height: 812 },
};

export const VIEW_SIZE_KEY = "bascik-studio-view-size";

export const sizeOf = (width: number): Size =>
  width <= 480 ? "phone" : width < 1024 ? "tablet" : "desktop";

interface Sized {
  page: string;
  width: number;
}

/** The view kept in the browser, or "all" when none (or a bad one) is. */
export function storedView(value: string | null): ViewSize {
  return value === "desktop" ||
    value === "tablet" ||
    value === "phone" ||
    value === "all"
    ? value
    : "all";
}

/** The frames shown at a view. O(frames). */
export function visible<F extends Sized>(frames: F[], view: ViewSize): F[] {
  if (view === "all") return frames;
  const hasSize = new Set(
    frames.filter((frame) => sizeOf(frame.width) === view).map((f) => f.page),
  );
  return frames.filter(
    (frame) => !hasSize.has(frame.page) || sizeOf(frame.width) === view,
  );
}

/**
 * The frames to add so every page has one at the view's size (or, for all
 * sizes, at each size), in page order, then size order. O(frames).
 */
export function missing(
  frames: Sized[],
  view: ViewSize,
): { page: string; size: Size }[] {
  const wanted: Size[] =
    view === "all" ? ["desktop", "tablet", "phone"] : [view];
  const have = new Set(
    frames.map((frame) => `${frame.page}\u0000${sizeOf(frame.width)}`),
  );
  const pages = [...new Set(frames.map((frame) => frame.page))];
  return pages.flatMap((page) =>
    wanted
      .filter((size) => !have.has(`${page}\u0000${size}`))
      .map((size) => ({ page, size })),
  );
}
