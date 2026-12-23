import { expect, test } from "vitest";
import { AskedOnce, SETTLE_MS } from "./asked-once.ts";

const press = (timeStamp: number, detail = 1) => ({ timeStamp, detail });

test("the press that asks, and a double click's second, are not the answer", () => {
  const asked = new AskedOnce();
  expect(asked.confirms(press(0))).toBe(false);
  expect(asked.confirms(press(SETTLE_MS - 1))).toBe(false);
  // A slow double click: the system still counts it as one.
  expect(asked.confirms(press(SETTLE_MS + 100, 2))).toBe(false);
  expect(asked.confirms(press(SETTLE_MS))).toBe(true);
});

test("the keyboard answers too, and a cleared question is asked again", () => {
  const asked = new AskedOnce();
  expect(asked.confirms(press(0, 0))).toBe(false);
  expect(asked.confirms(press(SETTLE_MS, 0))).toBe(true);
  asked.clear();
  expect(asked.confirms(press(5000))).toBe(false);
});
