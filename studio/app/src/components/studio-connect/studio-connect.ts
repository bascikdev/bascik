const DISMISSED_KEY = "bascik-studio-connect-dismissed";
/** Shown when the studio's server does not answer: a placeholder, said as one. */
const PLACEHOLDER = "bascik-studio mcp <your project folder>";

const byId = <T extends HTMLElement>(element: HTMLElement | null): T => {
  if (!element) throw new Error("studio-connect: a part of it is missing.");
  return element as T;
};
const connect = byId<HTMLDetailsElement>(document.getElementById("connect"));
const claude = byId<HTMLElement>(document.getElementById("connect-claude"));
const command = byId<HTMLElement>(document.getElementById("connect-command"));
const copyClaude = byId<HTMLButtonElement>(
  document.getElementById("copy-claude"),
);
const copyCommand = byId<HTMLButtonElement>(
  document.getElementById("copy-command"),
);
const design = byId<HTMLElement>(document.getElementById("connect-design"));
const copyDesign = byId<HTMLButtonElement>(
  document.getElementById("copy-design"),
);
const dismiss = byId<HTMLButtonElement>(
  document.getElementById("connect-dismiss"),
);

function show(mcp: string): void {
  claude.textContent = `claude mcp add bascik-studio -- ${mcp}`;
  command.textContent = mcp;
  // Open the first time, while nothing is selected; one line after that.
  connect.open = localStorage.getItem(DISMISSED_KEY) === null;
  connect.hidden = false;
}

async function load(): Promise<void> {
  try {
    const response = await fetch("/api/agent");
    const data = (await response.json()) as { mcp?: unknown };
    if (!response.ok || typeof data.mcp !== "string") throw new Error();
    show(data.mcp);
  } catch {
    show(PLACEHOLDER);
  }
}

/** Copy a command; the button says whether it worked, then says Copy again. */
function copier(button: HTMLButtonElement, from: HTMLElement): void {
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(from.textContent ?? "");
      button.textContent = "Copied";
    } catch {
      // No clipboard (an insecure origin, a refusal): select it to copy.
      getSelection()?.selectAllChildren(from);
      button.textContent = "Selected";
    }
    setTimeout(() => (button.textContent = "Copy"), 1500);
  });
}
copier(copyClaude, claude);
copier(copyCommand, command);
copier(copyDesign, design);

dismiss.addEventListener("click", () => {
  connect.open = false;
  localStorage.setItem(DISMISSED_KEY, "yes");
});

// Something selected: the inspector's controls come first, the help is one
// line.
document.addEventListener("studio:pick", (event) => {
  if ((event as CustomEvent<unknown>).detail !== null) connect.open = false;
});

void load();
