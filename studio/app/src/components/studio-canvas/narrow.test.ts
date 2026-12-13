import { expect, test } from "vitest";
import {
  focusFrame,
  layoutOf,
  NARROW_BELOW,
  offersPhone,
  restingOpen,
} from "./narrow.ts";

const frames = [
  { id: "f1", page: "404.html", width: 1280 },
  { id: "f2", page: "about.html", width: 1280 },
  { id: "f3", page: "index.html", width: 1280 },
];

test("under 1024 wide the inspector is a sheet; from 1024 a column", () => {
  expect(NARROW_BELOW).toBe(1024);
  expect(layoutOf(360)).toBe("sheet");
  expect(layoutOf(1023)).toBe("sheet");
  expect(layoutOf(1024)).toBe("side");
  expect(layoutOf(1920)).toBe("side");
});

test("with nothing selected the panel is closed in a narrow window, and as left beside the canvas", () => {
  expect(restingOpen("sheet", null)).toBe(false);
  expect(restingOpen("sheet", "open")).toBe(false);
  expect(restingOpen("side", null)).toBe(true);
  expect(restingOpen("side", "open")).toBe(true);
  expect(restingOpen("side", "closed")).toBe(false);
});

test("the focused frame: selected, else changed last, else the home page, else the first", () => {
  expect(focusFrame(frames, "f2", "f1")?.id).toBe("f2");
  expect(focusFrame(frames, null, "f1")?.id).toBe("f1");
  expect(focusFrame(frames, "gone", "gone")?.id).toBe("f3");
  expect(focusFrame(frames.slice(0, 2), null, null)?.id).toBe("f1");
  expect(focusFrame([], null, null)).toBeUndefined();
});

test("+ Phone is offered in a narrow window for a page with no phone frame, while there is room", () => {
  const index = frames[2];
  expect(offersPhone(frames, index, "sheet", 100)).toBe(true);
  expect(offersPhone(frames, index, "side", 100)).toBe(false);
  expect(offersPhone(frames, undefined, "sheet", 100)).toBe(false);
  expect(offersPhone(frames, index, "sheet", 3)).toBe(false);
  const withPhone = [...frames, { id: "f4", page: "index.html", width: 375 }];
  expect(offersPhone(withPhone, index, "sheet", 100)).toBe(false);
  // A tablet frame (768) is not a phone frame.
  const withTablet = [...frames, { id: "f4", page: "index.html", width: 768 }];
  expect(offersPhone(withTablet, index, "sheet", 100)).toBe(true);
});
