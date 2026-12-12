import { expect, test } from "vitest";
import {
  fitView,
  fitWidth,
  MAX_SCALE,
  MIN_READABLE,
  MIN_SCALE,
  parseView,
  WIDTH_MARGIN,
  zoomAt,
} from "./view.ts";

test("zooming keeps the world point under the pointer where it is", () => {
  const view = { x: 40, y: -20, scale: 0.5 };
  const point = { x: 300, y: 200 };
  const worldBefore = {
    x: (point.x - view.x) / view.scale,
    y: (point.y - view.y) / view.scale,
  };
  const zoomed = zoomAt(view, point, 1.6);
  expect(zoomed.scale).toBeCloseTo(0.8);
  expect(worldBefore.x * zoomed.scale + zoomed.x).toBeCloseTo(point.x);
  expect(worldBefore.y * zoomed.scale + zoomed.y).toBeCloseTo(point.y);
});

test("zoom stops at its limits", () => {
  const view = { x: 0, y: 0, scale: 1 };
  expect(zoomAt(view, { x: 0, y: 0 }, 1000).scale).toBe(MAX_SCALE);
  expect(zoomAt(view, { x: 0, y: 0 }, 0.0001).scale).toBe(MIN_SCALE);
});

test("fit shows every box, centered, and never enlarges", () => {
  const boxes = [
    { x: 0, y: 0, width: 1280, height: 800 },
    { x: 1360, y: 0, width: 1280, height: 800 },
  ];
  const view = fitView(boxes, { width: 1000, height: 600 });
  expect(view.scale).toBeCloseTo((1000 - 96) / 2640);
  // The left margin equals the right one.
  expect(view.x).toBeCloseTo(1000 - (2640 * view.scale + view.x));
  expect(
    fitView([{ x: 0, y: 0, width: 200, height: 200 }], {
      width: 1000,
      height: 600,
    }).scale,
  ).toBe(1);
});

test("fit with nothing to show, or no room, is the plain view", () => {
  expect(fitView([], { width: 1000, height: 600 })).toEqual({
    x: 48,
    y: 48,
    scale: 1,
  });
  expect(
    fitView([{ x: 0, y: 0, width: 10, height: 10 }], { width: 0, height: 0 })
      .scale,
  ).toBe(1);
});

test("fitting one frame's width: whole and centered when it fits at 50% or more", () => {
  const box = { x: 1360, y: 40, width: 1280, height: 800 };
  const view = fitWidth(box, { width: 720 });
  expect(view.scale).toBeCloseTo((720 - 32) / 1280);
  // Centered across, its top at the margin.
  const left = box.x * view.scale + view.x;
  expect(left).toBeCloseTo(720 - (left + 1280 * view.scale));
  expect(box.y * view.scale + view.y).toBe(WIDTH_MARGIN);
});

test("fitting one frame's width never goes under 50%: the left edge shows, the rest pans", () => {
  const box = { x: 0, y: 0, width: 1280, height: 800 };
  for (const width of [360, 520, 640]) {
    const view = fitWidth(box, { width });
    expect(view.scale).toBe(MIN_READABLE);
    expect(view.x).toBe(WIDTH_MARGIN);
  }
  // 672 is the narrowest window that shows a 1280 frame whole at 50%.
  expect(fitWidth(box, { width: 672 }).scale).toBe(MIN_READABLE);
  expect(fitWidth(box, { width: 672 }).x).toBe(WIDTH_MARGIN);
});

test("fitting one frame's width never enlarges: a phone frame shows at 100%", () => {
  const view = fitWidth(
    { x: 0, y: 0, width: 375, height: 812 },
    { width: 720 },
  );
  expect(view.scale).toBe(1);
  expect(view.x).toBeCloseTo((720 - 375) / 2);
});

test.each([
  null,
  "",
  "{",
  "{}",
  '{"x":0,"y":0,"scale":0}',
  '{"x":"a","y":0,"scale":1}',
  '{"x":0,"y":0,"scale":99}',
])("a stored view of %j is not used", (text) => {
  expect(parseView(text)).toBeNull();
});

test("a stored view is read back", () => {
  expect(parseView('{"x":1,"y":2,"scale":0.5,"extra":true}')).toEqual({
    x: 1,
    y: 2,
    scale: 0.5,
  });
});
