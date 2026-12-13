import { expect, test } from "vitest";
import { markFile, movesFor } from "./moves.ts";

const labels = (place: Parameters<typeof movesFor>[0]) =>
  movesFor(place).map((move) =>
    `${move.by} ${move.label} ${move.blocked}`.trim(),
  );

test("moves say where the element goes on screen", () => {
  expect(labels({ axis: "column", first: false, last: false })).toEqual([
    "-1 Move up",
    "1 Move down",
  ]);
  expect(labels({ axis: "row", first: false, last: false })).toEqual([
    "-1 Move left",
    "1 Move right",
  ]);
  expect(labels({ axis: "row-rtl", first: false, last: false })).toEqual([
    "-1 Move right",
    "1 Move left",
  ]);
});

test("a move that cannot be made says why", () => {
  expect(labels({ axis: "row", first: true, last: true })).toEqual([
    "-1 Move left It is already the first.",
    "1 Move right It is already the last.",
  ]);
  expect(movesFor(null).every((move) => move.blocked !== "")).toBe(true);
});

test("a mark names its file and line", () => {
  expect(markFile("src/pages/index.html:12:5")).toEqual({
    file: "src/pages/index.html",
    line: 12,
  });
  expect(markFile("../components/a-b/a-b.html:3:1")).toEqual({
    file: "../components/a-b/a-b.html",
    line: 3,
  });
});
