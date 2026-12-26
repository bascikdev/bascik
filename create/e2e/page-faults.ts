import type { Page } from "@playwright/test";

/** Some words on a page, and the filled link or button they are on, if any. */
export interface WordsReading {
  /** The words and where they are, for the failure message. */
  words: string;
  ratio: number;
  control?: {
    /** The value of its `data-filled` attribute. */
    number: string;
    /** Its class and colors: controls that share them need one look under the pointer. */
    look: string;
    /** False for one that is not displayed, or clipped away until focused. */
    canHover: boolean;
  };
}

/**
 * The contrast ratio of all the words on a page, each against the colors behind
 * it. Words that are not displayed count too: a closed menu opens, and the skip
 * link shows when focused. The words of a control that is off do not. Each
 * filled link and button is marked with its number, `data-filled`.
 */
export const readWords = (page: Page): Promise<WordsReading[]> =>
  page.evaluate(() => {
    type Color = [red: number, green: number, blue: number, alpha: number];
    const canvas = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    })!;
    const parsed = new Map<string, Color>();
    const parse = (css: string): Color => {
      const known = parsed.get(css);
      if (known) return known;
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = css;
      canvas.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
      const color: Color = [red, green, blue, alpha / 255];
      parsed.set(css, color);
      return color;
    };
    const over = (top: Color, under: Color): Color => {
      const mix = (i: 0 | 1 | 2) => top[i] * top[3] + under[i] * (1 - top[3]);
      return [mix(0), mix(1), mix(2), 1];
    };
    const behind = (element: Element | null): Color => {
      if (!element) return parse("Canvas");
      const own = parse(getComputedStyle(element).backgroundColor);
      return own[3] === 1 ? own : over(own, behind(element.parentElement));
    };
    /** How much of an element shows, its parents' opacity included. A closed panel at 0 reads as it will when open. */
    const opacityOf = (element: Element | null): number =>
      element
        ? (Number(getComputedStyle(element).opacity) || 1) *
          opacityOf(element.parentElement)
        : 1;
    const luminance = (color: Color): number => {
      const [red, green, blue] = color.slice(0, 3).map((channel) => {
        const value = channel / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const contrast = (first: Color, second: Color): number => {
      const [dark, light] = [luminance(first), luminance(second)].sort(
        (a, b) => a - b,
      );
      return (light + 0.05) / (dark + 0.05);
    };

    const readings: WordsReading[] = [];
    const numbers = new Map<Element, string>();
    const read = (holder: Element, words: string, color: string): void => {
      if (holder.closest(":disabled, [aria-disabled=true]")) return;
      const fill = behind(holder);
      // Rounded down: 4.497 is under 4.5.
      const [red, green, blue, alpha] = parse(color);
      const faded: Color = [red, green, blue, alpha * opacityOf(holder)];
      const ratio = Math.floor(contrast(over(faded, fill), fill) * 100) / 100;
      const where = holder.closest<HTMLElement>("[data-testid]");
      const reading: WordsReading = {
        words: `${where?.dataset.testid ?? holder.localName} "${words.trim().replace(/\s+/g, " ").slice(0, 60)}"`,
        ratio,
      };
      readings.push(reading);
      const control = holder.closest<HTMLElement>(
        "a, button, summary, [role=button]",
      );
      if (!control) return;
      const style = getComputedStyle(control);
      if (parse(style.backgroundColor)[3] === 0) return;
      const number = numbers.get(control) ?? String(numbers.size);
      numbers.set(control, number);
      control.dataset.filled = number;
      reading.control = {
        number,
        look: `${control.className} ${style.color} ${style.backgroundColor}`,
        canHover:
          control.checkVisibility({ visibilityProperty: true }) &&
          style.clipPath === "none",
      };
    };

    const texts = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (texts.nextNode()) {
      const holder = texts.currentNode.parentElement!;
      const words = texts.currentNode.textContent!;
      // Text in a drawing takes its color from fill, not from color.
      if (
        !words.trim() ||
        holder.closest("svg, script, style, noscript, template")
      )
        continue;
      read(holder, words, getComputedStyle(holder).color);
    }
    for (const field of document.querySelectorAll<HTMLInputElement>(
      "[placeholder]",
    ))
      read(
        field,
        field.placeholder,
        getComputedStyle(field, "::placeholder").color,
      );
    return readings;
  });

/** Blocks on the page whose words, however long, do not fit across them. */
export const spilledWords = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const faults: string[] = [];
    for (const element of document.body.querySelectorAll<HTMLElement>("*")) {
      const style = getComputedStyle(element);
      if (
        element.closest("svg, pre, table") ||
        style.display.startsWith("inline") ||
        style.overflowX !== "visible" ||
        !element.checkVisibility() ||
        element.scrollWidth <= element.clientWidth + 1
      )
        continue;
      faults.push(
        `${element.dataset.testid ?? element.localName} "${element.textContent.trim().replace(/\s+/g, " ").slice(0, 40)}" is ${element.scrollWidth - element.clientWidth}px too narrow for its words`,
      );
    }
    return faults;
  });

/** Words in the header's links and buttons that take more than one line. A number set above its link's name is two texts. */
export const wrappedLinks = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const faults: string[] = [];
    for (const link of document.querySelectorAll("header :is(li a, button)")) {
      const texts = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(texts.currentNode);
        const lines = [...range.getClientRects()].filter(
          (box) => box.width > 1,
        );
        if (lines.some((line) => line.top >= lines[0].bottom))
          faults.push(
            `"${texts.currentNode.textContent!.trim()}" is on two lines`,
          );
      }
    }
    return faults;
  });

/** How far the page can be scrolled sideways, in CSS pixels. */
export const sidewaysOverflow = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  });

/**
 * Buttons, and links drawn as buttons, with less than 8px between them, the
 * controls of a form that stand side by side but not on one center line, and
 * words that lie over a button or field they are not part of.
 */
export const misplacedControls = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const isDrawn = (element: Element): boolean => {
      const style = getComputedStyle(element);
      const clear = (color: string) => /, 0\)$|\/ 0\)$/.test(color);
      return (
        !clear(style.backgroundColor) ||
        (parseFloat(style.borderTopWidth) > 0 && !clear(style.borderTopColor))
      );
    };
    const shown = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter(
          (element) =>
            element.checkVisibility({
              visibilityProperty: true,
              opacityProperty: true,
            }) && getComputedStyle(element).clipPath === "none",
        )
        .map((element) => ({ element, box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 1 && box.height > 1);
    const name = (element: HTMLElement): string =>
      element.dataset.testid ??
      (element.getAttribute("aria-label") ||
        element.getAttribute("name") ||
        element.textContent.trim().replace(/\s+/g, " ").slice(0, 40));

    const faults: string[] = [];
    const buttons = shown("a, button, summary, input[type=submit]").filter(
      ({ element }) => isDrawn(element),
    );
    for (const [index, one] of buttons.entries())
      for (const other of buttons.slice(index + 1)) {
        if (one.element.contains(other.element)) continue;
        const across = Math.max(
          one.box.left - other.box.right,
          other.box.left - one.box.right,
          0,
        );
        const down = Math.max(
          one.box.top - other.box.bottom,
          other.box.top - one.box.bottom,
          0,
        );
        const gap = Math.hypot(across, down);
        // Boxes can start between two pixels, so 7.99 is still 8.
        if (gap < 7.95)
          faults.push(
            `${name(one.element)} and ${name(other.element)} are ${Math.round(gap)}px apart`,
          );
      }

    const controls = shown(
      "form :is(button, select, input:not([type=checkbox], [type=radio]))",
    );
    for (const [index, one] of controls.entries())
      for (const other of controls.slice(index + 1)) {
        if (one.element.closest("form") !== other.element.closest("form"))
          continue;
        const shared =
          Math.min(one.box.bottom, other.box.bottom) -
          Math.max(one.box.top, other.box.top);
        const center = ({ box }: typeof one) => (box.top + box.bottom) / 2;
        const off = Math.abs(center(one) - center(other));
        if (shared > 0 && off > 1)
          faults.push(
            `${name(one.element)} and ${name(other.element)} are ${Math.round(off)}px out of line`,
          );
      }

    const covered = [...buttons, ...shown("input, select, textarea")];
    const texts = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (texts.nextNode()) {
      const holder = texts.currentNode.parentElement!;
      const words = texts.currentNode.textContent!.trim();
      if (!words || holder.closest("svg, select, textarea, noscript")) continue;
      if (
        !holder.checkVisibility({
          visibilityProperty: true,
          opacityProperty: true,
        }) ||
        getComputedStyle(holder).clipPath !== "none"
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      // Words cut short with an ellipsis end where their box does.
      const end =
        getComputedStyle(holder).overflowX === "visible"
          ? Infinity
          : holder.getBoundingClientRect().right;
      for (const box of range.getClientRects())
        for (const { element, box: control } of covered) {
          if (element.contains(holder)) continue;
          const across =
            Math.min(box.right, end, control.right) -
            Math.max(box.left, control.left);
          const down =
            Math.min(box.bottom, control.bottom) -
            Math.max(box.top, control.top);
          if (box.width > 1 && across > 1 && down > 1)
            faults.push(`"${words.slice(0, 40)}" lies over ${name(element)}`);
        }
    }
    return faults;
  });

/** Fields that can be typed in but are darker than what is behind them, for a page in light mode: gray is the look of one that is off. */
export const grayFields = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const canvas = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    })!;
    /** Paints the colors over each other, the first at the back, and adds up what shows. */
    const lightness = (colors: string[]): number => {
      for (const color of colors) {
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
      }
      const [red, green, blue] = canvas.getImageData(0, 0, 1, 1).data;
      return red + green + blue;
    };
    const fields = document.querySelectorAll<HTMLInputElement>(
      ":is(input:not([type=checkbox], [type=radio], [type=submit]), select, textarea):enabled",
    );
    return [...fields]
      .filter((field) => {
        const colors: string[] = [];
        for (let at: Element | null = field; at; at = at.parentElement)
          colors.unshift(getComputedStyle(at).backgroundColor);
        colors.unshift("Canvas");
        return lightness(colors) < lightness(colors.slice(0, -1));
      })
      .map(
        (field) => `${field.dataset.testid ?? field.name} is gray, as if off`,
      );
  });

/** Controls on the page that need a script to do anything, for a page opened without JavaScript. */
export const deadControls = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "button, select, input, textarea, [role=button], a:not([href])",
      ),
    ]
      .filter((element) => {
        if (!element.checkVisibility({ visibilityProperty: true }))
          return false;
        if (element.matches(":disabled, [popovertarget], [commandfor]"))
          return false;
        const form = (element as HTMLButtonElement).form;
        if (element.matches("button"))
          return !(form && (element as HTMLButtonElement).type === "submit");
        return !form;
      })
      .map(
        (element) =>
          `${element.dataset.testid ?? element.outerHTML.slice(0, 80)} does nothing`,
      ),
  );

/** How far below the top of the screen the first words of the header start. */
export const headerTopSpace = (page: Page): Promise<number> =>
  page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
    const header = document.querySelector("header")!;
    const texts = document.createTreeWalker(header, NodeFilter.SHOW_TEXT);
    let top = Infinity;
    while (texts.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      const box = range.getBoundingClientRect();
      if (box.width > 1 && texts.currentNode.textContent!.trim())
        top = Math.min(top, box.top);
    }
    return Math.round(top);
  });
