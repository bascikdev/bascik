// What the articles view and the content view say when what is open in them is
// left before it is saved. Leaving asks once (lib/asked-once.ts); a save on its
// way goes on after it, and when that fails the canvas's note says so
// (studio-canvas.ts), since the view has something else in it by then.

export const NOT_SAVED =
  "Your changes are not saved. Save them, or go again to drop them.";
export const STILL_SAVING =
  "Your changes are still being saved. Wait for that, or go again to leave now.";

/** Heard by the canvas, which says its detail. */
export const LEFT_UNSAVED = "studio:left-unsaved";

/** The save of something the person has left failed. Its words are not on
    screen any more, so the advice to copy them, which ends some refusals, is
    left out. */
export const failedAfterLeaving = (name: string, problem: string): void =>
  void document.dispatchEvent(
    new CustomEvent(LEFT_UNSAVED, {
      detail: `You left “${name}” while it was being saved, and that failed. ${problem.replace(/ Copy .*/, "")} Open it again to see what it has.`,
    }),
  );
