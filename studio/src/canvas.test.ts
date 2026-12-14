import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  MAX_FRAMES,
  PREVIEW_FRAME,
  addFrame,
  loadCanvas,
  closeOtherPages,
  frameRoute,
  openPage,
  placeBeside,
  placeFrame,
  reconcile,
  removeFrame,
  upgradeFrames,
  type Frame,
} from "./canvas.ts";
import { placedByOldLayout } from "./canvas-upgrade.ts";
import { testProject } from "./test-project.ts";

const frame = (id: string, page: string, x = 0): Frame => ({
  id,
  page,
  x,
  y: 0,
  width: 1280,
  height: 800,
});

test("a new project opens on Home alone, and the file says version 3", async () => {
  const project = testProject({
    "src/pages/404.html": "",
    "src/pages/about.html": "",
    "src/pages/index.html": "",
  });
  expect(await loadCanvas(project)).toEqual([frame("f1", "index.html", 0)]);
  const file = JSON.parse(
    readFileSync(join(project.root, "studio.json"), "utf8"),
  );
  expect(file.version).toBe(3);
  expect(file.frames).toHaveLength(1);
});

test("with no Home, the canvas opens on the first page in R1 order, never a template", () => {
  expect(
    reconcile([], ["about.html", "blog/[slug]/index.html", "404.html"]),
  ).toEqual([frame("f1", "about.html")]);
  expect(reconcile([], ["blog/[slug]/index.html"])).toEqual([]);
  expect(reconcile([], [])).toEqual([]);
});

test("a page added later gets no frame, and the frames keep their ids", async () => {
  const project = testProject({
    "src/pages/index.html": "",
    "src/pages/contact.html": "",
  });
  const before = await loadCanvas(project);
  writeFileSync(join(project.root, "src/pages/about.html"), "");
  expect(await loadCanvas(project)).toEqual(before);
});

/** Six pages, as the old studio laid them: a frame each, in its old
    alphabetical order (Not found first), three to a row. */
const OLD_PAGES = [
  "404.html",
  "about.html",
  "blog/index.html",
  "contact.html",
  "index.html",
  "shop.html",
];
const oldLayout = (): Frame[] =>
  OLD_PAGES.map((page, i) => ({
    ...frame(`f${i + 1}`, page, (i % 3) * 1360),
    y: Math.floor(i / 3) * 960,
  }));
const oldProject = (frames: unknown[], version?: number) => {
  const project = testProject(
    Object.fromEntries(OLD_PAGES.map((page) => [`src/pages/${page}`, ""])),
  );
  writeFileSync(
    join(project.root, "studio.json"),
    JSON.stringify(version === undefined ? { frames } : { version, frames }),
  );
  return project;
};
const fileOf = (project: { root: string }) =>
  readFileSync(join(project.root, "studio.json"), "utf8");

test("the frozen old layout recognizes its own places, and nothing moved or resized", () => {
  expect(placedByOldLayout(oldLayout())).toEqual(OLD_PAGES.map(() => true));
  const layout = oldLayout();
  layout[1] = { ...layout[1]!, x: 1400 }; // moved
  layout[3] = { ...layout[3]!, width: 1000 }; // resized in place
  expect(placedByOldLayout(layout)).toEqual([
    true,
    false,
    true,
    false,
    true,
    true,
  ]);
  // A phone frame the old studio added after the six sits at the end.
  expect(
    placedByOldLayout([
      ...oldLayout(),
      { ...frame("f7", "index.html"), y: 1920, width: 375, height: 812 },
    ]).at(-1),
  ).toBe(true);
});

test("the frozen old layout: a page's only frame resized to a phone's size is the person's; a phone frame added beside it is the studio's", () => {
  const layout = oldLayout().slice(0, 3);
  // About resized in place to exactly 375 x 812.
  layout[1] = { ...layout[1]!, width: 375, height: 812 };
  expect(placedByOldLayout(layout)).toEqual([true, false, true]);
  // The old View's phone frame of 404.html, after the three.
  const phone = { ...frame("f4", "404.html"), y: 960, width: 375, height: 812 };
  expect(placedByOldLayout([...oldLayout().slice(0, 3), phone])).toEqual([
    true,
    true,
    true,
    true,
  ]);
});

test("the frozen old layout: a gap left by a deleted page, and a frame added after a move, are still the studio's", () => {
  // blog/index.html was deleted in the old studio: its frame left the file.
  const gap = oldLayout().filter((each) => each.page !== "blog/index.html");
  expect(placedByOldLayout(gap)).toEqual([true, true, true, true, true]);
  // The person dragged 404 away; the old studio then framed a new page
  // after the frames as they were.
  const layout = oldLayout().slice(0, 2);
  layout[0] = { ...layout[0]!, x: 300, y: 3000 };
  const added = { ...frame("f3", "contact.html", 1660), y: 3000 };
  expect(placedByOldLayout([...layout, added])).toEqual([false, true, true]);
});

test("R2a: a version 2 file that frames only some pages keeps them all, where they are", () => {
  const opened = [
    frame("f1", "index.html"),
    frame("f2", "about.html", 1360),
    { ...frame("f3", "shop.html", 2720), y: 300 },
  ];
  expect(upgradeFrames(opened, OLD_PAGES, 2)).toEqual([
    opened[0],
    opened[1],
    { ...opened[2], moved: true },
  ]);
  // The same frames in a version 1 file: only Home stays of the studio's.
  expect(upgradeFrames(opened, OLD_PAGES).map((each) => each.id)).toEqual([
    "f1",
    "f3",
  ]);
});

test("R2a: a move before the canvas loads upgrades the old file first, then moves the frame", async () => {
  const project = oldProject(oldLayout());
  expect(await placeFrame(project, "f5", { x: 10 })).toMatchObject({
    id: "f5",
    x: 10,
    y: 0,
    moved: true,
  });
  const file = JSON.parse(fileOf(project));
  expect(file.version).toBe(3);
  expect(file.frames.map((each: Frame) => each.id)).toEqual(["f5"]);
  // A frame the upgrade took off is named as gone.
  await expect(placeFrame(project, "f1", { x: 10 })).rejects.toThrow(
    "There is no frame f1.",
  );
});

test("studio.json with a moved that is not true or false cannot be read", async () => {
  const project = oldProject(
    [{ ...frame("f1", "index.html"), moved: "yes" }],
    3,
  );
  await expect(loadCanvas(project)).rejects.toThrow(
    "studio.json holds a frame the studio cannot read",
  );
});

test("R2a: an old canvas the studio laid out opens on Home alone, at the top left", async () => {
  const project = oldProject(oldLayout());
  expect(await loadCanvas(project)).toEqual([frame("f5", "index.html")]);
  const file = JSON.parse(fileOf(project));
  expect(file.version).toBe(3);
  expect(file.frames).toEqual([frame("f5", "index.html")]);
});

test("R2a: a frame the person moved or resized stays exactly where it is, marked moved; the rest are laid again", async () => {
  const layout = oldLayout();
  // The person dragged About far below, and made Contact narrower in place.
  layout[1] = { ...layout[1]!, x: 200, y: 5000 };
  layout[3] = { ...layout[3]!, width: 900 };
  const project = oldProject(layout, 2);
  const canvas = await loadCanvas(project);
  expect(canvas[0]).toMatchObject({ id: "f5", page: "index.html" });
  expect(canvas.slice(1)).toEqual([
    { ...layout[1], moved: true },
    { ...layout[3], moved: true },
  ]);
  // Home goes where placeNew puts it beside the person's frames, never on one.
  const home = canvas[0]!;
  for (const other of canvas.slice(1)) {
    const apart =
      home.x + home.width <= other.x ||
      other.x + other.width <= home.x ||
      home.y + home.height <= other.y ||
      other.y + other.height <= home.y;
    expect(apart).toBe(true);
  }
  expect(canvas.map((each) => each.page)).not.toContain("404.html");
});

test("R2a: a version 3 file is never upgraded, so the pages the person opened stay", async () => {
  const opened = [
    frame("f1", "index.html"),
    frame("f2", "404.html", 1360),
    { ...frame("f3", "about.html", 2720), moved: true as const },
  ];
  const project = oldProject(opened, 3);
  const text = fileOf(project);
  expect(await loadCanvas(project)).toEqual(opened);
  expect(fileOf(project)).toBe(text);
});

test("R2a: the upgrade is written once; loading again changes nothing", async () => {
  const layout = oldLayout();
  layout[0] = { ...layout[0]!, x: -3000 };
  const project = oldProject(layout);
  const first = await loadCanvas(project);
  const text = fileOf(project);
  expect(await loadCanvas(project)).toEqual(first);
  expect(fileOf(project)).toBe(text);
  // The person's Not found frame stays; Home is laid beside it.
  expect(first.map((each) => [each.id, each.moved])).toEqual([
    ["f5", undefined],
    ["f1", true],
  ]);
});

test("R2a: Home goes to the top left, or after the person's frames when that spot is theirs", () => {
  const layout = oldLayout();
  expect(upgradeFrames(layout, OLD_PAGES)[0]).toMatchObject({ x: 0, y: 0 });
  // The person put About over the top left.
  layout[1] = { ...layout[1]!, x: 40, y: 40, width: 900 };
  expect(upgradeFrames(layout, OLD_PAGES)).toEqual([
    { ...frame("f5", "index.html", 1020), y: 40 },
    { ...layout[1], moved: true },
  ]);
});

test("R2a: upgradeFrames, with no Home, keeps the opening page; with nothing the studio placed, keeps all", () => {
  expect(
    upgradeFrames(oldLayout(), ["about.html", "404.html"]).map(
      (each) => each.page,
    ),
  ).toEqual(["about.html"]);
  const theirs = [frame("f1", "about.html", 77)];
  expect(upgradeFrames(theirs, OLD_PAGES)).toEqual([
    { ...theirs[0], moved: true },
  ]);
});

test("moving or resizing a frame marks it the person's", async () => {
  const project = testProject({ "src/pages/index.html": "" });
  await loadCanvas(project);
  expect(await placeFrame(project, "f1", { width: 900 })).toMatchObject({
    moved: true,
  });
  expect(JSON.parse(fileOf(project)).frames[0].moved).toBe(true);
});

test("openPage adds a frame once; opening it again gives the same frame", async () => {
  const project = testProject({
    "src/pages/index.html": "",
    "src/pages/about.html": "",
  });
  await loadCanvas(project);
  const first = await openPage(project, "about.html");
  expect(first).toEqual({
    frame: frame("f2", "about.html", 1360),
    opened: true,
  });
  expect(await openPage(project, "about.html")).toEqual({
    frame: first.frame,
    opened: false,
  });
  await expect(openPage(project, "gone.html")).rejects.toThrow(
    "There is no page gone.html.",
  );
  await expect(openPage(project, "../x.html")).rejects.toThrow(
    /is not a page of this site/,
  );
  await expect(openPage(project, "about.html", "/elsewhere")).rejects.toThrow(
    "about.html is served at /about, not /elsewhere.",
  );
});

test("a template's frame shows one of its pages, by route", async () => {
  const project = testProject({
    "src/pages/index.html": "",
    "src/pages/blog/[slug]/index.html": "",
  });
  const { frame: post } = await openPage(
    project,
    "blog/[slug]/index.html",
    "/blog/hello-world/",
  );
  expect(post).toMatchObject({
    page: "blog/[slug]/index.html",
    route: "/blog/hello-world/",
  });
  expect(frameRoute(post)).toBe("/blog/hello-world/");
  await expect(openPage(project, "blog/[slug]/index.html")).rejects.toThrow(
    /makes many pages/,
  );
  await expect(
    openPage(project, "blog/[slug]/index.html", "/shop/hello/"),
  ).rejects.toThrow(/is not one of the pages/);
  // Another post is another frame; the same post is the same frame.
  const other = await openPage(project, "blog/[slug]/index.html", "/blog/b/");
  expect(other.opened).toBe(true);
  expect(
    (await openPage(project, "blog/[slug]/index.html", "/blog/hello-world/"))
      .opened,
  ).toBe(false);
  // A frame whose route its template can no longer make is left out.
  expect(
    reconcile(
      [
        frame("f1", "index.html"),
        { ...frame("f2", "blog/[slug]/index.html"), route: "/x/" },
      ],
      ["index.html", "blog/[slug]/index.html"],
    ),
  ).toEqual([frame("f1", "index.html")]);
});

test("Close other pages keeps only what the chosen frame shows", async () => {
  const project = testProject({
    "src/pages/index.html": "",
    "src/pages/about.html": "",
  });
  await loadCanvas(project);
  await openPage(project, "about.html");
  await addFrame(project, "about.html", { width: 375 });
  expect(await closeOtherPages(project, "f2")).toBe(1);
  expect((await loadCanvas(project)).map((each) => each.page)).toEqual([
    "about.html",
    "about.html",
  ]);
});

test("a copy's frame is put beside its source, past what is already there", async () => {
  const project = testProject({
    "src/pages/a.html": "",
    "src/pages/b.html": "",
    "src/pages/c.html": "",
    "src/pages/z.html": "",
  });
  writeFileSync(
    join(project.root, "studio.json"),
    JSON.stringify({
      version: 3,
      frames: [
        frame("f1", "a.html", 0),
        frame("f2", "b.html", 1360),
        frame("f3", "c.html", 2720),
        { ...frame("f4", "z.html"), y: 960 },
      ],
    }),
  );
  // z is on the second row; beside a is b, then c, then free space.
  const placed = await placeBeside(project, "z.html", "a.html");
  expect([placed.x, placed.y]).toEqual([4080, 0]);
  const beside = await placeBeside(project, "c.html", "z.html");
  expect([beside.x, beside.y]).toEqual([5440, 0]);
});

test("a copy of a page with no frame gets one, beside its source", async () => {
  const project = testProject({
    "src/pages/index.html": "",
    "src/pages/drafts/index-1.html": "",
  });
  await loadCanvas(project);
  const placed = await placeBeside(
    project,
    "drafts/index-1.html",
    "index.html",
  );
  expect(placed).toMatchObject({ id: "f2", x: 1360, y: 0 });
});

test("a frame whose page is gone is left out, and a new page gets none", () => {
  const kept = reconcile(
    [frame("f1", "index.html"), frame("f2", "gone.html", 1360)],
    ["index.html", "new.html"],
  );
  expect(kept).toEqual([frame("f1", "index.html")]);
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

test("an open page keeps its last frame, whatever else is open", async () => {
  const project = testProject({
    "src/pages/index.html": "",
    "src/pages/about.html": "",
  });
  await addFrame(project, "about.html");
  await expect(removeFrame(project, "f2")).rejects.toThrow(
    "f2 is the only frame of about.html.",
  );
  expect(await loadCanvas(project)).toHaveLength(2);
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

test("a fourth frame starts a second row, so frames stay readable", async () => {
  const project = testProject(
    Object.fromEntries(
      ["a", "b", "c", "d", "e"].map((name) => [`src/pages/${name}.html`, ""]),
    ),
  );
  await loadCanvas(project);
  for (const name of ["b", "c", "d", "e"])
    await openPage(project, `${name}.html`);
  expect((await loadCanvas(project)).map(({ x, y }) => [x, y])).toEqual([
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
