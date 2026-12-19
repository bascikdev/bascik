const form = document.getElementById("form") as HTMLFormElement;
const email = document.getElementById("email") as HTMLInputElement;
const submit = document.getElementById("submit") as HTMLButtonElement;
const status = document.getElementById("status") as HTMLElement;

function show(state: "ok" | "error" | "busy", message: string): void {
  status.dataset.state = state;
  status.textContent = message;
  submit.disabled = state === "busy";
}

form.addEventListener("submit", async (event: SubmitEvent) => {
  event.preventDefault();
  if (!form.checkValidity()) {
    form.reportValidity();
    return;
  }
  show("busy", "Sending…");
  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: { accept: "application/json" },
      body: new URLSearchParams(
        new FormData(form) as unknown as Record<string, string>,
      ),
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
