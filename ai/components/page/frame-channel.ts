/*
 * A message channel between a page and a frame it shows, checked on both
 * sides. `postMessage` lets any window send to any other, so each side
 * accepts a message only when it comes from the one window it expects
 * (`event.source`), from the one origin it expects (`event.origin`, exactly),
 * and is an envelope `{ type, ... }` whose type it accepts. It posts only
 * with that exact origin as the target, never `"*"`, so a frame that has
 * been navigated elsewhere receives nothing.
 *
 * In the page:
 *   const channel = createFrameChannel(frame, "https://maps.example", {
 *     accept: ["ready", "location"],
 *     onMessage: (message) => { ... },
 *   });
 *   channel.send({ type: "control", action: "pause" });
 *
 * In the framed page, the mirror:
 *   const channel = createParentChannel("https://chat.example", {
 *     accept: ["control"],
 *     onMessage: (message) => { ... },
 *   });
 *   channel.send({ type: "ready" });
 */

/** A message on the channel: a type, and any other fields. */
export interface FrameEnvelope {
  type: string;
  [field: string]: unknown;
}

export interface FrameChannelOptions {
  /** The message types this side takes; any other is ignored. */
  accept: readonly string[];
  /** Called with each message that passed every check. */
  onMessage?: (message: FrameEnvelope, event: MessageEvent) => void;
  /** The longest message taken, as JSON characters. Default 65536. */
  maxLength?: number;
}

export interface FrameChannel {
  /** Post a message to the other side, at the exact origin. False when there is no window to post to. */
  send(message: FrameEnvelope): boolean;
  /** Stop listening. */
  close(): void;
}

const TYPE = /^[A-Za-z][\w:.-]{0,63}$/;

/**
 * An origin exactly as `MessageEvent.origin` gives it: `scheme://host[:port]`.
 * Throws for `"*"`, for `"null"` (an opaque origin, which any sandboxed page
 * has, so it names nobody) and for anything that is not an origin.
 */
export function exactOrigin(value: string): string {
  if (value === "*" || value === "null") {
    throw new Error(`A frame channel needs one exact origin, not "${value}".`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`"${value}" is not an origin.`);
  }
  if (url.origin === "null" || url.origin !== value.replace(/\/$/, "")) {
    throw new Error(
      `"${value}" is not an origin: give scheme, host and port only.`,
    );
  }
  return url.origin;
}

/** What a message event carries that the checks read. */
export interface Received {
  data: unknown;
  origin: string;
  source: unknown;
}

/**
 * The envelope in `event`, when it passes every check: sent by `source`,
 * from `origin` exactly, a plain object whose `type` is one of `accept`, and
 * no longer than `maxLength` as JSON. Null otherwise. The envelope returned
 * is a copy, so what the sender changes later is not seen.
 */
export function acceptFrameMessage(
  event: Received,
  expected: { origin: string; source: unknown },
  accept: readonly string[],
  maxLength = 65_536,
): FrameEnvelope | null {
  if (!expected.source || event.source !== expected.source) return null;
  if (event.origin !== expected.origin) return null;
  const { data } = event;
  if (typeof data !== "object" || data === null || Array.isArray(data))
    return null;
  const prototype = Object.getPrototypeOf(data);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const type = (data as { type?: unknown }).type;
  if (typeof type !== "string" || !TYPE.test(type) || !accept.includes(type))
    return null;
  let text: string;
  try {
    text = JSON.stringify(data);
  } catch {
    return null;
  }
  if (text.length > maxLength) return null;
  return JSON.parse(text) as FrameEnvelope;
}

/** Check an envelope this side is about to send. */
function outgoing(message: FrameEnvelope): FrameEnvelope {
  if (
    typeof message !== "object" ||
    message === null ||
    typeof message.type !== "string" ||
    !TYPE.test(message.type)
  ) {
    throw new Error("A frame message is an object with a type.");
  }
  return message;
}

function channel(
  target: () => Window | null,
  origin: string,
  options: FrameChannelOptions,
  host: Window,
): FrameChannel {
  const exact = exactOrigin(origin);
  const accept = [...options.accept];
  const listener = (event: MessageEvent): void => {
    const message = acceptFrameMessage(
      event,
      { origin: exact, source: target() },
      accept,
      options.maxLength,
    );
    if (message) options.onMessage?.(message, event);
  };
  host.addEventListener("message", listener);
  return {
    send(message) {
      const window = target();
      if (!window) return false;
      window.postMessage(outgoing(message), exact);
      return true;
    },
    close() {
      host.removeEventListener("message", listener);
    },
  };
}

/**
 * The page's side of a channel with `frame`, whose page is at `targetOrigin`.
 * It reads the frame's window at each message, so a frame that loads another
 * page keeps the channel, and the origin check still holds.
 */
export function createFrameChannel(
  frame: HTMLIFrameElement,
  targetOrigin: string,
  options: FrameChannelOptions,
): FrameChannel {
  return channel(() => frame.contentWindow, targetOrigin, options, window);
}

/**
 * The framed page's side of a channel with the page that frames it, at
 * `targetOrigin`. A page that is not in a frame gets a channel that sends
 * nothing.
 */
export function createParentChannel(
  targetOrigin: string,
  options: FrameChannelOptions,
): FrameChannel {
  return channel(
    () => (window.parent !== window ? window.parent : null),
    targetOrigin,
    options,
    window,
  );
}
