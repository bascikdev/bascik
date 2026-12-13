import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  MAX_FRAMES,
  PREVIEW_FRAME,
  addFrame,
  loadCanvas,
  placeBeside,
  placeFrame,
  reconcile,
  removeFrame,
  type Frame,
} from "./canvas.ts";
import { testProject } from "./test-project.ts";

const frame = (id: string, page: string, x = 0): Frame => ({
  id,
  page,
  x,
  y: 0,
  width: 1280,
  height: 800,
});

test("every page gets a frame, in a row, and the frames are saved", async () => {
  const project = testProject({
    "src/pages/index.html": "",
    "src/pages/about.html": "",
  });
  expect(await loadCanvas(project)).toEqual([
    frame("f1", "about.html", 0),
    frame("f2", "index.html", 1360),
  ]);
  expect(
    JSON.parse(readFileSync(join(project.root, "studio.json"), "utf8")).frames,
  ).toHaveLength(2);
});

test("a frame keeps its id when a page that sorts before it is added", async () => {
  const project = testProject({
    "src/pages/index.html": "",
    "src/pages/contact.html": "",
  });
  const before = await loadCanvas(project);
  writeFileSync(join(project.root, "src/pages/about.html"), "");
  const after = await loadCanvas(project);
  for (const frame of before) {
    expect(after.find((each) => each.id === frame.id)).toEqual(frame);
  }
  expect(after.find((each) => each.page === "about.html")?.id).toBe("f3");
});

test("a copy's frame is put beside its source, past what is already there", async () => {
  const project = testProject({
    "src/pages/a.html": "",
    "src/pages/b.html": "",
    "src/pages/c.html": "",
    "src/pages/z.html": "",
  });
  await loadCanvas(project);
  // z is on the second row; beside a is b, then c, then free space.
  const placed = await placeBeside(project, "z.html", "a.html");
  expect([placed.x, placed.y]).toEqual([4080, 0]);
  const beside = await placeBeside(project, "c.html", "z.html");
  expect([beside.x, beside.y]).toEqual([5440, 0]);
});

test("a frame whose page is gone is left out and its id is not given again", () => {
  const kept = reconcile(
    [frame("f1", "index.html"), frame("f2", "gone.html", 1360)],
    ["index.html", "new.html"],
  );
  expect(kept).toEqual([
    frame("f1", "index.html"),
    frame("f3", "new.html", 1360),
  ]);
});

test("a frame is added, placed and removed, and the file keeps it", async () => {
  const project = testProject({ "src/pages/index.html": "" });
  const phone = await addFrame(project, "index.html", {
    width: 375,
    height: 812,
  });
  expect(phone).toEqual({
    ...frame("f2", "index.html", 1360),
    width: 375,
    height: 812,
  });
  expect(await placeFrame(project, "f2", { x: -40, y: 900 })).toMatchObject({
    x: -40,
    y: 900,
    width: 375,
  });
  expect(
    JSON.parse(readFileSync(join(project.root, "studio.json"), "utf8")).frames,
  ).toHaveLength(2);
  await removeFrame(project, "f2");
  expect(await loadCanvas(project)).toEqual([frame("f1", "index.html")]);
});

test("changes made at once are all kept", async () => {
  const project = testProject({ "src/pages/index.html": "" });
  await Promise.all(
    Array.from({ length: 10 }, () => addFrame(project, "index.html")),
  );
  const ids = (await loadCanvas(project)).map((each) => each.id);
  expect(new Set(ids).size).toBe(11);
});

test("what cannot be done says why", async () => {
  const project = testProject({ "src/pages/index.html": "" });
  await expect(addFrame(project, "missing.html")).rejects.toThrow(
    "There is no page missing.html.",
  );
  await expect(placeFrame(project, "f9", { x: 1 })).rejects.toThrow(
    "There is no frame f9.",
  );
  await expect(removeFrame(project, "f1")).rejects.toThrow(/only frame/);
  await expect(placeFrame(project, "f1", { width: 50 })).rejects.toThrow(
    /width must be a whole number between 200 and 4000/,
  );
  await expect(placeFrame(project, "f1", { x: 1.5 })).rejects.toThrow(
    /x must be/,
  );
  await expect(placeFrame(project, "f1", { y: Number.NaN })).rejects.toThrow(
    /y must be/,
  );
  // A failed change does not stop the next one.
  expect(await placeFrame(project, "f1", { x: 5 })).toMatchObject({ x: 5 });
});

test.each([
  ["not json", /not JSON/],
  ['{"frames": 3}', /must be \{"frames"/],
  ['{"frames": [{"id": "x1", "page": "index.html"}]}', /cannot read/],
  [
    '{"frames": [{"id": "f1", "page": "index.html", "x": 0, "y": 0, "width": 9, "height": 800}]}',
    /cannot read/,
  ],
])(
  "a broken studio.json (%s) is reported, not reset",
  async (text, message) => {
    const project = testProject({ "src/pages/index.html": "" });
    writeFileSync(join(project.root, "studio.json"), text);
    await expect(loadCanvas(project)).rejects.toThrow(message);
    await expect(addFrame(project, "index.html")).rejects.toThrow(message);
    expect(readFileSync(join(project.root, "studio.json"), "utf8")).toBe(text);
  },
);

test("a fourth page starts a second row, so frames stay readable", () => {
  const frames = reconcile(
    [],
    ["a.html", "b.html", "c.html", "d.html", "e.html"],
  );
  expect(frames.map(({ x, y }) => [x, y])).toEqual([
    [0, 0],
    [1360, 0],
    [2720, 0],
    [0, 960],
    [1360, 960],
  ]);
});

test("the canvas holds at most MAX_FRAMES frames, and says so", async () => {
  const project = testProject({ "src/pages/index.html": "" });
  const frames = Array.from({ length: MAX_FRAMES }, (_, i) => ({
    id: `f${i + 1}`,
    page: "index.html",
    x: 0,
    y: i * 900,
    width: 375,
    height: 800,
  }));
  writeFileSync(join(project.root, "studio.json"), JSON.stringify({ frames }));
  await expect(addFrame(project, "index.html")).rejects.toThrow(
    `The canvas holds at most ${MAX_FRAMES} frames, and it has ${MAX_FRAMES}. Remove a frame first.`,
  );
});

test("a new frame takes the smallest free number, so frames never reach the article preview's", async () => {
  const project = testProject({ "src/pages/index.html": "" });
  const at = (id: string, y: number) => ({
    id,
    page: "index.html",
    x: 0,
    y,
    width: 375,
    height: 800,
  });
  writeFileSync(
    join(project.root, "studio.json"),
    JSON.stringify({ frames: [at("f1", 0), at("f3", 900)] }),
  );
  const added = await addFrame(project, "index.html");
  expect(added.id).toBe("f2");
});

test(`studio.json may not name a frame at or past the preview's number (${PREVIEW_FRAME})`, async () => {
  const project = testProject({ "src/pages/index.html": "" });
  writeFileSync(
    join(project.root, "studio.json"),
    JSON.stringify({
      frames: [
        {
          id: `f${PREVIEW_FRAME}`,
          page: "index.html",
          x: 0,
          y: 0,
          width: 375,
          height: 800,
        },
      ],
    }),
  );
  await expect(loadCanvas(project)).rejects.toThrow(
    "studio.json holds a frame the studio cannot read",
  );
});
