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
const commandLabel = byId<HTMLElement>(
  document.getElementById("connect-command-label"),
);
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

/**
 * The commands for the agent. A studio that serves MCP over HTTP
 * (--mcp-http) gives its address: the agent may be on another computer,
 * where the command that runs the MCP server here does not exist.
 */
function show(mcp: string, url: string | null): void {
  if (url) {
    claude.textContent = `claude mcp add --transport http bascik-studio ${url}`;
    // Written both ways; style.css shows the one for the words in use.
    commandLabel.innerHTML =
      '<span data-words="simple">Another AI assistant: add a connector at</span>' +
      '<span data-words="advanced">Another agent: add the MCP server at</span>';
    command.textContent = url;
  } else {
    claude.textContent = `claude mcp add bascik-studio -- ${mcp}`;
    command.textContent = mcp;
  }
  // Open the first time, while nothing is selected; one line after that.
  connect.open = localStorage.getItem(DISMISSED_KEY) === null;
  connect.hidden = false;
}

async function load(): Promise<void> {
  try {
    const response = await fetch("/api/agent");
    const data = (await response.json()) as { mcp?: unknown; mcpUrl?: unknown };
    if (!response.ok || typeof data.mcp !== "string") throw new Error();
    show(data.mcp, typeof data.mcpUrl === "string" ? data.mcpUrl : null);
  } catch {
    show(PLACEHOLDER, null);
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

// The person folds it by its line: remembered, so it stays one line. It is
// unfolded again by its line, which forgets that. A fold the studio makes
// (something was selected) is not the person's and is not remembered.
connect.querySelector("summary")?.addEventListener("click", () => {
  if (connect.open) localStorage.setItem(DISMISSED_KEY, "yes");
  else localStorage.removeItem(DISMISSED_KEY);
});

// Something selected: the inspector's controls come first, the help is one
// line, and its Copy is no longer the view's primary action (the
// inspector's form is). Nothing selected: connecting the agent is.
document.addEventListener("studio:pick", (event) => {
  const something = (event as CustomEvent<unknown>).detail !== null;
  if (something) connect.open = false;
  copyClaude.classList.toggle("primary", !something);
});

void load();
