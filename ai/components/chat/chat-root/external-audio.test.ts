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

  it("keeps holding audio whose pause takes effect later, as a frame's tour paused by message", () => {
    // pause() only posts a message; the frame answers a few frames later.
    const audio = fake();
    const answers: (() => void)[] = [];
    audio.pause = () => {
      audio.log.push("pause");
      answers.push(() => {
        audio.on = false;
      });
    };
    const hold = new ExternalHold(() => audio);
    hold.hold("voice");
    hold.check(); // the next frame: still reported playing
    expect(hold.why).toBe("voice");
    answers.shift()!(); // the frame says it paused
    hold.check();
    expect(hold.why).toBe("voice");
    hold.release("voice");
    expect(audio.log).toEqual(["pause", "resume"]);
    expect(hold.why).toBeNull();
  });

  it("lets go of late-pausing audio the page plays again after it was seen paused", () => {
    const audio = fake();
    let answer = (): void => {};
    audio.pause = () => {
      audio.log.push("pause");
      answer = () => {
        audio.on = false;
      };
    };
    const hold = new ExternalHold(() => audio);
    hold.hold("good");
    hold.check();
    answer();
    hold.check();
    expect(hold.why).toBe("good");
    audio.on = true; // the reader pressed play
    hold.check();
    expect(hold.why).toBeNull();
  });

  it("changes a pause held for the reader into one held for its own voice", () => {
    const audio = fake();
    const hold = new ExternalHold(() => audio);
    hold.hold("reader");
    hold.change("reader", "voice");
    expect(hold.why).toBe("voice");
    hold.release("reader");
    expect(audio.log).toEqual(["pause"]);
    hold.release("voice");
    expect(audio.log).toEqual(["pause", "resume"]);
  });

  it("changes nothing held for another reason, or for good", () => {
    const audio = fake();
    const hold = new ExternalHold(() => audio);
    hold.hold("good");
    hold.change("reader", "voice");
    expect(hold.why).toBe("good");
  });
});
