/*
 * What dictation does when the browser stops listening: listen again, wait
 * for the reply, or turn itself off. The recognizer is not continuous, so a
 * browser ends it after a stretch of silence even while the reader still
 * wants to talk.
 */

/** Errors that mean the microphone cannot be used: listening again would fail the same way. */
const NO_MICROPHONE = new Set([
  "not-allowed",
  "service-not-allowed",
  "audio-capture",
]);

/** How many times in a row listening may fail before dictation turns itself off. */
export const MAX_FAILURES = 5;

/** What happened when the recognizer stopped, and what is going on around it. */
export interface Stopped {
  /** The recognizer's error, if it gave one. */
  error?: string;
  /** What it heard was sent: the reply's end starts the next listen. */
  sent: boolean;
  /** The reader still has Dictate on. */
  talk: boolean;
  /** A voice call is on, and hears the reader itself. */
  calling: boolean;
  /** A reply is being said or captioned: listening starts when it ends. */
  playing: boolean;
  /** How many times in a row listening failed before this one. */
  failures: number;
}

/** What to do next: nothing, listen again after `delayMs`, or turn Dictate off and say why. */
export type AfterListening =
  | { next: "wait" }
  | { next: "again"; delayMs: number; failures: number }
  | { next: "off"; why: string };

export function afterListening(stopped: Stopped): AfterListening {
  if (!stopped.talk || stopped.calling || stopped.sent || stopped.playing) {
    return { next: "wait" };
  }
  // Stopped on purpose by the page: whatever stopped it starts it again.
  if (stopped.error === "aborted") return { next: "wait" };
  if (stopped.error && NO_MICROPHONE.has(stopped.error)) {
    return { next: "off", why: "Dictation needs the microphone." };
  }
  // Silence ends a listen with no error, or with no-speech: that is no failure.
  const failed = stopped.error !== undefined && stopped.error !== "no-speech";
  const failures = failed ? stopped.failures + 1 : 0;
  if (failures >= MAX_FAILURES) {
    return {
      next: "off",
      why: "Dictation stopped: the browser could not listen.",
    };
  }
  // A failure waits longer each time; silence starts again at once.
  return { next: "again", delayMs: failed ? 250 * 2 ** failures : 0, failures };
}
