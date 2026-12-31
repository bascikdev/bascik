import { expect, test } from "vitest";
import { zoomKey } from "./zoom.ts";

test("the browser's zoom keys zoom the canvas", () => {
  expect(["=", "+", "-", "_", "0", "s", "1"].map(zoomKey)).toEqual([
    "in",
    "in",
    "out",
    "out",
    "reset",
    null,
    null,
  ]);
});
