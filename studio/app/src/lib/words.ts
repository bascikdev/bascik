// Which words the studio speaks: "simple" (plain words, for people who are
// not developers) or "advanced" (the developer's terms: props, variants,
// source). The rules:
// - The person's own choice, kept in this browser, wins; else the theme's
//   `mode` (src/theme.ts); else advanced.
// - The mode is `data-mode` on the root element. A label written both ways
//   carries `data-words="simple"` and `data-words="advanced"` spans, and
//   style.css hides the other one, so a screen reader hears the same words
//   a person sees. A part that only a developer needs (a file path, the
//   source) carries `data-words="advanced"` alone.
// - A change of mode is sent as `studio:mode` on `document`, for the
//   scripts that write words to redraw them.
export type Mode = "simple" | "advanced";

export const MODE_KEY = "bascik-studio-mode";

const isMode = (value: unknown): value is Mode =>
  value === "simple" || value === "advanced";

export const mode = (): Mode =>
  document.documentElement.dataset.mode === "simple" ? "simple" : "advanced";

/** The words for the mode the studio is in. */
export const say = (simple: string, advanced: string): string =>
  mode() === "simple" ? simple : advanced;

/** The person's own choice, or null when they have not made one. */
export function storedMode(): Mode | null {
  try {
    const stored = localStorage.getItem(MODE_KEY);
    return isMode(stored) ? stored : null;
  } catch {
    // Storage refused (a private window's rule): the theme's default holds.
    return null;
  }
}

/** Speak `next`; `remember` keeps it as the person's choice. */
export function setMode(next: Mode, remember: boolean): void {
  if (remember) {
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // Not kept past this page; the mode still changes now.
    }
  }
  if (mode() === next && document.documentElement.dataset.mode) return;
  document.documentElement.dataset.mode = next;
  document.dispatchEvent(new CustomEvent("studio:mode", { detail: next }));
}
