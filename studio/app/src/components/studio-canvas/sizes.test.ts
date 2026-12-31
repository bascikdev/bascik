import { expect, test } from "vitest";
import { missing, sizeOf, storedView, visible } from "./sizes.ts";

const frame = (page: string, width: number) => ({ page, width });

test("a frame's size is read from its width", () => {
  expect([320, 375, 480, 481, 768, 1023, 1024, 1280, 3840].map(sizeOf)).toEqual(
    [
      "phone",
      "phone",
      "phone",
      "tablet",
      "tablet",
      "tablet",
      "desktop",
      "desktop",
      "desktop",
    ],
  );
});

test("a stored view is used only when it is one of the four", () => {
  expect(storedView("phone")).toBe("phone");
  expect(storedView("all")).toBe("all");
  expect(storedView(null)).toBe("all");
  expect(storedView("watch")).toBe("all");
});

test("a view shows each page's frames at its size, and a page with none still shows", () => {
  const frames = [
    frame("index.html", 1280),
    frame("index.html", 375),
    frame("about.html", 1280),
  ];
  expect(visible(frames, "all")).toEqual(frames);
  expect(visible(frames, "phone")).toEqual([
    frame("index.html", 375),
    frame("about.html", 1280),
  ]);
  expect(visible(frames, "desktop")).toEqual([
    frame("index.html", 1280),
    frame("about.html", 1280),
  ]);
});

test("the frames to add give every page one at the size, or each size for all", () => {
  const frames = [frame("index.html", 1280), frame("about.html", 375)];
  expect(missing(frames, "phone")).toEqual([
    { page: "index.html", size: "phone" },
  ]);
  expect(missing(frames, "all")).toEqual([
    { page: "index.html", size: "tablet" },
    { page: "index.html", size: "phone" },
    { page: "about.html", size: "desktop" },
    { page: "about.html", size: "tablet" },
  ]);
  expect(missing([], "desktop")).toEqual([]);
});
