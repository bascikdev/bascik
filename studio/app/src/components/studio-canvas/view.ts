/**
 * The canvas's view: where the world sits in the window and how large it is
 * drawn. A world point p is drawn at p * scale + (x, y).
 */
export interface View {
  x: number;
  y: number;
  scale: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_SCALE = 0.05;
export const MAX_SCALE = 4;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** Zoom by `factor`, keeping the world point under `point` where it is. */
export function zoomAt(
  view: View,
  point: { x: number; y: number },
  factor: number,
): View {
  const scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
  const ratio = scale / view.scale;
  return {
    scale,
    x: point.x - (point.x - view.x) * ratio,
    y: point.y - (point.y - view.y) * ratio,
  };
}

/** The view that shows every box, centered, with a margin. Never above 1:1. */
export function fitView(
  boxes: readonly Box[],
  window: { width: number; height: number },
  margin = 48,
): View {
  if (boxes.length === 0 || window.width <= 0 || window.height <= 0) {
    return { x: margin, y: margin, scale: 1 };
  }
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  const scale = clamp(
    Math.min(
      (window.width - 2 * margin) / (right - left),
      (window.height - 2 * margin) / (bottom - top),
    ),
    MIN_SCALE,
    1,
  );
  return {
    scale,
    x: (window.width - (right - left) * scale) / 2 - left * scale,
    y: (window.height - (bottom - top) * scale) / 2 - top * scale,
  };
}

/**
 * How many title bands each box is drawn below its place, so no two frames
 * overlap. A frame's title sits above its page at one size on screen, so in
 * the world it is `band / scale` tall: taller than the gap between rows when
 * the canvas is zoomed out. The rule: a box is pushed down one band more
 * than the most any box wholly above it is pushed (above: its bottom at or
 * over this box's top, wherever it is across), and not at all with none
 * above. Boxes side by side on a row are pushed alike, so rows stay rows;
 * the vertical order never changes. O(boxes squared); a canvas holds at
 * most 100 frames.
 */
export function rowSteps(boxes: readonly Box[]): number[] {
  const steps = boxes.map(() => 0);
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a].y - boxes[b].y);
  for (const i of order) {
    for (const j of order) {
      if (boxes[j].y >= boxes[i].y) break;
      if (boxes[j].y + boxes[j].height <= boxes[i].y) {
        steps[i] = Math.max(steps[i], steps[j] + 1);
      }
    }
  }
  return steps;
}

/**
 * The view that shows every box with its title band (`band` px tall on
 * screen, whatever the zoom), the boxes pushed down by `steps` bands
 * (rowSteps), centered in the window with fitView's margin. The scale is
 * chosen with the bands kept out of the room, so all of it fits.
 */
export function fitRows(
  boxes: readonly Box[],
  steps: readonly number[],
  band: number,
  window: { width: number; height: number },
): View {
  if (boxes.length === 0) return fitView(boxes, window);
  const bands = Math.max(...steps) + 1;
  const fitted = fitView(boxes, {
    width: window.width,
    height: window.height - bands * band,
  });
  const scale = fitted.scale;
  const top = Math.min(
    ...boxes.map((box, i) => box.y * scale + steps[i] * band),
  );
  const bottom = Math.max(
    ...boxes.map(
      (box, i) => (box.y + box.height) * scale + (steps[i] + 1) * band,
    ),
  );
  return { scale, x: fitted.x, y: (window.height - (bottom - top)) / 2 - top };
}

/**
 * The smallest zoom a frame is fitted at: at 50% a page's 16px body text is
 * drawn 8 CSS px (16 device px on a 2x display), the smallest size its words
 * still read at; headings, buttons and layout read plainly. A 1280 frame
 * needs 640 + 2 × 16 = 672 px of canvas to be seen whole at it.
 */
export const MIN_READABLE = 0.5;
/** The margin around a frame fitted by its width. */
export const WIDTH_MARGIN = 16;

/**
 * The view that shows one box's whole width (its top at the top of the
 * window, with a margin), never above 1:1 and never under MIN_READABLE.
 * When the box is wider than the window at MIN_READABLE, its left edge is
 * at the margin and the rest is reached by panning.
 */
export function fitWidth(
  box: Box,
  window: { width: number },
  margin = WIDTH_MARGIN,
): View {
  const room = window.width - 2 * margin;
  const scale = clamp(room / box.width, MIN_READABLE, 1);
  const drawn = box.width * scale;
  const left = drawn <= room ? (window.width - drawn) / 2 : margin;
  return { scale, x: left - box.x * scale, y: margin - box.y * scale };
}

/** A view read back from storage, or null when it is not one. */
export function parseView(text: string | null): View | null {
  if (text === null) return null;
  try {
    const { x, y, scale } = JSON.parse(text) as View;
    return [x, y, scale].every(Number.isFinite) &&
      scale >= MIN_SCALE &&
      scale <= MAX_SCALE
      ? { x, y, scale }
      : null;
  } catch {
    return null;
  }
}
