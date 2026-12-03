import { describe, expect, it } from "vitest";
import { ExternalHold, type ExternalAudio } from "./external-audio.ts";

function fake(playing = true): ExternalAudio & { log: string[]; on: boolean } {
  const audio = {
    on: playing,
    log: [] as string[],
    playing: () => audio.on,
    pause: () => {
      audio.on = false;
      audio.log.push("pause");
    },
    resume: () => {
      audio.on = true;
      audio.log.push("resume");
    },
  };
  return audio;
}

describe("ExternalHold", () => {
  it("pauses audio that plays while its own voice speaks, and resumes it after", () => {
    const audio = fake();
    const hold = new ExternalHold(() => audio);
    hold.hold("voice");
    expect(hold.why).toBe("voice");
    hold.release("reader");
    expect(audio.log).toEqual(["pause"]);
    hold.release("voice");
    expect(audio.log).toEqual(["pause", "resume"]);
    expect(hold.why).toBeNull();
  });

  it("does not pause, or later resume, audio that was not playing", () => {
    const audio = fake(false);
    const hold = new ExternalHold(() => audio);
    hold.hold("reader");
    hold.release("reader");
    expect(audio.log).toEqual([]);
  });

  it("keeps a pause for good: the reader spoke over it", () => {
    const audio = fake();
    const hold = new ExternalHold(() => audio);
    hold.hold("reader");
    hold.hold("good");
    hold.release("reader");
    hold.releaseAll();
    expect(audio.log).toEqual(["pause"]);
    expect(hold.why).toBe("good");
  });

  it("keeps the first reason when asked again for another", () => {
    const audio = fake();
    const hold = new ExternalHold(() => audio);
    hold.hold("voice");
    hold.hold("reader");
    expect(hold.why).toBe("voice");
    hold.releaseAll();
    expect(audio.log).toEqual(["pause", "resume"]);
  });

  it("lets go once the page plays the audio again by itself", () => {
    const audio = fake();
    const hold = new ExternalHold(() => audio);
    hold.hold("good");
    expect(audio.log).toEqual(["pause"]);
    audio.on = true; // the reader pressed play
    hold.check();
    expect(hold.why).toBeNull();
    hold.release("voice");
    expect(audio.log).toEqual(["pause"]);
  });
});
