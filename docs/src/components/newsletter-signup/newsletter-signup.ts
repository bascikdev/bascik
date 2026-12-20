const form = document.getElementById("form") as HTMLFormElement;
const email = document.getElementById("email") as HTMLInputElement;
const submit = document.getElementById("submit") as HTMLButtonElement;
const status = document.getElementById("status") as HTMLElement;
const check = document.getElementById("check") as HTMLElement;

/**
 * The check that the sender is a person: Cloudflare Turnstile, rendered explicitly
 * (https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/). Its script is loaded the
 * first time someone uses the form, never when the page opens, so a visit that does not sign up makes no
 * request to Cloudflare (and Lighthouse, which never focuses the field, sees none). The check runs while the
 * person types; the service redeems the token once (newsletter/src/turnstile.ts).
 */
const TURNSTILE_SCRIPT =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
/** The service accepts only tokens made for this action (newsletter/src/turnstile.ts, SIGNUP_ACTION). */
const ACTION = "newsletter-signup";
/**
 * How long a sign-up waits for the check: long enough for a slow connection to load the script and for a
 * person to answer an interactive challenge, short enough that a check that never ends is reported.
 */
const CHECK_WAIT_MS = 60_000;

interface Turnstile {
  render(
    container: HTMLElement,
    options: Record<string, unknown>,
  ): string | undefined;
  reset(widget: string): void;
  remove(widget: string): void;
}

// Each way the check can end without a token has its own words, so the person knows what to do.
const CHECK_MESSAGES = {
  // The script did not load: offline, or a content blocker refused challenges.cloudflare.com.
  "no-script":
    "The check that you are a person could not load. Reload the page; if it still fails, allow challenges.cloudflare.com in your content blocker.",
  // Turnstile reported an error, or did not pass this browser.
  failed:
    "The check that you are a person did not pass. Reload the page and try again.",
  // No answer within CHECK_WAIT_MS.
  slow: "The check that you are a person did not finish. Reload the page and try again.",
} as const;

let script: "not-loaded" | "loading" | "loaded" | "failed" = "not-loaded";
let widget: string | undefined;
/** The current unspent token, or "" while there is none. */
let token = "";
let widgetFailed = false;
/** True while a sign-up waits for its token (not while it is being sent). */
let waitingForCheck = false;
/** Called whenever the check's state changes; a waiting sign-up sets it. */
let changed = (): void => {};

const row = email.parentElement as HTMLElement;
/** The size the widget was last drawn at. */
let drawnSize: "flexible" | "compact" = "compact";

/** "flexible" needs 300px; a narrower form (a phone, a split screen) gets the compact widget. */
function widgetSize(): "flexible" | "compact" {
  return row.clientWidth >= 300 ? "flexible" : "compact";
}

function render(): void {
  const turnstile = (window as unknown as { turnstile?: Turnstile }).turnstile;
  try {
    if (!turnstile) throw new Error("no turnstile");
    widget = turnstile.render(check, {
      sitekey: form.dataset.turnstileSitekey,
      action: ACTION,
      // Invisible unless Turnstile needs the person to interact; then it shows under the field.
      appearance: "interaction-only",
      // The site's theme, which can differ from the system's.
      theme:
        getComputedStyle(document.documentElement).colorScheme === "light"
          ? "light"
          : "dark",
      size: (drawnSize = widgetSize()),
      // The token is sent by the submit handler below, so Turnstile writes no field of its own.
      "response-field": false,
      "refresh-expired": "auto",
      callback: (value: string) => {
        token = value;
        widgetFailed = false;
        changed();
      },
      "error-callback": () => {
        token = "";
        widgetFailed = true;
        changed();
        // Handled: the person sees our message.
        return true;
      },
      // An expired token is renewed by Turnstile itself (refresh-expired), so there is only nothing to send now.
      "expired-callback": () => {
        token = "";
      },
      "timeout-callback": () => {
        token = "";
      },
      // A sign-up waiting on the check is told what to do; otherwise the status would only say "Checking…".
      "before-interactive-callback": () => {
        check.dataset.shown = "";
        if (waitingForCheck) show("busy", waiting());
      },
      "after-interactive-callback": () => {
        delete check.dataset.shown;
        if (waitingForCheck) show("busy", waiting());
      },
    });
    script = "loaded";
  } catch {
    script = "failed";
  }
  changed();
}

/**
 * The widget takes the site's theme and its size when it is rendered, and Turnstile cannot change either
 * afterwards. So it is drawn again when the person switches the site's theme (a shown challenge never sits in
 * the other theme's panel), and when the form gets narrower or wider than the 300px a flexible widget needs (a
 * split screen resized, a phone rotated), so it never runs past the panel's edge. Drawing it again drops the
 * unsent token; the new widget issues another.
 */
function redraw(): void {
  const turnstile = (window as unknown as { turnstile?: Turnstile }).turnstile;
  if (widget === undefined || !turnstile) return;
  turnstile.remove(widget);
  widget = undefined;
  token = "";
  delete check.dataset.shown;
  render();
}
new MutationObserver(redraw).observe(document.documentElement, {
  attributeFilter: ["data-theme"],
});
new ResizeObserver(() => {
  if (widgetSize() !== drawnSize) redraw();
}).observe(row);

/** Loads Turnstile's script once; later calls do nothing. */
function startCheck(): void {
  if (script !== "not-loaded") return;
  script = "loading";
  const tag = document.createElement("script");
  tag.src = TURNSTILE_SCRIPT;
  tag.async = true;
  tag.addEventListener("load", render);
  tag.addEventListener("error", () => {
    script = "failed";
    changed();
  });
  document.head.append(tag);
}

/** Waits for a token, at most CHECK_WAIT_MS. */
function checked(): Promise<"ready" | keyof typeof CHECK_MESSAGES> {
  return new Promise((resolve) => {
    let timer = 0;
    const finish = (outcome: "ready" | keyof typeof CHECK_MESSAGES) => {
      clearTimeout(timer);
      changed = () => {};
      resolve(outcome);
    };
    timer = window.setTimeout(() => finish("slow"), CHECK_WAIT_MS);
    changed = () => {
      if (token) finish("ready");
      else if (script === "failed") finish("no-script");
      else if (widgetFailed) finish("failed");
    };
    changed();
  });
}

/** Tokens are single use: once one is sent, the widget is reset so the next sign-up gets a fresh one. */
function spend(): string {
  const spent = token;
  token = "";
  const turnstile = (window as unknown as { turnstile?: Turnstile }).turnstile;
  if (widget !== undefined) turnstile?.reset(widget);
  return spent;
}

/** What a sign-up waiting for its token says: while Turnstile shows its widget, the person has to act. */
function waiting(): string {
  return check.dataset.shown === undefined
    ? "Checking…"
    : "Complete the check below to send your sign-up.";
}

function show(state: "ok" | "error" | "busy", message: string): void {
  status.dataset.state = state;
  status.textContent = message;
  submit.disabled = state === "busy";
}

// The first focus on the field, or a press anywhere on the form, starts the check while the person types.
form.addEventListener("focusin", startCheck);
form.addEventListener("pointerdown", startCheck);

form.addEventListener("submit", async (event: SubmitEvent) => {
  event.preventDefault();
  if (!form.checkValidity()) {
    form.reportValidity();
    return;
  }
  // A submit that came before any focus (a browser that fills and sends the form) still loads the check.
  startCheck();
  if (!token) show("busy", waiting());
  waitingForCheck = true;
  const outcome = await checked();
  waitingForCheck = false;
  if (outcome !== "ready") {
    // Nothing is posted: the service would refuse a sign-up without a token.
    show("error", CHECK_MESSAGES[outcome]);
    // Back to the field, as for the service's refusals: the disabled button had lost the focus.
    email.focus();
    return;
  }
  show("busy", "Sending…");
  const body = new URLSearchParams(
    new FormData(form) as unknown as Record<string, string>,
  );
  body.set("cf-turnstile-response", spend());
  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: { accept: "application/json" },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    const answer = (await response.json()) as {
      ok?: boolean;
      message?: string;
    };
    if (typeof answer.message !== "string") throw new Error("no message");
    show(answer.ok ? "ok" : "error", answer.message);
    if (answer.ok) form.reset();
    else email.focus();
  } catch {
    // The service did not answer, or answered with something that is not ours.
    show(
      "error",
      "Sign-up is not reachable right now. Please try again in a few minutes.",
    );
  }
});
