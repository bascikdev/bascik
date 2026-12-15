/*
 * Other audio on the page: sound the voice components do not play
 * themselves, such as a map's narrated tour in a frame, but must not talk
 * over and must not hear as the reader. The page tells them about it in one
 * of two ways:
 *
 * - a hook: `setExternalAudio({ playing, pause, resume })`, from this module;
 * - an event pair: the page sends `bascik:external-audio` with
 *   `{ playing: boolean }` on `document` whenever its audio starts or stops,
 *   and does what `bascik:external-audio-control` with `{ action: "pause" |
 *   "resume" }` asks. A hook, when set, wins.
 *
 * `voice-call` and `chat-voice` treat it like their own playback: while it
 * plays they do not take what the microphone hears for the reader unless it
 * is louder, the page's audio waits while they speak, and a reader who
 * speaks over it pauses it (`ExternalHold`).
 */

/** Audio on the page that the voice components do not play themselves. */
export interface ExternalAudio {
  /** True while it is playing. */
  playing(): boolean;
  /** Pause it, where it is. */
  pause(): void;
  /** Go on from where it was paused. */
  resume(): void;
}

/** Sent by the page on `document`: `{ playing: boolean }`. */
export const EXTERNAL_AUDIO_EVENT = "bascik:external-audio";
/** Sent by the voice components on `document`: `{ action: "pause" | "resume" }`. */
export const EXTERNAL_AUDIO_CONTROL = "bascik:external-audio-control";

interface PageAudio {
  hook: ExternalAudio | null;
  /** What the page last said with `bascik:external-audio`. */
  reported: boolean;
  listening: boolean;
}

/** One record per page, whichever copy of this module set it up. */
const PAGE = Symbol.for("@bascik/ai:external-audio");

function pageAudio(): PageAudio {
  const scope = globalThis as unknown as Record<symbol, PageAudio | undefined>;
  const page = (scope[PAGE] ??= {
    hook: null,
    reported: false,
    listening: false,
  });
  if (!page.listening && typeof document !== "undefined") {
    page.listening = true;
    document.addEventListener(EXTERNAL_AUDIO_EVENT, (event) => {
      const detail = (event as CustomEvent<{ playing?: unknown } | null>)
        .detail;
      page.reported = detail?.playing === true;
    });
  }
  return page;
}

/** Tell the voice components about other audio on the page, or that there is none (null). */
export function setExternalAudio(audio: ExternalAudio | null): void {
  pageAudio().hook = audio;
}

const control = (action: "pause" | "resume"): void => {
  document.dispatchEvent(
    new CustomEvent(EXTERNAL_AUDIO_CONTROL, { detail: { action } }),
  );
};

/**
 * The page's other audio: the hook when one is set, else the event pair.
 * A hook that throws counts as not playing.
 */
export function externalAudio(): ExternalAudio {
  const page = pageAudio();
  return {
    playing: () => {
      if (!page.hook) return page.reported;
      try {
        return page.hook.playing() === true;
      } catch {
        return false;
      }
    },
    pause: () => {
      if (!page.hook) {
        page.reported = false;
        control("pause");
        return;
      }
      try {
        page.hook.pause();
      } catch {
        // The page's audio is the page's: a failure there leaves the call alone.
      }
    },
    resume: () => {
      if (!page.hook) return control("resume");
      try {
        page.hook.resume();
      } catch {
        // As above.
      }
    },
  };
}

/**
 * Why a voice component paused the page's audio:
 * - `voice`: its own voice is speaking; the audio goes on when it is done.
 * - `reader`: the reader may be speaking over it; it goes on if they were not.
 * - `good`: the reader spoke over it, or ended it; it stays paused until the
 *   page plays it again.
 */
export type HoldReason = "voice" | "reader" | "good";

/**
 * The pause a voice component holds on the page's audio. It pauses only
 * audio that is playing, resumes only what it paused for the same reason,
 * and a pause for good wins over the others. Audio the page plays again by
 * itself (the reader pressed play) is no longer held.
 *
 * A pause may take effect later than `pause()` returns: a page that pauses a
 * frame's tour by `postMessage` reports it as playing until the frame
 * answers. So audio counts as played again only once it was seen paused
 * since this paused it.
 */
export class ExternalHold {
  #why: HoldReason | null = null;
  /** The audio was seen not playing since this paused it. */
  #sawPaused = false;
  readonly #audio: () => ExternalAudio;

  constructor(audio: () => ExternalAudio = externalAudio) {
    this.#audio = audio;
    // Listens for the page's events from now on.
    audio();
  }

  /** Why it is paused by this, or null. */
  get why(): HoldReason | null {
    return this.#why;
  }

  /** True while the page's audio is playing (and so counts as playback). */
  playing(): boolean {
    return this.#audio().playing();
  }

  /** Pause the audio for `why`, if it plays; or make a pause this holds one for good. */
  hold(why: HoldReason): void {
    if (this.#why) {
      if (why === "good") this.#why = "good";
      return;
    }
    const audio = this.#audio();
    if (!audio.playing()) return;
    this.#why = why;
    this.#sawPaused = false;
    audio.pause();
    if (!audio.playing()) this.#sawPaused = true;
  }

  /**
   * Hold a pause this holds for `from` for `to` instead, as when the reader
   * went quiet while its own voice is speaking: the audio then waits for the
   * voice, not for the reader. Nothing when it is not held for `from`.
   */
  change(
    from: Exclude<HoldReason, "good">,
    to: Exclude<HoldReason, "good">,
  ): void {
    if (this.#why === from) this.#why = to;
  }

  /** Resume the audio this paused for `why`; nothing for another reason, or for good. */
  release(why: Exclude<HoldReason, "good">): void {
    if (this.#why !== why) return;
    this.#why = null;
    this.#audio().resume();
  }

  /** Let go of every pause but one for good, for a call or a reading that ended. */
  releaseAll(): void {
    if (this.#why === "voice" || this.#why === "reader")
      this.release(this.#why);
  }

  /**
   * Look again: audio that plays while this holds it, after it was seen
   * paused, was played by the page (the reader pressed play), so whatever
   * paused it is over. Audio still playing because its pause has not taken
   * effect yet is still held.
   */
  check(): void {
    if (!this.#why) return;
    if (!this.#audio().playing()) this.#sawPaused = true;
    else if (this.#sawPaused) this.#why = null;
  }
}
