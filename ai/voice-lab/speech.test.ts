import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SENTENCES } from "./speech.ts";

const liveSpec = readFileSync(
  join(import.meta.dirname, "..", "live", "voice-live.spec.ts"),
  "utf8",
);

describe("SENTENCES", () => {
  it("holds exactly what the live specs say aloud, so voice:sentences asks for no recording nothing plays", () => {
    const said = new Set(
      [...liveSpec.matchAll(/utterance\(\s*SENTENCES\.(\w+)\s*\)/g)].map(
        (match) => match[1],
      ),
    );
    expect([...said].sort()).toEqual(Object.keys(SENTENCES).sort());
  });
});
