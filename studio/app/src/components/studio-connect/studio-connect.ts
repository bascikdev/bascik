import { namesOf, onAssistant } from "../../lib/assistant.ts";
import { brand, type Brand } from "../../lib/brand.ts";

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
const local = byId<HTMLElement>(document.getElementById("local"));
const host = byId<HTMLElement>(document.getElementById("host"));
const summaryLocal = byId<HTMLElement>(
  document.getElementById("summary-local"),
);
const summaryHost = byId<HTMLElement>(document.getElementById("summary-host"));
const connected = byId<HTMLElement>(document.getElementById("connected"));
const connectedText = byId<HTMLElement>(
  document.getElementById("connected-text"),
);
const manage = byId<HTMLAnchorElement>(document.getElementById("manage"));
const none = byId<HTMLElement>(document.getElementById("none"));
const unknown = byId<HTMLElement>(document.getElementById("unknown"));
const connectLink = byId<HTMLAnchorElement>(
  document.getElementById("connect-link"),
);
const examples = byId<HTMLElement>(document.getElementById("examples"));
/** True while the host's section shows: its Connect link is the primary. */
let hosted = false;
let somethingSelected = false;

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

/**
 * The host's section (a theme's assistant): its title, the status as the
 * header has it, and the requests to try. The status is drawn by
 * onAssistant, the same state the header's link shows.
 */
function showHost(assistant: NonNullable<Brand["assistant"]>): void {
  hosted = true;
  local.hidden = summaryLocal.hidden = true;
  host.hidden = summaryHost.hidden = false;
  summaryHost.textContent = assistant.title;
  manage.href = assistant.connect;
  connectLink.href = assistant.connect;
  examples.replaceChildren(
    ...assistant.examples.map((words, i) => {
      const item = document.createElement("li");
      item.className = "example";
      const text = document.createElement("p");
      text.className = "example-text";
      text.textContent = words;
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "Copy";
      copy.setAttribute("aria-label", `Copy: ${words}`);
      copy.dataset.testid = `studio-connect-copy-example-${i}`;
      copier(copy, text);
      item.dataset.testid = `studio-connect-example-${i}`;
      item.append(text, copy);
      return item;
    }),
  );
  onAssistant((state) => {
    connected.hidden = state.kind !== "connected";
    none.hidden = state.kind !== "none";
    unknown.hidden = state.kind !== "unknown";
    if (state.kind === "connected") {
      connectedText.textContent = `Connected: ${namesOf(state.names)}`;
      manage.setAttribute("aria-label", `Manage ${namesOf(state.names)}`);
    }
    connectLink.hidden = state.kind === "connected";
    connectLink.textContent =
      state.kind === "none"
        ? "Connect your AI assistant"
        : "Check your AI assistant";
    drawPrimary();
  });
  connect.open = localStorage.getItem(DISMISSED_KEY) === null;
  connect.hidden = false;
}

/** One primary action: the host's Connect link or the Claude Code Copy, and
    only while nothing is selected (then the inspector's form is). */
function drawPrimary(): void {
  copyClaude.classList.toggle("primary", !hosted && !somethingSelected);
  connectLink.classList.toggle("primary", hosted && !somethingSelected);
}

async function load(): Promise<void> {
  const theme = await brand();
  if (theme?.assistant) {
    showHost(theme.assistant);
    return;
  }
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
  somethingSelected = (event as CustomEvent<unknown>).detail !== null;
  if (somethingSelected) connect.open = false;
  drawPrimary();
});

void load();
