// A save hook for `bascik-studio --save-hook`: each write the studio makes,
// appended as one JSON line to the file STUDIO_SAVE_LOG names.
import { appendFile } from "node:fs/promises";
import type { SaveEvent } from "../src/saves.ts";

export default async function onSave(event: SaveEvent): Promise<void> {
  const line = JSON.stringify({ at: new Date().toISOString(), ...event });
  await appendFile(process.env.STUDIO_SAVE_LOG!, line + "\n");
}
