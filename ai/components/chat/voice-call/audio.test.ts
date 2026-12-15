import { describe, expect, test } from "vitest";
import {
  CHUNK,
  MUTE_TAIL,
  silentChunk,
  QUIET_FOR,
  barTransform,
  decodePcm16,
  encodePcm16,
  isPlaying,
  measureSpeech,
  SPEECH_ON,
  SPEECH_ON_OVER_AUDIO,
  pcmChunker,
} from "./audio.ts";

describe("PCM", () => {
  test("decodes 16-bit little-endian samples to -1..1", () => {
    // 0, 16384, -32768 as little-endian bytes.
    const base64 = btoa(String.fromCharCode(0, 0, 0, 0x40, 0, 0x80));
    expect([...decodePcm16(base64)]).toEqual([0, 0.5, -1]);
  });

  test("drops a trailing odd byte", () => {
    expect(decodePcm16(btoa(String.fromCharCode(0, 0x40, 7)))).toHaveLength(1);
  });

  test("encodes scaled samples, and decodes back to them", () => {
    const encoded = encodePcm16([0, 16_384, -32_768]);
    expect([...decodePcm16(encoded)]).toEqual([0, 0.5, -1]);
  });
});

describe("pcmChunker", () => {
  test("gives a block's level, and a chunk once there is enough", () => {
    const chunker = pcmChunker(4);
    expect(chunker.add(new Float32Array([0.5, -0.5]))).toBe(0.5);
    expect(chunker.take()).toBeNull();
    chunker.add(new Float32Array([0, 0]));
    const chunk = chunker.take();
    expect(chunk).not.toBeNull();
    expect(decodePcm16(chunk!)).toHaveLength(4);
    expect(chunker.take()).toBeNull();
  });

  test("clips samples past full scale, and counts an empty block as silent", () => {
    const chunker = pcmChunker(1);
    expect(chunker.add(new Float32Array([]))).toBe(0);
    chunker.add(new Float32Array([2]));
    expect(decodePcm16(chunker.take()!)[0]).toBeCloseTo(32_767 / 32_768);
  });
});

describe("measureSpeech", () => {
  const quiet = () => ({ level: 0, speaking: false, quietAt: 0 });

  test("rises fast, so speech starts at once", () => {
    const speech = quiet();
    measureSpeech(speech, 0.1, 0);
    expect(speech.level).toBeCloseTo(0.4);
    expect(speech.speaking).toBe(true);
  });

  test("falls slowly, and ends speech only after a quiet spell", () => {
    const speech = { level: 0.05, speaking: true, quietAt: 0 };
    measureSpeech(speech, 0, 1_000);
    expect(speech.level).toBeCloseTo(0.047);
    expect(speech.quietAt).toBe(1_000);
    measureSpeech(speech, 0, 1_000 + QUIET_FOR);
    expect(speech.speaking).toBe(true);
    measureSpeech(speech, 0, 1_001 + QUIET_FOR);
    expect(speech.speaking).toBe(false);
  });

  test("a loud block in a quiet spell starts the spell again", () => {
    const speech = { level: 0.1, speaking: true, quietAt: 500 };
    measureSpeech(speech, 0.02, 600);
    expect(speech.quietAt).toBe(0);
  });
});

describe("the meter and playback", () => {
  test("draws each bar to its shape, never flat", () => {
    expect(barTransform(0, 0)).toBe("scaleY(0.12)");
    expect(barTransform(1, 2)).toBe("scaleY(1.00)");
    expect(barTransform(1, 0)).toBe("scaleY(0.55)");
  });

  test("is playing while queued audio is ahead of the clock", () => {
    expect(isPlaying({ playback: { currentTime: 1 }, nextAt: 2 })).toBe(true);
    expect(isPlaying({ playback: { currentTime: 2 }, nextAt: 2 })).toBe(false);
  });
});

describe("muting", () => {
  test("a chunk of silence is a tenth of a second of zeros", () => {
    const samples = decodePcm16(silentChunk());
    expect(samples).toHaveLength(CHUNK);
    expect(samples.every((sample) => sample === 0)).toBe(true);
    // Longer than the longest pause a call can be set up with (3000 ms).
    expect((MUTE_TAIL * CHUNK) / 16).toBeGreaterThan(3000);
    expect((MUTE_TAIL * CHUNK) / 16).toBeLessThanOrEqual(3500);
  });

  test("reset forgets what was captured before the microphone was switched off", () => {
    const chunks = pcmChunker(4);
    chunks.add(new Float32Array([0.5, 0.5, 0.5]));
    chunks.reset();
    chunks.add(new Float32Array([0.25, 0.25, 0.25, 0.25]));
    const taken = decodePcm16(chunks.take()!);
    expect(taken).toHaveLength(4);
    expect([...taken].every((sample) => Math.abs(sample - 0.25) < 0.001)).toBe(
      true,
    );
  });
});

describe("measureSpeech over other audio", () => {
  test("needs a louder voice to count as speech", () => {
    const quietly = (on?: number) => {
      const speech = { level: 0, speaking: false, quietAt: 0 };
      // A level of 0.2 once smoothed: over SPEECH_ON, under SPEECH_ON_OVER_AUDIO.
      for (let at = 0; at < 20; at++) measureSpeech(speech, 0.025, at * 8, on);
      return speech.speaking;
    };
    expect(SPEECH_ON).toBeLessThan(0.2);
    expect(SPEECH_ON_OVER_AUDIO).toBeGreaterThan(0.2);
    expect(quietly()).toBe(true);
    expect(quietly(SPEECH_ON_OVER_AUDIO)).toBe(false);
  });
});
