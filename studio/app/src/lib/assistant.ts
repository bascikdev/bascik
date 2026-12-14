// Whether the person's own AI assistant is connected, for a theme that
// names a status address (src/theme.ts, `assistant.status`). One state,
// shared by the header's status link and the panel's section, so the two
// never disagree. The rules:
// - The address is read with the person's cookies (it is the host's, on
//   another origin when the host's app and the studio are apart).
// - 200 with `{ connected: [{ name, since }] }`: "connected" with the names
//   when the list has any, else "none".
// - Anything else (a refusal, the host down, a body that is not that
//   shape, no network): "unknown". The studio never says "not connected"
//   when it could not tell; it says it could not check.
// - No answer within TIMEOUT_MS: "unknown", as any other failure.
// - It is read when a theme starts it, and again each time the studio's
//   tab comes back into view, so connecting in another tab shows on return.
//   An answer to an older read that arrives after a newer one is dropped.
// - Until the first answer, no state is shown: the header's status link
//   and the panel's status line stay hidden (the requests to try show).
export type AssistantState =
  | { kind: "connected"; names: string[] }
  | { kind: "none" }
  | { kind: "unknown" };

/** The state an answer from the status address means. */
export function stateOf(status: number, body: unknown): AssistantState {
  const list = (body as { connected?: unknown } | null)?.connected;
  if (status !== 200 || !Array.isArray(list)) return { kind: "unknown" };
  const names: string[] = [];
  for (const each of list) {
    const name = (each as { name?: unknown } | null)?.name;
    if (typeof name !== "string" || name.trim() === "") {
      return { kind: "unknown" };
    }
    if (!names.includes(name.trim())) names.push(name.trim());
  }
  return names.length === 0 ? { kind: "none" } : { kind: "connected", names };
}

/** "Claude", "Claude and Copilot", "Claude, Copilot and Gemini". */
export function namesOf(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// Each component's script is bundled on its own, so this module's
// variables are not shared between them: the state lives on the document
// (the root element's `data-assistant`, the last state as JSON) and each
// new state is sent as `studio:assistant` on `document`, as lib/words.ts
// does for the mode.
const EVENT = "studio:assistant";

/** Draw with every state from now on, starting with the last one known. */
export function onAssistant(listener: (state: AssistantState) => void): void {
  document.addEventListener(EVENT, (event) =>
    listener((event as CustomEvent<AssistantState>).detail),
  );
  const last = document.documentElement.dataset.assistant;
  if (last) listener(JSON.parse(last) as AssistantState);
}

/** How long a read of the status address may take. */
export const TIMEOUT_MS = 10_000;
/** The newest read started; an answer to an older one is dropped. */
let reads = 0;

async function check(address: string, timeout: number): Promise<void> {
  const read = ++reads;
  let next: AssistantState;
  try {
    const response = await fetch(address, {
      credentials: "include",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeout),
    });
    next = stateOf(response.status, await response.json().catch(() => null));
  } catch {
    next = { kind: "unknown" };
  }
  if (read !== reads) return;
  document.documentElement.dataset.assistant = JSON.stringify(next);
  document.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
}

/** Start reading the status address. The header calls it, once. */
export function watchAssistant(address: string, timeout = TIMEOUT_MS): void {
  void check(address, timeout);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void check(address, timeout);
  });
}
