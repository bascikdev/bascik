/**
 * Where the live lane's servers listen, for playwright.live.config.ts and
 * the live spec. The demo is on the main lane's starter port: the two lanes
 * both build demo/dist, so they cannot run at once anyway.
 */

/** The demo, pointed at the recorders. */
export const DEMO_PORT = 4478;

/** A recorder in front of each provider, which saves the call as a cassette. */
export const RECORDERS: Record<string, number> = {
  "gemini-live": 4490,
  "azure-voice-live": 4491,
};
