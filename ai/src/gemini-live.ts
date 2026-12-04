/**
 * A `VoiceProvider` for Google's Gemini Live API, through the Gemini
 * Developer API (an AI Studio key).
 *
 * The server asks Google for a one-use token with the session's whole setup
 * locked into it: the model, the system prompt, and the tools. The browser
 * connects to Google with that token, so it never sees the API key and
 * cannot change what the session may do.
 */
import type { AnyTool, ToolInputSchema } from "./model.ts";
import { pauseMsOf, turnSettingsOf } from "./voice/pause.ts";
import { positiveSeconds } from "./voice/seconds.ts";
import type {
  VoiceProvider,
  VoiceSessionConfig,
  VoiceTicket,
} from "./voice.ts";

export interface GeminiLiveOptions {
  /** Defaults to GEMINI_API_KEY from the environment. */
  apiKey?: string;
  /** A model that supports live sessions. */
  model?: string;
  /** One of the provider's voice names. Left out, the provider picks. */
  voice?: string;
  /**
   * How long the reader may be silent before their turn is taken as over,
   * in milliseconds (default 800, from 200 to 3000). Higher waits through a
   * pause for thought; lower answers sooner.
   */
  pauseMs?: number;
  /**
   * The provider's own `realtimeInputConfig`, laid over the default
   * (`{ automaticActivityDetection: { silenceDurationMs: pauseMs } }`):
   * `automaticActivityDetection.endOfSpeechSensitivity`, `activityHandling`,
   * `turnCoverage`, and the rest. The token locks it in with the prompt.
   */
  realtimeInput?: Record<string, unknown>;
  /** How long a ticket may be used to start a session, in seconds, more than 0 (default 60). */
  startWithinSeconds?: number;
  /** How long a session may last, in seconds, more than 0 (default 900, the provider's own limit for audio). */
  sessionSeconds?: number;
  /** The provider's HTTP and WebSocket roots. Replace them for a test server or a proxy. */
  httpBase?: string;
  wsBase?: string;
  /** Replace `fetch`, for a test. */
  fetch?: typeof fetch;
  /**
   * How long the provider has to answer the request for a token, body
   * included, in milliseconds (default 15 000).
   */
  timeoutMs?: number;
}

/** The most of the provider's answer that is read. A token's is a few hundred bytes. */
const MAX_ANSWER_BYTES = 64_000;

/** The answer's body as text, or null when it is longer than `MAX_ANSWER_BYTES`. */
async function boundedText(response: Response): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let seen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    seen += value.byteLength;
    if (seen > MAX_ANSWER_BYTES) {
      // The rest is not read: the connection is let go.
      await reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

const HTTP_BASE = "https://generativelanguage.googleapis.com";
const WS_BASE = "wss://generativelanguage.googleapis.com";
const SERVICE = "google.ai.generativelanguage.v1beta.GenerativeService";

/** The provider writes JSON Schema types in capitals. */
function declaration(tool: AnyTool): Record<string, unknown> {
  const schema: ToolInputSchema = tool.inputSchema;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).map(([name, property]) => [
      name,
      {
        type: property.type.toUpperCase(),
        ...(property.description ? { description: property.description } : {}),
        // Gemini takes `enum` on strings only; a number list is still
        // checked before the tool runs.
        ...(property.type === "string" && property.enum?.length
          ? { format: "enum", enum: property.enum }
          : {}),
      },
    ]),
  );
  return {
    name: tool.name,
    description: tool.description,
    // A tool with no input declares no parameters: an empty object schema is refused.
    ...(Object.keys(properties).length
      ? {
          parameters: {
            type: "OBJECT",
            properties,
            ...(schema.required?.length ? { required: schema.required } : {}),
          },
        }
      : {}),
  };
}

/** The session setup the token locks in. */
export function geminiLiveSetup(
  config: VoiceSessionConfig,
  options: {
    model: string;
    voice?: string;
    pauseMs?: number;
    realtimeInput?: Record<string, unknown>;
  },
): Record<string, unknown> {
  const detection = options.realtimeInput?.automaticActivityDetection;
  return {
    model: options.model,
    generationConfig: {
      responseModalities: ["AUDIO"],
      ...(options.voice
        ? {
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: options.voice },
              },
            },
          }
        : {}),
    },
    systemInstruction: { parts: [{ text: config.system }] },
    ...(config.tools.length
      ? { tools: [{ functionDeclarations: config.tools.map(declaration) }] }
      : {}),
    // What each side says, as text: the captions and the stored conversation.
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // How long a pause ends the reader's turn.
    realtimeInputConfig: {
      ...options.realtimeInput,
      automaticActivityDetection: {
        silenceDurationMs: pauseMsOf(options.pauseMs),
        ...(typeof detection === "object" && detection !== null
          ? detection
          : {}),
      },
    },
  };
}

export function geminiLiveVoice(
  options: GeminiLiveOptions = {},
): VoiceProvider {
  const {
    model = "models/gemini-3.8-live",
    voice,
    startWithinSeconds = 60,
    sessionSeconds = 900,
    httpBase = HTTP_BASE,
    wsBase = WS_BASE,
    timeoutMs = 15_000,
  } = options;
  // A setting that cannot be used is told to the developer now, not to a reader later.
  const pauseMs = pauseMsOf(options.pauseMs);
  const realtimeInput = turnSettingsOf("realtimeInput", options.realtimeInput);
  // A token that has lapsed before it is used, or never lapses, is refused.
  positiveSeconds("startWithinSeconds", startWithinSeconds, { finite: true });
  positiveSeconds("sessionSeconds", sessionSeconds, { finite: true });
  const send = options.fetch ?? fetch;
  return {
    protocol: "gemini-live",
    async createSession(config): Promise<VoiceTicket> {
      const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
      if (!apiKey) throw new Error("No Gemini API key is set.");
      const at = (seconds: number): string =>
        new Date(Date.now() + seconds * 1000).toISOString();
      // One limit for the whole answer: a provider that takes the request
      // and says nothing, or never finishes its body, does not hold the reader.
      const signal = AbortSignal.timeout(timeoutMs);
      const late = (error: unknown): never => {
        throw signal.aborted
          ? new Error("The voice provider did not answer in time.")
          : error;
      };
      const response = await send(`${httpBase}/v1beta/auth_tokens`, {
        method: "POST",
        signal,
        headers: {
          "x-goog-api-key": apiKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          uses: 1,
          newSessionExpireTime: at(startWithinSeconds),
          expireTime: at(sessionSeconds),
          bidiGenerateContentSetup: geminiLiveSetup(config, {
            model,
            voice,
            pauseMs,
            realtimeInput,
          }),
        }),
      }).catch(late);
      const text = await boundedText(response).catch(late);
      let body: { name?: string; error?: { message?: string } } = {};
      try {
        const parsed: unknown = JSON.parse(text ?? "");
        if (typeof parsed === "object" && parsed !== null) body = parsed;
      } catch {
        // Not JSON, or too long to read: answered below by its status.
      }
      if (!response.ok || !body.name) {
        throw new Error(
          `The voice provider answered ${response.status}${body.error?.message ? `: ${body.error.message.slice(0, 300)}` : ""}`,
        );
      }
      return {
        protocol: "gemini-live",
        url: `${wsBase}/ws/${SERVICE}.BidiGenerateContentConstrained?access_token=${encodeURIComponent(body.name)}`,
        // The token carries the rest of the setup; the model has to be named again.
        setup: { setup: { model } },
        label: `Gemini Live · ${model.replace(/^models\//, "")}`,
      };
    },
  };
}
