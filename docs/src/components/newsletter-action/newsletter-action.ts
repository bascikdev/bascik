const root = document.getElementById("root") as HTMLElement;
const lead = document.getElementById("lead") as HTMLElement;
const go = document.getElementById("go") as HTMLButtonElement;
const status = document.getElementById("status") as HTMLElement;

function show(state: "ok" | "error" | "busy", message: string): void {
  status.dataset.state = state;
  status.textContent = message;
  go.disabled = state === "busy";
}

// The link's token, or null when a mail app mangled the link so that it cannot be read.
let token: string | null;
try {
  token = decodeURIComponent(location.hash.slice(1));
} catch {
  token = null;
}
// The token is kept here and taken out of the address bar, so it is not left in the browser's history.
if (token) history.replaceState(null, "", location.pathname);

if (token === null) {
  show(
    "error",
    "This link is not valid. Use the button in the most recent email from us.",
  );
} else if (token === "") {
  show(
    "error",
    "This page works from a link in an email from us. Open that email and use its link.",
  );
} else {
  lead.hidden = false;
  go.hidden = false;
}

go.addEventListener("click", async () => {
  show("busy", "One moment…");
  try {
    const response = await fetch(root.dataset.endpoint as string, {
      method: "POST",
      headers: { accept: "application/json" },
      body: new URLSearchParams({ token: token ?? "" }),
      signal: AbortSignal.timeout(20_000),
    });
    const answer = (await response.json()) as {
      ok?: boolean;
      message?: string;
    };
    if (typeof answer.message !== "string") throw new Error("no message");
    show(answer.ok ? "ok" : "error", answer.message);
    if (answer.ok) {
      // Done: the button has nothing left to do.
      lead.hidden = true;
      go.hidden = true;
    }
  } catch {
    show(
      "error",
      "The newsletter is not reachable right now. Please try again in a few minutes.",
    );
  }
});
