/**
 * What the review measures inside the page. These functions run in the
 * browser (Playwright serializes them with `page.evaluate`), so each is
 * self-contained: no imports and nothing from outside its own body. They
 * collect candidates only; `rules.ts` decides what is a defect.
 *
 * The visually hidden test is ported from
 * skills/bascik-refactor/scripts/production-defects.mjs.
 */
import type { Snapshot } from "./rules.ts";

/** The media queries of every stylesheet the page loads, and the ones it could not read. */
export function readMediaQueries(): { queries: string[]; unread: string[] } {
  const queries: string[] = [];
  const unread: string[] = [];
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) queries.push(rule.media.mediaText);
      if (rule instanceof CSSImportRule) {
        if (rule.media.mediaText) queries.push(rule.media.mediaText);
        if (rule.styleSheet) read(rule.styleSheet);
      } else if ("cssRules" in rule) {
        walk((rule as CSSGroupingRule).cssRules);
      }
    }
  };
  const read = (sheet: CSSStyleSheet) => {
    if (sheet.media.mediaText) queries.push(sheet.media.mediaText);
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      // Another origin's stylesheet (a font service) cannot be read.
      unread.push(sheet.href ?? "an inline stylesheet");
      return;
    }
    walk(rules);
  };
  for (const sheet of document.styleSheets) read(sheet);
  return { queries, unread };
}

/**
 * Make the page still before it is measured: load lazy images, wait for
 * fonts, and finish running animations and transitions (cancel endless
 * ones). Bounded: 5 seconds for images.
 */
export async function settle(): Promise<void> {
  for (const image of document.querySelectorAll("img")) {
    if (image.loading === "lazy") image.loading = "eager";
  }
  const images = [...document.images]
    .filter((image) => !image.complete)
    .map(
      (image) =>
        new Promise((done) => {
          image.addEventListener("load", done, { once: true });
          image.addEventListener("error", done, { once: true });
        }),
    );
  await Promise.race([
    Promise.all(images),
    new Promise((done) => setTimeout(done, 5000)),
  ]);
  await document.fonts.ready;
  await new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(done)),
  );
  for (const animation of document.getAnimations()) {
    try {
      animation.finish();
    } catch {
      animation.cancel();
    }
  }
}

/**
 * Everything the rules need at the window's current width. With
 * `focusLinks`, `colors` holds instead only the words of links shown while
 * they have keyboard focus. Giving focus can change the page for good (a
 * drawer a script opens on focus and leaves open), so ask for that after
 * everything else that looks at the page.
 */
export function collect({
  width,
  focusLinks = false,
}: {
  width: number;
  focusLinks?: boolean;
}): Snapshot {
  const MARK = "data-bascik-at";
  const USED = "data-bascik-used-at";
  const root = document.documentElement;
  const clientWidth = root.clientWidth;
  const viewHeight = innerHeight;
  scrollTo(0, 0);

  const pathOf = (element: Element): string => {
    const parts: number[] = [];
    for (
      let node: Element | null = element;
      node?.parentElement;
      node = node.parentElement
    ) {
      parts.unshift([...node.parentElement.children].indexOf(node));
    }
    return parts.join(".");
  };
  const fileOf = (at: string | null) => at?.replace(/:\d+:\d+$/, "") ?? null;
  const textOf = (element: Element) => {
    // innerText, as drawn: words in separate boxes stay apart.
    const raw =
      element instanceof HTMLElement ? element.innerText : element.textContent;
    const text = (raw ?? "").replace(/\s+/g, " ").trim();
    return text.length > 40 ? `${text.slice(0, 39)}…` : text;
  };
  // Its own words: the text nodes directly in it, not its children's. A
  // container's descriptor then does not change when text inside it does.
  const ownTextOf = (element: Element) => {
    const text = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    return text.length > 40 ? `${text.slice(0, 39)}…` : text;
  };
  const spot = (element: Element) => {
    const marked = element.closest(`[${MARK}]`);
    const at = marked?.getAttribute(MARK) ?? null;
    // The component this element's template belongs to: the closest root
    // with a usage mark whose own template is the file this element is from.
    const used = element.closest(`[${USED}]`);
    const usedAt =
      used && fileOf(used.getAttribute(MARK)) === fileOf(at)
        ? used.getAttribute(USED)
        : null;
    return {
      at,
      own: marked === element,
      usedAt,
      tag: element.localName,
      text: textOf(element),
      ownText: ownTextOf(element),
      path: pathOf(element),
    };
  };
  const box = (element: Element) => {
    const r = element.getBoundingClientRect();
    return {
      x: r.x + scrollX,
      y: r.y + scrollY,
      width: r.width,
      height: r.height,
    };
  };
  const visible = (element: Element) => {
    if (
      !element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      })
    ) {
      return false;
    }
    const r = element.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // Visually hidden on purpose: an sr-only label (a box of 1px or less that
  // clips its content) or clip-path inset(50%).
  const visuallyHidden = (element: Element) => {
    for (
      let node: Element | null = element;
      node && node !== document.body;
      node = node.parentElement
    ) {
      const style = getComputedStyle(node);
      if (/^inset\(\s*50%/.test(style.clipPath)) return true;
      const r = node.getBoundingClientRect();
      const clips =
        style.overflowX !== "visible" ||
        style.overflowY !== "visible" ||
        style.clip !== "auto" ||
        style.clipPath !== "none";
      if ((r.width <= 1 || r.height <= 1) && clips) return true;
    }
    return false;
  };
  const ownText = (element: Element) =>
    [...element.childNodes].some(
      (node) =>
        node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "",
    );
  const SKIP = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "OPTION",
    "INPUT",
    "SELECT",
    "TEXTAREA",
  ]);
  const all = [...document.body.querySelectorAll("*")].filter(
    (element) => !SKIP.has(element.tagName) && !element.closest("svg *"),
  );

  // Past the window's edges.
  const pastViewport: Snapshot["pastViewport"] = [];
  for (const element of all) {
    if (pastViewport.length >= 200) break;
    const r = element.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.right <= clientWidth + 1 && r.left >= -1) continue;
    if (!visible(element) || visuallyHidden(element)) continue;
    let clippedByAncestor = false;
    let moved = false;
    for (
      let node = element.parentElement;
      node && node !== document.body;
      node = node.parentElement
    ) {
      const style = getComputedStyle(node);
      if (
        style.position === "absolute" ||
        style.position === "fixed" ||
        style.transform !== "none"
      ) {
        moved = true;
      }
      if (style.overflowX !== "visible") {
        const outer = node.getBoundingClientRect();
        if (outer.left >= -1 && outer.right <= clientWidth + 1) {
          clippedByAncestor = true;
          break;
        }
      }
    }
    const own = getComputedStyle(element);
    moved ||=
      own.position === "absolute" ||
      own.position === "fixed" ||
      own.transform !== "none";
    const outside = r.right <= 0 || r.left >= clientWidth;
    pastViewport.push({
      ...spot(element),
      rect: box(element),
      clippedByAncestor,
      offscreenOnPurpose: outside && moved,
    });
  }

  // Text bigger than its box.
  const texts: Snapshot["texts"] = [];
  for (const element of all) {
    if (texts.length >= 200) break;
    if (!(element instanceof HTMLElement) || !ownText(element)) continue;
    if (element.clientWidth === 0) continue;
    const wide = element.scrollWidth - element.clientWidth > 1;
    const tall = element.scrollHeight - element.clientHeight > 1;
    if (!wide && !tall) continue;
    const style = getComputedStyle(element);
    if (style.display.startsWith("inline") && style.display !== "inline-block")
      continue;
    if (!visible(element) || visuallyHidden(element)) continue;
    const clamp = style.getPropertyValue("-webkit-line-clamp");
    texts.push({
      ...spot(element),
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      overflowX: style.overflowX,
      overflowY: style.overflowY,
      intended:
        style.textOverflow === "ellipsis" || (clamp !== "" && clamp !== "none"),
    });
  }

  // Rows of controls that wrap.
  const CONTROL =
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"]';
  const isControl = (element: Element) =>
    element.matches(CONTROL) ||
    (!ownText(element) &&
      element.children.length === 1 &&
      element.children[0]!.matches(CONTROL));
  const inFlow = (element: Element) => {
    const position = getComputedStyle(element).position;
    return position !== "absolute" && position !== "fixed";
  };
  const rows: Snapshot["rows"] = [];
  for (const element of all) {
    if (rows.length >= 200) break;
    const style = getComputedStyle(element);
    if (!style.display.endsWith("flex") || style.flexWrap === "nowrap")
      continue;
    if (style.flexDirection.startsWith("column")) continue;
    const children = [...element.children].filter(
      (child) => visible(child) && inFlow(child),
    );
    if (children.length < 2) continue;
    rows.push({
      ...spot(element),
      contentWidth:
        element.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight),
      children: children.map((child) => ({
        ...box(child),
        control: isControl(child),
      })),
    });
  }

  // Siblings that overlap.
  const REPLACED =
    "img, svg, video, canvas, iframe, input, select, textarea, button";
  const holdsContent = (element: Element) =>
    (element.textContent ?? "").trim() !== "" ||
    element.matches(REPLACED) ||
    element.querySelector(REPLACED) !== null;
  const pulled = (style: CSSStyleDeclaration) =>
    [
      style.marginTop,
      style.marginRight,
      style.marginBottom,
      style.marginLeft,
    ].some((margin) => parseFloat(margin) < 0) ||
    style.transform !== "none" ||
    (style.position === "relative" &&
      [style.top, style.right, style.bottom, style.left].some(
        (offset) => offset !== "auto" && parseFloat(offset) !== 0,
      ));
  const overlaps: Snapshot["overlaps"] = [];
  for (const parent of [document.body, ...all]) {
    if (overlaps.length >= 200) break;
    if (parent.children.length < 2 || parent.closest("svg")) continue;
    const kids = [...parent.children]
      .slice(0, 60)
      .filter((child) => {
        if (
          SKIP.has(child.tagName) &&
          !child.matches("input, select, textarea")
        )
          return false;
        // An inline box that wraps spans the width of its lines, so
        // inline siblings in a paragraph would always seem to overlap.
        const { position, display } = getComputedStyle(child);
        return (
          (position === "static" || position === "relative") &&
          display !== "inline" &&
          display !== "contents" &&
          visible(child) &&
          holdsContent(child)
        );
      })
      .map((child) => ({ child, r: child.getBoundingClientRect() }));
    for (let i = 0; i < kids.length; i++) {
      for (let j = i + 1; j < kids.length; j++) {
        const a = kids[i]!;
        const b = kids[j]!;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w <= 0 || h <= 0) continue;
        overlaps.push({
          a: spot(a.child),
          b: spot(b.child),
          width: w,
          height: h,
          pulled:
            pulled(getComputedStyle(a.child)) ||
            pulled(getComputedStyle(b.child)),
        });
      }
    }
  }

  // Targets.
  const TARGETS =
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"]';
  const targets: Snapshot["targets"] = [];
  for (const element of document.body.querySelectorAll(TARGETS)) {
    if (targets.length >= 500) break;
    if (
      element.matches(":disabled") ||
      !visible(element) ||
      visuallyHidden(element)
    )
      continue;
    const style = getComputedStyle(element);
    const parent = element.parentElement;
    const inline =
      style.display === "inline" &&
      parent !== null &&
      [...parent.childNodes].some(
        (node) =>
          node !== element &&
          node.nodeType === Node.TEXT_NODE &&
          node.textContent!.trim() !== "",
      );
    targets.push({
      ...spot(element),
      rect: box(element),
      inline,
      native: element.matches('input[type="checkbox"], input[type="radio"]'),
    });
  }

  // Text colors against what is painted under them. Colors are read
  // through a canvas, so any CSS color (oklch, color-mix) becomes sRGB.
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const paint = canvas.getContext("2d", { willReadFrequently: true })!;
  const rgba = (css: string): [number, number, number, number] => {
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = "#000";
    paint.fillStyle = css;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
    return [r!, g!, b!, Math.round((a! / 255) * 1000) / 1000];
  };
  // What a page with no background is drawn on: white, or in a dark color
  // scheme the browser's near-black.
  const probe = document.createElement("i");
  probe.style.cssText = "display: none; background-color: Canvas";
  root.append(probe);
  const pageColor = rgba(getComputedStyle(probe).backgroundColor);
  probe.remove();
  const MEDIA = new Set([
    "IMG",
    "VIDEO",
    "CANVAS",
    "IFRAME",
    "PICTURE",
    "OBJECT",
    "EMBED",
  ]);
  const colorsOf = all.filter(
    (element) =>
      ownText(element) &&
      !element.closest(":disabled") &&
      visible(element) &&
      !visuallyHidden(element),
  );
  const colors: Snapshot["colors"] = [];
  const scheme = matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
  const measureColor = (element: Element, focused: boolean) => {
    const style = getComputedStyle(element);
    const color = rgba(style.color);
    const entry = {
      ...spot(element),
      color,
      layers: null as Snapshot["colors"][number]["layers"],
      why: null as string | null,
      fontSize: parseFloat(style.fontSize),
      fontWeight: Number(style.fontWeight) || 400,
      focused: focused ? (scheme as "light" | "dark") : null,
    };
    colors.push(entry);
    const node = [...element.childNodes].find(
      (child) =>
        child.nodeType === Node.TEXT_NODE && child.textContent!.trim() !== "",
    )!;
    const range = document.createRange();
    range.selectNodeContents(node);
    const line = [...range.getClientRects()].find(
      (r) => r.width > 0 && r.height > 0,
    );
    if (!line) {
      entry.why = "it has no box to test";
      return;
    }
    for (let up: Element | null = element; up; up = up.parentElement) {
      const s = getComputedStyle(up);
      if (parseFloat(s.opacity) < 1)
        entry.why = "a translucent ancestor (opacity)";
      else if (s.filter !== "none" || s.mixBlendMode !== "normal") {
        entry.why = "a filter or blend mode";
      }
      if (entry.why) break;
    }
    if (entry.why) return;
    const x = line.left + scrollX + Math.min(line.width, 8) / 2;
    const y = line.top + scrollY + line.height / 2;
    if (x < 0 || x >= clientWidth || y < 0) {
      entry.why = "outside the window";
      return;
    }
    if (y < scrollY || y >= scrollY + viewHeight) {
      scrollTo(0, Math.max(0, y - viewHeight / 2));
    }
    const stack = document.elementsFromPoint(x - scrollX, y - scrollY);
    const at = stack.findIndex(
      (hit) => hit === element || element.contains(hit),
    );
    if (at === -1) {
      entry.why =
        "not found at its own place (covered, or pointer-events: none)";
      return;
    }
    const covers = (hit: Element) => {
      const s = getComputedStyle(hit);
      return (
        MEDIA.has(hit.tagName) ||
        s.backgroundImage !== "none" ||
        rgba(s.backgroundColor)[3] > 0
      );
    };
    if (
      stack.slice(0, at).some((hit) => !element.contains(hit) && covers(hit))
    ) {
      entry.why = "covered by another element";
      return;
    }
    const layers: [number, number, number, number][] = [];
    for (const hit of stack.slice(at)) {
      if (hit !== element && element.contains(hit)) continue;
      const s = getComputedStyle(hit);
      if (s.backgroundImage !== "none") {
        entry.why = "a background image or gradient under it";
        break;
      }
      if (
        MEDIA.has(hit.tagName) ||
        (hit !== element && hit.localName === "svg")
      ) {
        entry.why = "an image or media under it";
        break;
      }
      const background = rgba(s.backgroundColor);
      if (background[3] > 0) layers.push(background);
      if (background[3] >= 1) break;
    }
    if (entry.why) return;
    if ((layers.at(-1)?.[3] ?? 0) < 1) layers.push(pageColor);
    entry.layers = layers;
  };

  // Links shown only while they have keyboard focus, as a skip link is:
  // each is given focus, and its words measured if that brings it onto the
  // page. O(links × their depth), and at most 50 are given focus.
  const away = (element: Element) => {
    if (!visible(element) || visuallyHidden(element)) return true;
    const r = box(element);
    return r.y + r.height <= 0 || r.x + r.width <= 0 || r.x >= clientWidth;
  };
  // A move or fade that focus starts is over before anything is measured.
  const still = () => {
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        animation.cancel();
      }
    }
  };
  // The window has just changed, which can start one too: a link on its way to
  // being hidden would still count as shown, and never be given focus.
  if (focusLinks) still();
  const hiddenLinks = focusLinks
    ? [...document.body.querySelectorAll<HTMLAnchorElement>("a[href]")].filter(
        (link) => link.tabIndex >= 0 && away(link),
      )
    : [];
  for (const link of hiddenLinks.slice(0, 50)) {
    link.focus({ preventScroll: true });
    // Not displayed, inert: the keyboard does not reach it either.
    if (document.activeElement !== link) continue;
    still();
    if (!away(link)) {
      for (const element of [link, ...link.querySelectorAll("*")]) {
        if (SKIP.has(element.tagName) || element.closest("svg")) continue;
        if (!ownText(element) || away(element)) continue;
        measureColor(element, true);
      }
      scrollTo(0, 0);
    }
    link.blur();
    still();
  }

  if (!focusLinks) {
    for (const element of colorsOf.slice(0, 1000)) measureColor(element, false);
  }
  scrollTo(0, 0);

  // Images without alt, fields without a name.
  const exposed = (element: Element) =>
    !element.closest('[aria-hidden="true"]') && visible(element);
  const images = [...document.body.querySelectorAll("img:not([alt])")]
    .filter(
      (image) =>
        exposed(image) &&
        !image.matches('[role="presentation"], [role="none"]'),
    )
    .map(spot);
  const textWithout = (label: Element, control: Element) => {
    let text = "";
    const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!control.contains(node)) text += node.textContent;
    }
    return text.trim();
  };
  const named = (
    field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ) => {
    const ids = (field.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .filter(Boolean);
    if (
      ids.some(
        (id) => (document.getElementById(id)?.textContent ?? "").trim() !== "",
      )
    ) {
      return true;
    }
    if ((field.getAttribute("aria-label") ?? "").trim() !== "") return true;
    if (
      [...(field.labels ?? [])].some(
        (label) => textWithout(label, field) !== "",
      )
    )
      return true;
    if ((field.getAttribute("title") ?? "").trim() !== "") return true;
    return (field.getAttribute("placeholder") ?? "").trim() !== "";
  };
  const unnamed = [
    ...document.body.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >(
      'input:not([type="hidden"]):not([type="submit"]):not([type="reset"]):not([type="button"]):not([type="image"]), select, textarea',
    ),
  ]
    .filter((field) => exposed(field) && !named(field))
    .map(spot);

  // Headers, and navs not in a header: how many links, how many shown, and
  // where their shown controls sit (rules.ts, nav-no-collapse).
  const headers: Snapshot["headers"] = [];
  for (const element of document.body.querySelectorAll("header, nav")) {
    if (headers.length >= 20) break;
    if (element.localName === "nav" && element.closest("header")) continue;
    if (!visible(element)) continue;
    // Away on purpose, not hidden behind a menu: visually hidden, or
    // positioned entirely above or beside the page (a skip link until it
    // has focus).
    const away = (control: Element) => {
      if (visuallyHidden(control)) return true;
      const position = getComputedStyle(control).position;
      if (position !== "absolute" && position !== "fixed") return false;
      const r = box(control);
      return r.y + r.height <= 0 || r.x + r.width <= 0 || r.x >= clientWidth;
    };
    const links = [...element.querySelectorAll("a[href]")].filter(
      (link) => !away(link),
    );
    const shown = (control: Element) => visible(control) && !away(control);
    headers.push({
      ...spot(element),
      links: links.length,
      shownLinks: links.filter(shown).length,
      controls: [...element.querySelectorAll("a[href], button, summary")]
        .filter(shown)
        .map(box),
    });
  }

  // Controls compared with the same control in an empty document of the
  // same color scheme: buttons with the browser's own look (rules.ts,
  // default-control), and selects the page styled that still have the
  // browser's arrow (select-arrow).
  const plainButtons: Snapshot["plainButtons"] = [];
  const nativeArrowSelects: Snapshot["nativeArrowSelects"] = [];
  const shown = (control: Element) =>
    visible(control) && !visuallyHidden(control);
  const buttons = [...document.body.querySelectorAll("button")].filter(shown);
  const selects = [...document.body.querySelectorAll("select")].filter(
    (select) => !select.multiple && select.size <= 1 && shown(select),
  );
  if (buttons.length > 0 || selects.length > 0) {
    const blank = document.createElement("iframe");
    blank.setAttribute("aria-hidden", "true");
    blank.style.cssText = "position:absolute;width:0;height:0;border:0;";
    document.body.append(blank);
    const empty = blank.contentDocument!;
    const SIDES = ["Top", "Right", "Bottom", "Left"] as const;
    const BORDER = SIDES.flatMap(
      (side) =>
        [
          `border${side}Width`,
          `border${side}Style`,
          `border${side}Color`,
        ] as const,
    );
    const BUTTON_LOOK = [
      "backgroundColor",
      ...BORDER,
      "borderTopLeftRadius",
      "fontFamily",
      "fontSize",
      "fontWeight",
    ] as const;
    const SELECT_LOOK = [
      "backgroundColor",
      "backgroundImage",
      ...BORDER,
      ...SIDES.map((side) => `padding${side}` as const),
    ] as const;
    type Look = readonly (keyof CSSStyleDeclaration & string)[];
    const lookOf = (style: CSSStyleDeclaration, look: Look) =>
      look.map((name) => style[name]).join("|");
    const looks = new Map<string, string>();
    const defaultLook = (
      tag: "button" | "select",
      scheme: string,
      look: Look,
    ) => {
      const key = `${tag} ${scheme}`;
      if (!looks.has(key)) {
        empty.documentElement.style.colorScheme = scheme;
        const plain = empty.createElement(tag);
        plain.textContent = "x";
        empty.body.append(plain);
        looks.set(
          key,
          lookOf(blank.contentWindow!.getComputedStyle(plain), look),
        );
        plain.remove();
      }
      return looks.get(key)!;
    };
    // The scheme a control is drawn in: "light dark" picks by the system,
    // and the review loads pages in light.
    const schemeOf = (style: CSSStyleDeclaration) =>
      style.colorScheme.includes("dark") && !style.colorScheme.includes("light")
        ? "dark"
        : "light";
    for (const button of buttons) {
      if (plainButtons.length >= 50) break;
      const style = getComputedStyle(button);
      if (
        lookOf(style, BUTTON_LOOK) ===
        defaultLook("button", schemeOf(style), BUTTON_LOOK)
      )
        plainButtons.push(spot(button));
    }
    for (const select of selects) {
      if (nativeArrowSelects.length >= 50) break;
      const style = getComputedStyle(select);
      // none: the page draws the arrow, or none. base-select: the arrow is
      // a part the page lays out and styles (::picker-icon).
      if (style.appearance === "none" || style.appearance === "base-select")
        continue;
      if (
        lookOf(style, SELECT_LOOK) !==
        defaultLook("select", schemeOf(style), SELECT_LOOK)
      )
        nativeArrowSelects.push(spot(select));
    }
    blank.remove();
  }

  // Theme switches in a header's bar (rules.ts, theme-switch). O(header
  // controls × their text nodes), both a handful.
  const THEME_NAME =
    /\b(dark|light)\s+(theme|mode)\b|\btheme\b|\bcolor scheme\b/i;
  // A popover counts as a menu only while it is open: a nav with the popover attribute that a page lays out in
  // its bar (the starter's header does, until its links stop fitting) is the bar.
  const inMenu = (element: Element) => {
    for (let each = element.parentElement; each; each = each.parentElement)
      if (
        each.matches("dialog, details, [role='menu']") ||
        (each.hasAttribute("popover") && each.matches(":popover-open"))
      )
        return true;
    return false;
  };
  const MENU_CONTROL =
    "button[popovertarget], button[aria-expanded], button[aria-haspopup], button[aria-controls], summary";
  const showsOwnText = (control: Element) => {
    const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      let shownText = true;
      for (
        let element = node.parentElement;
        element && shownText;
        element = element === control ? null : element.parentElement
      )
        shownText = visible(element) && !visuallyHidden(element);
      if (shownText) return true;
    }
    return false;
  };
  const themeSwitches: Snapshot["themeSwitches"] = [];
  for (const control of document.body.querySelectorAll(
    "header button, header [role='button'], header [role='switch']",
  )) {
    if (themeSwitches.length >= 20) break;
    if (!shown(control) || inMenu(control)) continue;
    const name =
      control.getAttribute("aria-label") ??
      control.getAttribute("title") ??
      control.textContent ??
      "";
    if (!THEME_NAME.test(name)) continue;
    const header = control.closest("header")!;
    themeSwitches.push({
      ...spot(control),
      showsText: showsOwnText(control),
      besideMenu: [...header.querySelectorAll(MENU_CONTROL)].some(
        (each) => each !== control && shown(each) && !inMenu(each),
      ),
    });
  }

  // Very wide screens (rules.ts, long-line and edge-content). Measured only
  // from 2560 wide, where those rules judge (widths.ts, WIDE_FROM), so the
  // narrower widths pay nothing.
  const longLines: Snapshot["longLines"] = [];
  const edgeContent: Snapshot["edgeContent"] = [];
  if (width >= 2560) {
    // Lines of text. One pass over the page's text nodes, each given to its
    // block: its nearest ancestor that is not display: inline. O(text nodes
    // × their inline depth), a few thousand on a long page.
    interface Block {
      /** Its text as drawn, white space collapsed. */
      text: string;
      /** The summed width of its text boxes. */
      total: number;
      /** Its widest line so far, and the line being filled. */
      widest: number;
      line: { top: number; bottom: number; left: number; right: number };
      lineWidth: number;
    }
    const blocks = new Map<Element, Block>();
    const blockOf = (node: Node): Element | null => {
      for (let up = node.parentElement; up; up = up.parentElement) {
        if (getComputedStyle(up).display !== "inline") return up;
      }
      return null;
    };
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? "").replace(/\s+/g, " ");
      if (text.trim() === "" || node.parentElement?.closest("svg")) continue;
      range.selectNodeContents(node);
      // No box: in a script, a style, or anything not displayed.
      const rects = [...range.getClientRects()].filter(
        (r) => r.width > 0 && r.height > 0,
      );
      if (rects.length === 0) continue;
      const element = blockOf(node);
      if (!element) continue;
      let block = blocks.get(element);
      if (!block) {
        block = {
          text: "",
          total: 0,
          widest: 0,
          line: { top: 0, bottom: 0, left: 0, right: 0 },
          lineWidth: 0,
        };
        blocks.set(element, block);
      }
      block.text += text;
      for (const r of rects) {
        block.total += r.width;
        // The same line: its middle is within the line's height, and it
        // does not sit over what the line already holds (a wrapped line
        // starts again under the one before it).
        const middle = r.top + r.height / 2;
        const { line } = block;
        const same =
          block.lineWidth > 0 &&
          middle >= line.top &&
          middle <= line.bottom &&
          Math.min(r.right, line.right) - Math.max(r.left, line.left) <= 1;
        if (same) {
          line.top = Math.min(line.top, r.top);
          line.bottom = Math.max(line.bottom, r.bottom);
          line.left = Math.min(line.left, r.left);
          line.right = Math.max(line.right, r.right);
          block.lineWidth += r.width;
        } else {
          block.line = {
            top: r.top,
            bottom: r.bottom,
            left: r.left,
            right: r.right,
          };
          block.lineWidth = r.width;
        }
        block.widest = Math.max(block.widest, block.lineWidth);
      }
    }
    for (const [element, block] of blocks) {
      if (longLines.length >= 50) break;
      // The spaces at a block's ends are not drawn.
      const characters =
        (block.widest * block.text.trim().length) / block.total;
      if (characters <= 100) continue;
      const style = getComputedStyle(element);
      // Text that does not wrap is as long as it is written.
      if (
        style.getPropertyValue("text-wrap-mode") === "nowrap" ||
        /nowrap|^pre$/.test(style.whiteSpace)
      )
        continue;
      if (!visible(element) || visuallyHidden(element)) continue;
      longLines.push({
        ...spot(element),
        characters: Math.round(characters),
        lineWidth: block.widest,
      });
    }

    // Text and controls near the window's edges. O(elements) for the boxes;
    // the ancestors are walked only for the few that are near an edge.
    const BARS =
      "header, nav, footer, aside, [role='banner'], [role='navigation'], [role='contentinfo'], [role='complementary']";
    const near = clientWidth / 10;
    // Runs along the window on purpose: pinned to it, or in a box that
    // clips or scrolls sideways and holds more than fits (a carousel, a
    // ticker; a wrapper with overflow hidden that nothing overflows is not
    // one). A control's own box does not count: a field clips what is typed.
    const alongWindow = (element: Element, control: boolean) => {
      for (
        let node: Element | null = element;
        node && node !== document.body;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (style.position === "fixed" || style.position === "sticky")
          return true;
        if (
          !(control && node === element) &&
          style.overflowX !== "visible" &&
          node.scrollWidth > node.clientWidth + 1
        )
          return true;
      }
      return false;
    };
    for (const element of document.body.querySelectorAll("*")) {
      if (edgeContent.length >= 200) break;
      const control = element.matches(TARGETS);
      if (!control) {
        if (SKIP.has(element.tagName) || element.closest("svg")) continue;
        if (!ownText(element)) continue;
      }
      // Text inside a control: the control's box is the one judged.
      if (element.parentElement?.closest(TARGETS)) continue;
      let left = Infinity;
      let right = -Infinity;
      if (control) {
        const r = element.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          left = r.left;
          right = r.right;
        }
      } else {
        for (const node of element.childNodes) {
          if (node.nodeType !== Node.TEXT_NODE || !node.textContent!.trim())
            continue;
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) {
            if (r.width <= 0 || r.height <= 0) continue;
            left = Math.min(left, r.left);
            right = Math.max(right, r.right);
          }
        }
      }
      // No box, or past the window (past-viewport's to report).
      if (left < 0 || right > clientWidth || left > right) continue;
      if (left >= near && clientWidth - right >= near) continue;
      if (element.closest(BARS) || alongWindow(element, control)) continue;
      if (!visible(element) || visuallyHidden(element)) continue;
      edgeContent.push({
        ...spot(element),
        left,
        right: clientWidth - right,
      });
    }
  }

  return {
    width,
    clientWidth,
    scrollWidth: root.scrollWidth,
    pastViewport,
    texts,
    rows,
    overlaps,
    targets,
    colors,
    colorsLeftOut: Math.max(0, colorsOf.length - 1000),
    images,
    unnamed,
    headers,
    plainButtons,
    nativeArrowSelects,
    themeSwitches,
    longLines,
    edgeContent,
  };
}
