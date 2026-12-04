/**
 * The ports the browser tests' servers listen on. They start at 4477, or at
 * `BASCIK_AI_E2E_PORT` when it is set, for a machine where those are taken:
 * the demo, then the starter, the stand-in model server, and the two
 * stand-in voice providers.
 */
const base = Number(process.env.BASCIK_AI_E2E_PORT ?? 4477);
if (!Number.isInteger(base) || base < 1024 || base > 65_530) {
  throw new Error(`BASCIK_AI_E2E_PORT must be a port from 1024 to 65530.`);
}

export const PORT = base;
export const STARTER_PORT = base + 1;
export const MODEL_PORT = base + 2;
export const VOICE_PORT = base + 3;
export const AZURE_VOICE_PORT = base + 4;
