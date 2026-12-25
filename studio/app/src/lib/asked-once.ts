// A button that asks before it drops words: the first press asks, and the
// next one answers. The press that asked is never its own answer: people
// double-click buttons, so the rest of a double click, a press within
// SETTLE_MS of the question, and a key held down are not answers.
export const SETTLE_MS = 500;

export class AskedOnce {
  #at: number | null = null;

  constructor(...buttons: HTMLElement[]) {
    // Enter held down presses a button again and again.
    for (const button of buttons) {
      button.addEventListener("keydown", (event) => {
        if (event.repeat && event.key === "Enter") event.preventDefault();
      });
    }
  }

  /** True when this press answers the question; false when it asks it, or
      comes too soon to be an answer. */
  confirms(press: Pick<MouseEvent, "detail" | "timeStamp">): boolean {
    if (this.#at === null) {
      this.#at = press.timeStamp;
      return false;
    }
    return press.detail <= 1 && press.timeStamp - this.#at >= SETTLE_MS;
  }

  /** The words changed or were saved: the next press asks again. */
  clear(): void {
    this.#at = null;
  }
}
