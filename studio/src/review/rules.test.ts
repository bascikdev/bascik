import { describe, expect, test } from "vitest";
import {
  clippedText,
  contrast,
  contrastRatio,
  detect,
  fieldsWithoutName,
  group,
  imagesWithoutAlt,
  isLarge,
  linesOf,
  overlaps,
  pageOverflow,
  pastViewport,
  RULE_ORDER,
  sourceOf,
  targetSize,
  uncheckedContrast,
  wrappedRows,
  defaultControls,
  selectArrows,
  themeSwitches,
  navNoCollapse,
  longLines,
  edgeContent,
  MAX_LINE_CHARACTERS,
  EDGE_SHARE,
  type Defect,
  type Rect,
  type Snapshot,
  type Spot,
} from "./rules.ts";

const spot = (overrides: Partial<Spot> = {}): Spot => ({
  at: "src/pages/index.html:10:7",
  own: true,
  usedAt: null,
  tag: "div",
  text: "",
  path: "1.0",
  ...overrides,
});

const snapshot = (overrides: Partial<Snapshot> = {}): Snapshot => ({
  width: 360,
  clientWidth: 360,
  scrollWidth: 360,
  pastViewport: [],
  texts: [],
  rows: [],
  overlaps: [],
  targets: [],
  colors: [],
  colorsLeftOut: 0,
  images: [],
  unnamed: [],
  headers: [],
  plainButtons: [],
  nativeArrowSelects: [],
  themeSwitches: [],
  longLines: [],
  edgeContent: [],
  ...overrides,
});

const rect = (x: number, y: number, width: number, height: number): Rect => ({
  x,
  y,
  width,
  height,
});

test("page-overflow: the document is wider than the window", () => {
  expect(pageOverflow(snapshot({ scrollWidth: 500 }))).toEqual([
    {
      rule: "page-overflow",
      width: 360,
      spot: null,
      fact: "the page is 500px wide in a 360px window",
      key: "page-overflow",
    },
  ]);
  expect(pageOverflow(snapshot({ scrollWidth: 360 }))).toEqual([]);
});

test("past-viewport: the outermost element only; clipped and moved-off-screen elements are let through", () => {
  const past = (path: string, extra: object = {}) => ({
    ...spot({ path, tag: "div" }),
    rect: rect(0, 0, 500, 40),
    clippedByAncestor: false,
    offscreenOnPurpose: false,
    ...extra,
  });
  const found = pastViewport(
    snapshot({
      pastViewport: [
        past("1.0"),
        past("1.0.2"),
        past("1.3", { clippedByAncestor: true }),
        past("1.4", {
          offscreenOnPurpose: true,
          rect: rect(-9999, 0, 100, 20),
        }),
      ],
    }),
  );
  expect(found.map((each) => each.spot?.path)).toEqual(["1.0"]);
  expect(found[0]!.fact).toBe(
    "<div> is 500px wide and ends 140px past the right edge of a 360px window",
  );
  const left = pastViewport(
    snapshot({ pastViewport: [past("1.0", { rect: rect(-30, 0, 200, 20) })] }),
  );
  expect(left[0]!.fact).toBe(
    "<div> starts 30px before the left edge of the window",
  );
});

test("text-clipped: content wider or taller than a box that hides it; an ellipsis or line clamp is intended; scrolling is not clipping", () => {
  const text = (extra: object) => ({
    ...spot({ tag: "h2", text: "Practical Type Systems" }),
    scrollWidth: 300,
    clientWidth: 200,
    scrollHeight: 20,
    clientHeight: 20,
    overflowX: "hidden",
    overflowY: "hidden",
    intended: false,
    ...extra,
  });
  const rules = (extra: object) =>
    clippedText(snapshot({ texts: [text(extra)] })).map((each) => each.rule);
  expect(rules({})).toEqual(["text-clipped"]);
  expect(rules({ overflowX: "clip" })).toEqual(["text-clipped"]);
  expect(rules({ intended: true })).toEqual([]);
  expect(rules({ overflowX: "auto", overflowY: "auto" })).toEqual([]);
  // Taller than a box that hides it.
  expect(
    rules({
      scrollWidth: 200,
      scrollHeight: 60,
      overflowX: "visible",
      overflowY: "hidden",
    }),
  ).toEqual(["text-clipped"]);
  // Wider than its box while visible: it runs out.
  expect(rules({ overflowX: "visible", overflowY: "visible" })).toEqual([
    "text-overflow",
  ]);
  // Taller while visible is not reported (glyphs past a tight line height).
  expect(
    rules({
      scrollWidth: 200,
      scrollHeight: 60,
      overflowX: "visible",
      overflowY: "visible",
    }),
  ).toEqual([]);
  // 1px is rounding.
  expect(rules({ scrollWidth: 201 })).toEqual([]);
  expect(clippedText(snapshot({ texts: [text({})] }))[0]!.fact).toBe(
    "<h2> “Practical Type Systems” is cut off: content 300×20px, box 200×20px",
  );
});

test("the lines of a row: a child joins a line it overlaps in height", () => {
  expect(
    linesOf([rect(0, 0, 100, 32), rect(108, 0, 100, 32), rect(0, 40, 100, 32)]),
  ).toEqual([2, 1]);
  // Centered children of different heights are one line.
  expect(linesOf([rect(0, 0, 100, 40), rect(108, 10, 100, 20)])).toEqual([2]);
  expect(linesOf([])).toEqual([]);
});

test("wrapped-row: controls on more than one line, or a control orphaned on the last line", () => {
  const child = (x: number, y: number, width = 128, control = true) => ({
    ...rect(x, y, width, 32),
    control,
  });
  const row = (children: ReturnType<typeof child>[], contentWidth = 360) => ({
    ...spot({ tag: "menu" }),
    contentWidth,
    children,
  });
  const found = (rows: ReturnType<typeof row>[]) =>
    wrappedRows(snapshot({ rows })).map((each) => each.fact);
  // Three buttons, two on the first line and one on the second.
  expect(found([row([child(0, 0), child(136, 0), child(0, 40)])])).toEqual([
    "3 items in a 360px row sit on 2 lines (2 + 1), the last control alone on its line",
  ]);
  // Controls 1 + 1: every one a control, so a wrap.
  expect(found([row([child(0, 0), child(0, 40)])])).toEqual([
    "2 controls in a 360px row sit on 2 lines (1 + 1)",
  ]);
  // Stacked on purpose: each as wide as the row.
  expect(found([row([child(0, 0, 360), child(0, 40, 360)])])).toEqual([]);
  // One line.
  expect(found([row([child(0, 0), child(136, 0)])])).toEqual([]);
  // A header: a link and a nav on the first line, the toggle alone below.
  expect(
    found([
      row([child(0, 0, 100), child(116, 0, 200, false), child(0, 40, 100)]),
    ]),
  ).toEqual([
    "3 items in a 360px row sit on 2 lines (2 + 1), the last control alone on its line",
  ]);
  // Each item on its own line, not all controls: no orphan, let through.
  expect(
    found([
      row([child(0, 0, 100), child(0, 40, 200, false), child(0, 80, 100)]),
    ]),
  ).toEqual([]);
  // Cards wrapping with the last card alone: not a control, let through.
  expect(
    found([
      row([
        child(0, 0, 150, false),
        child(160, 0, 150, false),
        child(0, 40, 150, false),
      ]),
    ]),
  ).toEqual([]);
});

test("overlap: content siblings crossing by more than 1px both ways, unless pulled on purpose", () => {
  const pair = (extra: object) => ({
    a: spot({ tag: "h2", text: "Title", path: "1.0" }),
    b: spot({
      tag: "p",
      text: "Body",
      path: "1.1",
      at: "src/pages/index.html:11:7",
    }),
    width: 40,
    height: 12,
    pulled: false,
    ...extra,
  });
  expect(
    overlaps(snapshot({ overlaps: [pair({})] })).map((each) => each.fact),
  ).toEqual(["<h2> “Title” and <p> “Body” overlap by 40×12px"]);
  expect(overlaps(snapshot({ overlaps: [pair({ pulled: true })] }))).toEqual(
    [],
  );
  expect(overlaps(snapshot({ overlaps: [pair({ height: 1 })] }))).toEqual([]);
});

test("target-size: under 24px and within reach of another target fails; WCAG's spacing, inline and native exceptions pass", () => {
  const target = (
    x: number,
    y: number,
    width: number,
    height: number,
    extra: object = {},
  ) => ({
    ...spot({ tag: "a", text: "x", path: `1.${x}.${y}` }),
    rect: rect(x, y, width, height),
    inline: false,
    native: false,
    ...extra,
  });
  const failing = (targets: ReturnType<typeof target>[]) =>
    targetSize(snapshot({ targets })).map((each) => each.spot?.path);
  // Alone, with room around it: spacing passes.
  expect(failing([target(0, 0, 16, 16), target(100, 0, 44, 44)])).toEqual([]);
  // Two 16px icons 20px apart (centers): their circles cross.
  expect(failing([target(0, 0, 16, 16), target(20, 0, 16, 16)])).toEqual([
    "1.0.0",
    "1.20.0",
  ]);
  // A small target whose circle reaches a big one.
  expect(failing([target(0, 0, 16, 16), target(18, 0, 44, 44)])).toEqual([
    "1.0.0",
  ]);
  // Inline in a sentence, and the browser's own checkbox.
  expect(
    failing([
      target(0, 0, 16, 16, { inline: true }),
      target(20, 0, 16, 16, { native: true }),
    ]),
  ).toEqual([]);
  // Big enough.
  expect(failing([target(0, 0, 24, 24), target(24, 0, 24, 24)])).toEqual([]);
  expect(
    targetSize(
      snapshot({ targets: [target(0, 0, 16, 16), target(20, 0, 16, 16)] }),
    )[0]!.fact,
  ).toBe("<a> “x” is 16×16px, within 24px of <a> “x”");
});

test("contrast: WCAG's ratio, large text at 3:1, translucent colors composited, and what cannot be computed is counted, not passed", () => {
  expect(contrastRatio([255, 255, 255, 1], [0, 0, 0, 1])).toBeCloseTo(21, 5);
  expect(isLarge(24, 400)).toBe(true);
  expect(isLarge(18.66, 700)).toBe(true);
  expect(isLarge(18.66, 400)).toBe(false);
  expect(isLarge(18, 700)).toBe(false);
  const text = (extra: object) => ({
    ...spot({ tag: "p", text: "Ada Okafor" }),
    color: [170, 170, 170, 1] as [number, number, number, number],
    layers: [] as [number, number, number, number][] | null,
    why: null,
    fontSize: 16,
    fontWeight: 400,
    focused: null,
    ...extra,
  });
  const run = (extra: object) => contrast(snapshot({ colors: [text(extra)] }));
  // #aaa on the page's white.
  expect(run({}).defects.map((each) => each.fact)).toEqual([
    "<p> “Ada Okafor” is #aaaaaa on #ffffff: 2.32:1, needs 4.5:1 (16px, weight 400)",
  ]);
  // #949494 on white is 3.03:1: enough for large text only.
  expect(run({ color: [148, 148, 148, 1] }).defects).toHaveLength(1);
  expect(run({ color: [148, 148, 148, 1], fontSize: 24 }).defects).toEqual([]);
  // Black text, half transparent, on white: 127.5 gray, 3.97:1.
  expect(run({ color: [0, 0, 0, 0.5] }).defects[0]!.fact).toMatch(
    /#808080 on #ffffff: 3\.97:1/,
  );
  // A translucent black layer over white makes the background gray.
  expect(
    run({ color: [255, 255, 255, 1], layers: [[0, 0, 0, 0.5]] }).defects[0]!
      .fact,
  ).toMatch(/#ffffff on #808080/);
  // Black on an opaque dark layer under a translucent one.
  expect(
    run({
      color: [0, 0, 0, 1],
      layers: [
        [255, 255, 255, 0.1],
        [0, 0, 0, 1],
      ],
    }).defects,
  ).toHaveLength(1);
  expect(run({ color: [0, 0, 0, 1] }).defects).toEqual([]);
  // Not computable: counted with the reason, never passed.
  const hidden = run({
    layers: null,
    why: "a background image or gradient under it",
  });
  expect(hidden.defects).toEqual([]);
  expect(hidden.unchecked.map((each) => each.why)).toEqual([
    "a background image or gradient under it",
  ]);
  expect(
    run({ color: [0, 0, 0, 0] }).unchecked.map((each) => each.why),
  ).toEqual(["its own color is fully transparent"]);
});

test("images without alt and fields without a name, one defect each", () => {
  const image = spot({ tag: "img" });
  const field = spot({ tag: "input" });
  expect(imagesWithoutAlt(snapshot({ images: [image] }))[0]!.fact).toBe(
    "<img> has no alt attribute",
  );
  expect(fieldsWithoutName(snapshot({ unnamed: [field] }))[0]!.fact).toBe(
    "<input> has no label, aria-label, aria-labelledby, title or placeholder",
  );
});

test("findings: one per rule and element across widths, ranged over the matrix, most severe first", () => {
  const matrix = [360, 390, 480, 600, 768, 1440];
  const at = (width: number) =>
    detect(
      snapshot({
        width,
        clientWidth: width,
        scrollWidth: width < 500 ? 500 : width,
        images: [spot({ tag: "img", at: "src/pages/index.html:20:7" })],
      }),
    ).defects;
  const findings = group(matrix.flatMap(at), matrix);
  expect(findings.map((each) => [each.rule, each.widths])).toEqual([
    ["page-overflow", "360–480"],
    ["image-alt", "360–1440"],
  ]);
  expect(findings[0]!.fact).toBe(
    "the page is 500px wide in a 360px window at 360px",
  );
  expect(findings[1]).toMatchObject({
    at: "src/pages/index.html:20:7",
    file: "src/pages/index.html",
    line: 20,
    own: true,
    usedAt: null,
    element: "<img>",
    widthList: matrix,
  });
});

test("contrast of a link shown on focus: the fact says when, and the same colors in both schemes are one finding", () => {
  const link = (
    width: number,
    focused: "light" | "dark" | null,
    color: [number, number, number, number],
  ) =>
    contrast(
      snapshot({
        width,
        colors: [
          {
            ...spot({ tag: "a", text: "Skip to content" }),
            color,
            layers: [[36, 87, 214, 1]],
            why: null,
            fontSize: 16,
            fontWeight: 400,
            focused,
          },
        ],
      }),
    ).defects;
  const red = [139, 0, 0, 1] as [number, number, number, number];
  const pink = [255, 138, 128, 1] as [number, number, number, number];
  const facts = (defects: Defect[]) =>
    group(defects, [360, 390]).map((each) => [each.fact, each.widths]);
  const light = [...link(360, "light", red), ...link(390, "light", red)];
  expect(facts([...light, ...link(360, "dark", red)])).toEqual([
    [
      "<a> “Skip to content” when it has keyboard focus is #8b0000 on #2457d6: 1.62:1, needs 4.5:1 (16px, weight 400) at 360px",
      "360–390",
    ],
  ]);
  expect(facts([...light, ...link(360, "dark", pink)])).toEqual([
    [expect.stringContaining("keyboard focus is #8b0000"), "360–390"],
    [
      expect.stringContaining(
        "when it has keyboard focus, in the dark color scheme is #ff8a80",
      ),
      "360",
    ],
  ]);
});

test("the same template element used twice is two findings, by where it is used", () => {
  const twice = (usedAt: string): Defect => ({
    rule: "image-alt",
    width: 360,
    spot: spot({ at: "src/components/card/card.html:3:3", usedAt }),
    fact: "",
    key: `image-alt|src/components/card/card.html:3:3||${usedAt}`,
  });
  const findings = group(
    [twice("src/pages/index.html:5:5"), twice("src/pages/index.html:9:5")],
    [360],
  );
  expect(findings.map((each) => each.usedAt)).toEqual([
    "src/pages/index.html:5:5",
    "src/pages/index.html:9:5",
  ]);
});

test("the rule order is the severity order", () => {
  expect(RULE_ORDER).toEqual([
    "page-overflow",
    "past-viewport",
    "text-clipped",
    "text-overflow",
    "overlap",
    "wrapped-row",
    "nav-no-collapse",
    "long-line",
    "edge-content",
    "default-control",
    "select-arrow",
    "theme-switch",
    "contrast",
    "input-name",
    "image-alt",
    "target-size",
  ]);
});

test("a source position as file and line", () => {
  expect(sourceOf("../components/site-header/site-header.html:74:3")).toEqual({
    file: "../components/site-header/site-header.html",
    line: 74,
  });
  expect(sourceOf(null)).toEqual({ file: null, line: null });
});

test("contrast not checked is counted once per element, by its first reason", () => {
  const element = spot({ tag: "h1" });
  expect(
    uncheckedContrast([
      { width: 360, spot: element, why: "covered by another element" },
      { width: 390, spot: element, why: "outside the window" },
      {
        width: 360,
        spot: spot({ at: "src/pages/index.html:2:2" }),
        why: "outside the window",
      },
    ]),
  ).toEqual({
    elements: 2,
    reasons: { "covered by another element": 1, "outside the window": 1 },
  });
});

test("a finding's descriptor is its element's tag and own words, not its children's", () => {
  const spot = {
    at: "../components/site-header/site-header.html:74:3",
    own: true,
    usedAt: "src/pages/index.html:22:5",
    tag: "div",
    text: "Example Site Home About",
    ownText: "",
    path: "1.2",
  };
  const [finding] = group(
    [
      {
        rule: "wrapped-row",
        width: 390,
        spot,
        fact: "3 items",
        key: "k",
      },
    ],
    [390],
  );
  expect(finding!.element).toBe("<div> “Example Site Home About”");
  expect(finding!.descriptor).toBe("<div>");
});

describe("nav-no-collapse: a phone header showing every link on more than one row", () => {
  // The starter's old header at 390: the brand, 4 links on one line, the
  // theme button alone on the next.
  const starter = {
    ...spot({ tag: "header" }),
    links: 5,
    shownLinks: 5,
    controls: [
      rect(16, 12, 90, 24),
      rect(120, 12, 40, 24),
      rect(170, 12, 40, 24),
      rect(220, 12, 30, 24),
      rect(260, 12, 50, 24),
      rect(16, 44, 90, 32),
    ],
  };
  test("found under 480 wide", () => {
    const [defect] = navNoCollapse(
      snapshot({ width: 390, headers: [starter] }),
    );
    expect(defect?.rule).toBe("nav-no-collapse");
    expect(defect?.fact).toBe(
      "5 links all shown; its 6 controls sit on 2 lines (5 + 1)",
    );
  });
  test("not from 480 wide up", () => {
    expect(navNoCollapse(snapshot({ width: 480, headers: [starter] }))).toEqual(
      [],
    );
  });
  test("a header with a menu button: its links are hidden, so none", () => {
    const menu = {
      ...starter,
      shownLinks: 1,
      controls: [rect(16, 12, 90, 24), rect(300, 12, 44, 44)],
    };
    expect(navNoCollapse(snapshot({ width: 390, headers: [menu] }))).toEqual(
      [],
    );
  });
  test("every link on one row, or 3 links or fewer: none", () => {
    const oneRow = { ...starter, controls: starter.controls.slice(0, 5) };
    const few = { ...starter, links: 3, shownLinks: 3 };
    expect(
      navNoCollapse(snapshot({ width: 390, headers: [oneRow, few] })),
    ).toEqual([]);
  });
});

test("default-control: each plain button is a finding", () => {
  const button = spot({ tag: "button", text: "Dark theme" });
  expect(defaultControls(snapshot({ plainButtons: [button] }))).toEqual([
    {
      rule: "default-control",
      width: 360,
      spot: button,
      fact: "background, border and font are the browser's defaults",
      key: expect.any(String),
    },
  ]);
});

test("select-arrow: each styled select with the browser's arrow is a finding, and says what to do", () => {
  const select = spot({ tag: "select", text: "Hardcover" });
  expect(selectArrows(snapshot({ nativeArrowSelects: [select] }))).toEqual([
    {
      rule: "select-arrow",
      width: 360,
      spot: select,
      fact: "padding, border or background is the page's, the arrow is the browser's",
      key: expect.any(String),
    },
  ]);
  expect(selectArrows(snapshot())).toEqual([]);
  const [finding] = group(
    detect(snapshot({ nativeArrowSelects: [select] })).defects,
    [360],
  );
  expect(finding).toMatchObject({ rule: "select-arrow", widths: "360" });
  // One sentence that names the fix and where to copy it from.
  for (const part of [
    "appearance: none",
    "room on the right",
    "chevron set in by the control's padding",
    "select-field example",
    "bascik-components skill",
  ])
    expect(finding!.message).toContain(part);
  expect(finding!.message.match(/\.(\s|$)/g)).toHaveLength(1);
});

test("select-arrow sits after default-control: the same select at two widths is one finding", () => {
  const select = spot({ tag: "select", text: "Hardcover" });
  const button = spot({ tag: "button", text: "Buy" });
  const at = (width: number) =>
    detect(
      snapshot({ width, nativeArrowSelects: [select], plainButtons: [button] }),
    ).defects;
  expect(
    group([...at(360), ...at(768)], [360, 768]).map((each) => [
      each.rule,
      each.widths,
    ]),
  ).toEqual([
    ["default-control", "360–768"],
    ["select-arrow", "360–768"],
  ]);
});

test("theme-switch: text in the bar at any width, and an icon beside a menu button only on a phone", () => {
  const button = spot({ tag: "button", text: "Dark theme" });
  const text = { ...button, showsText: true, besideMenu: true };
  const icon = { ...button, showsText: false, besideMenu: true };
  const alone = { ...button, showsText: false, besideMenu: false };
  const at = (width: number, each: typeof text) =>
    themeSwitches(snapshot({ width, themeSwitches: [each] }));
  expect(at(390, text)).toEqual([
    {
      rule: "theme-switch",
      width: 390,
      spot: button,
      fact: "it shows text, not an icon alone; it sits in the bar beside a menu button",
      key: expect.any(String),
    },
  ]);
  expect(at(1440, text).map((each) => each.fact)).toEqual([
    "it shows text, not an icon alone",
  ]);
  expect(at(479, icon).map((each) => each.fact)).toEqual([
    "it sits in the bar beside a menu button",
  ]);
  // From 480 an icon in the bar is right; with no menu in the header it is right at any width.
  expect(at(480, icon)).toEqual([]);
  expect(at(360, alone)).toEqual([]);
  expect(themeSwitches(snapshot())).toEqual([]);
  const [finding] = group(
    detect(snapshot({ themeSwitches: [text] })).defects,
    [360],
  );
  expect(finding).toMatchObject({ rule: "theme-switch", widths: "360" });
  for (const part of ["icon button, never text", "a row inside the menu"])
    expect(finding!.message).toContain(part);
});

test("long-line: a line of more than 150 characters, at 2560 wide or more only", () => {
  expect(MAX_LINE_CHARACTERS).toBe(150);
  const paragraph = spot({ tag: "p", text: "Grace Lin spent two years" });
  const line = (characters: number, lineWidth: number) => ({
    ...paragraph,
    characters,
    lineWidth,
  });
  const at = (width: number, each: ReturnType<typeof line>) =>
    longLines(snapshot({ width, clientWidth: width, longLines: [each] }));
  expect(at(2560, line(312, 2528.4))).toEqual([
    {
      rule: "long-line",
      width: 2560,
      spot: paragraph,
      fact: "<p> “Grace Lin spent two years” has a line of about 312 characters (2528px of text)",
      key: expect.any(String),
    },
  ]);
  // 150 characters is the bound itself: a finding starts past it. A column
  // capped for reading (the starter's holds 103) is under it.
  expect(at(2560, line(103, 702))).toEqual([]);
  expect(at(2560, line(150, 1100))).toEqual([]);
  expect(at(5120, line(151, 1108))).toHaveLength(1);
  // Under 2560 the rule does not judge, whatever was measured.
  expect(at(2559, line(312, 2528))).toEqual([]);
  expect(at(1440, line(190, 1408))).toEqual([]);
  // One finding per element across the wide widths, with what to do.
  const defects = [2560, 3840, 5120].flatMap(
    (width) =>
      detect(
        snapshot({
          width,
          clientWidth: width,
          longLines: [line(width / 8, width - 32)],
        }),
      ).defects,
  );
  const [finding, ...rest] = group(defects, [1920, 2560, 3840, 5120]);
  expect(rest).toEqual([]);
  expect(finding).toMatchObject({
    rule: "long-line",
    widths: "2560–5120",
    file: "src/pages/index.html",
    line: 10,
  });
  for (const part of ["cap the width", "backgrounds run the full width"])
    expect(finding!.message).toContain(part);
});

test("edge-content: text or a control within 5% of the window's edge at 2560 or more, one finding for the page", () => {
  expect(EDGE_SHARE).toBe(0.05);
  const heading = spot({ tag: "h1", text: "Books this month", path: "1.0.0" });
  const button = spot({ tag: "button", text: "Order", path: "1.0.3" });
  const near = (each: Spot, left: number, right: number) => ({
    ...each,
    left,
    right,
  });
  const at = (width: number, list: ReturnType<typeof near>[]): Defect[] =>
    edgeContent(snapshot({ width, clientWidth: width, edgeContent: list }));
  // An uncapped page: the heading 16px from the left, the button 24px from the right.
  expect(at(2560, [near(heading, 16, 2200), near(button, 2400, 24)])).toEqual([
    {
      rule: "edge-content",
      width: 2560,
      spot: heading,
      fact: "<h1> “Books this month” starts 16px from the left edge of a 2560px window; 1 more text element or control sits within 128px of an edge",
      key: "edge-content",
    },
  ]);
  expect(at(2560, [near(button, 2400, 24)]).map((each) => each.fact)).toEqual([
    "<button> “Order” ends 24px from the right edge of a 2560px window",
  ]);
  expect(
    at(3840, [
      near(heading, 16, 3000),
      near(button, 100, 3600),
      near(button, 191, 3500),
    ])[0]!.fact,
  ).toBe(
    "<h1> “Books this month” starts 16px from the left edge of a 3840px window; 2 more text elements and controls sit within 192px of an edge",
  );
  // A centered column: 680px each side of 1200px is 27% of the window.
  expect(at(2560, [])).toEqual([]);
  // The bound is 5% of the window: 128px of 2560 is not within it, 127 is.
  expect(at(2560, [near(heading, 128, 128)])).toEqual([]);
  expect(at(2560, [near(heading, 127.5, 2000)])).toHaveLength(1);
  // The window without its scrollbar is what is measured.
  expect(
    edgeContent(
      snapshot({
        width: 2560,
        clientWidth: 2545,
        edgeContent: [near(heading, 127.5, 2000)],
      }),
    ),
  ).toEqual([]);
  // Under 2560 the rule does not judge.
  expect(at(2559, [near(heading, 16, 2200)])).toEqual([]);
  expect(at(1440, [near(heading, 16, 1000)])).toEqual([]);
  // Across the wide widths it is one finding, whichever element comes first at each.
  const defects = [
    ...at(2560, [near(heading, 16, 2200)]),
    ...at(3840, [near(button, 16, 3700)]),
  ];
  const [finding, ...rest] = group(defects, [1920, 2560, 3840, 5120]);
  expect(rest).toEqual([]);
  expect(finding).toMatchObject({
    rule: "edge-content",
    widths: "2560–3840",
    element: "<h1> “Books this month”",
    line: 10,
  });
  for (const part of ["centered column", "max-width", "backgrounds"])
    expect(finding!.message).toContain(part);
});

test("the wide-screen rules come after the phone header's and before the controls' looks", () => {
  expect(RULE_ORDER.slice(6, 10)).toEqual([
    "nav-no-collapse",
    "long-line",
    "edge-content",
    "default-control",
  ]);
});
